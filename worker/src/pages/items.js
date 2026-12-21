// The owner's own items as pages draw them (routes.js; the archive's pages, Home and Posts): their rows with photos, a
// poll's voters, an event's guests and who a post is for; an item's list read for its page; a photo's page; and the labels
// the owner has used.
import { readList } from "../signed/listhost.js";
import { EDIT_SECONDS } from "../base/limits.js";
import { now } from "../base/util.js";
import { eventShown, pollShown } from "../posts/itemkinds.js";
import { likesShown } from "../posts/likes.js";
import { diaryEntrySql } from "../posts/diary.js";
import { ownHost } from "../owner/owner.js";
import { readEntry, thread } from "../posts/itemlist.js";
import { namesFor } from "../signed/names.js";

/** An item's list, read for its page: entries with records read, its owner, and where it's up to (for forms). */
export async function loadThread(env, id) {
  const host = await ownHost(env);
  const list = host && (await readList(env.DB, id, { host }));
  if (!list || list.deleted) return null;
  const entries = list.entries.map((e) => ({ ...e, r: readEntry(e) }));
  const last = entries.at(-1);
  return { entries, owner: list.owner, seen: { n: last.n, h: last.head } };
}

/** The owner's newest items for Home (newest first), with their photos as pages draw them. */
export async function ownItems(db, { limit = 30, before = null } = {}) {
  const { results } = await db.prepare(`SELECT i.*, l.n AS list_n, l.head AS list_head FROM items i JOIN lists l ON l.id = i.id
    WHERE i.type = 'post' ${before ? "AND i.created_at < ?" : ""} ORDER BY i.created_at DESC LIMIT ?`)
    .bind(...(before ? [before, limit] : [limit])).all();
  return Promise.all(results.map((r) => itemFromRow(db, r)));
}

/** One of the owner's items by id, as pages draw it; null if it isn't here. */
export async function ownItem(db, id) {
  const row = await db.prepare("SELECT i.*, l.n AS list_n, l.head AS list_head FROM items i JOIN lists l ON l.id = i.id WHERE i.id = ?").bind(id).first();
  return row ? itemFromRow(db, row) : null;
}

async function itemFromRow(db, r) {
  const content = JSON.parse(String(r.content));
  const tally = r.tally ? JSON.parse(String(r.tally)) : null;
  const author = String(r.author);
  // A poll's voters and an event's guests, named as the owner knows them (polls are public; everyone invited sees who's
  // coming); for an event, who's invited, and what became of each invitation.
  let poll = null;
  let event = null;
  if (content.poll) {
    const names = await namesFor(db, Object.keys(tally?.votes ?? {}));
    poll = pollShown(content.poll, tally, { viewer: author, names, me: author });
  } else if (content.type === "event") {
    const { results: guests } = await db.prepare(`SELECT g.connection_id AS id, g.person, g.delivery, c.name, c.origin FROM item_guests g
      JOIN connections c ON c.id = g.connection_id WHERE g.item = ? ORDER BY c.name COLLATE NOCASE`).bind(String(r.id)).all();
    const names = new Map(guests.map((g) => [String(g.person), String(g.name)]));
    event = { ...eventShown(content, tally, { names, me: author, version: r.version ? String(r.version) : null, invited: guests.length }),
      guests: guests.map((g) => ({ id: Number(g.id), name: String(g.name), from: String(g.origin), delivery: g.delivery ?? null,
        answer: tally?.answers?.[String(g.person)]?.answer ?? null })) };
    event.waiting = event.guests.filter((g) => !g.answer);
  }
  // A post for chosen friends, or the owner alone: what it was for, as posted, and how many it's for now.
  let audience = null;
  if (r.audience === "invited" && content.type !== "event") {
    const people = (await db.prepare("SELECT person FROM item_guests WHERE item = ?").bind(String(r.id)).all()).results.map((g) => String(g.person));
    audience = { label: r.audience_label ? String(r.audience_label) : null, list: r.audience_list === null || r.audience_list === undefined ? null : Number(r.audience_list),
      size: people.length, people };
  }
  // A post's photos, each an item of its own, in the post's order: their files as pages draw them (media rows).
  const { results: media } = r.type === "post"
    ? await db.prepare(`SELECT m.id, m.hash, m.thumb_hash, m.width, m.height, m.kind, m.item_id FROM item_photos ip JOIN media m ON m.item_id = ip.photo
      WHERE ip.post = ? ORDER BY ip.position`).bind(String(r.id)).all()
    : { results: [] };
  // Who likes it (likes.js): for the owner alone.
  const likes = (await likesShown(db, [String(r.id)])).get(String(r.id)) ?? null;
  return {
    // The owner's birthday post (birthdays.js): which year's.
    birthday: content.type === "birthday" ? Number(content.year) : null,
    labels: Array.isArray(content.labels) ? content.labels : [],
    // A diary entry (diary.js): locked, opened in the owner's browser (static/diary.js).
    sealed: content.sealed ?? null,
    poll, event, audience, likes, version: r.version ? String(r.version) : String(r.id),
    id: String(r.id), author, type: String(r.type), text: content.text ?? "",
    media, photos: content.photos ?? [], mentions: Array.isArray(content.mentions) ? content.mentions : [],
    created_at: Number(r.created_at), edited_at: r.edited_at ? Number(r.edited_at) : null,
    earlier: r.earlier ? JSON.parse(String(r.earlier)) : [], comments: Number(r.comments), others: Number(r.others),
    editable: now() - Number(r.created_at) < EDIT_SECONDS && Number(r.others) === 0,
    // For the signed forms on it (views/items.js): where its list is up to, and its writer's newest record on it.
    list: { host: String(r.author), me: String(r.author), seen: { n: Number(r.list_n), h: String(r.list_head) }, mine: String(r.author_last),
      commentsOff: r.comments_off_at !== null && r.comments_off_at !== undefined },
  };
}

