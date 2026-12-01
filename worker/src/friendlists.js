// Friend lists (migrations/0066): the owner's own names for groups of friends ("Family", "Close friends"), for choosing
// who sees a post. Nobody else ever sees a list, its name or who's on it. A list is copied onto a post as it's posted
// (items.js createItem: the post's guests, item_guests), so changing a list doesn't change who sees posts already made,
// with one exception: someone taken off a list can be taken off its earlier posts too (hideEarlier). That only narrows
// who sees them, which a host may always do (it can refuse anyone), so nothing needs signing again. Adding someone to
// a list never shows them old posts: that would widen what the owner signed.
import { queueChangeNotes } from "./notes.js";
import { html, now, Refusal } from "./util.js";
import { safeNext } from "./auth.js";
import { messagePage } from "./views/pages.js";

export const MAX_LISTS = 50;
export const MAX_LIST_NAME = 60;
// As many friends as an event or a post may be for (items.js MAX_GUESTS; not imported, as items.js uses this file).
const MAX_ON_LIST = 100;

const FRIENDS = "approved_at IS NOT NULL AND connected_at IS NOT NULL";

/**
 * What the owner may choose from for who sees a post: friends who can be on a signed post's list (those with an
 * identity), and the owner's lists, each with who's on it now (only those friends). Plain data, for the composer and
 * the Lists pages.
 * @param {D1Database} db
 */
export async function audienceChoices(db) {
  const [friends, lists, members, waiting] = await Promise.all([
    db.prepare(`SELECT id, name, identity FROM connections WHERE ${FRIENDS} AND identity IS NOT NULL ORDER BY name COLLATE NOCASE`).all(),
    db.prepare("SELECT id, name FROM friend_lists ORDER BY name COLLATE NOCASE").all(),
    db.prepare("SELECT list_id, connection_id FROM friend_list_members").all(),
    // Friends whose afterwrd 2 identity isn't known here yet (their site is on afterwrd 1, or not set up since: calls.js
    // friendPerson, asked again each day): a post for chosen friends is locked to identities, so they can't be chosen
    // yet, but are shown, greyed, so nobody seems to be missing.
    db.prepare(`SELECT id, name FROM connections WHERE ${FRIENDS} AND identity IS NULL ORDER BY name COLLATE NOCASE`).all(),
  ]);
  const known = new Set(friends.results.map((f) => Number(f.id)));
  return {
    friends: friends.results.map((f) => ({ id: Number(f.id), name: String(f.name), person: String(f.identity) })),
    waiting: waiting.results.map((f) => ({ id: Number(f.id), name: String(f.name) })),
    lists: lists.results.map((l) => ({ id: Number(l.id), name: String(l.name),
      members: members.results.filter((m) => Number(m.list_id) === Number(l.id) && known.has(Number(m.connection_id))).map((m) => Number(m.connection_id)) })),
  };
}

/** A list's name as typed: tidied, or a Refusal. */
function listName(value) {
  const name = String(value ?? "").replace(/\s+/g, " ").trim();
  if (!name) throw new Refusal("Give the list a name.");
  if (name.length > MAX_LIST_NAME) throw new Refusal(`A list's name can be up to ${MAX_LIST_NAME} characters.`);
  return name;
}

/** The friends picked for a list (connection ids), each one a friend here; a Refusal if there are too many. */
async function picked(db, values) {
  const ids = [...new Set(values.map(Number).filter((n) => Number.isSafeInteger(n) && n > 0))];
  if (ids.length > MAX_ON_LIST) throw new Refusal(`A list can have up to ${MAX_ON_LIST} friends.`);
  if (!ids.length) return [];
  const { results } = await db.prepare(`SELECT id FROM connections WHERE ${FRIENDS} AND id IN (SELECT value FROM json_each(?))`)
    .bind(JSON.stringify(ids)).all();
  return results.map((r) => Number(r.id));
}

/** Whether a list called `name` can be made: its name tidied, or a Refusal (no name, too long, too many lists). */
export async function canMakeList(db, name) {
  const tidied = listName(name);
  const count = Number((await db.prepare("SELECT COUNT(*) AS n FROM friend_lists").first())?.n ?? 0);
  if (count >= MAX_LISTS) throw new Refusal(`You can have up to ${MAX_LISTS} lists. Delete one you don't use first.`);
  return tidied;
}

/**
 * Makes a list called `name` of `members` (connection ids, checked as friends here), as the Lists page or the composer
 * ("Save as a list") asks. Returns its id.
 * @param {D1Database} db
 */
