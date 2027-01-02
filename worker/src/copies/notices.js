// Notices: what the owner here is told on Notifications (and, for some, on their phones), from friends' sites and groups'
// notes (notes.js, groupcopies.js), receipts (receipts.js), reports (reports.js) and friends' comments on the owner's
// own posts (noticeOwn). Every notice is kept by keepNotice, the one place their limits live: per friend's site or
// group, and per writer, counted in the same statement that keeps it.
import { eventsMayBuzz, pushAllowed, writerMayBuzz } from "../owner/buzz.js";
import { notifyLater } from "../owner/push.js";
import { daySecondsNow, LIMITS, rateWindow } from "../base/limits.js";
import { eventWhen } from "../posts/calendar.js";
import { isId, now } from "../base/util.js";
import { holderOf } from "./sources.js";
import { ownHost } from "../owner/owner.js";

const SNIPPET = 200;
const KEEP_SECONDS = 60 * 86400;
// Notices from one friend's site, as for the old notes (buzz.js): plenty for a friend, few enough to be no flood.
const RATE = { count: 60, seconds: 600 };
const DAILY = 500;

export const snippet = (text, size = SNIPPET) => (typeof text === "string" ? text.replace(/\s+/g, " ").trim().slice(0, size) : "");

/** Whether item `id` here is the owner's birthday post. */
export const isBirthdayPost = async (db, id) => (await db.prepare("SELECT json_extract(content, '$.type') AS type FROM items WHERE id = ?").bind(id).first())?.type === "birthday";

/**
 * Keeps a notice for the owner here, within the limits for `connection`'s site, or `group`'s (counted together, of
 * every kind), once per record and kind. With `author` (whose record it is: a mention or a reply), also within that
 * writer's own daily limit, across every friend's site and group (LIMITS.notices). `receipt`: told of by a mention's
 * receipt (receipts.js), so not once that's been found wrong, even as this is kept. Returns whether it was kept.
 */
export async function keepNotice(db, { kind, fp, connection = null, group = null, own = 0, item, target, actor, text, author = null, receipt = false }) {
  const at = now();
  const by = group === null ? "connection_id" : "group_id";
  const stands = receipt ? "AND NOT EXISTS (SELECT 1 FROM mention_receipts WHERE fp = ?2 AND state = 'wrong')" : "";
  const row = await db.prepare(`INSERT INTO notices (kind, fp, ${by}, own, target, actor, text, created_at, item, author)
    SELECT ?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?12, ?13
    WHERE (SELECT COUNT(*) FROM notices WHERE ${by} = ?3 AND kind != 'report' AND created_at > ?8 - ?9) < ?10
      AND (SELECT COUNT(*) FROM notices WHERE ${by} = ?3 AND kind != 'report' AND created_at > ?8 - 86400) < ?11
      AND (?13 IS NULL OR (SELECT COUNT(*) FROM notices WHERE author = ?13 AND created_at > ?8 - ?14) < ?15) ${stands}
    ON CONFLICT (kind, fp) DO NOTHING RETURNING id`)
    .bind(kind, fp, group ?? connection, own, target, snippet(actor, 100) || null, snippet(text) || null, at, rateWindow(RATE.seconds), RATE.count, DAILY, item,
      author, daySecondsNow(), LIMITS.notices).first();
  // Told of before, and put away when its site took it back (copies.js forgetCopy): shown again, where it was, but not news.
  if (!row) await db.prepare(`UPDATE notices SET text = ?, dismissed_at = NULL WHERE kind = ? AND fp = ? AND ${by} = ? AND dismissed_at IS NOT NULL`)
    .bind(snippet(text) || null, kind, fp, group ?? connection).run();
  // Only what's past keeping (notices_by_time).
  await db.prepare("DELETE FROM notices WHERE created_at < ?").bind(at - KEEP_SECONDS).run();
  return Boolean(row);
}