/**
 * The owner's items for the Posts page (newest first): those from `from` to `to` (seconds; either may be null for no
 * limit), whose words match `q`, in `year` (UTC, as the archive's), at most `limit`, after skipping `offset`.
 */
export async function ownItemsWhere(db, { from = null, to = null, q = "", year = "", label = "", diary = false, limit = 100, offset = 0 } = {}) {
  const where = ["i.type = 'post'"];
  const params = [];
  // With one of the owner's labels (public/static/labels.js).
  if (label) { where.push("EXISTS (SELECT 1 FROM json_each(json_extract(i.content, '$.labels')) WHERE value = ?)"); params.push(label); }
  // Only their diary: posts for nobody but them (an audience of no one).
  if (diary) where.push(diaryEntrySql());
  if (from !== null) { where.push("i.created_at >= ?"); params.push(from); }
  if (to !== null) { where.push("i.created_at < ?"); params.push(to); }
  if (q) { where.push("json_extract(i.content, '$.text') LIKE ?"); params.push(`%${q}%`); }
  if (year) { where.push("strftime('%Y', i.created_at, 'unixepoch') = ?"); params.push(year); }
  const { results } = await db.prepare(`SELECT i.*, l.n AS list_n, l.head AS list_head FROM items i JOIN lists l ON l.id = i.id
    ${where.length ? `WHERE ${where.join(" AND ")}` : ""} ORDER BY i.created_at DESC LIMIT ? OFFSET ?`).bind(...params, limit, offset).all();
  return Promise.all(results.map((r) => itemFromRow(db, r)));
}

/** How many of the owner's items there are. */
export async function ownItemCount(db) {
  return Number((await db.prepare("SELECT COUNT(*) AS n FROM items WHERE type = 'post'").first())?.n ?? 0);
}

/**
 * A photo item for its page (archive photo page): the photo's own item (for its comments, signed), the post it's in,
 * and where it sits among that post's photos. null if `mediaId`'s photo isn't a photo item.
 */
export async function photoItem(env, mediaId) {
  const db = env.DB;
  const row = await db.prepare(`SELECT m.item_id AS photo, ip.post, ip.position, (SELECT COUNT(*) FROM item_photos WHERE post = ip.post) AS total
    FROM media m JOIN item_photos ip ON ip.photo = m.item_id WHERE m.id = ?`).bind(mediaId).first();
  if (!row) return null;
  const [photo, post, list] = await Promise.all([ownItem(db, String(row.photo)), ownItem(db, String(row.post)), loadThread(env, String(row.photo))]);
  if (!photo || !post || !list) return null;
  const neighbour = (position) => db.prepare(`SELECT m.* FROM item_photos ip JOIN media m ON m.item_id = ip.photo WHERE ip.post = ? AND ip.position = ?`)
    .bind(String(row.post), position).first();
  const [prev, next] = await Promise.all([neighbour(Number(row.position) - 1), neighbour(Number(row.position) + 1)]);
  const comments = thread(list.entries, { item: photo.id });
  const names = await namesFor(db, comments.flatMap((c) => [c.author, c.removedBy]));
  for (const c of comments) { if (c.author) c.name = names.get(c.author) ?? "Someone"; if (c.removedBy) c.removedByName = names.get(c.removedBy) ?? null; }
  return {
    photo, post, prev, next, index: Number(row.position) + 1, total: Number(row.total),
    thread: comments, list: { ...photo.list, seen: list.seen },
  };
}

/** The labels the owner has put on their posts, most used first: to suggest as they write. @param {D1Database} db */
export async function ownLabels(db, { diary = false } = {}) {
  const { results } = await db.prepare(`SELECT l.value AS label, COUNT(*) AS n FROM items i, json_each(json_extract(i.content, '$.labels')) l
    WHERE i.type = 'post' ${diary ? `AND ${diaryEntrySql()}` : ""}
    GROUP BY l.value ORDER BY n DESC, l.value LIMIT 50`).all();
  return results.map((r) => String(r.label));
}
