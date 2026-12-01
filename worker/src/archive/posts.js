// Posts' own pages (routes.js): the owner's signed posts and events, and friends' signed posts and photos, each read
// and checked from where it's kept.
import { diaryData } from "../diary.js";
import { likedHere } from "../likes.js";
import { blockedAmong } from "../blocks.js";
import { friendshipsOf } from "../connect.js";
import { friendItem, friendThread, pullItems, refreshLinks } from "../friendcopies.js";
import { ownHost } from "../items.js";
import { workOut } from "../itemkinds.js";
import { loadThread, ownItem, ownItemsWhere, thread as itemComments } from "../items.js";
import { postId as postAddress } from "../../public/static/activity.js";
import { icsFile } from "../calendar.js";
import { findTarget } from "./comments.js";
import { safeNext } from "../auth.js";
import { peopleShown } from "../names.js";
import { all, first } from "./data.js";

/** A friend's signed post (afterwrd 2: friendcopies.js), its comments read from their site and checked. */
export async function friendItemPost(ctx, params, connectionId, id) {
  const connection = await first(ctx.db, "SELECT * FROM connections WHERE id = ? AND approved_at IS NOT NULL", [Number(connectionId)]);
  if (!connection) return null;
  let item = await friendItem(ctx.db, connection.id, id);
  if (!item) { await pullItems(ctx.env, ctx.url.origin, connection); item = await friendItem(ctx.db, connection.id, id); }
  if (!item) return null;
  // Its photo links run out or soon will (friendcopies.js refreshLinks): asked for again, with new ones.
  if (await refreshLinks(ctx.env, ctx.url.origin, [item], { work: ctx.work })) item = (await friendItem(ctx.db, connection.id, id)) ?? item;
  // Waiting for its comments from before afterwrd 2, as last heard (before.js): asked again, since they may be in now.
  if (item.list?.frozenUntil) {
    await pullItems(ctx.env, ctx.url.origin, connection).catch(() => null);
    item = (await friendItem(ctx.db, connection.id, id)) ?? item;
  }
  // An event: who's coming, as its site says now (one signed call), not as last heard.
  if (item.event) {
    await pullItems(ctx.env, ctx.url.origin, connection).catch(() => null);
    item = await friendItem(ctx.db, connection.id, id);
    if (!item) return null;
  }
  const shown = await friendComments(ctx, connection, id, item.author);
  // A poll counted again from its checked list (polls are public: anyone who can see one can count it), and kept, so
  // Home shows what was counted here; if the host's totals were different, the page says so.
  if (item.poll && shown.counted) {
    const worked = workOut(shown.counted, { id, author: item.author });
    const ordered = (o) => JSON.stringify(Object.fromEntries(Object.entries(o).sort()));
    if (item.tally && ordered(item.tally.votes ?? {}) !== ordered(worked.tally.votes)) {
      shown.problem ??= `${connection.name}'s site's totals were wrong; these are counted from the votes themselves.`;
    }
    await ctx.db.prepare("UPDATE copies SET tally = ? WHERE id = ? AND connection_id = ?").bind(JSON.stringify(worked.tally), id, connection.id).run();
  }
  // Read again: names learnt from the thread (friendcopies.js friendThread), and any count just kept.
  item = (await friendItem(ctx.db, connection.id, id)) ?? item;
  // Brought over from afterwrd 1 and waiting for its old comments (its host says so: before.js): no comment box yet.
  if (shown.list) shown.list.frozenUntil = item.list?.frozenUntil ?? null;
  return { item, ...shown };
}

/**
 * Comments in a conversation just read that were deleted or removed: their words go from Notifications too, as they
 * have from the conversation (security review 2026-11 L16).
 */
export async function forgetGoneWords(db, comments) {
  const gone = comments.filter((c) => c.state === "deleted" || c.state === "removed" || c.state === "gone").map((c) => c.fp).filter(Boolean);
  if (gone.length) await db.prepare("UPDATE notices SET text = NULL WHERE fp IN (SELECT value FROM json_each(?)) AND text IS NOT NULL").bind(JSON.stringify(gone)).run();
}

