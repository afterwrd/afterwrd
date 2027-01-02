// What this site tells friends' sites about the owner's signed posts (docs/signed-conversations.md),
// only in signed calls from friends' sites (caller.js friendCalling):
//   GET  /_p/items?since=<t>   the owner's posts changed since `t` (this site's clock), oldest change first, up to 50:
//                              each with its first record as signed, its words now, how many comments it has, its photos
//                              (with links to their files for this friend, as before), where its list is up to, and the
//                              delegations behind its records; the posts deleted since; and how long the owner's identity
//                              is, so a friend's site can tell when to read it again. "Nothing new" reads a row or three.
//   GET  /_p/items/<id>        one post's whole list, with the signed head, and the delegations, identity chains and
//                              signed profiles of everyone in it, so a reader can check comments from people it doesn't know.
//   POST /_p/records/check     what became of the caller's owner's records here (hostedanswers.js answerCheck)
//   POST /_p/records           {sent, delegation, profile?}: the calling site's owner's own signed record (a comment, an
//                              edit, a delete) on one of the owner's posts, with the delegation behind it, and their signed
//                              name (kept, to name them to others in the thread). Answers with the receipt.
//                              A comment tells the owner here, and those it's news to (notes.js).
//   POST /_p/report            {item, about, reason, note?, named}: the calling site's owner telling the owner here about
//                              someone else's comment on one of their posts (reports.js). (What became of it is asked
//                              unsigned: app.js, reports.js handleReportCheck.)
// (And POST /_p/notes, a friend's site telling this one about something new: notes.js.)
import { isBlocked } from "./blocks.js";
import { bodyJson, friendCalling } from "../signed/caller.js";
import { checkRecords, listAnswer } from "../signed/hostroutes.js";
import { answerFrom } from "../base/routes.js";
import { DAILY_RECORDS_SAID, delegationsFor, gonePage, listEntries, overDailyRecords, pageEnd, readList, signingKeyOf } from "../signed/listhost.js";
import { checkProfile, keepNewerProfile } from "../signed/profiles.js";
import { identityState } from "../signed/identities.js";
import { recordOn } from "../posts/items.js";
import { sentDelegationOf } from "../signed/delegations.js";
import { takeLike } from "../posts/likes.js";
import { birthdayPostDue, birthdaySigned } from "../posts/birthdays.js";
import { signedFile } from "../posts/share.js";
import { recordOf } from "../../public/static/records.js";
import { photosIn } from "../posts/itemlist.js";

import { ID_PATTERN, isId, json, now } from "../base/util.js";
import { noticeOwn } from "../copies/notices.js";
import { mineSince } from "../signed/hostedanswers.js";
import { illegalMayBuzz, takeReport } from "../groupsite/reports.js";
import { notifyLater } from "../owner/push.js";
import { ownHost, ownSummary } from "../owner/owner.js";
import { logError } from "../base/errors.js";

const ITEM_CALL_RE = new RegExp(String.raw`^/_p/items/(${ID_PATTERN})$`);

const ITEMS_A_PAGE = 50;
const OLDER = 20; // older posts a page (?before)
const GONE_PAGE = 500; // deletions sent in one answer: a friend's site keeps only this many of them (friendcopies.js)

/**
 * One of the owner's posts (an `items` row joined with its list's n and head, as list_n and list_head) as a friend's
 * site is sent it: its first record as signed, its words now, its photos with links to their files for that caller
 * (`callerId`: a friend's connection id, or a group member's id), and where its list is up to. Sent by `/_p/items?since` and in new-post notes (notes.js). With it,
 * `records`: its writer's signed edits and changes, each with when it was taken, so the friend's site works out its
 * words and details from what's signed, not from this site's say-so (copies.js keepCopy). A group's site adds
 * calling off (grouphost.js memberItem), and passes the list's `entries` when it has them already.
 */
