// The owner's identity chain (docs/signed-conversations.md, section 1; own_identity): the next document after the last,
// a passkey's proof as the browser sends it, and adding a signed document to it. Also a group's site's own chain
// (groupidentity.js), which reads the same way. The flows that make the changes are keyroutes.js's.
import { moveOf, parseIdentity } from "../signed/identitychain.js";
import { readChain, seenTimes } from "../signed/identities.js";
import { b64url, encode, fingerprintOf } from "../../public/static/signed.js";
import { now } from "../base/util.js";
import { forgetHostingKey, heldHostingKeys } from "./hostingkey.js";

/** A passkey's proof from what the browser sent back (auth's credentialJSON) for `statements` under `nonce`. */
export function proofFrom(response, nonce, statements) {
  const r = response?.response ?? {};
  return { credential: String(response?.id ?? ""), nonce, statements,
    response: { authenticatorData: r.authenticatorData, clientDataJSON: r.clientDataJSON, signature: r.signature, ...(r.userHandle ? { userHandle: r.userHandle } : {}) } };
}

/** The next identity document after `own`'s last: `fields` over what's in effect now. */
export async function nextDocument(own, fields) {
  const { current } = own.state;
  return encode({ v: 2, kind: "identity", seq: own.chain.length, prev: await fingerprintOf("identity", own.chain.at(-1).bytes),
    origin: current.origin, passkeys: current.passkeys, recovery: current.recovery, hosting: current.hosting, ...fields });
}

/**
 * Adds `entry` ({bytes, sig}) to the owner's identity (or, on a group's site, the group's) if the chain still reads
 * cleanly with it, and only if no one else added one meanwhile. Returns the identity as it reads now, or null. The
 * owner's groups aren't told here: the owner's own changes tell them (keyroutes.js tellGroups); a group's site is in none.
 */
export async function appendDocument(env, own, entry) {
  // At this address, only a hosting key this site holds: one it couldn't sign with would cut it off from everyone.
  const doc = parseIdentity(entry.bytes);
  if (!doc || (doc.origin === own.state.current.origin && doc.hosting !== own.state.current.hosting
    && !(await heldHostingKeys(env)).includes(doc.hosting))) return null;
  const fp = await fingerprintOf("identity", entry.bytes);
  const chain = [...own.chain, entry];
  const at = now();
  const state = await readChain(env.DB, chain, await seenTimes(env.DB, chain), at, { own: true });
  if (!state || state.problem) return null;
  const stored = JSON.stringify(chain.map(({ bytes, sig }) => ({ bytes: b64url(bytes), sig })));
  const move = moveOf(state);
  const [updated] = await env.DB.batch([
    env.DB.prepare("UPDATE own_identity SET chain = ? WHERE id = 1 AND json_array_length(chain) = ?").bind(stored, own.chain.length),
    env.DB.prepare("INSERT OR IGNORE INTO identity_seen (fp, first_seen) VALUES (?, ?)").bind(fp, at),
    // Where the owner is moving (or has moved), kept beside it so friends' calls can be told cheaply (caller.js).
    env.DB.prepare("UPDATE own_identity SET moving_to = ?, moving_at = ? WHERE id = 1 AND json_array_length(chain) = ?")
      .bind(move?.to ?? null, move?.at ?? null, chain.length),
  ]);
  if (!updated.meta.changes) return null;
  forgetHostingKey(); // a new hosting key waiting: when it takes effect (hostingKey)
  return state;
}
