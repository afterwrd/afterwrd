// Writers' browser keys, as records arriving here are checked against them (recordcheck.js lookups): who a writer is
// (their identity) and which of their keys may sign (a delegation their passkey signed). The owner's own come from
// owner/browserkeys.js; anyone else's are sent beside what they signed (sentDelegationOf), and kept (keepKnown) only
// once something that key signed has been taken, as proof its person holds it.
import { identityState } from "./identities.js";
import { checkDelegation } from "./identitychain.js";
import { decode, fromB64url } from "../../public/static/signed.js";
import { now } from "../base/util.js";
import { ownIdentity } from "../owner/owner.js";

/** How records here find writers' identities and browser keys (recordcheck.js lookups). */
export function lookupsFor(env) {
  return {
    async identityOf(person) {
      const own = await ownIdentity(env.DB);
      if (own?.person === person) return own.state;
      return identityState(env, person);
    },
    async delegationOf(key) {
      // The owner's keys only while they may sign here (signing out ends one at once); their keys that have stopped are
      // kept in known_delegations only to pass on with what they signed before (browserkeys.js rememberOwn).
      const mine = await env.DB.prepare("SELECT bytes, proof FROM delegations WHERE key = ?").bind(key).first()
        ?? await env.DB.prepare(`SELECT bytes, proof FROM known_delegations WHERE key = ?
          AND person != COALESCE((SELECT person FROM own_identity WHERE id = 1), '')`).bind(key).first();
      return mine ? { bytes: String(mine.bytes), proof: JSON.parse(String(mine.proof)) } : null;
    },
  };
}

/**
 * A writer's delegation as their site sent it beside what they signed ({bytes, proof}): checked against their identity
 * as allowing `key`. Returns {key, person, bytes, proof, expires}, or null. Nothing is kept: a delegation only says the
 * person's passkey vouched for a key, not that they hold it, so it's kept (keepKnown) once something that key signed has
 * been taken, never before.
 */
export async function sentDelegationOf(env, person, delegation, key) {
  const state = await identityState(env, person);
  const bytes = typeof delegation?.bytes === "string" ? fromB64url(delegation.bytes) : null;
  if (!state || !bytes || !key || (await checkDelegation(bytes, delegation.proof, state, now())) !== key) return null;
  const { expires } = decode(bytes);
  return { key, person, bytes: delegation.bytes, proof: delegation.proof, expires };
}

/** `lookups` that find `sent` (sentDelegationOf) for its own key before anything kept here. */
export function withDelegation(lookups, sent) {
  return { ...lookups, delegationOf: async (key) => (sent && key === sent.key ? { bytes: sent.bytes, proof: sent.proof } : lookups.delegationOf(key)) };
}

/**
 * Keeps `sent` (sentDelegationOf) to pass on with what its key signed, once something it signed has been taken here:
 * that proves its person holds the key. Never over another person's delegation for the same key.
 * @param {D1Database} db
 */
export async function keepKnown(db, sent) {
  if (!sent) return;
  await db.prepare(`INSERT INTO known_delegations (key, person, bytes, proof, expires_at, learnt_at)
    VALUES (?, ?, ?, ?, ?, CAST(strftime('%s', 'now') AS INTEGER))
    ON CONFLICT(key) DO UPDATE SET bytes = excluded.bytes, proof = excluded.proof, expires_at = excluded.expires_at,
      learnt_at = excluded.learnt_at WHERE known_delegations.person = excluded.person`)
    .bind(sent.key, sent.person, sent.bytes, JSON.stringify(sent.proof), sent.expires).run();
}
