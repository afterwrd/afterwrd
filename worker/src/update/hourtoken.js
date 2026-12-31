// An hour's Cloudflare connection, for the Update page (update.js) and groups (groupsites.js): the owner presses Connect,
// then Allow, and the token lives in a cookie that expires with it, which only this site's own pages can use. Nothing is
// kept beyond the hour, and afterwrd never asks for permission to make tokens of its own. The steps, all on the
// person's own site (the first three are connectflow.js's):
//   GET  /_cloudflare/start?back=<path>
//   GET  /_cloudflare/done#code=…&state=…
//   POST /_cloudflare/finish {code, state}  keeps the token in the cookie, and says where to go back to
//   POST /_cloudflare/disconnect         drops the token early
// A site in group mode serves none of this (index.js); only the owner reaches it on their own site.
import { SCOPES, OAUTH_VALUE_RE, tokenSeconds } from "./cloudflare.js";
import { connectFlow } from "./connectflow.js";
import { fromBase64Url, json, readCookie, readJson, toBase64Url, withCookie } from "../base/util.js";

// Both cookies are host-only. (workers.dev is a public suffix, so other Workers under the same account subdomain
// count as the same site: they're all afterwrd's own, and every POST here checks Origin exactly, which is what holds.)
const TOKEN_COOKIE = "cf_token";
const BACK_RE = /^\/(?![/\\])[\x21-\x7e]*$/; // a path on this site (never another site), as the browser would read it

const connect = connectFlow({
  at: "/_cloudflare/", cookie: "cf_connect", scopes: SCOPES,
  elsewhere: () => json({ error: "Start connecting from your own site." }, 403),
  words: { expired: "This connection has expired. Start again from your site.", notThis: "That isn't the connection this site started. Start again." },
});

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
  if (request.method === "GET" && path === "/start") {
    const back = url.searchParams.get("back") ?? "/";
    if (!BACK_RE.test(back)) return json({ error: "Unexpected details." }, 400);
    return connect.start(request, env, url, { kind: "connect", notes: [toBase64Url(new TextEncoder().encode(back))] });
  }
  if (request.method === "GET" && path === "/done") return connect.done();
  if (request.method !== "POST") return null;
  if (path === "/finish") return finish(request, env, url);
  if (path === "/disconnect") return withCookie(json({ ok: true }), `${TOKEN_COOKIE}=; Path=/; Max-Age=0; HttpOnly; Secure; SameSite=Strict`);
  return null;
}

async function finish(request, env, url) {
  const { refused, notes, exchange } = await connect.back(request, env, url, await readJson(request));
  if (refused) return refused;
  let data;
  try {
    data = await exchange();
  } catch (error) {
    return connect.refuse(error.message);
  }
  const back = new TextDecoder().decode(fromBase64Url(notes[0] ?? ""));
  return withCookie(connect.cleared(json({ back: BACK_RE.test(back) ? back : "/" })),
    `${TOKEN_COOKIE}=${data.access_token}; Path=/; Max-Age=${tokenSeconds(data)}; HttpOnly; Secure; SameSite=Strict`);
}
