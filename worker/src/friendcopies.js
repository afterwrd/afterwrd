// Friends' signed posts, as this site sees them (afterwrd 2, step 4b: docs/signed-conversations.md):
// - copies: their posts kept here for Home, asked for with `since` (friendhost.js), each post's first record checked
//   against their identity as it arrives (pullItems);
// - a post opened: its whole list read from their site and checked (checkList), with markers for what was deleted,
//   removed, or left out, and a notice if their site has changed what this site checked before (friendThread);
// - commenting on it: signed in the browser, passed on by this site in a signed call, and kept in `sent` with the host's
//   receipt (relayRecord):
//     POST /_admin/friend/<connection>/items/<id>/records   form: sent (JSON), back
import { labelsOk } from "../public/static/labels.js";
import { birthdayPostFits, checkBirthday, keepFriendBirthday } from "./birthdays.js";
import { likedHere } from "./likes.js";
import { rateWindow } from "./limits.js";
import { firstChanged, fitToKeep, keepThread, keptThread, withNew } from "./threads.js";
import { busyUntil, callFriend, friendPerson, switchConnection } from "./calls.js";
import { answersAsAfterwrd, fetchIdentity, identityState, keepNewerProfile, learnPeopleIn, checkProfile, signersIn } from "./identities.js";
import { ownMove, stampSent } from "./keys.js";
import { checkReceipts, queueReceipts } from "./receipts.js";
import { compareMine, compareThread, keepSent, TAKEN_SQL, willRetry } from "./sentchecks.js";
import { checkRecord } from "./records.js";
import { checkHead, checkList } from "./lists.js";
import { friendPicture, signedLink } from "./friends.js";
import { DATE_RE, parseRecord, writtenAt } from "../public/static/records.js";
import { fromB64url } from "../public/static/signed.js";
import { itemFromList, namesFor, ownHost, shownMentions } from "./items.js";
import { blockedAmong } from "./blocks.js";
import { mutedAmong } from "./mutes.js";
import { friendsAmong, peopleShown } from "./names.js";
import { eventShown, pollShown, pollTrouble } from "./itemkinds.js";
import { ANSWERS, MAX_REPEAT_DAYS, cleanEvent, hasDate } from "./calendar.js";
import { safeNext } from "./auth.js";
import { messagePage } from "./views/pages.js";
import { html, now } from "./util.js";
import { chargedTo } from "./allowances.js";

export const PULL_SECONDS = 3600; // how often a friend's site is asked (docs/signed-conversations.md decision 12)
const UNMOVED_SECONDS = 86400; // how often a friend's site with no identity yet is asked (its owner hasn't set up signing)
// A friend's site that hasn't answered for a day (or says this site isn't connected) stops being mentioned on Home,
// and Friends says so instead, with a way to remove them (views/friends.js). It's still asked, once an hour.
const QUIET_SECONDS = 86_400;
const PAGES = 3;
// What one friend's site can make this one keep (security review 2026-11 H3, M6): so many items from a page, so many
// copies a day (pulls and new-post notes together), and their newest KEEP posts (with their events still to come, and
// anything the owner here has acted on in the last 30 days), as for a group (groupcopies.js trim). A group's copies
// count against the same daily allowance (security review 2026-12 E2).
const PAGE_ITEMS = 60;
const COPIES_A_DAY = 600;
export const KEEP = 200;
// Of a friend's or group's events still to come, beyond their newest posts, only the UPCOMING soonest are kept, and only
// those starting within a year: each one's end is its site's word, so otherwise a friend or group could make this site
// keep any number, dated years ahead (security review 2026-12 D3, E2).
const UPCOMING = 100;
const HORIZON = 366 * 86400;
// A host's "taken at" no later than this ahead of now: Home and Events sort by it (security review 2026-12 D2).
const TAKEN_AHEAD = 86400;
/** Likes as a group's site says them (likes.js): {count, people}, tidied, or null. */
export const cleanLikes = (l) => (l && Number.isSafeInteger(l.count) && l.count >= 0 && Array.isArray(l.people)
  ? { count: Math.min(l.count, 1e6), people: l.people.filter((p) => typeof p === "string" && /^[A-Za-z0-9_-]{43}$/.test(p)).slice(0, 200) } : null);
const OLDER_KEPT = 86400; // an older post read from a friend's site, kept this long (olderItems)
const FOLLOW_SECONDS = 14 * 86400;
const ID_RE = /^[A-Za-z0-9_-]{43}$/;

/** Lookups for checking records from a friend's site: identities as known here; browser keys as `delegations` says. */
/** JSON from base64url (a signed record's content), or null. */
const fromB64json = (text) => { try { return JSON.parse(new TextDecoder().decode(fromB64url(text))); } catch { return null; } };

export const lookupsWith = (env, delegations) => ({
  identityOf: (person) => identityState(env, person),
  delegationOf: async (key) => delegations?.[key] ?? null,
});

/** @type {(db: D1Database, id: unknown) => Promise<Row<"connections"> | null>} */
export const connectionById = (db, id) => db.prepare("SELECT * FROM connections WHERE id = ? AND connected_at IS NOT NULL AND approved_at IS NOT NULL")
  .bind(Number(id) || 0).first();

/**
 * Remembers a friend's profile picture link (and when it stops working), from what their site just sent.
 * @param {D1Database} db
 * @param {Row<"connections">} connection
 * @param {{ thumbSrc?: string } | null | undefined} avatar
 */
