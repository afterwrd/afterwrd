// Connecting to Cloudflare: afterwrd asks for a one-hour token through Cloudflare's own sign-in (OAuth 2.0 with
// PKCE, as a public client: no secret) instead of a token the owner makes by hand. Used by the installer at
// install.afterwrd.app (central/), the Update page (update.js) and groups (groupsites.js). Nothing is kept beyond the hour:
// the token lives in a cookie that expires with it, which only this site's own pages can use, and afterwrd never
// asks for permission to make tokens of its own.
//
// The site sends the browser straight to Cloudflare's Allow page, with an address it builds itself (allowLink), so
// nothing else ever chooses what's asked for or the PKCE challenge (security review 2026-11 M11). Cloudflare only sends
// people back to the one address registered for afterwrd, https://afterwrd.app/connect/: a static page
// (installer/connect.html) that forwards them to the site `state` names, which is the only thing that holds the PKCE
// secret and so the only thing that can use the code. Before it does, for a site this browser hasn't connected
// before, it shows the address and asks: a look-alike site can't be told apart any other way (M10). The steps, all on
// the person's own site:
//   GET  /_cloudflare/start?back=<path>  a fresh PKCE secret and state in a short cookie, and a page saying what
//                                        Cloudflare will ask (views/cloudflare.js), with the button that goes there
//   GET  /_cloudflare/done#code=…&state=…  back through the relay: a tiny page posts the code to…
//   POST /_cloudflare/finish {code, state}  checks the state against the cookie, swaps the code for the token (sending
//                                        the PKCE secret), keeps the token in a cookie, and says where to go back to
//   POST /_cloudflare/disconnect         drops the token early
// A site in group mode serves none of this (index.js); only the owner reaches it on their own site.
import pkg from "../../package.json";
import { allowPage, donePage } from "../views/cloudflare.js";
import { fromBase64Url, htmlResponse, json, randomToken, readCookie, sha256, toBase64Url, withCookie, readJson } from "../base/util.js";
import { API } from "./deploy.js";
import { standIn } from "../base/testing.js";

// The sign-in app ("OAuth client") afterwrd asks Cloudflare through. Earlier ones (package.json cloudflareClientsBefore,
// oldest first) keep working for what they were given: a lasting permission is renewed with the app that was allowed
// (grantClient). So moving to a new app never ends anyone's automatic updates or friends' checks.
export const CLIENT_ID = pkg.afterwrd.cloudflareClient;
export const EARLIER_CLIENTS = /** @type {string[]} */ (pkg.afterwrd.cloudflareClientsBefore ?? []);
/** The app a lasting permission must be renewed with: the one noted when it was given, or else the first. */
export const grantClient = (noted) => (noted === CLIENT_ID || EARLIER_CLIENTS.includes(noted) ? noted : EARLIER_CLIENTS[0] ?? CLIENT_ID);
export const RELAY = `https://${pkg.afterwrd.site}/connect/`;
// What Connect asks Cloudflare for: making, changing and deleting Workers (afterwrd's own, and groups'; "Workers Editor" can't make a new one, so a fresh
// install or a new group needs "Workers Admin"), making databases, and reading the account's workers.dev name.
export const SCOPES = "workers-scripts.admin d1.write account-settings.read";
const TOKEN_ENDPOINT = "https://dash.cloudflare.com/oauth2/token";
const AUTHORIZE = "https://dash.cloudflare.com/oauth2/auth";
// Both cookies are host-only. (workers.dev is a public suffix, so other Workers under the same account subdomain
// count as the same site: they're all afterwrd's own, and every POST here checks Origin exactly, which is what holds.)
const START_COOKIE = "cf_connect";
const TOKEN_COOKIE = "cf_token";
const START_SECONDS = 600;
const RETRY_MS = 1000; // how long a reader waits before asking Cloudflare's API again after it stumbles
const BACK_RE = /^\/(?![/\\])[\x21-\x7e]*$/; // a path on this site (never another site), as the browser would read it
/** The shape of anything Cloudflare's sign-in hands over: a one-time code, an access token, a refresh token. */
export const OAUTH_VALUE_RE = /^[A-Za-z0-9._~+/=-]{8,1024}$/;

/** The link that starts connecting, coming back to `back` (a path here) once it's done. */
export const connectLink = (back) => `/_cloudflare/start?back=${encodeURIComponent(back)}`;

/** The token from an earlier Connect, while it lasts; null if there isn't one. */
export function connectedToken(request) {
  const token = readCookie(request, TOKEN_COOKIE);
  return token && OAUTH_VALUE_RE.test(token) ? token : null;
}

/** The token a step uses: the connected one. Throws if there isn't one. */
export function tokenFor(request) {
  const token = connectedToken(request);
  if (!token) throw new Error("Connect Cloudflare first.");
  return token;
}

