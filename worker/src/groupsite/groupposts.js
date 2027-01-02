// A group's posts as signed items (docs/signed-conversations.md), on the group's
// own site. Each post is an item this site hosts, written and signed by a member, exactly as a friend's post is hosted
// by their own site (items.js, friendhost.js). Members' sites call these with signed calls (groupmembers.js
// signedMember: members who joined with an identity, and are in), keep copies of the newest (groupcopies.js), and read
// a post's whole list from here when it's opened.
//   POST /_p/items           {sent, photos: [sent…], files: [{src, thumbSrc}…], delegation, profile?}: a member's new
//                            post (or event), its photos signed first as items of their own (as on a person's site),
//                            with signed links to the files on the member's site, which this site copies, as before.
//   GET  /_p/items?since=<t> posts changed since `t` (this site's clock), oldest change first, up to 50, with the
//                            group as the member sees it (its name, members and their role)
//   GET  /_p/items?before=<time>   the 20 posts made before `time`, newest first (a group's older pages)
//   GET  /_p/items?id=<id>   one post, as those come
//   GET  /_p/items/<id>      one post's (or photo's) whole list, with the identities, delegations and signed names of
//                            everyone in it, and, for an admin who removed something or called it off, the owner's signed
//                            `role` making them admin (with their `join`), so readers needn't ask for the members list
//   GET  /_p/items/<id>/dates/<date>   one date's list of a repeating event (its answers and calling off),
//                            with what /_p/items/<id> sends with it
//   POST /_p/records/check   what became of the member's records here (hostedanswers.js answerCheck)
//   POST /_p/report          {item, about, reason, note?, named}: a member telling the admins about a post or comment
//                            here (reports.js); the owner and admins are sent a note (never whoever wrote it). What
//                            became of it is asked unsigned (app.js)
//   POST /_p/people          {people, keys}: identities and delegations a member's site is missing (a pull with
//                            `since` sends only those new to this site since: listhost.js learntSince)
//   POST /_p/records         {sent, delegation, profile?}: the member's own comment, edit, delete, vote, answer, end or
//                            change, or (an admin, or the group's owner) a remove or calloff; an answer or calloff with
//                            `date` goes on that date's list, which starts with it
// A post's list follows lists.js GroupRules: what's removed is removed by the group's admins or owner. Notes go out
// from here (fat notes, through the Outbox, groupNoteFor): a comment to the post's writer, those who've commented and
// those it mentions; a new post that mentions people to them; @here to everyone; an event's change or calling off to
// those going or who might.
import { labelsOk } from "../../public/static/labels.js";
import { likesOf, takeLike } from "../posts/likes.js";
import { finishedAt } from "../posts/calendar.js";
import { signedLink } from "../move/facebookfriends.js";
import { groupHasGone, groupObject, isAdmin, theGroup } from "./groupstate.js";
import { copyPhotos, GROUP_BYTES, PHOTO_BYTES, THUMB_BYTES } from "./groupphotos.js";
import { groupLabels, membersAmong, signedMember, theirs, waitingAnswer } from "./groupmembers.js";
import { DAILY_RECORDS_SAID, delegationsFor, entryRecords, gonePage, learntSince, overDailyRecords, pageEnd, peopleFor, readList, signingKeyOf, takeRecord, tombstone, tombstoneDates } from "../signed/listhost.js";
import { eventTrouble } from "../posts/itemkinds.js";
import { pollTrouble } from "../posts/polls.js";
import { deleteWithPhotos, guestsFor, itemGone } from "../posts/items.js";
import { keepKnown, lookupsFor, withDelegation } from "../signed/delegations.js";
import { kindPlan, notWords, takeRefusalSaid, wordsRefused } from "../posts/itemkinds.js";
import { attempt } from "../base/errors.js";
import { photosIn, refreshDate, refreshItem, sentRecord } from "../posts/itemlist.js";
import { ALBUM_RE, MAX_GROUP_PHOTOS, rateWindow } from "../base/limits.js";
import { dateList } from "../signed/lists.js";
import { mineSince } from "../signed/hostedanswers.js";
import { outbox } from "../base/objects.js";
import { DATE_RE, says, WITH_CONTENT, recordOf } from "../../public/static/records.js";
import { fingerprintOf } from "../../public/static/signed.js";
import { checkRecords, listAnswer } from "../signed/hostroutes.js";
import { answerFrom } from "../base/routes.js";
import { answered, cleanText, ID_PATTERN, idOrNull, isId, json, now, readJson } from "../base/util.js";
import { selfHosted } from "../base/hosting.js";
import { ownUsage } from "../base/allowances.js";
import { markRemoved, takeReport } from "./reports.js";
import { closingOf, memberSql } from "../copies/predicates.js";
import { takeLog } from "../base/counted.js";
import { adminRules, hostOf, keepMemberProfile, memberItem, ownerOnlyRules, roleProofs } from "./grouphost.js";
import { answering, queueComment, queueToPeople } from "./groupnotes.js";

const ITEM_CALL_RE = new RegExp(String.raw`^/_p/items/(${ID_PATTERN})(?:/dates/(\d{4}-\d{2}-\d{2}))?$`);

