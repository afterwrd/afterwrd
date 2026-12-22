// The owner's browser keys (docs/signed-conversations.md, section 1; `delegations`): the keys allowed to sign for the
// owner, each for 30 days from signing in on that browser, by a delegation its passkey signs. The private halves never
// come here. Made at sign-in (auth.js) and when setting up signing (keyroutes.js). The checks go in this order, and
// stay together here so a new caller can't skip one: the delegation fits (delegationFits), the browser holds the key
// (holdsKey), the passkey's proof checks against the owner's identity as it is now (keepDelegation), then it's kept.
import { checkDelegation } from "../signed/identitychain.js";
import { b64url, checkAs, decode, encode, fromB64url } from "../../public/static/signed.js";
import { isId, now } from "../base/util.js";
import { ownIdentity, ownPerson } from "./owner.js";

export const DELEGATION_SECONDS = 30 * 86400; // as long as a session

/** A delegation for `browserKey` to sign for the owner from now for 30 days; null without an identity or a proper key. */
export async function loginDelegation(env, url, browserKey) {
  if (!isId(browserKey)) return null;
  const person = await ownPerson(env.DB);
  if (!person) return null;
  return encode({ v: 2, kind: "delegation", person, key: browserKey, origin: url.origin, expires: now() + DELEGATION_SECONDS });
}

/**
 * A delegation a browser sent back (base64url): the bytes if it's one this site would have made (its owner, its
 * address, no longer than 30 days from now), null if not. The passkey's signature is checked by the caller.
 */
export async function sentDelegation(env, url, text) {
  const bytes = typeof text === "string" && text.length < 2048 ? fromB64url(text) : null;
  const person = bytes && (await ownPerson(env.DB));
  return person && delegationFits(bytes, url, person) ? bytes : null;
}

/**
 * Whether the browser asking for `bytes` (a delegation) holds the key it names: it signs the delegation itself, as
 * "delegation", with that key (`possession`). So a passkey only ever lets sign a key the browser it's used in has.
 */
export async function holdsKey(bytes, possession) {
  const key = bytes && decode(bytes)?.key;
  return typeof key === "string" && typeof possession === "string" && checkAs("delegation", key, bytes, possession);
}

/** Whether a delegation's bytes are for `person`, at this site's address, for a browser key, for 30 days at most. */
export function delegationFits(bytes, url, person) {
  const d = bytes && decode(bytes);
  if (!d || d.v !== 2 || d.kind !== "delegation" || d.person !== person || d.origin !== url.origin || !isId(d.key)) return false;
  return Number.isSafeInteger(d.expires) && d.expires <= now() + DELEGATION_SECONDS + 600 && d.expires >= now();
}

/**
 * Keeps a delegation once its passkey's proof checks against the owner's identity as it is now (so a passkey that
 * isn't the identity's, or has been removed from it, can sign in but not sign). Returns {person, expires} or null.
 */
export async function keepDelegation(env, { bytes, proof, credentialId, sessionHash }) {
  const own = await ownIdentity(env.DB);
  if (!own) return null;
  const key = await checkDelegation(bytes, proof, own.state, now());
  if (!key) return null;
  const { expires } = decode(bytes);
  await env.DB.batch([
    env.DB.prepare("DELETE FROM delegations WHERE expires_at < ?").bind(now()),
    env.DB.prepare(`INSERT OR REPLACE INTO delegations (key, bytes, proof, credential_id, session_hash, expires_at, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?)`).bind(key, b64url(bytes), JSON.stringify(proof), credentialId, sessionHash, expires, now()),
    rememberOwn(env, own.person, key, b64url(bytes), proof, expires),
  ]);
  return { person: own.person, expires };
}

/**
 * A copy of a delegation of the owner's, kept for good in known_delegations: once the browser key stops signing (signed
 * out, removed, or its 30 days over) its row in `delegations` goes, but readers still need it to check what it signed
 * before, and so does a site the owner moves to. It never lets the key sign here again (delegations.js lookupsFor).
 */
export function rememberOwn(env, person, key, bytes, proof, expires) {
  return env.DB.prepare("INSERT OR REPLACE INTO known_delegations (key, person, bytes, proof, expires_at, learnt_at) VALUES (?, ?, ?, ?, ?, CAST(strftime('%s', 'now') AS INTEGER))")
    .bind(key, person, bytes, JSON.stringify(proof), expires);
}

/**
 * The delegation allowing browser key `key` to sign for the owner here now, as it goes beside what that key signed
 * ({bytes, proof}); null if there is none, or it has run out (signing out ends one at once).
 * @param {D1Database} db @param {string} key
 */
export async function ownDelegation(db, key) {
  const row = await db.prepare("SELECT bytes, proof FROM delegations WHERE key = ? AND expires_at > ?").bind(key, now()).first();
  return row ? { bytes: String(row.bytes), proof: JSON.parse(String(row.proof)) } : null;
}

/**
 * The delegation for browser key `key` as this site holds it, to pass on with what that key signed: the owner's, even one
 * that has stopped signing (rememberOwn keeps it), or one another site sent (delegations.js keepKnown). null if neither.
 * @param {D1Database} db @param {string} key
 */
export async function heldDelegation(db, key) {
  const row = await db.prepare("SELECT bytes, proof FROM delegations WHERE key = ?1 UNION ALL SELECT bytes, proof FROM known_delegations WHERE key = ?1 LIMIT 1")
    .bind(key).first();
  return row ? { bytes: String(row.bytes), proof: JSON.parse(String(row.proof)) } : null;
}
