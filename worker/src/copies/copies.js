// What this site keeps of other sites' posts (copies), the same for a friend's and a group's: keeping a post as its
// first record says, checked as it arrives (keepCopy: signed by its writer, for that host, never moved between
// sources; keepFrom says which); the daily allowance a friend or group may use of this site (allowedFrom, counted (countFrom) in the same batch as the
// keep); forgetting one that's gone (forgetCopy); the one-statement trim to their newest posts and events still to come (trimSource, trimCopies); tidying what another
// site says about a post (likes, tallies); and reading a kept copy back for a page (copyFromRow). Friends' and groups'
// own files call these with which one it is (friendcopies.js, groupcopies.js).
import { labelsOk } from "../../public/static/labels.js";
import { birthdayPostFits } from "../posts/birthdays.js";
import { lookupsWith } from "../signed/identities.js";
import { checkRecord } from "../signed/recordcheck.js";
import { signedLink } from "../move/facebookfriends.js";
import { DATE_RE, recordOf, writtenAt } from "../../public/static/records.js";
import { itemFromList, shownMentions } from "../posts/itemlist.js";
import { eventShown, pollShown } from "../posts/itemkinds.js";
import { pollTrouble } from "../posts/polls.js";
import { ANSWERS, cleanEvent, hasDate, MAX_REPEAT_DAYS } from "../posts/calendar.js";
import { idOrNull, isId, now } from "../base/util.js";
import { TAKEN_AHEAD } from "../base/limits.js";

// What one friend's or group's site can make this one keep (security review 2026-11 H3, M6; 2026-12 E2): so many
// copies a day (pulls and new-post notes together, a group's counted the same way), and their newest KEEP posts (with
// their events still to come, and anything the owner here has acted on in the last 30 days): a friend's newest 200, a
// group's 50 (docs/signed-conversations.md section 3).
const COPIES_A_DAY = 600;
const KEEP = { friend: 200, group: 50 };
// Of a friend's or group's events still to come, beyond their newest posts, only the UPCOMING soonest are kept, and only
// those starting within a year: each one's end is its site's word, so otherwise a friend or group could make this site
// keep any number, dated years ahead (security review 2026-12 D3, E2).
const UPCOMING = 100;
const HORIZON = 366 * 86400;
/** Likes as a group's site says them (likes.js): {count, people}, tidied, or null. */
export const cleanLikes = (l) => (l && Number.isSafeInteger(l.count) && l.count >= 0 && Array.isArray(l.people)
  ? { count: Math.min(l.count, 1e6), people: l.people.filter(isId).slice(0, 200) } : null);

const today = () => Math.floor(now() / 86400);
/**
 * How many of `n` posts this site may still copy today from `src` (COPIES_A_DAY, pulls and notes together), counted
 * under the source's key (sources.js: a friend's and a group's apart).
 * @param {D1Database} db @param {Source} src @param {number} n
 */
export async function allowedFrom(db, src, n) {
  const row = await db.prepare("SELECT n FROM copy_allowance WHERE source = ? AND day = ?").bind(src.key, today()).first();
  return Math.min(n, Math.max(0, COPIES_A_DAY - Number(row?.n ?? 0)));
}
/**
 * The statement counting `n` copies from `src` against today's allowance: put in the same batch as keeping them.
 * @param {D1Database} db @param {Source} src @param {number} n
 */
export function countFrom(db, src, n) {
  return db.prepare(`INSERT INTO copy_allowance (source, day, n) VALUES (?1, ?2, ?3)
    ON CONFLICT(source, day) DO UPDATE SET n = n + excluded.n`).bind(src.key, today(), n);
}

// One page of a pull (friendpull.js, groupcopies.js): at most PAGE_ITEMS posts kept from it, and at most GONE_TAKEN
// deletions, as many as that kind of site sends in one answer (friendhost.js and groupposts.js GONE_PAGE).
export const PAGE_ITEMS = 60;
const GONE_TAKEN = { friend: 500, group: 1000 };