export async function itemForCaller(env, origin, r, callerId, entries = null) {
  const [first, ...rest] = entries ?? (await listEntries(env.DB, String(r.id)));
  const records = [];
  for (const e of rest) {
    const x = recordOf(e.sent);
    if (x && x.author === String(r.author) && ((x.kind === "edit" && x.about === String(r.id)) || x.kind === "change")) {
      records.push({ n: e.n, fp: e.fp, taken: e.taken, sent: e.sent });
    }
  }
  const content = JSON.parse(String(r.content));
  const photos = await Promise.all(photosIn(content).map(async (p) => ({ ...p,
    src: await signedFile(env, origin, p.hash, { friend: callerId }), thumbSrc: await signedFile(env, origin, p.thumb_hash, { friend: callerId }) })));
  // A poll's votes or an event's answers, as this site counts them (the reader counts again when it opens one), and how
  // many are invited to an event.
  const tally = r.tally ? JSON.parse(String(r.tally)) : null;
  // (Only an event's: a post for chosen friends never says how many it's for, PROTOCOL.md 7.7.)
  const invited = r.audience === "invited" && content.type === "event"
    ? Number((await env.DB.prepare("SELECT COUNT(*) AS n FROM item_guests WHERE item = ?").bind(String(r.id)).first())?.n ?? 0) : null;
  return { id: String(r.id), sent: first.sent, taken: first.taken, content: { ...content, photos },
    earlier: r.earlier ? JSON.parse(String(r.earlier)) : [], edited_at: r.edited_at, comments: Number(r.comments),
    changed_at: Number(r.changed_at), list: { n: Number(r.list_n), head: String(r.list_head) },
    ...(tally && { tally: { ...tally, ...(invited !== null && { invited }) } }), ...(r.version && { version: String(r.version) }), records };
}

/** SQL: item `i` may be seen by friend ?1 (a connection id): everyone's, or an event they're invited to. */
const SEES = (i = "i") => `(${i}.audience = 'friends' OR EXISTS (SELECT 1 FROM item_guests g WHERE g.item = ${i}.id AND g.connection_id = ?1))`;

/** Whether friend `connectionId` may see item `id` (a post or photo here: a photo goes by the post it's in). */
export async function mayCallerSee(db, id, connectionId) {
  const row = await db.prepare(`SELECT 1 FROM items i WHERE i.id = COALESCE((SELECT post FROM item_photos WHERE photo = ?2), ?2) AND ${SEES()}`)
    .bind(connectionId, id).first();
  return Boolean(row);
}

/**
 * A friend's call to /_p/…, once their site's signature has checked (caller.js friendCalling): who they are, and that
 * they see only what's for them.
 * @typedef {{ env: Env, url: URL, db: D1Database, caller: import("../signed/hostroutes.js").Caller & { connection: any }, body: any, work: any }} FriendCall
 */

/** @type {import("../base/routes.js").Routes<FriendCall>} */
const FRIEND_ROUTES = [
  ["GET", "/_p/items", (c) => (c.url.searchParams.has("before") ? postsBefore(c) : postsSince(c))],
  ["GET", ITEM_CALL_RE, readOne],
  ["POST", "/_p/records/check", checkMine],
  ["POST", "/_p/report", report],
  ["POST", "/_p/like", like],
  ["POST", "/_p/records", takeFromFriend],
];

export async function handleFriendItems(request, env, url, work) {
  const bytes = request.method === "POST" ? new Uint8Array(await request.arrayBuffer()) : null;
  const called = await friendCalling(request, env, url, bytes);
  if (called instanceof Response) return called;
  const db = env.DB;
  const connection = called.connection;
  const caller = { person: called.person, id: Number(connection.id), name: String(connection.name), connection,
    mayRead: (/** @type {string} */ id) => mayCallerSee(db, id, connection.id) };
  return answerFrom(FRIEND_ROUTES, request, url, { env, url, db, caller, body: bytes ? bodyJson(bytes) : null, work });
}

/**
 * GET /_p/items?before=<time>: the posts made before then that this friend may see, newest first, OLDER at a time (a
 * friend's page, further back than their site keeps: friendpull.js olderItems). `before` is said back, so the asking
 * site knows this site understood.
 * @param {FriendCall} c
 */
