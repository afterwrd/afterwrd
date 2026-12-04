// afterwrd's installer at https://install.afterwrd.app, which also serves afterwrd.app's own pages (site.js): installs afterwrd into someone's own Cloudflare account from
// any browser, a phone's included, with no code editor and no Deploy page. It runs in Ste's Cloudflare account and is
// deployed by hand (`npx wrangler deploy -c central/wrangler.jsonc`), never from GitHub, so no Cloudflare credential
// is kept there. It has no storage of its own.
//
//   GET  /             the page: a Cloudflare account, Connect, then the steps with their progress
//   GET  /connect      a fresh PKCE secret in a short cookie, then off to Cloudflare to press Allow (afterwrd.app's
//                      Install button comes straight here, so people who start there skip this site's first page)
//   GET  /done         back from Cloudflare (registered on the OAuth client as a redirect address): swaps the code for
//                      an hour's token, kept only in a cookie in the person's own browser, never stored here
//   POST /step/<name>  one step at a time with that token: accounts, name (a workers.dev name, for a new account),
//                      check, assets, deploy; then finish, which drops the token
//
// What it installs is the newest release signed with afterwrd's own key (src/signing.js), its manifest exactly as
// signed and every file checked against that manifest (src/deploy.js), so GitHub alone can't choose what new sites get. Revoking
// in Cloudflare doesn't end a token already given, so the hour is the real limit: "Check your install"
// (afterwrd.app/check/) and a friend's check (src/checks.js) are the second key.
import pkg from "../package.json";
import { CLIENT_ID, CODE_RE, exchangeCode, pkce, readCookie, SCOPES, testingHere } from "../src/cloudflare.js";
import { api, databaseInUse, deployVersion, existingDatabase, FILES_AT_ONCE, findOrCreateDatabase, loadRelease, uploadAssets, useApiBase,
  workerSettings } from "../src/deploy.js";
import { signedList } from "../src/signing.js";
import { forSite, sitePage } from "./site.js";