/**
 * What one page of posts changed since (GET /_p/items?since) from `src` makes this site keep: the statements (each
 * post kept, counted against today's allowance, and each one gone forgotten, only ever among this source's copies), how
 * many were kept, and which of those sent were looked at (`items`: no more than today's allowance and PAGE_ITEMS;
 * `cut` if that left some out). The caller runs the statements in one batch with its own, and asks again from
 * nextSince.
 * @param {any} env @param {Source} src @param {any} data the page as sent
 * @param {{ rules?: any }} [options] `rules`: a group's (groupcopies.js copyRules)
 */
export async function keepPage(env, src, data, { rules = null } = {}) {
  const statements = [];
  const sent = Array.isArray(data.items) ? data.items : [];
  // Within today's allowance, taken before anything is kept.
  const items = sent.slice(0, await allowedFrom(env.DB, src, PAGE_ITEMS));
  let taken = 0;
  for (const item of items) {
    const kept = await keepFrom(env, src, item, data.delegations, rules);
    if (kept) { statements.push(kept.statement); taken++; }
  }
  if (taken) statements.push(countFrom(env.DB, src, taken));
  // Posts gone from their site: what Notifications said about each goes with it, as when their site says so (notes.js).
  for (const id of Array.isArray(data.gone) ? data.gone.slice(0, GONE_TAKEN[src.kind]) : []) {
    if (isId(id)) statements.push(...forgetCopy(env.DB, src, id, { notice: "blank" }));
  }
  return { statements, taken, items, cut: items.length < sent.length };
}

/**
 * Where the next ask for posts changed since starts, after a page (`data`) of which `items` were looked at (keepPage).
 * Never back from `since`. Cut short (a page past PAGE_ITEMS, or today's allowance used): from just before the last
 * one looked at, so nothing left out is skipped for good (oldest change first; the same second again, as kept copies
 * are only updated), and never past the `until` their site said. Otherwise, their `until`.
 * @param {number} since @param {any} data @param {any[]} items @param {boolean} cut
 */
export function nextSince(since, data, items, cut) {
  if (!cut) return Number.isSafeInteger(data.until) ? Math.max(since, data.until) : since;
  const last = Number(items.at(-1)?.changed_at);
  return Number.isSafeInteger(last) ? Math.max(since, Math.min(last - 1, Number(data.until) || last)) : since;
}

// When a copy's event has finished, at the latest, from its `content` (as calendar.js finishedAt works it out; for one
// that repeats, a little after its rule can last); NULL for a copy that isn't an event, or one that's called off.
const EVENT_END = `CASE WHEN json_extract(content, '$.event.starts_at') IS NULL OR json_extract(content, '$.event.cancelled') THEN NULL
  WHEN json_extract(content, '$.event.rrule') IS NOT NULL THEN json_extract(content, '$.event.starts_at') + ${(MAX_REPEAT_DAYS + 40) * 86400}
  WHEN json_extract(content, '$.event.all_day') THEN COALESCE(json_extract(content, '$.event.ends_at'), json_extract(content, '$.event.starts_at')) + 86400
  ELSE COALESCE(json_extract(content, '$.event.ends_at'), json_extract(content, '$.event.starts_at') + 10800) END`;

/**
 * Keeps a friend's or a group's newest `keep` copies here; of older ones, those in `acted` (ids), any read in the last
 * day (olderItems: `kept_until`), and their UPCOMING soonest events still to come that start within a year. The rest
 * go, in one statement: nothing is read into memory, however many there are (security review 2026-12 D3, E2).
 * @param {D1Database} db @param {"connection_id" | "group_id"} column @param {number} id @param {number} keep @param {string[]} acted
 */
export async function trimCopies(db, column, id, keep, acted) {
  if (column !== "connection_id" && column !== "group_id") throw new Error("Copies of what?");
  const at = now();
  await db.batch([
    db.prepare(`WITH older AS (SELECT id, content, kept_until FROM copies WHERE ${column} = ?1 ORDER BY created_at DESC LIMIT -1 OFFSET ?2),
      upcoming AS (SELECT id FROM older WHERE ${EVENT_END} > ?4 AND json_extract(content, '$.event.starts_at') < ?5
        ORDER BY json_extract(content, '$.event.starts_at') LIMIT ?6)
      DELETE FROM copies WHERE ${column} = ?1 AND id IN (SELECT id FROM older WHERE COALESCE(kept_until, 0) <= ?4)
        AND id NOT IN (SELECT value FROM json_each(?3)) AND id NOT IN (SELECT id FROM upcoming)`)
      .bind(id, keep, JSON.stringify(acted), at, at + HORIZON, UPCOMING),
    db.prepare("DELETE FROM copy_allowance WHERE day < ?").bind(today() - 1),
  ]);
}

