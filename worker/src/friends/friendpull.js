// Pulling a friend's site: what this site asks it for, and when. Their newest posts at most once an hour (PULL_SECONDS)
// and when Home is opened (pullNew), in signed calls of up to PAGES pages; a first refusal asked again after
// AGAIN_SECONDS; a move followed to the new address; older posts read on request and kept a day; photo links and
// profile pictures renewed before they run out. How each answer is checked and kept is copies.js keepFrom and
// friendcopies.js trimFriend; how a friend's site last answered is kept on their row (noteAnswer).
import { checkBirthday, keepFriendBirthday } from "../posts/birthdays.js";
import { rateWindow } from "../base/limits.js";
import { busyUntil, callFriend, friendPerson, switchConnection } from "../signed/calls.js";
import { checkProfile, fetchIdentity, identityState, keepNewerProfile } from "../signed/identities.js";
import { checkReceipts } from "../copies/receipts.js";
import { compareMine } from "./sentchecks.js";
import { friendPicture } from "../move/facebookfriends.js";
import { isId, now } from "../base/util.js";
import { chargedTo } from "../base/allowances.js";
import { ownMove } from "../owner/owner.js";
import { friendSql } from "../copies/predicates.js";
import { attempt } from "../base/errors.js";
import { rememberPicture } from "./friends.js";
import { friendItems, trimFriend } from "./friendcopies.js";
import { copyAllowance, countCopies, friendCopies, keepFrom, LINKS_AGAIN, linksRunningOut } from "../copies/copies.js";
import { friendSource } from "../copies/sources.js";

export const PULL_SECONDS = 3600; // how often a friend's site is asked (docs/signed-conversations.md decision 12)
const PAGES = 3;
// What one friend's site can make this one keep from a page (security review 2026-11 H3); so many copies a day, and
// their newest posts only, are copies.js's (COPIES_A_DAY, KEEP).
const PAGE_ITEMS = 60;

const OLDER_KEPT = 86400; // an older post read from a friend's site, kept this long (olderItems)
const FOLLOW_SECONDS = 14 * 86400;

/**
 * Notes how a friend's site just answered (`error`: what callFriend threw, if anything) on `connection` itself, and
 * returns the statement that keeps it. 401 means their site doesn't know this one (calls.js friendCalling): they
 * removed the owner here. 403 means their owner hasn't approved the owner here yet: their site is there, so it isn't
 * missing (waitingFor). Any other error (or none reaching it: status 0) is their site not answering.
 * @param {D1Database} db
 * @param {Row<"connections">} connection
 * @param {any} [error]
 * @param {number} [at]
 */
export function noteAnswer(db, connection, error = null, at = now()) {
  // 409 and 410 are a site that's there, mid-move: they've moved (410), or this site isn't recognised at its new address
  // yet (409). 429 is a site that's there, saying this one has had its allowance there today (allowances.js). Not missing.
  Object.assign(connection, !error ? { reached_at: at, missing_since: null, said_no: 0 }
    : [403, 409, 410, 429].includes(error.status) ? { missing_since: null, said_no: 0 }
    : { missing_since: connection.missing_since ?? at, said_no: error.status === 401 ? 1 : 0 });
  return db.prepare("UPDATE connections SET reached_at = ?, missing_since = ?, said_no = ? WHERE id = ?")
    .bind(connection.reached_at ?? null, connection.missing_since, connection.said_no, connection.id);
}

/**
 * Asks a friend's site for the posts that changed since this site last asked, and keeps them, each post's first record
 * checked against their identity (it must be theirs, on their site). Returns how many came, or null if their site
 * couldn't be asked (away). Either way it's noted when it was asked, so a site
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
  const person = await friendPerson(env, connection);
  if (!person) return failed({ status: 0 });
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
    if (page === 0 && again === null) await attempt(env, "Checking what a friend says is mine", compareMine(env, { connection }, data.mine));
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
      const kept = await keepFrom(env, friendSource(connection, person), item, data.delegations);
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
      if (isId(id)) {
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
  await attempt(env, "Checking a friend's receipts", checkReceipts(env, from, connection));
  return count;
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
  const { results } = await env.DB.prepare(`SELECT * FROM connections WHERE ${friendSql()}
    AND COALESCE(items_checked_at, 0) < ? ORDER BY COALESCE(items_checked_at, 0) LIMIT 40`).bind(now() - rateWindow(PULL_SECONDS)).all();
  await Promise.all(results.map((c) => attempt(env, "Pulling a friend's posts", pullItems(env, from, c))));
}

/**
 * Asks, while Home waits, the sites of friends whose posts this site has never had: never asked, or not yet approving
 * the owner here (waitingFor), so their posts show as soon as they do. For at most `ms`: everyone else is asked after
 * the page has gone (pullFriends).
 */
export async function pullNew(env, from, ms = 4000) {
  if ((await ownMove(env.DB, from))?.done) return;
  const { results } = await env.DB.prepare(`SELECT * FROM connections WHERE ${friendSql()}
    AND (items_checked_at IS NULL OR (reached_at IS NULL AND missing_since IS NULL AND said_no = 0)) LIMIT 10`).all();
  if (!results.length) return;
  await Promise.race([Promise.all(results.map((c) => attempt(env, "Pulling a friend's posts", pullItems(env, from, c)))), new Promise((r) => setTimeout(r, ms))]);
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
    AND ${friendSql()} AND COALESCE(links_asked_at, 0) <= ?1 - ?3 RETURNING *`)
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
    WHERE ${friendSql()} AND COALESCE(avatar_exp, 0) < ?1 + ?2 AND COALESCE(avatar_asked_at, 0) <= ?1 - ?3
    ORDER BY COALESCE(avatar_asked_at, 0) LIMIT ?4) RETURNING *`).bind(at, PICTURE_AHEAD, PICTURE_AGAIN, PICTURES_AT_ONCE).all();
  await Promise.all(results.map(async (c) => {
    const picture = await attempt(env, "Renewing a friend's picture", friendPicture(env, from, c));
    if (picture?.avatar) await rememberPicture(env.DB, c, picture.avatar)?.run();
  }));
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
    const kept = await keepFrom(env, friendSource(connection, person), item, data.delegations);
    if (!kept) continue;
    statements.push(kept.statement,
      db.prepare("UPDATE copies SET kept_until = ? WHERE id = ? AND connection_id = ?").bind(now() + OLDER_KEPT, item.id, connection.id));
    ids.push(String(item.id));
  }
  if (statements.length) await db.batch(statements);
  const items = ids.length ? await friendItems(db, { connection: Number(connection.id), ids }) : [];
  return { items, next: data.more === true && items.length ? Math.min(...items.map((i) => i.created_at)) : null, unreachable: false };
}