/** The comments on a friend's signed post or photo (its own list, `id`), read from their site and checked. */
export async function friendComments(ctx, connection, id, owner) {
  const t = await friendThread(ctx.env, ctx.url.origin, connection, id);
  if (t.error) return { thread: null, list: null, problem: t.error };
  const read = t.entries.map((e) => ({ n: e.n, fp: e.fp, taken: e.taken, failed: e.state === "failed",
    r: e.record ? { record: e.record, content: e.content } : null }));
  const comments = itemComments(read, { owner, item: id });
  const names = new Map(t.entries.filter((e) => e.by).map((e) => [e.by, e.name]));
  // How each is known here (names.js): "friend of Ann", "not your friend Bob", a friend's new name.
  const tags = new Map(t.entries.filter((e) => e.by).map((e) => [e.by, { label: e.label, warn: e.warn, renamed: e.renamed }]));
  const blocked = await blockedAmong(ctx.db, comments.map((c) => c.author));
  // How the owner here stands with each commenter: a friend's name leads to their page; anyone else can be asked to be
  // friends through this friend (connect.js passOnAsk; views/items.js commenterName).
  await forgetGoneWords(ctx.db, comments);
  const ties = await friendshipsOf(ctx.db, comments.map((c) => c.author));
  for (const c of comments) { c.name = names.get(c.author) ?? "Someone"; Object.assign(c, tags.get(c.author)); c.blocked = blocked.has(c.author); if (c.removedBy) c.removedByName = names.get(c.removedBy) ?? null; c.tie = ties.get(c.author) ?? null; }
  const me = await ownHost(ctx.env);
  const problem = t.problem ? `${connection.name}'s site sent a conversation that doesn't add up, so what's after that isn't shown.`
    : t.changed ? `${connection.name}'s site has changed this conversation since you last saw it.` : null;
  // What was checked, for counting a poll again (only from the start: a thread read from a checkpoint can't be). In one
  // that doesn't add up, only what's before the break: never the host's own totals, which may count what's after it.
  const counted = read[0]?.n === 1 ? read.map((e) => ({ e, r: e.failed ? null : e.r })) : null;
  return { thread: comments, list: { host: t.host, me: me?.person, seen: t.seen, mine: t.mine, commentsOff: t.commentsOff === true,
    askVia: connection.reached_at ? { through: connection.id } : null }, problem, counted, admins: t.admins };
}

/** A photo in a friend's signed post, from the post (afterwrd 2): its own comments, read from their site. */
export async function friendItemPhoto(ctx, params, connectionId, id, index) {
  const connection = await first(ctx.db, "SELECT * FROM connections WHERE id = ? AND approved_at IS NOT NULL", [Number(connectionId)]);
  const item = connection && (await friendItem(ctx.db, connection.id, id));
  const at = Number(index);
  if (!item || !(at >= 1 && at <= item.photos.length) || !item.photos[at - 1]?.item) return null;
  const back = params.get("back") ? safeNext(params.get("back"), ctx.url) : `/#fi${connection.id}-${id}`;
  // A post with one photo: its photo's page is the post's, with the post's comments (as Facebook does).
  const onPost = item.photos.length === 1 ? await friendComments(ctx, connection, id, item.author) : null;
  const photo = item.photos[at - 1].item;
  return { item, index: at, back, ...(await friendComments(ctx, connection, photo, item.author)),
    photoLiked: (await likedHere(ctx.db, [photo])).has(photo), // the heart on it, filled if the owner here likes it (likes.js)
    ...(onPost && { postThread: onPost.thread && { thread: onPost.thread, list: onPost.list }, postProblem: onPost.problem }) };
}