const REPO = pkg.afterwrd.releases;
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
const NAME_RE = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;
// Workers looked at for afterwrd sites in one request (repair's sites step): with an account's own two calls, never
// near the 50 calls Cloudflare's free plan allows a request.
const SITES_LOOKED = 25;
// The secrets an afterwrd site has (src/checks.js SECRETS), and a group's site its own key besides: a repair removes any other.
const SITE_SECRETS = new Set(["SETUP_CODE", "UPDATE_TOKEN", "OUTBOX_KEY"]);
const GROUP_SECRETS = new Set([...SITE_SECRETS, "GROUP_KEY"]);
// Planted secrets a repair removes in one request (each is a call to Cloudflare; a request may make 50).
const SECRETS_AT_ONCE = 20;
const VERSION_RE = /^\d+\.\d+\.\d+$/;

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
    return new Response(page(Boolean(readCookie(request, TOKEN)), url.searchParams.get("go") === "1", ERRORS[url.searchParams.get("error")] ?? null),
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
    if (!token || !CODE_RE.test(token)) return Response.json({ error: "Your Cloudflare connection has ended. Connect again." }, { status: 401 });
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
  if (!CODE_RE.test(code)) return back("failed");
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

// --- the steps -----------------------------------------------------------------------------------------------------

const accountId = (id) => {
  if (!/^[0-9a-f]{32}$/.test(String(id ?? ""))) throw new Error("That isn't a Cloudflare account.");
  return id;
};
const siteName = (name) => {
  const clean = String(name ?? "").trim().toLowerCase();
  if (!NAME_RE.test(clean)) throw new Error("Your site's name can use lowercase letters, numbers and hyphens (not at the start or end).");
  return clean;
};
const releases = ({ testing, env }) => (testing && env.RELEASES_ROOT) || `https://github.com/${REPO}/releases`;

/** The account's workers.dev name (the part between a site's name and workers.dev), or null if it hasn't one yet. */
async function workersDev(token, account) {
  try {
    const name = (await api(token, `/accounts/${account}/workers/subdomain`))?.subdomain;
    if (typeof name !== "string" || !name) throw new Error("Cloudflare gave an unexpected answer about this account's workers.dev name.");
    return name;
  } catch (error) {
    // Only Cloudflare saying there isn't one counts as none: anything else (busy, down, unexpected) stops here, so a
    // hiccup can never lead to renaming a name that exists, which would move every site in the account.
    if (error.status === 404) return null;
    throw new Error(`Couldn't read this account's workers.dev name: ${error.message.replace(/^Cloudflare said: /, "")} Try again.`);
  }
}

async function ownAccount(token, id) {
  accountId(id);
  if (!(await api(token, "/accounts")).some((a) => a.id === id)) throw new Error("That account isn't one you allowed.");
  return id;
}

const STEPS = {
  // The accounts the person allowed, and whether each has a workers.dev name yet.
  async accounts(token) {
    const list = (await api(token, "/accounts")).slice(0, 10);
    return { accounts: await Promise.all(list.map(async (a) => ({ id: a.id, name: String(a.name ?? "").slice(0, 100), domain: await workersDev(token, a.id) }))) };
  },

  // A brand-new account's workers.dev name, which every site in it lives under.
  async name(token, { account, domain }) {
    await ownAccount(token, account);
    const clean = String(domain ?? "").trim().toLowerCase();
    if (!NAME_RE.test(clean)) throw new Error("That name can use lowercase letters, numbers and hyphens (not at the start or end).");
    if (await workersDev(token, account)) throw new Error("This account already has a workers.dev name.");
    await api(token, `/accounts/${account}/workers/subdomain`, { method: "PUT", body: JSON.stringify({ subdomain: clean }) })
      .catch((error) => { throw new Error(`Cloudflare wouldn't give you afterwrd.${clean}.workers.dev `
        + `(${error.message.replace(/^Cloudflare said: /, "").replace(/\.$/, "")}). Someone may have it already: try another, perhaps with a number on the end.`); });
    return { domain: clean };
  },

  // Everything that would stop the install, before anything is uploaded; and which release it'll be. The site is
  // called afterwrd unless that's taken in this account, when the page asks for another name (`taken` says why).
  async check(token, { account, name }, here) {
    await ownAccount(token, account);
    const site = siteName(name);
    const domain = await workersDev(token, account);
    if (!domain) throw new Error("This account needs a workers.dev name first.");
    const leftover = "(If it's left over from an earlier try and you don't need it, you could instead delete it in Cloudflare, ";
    if (await workerSettings(token, account, site)) {
      return { taken: `There's already a site called "${site}" in this Cloudflare account. Choose another name for this one. `
        + `${leftover}under Workers & Pages, and keep this name.)` };
    }
    if ((await databaseInUse(token, account, site))?.tables) {
      return { taken: `There's already a database called "${site}" with things in it in this Cloudflare account, probably from `
        + `an earlier afterwrd. Choose another name for this site. ${leftover}under Storage & databases → D1, and keep this name.)` };
    }
    return { version: await latestVersion(here), site: siteAddress(here, site, domain) };
  },

  // A few files at a time (jwt null: the page asks again for the rest), so a new site's every file never takes one
  // request over the 50 calls Cloudflare allows: each is a download from GitHub, two or three calls with its redirects.
  async assets(token, { account, name, version }, here) {
    await ownAccount(token, account);
    return { jwt: await uploadAssets(token, account, siteName(name), await release(here, version), { most: FILES_AT_ONCE }) };
  },

  async deploy(token, { account, name, version, jwt }, here) {
    await ownAccount(token, account);
    const site = siteName(name);
    const domain = await workersDev(token, account);
    if (!domain) throw new Error("This account needs a workers.dev name first.");
    if (await workerSettings(token, account, site)) throw new Error(`There's already a Worker called "${site}" in this Cloudflare account.`);
    if (typeof jwt !== "string" || !jwt) throw new Error("The site files weren't uploaded. Try again.");
    const database = await findOrCreateDatabase(token, account, site);
    const setupCode = [...crypto.getRandomValues(new Uint8Array(24))].map((b) => b.toString(16).padStart(2, "0")).join("");
    await deployVersion(token, account, site, await release(here, version), { jwt, databaseId: database.uuid, settings: {}, secrets: { SETUP_CODE: setupCode } });
    // A Worker made through the API isn't on its workers.dev address until it's switched on.
    await api(token, `/accounts/${account}/workers/scripts/${site}/subdomain`, { method: "POST", body: JSON.stringify({ enabled: true, previews_enabled: false }) });
    const address = siteAddress(here, site, domain);
    return { site: address, next: `${address}/_auth/setup?code=${setupCode}` };
  },

  // Whether the new site is answering yet. A new workers.dev address shows Cloudflare's "There is nothing here yet"
  // for a while, so any answer won't do: only afterwrd's own, its version at /_version. Asked from here, where the
  // answer can be read (the page can't read another site's), at the address worked out here, not one the page sends.
  async ready(token, { account, name }, here) {
    await ownAccount(token, account);
    const domain = await workersDev(token, account);
    if (!domain) return { ready: false };
    const response = await fetch(`${siteAddress(here, siteName(name), domain)}/_version`, { redirect: "manual", cache: "no-store" }).catch(() => null);
    const answer = response?.ok ? await response.json().catch(() => null) : null;
    return { ready: typeof answer?.id === "string" && answer.id.length > 0 };
  },

  // --- putting a site back as released (repairPage) ---

  // The afterwrd sites (and groups' sites) in the accounts allowed, each with its address, to choose from.
  async sites(token, _body, here) {
    const found = [];
    let looked = 0;
    for (const a of (await api(token, "/accounts")).slice(0, 10)) {
      const domain = await workersDev(token, a.id);
      if (!domain) continue;
      const scripts = await api(token, `/accounts/${a.id}/workers/scripts`).catch(() => []);
      for (const script of (Array.isArray(scripts) ? scripts : []).map((x) => String(x?.id ?? "")).filter((x) => NAME_RE.test(x))) {
        if (++looked > SITES_LOOKED) break;
        const kind = afterwrdKind(await workerSettings(token, a.id, script).catch(() => null));
        if (kind) found.push({ account: a.id, script, group: kind === "group", site: siteAddress(here, script, domain), accountName: String(a.name ?? "").slice(0, 100) });
      }
    }
    return { sites: found };
  },

  // That it's an afterwrd site, and which release it'll get: the newest signed one.
  async repaircheck(token, { account, name }, here) {
    await ownAccount(token, account);
    const script = siteName(name);
    if (!afterwrdKind(await workerSettings(token, account, script))) throw new Error("That Worker doesn't look like an afterwrd site, so it can't be put back.");
    const domain = await workersDev(token, account);
    return { version: await latestVersion(here), site: siteAddress(here, script, domain) };
  },

  // The newest signed release over the site's code, as an update puts it: its database, stores and secrets kept, so
  // nothing in it changes but the code (and the site files with it).
  // Secrets afterwrd didn't put there (one planted to switch on test settings, say) are removed first, as many requests
  // as it takes (`more`: the page asks again), and the key that calls to the site's own objects carry is made afresh,
  // so nothing someone else chose survives a repair. A group's key is kept only if the owner says on the page that it
  // is a group's site (`group`): planted on a person's site, it would make it a group's Worker, so the Worker's own
  // secrets can't be what says so (security review 2026-12 J2). Logs sent elsewhere stop it: afterwrd never sets that,
  // and a repair can't be sure of undoing it, so the owner is told what to remove.
  async repair(token, { account, name, version, jwt, group = false }, here) {
    await ownAccount(token, account);
    const script = siteName(name);
    const settings = await workerSettings(token, account, script);
    if (!afterwrdKind(settings)) throw new Error("That Worker doesn't look like an afterwrd site, so it wasn't changed.");
    if (typeof jwt !== "string" || !jwt) throw new Error("The site files weren't uploaded. Try again.");
    const logging = (await api(token, `/accounts/${account}/workers/scripts/${script}/script-settings`)) ?? {};
    const elsewhere = [(logging.tail_consumers ?? []).length && "a tail Worker", logging.logpush && "Logpush",
      (logging.observability?.logs?.destinations ?? []).length && "a log destination"].filter(Boolean);
    if (elsewhere.length) {
      throw new Error(`Its requests or logs are sent somewhere else (${elsewhere.join(", ")}), which afterwrd never sets up. In Cloudflare, open Workers, then this site's Worker, then Settings, remove it, then try again here. If you didn't set it up, someone else did: look at Cloudflare's Audit Log.`);
    }
    const keep = group === true ? GROUP_SECRETS : SITE_SECRETS;
    const planted = settings.bindings.filter((b) => b.type === "secret_text" && !keep.has(b.name)).map((b) => String(b.name));
    const now_ = planted.slice(0, SECRETS_AT_ONCE);
    for (const secret of now_) {
      await api(token, `/accounts/${account}/workers/scripts/${script}/secrets/${encodeURIComponent(secret)}`, { method: "DELETE" });
    }
    if (planted.length > now_.length) return { ok: false, more: true, removed: now_ };
    const fresh = [...crypto.getRandomValues(new Uint8Array(32))].map((b) => b.toString(16).padStart(2, "0")).join("");
    await deployVersion(token, account, script, await release(here, version), { jwt, databaseId: existingDatabase(settings),
      settings: { ...settings, bindings: settings.bindings.filter((b) => !planted.includes(b.name)) }, secrets: { OUTBOX_KEY: fresh } });
    return { ok: true, removed: now_ };
  },

  finish() {}, // handled in route: drops the token
};

/**
 * Whether a Worker's settings are afterwrd's: its database and its site object. "group" for a group's site (it has
 * a GROUP_KEY), "site" for a person's, or null.
 */
function afterwrdKind(settings) {
  const bindings = Array.isArray(settings?.bindings) ? settings.bindings : [];
  if (!existingDatabase({ bindings }) || !bindings.some((b) => b.type === "durable_object_namespace" && b.class_name === "Outbox")) return null;
  return bindings.some((b) => b.type === "secret_text" && b.name === "GROUP_KEY") ? "group" : "site";
}

// The newest signed release only: the version comes back from the page, so it's checked against the signed list again.
async function latestVersion(here) {
  return (await newestSigned(here)).version;
}

/** The newest release in the signed list: {version, manifestSha256}. */
async function newestSigned(here) {
  const list = await signedList(here.env, here.url.origin);
  if (!list) throw new Error("Couldn't read the list of afterwrd's signed releases. Try again in a minute.");
  let best = null;
  for (const [version, entry] of list.releases) if (VERSION_RE.test(version) && (!best || newer(version, best.version))) best = { version, ...entry };
  if (!best) throw new Error("There's no signed afterwrd release to install yet.");
  return best;
}

async function release(here, version) {
  const newest = await newestSigned(here);
  if (!VERSION_RE.test(String(version ?? "")) || version !== newest.version) throw new Error("A newer afterwrd has just come out. Start again.");
  return loadRelease(`${releases(here)}/download/v${version}`, newest.manifestSha256);
}

function newer(a, b) {
  const [x, y] = [a, b].map((v) => v.split(".").map(Number));
  for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] > y[i];
  return false;
}