/**
 * The statements forgetting `src`'s post `id` here, for a batch: its copy, and what Notifications said about it (security
 * review 2026-11 L16), either put away ("delete": its site said in a note that it's gone) or with its words blanked
 * ("blank": it was in a pull's list of posts gone). The notice's row stays either way, so a post sent, taken back and sent
 * again is neither told of twice nor left out of the day's limits (notices.js keepNotice). Only ever that source's (`src.column`: sources.js's constants).
 * @param {D1Database} db @param {Source} src @param {string} id @param {{ notice: "delete" | "blank" }} how
 */
export const forgetCopy = (db, src, id, { notice }) => [
  db.prepare(`DELETE FROM copies WHERE id = ? AND ${src.column} = ?`).bind(id, src.id),
  notice === "delete" ? db.prepare(`UPDATE notices SET text = NULL, dismissed_at = ? WHERE item = ? AND ${src.column} = ? AND dismissed_at IS NULL`).bind(now(), id, src.id)
    : db.prepare(`UPDATE notices SET text = NULL WHERE item = ? AND ${src.column} = ? AND text IS NOT NULL`).bind(id, src.id),
];

/**
 * The posts the owner here has acted on in the last 30 days (commented, voted, answered, liked) on `host`'s site (a
 * friend's identity, or a group's), by post id: kept here whatever their age (trimSource). None for no host.
 * @param {D1Database} db @param {string | null} host
 * @returns {Promise<Set<string>>}
 */
export async function actedOn(db, host) {
  if (!host) return new Set();
  const { results } = await db.prepare("SELECT DISTINCT item FROM sent WHERE host = ? AND created_at > ?").bind(host, now() - 30 * 86400).all();
  // (`sent.item` is the list: one date's of a repeating event is "<post>/<date>".)
  return new Set(results.map((r) => String(r.item).split("/")[0]));
}

/**
 * Keeps `src`'s newest KEEP posts here, with its events still to come, anything the owner here has acted on in the last
 * 30 days (actedOn), and a group's pinned posts; older ones go (trimCopies). A friend's page shows their newest 100;
 * a group's older posts are read from the group when they're wanted.
 * @param {Env} env @param {Source} src
 */
export async function trimSource(env, src) {
  const acted = await actedOn(env.DB, src.host);
  // (`groups.pinned`: the ids the group last said are pinned, a list checked as it was kept: membership.js refresh.)
  if (src.kind === "group") for (const id of JSON.parse(src.row.pinned)) acted.add(id);
  await trimCopies(env.DB, src.column, src.id, KEEP[src.kind], [...acted]);
}

/**
 * A post as its host sent it, checked, for keeping as a copy here: a friend's (`connection`: on their own site, by them),
 * or a group's (`group`: on the group's site, `host`, by any of its members). Neither site is the writer's browser, so
 * a post is worked out from what's signed (signedNow), not from what its host says it says; `rules` ({owner, admins})
 * say who may call off someone's event in a group. Returns {statement (keeping it), record, content} or null.
 */
