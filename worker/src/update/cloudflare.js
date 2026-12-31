// Cloudflare's own sign-in (OAuth 2.0 with PKCE, as a public client: no secret), in place of a token the owner would make
// by hand: the link to its Allow page, and swapping the code it sends back for a token. The ways a site uses it all go
// through connectflow.js; what's kept of them is hourtoken.js's (an hour, in a cookie) and lastinggrant.js's (until it's
// turned off). The installer at install.afterwrd.app (central/) uses these too, so this file stays small and imports
// little.
//
// A site sends the browser straight to Cloudflare's Allow page, with an address it builds itself (allowLink), so
// nothing else ever chooses what's asked for or the PKCE challenge (security review 2026-11 M11). Cloudflare only sends
// people back to the one address registered for afterwrd, https://afterwrd.app/connect/: a static page
// (installer/connect.html) that forwards them to the site `state` names, which is the only thing that holds the PKCE
// secret and so the only thing that can use the code. Before it does, for a site this browser hasn't connected
// before, it shows the address and asks: a look-alike site can't be told apart any other way (M10).
import pkg from "../../package.json";
import { randomToken, sha256, toBase64Url } from "../base/util.js";
import { API } from "./deploy.js";
import { standIn } from "../base/testing.js";

/** The sign-in app ("OAuth client") afterwrd asks Cloudflare through. (Earlier ones: lastinggrant.js.) */
export const CLIENT_ID = pkg.afterwrd.cloudflareClient;
export const RELAY = `https://${pkg.afterwrd.site}/connect/`;
// What Connect asks Cloudflare for: making, changing and deleting Workers (afterwrd's own, and groups'; "Workers Editor" can't make a new one, so a fresh
// install or a new group needs "Workers Admin"), making databases, and reading the account's workers.dev name.
export const SCOPES = "workers-scripts.admin d1.write account-settings.read";
export const TOKEN_ENDPOINT = "https://dash.cloudflare.com/oauth2/token";
const AUTHORIZE = "https://dash.cloudflare.com/oauth2/auth";
const RETRY_MS = 1000; // how long a reader waits before asking Cloudflare's API again after it stumbles
/** The shape of anything Cloudflare's sign-in hands over: a one-time code, an access token, a refresh token. */
export const OAUTH_VALUE_RE = /^[A-Za-z0-9._~+/=-]{8,1024}$/;

/**
 * Whether a connection is being started from this site's own pages (or typed in), never by a link on another site: one
 * someone else started could end in the steps that follow it running by themselves. `also`: others that may.
 * @param {Request} request @param {string[]} [also]
 */
export function fromHere(request, also = []) {
  const from = request.headers.get("Sec-Fetch-Site");
  return !from || ["same-origin", "none", ...also].includes(from);
}

/** How long to keep an hour's token: just short of what Cloudflare gives it, so a step never starts with one about to expire. */
export const tokenSeconds = (data) => Math.max(60, Math.min(Number(data.expires_in) || 3600, 3600) - 60);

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
  return { verifier, state, link: authorizeLink({ to: RELAY, scope, state, challenge }) };
}

/**
 * The address of Cloudflare's Allow page, for the app the code is swapped with (exchangeCode). `to`: where Cloudflare
 * sends the browser back to, one of the addresses registered for the app.
 * @param {{ to: string, scope: string, state: string, challenge: string }} ask
 */
export function authorizeLink({ to, scope, state, challenge }) {
  const link = new URL(AUTHORIZE);
  link.searchParams.set("response_type", "code");
  link.searchParams.set("client_id", CLIENT_ID);
  link.searchParams.set("redirect_uri", to);
  link.searchParams.set("scope", scope);
  link.searchParams.set("state", state);
  link.searchParams.set("code_challenge", challenge);
  link.searchParams.set("code_challenge_method", "S256");
  return link;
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