// The new site's address; when testing, a stand-in on this computer.
const siteAddress = ({ testing, env }, name, domain) => (testing && env.TEST_SITE_URL) || `https://${name}.${domain}.workers.dev`;

const withCookie = (response, cookie) => {
  const out = new Response(response.body, response);
  out.headers.append("Set-Cookie", cookie);
  return out;
};
const clear = (name, sameSite) => `${name}=; Path=/; Max-Age=0; HttpOnly; Secure; SameSite=${sameSite}`;

// --- the page ------------------------------------------------------------------------------------------------------

// The installer's look, shared by its two pages (installing, and putting a site back as released).
const STYLES = `<style>
  :root { --bg: #16201b; --surface: #1f2b25; --raised: #263329; --sunken: #121a16; --text: #ede6da; --muted: #a9a092;
          --border: #2e3d35; --accent: #ff8a3d; --accent-strong: #ffab73; --on-accent: #16201b; --moss: #8fbf7f;
          --round: ui-rounded, "SF Pro Rounded", "Nunito", "Quicksand", system-ui, sans-serif; color-scheme: dark; }
  * { box-sizing: border-box; }
  body { margin: 0; padding: 16px; background: var(--bg); color: var(--text); font: 16px/1.55 system-ui, -apple-system, "Segoe UI", Roboto, sans-serif; }
  main { max-width: 520px; margin: 16px auto; background: var(--surface); border-radius: 24px; padding: 24px; }
  .brand { display: flex; align-items: center; font: 900 1.35rem/1 var(--round); margin: 0 0 18px; letter-spacing: -0.02em; }
  .brand .o { width: 0.82em; height: 0.82em; color: var(--accent); margin: 0 0.02em; }
  h1 { font: 900 1.7rem/1.2 var(--round); margin: 0 0 8px; letter-spacing: -0.015em; }
  h2 { font: 800 1.05rem/1.3 var(--round); margin: 18px 0 4px; }
  p { margin: 8px 0; }
  a { color: var(--accent-strong); }
  .meta { color: var(--muted); font-size: 0.9rem; }
  .button, button { display: block; width: 100%; min-height: 3rem; margin-top: 12px; padding: 12px 18px; border: 0; border-radius: 999px;
    background: var(--text); color: var(--on-accent); font: inherit; font-weight: 800; text-align: center; text-decoration: none; cursor: pointer; }
  .button.secondary, button.secondary { background: var(--raised); color: var(--text); }
  button.linkish { display: inline; width: auto; min-height: 0; margin: 0; padding: 0; background: none; color: var(--accent-strong);
    font-weight: 400; font-size: 0.9rem; text-decoration: underline; border-radius: 0; }
  button:disabled { opacity: 0.6; cursor: default; }
  .field { display: flex; align-items: center; gap: 4px; flex-wrap: wrap; margin: 8px 0; }
  input[type=text] { flex: 1 1 8em; min-width: 0; font: inherit; font-weight: 700; padding: 10px 16px; border: 1px solid var(--border);
    border-radius: 999px; background: var(--sunken); color: var(--text); }
  .suffix, .address-preview { color: var(--muted); word-break: break-all; }
  .address-preview { color: var(--text); }
  label.account { display: flex; gap: 10px; align-items: center; padding: 10px 14px; margin: 6px 0; border-radius: 16px; background: var(--raised); }
  [hidden] { display: none !important; }
  #log { list-style: none; padding: 0; margin: 16px 0 0; }
  #log li { position: relative; padding-left: 26px; margin: 4px 0; color: var(--muted); }
  #log li::before { content: ""; position: absolute; left: 4px; top: 0.6em; width: 9px; height: 9px; border-radius: 50%; background: var(--accent); }
  #log li.done { color: var(--text); }
  #log li.done::before { content: "✓"; background: none; color: var(--moss); top: 0; left: 2px; width: auto; height: auto; font-weight: 800; }
  #error { color: #ff8070; }
  #error:empty { display: none; }
  .ready { border-top: 1px solid var(--border); margin-top: 18px; padding-top: 8px; }
  .foot { margin-top: 22px; }
  details.more { margin-top: 10px; }
  details.more summary { cursor: pointer; }
</style>`;