const MAX_GROUP_TEXT = 5000;
// Posts from one member's site.
const POST_RATE = { count: 10, seconds: 600, daily: 50, photos: 100 };
// @here: its owner and admins may use it, or anyone if they've said so (here_anyone); either way only a few a day for
// each member, and for the group.
const HERE_LIMITS = { member: 3, group: 10 };
const SINCE_PAGE = 50;
const PEOPLE_AT_ONCE = 200; // people, and delegations, asked for in one POST /_p/people
const BEFORE_PAGE = 20;
const GONE_PAGE = 1000; // posts and photos deleted, sent in one answer (about 46 bytes each)
const PHOTO_FIELDS = ["hash", "thumb_hash", "width", "height", "size"];
const PHOTO_TRIES = 5; // posts a day a member's photos may fail to copy for (photo_tries)
const KINDS = new Set(["comment", "edit", "delete", "vote", "answer", "end", "change", "remove", "calloff"]);

/** Whether `error` is what JavaScript says of data it can't make sense of, rather than something that may work next time. */
const unreadable = (error) => (error instanceof TypeError || error instanceof SyntaxError || error instanceof RangeError)
  && !(/** @type {any} */ (error).remote || /** @type {any} */ (error).retryable); // (set by Cloudflare on errors from another object)

/**
 * `rows` as `member` is sent them (memberItem). One whose own records can't be made sense of is left out: it mustn't stop the
 * rest. Anything else that goes wrong, such as the database not answering, fails them all, so the member's site asks for the
 * same posts again rather than going on without one.
 * @param {Env} env @param {string} origin @param {any[]} rows @param {any} member
 */
export async function memberItems(env, origin, rows, member) {
  const items = await Promise.all(rows.map((r) => memberItem(env, origin, r, member).catch((error) => {
    if (!unreadable(error)) throw error;
    return attempt(env, "Sending a group's post", Promise.reject(error));
  })));
  return items.flatMap((i) => i ? [i] : []);
}

/**
 * A member's call to /_p/…, once checked (groupmembers.js signedMember: in, and let in): who they are (`caller`; a
 * member may read everything in the group), their row, the group, this site as host (`self`), and whether the group
 * is closing (`shut`: read-only for its last 30 days, but for members deleting what they wrote).
 * @typedef {{ env: Env, url: URL, db: D1Database, caller: import("../signed/hostroutes.js").Caller, member: any, group: any, self: any, body: any, shut: boolean }} MemberCall
 */

/** @type {import("../base/routes.js").Routes<MemberCall>} */
const GROUP_ROUTES = [
  ["POST", "/_p/items", async (c) => answered(c.shut ? { error: "This group has closed.", status: 409 } : await newPost(c.env, c.url, c.self, c.group, c.member, c.body))],
  ["POST", "/_p/records", async (c) => answered(await memberRecord(c.env, c.url, c.self, c.member, c.body, { shut: c.shut }))],
  ["POST", "/_p/like", like],
  ["POST", "/_p/people", people],
  // What became of the member's records here (sentchecks.js): while closing, too.
  ["POST", "/_p/records/check", (c) => checkRecords(c.env, c.caller, c.body, { host: c.self.person, rolesOf: (people) => roleProofs(c.env, c.self, people) })],
  ["POST", "/_p/report", report],
  ["GET", "/_p/items", posts],
  ["GET", ITEM_CALL_RE, readOne],
];

export async function handleGroupItems(request, env, url) {
  if (await groupHasGone(env)) return json({ error: "This group has closed." }, 410);
  const member = await signedMember(request, env, url);
  const group = member && (await theGroup(env.DB));
  if (!member || !group) return json({ error: "Not a member of this group." }, 401);
  if (!member.approved_at) return answered(await waitingAnswer(env.DB));
  const self = await hostOf(env);
  if (!self) return json({ error: "This group isn't ready yet." }, 409);
  const caller = { person: String(member.identity), id: Number(member.id), name: String(member.name ?? "A member"), mayRead: async () => true };
  return answerFrom(GROUP_ROUTES, request, url, { env, url, db: env.DB, caller, member, group, self,
    body: request.method === "POST" ? await readJson(request) : null, shut: Boolean(closingOf(group)) });
}

/**
 * POST /_p/like: a member liking a post or photo here, or taking it back (likes.js): kept apart, for its writer alone.
 * @param {MemberCall} c
 */
async function like({ env, db, caller, self, body, shut }) {
  if (shut) return json({ error: "This group has closed." }, 409);
  const taken = await takeLike(env, { person: caller.person, host: self.person, body,
    mayLike: async (item) => Boolean(await db.prepare("SELECT 1 FROM lists WHERE id = ? AND deleted_at IS NULL").bind(item).first()) });
  if (taken.error) return json({ error: taken.error }, taken.status);
  // Its writer's site is sent the post again (?since, below), and nobody else's: a like isn't a change for them.
  if (taken.changed) {
    const record = recordOf(body.sent);
    await db.prepare("UPDATE items SET likes_changed_at = ?2 WHERE id = COALESCE((SELECT post FROM item_photos WHERE photo = ?1), ?1)").bind(record?.item, now()).run();
  }
  return json({ ok: true, liked: taken.liked });
}

