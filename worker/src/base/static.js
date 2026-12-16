// Static files (public/: the scripts, stylesheet and fonts the pages use), each checked against the release before
// it's sent. Every request for one comes through here (run_worker_first in wrangler.jsonc), and the hash of every
// file is built into this code (scripts/asset-hashes.mjs), so checking that the code matches a release covers these
// files too: a changed file is refused, and the page breaks visibly instead of running something else. (Provided
// Cloudflare sends every request here: a friend's check, src/update/checks.js, makes sure it does.)
import HASHES from "../../generated/asset-hashes.json";
import { sha256Hex } from "./util.js";

// The static files anyone may have without signing in, as the router serves them (app.js), and so the ones a friend's
// check (checks.js siteFiles) doesn't expect the sign-in redirect for. The fonts, so the sign-in pages can use them
// (open-licensed, and they say nothing about the site); and the home-screen app's manifest, icons and service worker,
// which phones fetch without the session and are the same for every site. (A check goes by the checking site's own
// list: a file made public in a later release would be reported by friends' sites that haven't updated yet.)
export const PUBLIC_FONT = /^\/static\/fonts\/[\w-]+\.woff2$/;
export const PUBLIC_APP = /^\/static\/app\/(manifest\.webmanifest|icon-(180|192|512)\.png|push-sw\.js)$/;
// And the signing code (docs/signed-conversations.md), which the sign-in page uses to make this browser's key:
// code only, the same for every site.
export const PUBLIC_SIGNING = /^\/static\/(signed|browserkey)\.js$/;
export const isPublicStatic = (/** @type {string} */ pathname) => PUBLIC_FONT.test(pathname) || PUBLIC_APP.test(pathname) || PUBLIC_SIGNING.test(pathname);

// A service worker this site didn't make (something that ran here for a moment registered its own, which would
// otherwise keep answering this browser's pages after the site was put right): its update check, which browsers make
// at least daily and straight to the site, gets one that removes itself and reloads the pages it had (security review
// 2026-11 M13). The site's own is only ever /static/app/push-sw.js.
const UNREGISTER_WORKER = `self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (event) => event.waitUntil((async () => {
  await self.registration.unregister();
  for (const client of await self.clients.matchAll({ type: "window" })) client.navigate(client.url);
})()));`;

/**
 * The answer to a browser fetching a service worker that isn't the site's own (app.js asks first, before anything
 * else, signed in or not), or null if this request isn't one.
 * @param {Request} request @param {URL} url
 */
export function strangeWorker(request, url) {
  if (request.headers.get("Service-Worker") !== "script" || url.pathname === "/static/app/push-sw.js") return null;
  return new Response(UNREGISTER_WORKER, { headers: { "Content-Type": "text/javascript; charset=utf-8", "Cache-Control": "no-store" } });
}

export async function serveStatic(request, env, hashes = HASHES) {
  const url = new URL(request.url);
  const { pathname } = url;
  const expected = Object.hasOwn(hashes, pathname) ? hashes[pathname] : null;
  if (!expected) return new Response("Not found", { status: 404 });
  // Asked for by its fingerprint (views/assets.js asset), the file can be kept for good: that address only ever has
  // these contents, checked below before they're sent. Any other address is checked by the browser each time.
  const pinned = url.searchParams.get("v") === expected.slice(0, 16);
  // The fonts are named in the stylesheet, so their addresses can't carry a fingerprint: they're kept a week. (Give a
  // font a new file name if it ever changes, or browsers may show the old one for up to a week.)
  const font = pathname.startsWith("/static/fonts/");
  // The file's own hash is its ETag. A browser asking whether its copy (checked when it was sent) is still current
  // gets an answer without the file being read again.
  const headers = { "Cache-Control": pinned ? "private, max-age=31536000, immutable" : font ? "private, max-age=604800" : "private, no-cache",
    ETag: `"${expected}"` };
  const asked = (request.headers.get("If-None-Match") ?? "").split(",").map((t) => t.trim().replace(/^W\//, ""));
  if (asked.includes(`"${expected}"`)) return new Response(null, { status: 304, headers });

  const asset = await env.ASSETS.fetch(new Request(request.url)); // the whole file, never a 304 or part of it
  if (!asset.ok) return new Response("Not found", { status: 404 });
  const body = await asset.arrayBuffer();
  if ((await sha256Hex(body)) !== expected) {
    console.error(`${pathname} doesn't match the release, so it wasn't sent.`);
    return new Response("This file isn't the one this version of afterwrd was released with, so it wasn't sent.",
      { status: 500, headers: { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" } });
  }
  headers["Content-Type"] = asset.headers.get("Content-Type") ?? "application/octet-stream";
  return new Response(request.method === "HEAD" ? null : body, { headers });
}
