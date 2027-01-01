// Identities (docs/signed-conversations.md, section 1): checking who signed something, without trusting
// whoever passed it along. Pure checks: callers fetch, store and remember when they first saw each document.
//
// A person is a chain of identity documents. The first one's fingerprint is their id, for good. Each document lists:
//   passkeys   [{id, key, origin}]  the owner's passkeys: credential id, COSE public key (base64url) and the site
//                                   address it was made at (passkeys only work at the address they were made at)
//   recovery   an Ed25519 public key, worked out from the recovery code the owner keeps off the site
//   hosting    the site's own Ed25519 key: signs list heads, receipts and calls, never anything as the owner
//   origin     the site's address now
// and `seq` (0, 1, 2…) and `prev` (the fingerprint of the one before; null for the first).
//
// A change takes effect:
//   at once      if it only adds passkeys, signed by a current passkey (a new device's passkey starts signing when a
//                device that already signs lets it).
//                (A new hosting key is not one of these: it waits 7 days, below, so a stolen passkey can't swap it out of
//                the owner's sight; security review 2026-11 H2.) Except: a person's new hosting key alone, signed with BOTH the recovery key and the hosting key before it, also
//                takes effect at once (security review 2026-12 A1): for the owner taking their site back from someone
//                who got into their Cloudflare account and may have copied the key, who doesn't have the recovery code.
//   after 7 days anything else (removing a passkey, a new hosting key, a new recovery key, a new address, closing) or anything else signed
//                with the recovery key. The 7 days run from when the identity's own site FIRST SAW the change, never from a
//                time written in it, so backdating can't skip them. Meanwhile it's "pending", and a cancel (the document
//                before it, again) puts things back. A change made with a passkey can be cancelled by any passkey from
//                before it or the recovery key; one made with the recovery key only by the recovery key. So someone who
//                has stolen a passkey can't stop the owner using their recovery code to remove it.
//                Every other site (a reader) waits for the identity's own site to say the change has taken effect there
//                (`confirmed`: identities.js confirmFrom), however long it has waited itself: otherwise a reader that
//                didn't hear of a cancel in time would let a change the owner cancelled take effect, for good (security
//                review 2026-11 M1). Until then the change is pending there too, and a cancel still cancels it.
//
// A group has no devices of its own: its identity documents list no passkeys and no recovery key,
// but name its `owner` (the person who made it), whose passkeys (as their identity has them) or recovery key sign it and
// every change to it, under the same rules. The owner never changes. A reader checks a group's chain with its owner's
// identity beside it (readIdentity's `owner`).
//
// A passkey signs by signing a WebAuthn challenge made from a list of fingerprints (statementsChallenge in signed.js),
// so one prompt can sign an identity document and a browser key's delegation together. Its proof:
//   {credential, nonce, statements: [fingerprint…], response: {authenticatorData, clientDataJSON, signature, userHandle?}}
import { verifyAuthenticationResponse } from "@simplewebauthn/server";
import { checkAs, decode, fingerprintOf, fromB64url, statementsChallenge } from "../../public/static/signed.js";
import { isId } from "../base/util.js";

export let SLOW_SECONDS = 7 * 86400;
/** Local test sites only (testing.js, TEST_SLOW_SECONDS): a shorter wait, so a test can see one end. */
export function testSlowSeconds(seconds) {
  if (Number.isSafeInteger(seconds) && seconds > 0) SLOW_SECONDS = seconds;
}
const B64URL_RE = /^[A-Za-z0-9_-]+$/;
const MAX_PASSKEYS = 20;
const MAX_DOCUMENT = 4096;

/** @typedef {{ id: string, key: string, origin: string }} Passkey */
/** @typedef {{ v: 2, kind: "identity", seq: number, prev: string | null, origin: string, passkeys: Passkey[], recovery?: string, hosting: string, owner?: string, closed?: true, cancels?: string }} IdentityDoc */
/** @typedef {{ credential: string, nonce: string, statements: string[], response: { authenticatorData: string, clientDataJSON: string, signature: string, userHandle?: string } }} PasskeyProof */
/** @typedef {{ passkey?: PasskeyProof, recovery?: string, hosting?: string }} Signature `hosting`: by the hosting key before it */
/** @typedef {{ bytes: Uint8Array, sig: Signature }} SignedDoc */

