// Checking a record wherever it arrives (afterwrd 2: docs/signed-conversations.md, section 2): at its host, and at
// every reader. The shape and making of records are in public/static/records.js, shared with the browser.
//
// A record checks when:
// - it's well-formed for its kind (parseRecord);
// - its writer's identity is known and not closed;
// - the key that signed it was one of their browser keys, allowed by a delegation their identity vouched for at the
//   time, or, only for a host's own removals and closings, the host's hosting key. The time is when the writer's own
//   site stamped it (`stamp`), or, for a record from before stamps, the host's "taken at" (`at`; now for a host
//   receiving it);
// - it carries its writer's site's stamp, if the host took it from STAMPS_FROM on, or whenever it was taken once this
//   reader's clock is past STAMPS_REQUIRED;
// - the signature is that key's;
// - a kind that carries words comes with them, and they match its salted fingerprint.
// Pure: the caller says how to find identities and delegations. Never throws.
import { contentOf, parseRecord, WITH_CONTENT } from "../public/static/records.js";
import { checkAs, encode, fingerprintOf, fromB64url, signAs } from "../public/static/signed.js";
import { checkDelegation, documentAt } from "./identity.js";

/** What a host may sign with its hosting key rather than a person's browser key. */
const HOST_KINDS = new Set(["remove", "close"]);

// Stamps (security review 2026-11 M2). Everything a person signs goes out through their own site, which passes on only
// what a browser key that signs for them there now signed, and an honest host takes a record only from its writer's
// own site. So their site stamps each as it passes it on: its hosting key's word that it did, and when. Readers check
// the record's delegation at that time, not at the host's "taken at", which is only the host's word: a host that
// someone with a stolen passkey runs can't date a record they signed after the passkey was removed (or after a stolen
// browser was signed out) to before then. A stamp's time is the writer's site's clock; a host can't take a record
// earlier than it was stamped.
/**
 * From when (a host's "taken at", seconds) every record must carry its writer's site's stamp: 15 Dec 2026, a week after
 * 2.8.0 started stamping, for every site to update first. Before then, one without is checked at "taken at", as before.
 */
export let STAMPS_FROM = 1797292800;
/**
 * From when (this reader's clock, seconds) every record needs its writer's site's stamp, whenever its host says it took
 * it (security review 2026-12 A3, 4b-1): 15 Dec 2026 (21 Dec up to 2.13.x; brought forward once every site was on
 * 2.13.2 and had stamped). By then each site has stamped what its owner sent before stamps and given the stamps to each
 * host (backstamp.js), so a host's "taken at" never decides which key may have signed. A later release takes STAMPS_FROM, this and the back-stamping away: every record needs one.
 */
export let STAMPS_REQUIRED = 1797292800;
/**
 * Local test sites only (app.js, with ALLOW_LOCAL_SITES and TEST_STAMPS_FROM), and the quick tests: stamps needed from
 * `at` (a host's "taken at"), and from then by the clock. `required`: from when by the clock, if not then.
 */
export function testStampsFrom(at, required = at) {
  if (Number.isSafeInteger(at) && at >= 0) STAMPS_FROM = at;
  if (Number.isSafeInteger(required) && required >= 0) STAMPS_REQUIRED = required;
}
/** Whether a record a host took at `at` needs a stamp, read now. */
const stampNeeded = (at) => at >= STAMPS_FROM || Math.floor(Date.now() / 1000) >= STAMPS_REQUIRED;

/**
 * The hosting keys a stamp at `at` may be signed with: the one `state` (the writer's identity) had then, and every one
 * it has had since, never one replaced before then. A stamp is made with the key its site has when it makes it: at the
 * time, or later for a record passed on before stamps (backstamp.js), and that key may have been replaced since. (When
 * each key took over is this reader's own clock: one that learnt the identity late has seen every key since the first
 * take over then, so it takes any of them.)
 */
export function stampKeys(state, at) {
  const keys = new Set([state.current.hosting, documentAt(state, at).hosting]);
  for (const h of state.history) if (h.from > at) keys.add(h.doc.hosting);
  return keys;
}
const STAMP_SKEW = 300;
const stampBytes = (fp, at) => encode({ v: 2, kind: "stamp", record: fp, at });

/**
 * The stamp a writer's site puts on its owner's record (fingerprint `fp`) as it passes it on at `at`: {at, sig}, signed
 * by its hosting key.
 * @param {CryptoKey} privateKey @param {string} fp @param {number} at
 */
export async function makeStamp(privateKey, fp, at) {
  return { at, sig: await signAs("stamp", privateKey, stampBytes(fp, at)) };
}

/**
 * The stamp on its owner's signed profile or birthday say-so (`kind`, its `bytes`): their site's word that it kept it
 * then (keys.js keepProfile, birthdays.js keepBirthday; security review 2026-12 A3), as on a record. {at, sig}.
 * @param {CryptoKey} privateKey @param {"profile" | "birthday"} kind @param {Uint8Array} bytes @param {number} at
 */
export async function stampKept(privateKey, kind, bytes, at) {
  return makeStamp(privateKey, await fingerprintOf(kind, bytes), at);
}

/**
 * When `stamp` says `state`'s site kept their profile or birthday say-so (`kind`, `bytes`): its time if it checks; null
 * if there's none and none is needed yet (before STAMPS_REQUIRED, by `clock`); false if it doesn't check, or one was
 * needed. Its delegation is then checked at that time, not the one its signer wrote in it.
 * @param {any} stamp @param {"profile" | "birthday"} kind @param {Uint8Array} bytes @param {any} state @param {number} clock
 */