async function postsBefore({ env, url, db, caller }) {
  const before = Math.max(0, Number(url.searchParams.get("before")) || 0);
  const { results } = await db.prepare(`SELECT i.*, l.n AS list_n, l.head AS list_head FROM items i JOIN lists l ON l.id = i.id
    WHERE i.type = 'post' AND i.created_at < ?2 AND ${SEES()} ORDER BY i.created_at DESC LIMIT ?3`).bind(caller.id, before, OLDER + 1).all();
  const rows = results.slice(0, OLDER);
  const items = await Promise.all(rows.map((r) => itemForCaller(env, url.origin, r, caller.id)));
  return json({ v: 2, before, items, more: results.length > OLDER,
    delegations: await delegationsFor(db, items.flatMap((i) => [i.sent, ...i.records.map((x) => x.sent)]).map(signingKeyOf)) });
}

/**
 * GET /_p/items?since=<t>: the owner's posts changed since `t` that this friend may see, and those deleted since.
 * @param {FriendCall} c
 */
async function postsSince({ env, url, db, caller }) {
  const since = Number(url.searchParams.get("since") ?? 0) || 0;
  // The owner's birthday post, if it's due and not up yet: it goes up the first time anyone looks on the day (birthdays.js).
  await birthdayPostDue(env, url.origin).catch((error) => logError("Birthday post", error));
  const { results } = await db.prepare(`SELECT i.*, l.n AS list_n, l.head AS list_head FROM items i JOIN lists l ON l.id = i.id
    WHERE i.type = 'post' AND i.changed_at > ?2 AND ${SEES()} ORDER BY i.changed_at LIMIT ?3`).bind(caller.id, since, ITEMS_A_PAGE + 1).all();
  const more = results.length > ITEMS_A_PAGE;
  const rows = results.slice(0, ITEMS_A_PAGE);
  // Deleted since, oldest first, GONE_PAGE at a time, and none on a first ask (which has nothing to take away). The rest
  // comes at the next ask (listhost.js pageEnd). (An event only to those it was for, and events this friend's invitation
  // to was taken back from, or that were deleted while they were invited: nobody else learns they existed.)
  const deleted = since ? (await db.prepare(`SELECT id, at FROM (SELECT id, deleted_at AS at FROM lists WHERE deleted_at > ?2 AND invited = 0
    UNION SELECT item, at FROM item_uninvited WHERE connection_id = ?1 AND at > ?2) ORDER BY at, id LIMIT ?3`)
    .bind(caller.id, since, GONE_PAGE + 1).all()).results : [];
  const { gone, goneCut } = gonePage(deleted, GONE_PAGE);
  const items = await Promise.all(rows.map((r) => itemForCaller(env, url.origin, r, caller.id)));
  const until = pageEnd({ since, rows, more, goneCut, at: now() });
  // identity: how many documents the owner's identity has, so a friend's site whose copy is shorter (a new device, a
  // move under way) reads it again (friendpull.js pullItems).
  const own = await ownSummary(db);
  const birthday = await birthdaySigned(db);
  // mine: the caller's owner's records taken here since, for their site to compare with what it sent (sentchecks.js).
  return json({ v: 2, items, gone, until, more: more || goneCut !== null, identity: own?.length ?? 0,
    delegations: await delegationsFor(db, items.flatMap((i) => [i.sent, ...i.records.map((x) => x.sent)]).map(signingKeyOf)), mine: await mineSince(db, caller.person, since),
    // The owner's signed name now, so a friend's site can show a rename (names.js).
    ...(own?.profile && { profile: own.profile }),
    // …and their signed say-so about their birthday, to friends only (birthdays.js).
    ...(birthday && { birthday }) });
}

/**
 * GET /_p/items/<id>: one post's (or photo's) whole list, if this friend may see it.
 * @param {FriendCall} c @param {RegExpExecArray | null} match
 */
async function readOne({ env, url, db, caller }, match) {
  const id = String(match?.[1]);
  if (!(await caller.mayRead(id))) return json({ error: "Not found." }, 404);
  const host = await ownHost(env);
  // ?after=: a reader that checked up to there asks only for what's after (threads.js).
  const after = Math.max(0, Number(url.searchParams.get("after") ?? 0) || 0);
  const list = host && (await readList(db, id, { host, after }));
  if (!list) return json({ error: "Not found." }, 404);
  return listAnswer(db, list, { item: id });
}