/**
 * A mention said on the owner's phones that take mentions, within their allowance from that site or group (buzz.js
 * pushAllowed) and, with `author`, within that writer's own (LIMITS.pushes a day, wherever they wrote).
 */
export async function tellMention(env, origin, work, { connection = null, group = null, title, actor, text, url, tag, comment = false, author = null }) {
  const by = group === null ? "connection_id" : "group_id";
  if (!(await pushAllowed(env.DB, `SELECT COUNT(*) AS n FROM notices WHERE ${by} = ?1 AND kind = 'mention' AND created_at > ?2`, group ?? connection, now()))) return;
  if (author && !(await writerMayBuzz(env.DB, author))) return;
  notifyLater(env, origin, work, { kind: "mention", title, text: `${actor === title ? "Mentioned you" : `${actor} mentioned you`}: ${snippet(text)}`,
    hidden: comment ? "Mentioned you in a comment" : "Mentioned you in a post", url, tag });
}

/**
 * A comment on one of the owner's own items by someone else (a friend, through /_p/records): a notice for the owner
 * here, as a mention if it names them. `item` is where it is: the post, or a photo in one.
 */
export async function noticeOwn(env, origin, work, { item, record, content, fp, connection }) {
  const me = await ownHost(env);
  if (!me || record.author === me.person || record.kind !== "comment") return;
  // Wishes on the owner's birthday post (birthdays.js) are read on the post, all together: not noticed one by one,
  // unless one mentions them.
  if (!(record.mentions ?? []).includes(me.person) && (await isBirthdayPost(env.DB, item))) return;
  const photo = await env.DB.prepare("SELECT post, position FROM item_photos WHERE photo = ?").bind(item).first();
  const target = photo ? `${photo.post}/photos/${Number(photo.position) + 1}` : item;
  const mentioned = (record.mentions ?? []).includes(me.person);
  const kept = await keepNotice(env.DB, { kind: mentioned ? "mention" : "comment", fp, connection: connection.id, own: 1, item, target,
    actor: String(connection.name), text: content?.text ?? "", author: record.author });
  if (kept && mentioned) {
    await tellMention(env, origin, work, { connection: connection.id, title: String(connection.name), actor: String(connection.name), author: record.author,
      text: content?.text ?? "", comment: true, url: `/posts/${photo ? String(photo.post) : item}`, tag: `mention-own-${target}` });
  }
}

/** An event's title, when, and where: what a note about it says. */
export const eventWords = (e) => `${e.title} · ${eventWhen(e)}${e.place ? ` · ${e.place}` : ""}`.slice(0, 400);

/**
 * Where a comment a note (or receipt) tells of is: a photo in a post (`photo`, {post, index}, as the other site says it:
 * checked here) or the item itself. Returns {photo (or null), target} for a link to it.
 */
export function photoTarget(photo, item) {
  const fits = photo && isId(photo.post) && Number.isSafeInteger(photo.index) && photo.index >= 1 && photo.index <= 20;
  return fits ? { photo, target: `${photo.post}/photos/${photo.index}` } : { photo: null, target: item };
}

/**
 * An event invited to, changed or called off on `src`'s site: kept as a notice (keepNotice's limits), and said on the
 * owner's phones if they take news of events from there (buzz.js eventsMayBuzz). `said`: "Invited you", "Changed",
 * "Called off"; `hidden`: the words when the phone hides what it's about.
 * @param {Env} env @param {string} origin this site's @param {any} work @param {Source} src
 * @param {{ kind: string, fp: string, item: string, target?: string, actor?: string, words: string, said: string,
 *   hidden: string, url: string, tag: string }} what
 */
export async function tellAboutEvent(env, origin, work, src, { kind, fp, item, target = item, actor = src.name, words, said, hidden, url, tag }) {
  if (await keepNotice(env.DB, { kind, fp, ...holderOf(src), item, target, actor, text: words }) && await eventsMayBuzz(env.DB, holderOf(src))) {
    notifyLater(env, origin, work, { title: src.name, text: `${said}: ${words}`, hidden, url, tag });
  }
}
