// Friends' signed posts, as this site sees them (docs/signed-conversations.md):
// - copies: their posts kept here for Home, asked for with `since` (friendhost.js) by friendpull.js, each post's first
//   record checked against their identity as it arrives (copies.js keepFrom), and
//   read back for pages (friendItems);
// - a post opened: its whole list read from their site and checked (checkList), with markers for what was deleted,
//   removed, or left out, and a notice if their site has changed what this site checked before (copies/readthread.js);
// - commenting on it: signed in the browser, passed on by this site in a signed call, and kept in `sent` with the host's
//   receipt (copies/relay.js):
//     POST /_admin/friend/<connection>/items/<id>/records   form: sent (JSON), back
import { now } from "../base/util.js";
import { friendSql } from "../copies/predicates.js";
import { eventMayFall } from "../copies/copies.js";
import { copiesShown } from "../copies/shown.js";
import { friendSource } from "../copies/sources.js";
import { relayForm } from "../copies/relay.js";

/** How a friend's copies are shown (shown.js copiesShown): each on its writer's own list. */
const FRIENDS = { host: (r) => String(r.author) };

/** Friends' posts kept here, newest first, with who they're from. */
export async function friendItems(db, { limit = 100, connection = null, before = null, ids = null, label = "" } = {}) {
  // All friends' (Home): not those the owner's muted (mutes.js). One friend's (their page): everything. `before`: only
  // those made before then (older pages); `ids`: only those.
  const { results } = await db.prepare(`SELECT c.*, k.name, k.origin, CASE WHEN k.avatar_exp > ? THEN k.avatar_url END AS avatar_url FROM copies c JOIN connections k ON k.id = c.connection_id
    WHERE ${friendSql("k")} ${connection ? "AND c.connection_id = ?" : "AND c.author NOT IN (SELECT person FROM mutes)"}
    ${before !== null ? "AND c.created_at < ?" : ""} ${ids ? "AND c.id IN (SELECT value FROM json_each(?))" : ""}
    ${label ? "AND EXISTS (SELECT 1 FROM json_each(json_extract(c.content, '$.labels')) WHERE value = ?)" : ""}
    ORDER BY c.created_at DESC LIMIT ?`)
    .bind(now(), ...(connection ? [connection] : []), ...(before !== null ? [before] : []), ...(ids ? [JSON.stringify(ids)] : []),
      ...(label ? [label] : []), limit).all();
  return copiesShown(db, results, FRIENDS);
}

// Events from one friend Events reads at most, soonest first (as many as trimming keeps: trimCopies).
const EVENTS_A_FRIEND = 100;

/**
 * Friends' events kept here (copies) that could fall between `from` and `to`, as pages show them: for the calendar and
 * invitations (Events). Read by when they are, at most EVENTS_A_FRIEND from each friend, soonest first: so one friend's
 * many events, or ones dated far ahead, can't push everyone else's off the page (security review 2026-12 K1).
 */
export async function friendEvents(db, from, to) {
  const { results } = await db.prepare(`SELECT * FROM (SELECT c.*, k.name, k.origin, CASE WHEN k.avatar_exp > ?3 THEN k.avatar_url END AS avatar_url,
      ROW_NUMBER() OVER (PARTITION BY c.connection_id ORDER BY json_extract(c.content, '$.event.starts_at')) AS nth
    FROM copies c JOIN connections k ON k.id = c.connection_id
    WHERE ${friendSql("k")} AND json_extract(c.content, '$.type') = 'event' AND ${eventMayFall("c")})
    WHERE nth <= ?4 ORDER BY json_extract(content, '$.event.starts_at') LIMIT 2000`).bind(from, to, now(), EVENTS_A_FRIEND).all();
  return copiesShown(db, results, FRIENDS);
}

export async function friendItem(db, connection, id) {
  const row = await db.prepare(`SELECT c.*, k.name, k.origin, CASE WHEN k.avatar_exp > ? THEN k.avatar_url END AS avatar_url FROM copies c JOIN connections k ON k.id = c.connection_id
    WHERE c.id = ? AND c.connection_id = ?`).bind(now(), id, connection).first();
  return row ? (await copiesShown(db, [row], FRIENDS))[0] : null;
}

/** POST /_admin/friend/<connection>/items/<id>/records: the owner's signed record, passed on to their friend's site (relay.js). */
export async function relayToFriend(request, env, url, connectionId, id) {
  const connection = await env.DB.prepare(`SELECT * FROM connections WHERE id = ? AND ${friendSql()}`).bind(connectionId).first();
  return relayForm(request, env, url, connection && friendSource(/** @type {Row<"connections">} */ (connection)), id,
    { hash: () => `fi${connectionId}-${id}` });
}