/**
 * POST /_p/people: identities and delegations a member's site is missing, after a pull that sent only those new since
 * it last asked.
 * @param {MemberCall} c
 */
async function people({ db, body }) {
  const ids = (Array.isArray(body?.people) ? body.people : []).filter(isId).slice(0, PEOPLE_AT_ONCE);
  const keys = (Array.isArray(body?.keys) ? body.keys : []).filter(isId).slice(0, PEOPLE_AT_ONCE);
  return json({ v: 2, people: ids.length ? await peopleFor(db, ids) : {}, delegations: keys.length ? await delegationsFor(db, keys) : {} });
}

/**
 * POST /_p/report: telling the admins (reports.js) about any member's post or comment here, apart from the teller's
 * own. The owner and admins are sent a note, which buzzes their phones for "might be illegal"; never whoever wrote it,
 * if they're one of them. With nobody else to tell, it isn't taken.
 * @param {MemberCall} c
 */
async function report({ env, url, db, caller, body, shut }) {
  if (shut) return json({ error: "This group has closed." }, 409);
  const runners = (author) => db.prepare(`SELECT id FROM group_members WHERE ${memberSql()} AND role IN ('owner', 'admin')
    AND identity IS NOT ? ORDER BY id`).bind(author).all().then((r) => r.results.map((x) => Number(x.id)));
  const taken = await takeReport(env, { reporter: caller.person, reporterName: caller.name, body,
    refuse: async (record) => (record.kind !== "comment" && record.kind !== "item" ? "That can't be reported here."
      : (await runners(record.author)).length ? null
      : "Only whoever wrote this runs the group, so there's nobody else to tell. If it's serious, see Staying safe, under Help.") });
  if (taken.error) return json({ error: taken.error }, taken.status);
  const recipients = await runners(taken.author);
  if (recipients.length && !taken.again) await outbox(env).sendNote({ origin: url.origin, kind: "report", item: taken.item, fp: taken.id, recipients });
  return json({ ok: true, id: taken.id });
}

/**
 * GET /_p/items: posts changed since (?since), or a page of older ones (?before, ?album, ?photos), or one (?id).
 * @param {MemberCall} c
 */
