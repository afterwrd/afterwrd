// What the owner signs in their browser for a friend's site or a group's (a comment, an edit, a vote, an answer, a
// like, a members-list record), passed on by this site in a signed call. Only what the owner here signed leaves: every
// record is checked here first (signedToPass: theirs, for that host, of the kinds the route takes, signed by a browser
// key whose delegation is kept here), then sent with that delegation, stamped and with the owner's signed name; what
// was sent is kept in `sent` with the host's receipt (passOn, sentchecks.js keepSent). The owner's routes for it:
//   POST /_admin/friend/<connection>/items/<id>/records   form: sent (JSON), back    (admin.js → friendcopies.js relayToFriend)
//   POST /_groups/<group>/items/<id>/records              form: sent (JSON), back    (membership.js → relayGroupRecord)
//   (likes: likes.js relayLike; a group's members list: groupjoin.js; a new group post: groupcopies.js postSigned)
import { isDuplicate } from "../signed/calls.js";
import { ownDelegation } from "../owner/browserkeys.js";
import { stampOwnRecord } from "../owner/hostingkey.js";
import { ownHost, ownProfile } from "../owner/owner.js";
import { keepSent, willRetry } from "../friends/sentchecks.js";
import { queueReceipts } from "./receipts.js";
import { callSource } from "./sources.js";
import { ANSWERS } from "../posts/calendar.js";
import { backTo } from "../owner/redirects.js";
import { messagePage } from "../views/pages.js";
import { recordOf } from "../../public/static/records.js";
import { decode, fromB64url } from "../../public/static/signed.js";
import { htmlResponse, Refusal } from "../base/util.js";

/** Said when a form comes without a signed record: this browser has no key to sign with. */
export const CANT_SIGN_YET = "This browser can't sign for you yet. Choose Let this browser sign, on Home or in Your devices.";
/** Said when the key that signed it is no longer one this site holds a delegation for. */
export const CANT_SIGN_NOW = "This browser can't sign for you any more. Sign out and sign in again.";

/**
 * The owner's signed record (`sent`, as their browser made it), checked and made ready to pass on to `host`: written
 * by the owner here, for that host (a friend's identity, or a group's), one `accepts` takes, and signed by a browser
 * key whose delegation is kept here. Throws a Refusal if not. These checks are here so no caller can skip them: they
 * are what stops a page's script having this site send, as its owner, something its owner didn't sign.
 * @param {Env} env
 * @param {any} sent
 * @param {{ host: string | null, accepts: (record: any) => boolean }} what
 * @returns {Promise<{ record: any, sent: any, delegation: any, profile: any }>} `sent` stamped by this site (keyroutes.js
 *   stampOwnRecord); `profile`: the owner's signed name, or null
 */
export async function signedToPass(env, sent, { host, accepts }) {
  const me = await ownHost(env);
  const record = recordOf(sent);
  if (!me || !host || !record || record.author !== me.person || record.host !== host || !accepts(record)) throw new Refusal("That didn't work. Try again.");
  const delegation = await ownDelegation(env.DB, record.key);
  if (!delegation) throw new Refusal(CANT_SIGN_NOW);
  const profile = await ownProfile(env.DB);
  return { record, sent: await stampOwnRecord(env, sent), delegation, profile };
}

/** The body a host's record routes take, from signedToPass's answer: the record, its delegation, the owner's name. */
export const passBody = ({ sent, delegation, profile }) => ({ sent, delegation, ...(profile && { profile }) });

/**
 * Sends a record signedToPass made ready (`send`: the call, given its body), and keeps it in `sent` (sentchecks.js
 * keepSent: `list`, by default the list it's on) with the host's receipt. A host that says it took it before
 * (409 "duplicate") counts as taken. If the call fails it's kept as keepSent says (unsure, or a delete or leave to send
 * again) and a Refusal says why, with `saying` in front. Returns {reply, fp}.
 * @param {Env} env
 * @param {{ record: any, sent: any }} ready
 * @param {(body: any) => Promise<any>} send
 * @param {{ list?: string | null, saying?: string }} [options]
 */
export async function passOn(env, ready, send, { list = null, saying = "Couldn't send it: " } = {}) {
  const { record, sent } = ready;
  let reply;
  try { reply = await send(passBody(/** @type {any} */ (ready))); } catch (error) {
    await keepSent(env, { record, sent, list, error });
    if (!isDuplicate(error)) throw new Refusal(`${saying}${String(error.message).replace(/\.$/, "")}.${willRetry(record)}`);
    reply = {};
  }
  return { reply, fp: await keepSent(env, { record, sent, list, receipt: reply.receipt ?? null }) };
}

/**
 * A post's totals (`tally`, as its copy here keeps them, or null) with the owner's own vote or answer (`record`, its
 * `content`) in them at once, before its host's are read again. For one date of a repeating event, that date's answers,
 * and where its list is up to (`receipt`, the host's). Returns the new tally, or null if `record` changes nothing.
 * @param {any} tally
 * @param {any} record
 * @param {any} content
 * @param {any} [receipt]
 */
