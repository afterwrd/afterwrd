// What a friend's post page and a group's have alike (posts.js, groups.js), given the source it's from (sources.js): its
// conversation as the page shows it (comments), a poll counted again from it (recountPoll), a photo's page
// (photoComments), and an event as a calendar file (eventFile). What stays each side's own: how the copy is found and
// asked for again, a group's repeating event dates, and who may remove a comment (the words for it come from the
// source: removedByName).
import { likedHere } from "../posts/likes.js";
import { blockedAmong } from "../friends/blocks.js";
import { friendshipsOf } from "../friends/friendship.js";
import { readThread } from "../copies/readthread.js";
import { workOut } from "../posts/itemkinds.js";
import { thread as itemComments } from "../posts/itemlist.js";
import { icsFile } from "../posts/calendar.js";
import { ownPerson } from "../owner/owner.js";

/**
 * Comments in a conversation just read that were deleted or removed: their words go from Notifications too, as they
 * have from the conversation (security review 2026-11 L16).
 * @param {D1Database} db @param {any[]} comments
 */
export async function forgetGoneWords(db, comments) {
  const gone = comments.filter((c) => c.state === "deleted" || c.state === "removed" || c.state === "gone").map((c) => c.fp).filter(Boolean);
  if (gone.length) await db.prepare("UPDATE notices SET text = NULL WHERE fp IN (SELECT value FROM json_each(?)) AND text IS NOT NULL").bind(JSON.stringify(gone)).run();
}

/**
 * Who removed a comment, in words: on a friend's post, by name (or not at all, if not known here); on a group's, the
 * group itself (clearing up after someone removed: grouphost.js clearUp), its owner, or one of its admins (lists.js
 * GroupRules), by name.
 * @param {Source} src @param {any} t readThread's answer @param {string} p
 */
function removedByName(src, t, p) {
  if (src.kind === "friend") return t.names.get(p) ?? null;
  const name = t.names.get(p) ?? "Someone";
  return p === t.host ? "the group" : p === t.owner ? `the group's owner, ${name}` : t.admins.has(p) ? `${name}, an admin` : name;
}

/**
 * The comments on a friend's or a group's signed post or photo (its own list, `id`), read from their site and checked
 * (readthread.js), as the page shows them: each named as the owner here knows them (names.js: "your friend", "not your
 * friend Bob", a friend's new name), folded if blocked (blocks.js), and how the owner here stands with each (a friend's
 * name leads to their page; anyone else can be asked to be friends through this friend or group: introductions.js).
 * A group's also carries its admins (for its repeating event's dates) and who likes a photo the owner posted there.
 * @param {any} ctx @param {Source} src @param {string} id
 * @param {any[]} [people] a group's members, to name people by (readthread.js)
 * @returns {Promise<Record<string, any>>}
 */
export async function comments(ctx, src, id, people = []) {
  const t = await readThread(ctx.env, ctx.url.origin, src, id, { people });
  if (t.error) return { thread: null, list: null, problem: t.error };
  const read = t.entries.map((e) => ({ n: e.n, fp: e.fp, taken: e.taken, failed: e.state === "failed",
    r: e.record ? { record: e.record, content: e.content } : null }));
  const shown = itemComments(read, { item: id });
  const blocked = await blockedAmong(ctx.db, shown.map((c) => c.author));
  await forgetGoneWords(ctx.db, shown);
  const ties = await friendshipsOf(ctx.db, shown.map((c) => c.author));
  for (const c of shown) {
    c.blocked = blocked.has(c.author);
    if (c.author) Object.assign(c, { name: t.names.get(c.author) ?? "Someone" }, t.tags.get(c.author));
    if (c.removedBy) c.removedByName = removedByName(src, t, c.removedBy);
    c.tie = c.author ? ties.get(c.author) ?? null : null;
  }
  const me = await ownPerson(ctx.db);
  const problem = t.problem ? `${src.name}'s site sent a conversation that doesn't add up, so what's after that isn't shown.`
    : t.changed ? `${src.name}'s site has changed this conversation since you last saw it.` : null;
  // What was checked, for counting a poll again (only from the start: a thread read from a checkpoint can't be). In one
  // that doesn't add up, only what's before the break: never the host's own totals, which may count what's after it.
  const counted = read[0]?.n === 1 ? read.map((e) => ({ e, r: e.failed ? null : e.r })) : null;
  const askVia = src.kind === "group" ? { group: src.id } : src.row.reached_at ? { through: src.id } : null;
  return { thread: shown, list: { host: t.host, me, seen: t.seen, mine: t.mine, commentsOff: t.commentsOff === true, askVia },
    problem, counted,
    ...(src.kind === "group" && { admins: t.admins, photoLikes: t.likes ? { count: t.likes.count, names: t.likes.people.map((p) => t.names.get(p) ?? "Someone") } : null }) };
}

/**
 * A poll (`item`, id `id`) counted again from its checked list (`shown.counted`: polls are public, anyone who can see
 * one can count it), and kept on its copy, so Home shows what was counted here; if the host's totals were different,
 * the page says so (`shown.problem`).
 * @param {any} ctx @param {Source} src @param {string} id @param {any} item @param {any} shown comments' answer
 */
export async function recountPoll(ctx, src, id, item, shown) {
  if (!item.poll || !shown.counted) return;
  const worked = workOut(shown.counted, { id, author: item.author });
  const ordered = (o) => JSON.stringify(Object.fromEntries(Object.entries(o).sort()));
  if (item.tally && ordered(item.tally.votes ?? {}) !== ordered(worked.tally.votes)) {
    shown.problem ??= `${src.name}'s site's totals were wrong; these are counted from the votes themselves.`;
  }
  await ctx.db.prepare(`UPDATE copies SET tally = ? WHERE id = ? AND ${src.column} = ?`).bind(JSON.stringify(worked.tally), id, src.id).run();
}

/**
 * A photo's page (photo `at`, counted from 1, in `item`, a friend's or group's post `id`): its own comments, its heart
 * (likes.js: filled if the owner here likes it), and, for a post with one photo, the post's comments too (its photo's
 * page is the post's, as Facebook does). Null if there's no such photo.
 * @param {any} ctx @param {Source} src @param {string} id @param {any} item @param {number} at @param {any[]} [people]
 */
export async function photoComments(ctx, src, id, item, at, people = []) {
  const photo = (at >= 1 && at <= item.photos.length) ? item.photos[at - 1]?.item : null;
  if (!photo) return null;
  const { admins: _, ...own } = await comments(ctx, src, photo, people);
  void _;
  const onPost = item.photos.length === 1 ? await comments(ctx, src, id, people) : null;
  return { ...own, photoLiked: (await likedHere(ctx.db, [photo])).has(photo),
    ...(onPost && { postThread: onPost.thread && { thread: onPost.thread, list: onPost.list }, postProblem: onPost.problem }) };
}

/**
 * A calendar file for an event: `e` as pages show it, its page here, and who it's from.
 * @param {any} e @param {{ uid: string, url: string, about: string }} about
 */
export const eventFile = (e, { uid, url, about }) => new Response(icsFile({ ...e, all_day: e.all_day ? 1 : 0 }, { uid, url, about }), {
  headers: { "Content-Type": "text/calendar; charset=utf-8", "Content-Disposition": 'attachment; filename="event.ics"', "Cache-Control": "private, no-store" } });
