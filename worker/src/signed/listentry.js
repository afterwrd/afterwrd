// An entry on another site's list, as a note carries it, with the host's receipt for it: the one check that makes a note
// about a comment, a change, a calling off, a group closed or a member removed believable without calling back
// (docs/signed-conversations.md, section 6). The host signs its list's running fingerprint at that entry (lists.js
// signHead); the note carries the entry and the fingerprint before it, so this site works the head out again and
// checks the host's signature on it. Then the record itself is checked: signed by its writer, with a delegation.
//
// What the record says (its kind, host, item, writer) is for each caller to check: this proves only that the host took
// this record at this point of this list. The host's side of the same thing is entryNote: the two must agree on what an
// entry carries (`prev` is "" for a list's first entry).
import { identityState, lookupsWith } from "./identities.js";
import { checkHead, headOf, signHead } from "./lists.js";
import { listEntries } from "./listhost.js";
import { recordOf } from "../../public/static/records.js";
import { checkRecord } from "./recordcheck.js";
import { isId, now } from "../base/util.js";
import { TAKEN_AHEAD } from "../base/limits.js";

/**
 * The entry `fp` on this site's list `list`, as a note carries it for entryOnList to check: {entry: {n, fp, taken, prev,
 * sent}, receipt (the host's signature on the list's head there), record}, or null if it isn't on the list (deleted since).
 * @param {D1Database} db
 * @param {{ person: string, privateKey: CryptoKey }} host this site as host (the owner's, or the group's)
 * @param {string} list
 * @param {string} fp
 */
export async function entryNote(db, host, list, fp) {
  const entries = await listEntries(db, list);
  const at = entries.findIndex((e) => e.fp === fp);
  const entry = entries[at];
  if (!entry?.sent) return null;
  return {
    entry: { n: entry.n, fp: entry.fp, taken: entry.taken, prev: at > 0 ? entries[at - 1].head : "", sent: entry.sent },
    receipt: await signHead(host.privateKey, { host: host.person, list, n: entry.n, head: entry.head }),
    record: recordOf(entry.sent),
  };
}

/**
 * Whether `entry` ({n, fp, taken, prev}: `prev` the list's running fingerprint before it) is on `host`'s list `list`
 * where the host's signed `receipt` says it took it, and its record (`sent`) checks, signed by its writer. Who the note
 * may teach this site (`learn`, each side's own rule) is learnt between the two, once the receipt has checked and
 * before the record is, as a writer new here can only be checked once they're known.
 * @param {Env} env
 * @param {{ host: string, list: string, entry: any, receipt: any, sent?: any, delegations?: any, first?: number,
 *   withOwner?: boolean, learn?: (() => Promise<Map<string, string>>) | null }} note `first`: the least `n` it may have
 *   (a comment is never the first entry; a closing or a date's calling off may be); `withOwner`: the host is a group,
 *   whose identity must name its owner
 * @returns {Promise<{ got: any, state: any, learnt: Map<string, string> } | { error: string }>}
 */
export async function entryOnList(env, { host, list, entry, receipt, sent = entry?.sent, delegations = null, first = 2, withOwner = false, learn = null }) {
  if (!Number.isSafeInteger(entry?.n) || entry.n < first || !Number.isSafeInteger(entry.taken) || entry.taken > now() + TAKEN_AHEAD || !isId(entry.fp) || typeof entry.prev !== "string") {
    return { error: "That didn't work." };
  }
  const state = await identityState(env, host);
  if (!state || (withOwner && !state.current.owner)) return { error: "The host's identity couldn't be checked." };
  const head = await headOf({ host, list, prev: entry.prev, n: entry.n, fp: entry.fp, taken: entry.taken });
  const took = await checkHead(receipt, { hostingKey: state.current.hosting, host, list });
  if (!took || took.n !== entry.n || took.head !== head) return { error: "That receipt doesn't check." };
  const learnt = learn ? await learn() : new Map();
  const got = await checkRecord(sent, { ...lookupsWith(env, delegations), at: entry.taken });
  if (!got || got.fp !== entry.fp) return { error: "That doesn't check." };
  return { got, state, learnt };
}