async function posts({ env, url, db, member, group, self }) {
  // ?album=<id>: only the posts in that album (section 10.16); ?photos=1: only posts with photos (All photos). Both
  // a page at a time, as ?before= is, from now when it isn't given.
  const album = ALBUM_RE.test(url.searchParams.get("album") ?? "") ? String(url.searchParams.get("album")) : null;
  const withPhotos = url.searchParams.get("photos") === "1";
  const before = Number(url.searchParams.get("before") ?? 0) || (album || withPhotos ? now() + 1 : 0);
  const since = Number(url.searchParams.get("since") ?? 0) || 0;
  // ?id=: one post, as the others come (a member opening one older than their site keeps).
  const only = idOrNull(url.searchParams.get("id"));
  const { results } = only
    ? await db.prepare(`SELECT i.*, l.n AS list_n, l.head AS list_head FROM items i JOIN lists l ON l.id = i.id
      WHERE i.type = 'post' AND i.id = ?`).bind(only).all()
    : before
    ? await db.prepare(`SELECT i.*, l.n AS list_n, l.head AS list_head FROM items i JOIN lists l ON l.id = i.id
      WHERE i.type = 'post' AND i.created_at < ?${album ? " AND json_extract(i.content, '$.album') = ?" : ""}${withPhotos ? " AND json_array_length(i.content, '$.photos') > 0" : ""}
      ORDER BY i.created_at DESC LIMIT ?`).bind(before, ...(album ? [album] : []), BEFORE_PAGE + 1).all()
    // A post whose likes changed counts as changed for its writer alone (likes.js): `seen_at` is when, for this member.
    // In two halves, each read in order from its own index and cut to a page, so a pull reads what changed and not
    // every post the group has (security review 2026-12 F1): posts whose `seen_at` is their `changed_at`
    // (items_changed), and this member's own posts whose likes changed after the post did (items_likes).
    : await db.prepare(`SELECT * FROM (
        SELECT * FROM (SELECT i.*, l.n AS list_n, l.head AS list_head, i.changed_at AS seen_at
          FROM items i JOIN lists l ON l.id = i.id
          WHERE i.changed_at > ?1 AND i.type = 'post' AND NOT (i.author = ?3 AND COALESCE(i.likes_changed_at, 0) > i.changed_at)
          ORDER BY i.changed_at LIMIT ?2)
        UNION ALL
        SELECT * FROM (SELECT i.*, l.n AS list_n, l.head AS list_head, i.likes_changed_at AS seen_at
          FROM items i JOIN lists l ON l.id = i.id
          WHERE i.author = ?3 AND i.likes_changed_at > ?1 AND i.likes_changed_at > i.changed_at AND i.type = 'post'
          ORDER BY i.likes_changed_at LIMIT ?2))
      ORDER BY seen_at LIMIT ?2`).bind(since, SINCE_PAGE + 1, String(member.identity)).all()
      .then((r) => ({ results: r.results.map((x) => ({ ...x, changed_at: x.seen_at })) }));
  const size = before ? BEFORE_PAGE : SINCE_PAGE;
  const more = results.length > size;
  const rows = results.slice(0, size);
  // Photo links for this member (share.js), as a friend's site gives a friend's; and, since this site isn't the
  // writer's, the signed records that make each post what it is now (memberItem).
  const items = await memberItems(env, url.origin, rows, member);
  const acting = [...new Set(items.flatMap((i) => i.records.map((x) => recordOf(x.sent)))
    .filter((r) => r?.kind === "calloff" && r.author !== self.owner).map((r) => r.author))];
  const roles = acting.length ? await roleProofs(env, self, acting) : {};
  // Deleted since, oldest first, GONE_PAGE at a time (the rest at the next ask: listhost.js pageEnd). None on a
  // member's first ask, which has nothing to take away.
  const deleted = before || only || !since ? [] : (await db.prepare(`SELECT id, deleted_at AS at FROM lists WHERE deleted_at > ? AND instr(id, '/') = 0
    ORDER BY deleted_at, id LIMIT ?`).bind(since, GONE_PAGE + 1).all()).results;
  const { gone, goneCut } = gonePage(deleted, GONE_PAGE);
  // Where the member's next ask starts: none for an older page or one post, which aren't a pull.
  const until = before || only ? null : pageEnd({ since, rows, more, goneCut, at: now() });
  const andMore = more || goneCut !== null;
  const keys = [...items.flatMap((i) => [i.sent, ...i.records.map((x) => x.sent)]), ...Object.values(roles).flatMap((p) => [p.join, p.role])].map(signingKeyOf);
  const authors = items.flatMap((i) => [i.sent, ...i.records.map((x) => x.sent)]).map((x) => recordOf(x)?.author).filter(Boolean);
  const people = [...new Set([...authors, self.owner])];
  // A member who has asked before (`since`) is sent only who's new to this site since; one that's missing someone
  // older asks for them (POST /_p/people). Otherwise, everyone in what's sent.
  const known = since && !before && !only ? await learntSince(db, keys, people, since)
    : { delegations: await delegationsFor(db, keys), people: await peopleFor(db, people) };
  return json({ v: 2, items, gone, until, more: andMore, roles, context: await groupObject(db, url.origin, group, member),
    delegations: known.delegations, people: known.people,
    ...(!before && !only && { mine: await mineSince(db, String(member.identity), since) }),
    // To its owner, on Cloudflare: how busy this group's site has been this week, for their busy-account warning
    // (allowances.js), since it shares their account.
    ...(!before && !only && member.role === "owner" && !selfHosted(env) && { usage: await ownUsage(db) }) });
}

/**
 * GET /_p/items/<id>, or one date's list of a repeating event (/_p/items/<id>/dates/<date>).
 * @param {MemberCall} c @param {RegExpExecArray | null} one
 */
async function readOne({ env, url, db, member, self }, one) {
  // One date of a repeating event: its own list, there once someone's answered (or called it off).
  if (one[2] && !DATE_RE.test(one[2])) return json({ error: "Not found." }, 404);
  if (one[2] && !(await db.prepare("SELECT 1 FROM lists WHERE id = ?").bind(dateList(one[1], one[2])).first())) {
    const event = await db.prepare("SELECT 1 FROM lists WHERE id = ? AND deleted_at IS NULL").bind(one[1]).first();
    return event ? json({ v: 2, empty: true }) : json({ error: "Not found." }, 404);
  }
  // ?after=: a member's site that checked up to there asks only for what's after (threads.js).
  const after = Math.max(0, Number(url.searchParams.get("after") ?? 0) || 0);
  const list = await readList(db, one[2] ? dateList(one[1], one[2]) : one[1], { host: self, after });
  // Not the members list (its id is the group's own): that's /_group/members/list.
  if (!list || one[1] === self.list) return json({ error: "Not found." }, 404);
  if (list.deleted) return json({ error: "Deleted.", deleted: true }, 410);
  // For an admin who removed something or called it off: the owner's signed `role` making them admin, with their `join`.
  const acting = [...new Set(entryRecords(list.entries).filter((r) => (r.kind === "remove" || r.kind === "calloff") && r.author !== self.owner && r.author !== self.person)
    .map((r) => r.author))];
  const roles = acting.length ? await roleProofs(env, self, acting) : {};
  // Likes on it, to the member who wrote it alone (likes.js).
  const writer = !one[2] && (await db.prepare("SELECT author FROM items WHERE id = ?").bind(one[1]).first());
  const likes = writer && String(writer.author) === String(member.identity) ? (await likesOf(db, [one[1]])).get(one[1]) ?? { count: 0, people: [] } : null;
  // (A date's list has no comments to turn off.)
  return listAnswer(db, list, { item: one[2] ? null : one[1], more: { roles, ...(likes && { likes }) },
    keys: Object.values(roles).flatMap((p) => [p.join, p.role]).map((s) => signingKeyOf(s)), people: [self.owner] });
}

