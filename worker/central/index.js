// afterwrd's installer at https://install.afterwrd.app, which also serves afterwrd.app's own pages (site.js). It
// installs afterwrd into someone's own Cloudflare account from any browser, a phone's included, with no code editor
// and no Deploy page, and puts an existing site back as released. It runs in the project's Cloudflare account and is
// deployed by hand (see wrangler.jsonc), never from GitHub, so no Cloudflare credential is kept there. It has no
// storage of its own. This file is its routes; the pages are pages.js (install.html, repair.html), the steps steps.js.
//
//   GET  /             installing: a Cloudflare account, Connect, then the steps with their progress
//   GET  /repair       putting a site back as released: Connect, choose the site, the steps
//   GET  /connect      a fresh PKCE secret in a short cookie, then off to Cloudflare to press Allow (?for=repair for
//                      /repair; afterwrd.app's Install button comes straight here, so people who start there skip
//                      this site's first page)
//   GET  /done         back from Cloudflare (registered on the OAuth client as a redirect address): swaps the code for
//                      an hour's token, kept only in a cookie in the person's own browser, never stored here, then back
//                      to the page it started from
//   POST /step/<name>  one step at a time with that token (steps.js); finish drops the token
//
// What it installs is the newest release signed with afterwrd's own key (src/update/releases.js), its manifest exactly as
// signed and every file checked against that manifest (src/update/deploy.js), so GitHub alone can't choose what new sites
// get. Revoking in Cloudflare doesn't end a token already given, so the hour is the real limit: "Check your install"
// (afterwrd.app/check/) and a friend's check (src/update/checks.js) are the second key.
import { CLIENT_ID, OAUTH_VALUE_RE, exchangeCode, pkce, SCOPES } from "../src/update/cloudflare.js";
import { useApiBase } from "../src/update/deploy.js";
import { readCookie, withCookie } from "../src/base/util.js";
import { installPage, repairPage } from "./pages.js";
import { forSite, sitePage } from "./site.js";
import { newestSigned, STEPS } from "./steps.js";
import { testingHere } from "../src/base/testing.js";

const HOME = "https://install.afterwrd.app";
const AUTHORIZE = "https://dash.cloudflare.com/oauth2/auth";
const START = "__Host-install_start";
const TOKEN = "__Host-install_token";
const ERRORS = {
  denied: "You didn't allow it, so nothing was installed.",
  expired: "That connection expired or wasn't started here. Connect again.",
  failed: "Cloudflare didn't finish connecting. Connect again.",
};
// The same words on the repair page, where nothing is installed.
const REPAIR_ERRORS = { ...ERRORS, denied: "You didn't allow it, so nothing was changed." };

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const testing = testingHere(env, url.origin);
    // When testing on this computer only: stand-ins for Cloudflare's API and GitHub's releases.
    useApiBase(testing ? env.CLOUDFLARE_API_URL : null);
    const here = { url, env, testing, home: testing ? url.origin : HOME };
    let response;
    try {
      // afterwrd.app's own pages (site.js), which this Worker serves too.
      response = forSite(request, here) ? await sitePage(request, here, () => newestSigned(here)) : await route(request, here);
    } catch (error) {
      response = Response.json({ error: error.message }, { status: 400 });
    }
    const headers = new Headers(response.headers);
    for (const [name, value] of Object.entries(headersFor(here))) if (!headers.has(name)) headers.set(name, value);
    return new Response(response.body, { status: response.status, headers });
  },
};

function headersFor({ testing, env }) {
  // The page fetches this site (which looks at the new site for it, to see when it's started), and knocks on the new
  // site's door itself, without reading the answer, to see that this browser can reach it too: a brand-new workers.dev
  // name has no certificate for a few minutes, while Cloudflare's own servers can already get through.
  const newSite = testing && env.TEST_SITE_URL ? new URL(env.TEST_SITE_URL).origin : "https://*.workers.dev";
  return {
    "Cache-Control": "no-store",
    "Content-Security-Policy": `default-src 'none'; connect-src 'self' ${newSite}; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data:; frame-ancestors 'none'; form-action 'self'; base-uri 'none'`,
    "Strict-Transport-Security": "max-age=31536000",
    "X-Content-Type-Options": "nosniff",
    "Referrer-Policy": "no-referrer",
  };
}

