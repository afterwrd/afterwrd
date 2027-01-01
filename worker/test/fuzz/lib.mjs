// What the random-input tests share: random choices that a seed repeats exactly, ways of spoiling a value, and people
// with real keys (software passkeys), so that what's spoilt starts as something that checks.
import { pathToFileURL } from "node:url";
export const code = await import(pathToFileURL(`${process.env.OUT}/fuzz.mjs`).href);
const { b64url, concat, encode, fingerprintOf, fromB64url, newKeyPair, publicKeyText, recoveryKey, newRecoveryCode, sha256, statementsChallenge, utf8 } = code.signed;

/** Random numbers a seed repeats (mulberry32). */
export function random(seed) {
  let a = seed >>> 0;
  const next = () => { a = (a + 0x6d2b79f5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
  const below = (n) => Math.floor(next() * n);
  const pick = (list) => list[below(list.length)];
  return { next, below, pick, chance: (p) => next() < p };
}

export const NASTY_TEXT = ["", " ", "\0", "\n", "\r\nSet-Cookie: a=b", "<script>alert(1)</script>", `"><img src=x onerror=alert(1)>`, `' onmouseover='x`, "javascript:alert(1)",
  "https://x\"onclick=alert(1)", "https://evil.example/');background:url(//evil.example", "//evil.example", "/\\evil.example", "/.//evil.example", "/\t/evil.example", "https:evil.example",
  "../../etc/passwd", "%00", "%2e%2e%2f", "%", "\ud800", "\udfff\ud800", "\u202e", "\u2028", "\ufeff", "__proto__", "constructor", "toString", "[object Object]", "null", "NaN", "-0", "1e309",
  "' OR 1=1 --", "${7*7}", "{{7*7}}", "&lt;", "&#34;", "@", "@@", "(((((((((", "\\", "$&", "$1", "a".repeat(5000), "@a ".repeat(2000), "https://a".repeat(800), "𝕏".repeat(500), "9999-99-99", "2026-02-30"];
export const NASTY = [null, true, false, 0, -0, -1, 1, 1.5, 2 ** 31, 2 ** 32, Number.MAX_SAFE_INTEGER, Number.MIN_SAFE_INTEGER, 8.64e12 + 1, 1e308, [], {}, [[]], [null], { toString: 1 }, { length: 1e9 }, { then: 1 }, ...NASTY_TEXT];

/** Text with something done to it: a character changed, cut, doubled, or something nasty put in. */
export function spoilText(r, text) {
  const at = r.below(text.length + 1);
  const to = at + r.below(Math.min(12, text.length - at + 1));
  switch (r.below(6)) {
    case 0: return text.slice(0, at) + String.fromCharCode(r.below(r.chance(0.8) ? 128 : 65536)) + text.slice(at + 1);
    case 1: return text.slice(0, at);
    case 2: return text.slice(0, at) + text.slice(to);
    case 3: return text.slice(0, to) + text.slice(at);
    case 4: return text.slice(0, at) + r.pick(NASTY_TEXT) + text.slice(at);
    default: return r.pick(NASTY_TEXT);
  }
}

const places = (v, out = []) => {
  if (v && typeof v === "object") for (const k of Object.keys(v)) { out.push([v, k]); places(v[k], out); }
  return out;
};
/** A copy of `value` (JSON) with one to three places spoilt: another type, a nasty value, gone, doubled, swapped. */
export function spoil(r, value) {
  const top = { v: structuredClone(value) };
  for (let i = 1 + r.below(3); i > 0; i--) {
    const all = places(top);
    const [o, k] = r.pick(all);
    const was = o[k];
    switch (r.below(7)) {
      case 0: o[k] = structuredClone(r.pick(NASTY)); break;
      case 1: if (Array.isArray(o)) o.splice(Number(k), 1); else if (o !== top) delete o[k]; break;
      case 2: o[k] = typeof was === "string" ? spoilText(r, was) : typeof was === "number" ? was + r.pick([1, -1, 86400, -86400, 2 ** 40, 0.5]) : structuredClone(r.pick(NASTY)); break;
      case 3: { const [p, j] = r.pick(all); o[k] = structuredClone(p[j]); break; }
      case 4: if (Array.isArray(was)) o[k] = [...was, ...structuredClone(was)]; else o[k] = [structuredClone(was)]; break;
      case 5: if (was && typeof was === "object" && !Array.isArray(was)) Object.defineProperty(was, r.pick(["__proto__", "constructor", "extra", "toString"]), { value: structuredClone(r.pick(NASTY)), enumerable: true, configurable: true, writable: true }); else o[k] = r.pick(NASTY_TEXT); break;
      default: if (Array.isArray(was)) was.reverse(); else if (typeof was === "string") o[k] = spoilText(r, was); else o[k] = structuredClone(r.pick(NASTY));
    }
  }
  return top.v;
}

// --- people with real keys -------------------------------------------------------------------------------------------------

function der(raw) {
  const int = (b) => { let i = 0; while (i < b.length - 1 && b[i] === 0) i++; b = b.subarray(i); return b[0] & 0x80 ? concat(new Uint8Array([0]), b) : b; };
  const x = int(raw.subarray(0, 32)), y = int(raw.subarray(32));
  const body = concat(new Uint8Array([2, x.length]), x, new Uint8Array([2, y.length]), y);
  return concat(new Uint8Array([0x30, body.length]), body);
}
async function softPasskey(origin) {
  const kp = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"]);
  const jwk = await crypto.subtle.exportKey("jwk", kp.publicKey);
  const cose = concat(new Uint8Array([0xa5, 1, 2, 3, 0x26, 0x20, 1, 0x21, 0x58, 0x20]), fromB64url(jwk.x), new Uint8Array([0x22, 0x58, 0x20]), fromB64url(jwk.y));
  const id = b64url(crypto.getRandomValues(new Uint8Array(16)));
  return { passkey: { id, key: b64url(cose), origin }, async sign(statements) {
    const nonce = b64url(crypto.getRandomValues(new Uint8Array(24)));
    const client = utf8(JSON.stringify({ type: "webauthn.get", challenge: await statementsChallenge(nonce, statements), origin, crossOrigin: false }));
    const auth = concat(await sha256(utf8(new URL(origin).hostname)), new Uint8Array([5, 0, 0, 0, 0]));
    const raw = new Uint8Array(await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, kp.privateKey, concat(auth, await sha256(client))));
    return { credential: id, nonce, statements, response: { authenticatorData: b64url(auth), clientDataJSON: b64url(client), signature: b64url(der(raw)) } };
  } };
}
/** Someone at `origin`, with an identity, a hosting key and a browser key their passkey allowed, as at `at`. */
export async function person(origin, at) {
  const pk = await softPasskey(origin);
  const hosting = await newKeyPair();
  const first = encode({ v: 2, kind: "identity", seq: 0, prev: null, origin, passkeys: [pk.passkey], recovery: (await recoveryKey(newRecoveryCode())).publicKey, hosting: await publicKeyText(hosting.publicKey) });
  const id = await fingerprintOf("identity", first);
  const browser = await newKeyPair();
  const key = await publicKeyText(browser.publicKey);
  const delegation = encode({ v: 2, kind: "delegation", person: id, key, origin, expires: at + 300 * 86400 });
  const proof = await pk.sign([id, await fingerprintOf("delegation", delegation)]);
  const chain = [{ bytes: first, sig: { passkey: proof } }];
  return { id, origin, pk, chain, hosting: hosting.privateKey, hostingText: await publicKeyText(hosting.publicKey), browser: { privateKey: browser.privateKey, publicKey: key },
    state: await code.chains.readIdentity(chain, () => 0, at), delegations: { [key]: { bytes: b64url(delegation), proof } },
    /** A record of theirs as their site passes it on, stamped at `when`. */
    async write(fields, content, when) {
      const made = await code.records.makeRecord({ author: id, ...fields }, content, this.browser);
      return { fp: made.fp, sent: { ...made.sent, stamp: await code.makeStamp(hosting.privateKey, made.fp, when) } };
    } };
}

// --- running ----------------------------------------------------------------------------------------------------------------

const MS = Number(process.env.MS ?? 4000); // how long each part runs
const SLOW = 400; // one answer taking longer than this is a finding (a site answers one request at a time)
const only = process.env.ONLY;
const found = new Map();
/** Runs `part` with a fresh random each time until its time is up. What it throws is a finding. */
export async function fuzz(name, part) {
  if (only && only !== name) return;
  const base = process.env.SEED ? Number(process.env.SEED) : (Math.random() * 2 ** 32) >>> 0;
  const until = Date.now() + MS;
  let n = 0;
  const kinds = new Map();
  const once = process.env.SEED && process.env.ONLY && process.env.ONCE;
  do {
    const seed = (base + n++) >>> 0;
    const start = performance.now();
    let trouble = null;
    try { await part(random(seed)); } catch (error) { trouble = error; }
    const took = performance.now() - start;
    if (!trouble && took > SLOW) trouble = new Error(`slow: over ${SLOW} ms`);
    if (trouble) {
      const frames = [...String(trouble.stack).matchAll(/^ +at (?:async )?([\w.$]+) \(/gm)].map((m) => m[1]).filter((f) => !/^(Object|Array|RegExp|String|must|fuzz|Date|html|Intl)/.test(f));
      const key = `${trouble.message.slice(0, 160)} @ ${frames.slice(0, 3).join(" < ") || "the rule"}`;
      const k = kinds.get(key) ?? { n: 0, seed, stack: trouble.stack };
      k.n++;
      kinds.set(key, k);
    }
  } while (!once && Date.now() < until);
  console.log(`${kinds.size ? "FAIL" : "PASS"}  ${name}: ${n.toLocaleString("en-GB")} tries`);
  for (const [key, k] of kinds) { console.log(`        ${k.n}x  ${key}\n             again: ONLY=${name} SEED=${k.seed} ONCE=1`); if (once) console.log(k.stack); }
  if (kinds.size) found.set(name, kinds);
}
export const finish = () => { console.log(found.size ? "Something was found (see above)." : "Nothing found."); process.exit(found.size ? 1 : 0); };
export const must = (ok, message) => { if (!ok) throw new Error(message); };