const escapeHtml = (text) => String(text).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

function page(connected, go, error) {
  return `<!doctype html>
<html lang="en-GB">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Install afterwrd</title>
<link rel="icon" href="data:,">
${STYLES}
</head>
<body>
<main>
<p class="brand" aria-label="afterwrd">afterw<svg class="o" viewBox="0 0 24 24" aria-hidden="true"><path d="M12 4a8 8 0 1 1-4.7 14.5L3.8 20l1.2-3.6A8 8 0 0 1 12 4z" fill="none" stroke="currentColor" stroke-width="3" stroke-linejoin="round"/></svg>rd</p>
<h1>Install afterwrd</h1>
<p id="invited" class="meta" hidden>A friend invited you: once your site is ready, you'll be friends in one step.</p>

<section id="start"${connected && go ? " hidden" : ""}>
  <p>Your own afterwrd site, in your own free Cloudflare account. It takes a few minutes, and works on a phone.</p>
  <h2>1. A Cloudflare account</h2>
  <p class="meta">Make one first, and stay signed in on this browser. It only needs an email address (no card).
  Confirm your email when Cloudflare's message comes, then come back here. If you use Cloudflare for other things,
  make a separate account for afterwrd.</p>
  <a class="button secondary" href="https://dash.cloudflare.com/sign-up" target="_blank" rel="noopener">Make a free Cloudflare account</a>
  <h2>2. Install</h2>
  <p class="meta">Cloudflare will ask you to <b>Allow</b> afterwrd to set up your site, which takes a few minutes.
  afterwrd's access runs out by itself, and nothing is kept.</p>
  <a class="button" id="connect" href="/connect">Connect Cloudflare and install</a>
  <details class="meta more"><summary>What does it allow?</summary>
  <p>Until its access runs out (an hour at most), afterwrd can make and change Workers (the small programs websites run on) and databases in your
  Cloudflare account. It uses that only to put your site there.
  <a href="https://afterwrd.app/how-it-works/#install">More about installing</a>.</p></details>
</section>

<section id="choose" hidden>
  <h2>Which Cloudflare account?</h2>
  <div id="accounts"></div>
  <button id="use-account">Install here</button>
</section>

<section id="naming" hidden>
  <h2>Your name</h2>
  <p class="meta">As your friends will see it.</p>
  <p class="field"><input type="text" id="person" placeholder="e.g. Sam Taylor" autocomplete="name" autocapitalize="words" maxlength="100" aria-label="Your name"></p>
  <div id="new-address" hidden>
    <p class="meta">Your site will be at <b class="address-preview">afterwrd.<span id="preview">your-name</span>.workers.dev</b>.
    Friends find you by it, so it can't be changed later.</p>
    <div id="address-box" hidden>
      <p class="meta">Choose the middle part: lowercase letters, numbers and hyphens.</p>
      <p class="field"><input type="text" id="domain" placeholder="your-name" autocomplete="off" spellcheck="false" autocapitalize="none" aria-label="Your address"></p>
    </div>
    <button type="button" id="change-address" class="linkish">Use a different address</button>
  </div>
  <p class="meta" id="old-address" hidden>Your site will be at <b class="address-preview"></b>.</p>
  <button id="use-person">Carry on</button>
</section>

<section id="renaming" hidden>
  <h2>Another name for this site</h2>
  <p class="meta" id="taken"></p>
  <p class="field"><input type="text" id="name" autocomplete="off" spellcheck="false" autocapitalize="none" aria-label="Your site's name"></p>
  <button id="use-name">Use this name</button>
</section>

<section id="group-ask" hidden>
  <h2>Is <b id="group-host"></b> a group's site?</h2>
  <p>It has a group's key. If it's one of your groups, keep it. If it's your own site, it shouldn't have one, so it's
  taken away.</p>
  <button id="is-group">Yes, it's a group's site</button>
  <button id="not-group" class="secondary">No, it's my own site</button>
</section>

<ol id="log"></ol>
<p id="error" role="alert">${error ? escapeHtml(error) : ""}</p>
<button id="again" class="secondary" hidden>Try again</button>

<section id="ready" class="ready" hidden>
  <h2>Your site is ready</h2>
  <p>It's at <b id="address"></b>. Next, on your site, you make a passkey to sign in with (your face, fingerprint or phone PIN).</p>
  <p class="meta" id="slow" hidden>Cloudflare hasn't quite finished setting up its address. If your site says it can't
  provide a secure connection, wait a few minutes and reload that page: don't close it, as its address is your way in.</p>
  <a class="button" id="continue" href="/">Set up my site</a>
</section>

<p class="meta foot">This installer is part of afterwrd and its code is public:
<a href="https://github.com/${REPO}">github.com/${REPO}</a>. <a href="https://afterwrd.app/how-it-works/">How it works</a>.</p>
</main>
<script>
  const $ = (id) => document.getElementById(id);
  const logList = $("log");
  const tick = (li) => { if (li) { li.classList.add("done"); li.textContent = li.textContent.replace(/…$/, ""); } };
  const log = (text) => { tick(logList.lastElementChild); const li = document.createElement("li"); li.textContent = text; logList.append(li); };
  async function step(name, body = {}) {
    const res = await fetch("/step/" + name, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || "Something went wrong.");
    return data;
  }
  const waitFor = (button) => new Promise((resolve) => button.addEventListener("click", resolve, { once: true }));
  // A friend's link, brought from their site after the # (so it never reaches this installer's server): kept in this
  // browser (for a day, so it survives going off to make a Cloudflare account and coming back in another tab), and
  // handed on to the new site the same way, which opens "Add … as a friend?" once its owner has a passkey.
  const INVITE_RE = /^(https:\\/\\/[a-z0-9-]+\\.[a-z0-9-]+\\.workers\\.dev|http:\\/\\/localhost:\\d+)\\/_connect\\/[\\w-]{40,100}$/;
  const KEPT = "afterwrd-invite";
  const brought = new URLSearchParams(location.hash.slice(1));
  try {
    if (INVITE_RE.test(brought.get("invite") ?? "")) {
      localStorage.setItem(KEPT, JSON.stringify({ link: brought.get("invite"), name: (brought.get("name") ?? "").slice(0, 100), at: Date.now() }));
    }
  } catch {}
  if (location.hash) history.replaceState(null, "", location.pathname + location.search);
  let invite = null;
  let invitedAs = "";
  try {
    const kept = JSON.parse(localStorage.getItem(KEPT) || "null");
    if (kept && Date.now() - kept.at < 86400000 && INVITE_RE.test(kept.link)) { invite = kept.link; invitedAs = String(kept.name || ""); }
    else localStorage.removeItem(KEPT);
  } catch {}
  if (invite) $("invited").hidden = false;
  // An address to suggest, from the name the friend invited them by ("Bob Smith" → "bob-smith").
  // Names are tidied as they're typed, so "Sam Taylor" becomes sam-taylor rather than an error: accents
  // dropped, anything else that isn't a letter or number turned into a hyphen. A hyphen can end the box while typing
  // (the space before a surname), and finished() takes it off when the name is used.
  const tidy = (text) => text.normalize("NFKD").replace(/[\\u0300-\\u036f]/g, "").toLowerCase()
    .replace(/[^a-z0-9]+/g, "-").replace(/^-+/, "").slice(0, 63);
  const finished = (text) => tidy(text).replace(/-+$/, "");
  // The site is called afterwrd (its address afterwrd.<their name>.workers.dev), unless that's taken in the account.
  let name = "afterwrd";
  const preview = () => { $("preview").textContent = finished($("domain").value) || "your-name"; };
  for (const id of ["domain", "name"]) {
    $(id).addEventListener("input", () => {
      const box = $(id);
      const tidied = tidy(box.value);
      if (tidied !== box.value) box.value = tidied;
      if (id === "domain") { addressTouched = true; preview(); }
    });
  }
  // Their name, asked once: it fills in the address (until they change the address themselves), and goes on to the
  // new site's setup page, after the #, so that page has it ready. Starts as the name a friend invited them by.
  let addressTouched = false;
  const fromName = () => { if (!addressTouched) { $("domain").value = finished($("person").value).slice(0, 50).replace(/-+$/, ""); preview(); } };
  $("person").addEventListener("input", fromName);
  const showAddressBox = () => { $("address-box").hidden = false; $("change-address").hidden = true; };
  $("change-address").addEventListener("click", () => { showAddressBox(); $("domain").focus(); });

  async function install() {
    $("error").textContent = "";
    $("again").hidden = true;
    logList.textContent = "";
    try {
      log("Looking at your Cloudflare account…");
      const { accounts } = await step("accounts");
      if (!accounts.length) throw new Error("Cloudflare didn't share an account. Connect again and choose one.");
      let account = accounts[0];
      if (accounts.length > 1) {
        $("accounts").innerHTML = "";
        accounts.forEach((a, i) => {
          const label = document.createElement("label");
          label.className = "account";
          const radio = Object.assign(document.createElement("input"), { type: "radio", name: "account", value: a.id, checked: i === 0 });
          label.append(radio, document.createTextNode(a.name + (a.domain ? " (" + a.domain + ".workers.dev)" : "")));
          $("accounts").append(label);
        });
        $("choose").hidden = false;
        await waitFor($("use-account"));
        $("choose").hidden = true;
        account = accounts.find((a) => a.id === document.querySelector("input[name=account]:checked").value);
      }
      // Done looking: the tick stops the line reading as if it were still busy while they choose.
      tick(logList.lastElementChild);
      if (!$("person").value) $("person").value = invitedAs.trim().slice(0, 100);
      $("new-address").hidden = Boolean(account.domain);
      $("old-address").hidden = !account.domain;
      if (account.domain) $("old-address").querySelector("b").textContent = "afterwrd." + account.domain + ".workers.dev";
      fromName();
      $("naming").hidden = false;
      for (;;) {
        await waitFor($("use-person"));
        $("error").textContent = "";
        if (!$("person").value.trim()) { $("error").textContent = "Give your name."; continue; }
        if (account.domain) break;
        $("domain").value = finished($("domain").value);
        preview();
        if (!$("domain").value) {
          showAddressBox();
          $("error").textContent = "Choose an address for your site, using letters a to z, numbers and hyphens.";
          continue;
        }
        try {
          account.domain = (await step("name", { account: account.id, domain: $("domain").value })).domain;
          break;
        } catch (err) {
          // Usually someone else on Cloudflare has it already: open the address box, filled in, to change it.
          showAddressBox();
          $("error").textContent = err.message;
        }
      }
      $("naming").hidden = true;
      const ownerName = $("person").value.trim().slice(0, 100);
      $("error").textContent = "";
      log("Getting afterwrd ready…");
      let checked = await step("check", { account: account.id, name });
      while (checked.taken) {
        $("taken").textContent = checked.taken;
        if (!$("name").value) $("name").value = name;
        $("renaming").hidden = false;
        await waitFor($("use-name"));
        name = $("name").value = finished($("name").value);
        try {
          checked = await step("check", { account: account.id, name });
          $("error").textContent = "";
        } catch (err) {
          $("error").textContent = err.message;
        }
      }
      $("renaming").hidden = true;
      const { version, site } = checked;
      log("Copying afterwrd " + version + " to your account…");
      let jwt = null;
      for (let i = 0; i < 30 && !jwt; i++) ({ jwt } = await step("assets", { account: account.id, name, version }));
      if (!jwt) throw new Error("Couldn't finish uploading afterwrd's site files. Try again in a minute.");
      log("Setting up your site…");
      const { next } = await step("deploy", { account: account.id, name, version, jwt });
      log("Starting your site at " + new URL(site).host + "…");
      // Ready when afterwrd itself answers (asked from the installer's server, which can read the answer) and this
      // browser can get through to it too: a brand-new workers.dev name has no certificate for a few minutes, so going
      // on sooner shows "This site can't provide a secure connection". Up to about 12 minutes; then the button, and why.
      const reachable = () => fetch(site + "/_version", { mode: "no-cors", cache: "no-store", credentials: "omit" }).then(() => true, () => false);
      let answering = false, started = false, waitedOn = 0;
      for (let i = 0; i < 360 && !started; i++) {
        if (i) await new Promise((r) => setTimeout(r, 2000));
        answering ||= Boolean((await step("ready", { account: account.id, name }).catch(() => ({}))).ready);
        if (!answering) continue;
        started = await reachable();
        if (!started && ++waitedOn === 8) log("Cloudflare is still getting your new address ready. This can take a few minutes: keep this page open.");
      }
      tick(logList.lastElementChild);
      await step("finish").catch(() => {});
      $("address").textContent = new URL(site).host;
      const handOn = new URLSearchParams({ name: ownerName });
      if (invite) handOn.set("invite", invite);
      $("continue").href = next + "#" + handOn.toString();
      try { localStorage.removeItem(KEPT); } catch {}
      if (!started) {
        // Not through yet after all that: don't send them to an error page. The button (whose address carries the
        // setup code, so it's kept on this page) and what to do if it shows an error.
        $("slow").hidden = false;
        $("ready").hidden = false;
        return;
      }
      // Straight on to the new site. The "ready" box, with its button, shows only if the browser holds back the move:
      // shown first, it flashed up just as the page went.
      location.assign($("continue").href);
      setTimeout(() => { $("ready").hidden = false; }, 2500);
    } catch (err) {
      $("error").textContent = err.message;
      $("again").hidden = false;
    }
  }
  $("again").addEventListener("click", install);
  if (${connected && go}) {
    history.replaceState(null, "", "/");
    install();
  }
</script>
</body>
</html>`;
}