const isOrigin = (o) => {
  try { const u = new URL(o); return u.origin === o && (u.protocol === "https:" || u.hostname === "localhost" || u.hostname === "127.0.0.1"); }
  catch { return false; }
};

/** The document in `bytes` if it's a well-formed identity document; null if not. @returns {IdentityDoc | null} */
export function parseIdentity(bytes) {
  if (!(bytes instanceof Uint8Array) || bytes.length > MAX_DOCUMENT) return null;
  const d = decode(bytes);
  if (!d || d.v !== 2 || d.kind !== "identity" || !Number.isSafeInteger(d.seq) || d.seq < 0) return null;
  if (d.seq === 0 ? d.prev !== null : !isId(d.prev)) return null;
  if (!isOrigin(d.origin) || !isId(d.hosting)) return null;
  if (d.owner !== undefined) {
    // A group's: its owner signs for it, so it has no passkeys or recovery key of its own.
    if (!isId(d.owner) || !Array.isArray(d.passkeys) || d.passkeys.length || d.recovery !== undefined) return null;
    return d.closed !== undefined && d.closed !== true ? null : d.cancels !== undefined && !isId(d.cancels) ? null : d;
  }
  if (!isId(d.recovery)) return null;
  if (!Array.isArray(d.passkeys) || !d.passkeys.length || d.passkeys.length > MAX_PASSKEYS) return null;
  const ids = new Set();
  for (const p of d.passkeys) {
    if (![p?.id, p?.key].every((x) => typeof x === "string") || !B64URL_RE.test(p.id) || p.id.length > 512 || ids.has(p.id) || !B64URL_RE.test(p.key) || p.key.length > 1024 || !isOrigin(p.origin)) return null;
    ids.add(p.id);
  }
  if (d.closed !== undefined && d.closed !== true) return null;
  if (d.cancels !== undefined && !isId(d.cancels)) return null;
  return d;
}

/**
 * Whether `proof` is the passkey `passkey`'s signature of the statement with fingerprint `statement`. Never throws.
 * @param {PasskeyProof} proof @param {Passkey} passkey @param {string} statement
 */
export async function checkPasskeyProof(proof, passkey, statement) {
  try {
    if (!proof || proof.credential !== passkey.id || !Array.isArray(proof.statements) || !proof.statements.includes(statement)) return false;
    const r = /** @type {Partial<PasskeyProof["response"]>} */ (proof.response ?? {});
    if (![r.authenticatorData, r.clientDataJSON, r.signature].every((x) => typeof x === "string" && B64URL_RE.test(x))) return false;
    const key = fromB64url(passkey.key);
    if (!key) return false;
    // Only from a page of the passkey's own site, never one framed inside another site's (the WebAuthn library checks
    // this only when it's told the outer page).
    const client = decode(fromB64url(r.clientDataJSON));
    if (!client || client.crossOrigin === true || client.topOrigin !== undefined) return false;
    // The same proof of the same passkey always checks the same way, so each is checked once (a thread page by five
    // people carries five delegations fifty times, and the WebAuthn check was most of its CPU when measured).
    const memo = [passkey.id, passkey.key, passkey.origin, proof.nonce, proof.statements.join(","), r.authenticatorData, r.clientDataJSON, r.signature].join("\n");
    const known = proven.get(memo);
    if (known !== undefined) return known;
    const { verified } = await verifyAuthenticationResponse({
      response: { id: passkey.id, rawId: passkey.id, type: "public-key", clientExtensionResults: {},
        response: { authenticatorData: r.authenticatorData, clientDataJSON: r.clientDataJSON, signature: r.signature, userHandle: r.userHandle } },
      expectedChallenge: await statementsChallenge(proof.nonce, proof.statements),
      expectedOrigin: passkey.origin,
      expectedRPID: new URL(passkey.origin).hostname,
      requireUserVerification: true,
      credential: { id: passkey.id, publicKey: key, counter: 0 },
    });
    if (proven.size >= PROVEN_MAX) proven.delete(proven.keys().next().value);
    proven.set(memo, verified);
    return verified;
  } catch { return false; }
}
// Passkey proofs already checked in this isolate, and their answers (oldest forgotten first).
const proven = new Map();
const PROVEN_MAX = 5000;

