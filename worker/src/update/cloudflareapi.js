// Calling Cloudflare's API with a token someone allowed. Two kinds, so what only looks can't change anything:
// cloudflareReader (a friend's check of a site) and cloudflareWriter (installing, updating, groups, getting back in).
// Each is made for one token, and carries where its calls go: Cloudflare, or, on this computer, a test's stand-in.
//
// Cloudflare's API stumbles now and then for a minute or so (a 5xx, often a 504 with no answer in it): a read is asked
// once more after a moment, as a check or an update shouldn't take a passing hiccup for something about the site. A
// change isn't, as one that timed out may still have happened.
import { standIn } from "../base/testing.js";

const API = "https://api.cloudflare.com/client/v4";
const RETRY_MS = 1000;

/** What a call came to: its `result`. Throws, in Cloudflare's words, with its `status`, if it says no. @param {Response} response */
async function resultOf(response) {
  const data = await response.json().catch(() => ({}));
  if (response.ok && data.success !== false) return data.result;
  const said = data.errors?.map((e) => e.message).join("; ");
  const words = said ? `Cloudflare said: ${said}`
    : response.status >= 500 ? `Cloudflare didn't answer properly (HTTP ${response.status})` : `Cloudflare said: HTTP ${response.status}`;
  throw Object.assign(new Error(/[.!?]$/.test(words) ? words : `${words}.`), { status: response.status });
}

/**
 * Reading: `get(path)`, the answer's `result`, and `call(path)`, the whole response as it came (a Worker's code).
 * `here`: this site's own origin. `fetcher` is for tests.
 * @param {string} token @param {any} env @param {string} here @param {typeof fetch} [fetcher]
 */
export function cloudflareReader(token, env, here, fetcher = fetch) {
  const base = standIn(env, here, "CLOUDFLARE_API_URL", API);
  /** @param {string} path */
  const call = (path) => fetcher(base + path, { headers: { Authorization: `Bearer ${token}` } });
  /** @param {string} path @returns {Promise<any>} */
  const get = async (path) => {
    try {
      return await resultOf(await call(path));
    } catch (error) {
      if (error.status && error.status < 500) throw error;
      await new Promise((resolve) => setTimeout(resolve, RETRY_MS));
      return resultOf(await call(path));
    }
  };
  return { call, get };
}

/**
 * Reading, and `send(method, path, body)`: a change, sent once. `body`: a form as it is, anything else as JSON. `as`:
 * another token for this one call (uploading a Worker's site files has one of its own).
 * @param {string} token @param {any} env @param {string} here @param {typeof fetch} [fetcher]
 */
export function cloudflareWriter(token, env, here, fetcher = fetch) {
  const base = standIn(env, here, "CLOUDFLARE_API_URL", API);
  /** @param {string} method @param {string} path @param {any} [body] @param {{ as?: string }} [options] @returns {Promise<any>} */
  const send = async (method, path, body, { as = token } = {}) => {
    const json = body !== undefined && !(body instanceof FormData);
    return resultOf(await fetcher(base + path, { method, headers: { Authorization: `Bearer ${as}`, ...(json && { "Content-Type": "application/json" }) },
      ...(body !== undefined && { body: json ? JSON.stringify(body) : body }) }));
  };
  return { ...cloudflareReader(token, env, here, fetcher), send };
}

/** @typedef {ReturnType<typeof cloudflareReader>} CloudflareReader */
/** @typedef {ReturnType<typeof cloudflareWriter>} CloudflareWriter */