/**
 * What's wrong with who a member's record mentions (`got`: {record, content}), or null: only members, as its words say,
 * and @here (content `here`) only if they may use it.
 */
async function groupMentionsWrong(env, got, text, self) {
  const listed = got.record.mentions ?? [];
  const shown = Array.isArray(got.content?.mentions) ? got.content.mentions : [];
  if (got.content?.here !== undefined && (got.content.here !== true || !says(text, "here"))) return "That says @here when its words don't.";
  if (!listed.length && !shown.length) return null;
  if (shown.length > listed.length || shown.some((m) => !listed.includes(m?.person) || typeof m.name !== "string" || !says(text, m.name))) {
    return "That mentions someone its words don't.";
  }
  const results = await membersAmong(env.DB, listed, "identity");
  const members = new Set(results.map((r) => String(r.identity)));
  members.add(self.owner);
  members.delete(got.record.author);
  return listed.every((p) => members.has(p)) ? null : "You can only mention people in this group.";
}

/**
 * @here on a new post: its owner and admins may use it, or anyone if they've said so; within
 * the day's allowance for each member and the group, taken there and then. Returns {release} or {error, status}.
 */
async function takeHere(env, group, member) {
  const db = env.DB;
  if (!isAdmin(member) && !group.here_anyone) return { error: "Only the group's admins can use @here.", status: 403 };
  const at = now();
  // An admin is held to their own allowance but not to the group's.
  const taken = await takeLog(db, { table: "here_log", value: Number(member.id), at, keep: 2 * 86400, returning: "rowid",
    perKey: [HERE_LIMITS.member, 86400], overall: isAdmin(member) ? null : [HERE_LIMITS.group, 86400] });
  if (!taken) return { error: "@here has been used a lot today. Mention people by name instead.", status: 429 };
  return { release: async () => { await db.prepare("DELETE FROM here_log WHERE rowid = ?").bind(taken.rowid).run(); } };
}

/** A new post's words and what it is, checked: a message saying what's wrong, or null. */
function postTrouble(self, member, post, photos, files, labels) {
  const type = post?.content?.type;
  if (!post?.record || post.record.kind !== "item" || post.record.host !== self.person || post.record.author !== member.identity
    || post.record.audience || (type !== "post" && type !== "event")) return "That isn't a post for this group.";
  // Labels: only the group's own (`labels`, as its admins set them: groups.js about).
  if (post.content.labels !== undefined && (!labelsOk(post.content.labels) || post.content.labels.some((l) => !labels.includes(l)))) {
    return "Use the group's own labels.";
  }
  const odd = notWords(post.content);
  if (odd) return odd;
  if (post.content.photos !== undefined && !Array.isArray(post.content.photos)) return "That post's photos aren't a list.";
  const text = post.content.text ?? "";
  if (text !== cleanText(text)) return "That post's words aren't as written.";
  if (text.length > MAX_GROUP_TEXT) return `Posts can be up to ${MAX_GROUP_TEXT} characters.`;
  const listed = Array.isArray(post.content.photos) ? post.content.photos : [];
  if (type === "event") {
    if (listed.length || post.content.poll !== undefined) return "An event can't have photos or a poll.";
    const wrong = eventTrouble(post.content.event, now(), { repeats: true });
    if (wrong) return wrong;
  } else {
    const wrong = pollTrouble(post.content.poll, now());
    if (wrong) return wrong;
    if (!text && !listed.length && !post.content.poll) return "Write something or add a photo.";
    if (post.content.poll && !text) return "Write the question your poll asks.";
  }
  if (listed.length > MAX_GROUP_PHOTOS) return `Up to ${MAX_GROUP_PHOTOS} photos in a group post.`;
  if (listed.length !== photos.length || files.length !== photos.length) return "That post's photos aren't all here.";
  return null;
}

/**
 * Each photo of a new post (`post`'s content lists them): the member's own item, as listed, and a signed link to its
 * file (and thumbnail) on their own site. Returns {copies: [{hash, thumb_hash, src, thumbSrc, size}]} to copy, or {error}.
 */
async function checkPhotos(post, photos, files, self, member) {
  const listed = Array.isArray(post.content.photos) ? post.content.photos : [];
  const copies = [];
  for (let i = 0; i < photos.length; i++) {
    const p = photos[i];
    if (!p?.record || p.record.kind !== "item" || p.record.author !== member.identity || p.record.host !== self.person || p.content?.type !== "photo") {
      return { error: "That isn't a photo of yours." };
    }
    if (listed[i]?.item !== (await fingerprintOf("record", p.bytes)) || PHOTO_FIELDS.some((f) => listed[i][f] !== p.content[f])) {
      return { error: "That post's photos aren't the ones sent." };
    }
    const { hash, thumb_hash, size, width, height } = p.content;
    const side = (n) => Number.isSafeInteger(n) && n > 0 && n <= 20_000;
    const src = /^[0-9a-f]{64}$/.test(hash ?? "") && signedLink(String(member.origin), files[i]?.src, hash);
    const thumbSrc = /^[0-9a-f]{64}$/.test(thumb_hash ?? "") && signedLink(String(member.origin), files[i]?.thumbSrc, thumb_hash);
    if (!src || !thumbSrc || !side(width) || !side(height) || !Number.isSafeInteger(size) || size <= 0) return { error: "Unexpected photo details." };
    if (size > PHOTO_BYTES) return { error: "That photo is too big for a group." };
    copies.push({ hash, thumb_hash, src, thumbSrc, size });
  }
  return { copies };
}