/** The connection's steps, for the paths under /_cloudflare/; null for anything else. */
export async function handleCloudflare(request, env, url) {
  const path = url.pathname.slice("/_cloudflare".length);
  if (request.method === "GET" && path === "/start") return start(request, url);
  if (request.method === "GET" && path === "/done") return htmlResponse(donePage("/_cloudflare/finish"));
  if (request.method !== "POST") return null;
  if (path === "/finish") return finish(request, env, await readJson(request));
  if (path === "/disconnect") return withCookie(json({ ok: true }), `${TOKEN_COOKIE}=; Path=/; Max-Age=0; HttpOnly; Secure; SameSite=Strict`);
  return null;
}

async function start(request, url) {
  // Only from this site's own pages (or typed in), never a link on another site: a connection someone else started
  // could end in the auto-run that follows it.
  const from = request.headers.get("Sec-Fetch-Site");
  if (from && from !== "same-origin" && from !== "none") return json({ error: "Start connecting from your own site." }, 403);
  const back = url.searchParams.get("back") ?? "/";
  if (!BACK_RE.test(back)) return json({ error: "Unexpected details." }, 400);
  const { verifier, state, link } = await allowLink(`${url.origin}/_cloudflare/done`, SCOPES);
  // Lax, so the cookie comes along when the relay page sends the browser back here.
  return withCookie(htmlResponse(allowPage("connect", link, url.host)),
    `${START_COOKIE}=${state}.${verifier}.${toBase64Url(new TextEncoder().encode(back))}; Path=/; Max-Age=${START_SECONDS}; HttpOnly; Secure; SameSite=Lax`);
}

async function finish(request, env, body) {
  const started = readCookie(request, START_COOKIE) ?? "";
  const [state, verifier, backEncoded] = started.split(".");
  const clear = `${START_COOKIE}=; Path=/; Max-Age=0; HttpOnly; Secure; SameSite=Lax`;
  if (!state || !verifier || !backEncoded) return withCookie(json({ error: "This connection has expired. Start again from your site." }, 400), clear);
  if (typeof body.state !== "string" || body.state !== state) return withCookie(json({ error: "That isn't the connection this site started. Start again." }, 400), clear);
  if (typeof body.code !== "string" || !OAUTH_VALUE_RE.test(body.code)) return withCookie(json({ error: "Cloudflare didn't send a code." }, 400), clear);
  const back = new TextDecoder().decode(fromBase64Url(backEncoded));
  let data;
  try {
    data = await exchangeCode(env, body.code, verifier, new URL(request.url).origin);
  } catch (error) {
    return withCookie(json({ error: error.message }, 400), clear);
  }
  // Kept just short of the hour Cloudflare gives it, so a step never starts with a token about to expire.
  const seconds = Math.max(60, Math.min(Number(data.expires_in) || 3600, 3600) - 60);
  const done = withCookie(json({ back: BACK_RE.test(back) ? back : "/" }), clear);
  return withCookie(done, `${TOKEN_COOKIE}=${data.access_token}; Path=/; Max-Age=${seconds}; HttpOnly; Secure; SameSite=Strict`);
}

/**
 * Cloudflare's Allow page, asking for `scope`, with a fresh PKCE secret: { verifier, state, link }. Built here, so
 * afterwrd.app's relay, which Cloudflare sends the browser back through, never sees the challenge on the way out, and
 * only ever passes on a code it can't use (security review 2026-11 M11). `state` says where the relay sends the browser
 * on: `<random>~<to, base64url>`, `to` being an address on this site (installer/connect.html checks it's one of
 * afterwrd's return paths on a workers.dev address).
 * @param {string} to @param {string} scope
 */
export async function allowLink(to, scope) {
  const { verifier, challenge } = await pkce();
  const state = `${randomToken(24)}~${toBase64Url(new TextEncoder().encode(to))}`;
  const link = new URL(AUTHORIZE);
  link.searchParams.set("response_type", "code");
  link.searchParams.set("client_id", CLIENT_ID); // the app this site swaps the code with (exchangeCode)
  link.searchParams.set("redirect_uri", RELAY);
  link.searchParams.set("scope", scope);
  link.searchParams.set("state", state);
  link.searchParams.set("code_challenge", challenge);
  link.searchParams.set("code_challenge_method", "S256");
  return { verifier, state, link };
}

/** A fresh PKCE secret, its challenge (what Cloudflare is shown) and a state to match the return against. */
export async function pkce() {
  const verifier = randomToken(48);
  const state = randomToken(24);
  const challenge = toBase64Url(await sha256(verifier));
  return { verifier, state, challenge };
}

/** Swaps Cloudflare's one-time code for the token (sending the PKCE secret); throws with a message to show. */
export async function exchangeCode(env, code, verifier, origin, redirectUri = RELAY) {
  // When testing on this computer, a stand-in for Cloudflare's token endpoint.
  const endpoint = standIn(env, origin, "OAUTH_TOKEN_URL", TOKEN_ENDPOINT);
  const response = await fetch(endpoint, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ grant_type: "authorization_code", code, redirect_uri: redirectUri, client_id: CLIENT_ID, code_verifier: verifier }),
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok || typeof data.access_token !== "string") {
    throw new Error(`Cloudflare didn't finish connecting: ${data.error_description || data.error || `HTTP ${response.status}`}`);
  }
  if (!OAUTH_VALUE_RE.test(data.access_token)) throw new Error("Cloudflare's token isn't in a form this site can use.");
  return data;
}

