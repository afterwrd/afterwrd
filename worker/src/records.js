// Checking a record wherever it arrives (afterwrd 2: docs/signed-conversations.md, section 2): at its host, and at
// every reader. The shape and making of records are in public/static/records.js, shared with the browser.
//
// A record checks when:
// - it's well-formed for its kind (parseRecord);
// - its writer's identity is known and not frozen;
// - the key that signed it was one of their browser keys, allowed by a delegation their identity vouched for at the
//   time, or, only for a host's own removals and closings, the host's hosting key. The time is when the writer's own
//   site stamped it (`stamp`), or, for a record from before stamps, the host's "taken at" (`at`; now for a host
//   receiving it);
// - it carries its writer's site's stamp, if the host took it from STAMPS_FROM on;
// - the signature is that key's;
// - a kind that carries words comes with them, and they match its salted fingerprint.
// Pure: the caller says how to find identities and delegations. Never throws.
import { contentOf, parseRecord, WITH_CONTENT } from "../public/static/records.js";
import { checkAs, encode, fingerprintOf, fromB64url, signAs } from "../public/static/signed.js";
import { checkDelegation, documentAt } from "./identity.js";

/** What a host may sign with its hosting key rather than a person's browser key. */
export const HOST_KINDS = new Set(["remove", "close"]);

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
/** Local test sites only (app.js, with ALLOW_LOCAL_SITES and TEST_STAMPS_FROM), and the quick tests: stamps needed from `at`. */
export function testStampsFrom(at) {
  if (Number.isSafeInteger(at) && at >= 0) STAMPS_FROM = at;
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
 * - "author": its writer's identity isn't known here, or is frozen or closed: nothing they signed can be judged;
 * - "key": no delegation was found for the key that signed it;
 * - "unstamped": the host took it from STAMPS_FROM on, and it has no stamp from its writer's site. Every site stamps
 *   what it passes on by then, so a host has it from somewhere else, but this reader can't tell whether its writer's
 *   site never sent it or the host dropped the stamp: it's left out, not held against the host;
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
    if (!state || state.frozen || state.problem === "closed") return { why: "author" };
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
        for (const key of new Set([state.current.hosting, documentAt(state, stamp.at).hosting])) stamped ||= await checkAs("stamp", key, said, stamp.sig);
        // By a hosting key their identity is still changing to here (a move, waiting for their old site to confirm it):
        // can't be judged yet.
        if (!stamped && state.pending && (await checkAs("stamp", state.pending.hosting, said, stamp.sig))) return { why: "author" };
        if (!stamped || at < stamp.at - STAMP_SKEW) return { why: "bad" };
        signedAt = stamp.at;
      } else if (at >= STAMPS_FROM) return { why: "unstamped" };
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