export function ownAnswerInTally(tally, record, content, receipt = null) {
  if (!content || (record.kind !== "vote" && record.kind !== "answer")) return null;
  const t = structuredClone(tally ?? (record.kind === "vote" ? { votes: {}, ended_at: null } : { answers: {} }));
  const me = record.author;
  if (record.kind === "vote") {
    const mask = (Array.isArray(content.choices) ? content.choices : []).reduce((m, i) => (Number.isInteger(i) && i >= 0 && i < 10 ? m | (1 << i) : m), 0);
    t.votes ??= {};
    if (mask) t.votes[me] = mask;
    else delete t.votes[me];
  } else if (ANSWERS.includes(content.answer) && record.date) {
    const took = receipt?.bytes ? decode(fromB64url(receipt.bytes)) : null;
    const day = t.dates?.[record.date] ?? { answers: {}, off: null, list: null };
    day.answers = { ...day.answers, [me]: { answer: content.answer, version: record.version ?? null } };
    if (Number.isSafeInteger(took?.n) && typeof took.head === "string") day.list = { n: took.n, head: took.head };
    t.dates = { ...t.dates, [record.date]: day };
  } else if (ANSWERS.includes(content.answer)) {
    t.answers ??= {};
    t.answers[me] = { answer: content.answer, version: record.version ?? null };
  } else return null;
  return t;
}

/**
 * The owner's signed record on `src`'s post `id` (a comment, edit, delete, vote, answer, end or calling off; never a
 * post), passed on to its site: kept in `sent` with the receipt, the receipt sent on to anyone it mentions, the owner's
 * own vote, answer or comment in their copy's totals at once, and the copy asked for again soon. Throws a Refusal.
 * Returns {record, deleted}: `deleted` when the host says the post itself is gone (the owner deleted their own post in a
 * group), and its copy here with it.
 * @param {Env} env
 * @param {string} origin this site's
 * @param {Source} src
 * @param {string} id
 * @param {any} sent
 */
export async function relayRecord(env, origin, src, id, sent) {
  const db = env.DB;
  const ready = await signedToPass(env, sent, { host: src.host, accepts: (r) => r.item === id && r.kind !== "item" });
  const { record } = ready;
  const { reply, fp } = await passOn(env, ready, (body) => callSource(env, origin, src, "/_p/records", body));
  // Those it mentions are sent the host's receipt too, from here (receipts.js).
  if (reply.receipt) await queueReceipts(env, origin, record, fp);
  if (reply.deleted) {
    await db.prepare(`DELETE FROM copies WHERE id = ? AND ${src.column} = ?`).bind(id, src.id).run();
    return { record, deleted: true };
  }
  if (record.kind === "vote" || record.kind === "answer") {
    const copy = await db.prepare(`SELECT tally FROM copies WHERE id = ? AND ${src.column} = ?`).bind(id, src.id).first();
    const tally = copy && ownAnswerInTally(JSON.parse(String(copy.tally ?? "null")), record, decode(fromB64url(ready.sent.content)), reply.receipt);
    if (tally) await db.prepare(`UPDATE copies SET tally = ? WHERE id = ? AND ${src.column} = ?`).bind(JSON.stringify(tally), id, src.id).run();
  }
  // The owner's own comment, or one of theirs deleted, in the copy's count at once: Home draws it before asking again.
  const more = !reply.receipt ? 0 : record.kind === "comment" ? 1 : record.kind === "delete" ? -1 : 0;
  if (more) await db.prepare(`UPDATE copies SET comments = MAX(0, comments + ?) WHERE id = ? AND ${src.column} = ?`).bind(more, id, src.id).run();
  await db.prepare(`UPDATE ${src.kind === "friend" ? "connections" : "groups"} SET items_checked_at = 0 WHERE id = ?`).bind(src.id).run();
  return { record, deleted: false };
}

/**
 * The start of an owner's form that carries a signed record (`sent`, JSON): where to go back to (redirects.js backTo:
 * this site only), the record (null if none came, or it isn't JSON), and `refused(message)`, the page that says no.
 * @param {Request} request
 * @param {URL} url
 * @param {string} [fallback] where back goes if the form doesn't say
 */
export async function signedForm(request, url, fallback = "/") {
  const form = await request.formData().catch(() => new FormData());
  const back = backTo(form, url, fallback);
  /** @param {string} name */
  const field = (name) => { try { return JSON.parse(String(form.get(name) ?? "")); } catch { return null; } };
  /** @param {string} message @param {number} [status] */
  const refused = (message, status = 400) => htmlResponse(messagePage(message, { href: back.pathname + back.search, label: "Go back" }), status);
  return { form, back, sent: field("sent"), field, refused };
}

/**
 * A relay's form: the record checked and passed on (relayRecord), then back where the owner was, at `hash(record)`;
 * a Refusal is the page that says why.
 * @param {Request} request @param {Env} env @param {URL} url
 * @param {Source | null} src null if it isn't here (any more)
 * @param {string} id
 * @param {{ fallback?: string, hash: (record: any, back: URL) => string }} where
 */
export async function relayForm(request, env, url, src, id, { fallback = "/", hash }) {
  const { back, sent, refused } = await signedForm(request, url, fallback);
  if (!sent) return refused(CANT_SIGN_YET);
  if (!src) return refused("That didn't work. Try again.");
  let done;
  try { done = await relayRecord(env, url.origin, src, id, sent); } catch (error) {
    if (!(error instanceof Refusal)) throw error; // a fault is logged (errors.js), not shown as words
    return refused(error.message);
  }
  if (done.deleted) return Response.redirect(`${url.origin}${src.kind === "friend" ? `/friend/${src.id}` : `/groups/${src.id}`}`, 303);
  back.hash = hash(done.record, back);
  return Response.redirect(back.href, 303);
}
