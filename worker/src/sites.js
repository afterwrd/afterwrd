// Helpers for talking to other sites: their addresses, and unsigned calls (for what isn't about anyone: a friend link's
// name, groups until step 6). Calls between friends' sites are signed (calls.js).
const TIMEOUT_MS = 8000;
const MAX_REPLY = 2_000_000;

/** An https site address as an origin, or null. http on this computer only when testing (ALLOW_LOCAL_SITES). */
export function siteOrigin(text, env) {
  try {
    const url = new URL(String(text));
    const local = env?.ALLOW_LOCAL_SITES === "1" && url.protocol === "http:" && ["localhost", "127.0.0.1"].includes(url.hostname);
    // No trailing dot: "https://you.example." is the same site as "https://you.example", but wouldn't compare equal.
    if ((url.protocol === "https:" || local) && !url.username && !url.password && !url.hostname.endsWith(".")) return url.origin;
  } catch {}
  return null;
}

export const host = (origin) => new URL(origin).host;

/**
 * Where a pasted link (a friend link, a group's invite) goes: the site's origin and the token in its path, which
 * `pattern` picks out (its first group). Or what's wrong with it: "unreadable" (not a link of that kind, or not a
 * site address) or "own" (a link to `url`'s own site).
 * @param {string} link @param {URL} url this site's address @param {any} env @param {RegExp} pattern
 * @returns {{ origin: string, token: string } | { problem: "unreadable" | "own" }}
 */
export function linkTarget(link, url, env, pattern) {
  let parsed;
  try {
    parsed = new URL(link.trim());
  } catch {
    return { problem: "unreadable" };
  }
  const origin = siteOrigin(parsed.origin, env);
  const match = pattern.exec(parsed.pathname);
  if (!origin || !match) return { problem: "unreadable" };
  if (origin === url.origin) return { problem: "own" };
  return { origin, token: match[1] };
}

/**
 * Calls another site, JSON both ways; throws with a message fit to show the owner, and `status`: what their site
 * answered (0: no answer).
 * @param {string} origin
 * @param {string} path
 * @param {{ timeout?: number }} [options]
 * @returns {Promise<Record<string, any>>}
 */
export async function callSite(origin, path, { timeout = TIMEOUT_MS } = {}) {
  let response;
  try {
    response = await fetch(origin + path, {
      redirect: "manual",
      signal: AbortSignal.timeout(timeout),
    });
  } catch {
    throw Object.assign(new Error(`Couldn't reach ${host(origin)}.`), { status: 0 }); // status: what their site answered
  }
  let data = {};
  try {
    data = JSON.parse(await readLimited(response, MAX_REPLY));
  } catch (error) {
    // More than a site ever sends isn't an answer: as if it hadn't answered at all.
    if (/** @type {any} */ (error)?.tooBig) throw Object.assign(new Error(`${host(origin)} sent too much.`), { status: 0 });
  }
  // Whatever else a site answers (null, a list, a number) counts as saying nothing.
  if (!data || typeof data !== "object" || Array.isArray(data)) data = {};
  if (!response.ok) {
    throw Object.assign(new Error(typeof data.error === "string" ? data.error.slice(0, 300) : `${host(origin)} answered ${response.status}.`),
      { status: response.status });
  }
  return data;
}

export async function readLimited(response, limit) {
  return new TextDecoder().decode(await readBytesLimited(response, limit));
}

/** A reply's bytes, read a piece at a time and stopped as soon as it's over `limit` (throws, with `tooBig`). */
export async function readBytesLimited(response, limit) {
  const reader = response.body?.getReader();
  if (!reader) return new Uint8Array();
  const parts = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > limit) {
      await reader.cancel();
      throw Object.assign(new Error("Reply too big."), { tooBig: true });
    }
    parts.push(value);
  }
  return new Uint8Array(await new Blob(parts).arrayBuffer());
}