async function keepCopy(env, { connection = null, group = null, host, author = null, rules = null, site }, item, delegations) {
  if (!isId(item?.id) || !(Number(item.taken) <= now() + TAKEN_AHEAD)) return null;
  const got = await checkRecord(item.sent, { ...lookupsWith(env, delegations), at: Number(item.taken) });
  if (!got || got.fp !== item.id || got.record.kind !== "item" || got.record.host !== host || (author && got.record.author !== author)) return null;
  // Signed by its host rather than its writer: only a friend's birthday post, on the day, as they said it may be (birthdays.js).
  if (got.byHost) {
    const row = group ? null : await env.DB.prepare("SELECT birthday FROM connections WHERE id = ?").bind(connection).first();
    let said = null;
    try { said = row?.birthday ? JSON.parse(String(row.birthday)) : null; } catch {}
    if (!birthdayPostFits(got.content, said, Number(item.taken))) return null;
    // One a year: another for the same year from the same friend is refused (each has its own id, so a host could make many).
    if (await env.DB.prepare(`SELECT 1 FROM copies WHERE connection_id = ? AND id != ? AND json_extract(content, '$.birthday') = ?`).bind(connection, item.id, got.content.year).first()) return null;
  }
  // Its words and details as its signed records make them, never as its host says: a friend's site isn't its writer's
  // browser either, and could be taken over or run by a bad release (section 10).
  item = { ...item, ...(await signedNow(env, got, item, delegations, { host, rules, site })) };
  // When it was written: for one carried over from an unsigned post, when it first was (records.js `before`); otherwise when taken.
  const written = writtenAt(got.record, Number(item.taken));
  // A poll is as its signed first record asked it; an event is as its site says it is now (its changes are signed
  // records too, checked when they're sent as notes or its thread is opened), and only if its first record said it's
  // one: for those invited, from a friend; for every member, in a group.
  const isEvent = got.content?.type === "event" && (group ? !got.record.audience : Boolean(got.record.audience));
  // In a group, an event may repeat, with the dates called off as their signed calloffs say (signedNow).
  const event = isEvent ? cleanEvent(stripCancelled(item.content?.event), { repeats: Boolean(group) }) : null;
  const skipped = group && event?.rrule && Array.isArray(item.content.event.skipped)
    ? item.content.event.skipped.filter((d) => typeof d === "string" && hasDate(event, d)).slice(0, 60) : [];
  // (A birthday post has no words or photos of its own: whatever its site sent beside it is ignored.)
  const content = { text: !got.byHost && typeof item.content?.text === "string" ? item.content.text.slice(0, 5000) : "",
    photos: got.byHost ? [] : (Array.isArray(item.content?.photos) ? item.content.photos : []).slice(0, 20),
    ...(Array.isArray(got.content?.mentions) && { mentions: shownMentions(got.record, got.content) }),
    ...(group && got.content?.here === true && { here: true }),
    // In a group, the album its photos went into (section 10.16), as its writer signed it.
    ...(group && typeof got.content?.album === "string" && /^[A-Za-z0-9_-]{16}$/.test(got.content.album) && { album: got.content.album }),
    // Likes on it, which a group tells only its writer (likes.js): how many, and who, by identity.
    ...(group && cleanLikes(item.likes) && { likes: cleanLikes(item.likes) }),
    // Its labels (public/static/labels.js), as its writer signed them.
    ...(!got.byHost && got.content?.labels !== undefined && labelsOk(got.content.labels) && { labels: got.content.labels }),
    // A friend's birthday post (birthdays.js): which year's, for the page to say so.
    ...(got.byHost && { birthday: got.content.year }),
    // A friend's post for some of their friends, not all (its first record's audience, 7.7): said on it, never who.
    ...(!group && got.content?.type !== "event" && got.record.audience && { limited: true }),
    // …and written to one friend (`to`): who, so the one it's to sees "wrote to you" (its host checked it's them alone).
    ...(!group && got.record.audience && typeof got.content?.to === "string" && isId(got.content.to) && { to: got.content.to }),
    ...(got.content?.poll && !pollTrouble(got.content.poll, written) && { poll: got.content.poll }),
    ...(event && { type: "event", event: { ...event, ...(event.cancelled && Number.isSafeInteger(item.content.event.cancelled_at) ? { cancelled_at: item.content.event.cancelled_at } : {}),
      ...(skipped.length && { skipped }) } }),
    // What a vote or answer names now (the item, or the owner's latest change that moved their event).
    ...(isId(item.version) && { version: item.version }) };
  if (got.content?.type === "event" && !event) return null;
  if (event) {
    /** @type {any} */ (content).event_seen = item.eventSeen;
    // An older version of it than the one kept here (its site left out a change it sent before): the newer one stays.
    const before = await env.DB.prepare("SELECT content FROM copies WHERE id = ?").bind(item.id).first();
    const kept = before ? JSON.parse(String(before.content)) : null;
    if (kept?.event && !changeIsNew(kept, { seen: item.eventSeen, cancelled: Boolean(event.cancelled) })) {
      // (With the version that goes with it, which an answer names: undefined, so left out, if it has none.)
      Object.assign(content, { event: kept.event, text: kept.text, event_seen: kept.event_seen, version: kept.version });
    }
  }
  const tally = cleanTally(item.tally);
  const list = Number.isSafeInteger(item.list?.n) && item.list.n >= 1 && isId(item.list.head) ? item.list : null;
  // The copy as it's kept: its earlier versions and when it was last edited are the signed ones (signedNow), never its
  // host's word. Returned too, so what's shown without keeping it (groupcopies.js readOlder) is this very row.
  const row = { id: item.id, connection_id: connection, group_id: group, author: got.record.author, record: JSON.stringify(item.sent),
    content: JSON.stringify(content), earlier: JSON.stringify(Array.isArray(item.earlier) ? item.earlier.slice(0, 20) : []),
    edited_at: Number.isSafeInteger(item.edited_at) ? item.edited_at : null, comments: commentCount(item.comments), created_at: written,
    changed_at: Number(item.changed_at) || now(), tally: tally ? JSON.stringify(tally) : null, list_n: list?.n ?? null, list_head: list?.head ?? null };
  // Kept only for where it came from: a copy is never moved from one friend or group to another.
  const statement = env.DB.prepare(`INSERT INTO copies (id, connection_id, group_id, author, record, content, earlier, edited_at, comments, created_at,
    changed_at, tally, list_n, list_head)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(id) DO UPDATE SET content = excluded.content, earlier = excluded.earlier,
    edited_at = excluded.edited_at, comments = excluded.comments, changed_at = excluded.changed_at, tally = excluded.tally,
    list_n = excluded.list_n, list_head = excluded.list_head
    WHERE copies.connection_id IS excluded.connection_id AND copies.group_id IS excluded.group_id`)
    .bind(row.id, row.connection_id, row.group_id, row.author, row.record, row.content, row.earlier, row.edited_at, row.comments,
      row.created_at, row.changed_at, row.tally, row.list_n, row.list_head);
  return { statement, record: got.record, content, row };
}