export function rememberPicture(db, connection, avatar) {
  const exp = Number(/[?&]exp=(\d+)/.exec(avatar?.thumbSrc ?? "")?.[1]) || null;
  if (!exp || connection.avatar_url === avatar.thumbSrc) return null;
  connection.avatar_url = avatar.thumbSrc;
  connection.avatar_exp = exp;
  return db.prepare("UPDATE connections SET avatar_url = ?, avatar_exp = ? WHERE id = ?").bind(avatar.thumbSrc, exp, connection.id);
}

/**
 * Whether the owner here asked to be friends and is still waiting for them to approve: their site has been asked, is
 * there, and has never shared anything (noteAnswer). Home says so, and asks their site each time it opens (pullNew).
 */
export const waitingFor = (c) => Boolean(c.items_checked_at && !c.reached_at && !c.missing_since && !c.said_no && !c.unmoved_since);

/** Whether a friend's site has gone quiet, or says this site isn't connected any more: shown on Friends, not Home. */
export const gone = (c, at = now()) => Boolean(c.said_no || (c.missing_since && c.missing_since <= at - QUIET_SECONDS));

/**
 * Notes how a friend's site just answered (`error`: what callFriend threw, if anything) on `connection` itself, and
 * returns the statement that keeps it. 401 means their site doesn't know this one (calls.js friendCalling): they
 * removed the owner here. 403 means their owner hasn't approved the owner here yet: their site is there, so it isn't
 * missing (waitingFor). Any other error (or none reaching it: status 0) is their site not answering. Either way their
 * site isn't one without an identity yet (unmoved_since: pullItems), so that's cleared.
 * @param {D1Database} db
 * @param {Row<"connections">} connection
 * @param {any} [error]
 * @param {number} [at]
 */
export function noteAnswer(db, connection, error = null, at = now()) {
  // 409 and 410 are a site that's there, mid-move: they've moved (410), or this site isn't recognised at its new address
  // yet (409). 429 is a site that's there, saying this one has had its allowance there today (allowances.js). Not missing.
  Object.assign(connection, { unmoved_since: null }, !error ? { reached_at: at, missing_since: null, said_no: 0 }
    : [403, 409, 410, 429].includes(error.status) ? { missing_since: null, said_no: 0 }
    : { missing_since: connection.missing_since ?? at, said_no: error.status === 401 ? 1 : 0 });
  return db.prepare("UPDATE connections SET reached_at = ?, missing_since = ?, said_no = ?, unmoved_since = NULL WHERE id = ?")
    .bind(connection.reached_at ?? null, connection.missing_since, connection.said_no, connection.id);
}

/**
 * Asks a friend's site for the posts that changed since this site last asked, and keeps them, each post's first record
 * checked against their identity (it must be theirs, on their site). Returns how many came, or null if their site
 * couldn't be asked (not set up for signed posts yet, or away). Either way it's noted when it was asked, so a site
 * that's away isn't asked again for an hour (Home doesn't wait for it), and whether it answered (noteAnswer). A site
 * that says it doesn't know this one any more (they removed the owner here) has its posts forgotten at once.
 */
const AGAIN_SECONDS = 600; // a friend's first refusal, asked again this soon

/**
 * @param {any} env @param {string} from @param {Row<"connections">} connection
 * @param {{ since?: number }} [options] `since`: asked again from here (refreshLinks), not from where this site is up
 *   to; where it's up to stays as it was, or moves on, never back.
 */
export async function pullItems(env, from, connection, options = {}) {
  // What keeping their posts writes is charged to them (allowances.js): past their day's share, nothing new is kept from
  // them until tomorrow (0 came), and nothing's held against their site.
  const charged = await chargedTo(env, connection.identity == null ? null : String(connection.identity), () => pullFrom(env, from, connection, options));
  return charged.skipped ? 0 : /** @type {number | null} */ (charged.result);
}