/**
 * Putting a site back as released (GET /repair): for when a friend's check finds its code changed, or it's broken.
 * Connect, choose the site, and the newest signed release goes over its code, keeping everything in it. It runs here,
 * not on the site, because a site whose code has changed can't be trusted to put itself right.
 */
function repairPage(connected, go, error) {
  return `<!doctype html>
<html lang="en-GB">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Put your site back as released · afterwrd</title>
<link rel="icon" href="data:,">
${STYLES}
</head>
<body>
<main>
<p class="brand" aria-label="afterwrd">afterw<svg class="o" viewBox="0 0 24 24" aria-hidden="true"><path d="M12 4a8 8 0 1 1-4.7 14.5L3.8 20l1.2-3.6A8 8 0 0 1 12 4z" fill="none" stroke="currentColor" stroke-width="3" stroke-linejoin="round"/></svg>rd</p>
<h1>Put your site back as released</h1>

<section id="start"${connected && go ? " hidden" : ""}>
  <p>If a friend's check found your site's code has changed, or your site has stopped working, this puts afterwrd's own
  signed code back on it. Your posts, photos, friends and settings stay as they are: only the code is replaced.</p>
  <p class="meta">It's done from here, not from your site, because a site whose code has changed can't be trusted to put
  itself right. Cloudflare will ask you to <b>Allow</b>; afterwrd's access runs out by itself within the hour, and nothing is kept.</p>
  <a class="button" id="connect" href="/connect?for=repair">Connect Cloudflare</a>
  <p class="meta">Afterwards, sign in to Cloudflare and look for anything you didn't do: see
  <a href="https://afterwrd.app/help/#checks">If a check finds something</a>.</p>
</section>

<section id="choose" hidden>
  <h2>Which site?</h2>
  <div id="sites"></div>
  <p class="meta">It gets afterwrd <b id="version"></b>, the newest signed release. If you updated your site in the last
  day or so to a release that isn't signed yet, wait a day and try again.</p>
  <button id="use-site">Put it back as released</button>
</section>

<section id="group-ask" hidden>
  <h2>Is <b id="group-host"></b> a group's site?</h2>
  <p>It has a group's key. If it's one of your groups, keep it. If it's your own site, it shouldn't have one, so it's
  taken away.</p>
  <button id="is-group">Yes, it's a group's site</button>
  <button id="not-group" class="secondary">No, it's my own site</button>
</section>

<ol id="log"></ol>
<p id="error" role="alert">${error ? escapeHtml(error) : ""}</p>
<button id="again" class="secondary" hidden>Try again</button>

<section id="ready" class="ready" hidden>
  <h2>Done</h2>
  <p><b id="address"></b> is running afterwrd's own code again. Your friends' sites check it again within a day or so.</p>
  <a class="button" id="open" href="/">Open your site</a>
</section>

<p class="meta foot">This is part of afterwrd and its code is public:
<a href="https://github.com/${REPO}">github.com/${REPO}</a>.</p>
</main>
<script>
  const $ = (id) => document.getElementById(id);
  const logList = $("log");
  const tick = (li) => { if (li) { li.classList.add("done"); li.textContent = li.textContent.replace(/…$/, ""); } };
  const log = (text) => { tick(logList.lastElementChild); const li = document.createElement("li"); li.textContent = text; logList.append(li); };
  async function step(name, body = {}) {
    const res = await fetch("/step/" + name, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || "Something went wrong.");
    return data;
  }
  const waitFor = (button) => new Promise((resolve) => button.addEventListener("click", resolve, { once: true }));
  async function repair() {
    $("error").textContent = "";
    $("again").hidden = true;
    logList.textContent = "";
    try {
      log("Looking for your afterwrd site…");
      const { sites } = await step("sites");
      if (!sites.length) throw new Error("There's no afterwrd site in the Cloudflare account you allowed. Connect again and choose the account your site is in.");
      tick(logList.lastElementChild);
      $("sites").innerHTML = "";
      sites.forEach((s, i) => {
        const label = document.createElement("label");
        label.className = "account";
        const radio = Object.assign(document.createElement("input"), { type: "radio", name: "site", value: String(i), checked: i === 0 });
        label.append(radio, document.createTextNode(new URL(s.site).host + (s.group ? " (a group's site)" : "")));
        $("sites").append(label);
      });
      const first = await step("repaircheck", { account: sites[0].account, name: sites[0].script });
      $("version").textContent = first.version;
      $("choose").hidden = false;
      await waitFor($("use-site"));
      $("choose").hidden = true;
      const chosen = sites[Number(document.querySelector("input[name=site]:checked").value)];
      const { version, site } = await step("repaircheck", { account: chosen.account, name: chosen.script });
      log("Copying afterwrd " + version + " to your account…");
      let jwt = null;
      for (let i = 0; i < 30 && !jwt; i++) ({ jwt } = await step("assets", { account: chosen.account, name: chosen.script, version }));
      if (!jwt) throw new Error("Couldn't finish uploading afterwrd's site files. Try again in a minute.");
      log("Putting it back on " + new URL(site).host + "…");
      let group = false;
      if (chosen.group) {
        // Whether it's a group's site is the owner's word, not the Worker's (a group's key could have been planted).
        $("group-host").textContent = new URL(site).host;
        $("group-ask").hidden = false;
        group = (await new Promise((resolve) => {
          $("is-group").addEventListener("click", () => resolve(true), { once: true });
          $("not-group").addEventListener("click", () => resolve(false), { once: true });
        }));
        $("group-ask").hidden = true;
      }
      const removed = [];
      let done;
      for (let i = 0; i < 20; i++) {
        done = await step("repair", { account: chosen.account, name: chosen.script, version, jwt, group });
        removed.push(...(done.removed ?? []));
        if (!done.more) break;
      }
      if (done.more) throw new Error("There are still more settings to remove than expected. Try again.");
      if (removed.length) log("Removed settings afterwrd doesn't use: " + removed.join(", ") + ". If you didn't add them, someone else did: sign in to Cloudflare and look at its Audit Log.");
      log("Waiting for it to answer…");
      for (let i = 0; i < 60; i++) {
        if ((await step("ready", { account: chosen.account, name: chosen.script }).catch(() => ({}))).ready) break;
        await new Promise((r) => setTimeout(r, 2000));
      }
      tick(logList.lastElementChild);
      await step("finish").catch(() => {});
      $("address").textContent = new URL(site).host;
      $("open").href = site;
      $("ready").hidden = false;
    } catch (err) {
      $("error").textContent = err.message;
      $("again").hidden = false;
    }
  }
  $("again").addEventListener("click", repair);
  if (${connected && go}) {
    history.replaceState(null, "", "/repair");
    repair();
  }
</script>
</body>
</html>`;
}
