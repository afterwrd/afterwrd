// Small helpers used all over: the answers a route gives, page data and refusals, time, text, hashing and encoding,
// ids and cookies. A helper another file would need goes here, not in a copy of its own.
// (Which version is newer is in version.js, and the check of the site's own key in objects.js.)

// --- time -----------------------------------------------------------------------------------------------------------

/** Seconds in an hour and in a day. A limit that a test shrinks goes through limits.js (rateWindow, dayOf) instead. */
export const HOUR = 3600;
export const DAY = 86400;

/** The time now, in seconds. */
export const now = () => Math.floor(Date.now() / 1000);

// --- answers --------------------------------------------------------------------------------------------------------

/** A reply to another site: its JSON body and HTTP status, for json(). @typedef {[object, number]} Answer */

export function json(data, status = 200) {
  // Never kept by a cache in between (a self-hosted site may have a proxy in front): much of it is the owner's alone.
  return new Response(JSON.stringify(data), { status, headers: { "Content-Type": "application/json", "Cache-Control": "no-store" } });
}

/**
 * What a handler of another site's call came to, as the reply: `{ error, status }` says no with that status (and the
 * body is just `{ error }`); anything else is the body, with 200. The house way for these handlers (architecture.md).
 */
export function answered(result) {
  if (result?.error === undefined) return json(result);
  const { status = 400, ...body } = result;
  return json(body, status);
}