/**
 * A post as `src`'s site sent it, checked for keeping as a copy (keepCopy): a friend's must be theirs, on their own
 * site; a group's may be any member's, on the group's site, with `rules` saying who may call off someone's event there.
 * Returns {statement (keeping it), record, content, row} or null.
 * @param {Env} env
 * @param {Source} src
 * @param {any} item
 * @param {any} delegations
 * @param {{ owner: string, admins: Set<string> } | null} [rules]
 */
export const keepFrom = (env, src, item, delegations, rules = null) => keepCopy(env, src.kind === "friend"
  ? { connection: src.id, host: src.person, author: src.person, site: src.origin }
  : { group: src.id, host: src.host, site: src.origin, rules }, item, delegations);

/**
 * A post as its signed records say it is now, a friend's or a group's: its first record, then those
 * its host sent with it (`item.records`: its writer's edits and changes, and in a group an admin calling it off), each
 * checked, worked out as its host works it out (items.js itemFromList). Returns what replaces the host's own word:
 * {content (its words, photos with the host's links to them, event), earlier, edited_at}.
 */
async function signedNow(env, got, item, delegations, { host, rules, site }) {
  const entries = [{ n: 1, fp: got.fp, taken: Number(item.taken), sent: item.sent }];
  // The newest 60: an event's latest change is the whole event as it is now (an owner's changes aren't capped).
  for (const x of Array.isArray(item.records) ? item.records.slice(-60) : []) {
    if (!Number.isSafeInteger(x?.taken) || x.taken > now() + TAKEN_AHEAD) continue;
    const r = await checkRecord(x.sent, { ...lookupsWith(env, delegations), at: x.taken });
    if (!r || r.record.item !== item.id || r.record.host !== host) continue;
    // One date of a repeating event called off (from that date's list): by the event's writer too.
    if (r.record.date !== undefined && (r.record.kind !== "calloff" || x.date !== r.record.date)) continue;
    const runs = rules && (r.record.author === rules.owner || rules.admins.has(r.record.author));
    // (An admin can't call off what the group's owner added: lists.js GroupRules.)
    if (r.record.kind === "calloff" && r.record.author !== rules?.owner && got.record.author === rules?.owner) continue;
    if (r.record.kind === "calloff" ? !(runs || (r.record.date && r.record.author === got.record.author)) : r.record.author !== got.record.author) continue;
    entries.push({ n: entries.length + 1, fp: r.fp, taken: x.taken, sent: x.sent });
  }
  // How far into the list the newest change to an event had seen, as its writer signed it (applyEventChange).
  const eventSeen = Math.max(0, ...entries.slice(1).map((e) => recordOf(e.sent)).filter((r) => !r?.date && (r?.kind === "change" || r?.kind === "calloff"))
    .map((r) => Number(r.seen?.n) || 0));
  const worked = itemFromList(item.id, { author: got.record.author, content: "{}", audience: "group" }, entries, null);
  const now_ = JSON.parse(worked.content);
  // Its photos as signed, each with its host's links to its files, if the host sent them for that very photo, and they
  // are exactly its own links to those files: they end up in pages (a thumbnail even in style="…").
  const links = new Map((Array.isArray(item.content?.photos) ? item.content.photos : []).map((p) => [p?.item, p]));
  const photos = (Array.isArray(now_.photos) ? now_.photos : []).flatMap((p) => {
    if (!p || typeof p !== "object" || !isId(p.item)) return []; // (its id goes into addresses on the owner's pages)
    const l = links.get(p.item);
    const src = l && l.hash === p.hash && l.thumb_hash === p.thumb_hash && signedLink(site, l.src, p.hash);
    const thumbSrc = src && signedLink(site, l.thumbSrc, p.thumb_hash);
    const size = (n) => (Number.isFinite(n) && n > 0 ? n : null);
    return thumbSrc ? [{ ...p, width: size(p.width), height: size(p.height), src, thumbSrc }] : [];
  });
  return { content: { ...now_, photos }, eventSeen, earlier: worked.earlier ? JSON.parse(worked.earlier) : [], edited_at: worked.edited_at };
}