/**
 * POST /_p/records/check: what became of the caller's owner's records here (hostedanswers.js answerCheck).
 * @param {FriendCall} c
 */
async function checkMine({ env, caller, body }) {
  const host = await ownHost(env);
  if (!host) return json({ error: "Not found." }, 404);
  return checkRecords(env, caller, body, { host: host.person });
}

/**
 * POST /_p/report: telling the owner here about someone else's comment on one of their posts (reports.js): never about
 * the owner's own.
 * @param {FriendCall} c
 */
async function report({ env, url, db, caller, body, work }) {
  if (!isId(body.item) || !(await caller.mayRead(body.item))) return json({ error: "That post isn't here any more." }, 404);
  const owner = (await ownHost(env))?.person;
  const taken = await takeReport(env, { reporter: caller.person, reporterName: caller.name, body,
    refuse: async (record) => (record.kind === "comment" && record.author !== owner ? null : "That can't be reported here.") });
  if (taken.error) return json({ error: taken.error }, taken.status);
  // "Might be illegal" buzzes the owner's phones, a few a day at most; anything else waits quietly on Home.
  if (taken.reason === "illegal" && !taken.again && (await illegalMayBuzz(db))) {
    notifyLater(env, url.origin, work, { title: "afterwrd", text: "Someone thinks a comment on your post might be illegal. Have a look.",
      hidden: "Something to look at", url: "/reports", tag: `report-${taken.id}` });
  }
  return json({ ok: true, id: taken.id });
}

/**
 * POST /_p/like: a friend liking one of the owner's posts or photos, or taking it back (likes.js): kept apart, for the
 * owner alone.
 * @param {FriendCall} c
 */
async function like({ env, db, caller, body }) {
  if (await isBlocked(db, caller.person)) return json({ error: "That wasn't taken." }, 409);
  const host = await ownHost(env);
  if (!host) return json({ error: "Not found." }, 404);
  const taken = await takeLike(env, { person: caller.person, host: host.person, body, mayLike: caller.mayRead });
  return taken.error ? json({ error: taken.error }, taken.status) : json({ ok: true, liked: taken.liked });
}

/**
 * POST /_p/records: the calling site's owner's own signed record on one of the owner's posts (a comment, an edit, a
 * delete), with the delegation behind it and their signed name. Answers with the receipt.
 * @param {FriendCall} c
 */
async function takeFromFriend({ env, url, db, caller, body, work }) {
  const { sent, delegation, profile = null } = body;
  const record = recordOf(sent);
  if (!record || !isId(record.item)) return json({ error: "That didn't work." }, 400);
  // A site passes on only its own owner's records, allowed by a delegation from their identity, on what they may see.
  if (record.author !== caller.person) return json({ error: "That isn't your site's to send." }, 403);
  // Someone the owner's blocked (blocks.js): not taken, with no more said than any refusal.
  if (await isBlocked(db, caller.person)) return json({ error: "That wasn't taken." }, 409);
  if (!(await caller.mayRead(record.item))) return json({ error: "That post isn't here any more." }, 404);
  // At most so many a day from one writer, across all the owner's posts (listhost.js).
  if (await overDailyRecords(db, caller.person, String(record.kind))) return json({ error: DAILY_RECORDS_SAID }, 429);
  const allowed = await sentDelegationOf(env, caller.person, delegation, record.key);
  if (!allowed) return json({ error: "That isn't signed by them." }, 400);
  // Their signed name, kept to pass on with the thread (peopleFor), so others in it can name them.
  const state = await identityState(env, caller.person);
  const named = profile && state && (await checkProfile(profile, state));
  if (named) await keepNewerProfile(db, caller.person, profile, named.at);
  const host = await ownHost(env);
  const answer = await recordOn(env, host, record.item, sent, url.origin, { delegation: allowed });
  if (answer.refused) return json({ error: answer.refused }, 409);
  if (answer.entry) await noticeOwn(env, url.origin, work, { item: record.item, record, content: answer.content, fp: answer.entry.fp, connection: caller.connection });
  return json({ ok: true, receipt: answer.receipt ?? null, n: answer.entry?.n ?? null });
}