/**
 * Runs `refresh` (swapping a grant's refresh token for a new access token) with no other refresh of the grant `name`
 * going at once, from any request on any of the site's isolates: if two ran together, both would send the same refresh
 * token, Cloudflare would refuse whichever came second (a refresh token works once), and that refusal would look like
 * the grant being taken away, so it would be forgotten (security review 2026-12 J4). One that finds another under way
 * waits for it (up to 10 seconds), then runs, and should read what that one kept first. Null if it waited that long.
 * @template T @param {D1Database} db @param {string} name @param {() => Promise<T>} refresh @returns {Promise<T | null>}
 */
export async function oneRefresh(db, name, refresh) {
  const key = `refreshing_${name}`;
  for (let tries = 0; tries < 40; tries++) {
    const at = Math.floor(Date.now() / 1000);
    const mine = `${at}:${crypto.randomUUID()}`;
    // (One left by a request that stopped part-way is taken over after a minute.)
    const took = await db.prepare(`INSERT INTO settings (key, value) VALUES (?1, ?2)
      ON CONFLICT (key) DO UPDATE SET value = ?2 WHERE CAST(settings.value AS INTEGER) < ?3`).bind(key, mine, at - 60).run();
    if (took.meta?.changes) {
      try {
        return await refresh();
      } finally {
        await db.prepare("DELETE FROM settings WHERE key = ? AND value = ?").bind(key, mine).run();
      }
    }
    await new Promise((done) => setTimeout(done, 250));
  }
  return null;
}

/**
 * A lasting grant's refresh token swapped for a new access token: automatic updates' (autoconnect.js) and friends' checks'
 * (checkgrant.js), each one at a time (oneRefresh). `client` is the app noted when it was given (grantClient). Returns
 * { access, refresh, scope, expiresIn } (`refresh`, the new refresh token, is to be kept first: the old one may not
 * work again; null if Cloudflare gave none), or { refused } if Cloudflare didn't give one (`refused`: it said no to the
 * grant, 400 or 401, so it's no use any more; otherwise it may only have stumbled).
 * @param {any} env @param {string} origin @param {string} refresh @param {string | null} client
 * @returns {Promise<{ access?: string, refresh?: string | null, scope?: unknown, expiresIn?: unknown, refused?: boolean }>}
 */
export async function refreshGrant(env, origin, refresh, client) {
  const endpoint = standIn(env, origin, "OAUTH_TOKEN_URL", TOKEN_ENDPOINT);
  const response = await fetch(endpoint, {
    method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ grant_type: "refresh_token", refresh_token: refresh, client_id: grantClient(client) }),
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok || typeof data.access_token !== "string" || !OAUTH_VALUE_RE.test(data.access_token)) {
    return { refused: response.status === 400 || response.status === 401 };
  }
  return { access: data.access_token, refresh: typeof data.refresh_token === "string" && OAUTH_VALUE_RE.test(data.refresh_token) ? data.refresh_token : null,
    scope: data.scope, expiresIn: data.expires_in };
}

/**
 * Reading Cloudflare's API with a token someone allowed (a friend's check, recover.js): { call, getJSON }. `here` is this
 * site's own origin (on this computer, a test's stand-in API); `fetcher` is for tests. getJSON throws with Cloudflare's
 * words if it says no.
 * @param {string} token @param {any} env @param {string} here @param {typeof fetch} [fetcher]
 */
export function cloudflareReader(token, env, here, fetcher = fetch) {
  const base = standIn(env, here, "CLOUDFLARE_API_URL", API);
  /** @param {string} path */
  const call = (path) => fetcher(base + path, { headers: { Authorization: `Bearer ${token}` } });
  // Asked once more after a moment if Cloudflare's API stumbles (a 5xx, or no answer): it does now and then, for a
  // minute or so, and a check shouldn't report a passing hiccup as something about the site.
  /** @param {string} path */
  const once = async (path) => {
    const response = await call(path);
    const data = await response.json().catch(() => ({}));
    if (!response.ok || data.success === false) {
      throw Object.assign(new Error(`Cloudflare said: ${data.errors?.map((e) => e.message).join("; ") || `HTTP ${response.status}`}.`),
        { status: response.status });
    }
    return data;
  };
  /** @param {string} path @returns {Promise<any>} */
  const getJSON = async (path) => {
    try {
      return await once(path);
    } catch (error) {
      if (error.status && error.status < 500) throw error;
      await new Promise((resolve) => setTimeout(resolve, RETRY_MS));
      return once(path);
    }
  };
  return { call, getJSON };
}