/** pullItems, uncharged. @param {any} env @param {string} from @param {Row<"connections">} connection @param {{ since?: number }} [options] */
async function pullFrom(env, from, connection, { since: again = null } = {}) {
  const failed = async (error) => {
    // Moved here in the last fortnight: a friend's site that doesn't know this address yet hasn't followed yet (it
    // waits its own 7 days from when it heard: calls.js). That's "not yet", not having been removed.
    if (error.status === 401) {
      const moved = await env.DB.prepare("SELECT 1 FROM own_identity WHERE id = 1 AND moving_to = ? AND moving_at > ?").bind(from, now() - FOLLOW_SECONDS).first();
      if (moved) error = { status: 409 };
    }
    // The first refusal after answering: maybe only for now (their site looks this one up again when its signature
    // doesn't check with the key it knows, after answering: identities.js hostingKeyFor). Asked again in ten minutes,
    // keeping their posts; refused again, it's meant.
    if (error.status === 401 && !connection.said_no && !connection.missing_since) {
      await env.DB.batch([
        noteAnswer(env.DB, connection, { status: 0 }),
        env.DB.prepare("UPDATE connections SET items_checked_at = ? WHERE id = ?").bind(now() - rateWindow(PULL_SECONDS) + AGAIN_SECONDS, connection.id),
      ]);
      return null;
    }
    // Asked again in an hour; or, if their site says this one has had its allowance there today, once the day's over.
    const busy = busyUntil(error);
    await env.DB.batch([
      noteAnswer(env.DB, connection, error),
      env.DB.prepare("UPDATE connections SET items_checked_at = ? WHERE id = ?").bind(busy ? Math.max(now(), busy - rateWindow(PULL_SECONDS)) : now(), connection.id),
      ...(error.status === 401 ? [env.DB.prepare("DELETE FROM copies WHERE connection_id = ?").bind(connection.id)] : []),
    ]);
    return null;
  };
  // Their site answers as afterwrd does, but without an identity: its owner hasn't set up signing yet. It's there, so
  // not missing: Home says so, and it's asked again in a day.
  const notMovedYet = async () => {
    const at = now();
    connection.unmoved_since ??= at;
    Object.assign(connection, { missing_since: null, said_no: 0 });
    await env.DB.prepare("UPDATE connections SET unmoved_since = COALESCE(unmoved_since, ?), missing_since = NULL, said_no = 0, items_checked_at = ? WHERE id = ?")
      .bind(at, at + rateWindow(UNMOVED_SECONDS) - rateWindow(PULL_SECONDS), connection.id).run();
    return null;
  };
  const person = await friendPerson(env, connection);
  if (!person) return (await answersAsAfterwrd(env, String(connection.origin))) ? notMovedYet() : failed({ status: 0 });
  // A friend who has moved (their identity says so, in effect here): asked at their new address from now on.
  const known = await env.DB.prepare("SELECT json_array_length(chain) AS n, moving_to, moving_at FROM identities WHERE person = ?").bind(person).first();
  if (known?.moving_to && known.moving_to !== connection.origin && Number(known.moving_at) <= now()) await followMove(env, connection, person);
  const upTo = Number(connection.items_since ?? 0);
  let since = again ?? upTo;
  let count = 0;
  for (let page = 0; page < PAGES; page++) {
    let data;
    try {
      data = await callFriend(env, from, String(connection.origin), `/_p/items?since=${since}`);
    } catch (error) {
      // Their site says they've moved: learn where from their identity there, and switch once it's in effect here.
      if (error.status === 410 && page === 0) {
        await fetchIdentity(env, String(connection.origin)).catch(() => null);
        if (await followMove(env, connection, person)) return pullItems(env, from, connection);
      }
      if (page === 0) return failed(error);
      return count;
    }
    // Their identity has changed since this site last read it (a new device, a move under way): read it again.
    if (page === 0 && Number.isSafeInteger(data.identity) && data.identity > Number(known?.n ?? 0)) {
      await fetchIdentity(env, String(connection.origin)).catch(() => null);
    }
    // Anything signed as the owner here that this site never sent (sentchecks.js).
    // (Not when asked again for photo links: what was compared before would be compared again.)
    if (page === 0 && again === null) await compareMine(env, { connection }, data.mine).catch(() => null);
    // Their signed name now (a rename shows on Friends: names.js), and their birthday say-so (birthdays.js).
    if (page === 0 && (data.profile || data.birthday)) {
      const state = await identityState(env, person);
      const named = state && data.profile && (await checkProfile(data.profile, state));
      if (named) await keepNewerProfile(env.DB, person, data.profile, named.at);
      const birthday = state && data.birthday && (await checkBirthday(data.birthday, state));
      if (birthday) await keepFriendBirthday(env.DB, Number(connection.id), birthday);
    }
    const statements = [noteAnswer(env.DB, connection)];
    const sent = Array.isArray(data.items) ? data.items : [];
    const items = sent.slice(0, Math.min(PAGE_ITEMS, await copyAllowance(env.DB, friendCopies(connection.id))));
    let taken = 0;
    for (const item of items) {
      const kept = await keepItem(env, connection, person, item, data.delegations);
      if (!kept) continue;
      statements.push(kept.statement);
      count++;
      taken++;
    }
    // Cut short (a page past PAGE_ITEMS, or today's allowance used): asked again from where this stopped, so nothing it
    // left out is skipped for good. (Oldest change first; the same second again, as kept copies are only updated.)
    const cut = items.length < sent.length;
    const last = Number(items.at(-1)?.changed_at);
    if (taken) statements.push(countCopies(env.DB, friendCopies(connection.id), taken));
    for (const id of Array.isArray(data.gone) ? data.gone.slice(0, 500) : []) {
      if (ID_RE.test(id)) {
        statements.push(env.DB.prepare("DELETE FROM copies WHERE id = ? AND connection_id = ?").bind(id, connection.id),
          // What Notifications said about it goes with it (security review 2026-11 L16), as when their site says so (notes.js).
          env.DB.prepare("UPDATE notices SET text = NULL WHERE item = ? AND connection_id = ? AND text IS NOT NULL").bind(id, connection.id));
      }
    }
    since = cut ? (Number.isSafeInteger(last) ? Math.max(since, Math.min(last - 1, Number(data.until) || last)) : since)
      : Number.isSafeInteger(data.until) ? Math.max(since, data.until) : since;
    statements.push(env.DB.prepare("UPDATE connections SET items_since = ?, items_checked_at = ? WHERE id = ?").bind(Math.max(since, upTo), now(), connection.id));
    await env.DB.batch(statements);
    if (!data.more || (cut && !items.length)) break;
  }
  await trimFriend(env, connection);
  // Mention receipts its site couldn't be asked about before (receipts.js): it's answering now.
  await checkReceipts(env, from, connection).catch(() => null);
  return count;
}

