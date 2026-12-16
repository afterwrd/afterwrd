// Friends' signed posts, as this site sees them (docs/signed-conversations.md):
// - copies: their posts kept here for Home, asked for with `since` (friendhost.js) by friendpull.js, each post's first
//   record checked against their identity as it arrives (keepItem; the checks themselves are copies.js keepCopy), and
//   read back for pages (friendItems);
// - a post opened: its whole list read from their site and checked (checkList), with markers for what was deleted,
//   removed, or left out, and a notice if their site has changed what this site checked before (friendthread.js);
// - commenting on it: signed in the browser, passed on by this site in a signed call, and kept in `sent` with the host's
//   receipt (relayRecord):
//     POST /_admin/friend/<connection>/items/<id>/records   form: sent (JSON), back
import { likedHere } from "../posts/likes.js";
import { callFriend, isDuplicate } from "../signed/calls.js";
import { ownDelegation, stampOwnRecord } from "../owner/keys.js";
import { queueReceipts } from "../copies/receipts.js";
import { keepSent, TAKEN_SQL, willRetry } from "./sentchecks.js";
import { recordOf } from "../../public/static/records.js";
import { fromB64url } from "../../public/static/signed.js";
import { namesFor } from "../posts/items.js";
import { blockedAmong } from "./blocks.js";
import { mutedAmong } from "./mutes.js";
import { friendsAmong } from "../signed/names.js";
import { ANSWERS } from "../posts/calendar.js";
import { backTo } from "../owner/auth.js";
import { messagePage } from "../views/pages.js";
import { htmlResponse, now } from "../base/util.js";
import { ownHost, ownPerson, ownProfile } from "../owner/owner.js";
import { friendSql } from "../copies/predicates.js";
import { copyFromRow, eventMayFall, KEEP, keepCopy, trimCopies } from "../copies/copies.js";

/** JSON from base64url (a signed record's content), or null. */
const fromB64json = (text) => { try { return JSON.parse(new TextDecoder().decode(fromB64url(text))); } catch { return null; } };

/**
 * Keeps a friend's newest KEEP posts here, with their events still to come and anything the owner here has acted on in
 * the last 30 days (a friend's page shows their newest 100); older ones go (trimCopies).
 */
export async function trimFriend(env, connection) {
  const db = env.DB;
  const person = connection.identity ? String(connection.identity) : null;
  const acted = person ? (await db.prepare("SELECT DISTINCT item FROM sent WHERE host = ? AND created_at > ?").bind(person, now() - 30 * 86400).all())
    .results.map((r) => String(r.item).split("/")[0]) : [];
  await trimCopies(db, "connection_id", Number(connection.id), KEEP, [...new Set(acted)]);
}

/**
 * A friend's post as their site sent it (`/_p/items?since`, or a new-post note: notes.js), checked: its first record
 * must be theirs (`person`), on their own site, and be what its id says. Returns {statement (keeping the copy), record,
 * content} or null.
 */
export function keepItem(env, connection, person, item, delegations) {
  return keepCopy(env, { connection: Number(connection.id), host: person, author: person, site: String(connection.origin) }, item, delegations);
}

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
  return copiesShown(db, results);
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
  return copiesShown(db, results);
}

export async function friendItem(db, connection, id) {
  const row = await db.prepare(`SELECT c.*, k.name, k.origin, CASE WHEN k.avatar_exp > ? THEN k.avatar_url END AS avatar_url FROM copies c JOIN connections k ON k.id = c.connection_id
    WHERE c.id = ? AND c.connection_id = ?`).bind(now(), id, connection).first();
  return row ? (await copiesShown(db, [row]))[0] : null;
}

/** Copies as pages show them, with their polls and events, voters and guests named as the owner here knows them. */
async function copiesShown(db, rows) {
  const people = rows.flatMap((r) => {
    const t = r.tally ? JSON.parse(String(r.tally)) : null;
    return Object.keys(t?.votes ?? t?.answers ?? {});
  });
  const liked = await likedHere(db, rows.map((r) => String(r.id)));
  const [names, me, mine, known, muted] = await Promise.all([namesFor(db, people), ownPerson(db),
    // The owner's newest record on each (what their next one follows: lists.js prev).
    rows.length ? db.prepare(`SELECT item, fp FROM sent WHERE item IN (SELECT value FROM json_each(?)) AND ${TAKEN_SQL} ORDER BY created_at, rowid`)
      .bind(JSON.stringify(rows.map((r) => String(r.id)))).all() : { results: [] }, friendsAmong(db, people),
    mutedAmong(db, rows.map((r) => String(r.author)))]);
  // Someone the owner's blocked (blocks.js) is counted in a poll or event unnamed, as in a group's (groupcopies.js).
  for (const p of await blockedAmong(db, people)) names.set(p, "someone you've blocked");
  const last = new Map(mine.results.map((r) => [String(r.item), String(r.fp)]));
  return rows.map((r) => ({ ...copyFromRow(r, { names, me, known }), muted: muted.has(String(r.author)), liked: liked.has(String(r.id)),
    list: r.list_n && me ? { host: String(r.author), me, seen: { n: Number(r.list_n), h: String(r.list_head) },
      mine: last.get(String(r.id)) ?? null } : null }));
}