async function route(request, here) {
  const { url } = here;
  if (url.protocol === "http:" && !here.testing) return Response.redirect(`https://${url.host}${url.pathname}${url.search}`, 301);
  if (request.method === "GET" && url.pathname === "/") {
    return new Response(installPage(Boolean(readCookie(request, TOKEN)), url.searchParams.get("go") === "1", ERRORS[url.searchParams.get("error")] ?? null),
      { headers: { "Content-Type": "text/html; charset=utf-8" } });
  }
  // Putting an existing site back as released (a friend's check found its code changed, or it's broken).
  if (request.method === "GET" && url.pathname === "/repair") {
    return new Response(repairPage(Boolean(readCookie(request, TOKEN)), url.searchParams.get("go") === "1", REPAIR_ERRORS[url.searchParams.get("error")] ?? null),
      { headers: { "Content-Type": "text/html; charset=utf-8" } });
  }
  if (request.method === "GET" && url.pathname === "/connect") return connect(request, here);
  if (request.method === "GET" && url.pathname === "/done") return done(request, here);
  const step = /^\/step\/([a-z]+)$/.exec(url.pathname)?.[1];
  if (request.method === "POST" && step && Object.hasOwn(STEPS, step)) {
    if (request.headers.get("Origin") !== url.origin) return Response.json({ error: "Request from another site" }, { status: 403 });
    if (step === "finish") return withCookie(Response.json({ ok: true }), clear(TOKEN, "Strict"));
    const token = readCookie(request, TOKEN);
    if (!token || !OAUTH_VALUE_RE.test(token)) return Response.json({ error: "Your Cloudflare connection has ended. Connect again." }, { status: 401 });
    const body = await request.json().catch(() => ({}));
    return Response.json(await STEPS[step](token, body, here));
  }
  return new Response("Not found", { status: 404 });
}

// --- connecting ----------------------------------------------------------------------------------------------------

async function connect(request, { home, url }) {
  // What it's for: installing (the default), or putting an existing site back as released (/repair).
  const purpose = url.searchParams.get("for") === "repair" ? "repair" : "install";
  // Only from this page, afterwrd.app's Install button (the same site: afterwrd.app and its subdomains, which are
  // all afterwrd's), or typed in. A connection started from anywhere else would end in the steps running by themselves.
  const from = request.headers.get("Sec-Fetch-Site");
  if (from && !["same-origin", "same-site", "none"].includes(from)) return new Response("Start from install.afterwrd.app.", { status: 403 });
  const { verifier, state, challenge } = await pkce();
  const auth = new URL(AUTHORIZE);
  auth.searchParams.set("response_type", "code");
  auth.searchParams.set("client_id", CLIENT_ID);
  auth.searchParams.set("redirect_uri", `${home}/done`);
  auth.searchParams.set("scope", SCOPES);
  auth.searchParams.set("state", state);
  auth.searchParams.set("code_challenge", challenge);
  auth.searchParams.set("code_challenge_method", "S256");
  // Lax, so it comes back with the browser from Cloudflare.
  return withCookie(Response.redirect(auth.toString(), 302), `${START}=${state}.${verifier}.${purpose}; Path=/; Max-Age=600; HttpOnly; Secure; SameSite=Lax`);
}

async function done(request, { url, env, home }) {
  const [state, verifier, purpose] = (readCookie(request, START) ?? "").split(".");
  const page_ = purpose === "repair" ? "/repair" : "/";
  // Only a word goes in the address, and the page shows fixed words for it: a link can't make this page say anything else.
  const back = (error) => withCookie(Response.redirect(`${url.origin}${page_}?error=${error}`, 303), clear(START, "Lax"));
  if (url.searchParams.get("error")) {
    return back(url.searchParams.get("error") === "access_denied" ? "denied" : "failed");
  }
  if (!state || !verifier || url.searchParams.get("state") !== state) return back("expired");
  const code = url.searchParams.get("code") ?? "";
  if (!OAUTH_VALUE_RE.test(code)) return back("failed");
  let data;
  try {
    data = await exchangeCode(env, code, verifier, url.origin, `${home}/done`);
  } catch {
    return back("failed");
  }
  const seconds = Math.max(60, Math.min(Number(data.expires_in) || 3600, 3600) - 60);
  // On from here with a page of our own rather than a redirect: the browser arrived from Cloudflare's site, so a
  // redirect would count as coming from there and the token's cookie (SameSite=Strict, so that a link on another site
  // can never set the steps running) wouldn't be sent. Moving on from this page counts as coming from here.
  const ready = withCookie(new Response(`<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Connected</title><style>body{margin:0;padding:24px;background:#16201b;color:#ede6da;font:16px/1.5 system-ui,sans-serif}a{color:#ffab73}</style>
<p>Connected to Cloudflare. <a id="on" href="${page_}?go=1">Carry on</a></p>
<script>location.replace("${page_}?go=1");</script>`, { headers: { "Content-Type": "text/html; charset=utf-8" } }), clear(START, "Lax"));
  return withCookie(ready, `${TOKEN}=${data.access_token}; Path=/; Max-Age=${seconds}; HttpOnly; Secure; SameSite=Strict`);
}

const clear = (name, sameSite) => `${name}=; Path=/; Max-Age=0; HttpOnly; Secure; SameSite=${sameSite}`;