/** The passkey in `doc` that signed `statement` with `proof`, or null. */
async function signedByPasskeyOf(doc, proof, statement) {
  const passkey = doc.passkeys.find((p) => p.id === proof?.credential);
  return passkey && (await checkPasskeyProof(proof, passkey, statement)) ? passkey : null;
}

const sameKeys = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const content = (d) => ({ origin: d.origin, passkeys: d.passkeys, recovery: d.recovery ?? null, hosting: d.hosting, owner: d.owner ?? null, closed: d.closed ?? false });

/**
 * "fast" (only passkeys added) or "slow" (anything else). A new hosting key is slow: whoever holds it signs every call
 * the site makes as the owner's, so a stolen passkey mustn't be able to swap it at once, out of the owner's sight (it
 * waits 7 days, shows on Your devices, and can be cancelled; security review 2026-11 H2).
 */
function classify(before, after) {
  const removed = before.passkeys.some((b) => !after.passkeys.some((p) => p.id === b.id && sameKeys(p, b)));
  if (removed || after.recovery !== before.recovery || after.origin !== before.origin || after.hosting !== before.hosting
    || after.closed) return "slow";
  return "fast";
}

/** The person who owns the group whose chain this is (its first document's `owner`), or null for a person's own chain. */
export function groupOwnerOf(chain) {
  const first = Array.isArray(chain) && chain[0]?.bytes instanceof Uint8Array ? parseIdentity(chain[0].bytes) : null;
  return first?.owner ?? null;
}

/**
 * Reads a person's chain of identity documents, as one reader sees it. `firstSeen(fingerprint)` is when this reader
 * first saw a document (seconds); `at` is now. Returns their id, the document in effect, any change still waiting and
 * when it takes effect, and `problem` if the chain stops being believable (everything up to there still counts).
 * A group's chain needs its `owner`'s identity, as this reader reads it (readIdentity's own answer for them).
 *
 * `confirmed`: when the identity's own site confirmed a slow change had taken effect there (seconds; null if it hasn't;
 * 0 for one this site first saw before sites asked, which settles by its 7 days). A reader
 * (any site but the identity's own) waits for that. Without `confirmed`, or with `own`, the chain is read as its own
 * site reads it: a slow change takes effect 7 days after this site first saw it (or when confirmed, for a site a person
 * has moved to, which the old site decided).
 * @param {SignedDoc[]} chain @param {(fp: string) => number} firstSeen @param {number} at
 * @param {{ owner?: any, confirmed?: ((fp: string) => number | null) | null, own?: boolean }} [options]
 */
