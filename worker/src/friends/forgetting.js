// What this site forgets when a friend goes (removed, declined, blocked, or they removed this site): one list, so a table
// that gains a `connection_id` column has one place to be added. Imports nothing, so the test (test/forgetting.mjs) can
// read the lists against the real migrations: every table with a `connection_id` is either in FORGOTTEN or in KEPT, with
// a reason, and the test fails for one that is neither.
import { now } from "../base/util.js";

/**
 * Tables whose rows for a friend are deleted by their `connection_id`, with the file that owns each. (`connections`
 * itself, and `declined_asks`, which is by origin, are in `forgetFriend` below.)
 */
export const FORGOTTEN = [
  "item_guests", // items.js: who was invited to the owner's posts and events
  "item_uninvited", // items.js: who was left out of an event's repeats
  "friend_list_members", // friendlists.js: the lists they were on
  "copies", // friendcopies.js: their posts kept here
  "notices", // notes.js: what they said and notices about them
  "mention_receipts", // receipts.js: whether they were told of a mention
  "friend_checks", // friendchecks.js: what checking their site found; the few newest were kept for good
  "friend_links", // connect.js: which person in the Facebook download they were
  "introductions", // connect.js: introductions through them (and, by origin, of them: see below)
];

/** Tables with a `connection_id` that are left on purpose, each with why. */
export const KEPT = {
  check_tokens: "friendchecks.js: tokens for the limits, gone after two days; nothing reads one by person",
  check_soon: "friendchecks.js: 'check soon' marks, gone after SOON_DAYS; a check only looks at friends",
  introduce_log: "connect.js: a day's count of introductions taken from them, for the limit; dropped after a day",
  checked: "checks.js: who checked this site, by the name they had then; pruned to the newest ten (pruneChecked), and stays true when they go",
  reports_sent: "reports.js: what the owner reported there; marked 'gone' at the next hourly check, then dropped (a notice still comes for it)",
};

const BY_CONNECTION = FORGOTTEN.filter((table) => table !== "introductions");

/**
 * Forgets friend `connection` (a row of `connections`: `id` and `origin` are used), in one batch. Everything the owner's
 * site kept about them goes, and the connection row last.
 *
 * `declined`: they can't ask again without a link (the owner still can): set when the owner removed, declined or blocked
 * them, not when they removed this site.
 */
export async function forgetFriend(db, connection, { declined }) {
  const id = connection.id;
  await db.batch([
    // These two first: they read who the person was, from the connection row.
    // Their answers on the owner's signed events…
    db.prepare(`UPDATE items SET tally = json_remove(tally, '$.answers."' || (SELECT identity FROM connections WHERE id = ?1) || '"')
      WHERE audience = 'invited' AND tally IS NOT NULL AND id IN (SELECT item FROM item_guests WHERE connection_id = ?1)
      AND (SELECT identity FROM connections WHERE id = ?1) IS NOT NULL`).bind(id),
    // …and their likes on the owner's posts (likes.js).
    db.prepare("DELETE FROM likes WHERE person = (SELECT identity FROM connections WHERE id = ?)").bind(id),
    ...BY_CONNECTION.map((table) => db.prepare(`DELETE FROM ${table} WHERE connection_id = ?`).bind(id)),
    // Introductions they made, and of them (once someone's a friend there are none of them; one that is asking has had none).
    db.prepare("DELETE FROM introductions WHERE connection_id = ? OR origin = ?").bind(id, connection.origin),
    db.prepare("DELETE FROM connections WHERE id = ?").bind(id),
    ...(declined ? [db.prepare("INSERT OR REPLACE INTO declined_asks (origin, declined_at) VALUES (?, ?)").bind(connection.origin, now())] : []),
  ]);
}