/**
 * An event's details as a host sends them, without what cleanEvent doesn't take (when it was called off, and by whom,
 * and a repeating one's dates called off).
 */
const stripCancelled = (e) => (e && typeof e === "object" ? Object.fromEntries(Object.entries(e).filter(([k]) => !["cancelled_at", "called_off_by", "skipped"].includes(k))) : null);

/**
 * Whether a change to an event may replace its copy here (`was`: the copy's content): not one whose writer had seen less
 * of its list than the change already applied (`event_seen`, from what they signed, so its host can't say otherwise), and
 * nothing brings back an event that's been called off.
 * @param {any} was @param {{ seen: number, cancelled: boolean }} change
 */
export const changeIsNew = (was, { seen, cancelled }) => seen >= Number(was.event_seen ?? 0) && (cancelled || !was.event?.cancelled);

const MAX_TALLY = 2000; // people in one poll's or event's totals
/**
 * A host's totals for a poll ({votes: {person: choices}, ended_at}) or an event ({answers: {person: {answer, version}},
 * invited}), kept only in that shape. They're the host's word until the thread is opened and counted again.
 */
/**
 * How many comments a post's site says are showing: its word, only a hint (opening them reads and checks the thread),
 * so kept as a whole number, capped.
 */
const commentCount = (n) => (Number.isSafeInteger(n) && n > 0 ? Math.min(n, 9999) : 0);

function cleanTally(t) {
  if (!t || typeof t !== "object") return null;
  const entries = (o) => (o && typeof o === "object" ? Object.entries(o).slice(0, MAX_TALLY).filter(([p]) => isId(p)) : []);
  if (t.votes) {
    return { votes: Object.fromEntries(entries(t.votes).filter(([, m]) => Number.isSafeInteger(m) && m > 0 && m < 1024)),
      ended_at: Number.isSafeInteger(t.ended_at) ? t.ended_at : null };
  }
  if (t.answers) {
    const answers = (o) => Object.fromEntries(entries(o).filter(([, a]) => ANSWERS.includes(a?.answer))
      .map(([p, a]) => [p, { answer: a.answer, version: idOrNull(a.version) }]));
    // A repeating event's (a group's): each date's answers, whether it's off, and where its list is up to.
    const dates = t.dates && typeof t.dates === "object" ? Object.fromEntries(Object.entries(t.dates).slice(0, 60)
      .filter(([d, x]) => DATE_RE.test(d) && x && typeof x === "object")
      .map(([d, x]) => [d, { answers: answers(x.answers), off: x.off && isId(x.off.by) && Number.isSafeInteger(x.off.at) ? { by: x.off.by, at: x.off.at } : null,
        list: Number.isSafeInteger(x.list?.n) && x.list.n >= 1 && isId(x.list.head) ? { n: x.list.n, head: x.list.head } : null }])) : null;
    return { answers: answers(t.answers), ...(dates && { dates }),
      invited: Number.isSafeInteger(t.invited) && t.invited >= 0 && t.invited <= 10_000 ? t.invited : null };
  }
  return null;
}

