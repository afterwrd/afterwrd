// Copies as pages show them, a friend's and a group's alike (copiesShown): each kept copy read back (copies.js
// copyFromRow), with the people in it named as the owner here knows them (or, in a group, as the group says they sign
// themselves), whether its writer is muted or blocked here, whether the owner has liked it, and where its list is up to
// for the signed forms on it. What only a group's pages add (albums, pins, likes on the owner's own posts, whether it
// can still be changed) is groupcopies.js's, called back for each row (`more`).
import { likedHere } from "../posts/likes.js";
import { namesFor } from "../signed/names.js";
import { blockedAmong } from "../friends/blocks.js";
import { mutedAmong } from "../friends/mutes.js";
import { friendsAmong } from "../signed/names.js";
import { TAKEN_SQL } from "../friends/sentchecks.js";
import { ownPerson } from "../owner/owner.js";
import { copyFromRow } from "./copies.js";

/** Everyone a copy names: its writer, its voters and those who answered (each date's too), and those who liked it. */
const peopleIn = (r) => {
  const t = r.tally ? JSON.parse(String(r.tally)) : null;
  return [String(r.author), ...Object.keys(t?.votes ?? t?.answers ?? {}), ...Object.values(t?.dates ?? {}).flatMap((d) => Object.keys(d?.answers ?? {})),
    ...(JSON.parse(String(r.content)).likes?.people ?? [])];
};

/**
 * @typedef {{ names: Map<string, string>, me: string | null, last: Map<string, string> }} Shown
 * `names`: everyone named; `me`: the owner's person id; `last`: the fingerprint of the owner's newest record on each list
 * (a post's, and each date's of a repeating one when `dates`), what their next one follows (lists.js prev).
 */

/**
 * Copies (`rows`, as read from `copies`) as pages show them. The other site's data comes first and this site's own fields
 * after, so nothing a friend or group sends can pass for what this site decides.
 * @param {D1Database} db
 * @param {any[]} rows
 * @param {{ host: (r: any) => string, named?: Map<string, string>, dates?: boolean, row?: (r: any, ctx: Shown) => any,
 *   more?: (shown: any, r: any, ctx: Shown) => any }} how
 *   `host`: whose list each copy is on; `named`: names the copies' site sent (a group's), known names here win;
 *   `dates`: also where the owner is up to on each date of a repeating event; `row`: the row as copyFromRow is to read
 *   it (a group's copies take their writer's name from `names`); `more`: what one kind of page adds to each.
 */
export async function copiesShown(db, rows, { host, named = new Map(), dates = false, row = (r) => r, more = (shown) => shown }) {
  const people = rows.flatMap(peopleIn);
  const authors = rows.map((r) => String(r.author));
  const ids = rows.map((r) => String(r.id));
  const [me, known, mine, friends, blocked, muted, liked] = await Promise.all([ownPerson(db), namesFor(db, people),
    rows.length ? db.prepare(`SELECT item, fp FROM sent WHERE item IN (SELECT value FROM json_each(?)) AND ${TAKEN_SQL} ORDER BY created_at, rowid`)
      .bind(JSON.stringify(ids)).all() : { results: [] },
    friendsAmong(db, people), blockedAmong(db, people), mutedAmong(db, authors), likedHere(db, ids)]);
  const names = new Map(named);
  for (const [p, name] of known) names.set(p, name);
  // Someone the owner's blocked (blocks.js): their posts folded away, and they're counted in polls and events unnamed.
  for (const p of blocked) names.set(p, "someone you've blocked");
  const last = new Map(mine.results.map((r) => /** @type {[string, string]} */ ([String(r.item), String(r.fp)])));
  // The owner's newest record on each date of a repeating event (each date's list is its own).
  for (const id of dates ? rows.filter((r) => JSON.parse(String(r.content)).event?.rrule).map((r) => String(r.id)) : []) {
    const { results } = await db.prepare(`SELECT item, fp FROM sent WHERE item > ? AND item < ? AND ${TAKEN_SQL} ORDER BY created_at, rowid`).bind(`${id}/`, `${id}0`).all();
    for (const x of results) last.set(String(x.item), String(x.fp));
  }
  const ctx = { names, me, last };
  return rows.map((r) => more({ ...copyFromRow(row(r, ctx), { names, me, known: friends }),
    // Someone the owner's muted (mutes.js): their posts fold to one line, with a way to see each.
    blocked: blocked.has(String(r.author)), muted: muted.has(String(r.author)), liked: liked.has(String(r.id)),
    list: r.list_n && me ? { host: host(r), me, seen: { n: Number(r.list_n), h: String(r.list_head) }, mine: last.get(String(r.id)) ?? null } : null,
  }, r, ctx));
}
