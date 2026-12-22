// Posts' own pages (routes.js): the owner's signed posts and events, and friends' signed posts and photos, each read
// and checked from where it's kept.
import { diaryData } from "../posts/diary.js";
import { friendItem } from "../friends/friendcopies.js";
import { friendSource } from "../copies/sources.js";
import { pullItems, refreshLinks } from "../friends/friendpull.js";
import { loadThread, ownItem, ownItemsWhere } from "./items.js";
import { thread as itemComments } from "../posts/itemlist.js";
import { safeNext } from "../owner/redirects.js";
import { peopleShown } from "../signed/names.js";
import { all, first } from "./data.js";
import { comments, eventFile, photoComments, recountPoll } from "./thread.js";
import { friendSql } from "../copies/predicates.js";

/** A friend's signed post (friendcopies.js), its comments read from their site and checked. */
export async function friendItemPost(ctx, params, connectionId, id) {
  const connection = await first(ctx.db, `SELECT * FROM connections WHERE id = ? AND ${friendSql()}`, [Number(connectionId)]);
  if (!connection) return null;
  let item = await friendItem(ctx.db, connection.id, id);
  if (!item) { await pullItems(ctx.env, ctx.url.origin, connection); item = await friendItem(ctx.db, connection.id, id); }
  if (!item) return null;
  // Its photo links run out or soon will (friendpull.js refreshLinks): asked for again, with new ones.
  if (await refreshLinks(ctx.env, ctx.url.origin, [item], { work: ctx.work })) item = (await friendItem(ctx.db, connection.id, id)) ?? item;
  // An event: who's coming, as its site says now (one signed call), not as last heard.
  if (item.event) {
    await pullItems(ctx.env, ctx.url.origin, connection).catch(() => null);
    item = await friendItem(ctx.db, connection.id, id);
    if (!item) return null;
  }
  const src = friendSource(connection);
  const shown = await comments(ctx, src, id);
  await recountPoll(ctx, src, id, item, shown);
  // Read again: names learnt from the thread (readthread.js readThread), and any count just kept.
  item = (await friendItem(ctx.db, connection.id, id)) ?? item;
  return { item, ...shown };
}

/** A photo in a friend's signed post, from the post: its own comments, read from their site (thread.js photoComments). */
export async function friendItemPhoto(ctx, params, connectionId, id, index) {
  const connection = await first(ctx.db, `SELECT * FROM connections WHERE id = ? AND ${friendSql()}`, [Number(connectionId)]);
  const item = connection && (await friendItem(ctx.db, connection.id, id));
  const photo = item && (await photoComments(ctx, friendSource(connection), id, item, Number(index)));
  if (!photo) return null;
  const back = params.get("back") ? safeNext(params.get("back"), ctx.url) : `/#fi${connection.id}-${id}`;
  return { item, index: Number(index), back, ...photo };
}

/** One of the owner's own signed posts (items.js), with its comments. */
export async function itemPost(ctx, params, id) {
  const item = await ownItem(ctx.db, id);
  if (!item) return null;
  const list = await loadThread(ctx.env, id);
  if (!list) return null;
  const thread = itemComments(list.entries, { item: id });
  // Friends by the name the owner approved, and a friend's new name (names.js).
  const { names, tags } = await peopleShown(ctx.db, thread.flatMap((c) => [c.author, c.removedBy]), { me: item.author });
  for (const c of thread) { if (c.author) { c.name = names.get(c.author) ?? "Someone"; Object.assign(c, tags.get(c.author)); } if (c.removedBy) c.removedByName = names.get(c.removedBy) ?? null; }
  // An event's page: friends who could still be invited (those with an identity: a signed invitation names them).
  if (item.event) {
    const asked = new Set(item.event.guests.map((g) => g.id));
    item.invitable = (await all(ctx.db, `SELECT id, name FROM connections WHERE ${friendSql()}
      AND identity IS NOT NULL ORDER BY name COLLATE NOCASE`)).filter((f) => !asked.has(f.id));
  }
  // A post for chosen friends: who, by name, and whether the list it came from has changed since (audiences.js).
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
  return { item, thread, list: { ...item.list, seen: list.seen } };
}

/** Changing the owner's own signed event. */
export async function itemEventEdit(ctx, params, id) {
  const item = await ownItem(ctx.db, id);
  if (!item?.event) return null;
  const list = await loadThread(ctx.env, id);
  return list ? { item, list: { ...item.list, seen: list.seen } } : null;
}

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

/** The diary's page: its entries (locked, opened in the browser), and what unlocking it needs (diary.js). */
export async function diary(ctx) {
  return { entries: await ownItemsWhere(ctx.db, { diary: true, limit: 200 }), diary: await diaryData(ctx.env) };
}