/** One of the owner's own signed posts (afterwrd 2: items.js), with its comments. */
export async function itemPost(ctx, params, id) {
  const item = await ownItem(ctx.db, id);
  if (!item) return null;
  const list = await loadThread(ctx.env, id);
  if (!list) return null;
  const comments = itemComments(list.entries, { owner: item.author, item: id });
  // Friends by the name the owner approved, and a friend's new name (names.js).
  const { names, tags } = await peopleShown(ctx.db, comments.flatMap((c) => [c.author, c.removedBy]), { me: item.author });
  for (const c of comments) { if (c.author) { c.name = names.get(c.author) ?? "Someone"; Object.assign(c, tags.get(c.author)); } if (c.removedBy) c.removedByName = names.get(c.removedBy) ?? null; }
  // An event's page: friends who could still be invited (those with an identity: a signed invitation names them).
  if (item.event) {
    const asked = new Set(item.event.guests.map((g) => g.id));
    item.invitable = (await all(ctx.db, `SELECT id, name FROM connections WHERE approved_at IS NOT NULL AND connected_at IS NOT NULL
      AND identity IS NOT NULL ORDER BY name COLLATE NOCASE`)).filter((f) => !asked.has(f.id));
  }
  // A post for chosen friends: who, by name, and whether the list it came from has changed since (friendlists.js).
  if (item.audience) {
    const guests = await all(ctx.db, `SELECT g.connection_id AS id, c.name FROM item_guests g JOIN connections c ON c.id = g.connection_id
      WHERE g.item = ? ORDER BY c.name COLLATE NOCASE`, [id]);
    item.audience.who = guests.map((g) => String(g.name));
    if (item.audience.list !== null) {
      const now_ = (await all(ctx.db, "SELECT connection_id AS id FROM friend_list_members WHERE list_id = ?", [item.audience.list])).map((m) => Number(m.id));
      const then = new Set(guests.map((g) => Number(g.id)));
      item.audience.changed = now_.length !== then.size || now_.some((m) => !then.has(m));
    }
  }
  return { item, thread: comments, list: { ...item.list, seen: list.seen } };
}

/** Changing the owner's own signed event. */
export async function itemEventEdit(ctx, params, id) {
  const item = await ownItem(ctx.db, id);
  if (!item?.event) return null;
  const list = await loadThread(ctx.env, id);
  return list ? { item, list: { ...item.list, seen: list.seen } } : null;
}

/** A calendar file for an event: `e` as pages show it, its page here, and who it's from. */
export const eventFile = (e, { uid, url, about }) => new Response(icsFile({ ...e, all_day: e.all_day ? 1 : 0 }, { uid, url, about }), {
  headers: { "Content-Type": "text/calendar; charset=utf-8", "Content-Disposition": 'attachment; filename="event.ics"', "Cache-Control": "private, no-store" } });

/** The owner's own signed event as a calendar file. */
export async function itemEventFile(ctx, params, id) {
  const item = await ownItem(ctx.db, id);
  if (!item?.event) return null;
  const page = `${ctx.url.origin}/posts/${id}`;
  return eventFile(item.event, { uid: `${ctx.url.origin}/items/${id}`, url: page, about: [item.text, page].filter(Boolean).join("\n\n") });
}

/** A friend's signed event, from the owner's copy of it, as a calendar file. */
export async function friendItemEventFile(ctx, params, connectionId, id) {
  const item = await friendItem(ctx.db, Number(connectionId), id);
  if (!item?.event) return null;
  const page = `${ctx.url.origin}/friend/${connectionId}/posts/${id}`;
  return eventFile(item.event, { uid: `${item.connection.origin}/items/${id}`, url: page, about: `${item.connection.name}'s event: ${page}` });
}

/** The owner's own event as a calendar file. */
export async function ownEventFile(ctx, params, key) {
  const found = await findTarget(ctx.db, key);
  const e = found?.post && await first(ctx.db, "SELECT * FROM events WHERE post_id = ?", [found.post.id]);
  if (!e) return null;
  const page = `${ctx.url.origin}/posts/${key}`;
  return new Response(icsFile(e, { uid: postAddress(ctx.url.origin, key), url: page, about: [found.post.text, page].filter(Boolean).join("\n\n") }), {
    headers: { "Content-Type": "text/calendar; charset=utf-8", "Content-Disposition": 'attachment; filename="event.ics"',
      "Cache-Control": "private, no-store" } });
}

/** The diary's page: its entries (locked, opened in the browser), and what unlocking it needs (diary.js). */
export async function diary(ctx) {
  return { entries: await ownItemsWhere(ctx.db, { diary: true, limit: 200 }), diary: await diaryData(ctx.env) };
}