export async function readIdentity(chain, firstSeen, at, { owner = null, confirmed = null, own = false } = {}) {
  if (!Array.isArray(chain) || !chain.length) return null;
  const genesis = parseIdentity(chain[0]?.bytes);
  const genesisFp = genesis && (await fingerprintOf("identity", chain[0].bytes));
  const group = Boolean(genesis?.owner);
  // A group's owner is a person (not another group) whose identity this reader can read.
  if (group && (!owner || owner.id !== genesis.owner || owner.problem === "closed" || owner.current.owner)) return null;
  const signers = signersFor(group ? owner : null, firstSeen);
  // The first document is signed by one of its own passkeys (a group's: by its owner).
  if (!genesis || genesis.seq !== 0 || genesis.cancels || genesis.closed) return null;
  if (!(await signers.byPasskey(genesis, chain[0].sig?.passkey, genesisFp))) return null;
  // history: each document that came into effect, and from when (by this reader's clock), so something signed in the
  // past is checked against the identity as it was then (documentAt), not as it is now.
  const state = { id: genesisFp, current: genesis, currentFp: genesisFp, pending: null, pendingFp: null, pendingByRecovery: false, effectiveAt: null, problem: null,
    history: [{ doc: genesis, from: 0 }] };
  // A change that has waited its 7 days takes effect: judged at `when`, which for the next document in the chain is
  // when this reader first saw that one (a cancel seen in time still cancels, however late the chain is read). At any
  // other site, once the identity's own site has said so (`confirmed`), and only then: whenever that was, nothing can
  // cancel it after.
  const settle = (when) => {
    if (!state.pending) return;
    const said = confirmed ? confirmed(state.pendingFp) ?? null : null;
    // The identity's own site has said the change took effect there: it has, here too, from then (or its 7 days, if sooner).
    const confirmedThere = Boolean(said);
    // Otherwise this site decides by the 7 days alone: when it's the identity's own site, or reads the chain as that
    // site does (no `confirmed`), or the change was first seen here when sites didn't ask (`said` 0)...
    // TRANSITION(every slow change seen before 2.8.0 has settled): `said` 0 then goes.
    const decidesHere = own || !confirmed || said === 0;
    // ...and they've passed by `when`.
    const waitedItsDays = when >= state.effectiveAt;
    if (!confirmedThere && !(decidesHere && waitedItsDays)) return;
    const from = confirmedThere ? Math.min(state.effectiveAt, said) : state.effectiveAt;
    state.history.push({ doc: state.pending, from });
    state.current = state.pending; state.currentFp = state.pendingFp;
    state.pending = state.pendingFp = state.effectiveAt = null; state.pendingByRecovery = false;
  };
  let prevFp = genesisFp;
  // How many documents read cleanly: the whole chain, or those before the one with the problem.
  state.clean = chain.length;
  for (let i = 1; i < chain.length; i++) {
    state.clean = i;
    const { bytes, sig } = chain[i] ?? {};
    const doc = parseIdentity(bytes);
    const fp = doc && (await fingerprintOf("identity", bytes));
    if (!doc || doc.seq !== i || doc.prev !== prevFp || (doc.owner ?? null) !== (genesis.owner ?? null)) { state.problem = "broken"; break; }
    settle(Math.min(at, firstSeen(fp)));
    if (state.current.closed) { state.problem = "closed"; break; }
    const before = state.current;
    const byRecovery = typeof sig?.recovery === "string" && (await checkAs("identity", signers.recoveryOf(before), bytes, sig.recovery));
    const byPasskey = !byRecovery && sig?.passkey && (await signers.byPasskey(before, sig.passkey, fp));
    if (state.pending) {
      // While a change waits, the only thing that counts is cancelling it: the document before it, again.
      const allowed = state.pendingByRecovery ? byRecovery : byRecovery || byPasskey;
      if (doc.cancels !== state.pendingFp || !sameKeys(content(doc), content(before)) || !allowed) { state.problem = "unexpected"; break; }
      state.pending = state.pendingFp = state.effectiveAt = null; state.pendingByRecovery = false;
      state.current = doc; state.currentFp = fp; prevFp = fp;
      state.history.push({ doc, from: firstSeen(fp) });
      continue;
    }
    if (doc.cancels) { state.problem = "unexpected"; break; }
    const kind = classify(before, doc);
    if (!(byRecovery || byPasskey)) { state.problem = "unsigned"; break; }
    // Adding passkeys counts from when the document before it did: what those keys signed is the
    // owner's whenever a reader first meets it. Otherwise a reader who learnt the identity today (a new friend, a site
    // taking a move) would refuse yesterday's comment from the owner's second phone. Honest hosts' "taken at" times
    // are never before the key existed, so this lets nothing in that a reader who'd watched all along would refuse.
    // A person's new hosting key and nothing else, signed with the recovery key and the old hosting key too: at once,
    // from when this reader first saw it (what the old key signs after that is no longer theirs).
    const newHostAtOnce = byRecovery && !group && typeof sig?.hosting === "string" && doc.hosting !== before.hosting
      && sameKeys({ ...content(doc), hosting: null }, { ...content(before), hosting: null })
      && (await checkAs("identity", before.hosting, bytes, sig.hosting));
    if (kind === "fast" && !byRecovery) { state.current = doc; state.currentFp = fp; state.history.push({ doc, from: state.history.at(-1).from }); }
    else if (newHostAtOnce) { state.current = doc; state.currentFp = fp; state.history.push({ doc, from: firstSeen(fp) }); }
    else { state.pending = doc; state.pendingFp = fp; state.pendingByRecovery = byRecovery; state.effectiveAt = firstSeen(fp) + SLOW_SECONDS; }
    prevFp = fp;
  }
  if (!state.problem) state.clean = chain.length;
  settle(at);
  return state;
}