const today = () => Math.floor(now() / 86400);
/** Where copies came from, as the daily allowance counts them: a friend's site (connections.id) or a group's (groups.id). */
export const friendCopies = (connectionId) => `c${Number(connectionId)}`;
export const groupCopies = (groupId) => `g${Number(groupId)}`;
/** How many more posts this site may copy today from `source` (COPIES_A_DAY, pulls and notes together). */
export async function copyAllowance(db, source) {
  const row = await db.prepare("SELECT n FROM copy_allowance WHERE source = ? AND day = ?").bind(source, today()).first();
  return Math.max(0, COPIES_A_DAY - Number(row?.n ?? 0));
}
/** The statement counting `n` copies from `source` against today's allowance. */
export function countCopies(db, source, n) {
  return db.prepare(`INSERT INTO copy_allowance (source, day, n) VALUES (?1, ?2, ?3)
    ON CONFLICT(source, day) DO UPDATE SET n = n + excluded.n`).bind(source, today(), n);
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

/**
 * A post as its host sent it, checked, for keeping as a copy here: a friend's (`connection`: on their own site, by them),
 * or a group's (`group`: on the group's site, `host`, by any of its members). Neither site is the writer's browser, so
 * a post is worked out from what's signed (signedNow), not from what its host says it says; `rules` ({owner, admins})
 * say who may call off someone's event in a group. Returns {statement (keeping it), record, content} or null.
 */
export async function keepCopy(env, { connection = null, group = null, host, author = null, rules = null, site }, item, delegations) {
  if (!ID_RE.test(item?.id ?? "") || !(Number(item.taken) <= now() + TAKEN_AHEAD)) return null;
  const got = await checkRecord(item.sent, { ...lookupsWith(env, delegations), at: Number(item.taken) });
  if (!got || got.fp !== item.id || got.record.kind !== "item" || got.record.host !== host || (author && got.record.author !== author)) return null;
  // Signed by its host rather than its writer: only a friend's birthday post, on the day, as they said it may be (birthdays.js).
  if (got.byHost) {
    const row = group ? null : await env.DB.prepare("SELECT birthday FROM connections WHERE id = ?").bind(connection).first();
    let said = null;
    try { said = row?.birthday ? JSON.parse(String(row.birthday)) : null; } catch {}
    if (!birthdayPostFits(got.content, said, Number(item.taken))) return null;
    // One a year: another for the same year from the same friend is refused (each has its own id, so a host could make many).
    if (await env.DB.prepare(`SELECT 1 FROM copies WHERE connection_id = ? AND id != ? AND json_extract(content, '$.type') = 'birthday'
      AND json_extract(content, '$.year') = ?`).bind(connection, item.id, got.content.year).first()) return null;
  }
  // Its words and details as its signed records make them, never as its host says: a friend's site isn't its writer's
  // browser either, and could be taken over or run by a bad release (section 10).
  item = { ...item, ...(await signedNow(env, got, item, delegations, { host, rules, site })) };
  // When it was written: brought over from afterwrd 1, when it first was (records.js `before`); otherwise when taken.
  const written = writtenAt(got.record, Number(item.taken));
  // A poll is as its signed first record asked it; an event is as its site says it is now (its changes are signed
  // records too, checked when they're sent as notes or its thread is opened), and only if its first record said it's
  // one: for those invited, from a friend; for every member, in a group.
  const isEvent = got.content?.type === "event" && (group ? !got.record.audience : Boolean(got.record.audience));
  // In a group, an event may repeat (step 6d), with the dates called off as their signed calloffs say (signedNow).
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
    ...(!group && got.record.audience && typeof got.content?.to === "string" && ID_RE.test(got.content.to) && { to: got.content.to }),
    ...(got.content?.poll && !pollTrouble(got.content.poll, written) && { poll: got.content.poll }),
    ...(event && { type: "event", event: { ...event, ...(event.cancelled && Number.isSafeInteger(item.content.event.cancelled_at) ? { cancelled_at: item.content.event.cancelled_at } : {}),
      ...(skipped.length && { skipped }) } }),
    // What a vote or answer names now (the item, or the owner's latest change that moved their event).
    ...(ID_RE.test(item.version ?? "") && { version: item.version }) };
  if (got.content?.type === "event" && !event) return null;
  const tally = cleanTally(item.tally);
  const list = Number.isSafeInteger(item.list?.n) && item.list.n >= 1 && ID_RE.test(item.list.head ?? "") ? item.list : null;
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
 * A post as its signed records say it is now (afterwrd 2, step 6c; friends' since step 9a): its first record, then those
 * its host sent with it (`item.records`: its writer's edits and changes, and in a group an admin calling it off), each
 * checked, worked out as its host works it out (items.js itemFromList). Returns what replaces the host's own word:
 * {content (its words, photos with the host's links to them, event), earlier, edited_at}.
 */
async function signedNow(env, got, item, delegations, { host, rules, site }) {
  const entries = [{ n: 1, fp: got.fp, taken: Number(item.taken), sent: item.sent }];
  // The newest 60: an event's latest change is the whole event as it is now (an owner's changes aren't capped).
  for (const x of Array.isArray(item.records) ? item.records.slice(-60) : []) {
    if (!Number.isSafeInteger(x?.taken)) continue;
    const r = await checkRecord(x.sent, { ...lookupsWith(env, delegations), at: x.taken });
    if (!r || r.record.item !== item.id || r.record.host !== host) continue;
    // One date of a repeating event called off (step 6d, from that date's list): by the event's writer too.
    if (r.record.date !== undefined && (r.record.kind !== "calloff" || x.date !== r.record.date)) continue;
    const runs = rules && (r.record.author === rules.owner || rules.admins.has(r.record.author));
    if (r.record.kind === "calloff" ? !(runs || (r.record.date && r.record.author === got.record.author)) : r.record.author !== got.record.author) continue;
    entries.push({ n: entries.length + 1, fp: r.fp, taken: x.taken, sent: x.sent });
  }
  const worked = itemFromList(item.id, { author: got.record.author, content: "{}", audience: "group" }, entries, null);
  const now_ = JSON.parse(worked.content);
  // Its photos as signed, each with its host's links to its files, if the host sent them for that very photo, and they
  // are exactly its own links to those files: they end up in pages (a thumbnail even in style="…").
  const links = new Map((Array.isArray(item.content?.photos) ? item.content.photos : []).map((p) => [p?.item, p]));
  const photos = (Array.isArray(now_.photos) ? now_.photos : []).flatMap((p) => {
    const l = links.get(p.item);
    const src = l && l.hash === p.hash && l.thumb_hash === p.thumb_hash && signedLink(site, l.src, p.hash);
    const thumbSrc = src && signedLink(site, l.thumbSrc, p.thumb_hash);
    return thumbSrc ? [{ ...p, src, thumbSrc }] : [];
  });
  return { content: { ...now_, photos }, earlier: worked.earlier ? JSON.parse(worked.earlier) : [], edited_at: worked.edited_at };
}

/**
 * An event's details as a host sends them, without what cleanEvent doesn't take (when it was called off, and by whom,
 * and a repeating one's dates called off).
 */
const stripCancelled = (e) => (e && typeof e === "object" ? Object.fromEntries(Object.entries(e).filter(([k]) => !["cancelled_at", "called_off_by", "skipped"].includes(k))) : null);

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
  const entries = (o) => (o && typeof o === "object" ? Object.entries(o).slice(0, MAX_TALLY).filter(([p]) => ID_RE.test(p)) : []);
  if (t.votes) {
    return { votes: Object.fromEntries(entries(t.votes).filter(([, m]) => Number.isSafeInteger(m) && m > 0 && m < 1024)),
      ended_at: Number.isSafeInteger(t.ended_at) ? t.ended_at : null };
  }
  if (t.answers) {
    const answers = (o) => Object.fromEntries(entries(o).filter(([, a]) => ANSWERS.includes(a?.answer))
      .map(([p, a]) => [p, { answer: a.answer, version: ID_RE.test(a.version ?? "") ? a.version : null }]));
    // A repeating event's (a group's, step 6d): each date's answers, whether it's off, and where its list is up to.
    const dates = t.dates && typeof t.dates === "object" ? Object.fromEntries(Object.entries(t.dates).slice(0, 60)
      .filter(([d, x]) => DATE_RE.test(d) && x && typeof x === "object")
      .map(([d, x]) => [d, { answers: answers(x.answers), off: x.off && ID_RE.test(x.off.by ?? "") && Number.isSafeInteger(x.off.at) ? { by: x.off.by, at: x.off.at } : null,
        list: Number.isSafeInteger(x.list?.n) && x.list.n >= 1 && ID_RE.test(x.list.head ?? "") ? { n: x.list.n, head: x.list.head } : null }])) : null;
    return { answers: answers(t.answers), ...(dates && { dates }),
      invited: Number.isSafeInteger(t.invited) && t.invited >= 0 && t.invited <= 10_000 ? t.invited : null };
  }
  return null;
}

/** Switches `connection` to where `person`'s identity says they are now, if that's in effect here; returns whether it did. */
async function followMove(env, connection, person) {
  let state = await identityState(env, person, { confirming: false });
  // Its 7 days are up here: it takes effect once their old site says it has there (identities.js confirmFrom).
  if (state?.pending && now() >= state.effectiveAt) {
    await fetchIdentity(env, state.current.origin).catch(() => null);
    state = await identityState(env, person, { confirming: false });
  }
  if (!state || state.problem || state.current.origin === connection.origin) return false;
  return switchConnection(env, connection, state.current.origin);
}

/** Asks every friend's site not asked in the last hour (in the background, from Home). */
export async function pullFriends(env, from) {
  if ((await ownMove(env.DB, from))?.done) return; // moved away: this site only says where (calls.js)
  const { results } = await env.DB.prepare(`SELECT * FROM connections WHERE approved_at IS NOT NULL AND connected_at IS NOT NULL
    AND COALESCE(items_checked_at, 0) < ? ORDER BY COALESCE(items_checked_at, 0) LIMIT 40`).bind(now() - rateWindow(PULL_SECONDS)).all();
  await Promise.all(results.map((c) => pullItems(env, from, c).catch(() => null)));
}

/**
 * Asks, while Home waits, the sites of friends whose posts this site has never had: never asked, or not yet approving
 * the owner here (waitingFor), so their posts show as soon as they do. For at most `ms`: everyone else is asked after
 * the page has gone (pullFriends).
 */
export async function pullNew(env, from, ms = 4000) {
  if ((await ownMove(env.DB, from))?.done) return;
  const { results } = await env.DB.prepare(`SELECT * FROM connections WHERE approved_at IS NOT NULL AND connected_at IS NOT NULL
    AND (items_checked_at IS NULL OR (reached_at IS NULL AND missing_since IS NULL AND said_no = 0 AND unmoved_since IS NULL)) LIMIT 10`).all();
  if (!results.length) return;
  await Promise.race([Promise.all(results.map((c) => pullItems(env, from, c).catch(() => null))), new Promise((r) => setTimeout(r, ms))]);
}

// A friend's photo links last until the end of the next day (UTC: share.js signedFile), and their site only sends a
// post again when it changes. So a post about to be seen (refreshLinks) whose links run out within LINKS_MARGIN is asked
// for again, with any changed after it, and comes with new links. Only posts about to be seen: the cost follows what the
// owner looks at, not how much friends have posted. A friend's site that couldn't be asked isn't again for LINKS_AGAIN.
const LINKS_MARGIN = 6 * 3600;
export const LINKS_AGAIN = 15 * 60;

/** When the first of a copy's photo links stops working (their own `exp`: friends.js signedLink), or null. */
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
 * Asks friends' sites again for these copies (as copyFromRow makes them: about to be shown) whose photo links have run
 * out or soon will, each from just before the oldest change among them. Waits at most `ms` (the rest carry on in the
 * background, through `work`). Returns whether any friend's site answered, so the page reads its copies again.
 * @param {any} env @param {string} from
 * @param {{ connection: { id: number }, photos: any[], changed_at: number }[]} copies
 * @param {{ ms?: number, work?: { waitUntil?: (p: Promise<any>) => void } | null }} [options]
 */
export async function refreshLinks(env, from, copies, { ms = 3000, work = null } = {}) {
  const at = now();
  const oldest = new Map();
  for (const c of copies) {
    if (!c.connection || !linksRunningOut(c, at)) continue;
    oldest.set(c.connection.id, Math.min(oldest.get(c.connection.id) ?? Infinity, c.changed_at));
  }
  if (!oldest.size || (await ownMove(env.DB, from))?.done) return false;
  // Marked as asked first, in one statement, so pages opened meanwhile don't ask too.
  const { results } = await env.DB.prepare(`UPDATE connections SET links_asked_at = ?1 WHERE id IN (SELECT value FROM json_each(?2))
    AND approved_at IS NOT NULL AND connected_at IS NOT NULL AND COALESCE(links_asked_at, 0) <= ?1 - ?3 RETURNING *`)
    .bind(at, JSON.stringify([...oldest.keys()]), LINKS_AGAIN).all();
  if (!results.length) return false;
  const asked = Promise.all(results.map((c) => pullItems(env, from, c, { since: Math.max(0, oldest.get(Number(c.id)) - 1) })
    .then((n) => n !== null, () => false))).then((answers) => answers.some(Boolean));
  work?.waitUntil?.(asked);
  return Promise.race([asked, new Promise((r) => setTimeout(() => r(false), ms))]);
}

// A friend's profile picture link lasts six to seven days (share.js signedFile `long`) and came only with their page.
// So Home asks for it on its own (friendPicture) once it has less than PICTURE_AHEAD left, or there's none yet: a few
// friends at a time, in the background, each not again for PICTURE_AGAIN (a friend with no picture, once a day).
const PICTURE_AHEAD = 86400;
const PICTURE_AGAIN = 86400;
const PICTURES_AT_ONCE = 5;

/** Asks a few friends' sites for their profile picture, with a new link, if theirs here runs out within a day. */
export async function renewPictures(env, from) {
  if ((await ownMove(env.DB, from))?.done) return;
  const at = now();
  const { results } = await env.DB.prepare(`UPDATE connections SET avatar_asked_at = ?1 WHERE id IN (SELECT id FROM connections
    WHERE approved_at IS NOT NULL AND connected_at IS NOT NULL AND COALESCE(avatar_exp, 0) < ?1 + ?2 AND COALESCE(avatar_asked_at, 0) <= ?1 - ?3
    ORDER BY COALESCE(avatar_asked_at, 0) LIMIT ?4) RETURNING *`).bind(at, PICTURE_AHEAD, PICTURE_AGAIN, PICTURES_AT_ONCE).all();
  await Promise.all(results.map(async (c) => {
    const { avatar } = await friendPicture(env, from, c).catch(() => ({ avatar: null }));
    if (avatar) await rememberPicture(env.DB, c, avatar)?.run();
  }));
}

/** Friends' posts kept here, newest first, with who they're from. */
export async function friendItems(db, { limit = 100, connection = null, before = null, ids = null, label = "" } = {}) {
  // All friends' (Home): not those the owner's muted (mutes.js). One friend's (their page): everything. `before`: only
  // those made before then (older pages); `ids`: only those.
  const { results } = await db.prepare(`SELECT c.*, k.name, k.origin, CASE WHEN k.avatar_exp > ? THEN k.avatar_url END AS avatar_url FROM copies c JOIN connections k ON k.id = c.connection_id
    WHERE k.approved_at IS NOT NULL ${connection ? "AND c.connection_id = ?" : "AND c.author NOT IN (SELECT person FROM mutes)"}
    ${before !== null ? "AND c.created_at < ?" : ""} ${ids ? "AND c.id IN (SELECT value FROM json_each(?))" : ""}
    ${label ? "AND EXISTS (SELECT 1 FROM json_each(json_extract(c.content, '$.labels')) WHERE value = ?)" : ""}
    ORDER BY c.created_at DESC LIMIT ?`)
    .bind(now(), ...(connection ? [connection] : []), ...(before !== null ? [before] : []), ...(ids ? [JSON.stringify(ids)] : []),
      ...(label ? [label] : []), limit).all();
  return copiesShown(db, results);
}

/**
 * A friend's posts made before `before` (a time), further back than this site keeps: read from their site (GET
 * /_p/items?before), checked as every copy is, and kept for a day, so each opens like any other (trimFriend leaves them
 * that long). Returns {items, next (the `before` for the page after, or null at the end), unreachable (their site
 * didn't answer, or didn't say back the `before` it was asked for)}.
 */
export async function olderItems(env, from, connection, before) {
  const db = env.DB;
  const person = await friendPerson(env, connection);
  if (!person) return { items: [], next: null, unreachable: true };
  let data;
  try {
    data = await callFriend(env, from, String(connection.origin), `/_p/items?before=${Number(before)}`);
  } catch {
    return { items: [], next: null, unreachable: true };
  }
  if (data.before !== Number(before)) return { items: [], next: null, unreachable: true };
  const statements = [];
  const ids = [];
  for (const item of Array.isArray(data.items) ? data.items.slice(0, 20) : []) {
    const kept = await keepItem(env, connection, person, item, data.delegations);
    if (!kept) continue;
    statements.push(kept.statement,
      db.prepare("UPDATE copies SET kept_until = ? WHERE id = ? AND connection_id = ?").bind(now() + OLDER_KEPT, item.id, connection.id));
    ids.push(String(item.id));
  }
  if (statements.length) await db.batch(statements);
  const items = ids.length ? await friendItems(db, { connection: Number(connection.id), ids }) : [];
  return { items, next: data.more === true && items.length ? Math.min(...items.map((i) => i.created_at)) : null, unreachable: false };
}

/**
 * SQL for an event copy (`c`) that could fall between ?1 and ?2: it starts before ?2, and finishes (calendar.js
 * finishedAt: never more than a day after its start or end) on or after ?1, or it repeats. Pages check exactly.
 */
export const eventMayFall = (c) => `json_extract(${c}.content, '$.event.starts_at') < ?2 AND (json_extract(${c}.content, '$.event.rrule') IS NOT NULL
  OR COALESCE(json_extract(${c}.content, '$.event.ends_at'), json_extract(${c}.content, '$.event.starts_at')) + 86400 >= ?1)`;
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
    WHERE k.approved_at IS NOT NULL AND json_extract(c.content, '$.type') = 'event' AND ${eventMayFall("c")})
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
  const [names, me, mine, known, muted] = await Promise.all([namesFor(db, people), db.prepare("SELECT person FROM own_identity WHERE id = 1").first(),
    // The owner's newest record on each (what their next one follows: lists.js prev).
    rows.length ? db.prepare(`SELECT item, fp FROM sent WHERE item IN (SELECT value FROM json_each(?)) AND ${TAKEN_SQL} ORDER BY created_at, rowid`)
      .bind(JSON.stringify(rows.map((r) => String(r.id)))).all() : { results: [] }, friendsAmong(db, people),
    mutedAmong(db, rows.map((r) => String(r.author)))]);
  // Someone the owner's blocked (blocks.js) is counted in a poll or event unnamed, as in a group's (groupcopies.js).
  for (const p of await blockedAmong(db, people)) names.set(p, "someone you've blocked");
  const last = new Map(mine.results.map((r) => [String(r.item), String(r.fp)]));
  return rows.map((r) => ({ ...copyFromRow(r, { names, me: me ? String(me.person) : null, known }), muted: muted.has(String(r.author)), liked: liked.has(String(r.id)),
    list: r.list_n && me ? { host: String(r.author), me: String(me.person), seen: { n: Number(r.list_n), h: String(r.list_head) },
      mine: last.get(String(r.id)) ?? null } : null }));
}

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

/**
 * A friend's post opened: its list read from their site and checked. Returns {entries (as lists.js checkList shows
 * them, with each comment's writer's name), problem, changed, seen, mine}, or {error}.
 */
export async function friendThread(env, from, connection, id) {
  const db = env.DB;
  const person = await friendPerson(env, connection);
  if (!person) return { error: "Their site doesn't take signed comments yet." };
  // This friend's copy of it, if it's theirs: what this site keeps of a thread (threads.js) is only ever read or written
  // for the friend whose post it is, never for another friend's site asked about the same id (which could otherwise
  // spoil it, and make the friend whose post it is look as if they'd changed it).
  const copy = await db.prepare("SELECT author, checked_n, checked_head FROM copies WHERE id = ? AND connection_id = ?").bind(id, connection.id).first();
  // What this site checked before, kept (threads.js): then only what's after it is asked for, and checked from there.
  const kept = copy?.checked_n ? await keptThread(db, id, Number(copy.checked_n), String(copy.checked_head)) : null;
  const askedAt = now();
  const fetchList = async (after) => {
    try { return await callFriend(env, from, String(connection.origin), after ? `/_p/items/${id}?after=${after}` : `/_p/items/${id}`); } catch (error) {
      return { error: busyUntil(error) ? `${connection.name}'s site has had a lot of requests from you today. Try tomorrow.` : error.message };
    }
  };
  let data = await fetchList(kept ? Number(copy.checked_n) : 0);
  if (data.error && typeof data.error === "string" && !Array.isArray(data.entries)) return { error: data.error };
  // Everyone in it: their identities as their site passed them on (each checked as it's learnt), and their names.
  const names = new Map();
  const me = await ownHost(env);
  // Only those who wrote something in it (identities.js learnPeopleIn); their names kept, so pages elsewhere (a poll's
  // voters, an event's guests) can name them too.
  const learn = async (answer) => {
    for (const [p, name] of await learnPeopleIn(env, answer.people, signersIn(answer.entries), { delegations: answer.delegations, by: person, kind: "friend" })) names.set(p, name);
  };
  await learn(data);
  const hostState = await identityState(env, person);
  if (!hostState) return { error: "Their site's identity couldn't be checked." };
  const check = (entries, from, kept = null) => checkList({ host: person, hostingKey: hostState.current.hosting, list: id, owner: copy ? String(copy.author) : String(data.owner ?? person),
    entries, signedHead: data.signedHead, from, kept, lookups: lookupsWith(env, data.delegations) });
  let result = null;
  let changed = false;
  if (kept) {
    const entries = Array.isArray(data.entries) ? data.entries : [];
    // Checked against what was kept, so a delete or removal of something from before is held to the same rules.
    const next = await check(entries, null, kept);
    if (!next.problem) {
      const heads = new Map(entries.map((e) => [e.n, e.head]));
      const fresh = next.entries.map((e) => ({ ...e, head: heads.get(e.n) ?? null }));
      result = { entries: withNew(kept, fresh), problem: null };
      if (fresh.length && fitToKeep(fresh)) await keepThread(db, id, result.entries, firstChanged(result.entries, fresh));
      else if (fresh.length) await db.prepare("DELETE FROM thread_cache WHERE list = ?").bind(id).run(); // read whole next time
    } else {
      // Doesn't follow on from where this site got to: the whole conversation, as before, to show what it is now.
      data = await fetchList(0);
      if (data.error && !Array.isArray(data.entries)) return { error: data.error };
      await learn(data);
    }
  }
  if (!result) {
    const entries = Array.isArray(data.entries) ? data.entries : [];
    const from0 = data.checkpoint && (await checkHead(data.checkpoint, { hostingKey: hostState.current.hosting, host: person, list: id }));
    const whole = await check(entries, from0 ? { n: from0.n, head: from0.head } : null);
    // What this site checked before must still be there.
    const before = copy?.checked_n ? entries.find((e) => e.n === Number(copy.checked_n)) : null;
    changed = Boolean(copy?.checked_n && (!before || before.head !== copy.checked_head));
    const heads = new Map(entries.map((e) => [e.n, e.head]));
    result = { entries: whole.entries.map((e) => ({ ...e, head: heads.get(e.n) ?? null })), problem: whole.problem };
    if (copy && !whole.problem && !changed && result.entries.length && fitToKeep(result.entries)) await keepThread(db, id, result.entries);
  }
  names.set(person, String(connection.name));
  const last = result.entries.at(-1);
  if (copy && !result.problem && !changed && last && last.n !== Number(copy.checked_n ?? 0)) {
    await db.prepare("UPDATE copies SET checked_n = ?, checked_head = ? WHERE id = ? AND connection_id = ?").bind(last.n, last.head, id, connection.id).run();
  }
  // What the owner here sent to it, compared with what their site shows (sentchecks.js).
  if (me && !result.problem) await compareThread(env, { where: { connection }, host: person, list: id, entries: result.entries, me: me.person, names, askedAt }).catch(() => null);
  const mine = [...result.entries].reverse().find((e) => e.record?.author === me?.person)?.fp ?? null;
  // Named as the owner here knows them (names.js): friends by the name they approved, others as "friend of Ann".
  const shown = await peopleShown(db, result.entries.map((e) => e.by), { signed: names, friendHost: { person, name: String(connection.name) }, me: me?.person ?? null });
  return { entries: result.entries.map((e) => ({ ...e, name: e.by ? shown.names.get(e.by) ?? names.get(e.by) ?? "Someone" : null,
    ...(e.by && shown.tags.get(e.by)) })), problem: result.problem, changed,
    seen: last ? { n: last.n, h: last.head } : null, mine, host: person, commentsOff: data.commentsOff === true };
}

/** POST /_admin/friend/<connection>/items/<id>/records: the owner's signed record, passed on to their friend's site. */
export async function relayRecord(request, env, url, connectionId, id) {
  const form = await request.formData().catch(() => new FormData());
  const back = new URL(safeNext(String(form.get("back") ?? "/"), url), url.origin);
  const refused = (message) => html(messagePage(message, { href: back.pathname + back.search, label: "Go back" }), 400);
  let sent = null;
  try { sent = JSON.parse(String(form.get("sent") ?? "")); } catch {}
  if (!sent) return refused("This browser can't sign for you yet. Choose Let this browser sign, on Home or in Your devices.");
  const connection = await env.DB.prepare("SELECT * FROM connections WHERE id = ? AND approved_at IS NOT NULL").bind(connectionId).first();
  const me = await ownHost(env);
  const record = typeof sent.record === "string" ? parseRecord(fromB64url(sent.record)) : null;
  if (!connection || !me || !record || record.author !== me.person || record.item !== id) return refused("That didn't work. Try again.");
  // This site passes on only what its owner's browsers signed: the delegation behind it, kept here.
  const delegation = await env.DB.prepare("SELECT bytes, proof FROM delegations WHERE key = ? AND expires_at > ?").bind(record.key, now()).first();
  if (!delegation) return refused("This browser can't sign for you any more. Sign out and sign in again.");
  sent = await stampSent(env, sent);
  // With the owner's signed name, so the host can name them to everyone else in the thread, friends of theirs or not.
  const own = await env.DB.prepare("SELECT profile FROM own_identity WHERE id = 1").first();
  let answer;
  try {
    answer = await callFriend(env, url.origin, String(connection.origin), "/_p/records",
      { body: { sent, delegation: { bytes: String(delegation.bytes), proof: JSON.parse(String(delegation.proof)) },
        ...(own?.profile && { profile: JSON.parse(String(own.profile)) }) } });
  } catch (error) {
    // Kept if it may have been taken, or is a delete to send again (sentchecks.js).
    await keepSent(env, { record, sent, list: id, error });
    if (error.status === 409 && error.message === "duplicate") answer = {};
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