export async function keptStamp(stamp, kind, bytes, state, clock) {
  if (stamp === undefined) return clock >= STAMPS_REQUIRED ? false : null;
  if (!stamp || typeof stamp !== "object" || !Number.isSafeInteger(stamp.at) || typeof stamp.sig !== "string") return false;
  const said = stampBytes(await fingerprintOf(kind, bytes), stamp.at);
  for (const key of stampKeys(state, stamp.at)) if (await checkAs("stamp", key, said, stamp.sig)) return stamp.at;
  return false;
}

/**
 * @typedef {{ record: string, sig: string, content?: string, salt?: string, stamp?: { at: number, sig: string } }} SentRecord
 * @typedef {{ identityOf: (person: string) => Promise<any>, delegationOf: (key: string) => Promise<{ bytes: string, proof: any } | null>, at: number }} Lookups
 */

/**
 * The record `sent` carries, checked: {record, fp, bytes, content, byHost}, with `content` its value. null if it doesn't
 * check (recordTrouble says why).
 * @param {SentRecord} sent @param {Lookups} lookups
 */
export async function checkRecord(sent, lookups) {
  const answer = await recordTrouble(sent, lookups);
  return answer.got ?? null;
}

/**
 * checkRecord, saying why a record doesn't check: {got}, or {why}:
 * - "author": its writer's identity isn't known here, or is closed: nothing they signed can be judged;
 * - "key": no delegation was found for the key that signed it;
 * - "unstamped": the host took it from STAMPS_FROM on (or it's past STAMPS_REQUIRED), and it has no stamp from its
 *   writer's site. Every site stamps what it passes on by then, so a host has it from somewhere else, but this reader
 *   can't tell whether its writer's site never sent it or the host dropped the stamp: it's left out, not held against
 *   the host;
 * - "bad": anything else. The record, its signature, its delegation or its words aren't what the writer signed, or a
 *   kind that carries words came without them. Whoever passed it on changed it (the writer's own site never would).
 * @param {SentRecord} sent @param {Lookups} lookups
 * @returns {Promise<{ got?: { record: any, fp: string, bytes: Uint8Array, content: any, byHost: boolean }, why?: "author" | "key" | "unstamped" | "bad" }>}
 */
export async function recordTrouble(sent, { identityOf, delegationOf, at }) {
  try {
    const bytes = typeof sent?.record === "string" ? fromB64url(sent.record) : null;
    const record = bytes && parseRecord(bytes);
    if (!record || typeof sent.sig !== "string") return { why: "bad" };
    const state = await identityOf(record.author);
    if (!state || state.problem === "closed") return { why: "author" };
    const fp = await fingerprintOf("record", bytes);
    let byHost = false;
    // The hosting key now, or as it was then: a site that has moved since signed its removals with its old one.
    if (record.key === state.current.hosting || record.key === documentAt(state, at).hosting) {
      // A host acting as itself: only on its own items, and only to remove or close; or, on a person's site, to put up
      // their birthday post (birthdays.js), which is checked for its shape below and against their say-so by readers.
      if ((!HOST_KINDS.has(record.kind) && record.kind !== "item") || record.author !== record.host) return { why: "bad" };
      byHost = true;
    } else {
      // When its writer's site passed it on, by that site's word (its hosting key then, or now), not the host's.
      let signedAt = at;
      const stamp = sent.stamp;
      if (stamp !== undefined) {
        if (!stamp || typeof stamp !== "object" || !Number.isSafeInteger(stamp.at) || typeof stamp.sig !== "string") return { why: "bad" };
        const said = stampBytes(fp, stamp.at);
        let stamped = false;
        for (const key of stampKeys(state, stamp.at)) stamped ||= await checkAs("stamp", key, said, stamp.sig);
        // By a hosting key their identity is still changing to here (a move, waiting for their old site to confirm it):
        // can't be judged yet.
        if (!stamped && state.pending && (await checkAs("stamp", state.pending.hosting, said, stamp.sig))) return { why: "author" };
        if (!stamped || at < stamp.at - STAMP_SKEW) return { why: "bad" };
        signedAt = stamp.at;
      } else if (stampNeeded(at)) return { why: "unstamped" };
      const delegation = await delegationOf(record.key);
      const dBytes = delegation && fromB64url(delegation.bytes);
      if (!dBytes) return { why: "key" };
      if ((await checkDelegation(dBytes, delegation.proof, state, signedAt)) !== record.key) return { why: "bad" };
    }
    if (!(await checkAs("record", record.key, bytes, sent.sig))) return { why: "bad" };
    // A kind that carries words always comes with them: once they're deleted, the whole record goes, not just them.
    if (WITH_CONTENT.has(record.kind) !== (sent.content !== undefined)) return { why: "bad" };
    const content = sent.content === undefined ? undefined : await contentOf(record, sent.content, sent.salt);
    if (sent.content !== undefined && content === undefined) return { why: "bad" };
    // The only item a host may sign: a birthday post, words-free, of fixed shape (birthdays.js birthdayPostFits).
    // Nor anything on the record beside what every record has: no mentions, audience or time of its own (a host can't
    // say someone was mentioned, or that it was written another day).
    if (byHost && record.kind === "item" && (content?.type !== "birthday" || Object.keys(content).sort().join() !== "day,month,type,year"
      || Object.keys(record).sort().join() !== "at,author,body,host,key,kind,v")) return { why: "bad" };
    return { got: { record, fp, bytes, content, byHost } };
  } catch { return { why: "bad" }; }
}
