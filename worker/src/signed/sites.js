// Helpers for talking to other sites: their addresses, reading what a site answers (`fetchAnswer`, for every call to
// another site), and unsigned calls (for what isn't about anyone: an invite's name, a group's invite link and ping).
// Calls between friends' sites are signed (calls.js), and their answers are read the same way.
import { testingHere } from "../base/testing.js";
const TIMEOUT_MS = 8000;
const MAX_REPLY = 2_000_000;

/**
 * An error fit to show the owner, for what another site answered (or didn't): `status` is what it answered (0: nothing at
 * all), and `more` is anything else about the answer that a caller may read (`retry`, `bare`).
 * @param {string} message @param {number} status @param {Record<string, any>} [more]
 */
export function callError(message, status, more = {}) {
  return Object.assign(new Error(message), { status, ...more });
}

/** An https site address as an origin, or null. http on this computer only when testing (testing.js testingHere). */
export function siteOrigin(text, env) {
  try {
    const url = new URL(String(text));
    const local = url.protocol === "http:" && testingHere(env, url.origin);
    // No trailing dot: "https://you.example." is the same site as "https://you.example", but wouldn't compare equal.
    if ((url.protocol === "https:" || local) && !url.username && !url.password && !url.hostname.endsWith(".")) return url.origin;
  } catch {}
  return null;
}

export const host = (origin) => new URL(origin).host;

/**
 * Where a pasted link (a friend's invite, a group's) goes, alone or in the message it came in (the first link there):
 * the site's origin and the token in its path, which `pattern` picks out (its first group). Or what's wrong with it: "unreadable" (not a link of that kind, or not a
 * site address) or "own" (a link to `url`'s own site).
 * @param {string} link @param {URL} url this site's address @param {any} env @param {RegExp} pattern
 * @returns {{ origin: string, token: string } | { problem: "unreadable" | "own" }}
 */
export function linkTarget(link, url, env, pattern) {
  let parsed;
  try {
    parsed = new URL((/https?:\/\/\S+/i.exec(link)?.[0] ?? link.trim()).replace(/[.,;:!?)\]>'"”’]+$/, ""));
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
 * Calls the site at `origin` (`init`: how, as fetch takes it) and reads its answer: the one place another site's answer
 * is read. JSON; whatever else a site answers (null, a list, a number) counts as saying nothing. Throws a callError
 * fit to show the owner: status 0 if the site couldn't be reached, or sent more than `maxReply` (not an answer, so as
 * if it hadn't answered at all); otherwise its refusal's own words (cut short), or "<site> answered <status>." when it
 * had none of its own (`bare`), with `retry` from a 429 that says when to try again (allowances.js).
 * @param {string} origin
 * @param {string} path
 * @param {{ method?: string, headers?: Record<string, string>, body?: string | null, timeout?: number, maxReply?: number }} [options]
 * @returns {Promise<Record<string, any>>}
 */
export async function fetchAnswer(origin, path, { timeout = TIMEOUT_MS, maxReply = MAX_REPLY, ...init } = {}) {
  let response;
  try {
    response = await fetch(origin + path, { ...init, redirect: "manual", signal: AbortSignal.timeout(timeout) });
  } catch {
    throw callError(`Couldn't reach ${host(origin)}.`, 0);
  }
  let data = {};
  try {
    data = JSON.parse(await readLimited(response, maxReply));
  } catch (error) {
    if (/** @type {any} */ (error)?.tooBig) throw callError(`${host(origin)} sent too much.`, 0);
  }
  if (!data || typeof data !== "object" || Array.isArray(data)) data = {};
  if (!response.ok) {
    const said = typeof data.error === "string";
    throw callError(said ? data.error.slice(0, 300) : `${host(origin)} answered ${response.status}.`, response.status,
      { ...(!said && { bare: true }), ...(response.status === 429 && Number.isSafeInteger(data.retry) && { retry: data.retry }) });
  }
  return data;
}

/**
 * Calls another site, unsigned, JSON both ways (the answer is read as `fetchAnswer` does); throws with a message fit to
 * show the owner, and `status`: what their site answered (0: no answer).
 * @param {string} origin
 * @param {string} path
 * @param {{ timeout?: number }} [options]
 * @returns {Promise<Record<string, any>>}
 */
export function callSite(origin, path, { timeout } = {}) {
  return fetchAnswer(origin, path, { timeout });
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