/**
 * Whether the member may add this post now: their posts and photos so far (in ten minutes, today), the group's room for
 * photos, their records a day, and the failed photo copies a day. Returns {day} (today's number, for the photo-failure
 * count) or {error} (always a 429).
 *
 * These are limits read first and written later (takeGroupPost), not one statement. That holds only because the
 * group's object takes one request at a time and nothing between the reading here and the writing there waits for
 * another site (copyPhotos comes after, which is why a post whose photos fail is counted, then taken back): so two
 * posts can't both pass. Don't call another site between this and takeGroupPost; if that must change, the counts go in
 * the insert's WHERE, as takeHere's do.
 */
async function checkRoom(db, self, member, copies) {
  const at = now();
  const [recent, daily, photosToday, bytes] = await db.batch([
    db.prepare("SELECT COUNT(*) AS n FROM items WHERE author = ? AND type = 'post' AND created_at > ?").bind(member.identity, at - rateWindow(POST_RATE.seconds)),
    db.prepare("SELECT COUNT(*) AS n FROM items WHERE author = ? AND type = 'post' AND created_at > ?").bind(member.identity, at - 86400),
    db.prepare("SELECT COUNT(*) AS n FROM items WHERE author = ? AND type = 'photo' AND created_at > ?").bind(member.identity, at - 86400),
    db.prepare("SELECT COALESCE(SUM(size), 0) AS n FROM media WHERE item_id IS NOT NULL"),
  ]);
  const n = (r) => Number(r.results[0]?.n ?? 0);
  const adding = copies.reduce((sum, f) => sum + f.size + THUMB_BYTES, 0);
  if (n(recent) >= POST_RATE.count || n(daily) >= POST_RATE.daily || n(photosToday) + copies.length > POST_RATE.photos || n(bytes) + adding > GROUP_BYTES) {
    return { error: "That's a lot of posts or photos for now, or the group is full of photos. Try again later." };
  }
  // A post is a record too (and each photo with it): within the member's records a day (listhost.js).
  if (await overDailyRecords(db, String(member.identity), "item", self.list)) return { error: DAILY_RECORDS_SAID };
  // Posts whose photos couldn't be copied are taken back, with everything the limits above count, so those are counted
  // too: a few a day (security review 2026-11 M8).
  const day = Math.floor(at / 86400);
  const tries = copies.length ? Number((await db.prepare("SELECT n FROM photo_tries WHERE identity = ? AND day = ?").bind(member.identity, day).first())?.n ?? 0) : 0;
  if (tries >= PHOTO_TRIES) return { error: "Your photos couldn't be fetched from your site several times today. Try again tomorrow." };
  return { day };
}

/**
 * Copies a new post's files from the member's site. If that goes wrong, the post and its photos are taken back (`made`:
 * takeGroupPost's), `release` gives back the @here it used, and the failure is counted against the member for the day.
 * Returns an error message, or null.
 */
async function copyOrUndo(env, copies, { made, release, member, day }) {
  try {
    await copyPhotos(env, copies);
    return null;
  } catch (error) {
    await made.undo();
    await release();
    await env.DB.batch([
      env.DB.prepare(`INSERT INTO photo_tries (identity, day, n) VALUES (?, ?, 1) ON CONFLICT(identity, day) DO UPDATE SET n = n + 1`).bind(member.identity, day),
      env.DB.prepare("DELETE FROM photo_tries WHERE day < ?").bind(day - 1),
    ]);
    return error.message;
  }
}