// A friend's photo links last until the end of the next day (UTC: share.js signedFile), and their site only sends a
// post again when it changes. So a post about to be seen (refreshLinks) whose links run out within LINKS_MARGIN is asked
// for again, with any changed after it, and comes with new links. Only posts about to be seen: the cost follows what the
// owner looks at, not how much friends have posted. A friend's site that couldn't be asked isn't again for LINKS_AGAIN.
const LINKS_MARGIN = 6 * 3600;
export const LINKS_AGAIN = 15 * 60;

/** When the first of a copy's photo links stops working (their own `exp`: facebookfriends.js signedLink), or null. */
function linksUntil(photos) {
  const exps = (Array.isArray(photos) ? photos : []).flatMap((p) => [p?.src, p?.thumbSrc])
    .map((link) => Number(/[?&]exp=(\d+)/.exec(typeof link === "string" ? link : "")?.[1])).filter((exp) => Number.isSafeInteger(exp) && exp > 0);
  return exps.length ? Math.min(...exps) : null;
}

/** Whether a copy about to be shown (as copyFromRow makes it) has photo links that have run out or soon will. */
export function linksRunningOut(copy, at = now()) {
  const until = linksUntil(copy?.photos);
  return until !== null && until <= at + LINKS_MARGIN && Number.isSafeInteger(copy.changed_at);
}

/**
 * SQL for an event copy (`c`) that could fall between ?1 and ?2: it starts before ?2, and finishes (calendar.js
 * finishedAt: never more than a day after its start or end) on or after ?1, or it repeats. Pages check exactly.
 */
export const eventMayFall = (c) => `json_extract(${c}.content, '$.event.starts_at') < ?2 AND (json_extract(${c}.content, '$.event.rrule') IS NOT NULL
  OR COALESCE(json_extract(${c}.content, '$.event.ends_at'), json_extract(${c}.content, '$.event.starts_at')) + 86400 >= ?1)`;

export function copyFromRow(r, { names = new Map(), me = null, known = null } = {}) {
  const content = JSON.parse(String(r.content));
  const tally = r.tally ? JSON.parse(String(r.tally)) : null;
  for (const [p] of Object.entries(tally?.answers ?? {})) if (p === String(r.author)) names.set(p, String(r.name));
  return { id: String(r.id), connection: { id: Number(r.connection_id), name: String(r.name), origin: String(r.origin),
    avatar: r.avatar_url ? { thumbSrc: String(r.avatar_url) } : null },
    version: content.version ?? String(r.id), tally,
    poll: content.poll ? pollShown(content.poll, tally, { viewer: me, names, me, known }) : null,
    event: content.event ? eventShown(content, tally, { viewer: me, names, me, version: content.version ?? null, invited: tally?.invited ?? null, known }) : null,
    author: String(r.author), text: content.text ?? "", photos: content.photos ?? [], mentions: Array.isArray(content.mentions) ? content.mentions : [],
    here: content.here === true, album: typeof content.album === "string" ? content.album : null, limited: content.limited === true, labels: Array.isArray(content.labels) ? content.labels : [], birthday: Number.isSafeInteger(content.birthday) ? content.birthday : null, toMe: Boolean(me) && content.to === me, earlier: r.earlier ? JSON.parse(String(r.earlier)) : [],
    edited_at: r.edited_at ? Number(r.edited_at) : null, comments: Number(r.comments), created_at: Number(r.created_at), changed_at: Number(r.changed_at),
    checked: r.checked_n ? { n: Number(r.checked_n), head: String(r.checked_head) } : null };
}