/** POST /_admin/friend/<connection>/items/<id>/records: the owner's signed record, passed on to their friend's site. */
export async function relayRecord(request, env, url, connectionId, id) {
  const form = await request.formData().catch(() => new FormData());
  const back = backTo(form, url);
  const refused = (message) => htmlResponse(messagePage(message, { href: back.pathname + back.search, label: "Go back" }), 400);
  let sent = null;
  try { sent = JSON.parse(String(form.get("sent") ?? "")); } catch {}
  if (!sent) return refused("This browser can't sign for you yet. Choose Let this browser sign, on Home or in Your devices.");
  const connection = await env.DB.prepare(`SELECT * FROM connections WHERE id = ? AND ${friendSql()}`).bind(connectionId).first();
  const me = await ownHost(env);
  const record = recordOf(sent);
  if (!connection || !me || !record || record.author !== me.person || record.item !== id) return refused("That didn't work. Try again.");
  // This site passes on only what its owner's browsers signed: the delegation behind it, kept here.
  const delegation = await ownDelegation(env.DB, record.key);
  if (!delegation) return refused("This browser can't sign for you any more. Sign out and sign in again.");
  sent = await stampOwnRecord(env, sent);
  // With the owner's signed name, so the host can name them to everyone else in the thread, friends of theirs or not.
  const profile = await ownProfile(env.DB);
  let answer;
  try {
    answer = await callFriend(env, url.origin, String(connection.origin), "/_p/records",
      { body: { sent, delegation, ...(profile && { profile }) } });
  } catch (error) {
    // Kept if it may have been taken, or is a delete to send again (sentchecks.js).
    await keepSent(env, { record, sent, list: id, error });
    if (isDuplicate(error)) answer = {};
    else return refused(`Couldn't send it: ${String(error.message).replace(/\.$/, "")}.${willRetry(record)}`);
  }
  const fp = await keepSent(env, { record, sent, list: id, receipt: answer.receipt ?? null });
  // Those it mentions are sent the host's receipt too, from here (receipts.js).
  if (answer.receipt) await queueReceipts(env, url.origin, record, fp);
  // The owner's own vote or answer, in their copy's totals at once (their site's are fetched again soon anyway).
  if (record.kind === "vote" || record.kind === "answer") {
    const copy = await env.DB.prepare("SELECT content, tally FROM copies WHERE id = ? AND connection_id = ?").bind(id, connection.id).first();
    const content = sent.content ? fromB64json(sent.content) : null;
    if (copy && content) {
      const tally = JSON.parse(String(copy.tally ?? "null")) ?? (record.kind === "vote" ? { votes: {}, ended_at: null } : { answers: {} });
      if (record.kind === "vote") {
        const mask = (Array.isArray(content.choices) ? content.choices : []).reduce((m, i) => (Number.isInteger(i) && i >= 0 && i < 10 ? m | (1 << i) : m), 0);
        tally.votes ??= {};
        if (mask) tally.votes[me.person] = mask;
        else delete tally.votes[me.person];
      } else if (ANSWERS.includes(content.answer)) {
        tally.answers ??= {};
        tally.answers[me.person] = { answer: content.answer, version: record.version ?? null };
      }
      await env.DB.prepare("UPDATE copies SET tally = ? WHERE id = ? AND connection_id = ?").bind(JSON.stringify(tally), id, connection.id).run();
    }
  }
  // Its copy here no longer knows how many comments it has: ask again soon.
  await env.DB.prepare("UPDATE connections SET items_checked_at = 0 WHERE id = ?").bind(connection.id).run();
  back.hash = `fi${connection.id}-${id}`;
  return Response.redirect(back.href, 303);
}