/** A member's new post (POST /_p/items). */
async function newPost(env, url, self, group, member, body) {
  const db = env.DB;
  const mine = await theirs(env, String(member.identity), { sent: body?.sent, delegation: body?.delegation });
  if (mine.error) return { error: mine.error, status: 400 };
  const post = sentRecord(body.sent);
  const photosSent = Array.isArray(body.photos) ? body.photos.slice(0, MAX_GROUP_PHOTOS + 1) : [];
  const photos = photosSent.map(sentRecord);
  const files = Array.isArray(body.files) ? body.files.slice(0, MAX_GROUP_PHOTOS + 1) : [];
  const trouble = postTrouble(self, member, post, photos, files, groupLabels(group));
  if (trouble) return { error: trouble, status: 400 };
  const text = String(post.content.text ?? "");
  const listed = Array.isArray(post.content.photos) ? post.content.photos : [];
  const { copies, error: photoError } = await checkPhotos(post, photos, files, self, member);
  if (photoError) return { error: photoError, status: 400 };
  const wrong = await groupMentionsWrong(env, post, text, self);
  if (wrong) return { error: wrong, status: 400 };
  // Into one of the group's albums (section 10.16): photos only, and the album has to be here.
  if (post.content.album !== undefined) {
    if (typeof post.content.album !== "string" || !ALBUM_RE.test(post.content.album) || post.content.type !== "post") return { error: "That isn't one of the group's albums.", status: 400 };
    if (!(await db.prepare("SELECT 1 FROM group_albums WHERE id = ?").bind(post.content.album).first())) return { error: "That album isn't there any more.", status: 404 };
    if (!listed.length || post.content.poll) return { error: "An album takes photos: add some, and leave the poll for another post.", status: 400 };
  }
  const room = await checkRoom(db, self, member, copies);
  if (room.error) return { error: room.error, status: 429 };
  let release = async () => {};
  if (post.content.here === true) {
    const here = await takeHere(env, group, member);
    if (here.error) return { error: here.error, status: here.status };
    release = here.release;
  }
  await keepMemberProfile(env, String(member.identity), body.profile);
  const made = await takeGroupPost(env, self, String(member.identity), { sent: body.sent, post, photosSent, photos }, { delegation: mine.delegation });
  if (made.error) { await release(); return { error: made.error, status: 400 }; }
  const id = made.id;
  const copyError = await copyOrUndo(env, copies, { made, release, member, day: room.day });
  if (copyError) return { error: copyError, status: 400 };
  // Those it mentions are told; @here tells everyone.
  if (post.content.here === true) await outbox(env).sendNote({ origin: url.origin, kind: "here", item: id, audience: "members" });
  else await queueToPeople(env, url.origin, { kind: "item", item: id, people: post.record.mentions ?? [], except: String(member.identity) });
  return { ok: true, id, receipt: made.receipt };
}

/**
 * Takes a member's post (newPost), checked already, its photos first (each an item of its own), and writes their rows.
 * Returns {id, receipt, photos (their item ids), undo (takes it all back again)} or {error}.
 * @param {any} env @param {any} self @param {string} author
 * @param {{ sent: any, post: any, photosSent: any[], photos: any[] }} what
 * @param {{ delegation?: any }} [options]
 */
async function takeGroupPost(env, self, author, { sent, post, photosSent, photos }, { delegation = null } = {}) {
  const db = env.DB;
  const lookups = withDelegation(lookupsFor(env), delegation);
  const rules = ownerOnlyRules(self);
  const taken = []; // the photos taken so far
  let postId = null; // the post, once it's taken
  const undo = async () => {
    for (const id of [...taken.map((t) => t.id), ...(postId ? [postId] : [])]) { await tombstone(db, id); await itemGone(env, id); }
  };
  for (let i = 0; i < photos.length; i++) {
    const answer = await takeRecord(db, { sent: photosSent[i], host: self, lookups, group: rules });
    if (answer.refused) { await undo(); return { error: answer.refused }; }
    taken.push({ id: answer.entry.fp, at: answer.entry.taken, content: photos[i].content });
  }
  const answer = await takeRecord(db, { sent, host: self, lookups, group: rules });
  if (answer.refused) { await undo(); return { error: answer.refused }; }
  await keepKnown(db, delegation);
  const id = answer.entry.fp;
  const written = answer.entry.taken;
  const event = post.content.type === "event";
  // The post's row, its photos' rows and files' rows, referenced before any files arrive, so none is cleared away
  // meanwhile.
  postId = id;
  try {
    await db.batch([
      db.prepare(`INSERT INTO items (id, author, type, content, created_at, changed_at, author_last, audience, version, tally)
        VALUES (?, ?, 'post', ?, ?, ?, ?, 'group', ?, ?)`).bind(id, author, JSON.stringify(post.content), written, answer.entry.taken, id, id,
        post.content.poll ? JSON.stringify({ votes: {}, ended_at: null }) : event ? JSON.stringify({ answers: {} }) : null),
      ...taken.flatMap((t, i) => [
        db.prepare("INSERT INTO items (id, author, type, content, created_at, changed_at, author_last, audience) VALUES (?, ?, 'photo', ?, ?, ?, ?, 'group')")
          .bind(t.id, author, JSON.stringify(t.content), t.at, t.at, t.id),
        db.prepare("INSERT INTO item_photos (photo, post, position) VALUES (?, ?, ?)").bind(t.id, id, i),
        db.prepare(`INSERT INTO media (source, path, kind, created_at, width, height, hash, thumb_hash, size, type, item_id)
          VALUES ('afterwrd', ?, 'photo', ?, ?, ?, ?, ?, ?, 'image/jpeg', ?)`)
          .bind(`group/${t.content.hash}.jpg`, t.at, t.content.width, t.content.height, t.content.hash, t.content.thumb_hash, t.content.size + THUMB_BYTES, t.id),
      ]),
    ]);
  } catch (error) {
    await undo();
    return { error: error.message };
  }
  return { id, receipt: answer.receipt, photos: taken.map((t) => t.id), undo };
}