/**
 * Who may sign a chain's documents. A person's: a passkey of the document before (`before`), or its recovery key. A
 * group's: a passkey of its `owner`'s (as their identity had it when this reader first saw the document, or has it
 * now), or the owner's recovery key, whatever the group's own documents say.
 * @param {any} owner the group's owner's identity, as this reader reads it; null for a person's own chain
 * @param {(fp: string) => number} firstSeen
 */
function signersFor(owner, firstSeen) {
  if (!owner) {
    return { recoveryOf: (before) => before.recovery, byPasskey: (before, proof, fp) => signedByPasskeyOf(before, proof, fp) };
  }
  return { recoveryOf: () => owner.current.recovery, byPasskey: (_before, proof, fp) => signedAtOrNow(owner, firstSeen(fp), proof, fp) };
}

/**
 * Whether `statement` is signed by a passkey of `state`'s identity as it was at `at` (by this reader's clock), or as it
 * is now. Then: a passkey removed since still vouches for what it signed before, and one removed already vouches for
 * nothing after. Now: after a move, the new site's passkey signs from when that site took over, which a reader that
 * heard of the move later than others would otherwise date a little after.
 */
async function signedAtOrNow(state, at, proof, statement) {
  const then = documentAt(state, at);
  return Boolean((await signedByPasskeyOf(then, proof, statement)) || (then !== state.current && (await signedByPasskeyOf(state.current, proof, statement))));
}

/**
 * Whether two chains for the same person disagree: different documents at the same place. The one the identity's own
 * site serves is kept (identities.js learnIdentity).
 * @param {SignedDoc[]} a @param {SignedDoc[]} b
 */
export async function forked(a, b) {
  for (let i = 0; i < Math.min(a.length, b.length); i++) {
    if ((await fingerprintOf("identity", a[i].bytes)) !== (await fingerprintOf("identity", b[i].bytes))) return true;
  }
  return false;
}

/** The identity document that was in effect at `at` (seconds), by this reader's clock. */
export function documentAt(state, at) {
  let doc = state.history[0].doc;
  for (const h of state.history) if (h.from <= at) doc = h.doc;
  return doc;
}

/**
 * A browser key's delegation: {v: 2, kind: "delegation", person, key, origin, expires}, signed by one of the person's
 * current passkeys at sign-in. Returns the browser key (base64url) if it may sign for `state`'s person at time `at`;
 * null if not.
 * @param {Uint8Array} bytes @param {PasskeyProof} proof @param {Awaited<ReturnType<typeof readIdentity>>} state @param {number} at
 */
export async function checkDelegation(bytes, proof, state, at) {
  if (!state || !(bytes instanceof Uint8Array) || bytes.length > 1024) return null;
  const d = decode(bytes);
  if (!d || d.v !== 2 || d.kind !== "delegation" || d.person !== state.id || !isId(d.key) || !isOrigin(d.origin)
    || !Number.isSafeInteger(d.expires)) return null;
  if (at > d.expires) return null;
  // Checked against the identity as it was at `at`, or is now (signedAtOrNow): a comment from an old laptop stays Bob's.
  const statement = await fingerprintOf("delegation", bytes);
  return (await signedAtOrNow(state, at, proof, statement)) ? d.key : null;
}

/**
 * Where `state`'s person is moving, or has moved: {to, at} for the newest change of address, waiting (at: when it takes
 * effect, by this reader's clock) or done (at: when it did); null if their address has never changed.
 */
export function moveOf(state) {
  if (!state) return null;
  if (state.pending && state.pending.origin !== state.current.origin) return { to: state.pending.origin, at: state.effectiveAt, waiting: true };
  for (let i = state.history.length - 1; i > 0; i--) {
    if (state.history[i].doc.origin !== state.history[i - 1].doc.origin) return { to: state.history[i].doc.origin, at: state.history[i].from, waiting: false };
  }
  return null;
}