export async function makeList(db, name, members) {
  const tidied = await canMakeList(db, name);
  const ids = await picked(db, members);
  if (!ids.length) throw new Refusal("Tick at least one friend for the list.");
  const made = await db.prepare("INSERT INTO friend_lists (name, created_at) VALUES (?, ?) RETURNING id").bind(tidied, now()).first();
  const id = Number(made?.id);
  await db.batch(ids.map((c) => db.prepare("INSERT OR IGNORE INTO friend_list_members (list_id, connection_id) VALUES (?, ?)").bind(id, c)));
  return id;
}

/**
 * Takes friends taken off list `listId` (connection ids) off the earlier posts it was used for, too: they're no longer
 * among who may see them (friendhost.js), and their sites are told each is gone (notes.js "gone"), as for an event
 * invitation taken back. Returns how many posts that was, for anyone.
 */
async function hideEarlier(env, origin, listId, removed) {
  if (!removed.length) return 0;
  const db = env.DB;
  const { results } = await db.prepare(`SELECT g.item, g.connection_id FROM item_guests g JOIN items i ON i.id = g.item
    WHERE i.audience_list = ? AND i.type = 'post' AND g.connection_id IN (SELECT value FROM json_each(?))`).bind(listId, JSON.stringify(removed)).all();
  if (!results.length) return 0;
  const at = now();
  await db.batch(results.flatMap((r) => [
    db.prepare("DELETE FROM item_guests WHERE item = ? AND connection_id = ?").bind(r.item, r.connection_id),
    db.prepare("INSERT OR REPLACE INTO item_uninvited (item, connection_id, at) VALUES (?, ?, ?)").bind(r.item, r.connection_id, at),
  ]));
  const byItem = new Map();
  for (const r of results) byItem.set(String(r.item), [...(byItem.get(String(r.item)) ?? []), Number(r.connection_id)]);
  for (const [item, gone] of byItem) await queueChangeNotes(env, origin, item, null, { removed: gone });
  return byItem.size;
}

/**
 * The owner's actions on their lists: POST /_admin/lists (a new one: name, guest…), /_admin/lists/<id> (its name and
 * who's on it; `earlier`: also take anyone taken off it off its earlier posts) and /_admin/lists/<id>/delete.
 * @param {Request} request @param {Env} env @param {URL} url
 */
export async function handleFriendLists(request, env, url) {
  if (request.method !== "POST") return new Response("Not found", { status: 404 });
  const db = env.DB;
  const form = await request.formData().catch(() => new FormData());
  const back = safeNext(String(form.get("back") ?? "/friend/lists"), url);
  try {
    if (url.pathname === "/_admin/lists") {
      await makeList(db, form.get("name"), form.getAll("guest").map(String));
      return Response.redirect(`${url.origin}/friend/lists`, 303);
    }
    const one = /^\/_admin\/lists\/(\d{1,15})(\/delete)?$/.exec(url.pathname);
    const list = one && await db.prepare("SELECT id, name FROM friend_lists WHERE id = ?").bind(Number(one[1])).first();
    if (!list) return html(messagePage("That list isn't here any more.", { href: "/friend/lists", label: "Go back" }), 404);
    const id = Number(list.id);
    if (one[2]) {
      // Posts it was used for keep who they were for, and the name they were posted with.
      await db.batch([
        db.prepare("DELETE FROM friend_list_members WHERE list_id = ?").bind(id),
        db.prepare("DELETE FROM friend_lists WHERE id = ?").bind(id),
        db.prepare("UPDATE items SET audience_list = NULL WHERE audience_list = ?").bind(id),
      ]);
      return Response.redirect(`${url.origin}/friend/lists`, 303);
    }
    const name = listName(form.get("name"));
    const ids = await picked(db, form.getAll("guest").map(String));
    if (!ids.length) throw new Refusal("Tick at least one friend, or delete the list.");
    const { results } = await db.prepare("SELECT connection_id FROM friend_list_members WHERE list_id = ?").bind(id).all();
    const was = results.map((r) => Number(r.connection_id));
    const removed = was.filter((c) => !ids.includes(c));
    await db.batch([
      db.prepare("UPDATE friend_lists SET name = ? WHERE id = ?").bind(name, id),
      db.prepare("DELETE FROM friend_list_members WHERE list_id = ?").bind(id),
      ...ids.map((c) => db.prepare("INSERT INTO friend_list_members (list_id, connection_id) VALUES (?, ?)").bind(id, c)),
    ]);
    if (form.get("earlier") === "1") await hideEarlier(env, url.origin, id, removed);
    return Response.redirect(`${url.origin}/friend/lists`, 303);
  } catch (error) {
    if (error instanceof Refusal) return html(messagePage(error.message, { href: back, label: "Go back" }), error.status);
    throw error;
  }
}