/** A member's record on a post here (POST /_p/records). Once the group's closed (`shut`), only their own deletes. */
async function memberRecord(env, url, self, member, body, { shut = false } = {}) {
  const db = env.DB;
  const mine = await theirs(env, String(member.identity), { sent: body?.sent, delegation: body?.delegation });
  if (mine.error) return { error: mine.error, status: 400 };
  const got = sentRecord(body.sent);
  const { record, content } = got;
  const id = String(record.item ?? "");
  if (!KINDS.has(record.kind) || !isId(id) || record.host !== self.person) return { error: "That didn't work.", status: 400 };
  if (WITH_CONTENT.has(record.kind) !== (content !== undefined)) return { error: "That didn't work.", status: 400 };
  if (shut && record.kind !== "delete") return { error: "This group has closed.", status: 409 };
  // At most so many a day from one member, across all the group's posts (listhost.js); never an admin's clear-up.
  if (await overDailyRecords(db, String(member.identity), String(record.kind), self.list)) return { error: DAILY_RECORDS_SAID, status: 429 };
  const item = await db.prepare("SELECT id, author, type, content, version, tally, audience FROM items WHERE id = ?").bind(id).first();
  if (!item) return { error: "That post isn't here any more.", status: 404 };
  const now_ = JSON.parse(String(item.content));
  // A change to a post's photos only ever takes some out.
  if (record.kind === "change" && content?.photos !== undefined) {
    const there = new Set(photosIn(now_).map((p) => p.item));
    if (!Array.isArray(content.photos) || !content.photos.every((p) => there.has(p?.item))) return { error: "Those aren't that post's photos.", status: 400 };
  }
  if (content !== undefined) {
    const text = typeof content?.text === "string" ? content.text : "";
    const refused = wordsRefused(now_, record, id, content, { maxPost: MAX_GROUP_TEXT });
    if (refused) return { error: refused, status: 400 };
    if (record.kind === "comment" || record.kind === "edit") {
      const wrong = await groupMentionsWrong(env, got, text, self);
      if (wrong) return { error: wrong, status: 400 };
    }
  }
  if (record.kind === "edit" && record.about === id && now_.type === "event") return { error: "An event's words change with the event: use Change it.", status: 400 };
  if (record.kind === "calloff" && now_.type !== "event") return { error: "That isn't an event.", status: 400 };
  // A photo goes with its post: taking one out on its own would leave the post listing a photo that isn't there.
  if ((record.kind === "delete" || record.kind === "remove") && record.about === id && item.type === "photo") {
    return { error: "A photo goes with its post: delete or remove the whole post instead.", status: 400 };
  }
  if (record.date && item.type !== "post") return { error: "That isn't an event.", status: 400 };
  // Any member may answer; a change names no guests (no invitation list comes with one, so one that says it has guests
  // is refused).
  const plan = await kindPlan(item, now_, got, { isGuest: async () => true, invited: (fp) => guestsFor(env, null, null, fp) });
  if (plan.refused) return { error: plan.refused, status: 409 };
  await keepMemberProfile(env, String(member.identity), body.profile);
  const rules = record.kind === "remove" || record.kind === "calloff" ? await adminRules(env, self) : ownerOnlyRules(self);
  // One date of a repeating event: its own list, started by the first answer to it, the event's writer's.
  const answer = await takeRecord(db, { sent: body.sent, host: self, lookups: mine.lookups, group: rules, owner: String(item.author) });
  if (answer.refused) return { error: takeRefusalSaid(answer.refused), status: 409 };
  await keepKnown(db, mine.delegation);
  // Removed by an admin: anything reported about it is dealt with (reports.js).
  if (record.kind === "remove") await markRemoved(db, record.about, record.author);
  if (answer.deleted) {
    // An event still to come: those going, or who might, are told it's off.
    if (now_.type === "event" && !now_.event?.cancelled && finishedAt(now_.event) > now()) {
      await queueToPeople(env, url.origin, { kind: "gone-off", item: id, people: answering(item.tally, now_.event), except: String(member.identity) });
    }
    // A repeating one's dates go with it.
    if (now_.event?.rrule) await tombstoneDates(db, id);
    // A post's photos go with it.
    await deleteWithPhotos(env, id);
    return { ok: true, deleted: true, n: answer.entry?.n ?? null };
  }
  if (record.date) {
    await refreshDate(db, id, record.date);
    // One date called off: those going that day, or who might, are told.
    if (record.kind === "calloff") {
      await queueToPeople(env, url.origin, { kind: "calloff", item: dateList(id, record.date), fp: answer.entry.fp,
        people: answering(item.tally, now_.event, record.date), except: String(member.identity) });
    }
    return { ok: true, receipt: answer.receipt ?? null, n: answer.entry?.n ?? null };
  }
  await refreshItem(db, id);
  if (record.kind === "comment") await queueComment(env, url.origin, id, item, record, answer.entry.fp);
  if ((record.kind === "change" && (plan.moved || plan.cancelled)) || record.kind === "calloff") {
    await queueToPeople(env, url.origin, { kind: record.kind, item: id, fp: answer.entry.fp, people: answering(item.tally, now_.event), except: String(member.identity) });
  }
  return { ok: true, receipt: answer.receipt ?? null, n: answer.entry?.n ?? null };
}