/** A page as the reply: `body` is its HTML, as text or as a view draws it (views/html.js). */
export function htmlResponse(body, status = 200) {
  return new Response(String(body), { status, headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" } });
}

// --- page data and refusals -----------------------------------------------------------------------------------------

// Every signed-in page is a loader and a view (src/views/). The loader gathers what the page shows and returns it as
// plain data, which could be sent as JSON just as it is; the view turns that into HTML and does nothing else. So the
// data must never carry a key or a hash of one: these are the columns that hold them.
const SECRET_FIELDS = new Set(["their_key", "key_hash", "setup", "token_hash", "session_hash", "privateJwk", "p256dh", "refresh_token", "access_token", "auto_key", "auto_refresh"]);

/**
 * A page's data, as its loader returns it. When testing (CHECK_PAGE_DATA, which test/e2e/run.sh sets on every site)
 * it's checked first: plain values, arrays and objects only (no HTML, Maps, Responses or database handles), and no
 * secret columns, so the end-to-end tests catch a page that would leak something if its data were ever served as it is.
 */
export function pageData(env, data) {
  if (env?.CHECK_PAGE_DATA) checkPlain(data, "data");
  return data;
}

function checkPlain(value, path, seen = new Set()) {
  if (value === null || value === undefined) return;
  const type = typeof value;
  if (type === "string" || type === "boolean" || (type === "number" && Number.isFinite(value))) return;
  if (type !== "object") throw new Error(`Page data isn't plain at ${path} (${type})`);
  if (seen.has(value)) return;
  seen.add(value);
  if (Array.isArray(value)) {
    value.forEach((item, i) => checkPlain(item, `${path}[${i}]`, seen));
    return;
  }
  const proto = Object.getPrototypeOf(value);
  if (proto !== Object.prototype && proto !== null) throw new Error(`Page data isn't plain at ${path} (${proto?.constructor?.name})`);
  for (const [key, item] of Object.entries(value)) {
    if (SECRET_FIELDS.has(key)) throw new Error(`Page data carries a secret at ${path}.${key}`);
    checkPlain(item, `${path}.${key}`, seen);
  }
}

/**
 * An action saying no: what to tell the person, and the HTTP status. Actions (the code that changes things: a
 * comment, a post, approving a friend) take plain values and return plain results, and know nothing about forms,
 * redirects or pages; they throw a Refusal when they won't or can't. The web side around each one reads the form or
 * JSON, and turns the result into a redirect, a page or JSON, and a Refusal into its message page or {error}. So an
 * API could call the same actions. Anything else thrown is a fault, as before.
 */
export class Refusal extends Error {
  /** `more`: anything else the answer says, beside the message (as JSON: {error, ...more}). */
  constructor(message, status = 400, more = null) {
    super(message);
    this.status = status;
    this.more = more;
  }
}

/**
 * Whether `error` was made to be told to the owner: a `Refusal`, or what another site answered or didn't (`callError`,
 * sites.js): both have a `status`. Anything else thrown is a fault in afterwrd's own code or database, which is
 * logged (errors.js) and never shown as words.
 * @param {unknown} error
 */
export const isSaid = (error) => Number.isInteger(/** @type {any} */ (error)?.status);

/** A connection or group row without its keys (or a group's setup code, until it's claimed), for a page. */
export const withoutKeys = (row) => {
  if (!row) return row;
  const { their_key, key_hash, setup, ...rest } = row;
  return rest;
};

// --- text -----------------------------------------------------------------------------------------------------------

const ENTITIES = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&#34;", "'": "&#39;" };

export function escape(text) {
  return String(text).replace(/[&<>"']/g, (c) => ENTITIES[c]);
}

/**
 * A name as given (by a person, or a site for them), trimmed and cut to 100 characters, or `fallback` if there isn't one.
 * @param {unknown} name
 * @param {string} [fallback]
 */
export const cleanName = (name, fallback = "Someone") => (typeof name === "string" && name.trim() ? name.trim().slice(0, 100) : fallback);

/** A person's words as they are kept: line breaks as \n, nothing around them; "" if it isn't text. */
export const cleanText = (/** @type {unknown} */ text) => (typeof text === "string" ? text.replace(/\r\n?/g, "\n").trim() : "");

/**
 * A request's JSON body as an object, or {} if it has none, isn't JSON, or isn't an object (so what it should have said
 * is missing, and the caller says so in its own words; a body of `null` is not a crash).
 * @param {Request} request @returns {Promise<any>}
 */
export async function readJson(request) {
  const data = await request.json().catch(() => null);
  return data && typeof data === "object" && !Array.isArray(data) ? data : {};
}

// --- hashing and encoding -------------------------------------------------------------------------------------------

/** Bytes as lower-case hex. */
export const toHex = (/** @type {Uint8Array} */ bytes) => [...bytes].map((b) => b.toString(16).padStart(2, "0")).join("");

/** A fresh secret of `bytes` random bytes, as hex. */
export const randomHex = (bytes = 32) => toHex(crypto.getRandomValues(new Uint8Array(bytes)));

/** A fresh secret: `bytes` (32 unless said) random bytes, base64url. */
export function randomToken(bytes = 32) {
  return toBase64Url(crypto.getRandomValues(new Uint8Array(bytes)));
}

/**
 * The SHA-256 of some text or bytes.
 * @param {string | BufferSource} data
 */
export async function sha256(data) {
  return new Uint8Array(await crypto.subtle.digest("SHA-256", typeof data === "string" ? new TextEncoder().encode(data) : data));
}

/**
 * The SHA-256 of some text or bytes, as hex.
 * @param {string | BufferSource} data
 */
export async function sha256Hex(data) {
  return toHex(await sha256(data));
}

/**
 * Whether two secrets are the same, without the time taken saying how much of them matched (each is hashed first, and
 * every byte of the hashes is compared). A key the site's objects are called with is checked by objects.js checkKey.
 * @param {string} a @param {string} b
 */
export async function sameSecret(a, b) {
  const [x, y] = await Promise.all([a, b].map((s) => crypto.subtle.digest("SHA-256", new TextEncoder().encode(s))));
  const u = new Uint8Array(x), v = new Uint8Array(y);
  let diff = 0;
  for (let i = 0; i < u.length; i++) diff |= u[i] ^ v[i];
  return diff === 0;
}

// btoa and atob want one character per byte: String.fromCharCode(...bytes) in a piece at a time, as a big file's
// bytes would be too many arguments for it at once.
function binaryString(/** @type {Uint8Array} */ bytes) {
  let binary = "";
  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return binary;
}

/** Bytes as standard base64 (with + and /, and = at the end). */
export function toBase64(/** @type {Uint8Array} */ bytes) {
  return btoa(binaryString(bytes));
}

/** Standard base64 as bytes. */
export function fromBase64(/** @type {string} */ text) {
  return Uint8Array.from(atob(text), (c) => c.charCodeAt(0));
}

/** Bytes as base64url: nothing in it is changed by escaping, and no = at the end. */
export function toBase64Url(/** @type {Uint8Array} */ bytes) {
  return toBase64(bytes).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

export function fromBase64Url(/** @type {string} */ text) {
  return fromBase64(text.replace(/-/g, "+").replace(/_/g, "/"));
}

// --- ids ------------------------------------------------------------------------------------------------------------

// A person's id, an item's id, a record's or a key's fingerprint and an Ed25519 public key are all one shape: 32 bytes in
// base64url, 43 characters with no padding. Whatever arrives from someone else that should be one is tested with these
// before it's kept or put in a query, so every such value is held to the same strictness. Don't write the pattern out
// again. (public/static/records.js and signed.js, which the browser shares, have their own.)

/** The 43 characters, to build a longer pattern from: ``new RegExp(String.raw`^/posts/(${ID_PATTERN})$`)``. */
export const ID_PATTERN = "[A-Za-z0-9_-]{43}";

/** Exactly an id, and nothing else. */
const ID_RE = new RegExp(`^${ID_PATTERN}$`);

/** Whether `value` is text that is exactly an id (a number, an array or a missing value is not). @returns {value is string} */
export const isId = (/** @type {unknown} */ value) => typeof value === "string" && ID_RE.test(value);

/** `value` if it is an id, else null. @returns {string | null} */
export const idOrNull = (/** @type {unknown} */ value) => (isId(value) ? value : null);

// --- cookies --------------------------------------------------------------------------------------------------------

/** The value of the cookie `name` the request carries, or null. */
export function readCookie(/** @type {Request} */ request, /** @type {string} */ name) {
  const found = (request.headers.get("Cookie") ?? "").split(";").map((c) => c.trim()).find((c) => c.startsWith(`${name}=`));
  return found ? found.slice(name.length + 1) : null;
}

/** `response` with one more cookie set (`cookie` is the whole Set-Cookie value). */
export function withCookie(/** @type {Response} */ response, /** @type {string} */ cookie) {
  const out = new Response(response.body, response);
  out.headers.append("Set-Cookie", cookie);
  return out;
}
