// A group's signed posts, from a member's own site (docs/signed-conversations.md),
// as a friend's are (friendcopies.js), for groups with an identity:
// - copies: the group's newest posts (KEEP, and events still to come) kept here, asked for with `since` while its page
//   opens and hourly in the background (pullGroup, pullGroups), each post's first record checked as it arrives; older
//   pages are read from the group with `before`, checked, and not kept;
// - a post opened: its whole list read from the group and checked (groupThread), admins' removals by the owner's
//   signed `role` records the group sends with it;
// - what the owner here does there, signed in their browser and passed on in a signed call, kept in `sent` with the
//   group's receipt:
//     POST /_groups/<id>/items                  {sent, photos: [sent…], files: [{hash, thumb_hash}…]}: a new post (its
//                                               photos uploaded here first, and sent as signed links) or event
//     POST /_groups/<id>/items/<item>/records   form: sent (JSON), back: a comment, edit, delete, vote, answer, end,
//                                               change, or (an admin) remove or calloff
// - notes from the group (POST /_p/notes, notes.js): receiveGroupNote.
import { ownDelegation, stampOwnRecord } from "../owner/keys.js";
import { likedHere } from "../posts/likes.js";
import { EDIT_SECONDS, MAX_GROUP_PHOTOS, rateWindow } from "../base/limits.js";
import { blockedAmong, isBlocked } from "../friends/blocks.js";
import { mutedAmong } from "../friends/mutes.js";
import { busyText, busyUntil, callFriend, isDuplicate } from "../signed/calls.js";
import { ANSWERS, cleanEvent, eventChanged, eventWhen, hasDate, onDate } from "../posts/calendar.js";
import { dateTally } from "../posts/itemkinds.js";
import { cleanLikes, copyAllowance, copyFromRow, countCopies, eventMayFall, groupCopies, keepCopy, LINKS_AGAIN, linksRunningOut, lookupsWith,
  trimCopies } from "../friends/friendcopies.js";
import { identityState, learnPeopleIn, signersIn } from "../signed/identities.js";
import { keepKnown, namesFor } from "../posts/items.js";
import { checkHead, checkList, dateList, headOf } from "../signed/lists.js";
import { makeRules } from "../groupsite/memberrules.js";
import { firstChanged, fitToKeep, keepThread, keptThread, withNew } from "../copies/threads.js";
import { groupGoneHere, refresh } from "./membership.js";
import { membersAgain, signedRole } from "./groupjoin.js";
import { parseGroup } from "./groupparse.js";
import { keepNotice, tellMention } from "../copies/notes.js";
import { eventsMayBuzz, pushAllowed, writerMayBuzz } from "../owner/buzz.js";
import { checkPhotos, removeUnusedFiles } from "../posts/photofiles.js";
import { notifyLater } from "../owner/push.js";
import { checkGroupReceipts, queueReceipts } from "../copies/receipts.js";
import { actorName, friendsAmong, peopleShown } from "../signed/names.js";
import { compareMine, compareThread, keepSent as keepSentAs, TAKEN_SQL, willRetry } from "../friends/sentchecks.js";
import { checkRecord } from "../signed/recordcheck.js";
import { signedFile } from "../posts/share.js";
import { backTo } from "../owner/auth.js";
import { messagePage } from "../views/pages.js";
import { DATE_RE, recordOf } from "../../public/static/records.js";
import { decode, fromB64url } from "../../public/static/signed.js";
import { htmlResponse, isId, json, now, Refusal, withoutKeys } from "../base/util.js";
import { chargedTo, keepGroupUsage } from "../base/allowances.js";
import { ownHost, ownProfile } from "../owner/owner.js";
import { CLOSE_SECONDS, groupSignedSql, isAdmin } from "../copies/predicates.js";
import { attempt } from "../base/errors.js";

const REPORT_NOTICES = 20; // a day from one group: things raised with its admins (reports.js)

const KEEP = 50; // a group's newest posts kept here (docs/signed-conversations.md section 3)
const PULL_SECONDS = 3600;
const PAGES = 3;
const GONE_TAKEN = 1000; // posts and photos deleted, taken from one answer (groupposts.js GONE_PAGE sends as many)
const PAGE_SIZE = 20;
const SNIPPET = 200;

const snippet = (text) => (typeof text === "string" ? text.replace(/\s+/g, " ").trim().slice(0, SNIPPET) : "");

/**
 * Those a group sent (`people`: {person: {chain, profile}}) who signed something in what it sent (`sent`: the answer or
 * note), learnt and checked here, with their signed names (identities.js learnPeopleIn).
 */
const learnPeople = (env, people, sent, group) => learnPeopleIn(env, people, signersIn(sent), { delegations: sent?.delegations, by: group.identity ? String(group.identity) : "", kind: "group" });

/** A call to a group's site, signed by this one. Throws as callFriend does. */
const ask = async (env, from, group, path, body = null) => callFriend(env, from, String(group.origin), path, { ...(body !== null && { body }), timeout: 25_000 });

/**
 * Asks a group's site for the posts that changed since this site last asked, and keeps them (each post's first record
 * checked: on the group's site, signed by whoever wrote it). Returns the group as the member sees it (its name, members
 * and their role: groupparse.js parseGroup), or throws as callFriend does.
 */
export async function pullGroup(env, from, group, options = {}) {
  // What keeping its posts writes is charged to the group (allowances.js): past its day's share, it isn't pulled from
  // until tomorrow, and its pages say so.
  const charged = await chargedTo(env, group.identity == null ? null : String(group.identity), () => pullFromGroup(env, from, group, options));
  if (charged.skipped) throw new Refusal("This group has sent your site as much as it can keep from one group today. Its new posts show here after midnight UTC.", 429);
  return charged.result;
}

/** pullGroup, uncharged. @param {any} env @param {string} from @param {any} group @param {{ since?: number }} [options] */
async function pullFromGroup(env, from, group, { since: again = null } = {}) {
  const db = env.DB;
  // `since`: asked again from here (refreshGroupLinks), as friendcopies.js pullItems is; where this site is up to never moves back.
  const upTo = Number(group.items_since ?? 0);
  let since = again ?? upTo;
  let info = null;
  for (let page = 0; page < PAGES; page++) {
    let data;
    try {
      data = await ask(env, from, group, `/_p/items?since=${since}`);
    } catch (error) {
      // Asked again in an hour; or, if the group's site says this one has had its allowance there today, once the day's over.
      const busy = busyUntil(error);
      await db.prepare("UPDATE groups SET items_checked_at = ? WHERE id = ?").bind(busy ? Math.max(now(), busy - rateWindow(PULL_SECONDS)) : now(), group.id).run();
      if (page === 0) throw error;
      break;
    }
    if (page === 0) info = parseGroup(data.context, String(group.origin), Number(group.remote_id), env);
    // A group whose Worker this site made, in the owner's own account: how busy its site has been, for Home's
    // busy-account warning (allowances.js). Any other group's use isn't this account's, whatever it says.
    if (page === 0 && data.usage && group.script) await attempt(env, "Keeping a group's usage", keepGroupUsage(db, Number(group.id), data.usage));
    // Anything signed as the owner here that this site never sent (sentchecks.js).
    if (page === 0 && again === null) await attempt(env, "Checking what a group says is mine", compareMine(env, { group }, data.mine));
    const sentKeys = await fillGaps(env, from, group, data);
    await learnPeople(env, data.people, data, group);
    await keepSentKeys(env, sentKeys);
    const rules = await copyRules(env, group, data);
    const statements = [];
    // Within today's allowance of copies from this group, as for a friend (friendcopies.js: security review 2026-12 E2).
    const sent = Array.isArray(data.items) ? data.items : [];
    const items = sent.slice(0, Math.min(60, await copyAllowance(db, groupCopies(group.id))));
    let taken = 0;
    for (const item of items) {
      const kept = await keepCopy(env, { group: Number(group.id), host: String(group.identity), site: String(group.origin), rules }, item, data.delegations);
      if (kept) { statements.push(kept.statement); taken++; }
    }
    if (taken) statements.push(countCopies(db, groupCopies(group.id), taken));
    // Cut short (a page past 60, or today's allowance used): asked again from where this stopped, as for a friend.
    const cut = items.length < sent.length;
    const last = Number(items.at(-1)?.changed_at);
    for (const id of Array.isArray(data.gone) ? data.gone.slice(0, GONE_TAKEN) : []) {
      if (isId(id)) {
        statements.push(db.prepare("DELETE FROM copies WHERE id = ? AND group_id = ?").bind(id, group.id),
          db.prepare("UPDATE notices SET text = NULL WHERE item = ? AND group_id = ? AND text IS NOT NULL").bind(id, group.id)); // (security review 2026-11 L16)
      }
    }
    since = cut ? (Number.isSafeInteger(last) ? Math.max(since, Math.min(last - 1, Number(data.until) || last)) : since)
      : Number.isSafeInteger(data.until) ? Math.max(since, data.until) : since;
    statements.push(db.prepare("UPDATE groups SET items_since = ?, items_checked_at = ? WHERE id = ?").bind(Math.max(since, upTo), now(), group.id));
    await db.batch(statements);
    if (!data.more || (cut && !items.length)) break;
  }
  group.items_since = Math.max(since, upTo);
  await trimGroup(env, group);
  // Mention receipts the group's site couldn't be asked about before (receipts.js): it's answering now.
  await attempt(env, "Checking a group's receipts", checkGroupReceipts(env, from, group));
  if (info) await refresh(db, group, info);
  // It says its owner closed it, and their signed close hasn't reached this site: looked for (at most once a day).
  if (info?.closedBy && !group.closed_by) await attempt(env, "Asking a closed group's members again", membersAgain(env, group));
  return info;
}

/**
 * After a pull (`data`), which sends only the people and delegations new to the group since this site last asked
 * (friendhost.js learntSince): the delegations this site already keeps are added in, anyone or any delegation still
 * missing is asked for (POST /_p/people). Returns the delegations it was sent, for keepSentKeys to keep for next time
 * once the people in the pull are learnt.
 */
async function fillGaps(env, from, group, data) {
  const db = env.DB;
  const sents = []; // [{sent, taken}]
  for (const item of Array.isArray(data.items) ? data.items.slice(0, 60) : []) {
    sents.push({ sent: item?.sent, taken: item?.taken }, ...(Array.isArray(item?.records) ? item.records.slice(0, 60).map((x) => ({ sent: x?.sent, taken: x?.taken })) : []));
  }
  for (const proof of Object.values(data.roles ?? {}).slice(0, 50)) sents.push({ sent: proof?.join }, { sent: proof?.role });
  const parsed = sents.map((x) => ({ ...x, record: recordOf(x.sent) })).filter((x) => x.record);
  const records = parsed.map((x) => x.record);
  if (!records.length) return [];
  const sent = data.delegations && typeof data.delegations === "object" ? data.delegations : {};
  data.delegations = { ...sent };
  const keys = [...new Set(records.map((r) => String(r.key)))];
  const authors = [...new Set(records.map((r) => String(r.author)))];
  const [kept, knownPeople] = /** @type {D1Result<any>[]} */ (await db.batch([
    db.prepare("SELECT key, bytes, proof FROM known_delegations WHERE key IN (SELECT value FROM json_each(?))")
      .bind(JSON.stringify(keys.filter((k) => !sent[k]))),
    db.prepare("SELECT person FROM identities WHERE person IN (SELECT value FROM json_each(?))")
      .bind(JSON.stringify(authors.filter((p) => !data.people?.[p]))),
  ]));
  for (const r of kept.results) data.delegations[String(r.key)] ??= { bytes: String(r.bytes), proof: JSON.parse(String(r.proof)) };
  const have = new Set([...knownPeople.results.map((r) => String(r.person)), ...Object.keys(data.people ?? {})]);
  const missingPeople = authors.filter((p) => !have.has(p));
  const missingKeys = keys.filter((k) => !data.delegations[k]);
  let asked = {};
  if (missingPeople.length || missingKeys.length) {
    const more = await ask(env, from, group, "/_p/people", { people: missingPeople.slice(0, 200), keys: missingKeys.slice(0, 200) }).catch(() => null);
    if (more) {
      data.people = { ...(data.people ?? {}), ...(more.people && typeof more.people === "object" ? more.people : {}) };
      asked = more.delegations && typeof more.delegations === "object" ? more.delegations : {};
      for (const [k, d] of Object.entries(asked)) if (keys.includes(k)) data.delegations[k] ??= d;
    }
  }
  // Those it was sent (not those it had), to keep once the people in it are learnt (keepSentKeys), each with the records
  // here said to be signed with that key: one of them has to check with it before it's kept.
  const signed = new Map();
  for (const x of parsed) {
    const key = String(x.record.key);
    if (!signed.has(key)) signed.set(key, []);
    if (signed.get(key).length < 3) signed.get(key).push(x);
  }
  return Object.entries({ ...sent, ...asked }).filter(([key]) => signed.has(key)).map(([key, d]) => ({ key, d, records: signed.get(key) }));
}

/**
 * Keeps the delegations a group sent (fillGaps), one row each, as people's devices sign in: only one a record signed with
 * that key checks with, as its writer's.
 */
export async function keepSentKeys(env, sentKeys) {
  for (const { key, d, records } of sentKeys ?? []) {
    const bytes = typeof d?.bytes === "string" ? fromB64url(d.bytes) : null;
    if (!bytes) continue;
    // Kept only if a record here really signed with that key checks with it, as its writer's: the group can't have this
    // site keep someone's key as another's by naming them as the writer of a record that doesn't check.
    let person = null;
    for (const x of records) {
      const at = Number.isSafeInteger(x.taken) ? x.taken : now();
      const got = await checkRecord(x.sent, { identityOf: (p) => identityState(env, p), delegationOf: async (k) => (k === key ? d : null), at });
      if (got && got.record.key === key) { person = got.record.author; break; }
    }
    if (!person) continue;
    await keepKnown(env.DB, { key, person, bytes: d.bytes, proof: d.proof, expires: decode(bytes).expires });
  }
}

/**
 * Keeps a group's newest KEEP posts here, its events still to come, its pinned posts, and anything the owner here has
 * acted on in the last 30 days; older ones are read from the group when they're wanted (friendcopies.js trimCopies).
 */
async function trimGroup(env, group) {
  const db = env.DB;
  // (`sent.item` is the list: one date's of a repeating event is "<post>/<date>".)
  const acted = new Set((await db.prepare("SELECT DISTINCT item FROM sent WHERE host = ? AND created_at > ?").bind(group.identity, now() - 30 * 86400).all())
    .results.map((r) => String(r.item).split("/")[0]));
  for (const id of pinnedHere(group)) acted.add(id);
  await trimCopies(db, "group_id", Number(group.id), KEEP, [...acted]);
}

/** Asks every signed group's site not asked in the last hour (in the background, from Home). */
export async function pullGroups(env, from) {
  // Not a group that's closed and gone (its 30 days are up: groups.js), whose copies go now.
  await env.DB.prepare("DELETE FROM copies WHERE group_id IN (SELECT id FROM groups WHERE closed_at < ?)").bind(now() - CLOSE_SECONDS).run();
  const { results } = await env.DB.prepare(`SELECT * FROM groups WHERE ${groupSignedSql()} AND origin IS NOT NULL
    AND COALESCE(closed_at, ?2) >= ?2 AND COALESCE(items_checked_at, 0) < ?1 ORDER BY COALESCE(items_checked_at, 0) LIMIT 20`)
    .bind(now() - rateWindow(PULL_SECONDS), now() - CLOSE_SECONDS).all();
  await Promise.all(results.map((g) => attempt(env, "Pulling a group", pullGroup(env, from, g))));
}

/**
 * Copies as a group's pages show them: each with its writer named (as the owner here knows them, or as they sign
 * themselves), whether it's the owner's own, and where its list is up to for the signed forms on it.
 */
async function groupCopiesShown(env, group, rows, people = []) {
  const db = env.DB;
  const me = await ownHost(env);
  const names = namesListed(people);
  people = rows.flatMap((r) => {
    const t = r.tally ? JSON.parse(String(r.tally)) : null;
    return [String(r.author), ...Object.keys(t?.votes ?? t?.answers ?? {}), ...Object.values(t?.dates ?? {}).flatMap((d) => Object.keys(d?.answers ?? {})),
      ...(JSON.parse(String(r.content)).likes?.people ?? [])];
  });
  const [known, mine, friends] = await Promise.all([namesFor(db, people),
    rows.length ? db.prepare(`SELECT item, fp FROM sent WHERE item IN (SELECT value FROM json_each(?)) AND ${TAKEN_SQL} ORDER BY created_at, rowid`)
      .bind(JSON.stringify(rows.map((r) => String(r.id)))).all() : { results: [] }, friendsAmong(db, people)]);
  for (const [p, name] of known) names.set(p, name);
  // Someone the owner's blocked (blocks.js): their posts folded away, and they're counted in polls and events unnamed.
  const blocked = await blockedAmong(db, people);
  for (const p of blocked) names.set(p, "someone you've blocked");
  // Someone the owner's muted (mutes.js): their posts fold to one line, with a way to see each.
  const muted = await mutedAmong(db, rows.map((r) => String(r.author)));
  const last = new Map(mine.results.map((r) => [String(r.item), String(r.fp)]));
  const liked = await likedHere(db, rows.map((r) => String(r.id)));
  // The owner's newest record on each date of a repeating event (each date's list is its own).
  const repeating = rows.filter((r) => JSON.parse(String(r.content)).event?.rrule).map((r) => String(r.id));
  for (const id of repeating) {
    const { results } = await db.prepare(`SELECT item, fp FROM sent WHERE item > ? AND item < ? AND ${TAKEN_SQL} ORDER BY created_at, rowid`).bind(`${id}/`, `${id}0`).all();
    for (const x of results) last.set(String(x.item), String(x.fp));
  }
  const albums = albumsHere(group);
  const pins = pinnedHere(group);
  return rows.map((r) => {
    const name = names.get(String(r.author)) ?? "Someone";
    const shown = Object.assign(copyFromRow({ ...r, name, origin: "", connection_id: 0 }, { names, me: me?.person ?? null, known: friends }),
      { blocked: blocked.has(String(r.author)), muted: muted.has(String(r.author)) });
    const event = /** @type {any} */ (shown.event);
    if (event?.rrule && me) event.listBase = { host: String(group.identity), me: me.person };
    if (event?.dates && me) {
      event.dates = event.dates.map((d) => ({ ...d, list: { host: String(group.identity), me: me.person,
        seen: d.list ? { n: d.list.n, h: d.list.head } : null, mine: last.get(dateList(String(r.id), d.date)) ?? null } }));
    }
    // Likes on the owner's own posts here, as the group told them alone (likes.js), named.
    const kept = JSON.parse(String(r.content)).likes;
    const likes = String(r.author) === me?.person && kept ? { count: kept.count, names: kept.people.map((p) => names.get(p) ?? "Someone") } : null;
    const own = String(r.author) === me?.person;
    // Whether the owner may still change its words (lists.js: 15 minutes, and not once anyone has answered), and which album it
    // went into and whether the group has pinned it, as the group last said (kept in its row here).
    const editable = own && !shown.event && now() - shown.created_at < EDIT_SECONDS && !shown.comments && !(shown.poll?.voters > 0);
    return { ...shown, likes, liked: liked.has(String(r.id)), connection: null, name, mine: own, editable,
      inAlbum: shown.album ? albums.find((a) => a?.id === shown.album) ?? null : null, pinned: pins.includes(shown.id),
      list: r.list_n && me ? { host: String(group.identity), me: me.person, seen: { n: Number(r.list_n), h: String(r.list_head) },
        mine: last.get(String(r.id)) ?? null } : null };
  });
}

/**
 * Posts from the owner's groups for Home (views/home.js): those made before `before` (null: the newest), newest first,
 * at most `limit`, each with its group (the membership, keys left out). Not groups that aren't set up, nor those gone,
 * nor those the owner has taken off Home (off_home). As kept here: Home doesn't ask groups' sites (pullGroups does,
 * after the page has gone).
 * @param {Env} env @param {{ before?: number | null, limit?: number }} [options]
 */
export async function homeGroupPosts(env, { before = null, limit = 30 } = {}) {
  const db = env.DB;
  const { results } = await db.prepare(`SELECT c.* FROM copies c JOIN groups g ON g.id = c.group_id
    WHERE ${groupSignedSql("g")} AND g.off_home = 0 ${before !== null ? "AND c.created_at < ?" : ""}
    ORDER BY c.created_at DESC LIMIT ?`).bind(...(before !== null ? [before] : []), limit).all();
  if (!results.length) return [];
  const ids = [...new Set(results.map((r) => Number(r.group_id)))];
  const { results: groups } = await db.prepare("SELECT * FROM groups WHERE id IN (SELECT value FROM json_each(?))").bind(JSON.stringify(ids)).all();
  const shown = [];
  for (const g of groups.filter((x) => !groupGoneHere(x))) {
    const rows = results.filter((r) => Number(r.group_id) === Number(g.id));
    const posts = await groupCopiesShown(env, g, rows);
    for (const item of posts) shown.push({ group: withoutKeys(g), item });
  }
  return shown.sort((a, b) => b.item.created_at - a.item.created_at);
}

/**
 * A group's page of posts: its newest (after asking its site what's changed), or (`before`, a time) older ones, read
 * from its site and checked, not kept. Returns {info, posts, next (the `before` for the page after, or null), error}.
 */
export async function groupPosts(env, from, group, { before = null, label = "" } = {}) {
  const db = env.DB;
  let info = null;
  let error = null;
  if (!before || label) {
    try { info = await pullGroup(env, from, group); } catch (e) { error = e; }
    // With one of the group's labels (public/static/labels.js): those kept here that have it.
    const read = async () => {
      const { results } = await db.prepare(`SELECT * FROM copies WHERE group_id = ? ${label ? "AND EXISTS (SELECT 1 FROM json_each(json_extract(content, '$.labels')) WHERE value = ?)" : ""}
        ORDER BY created_at DESC LIMIT ?`).bind(group.id, ...(label ? [label] : []), PAGE_SIZE + 1).all();
      const rows = results.slice(0, PAGE_SIZE);
      return { posts: await groupCopiesShown(env, group, rows, info?.people), next: results.length > PAGE_SIZE ? Number(rows.at(-1).created_at) : null };
    };
    let shown = await read();
    // Posts whose photo links run out or soon will, asked for again (refreshGroupLinks).
    if (!error && await refreshGroupLinks(env, from, group, shown.posts)) shown = await read();
    return { info, posts: shown.posts, error, next: shown.next };
  }
  return readOlder(env, from, group, `before=${Number(before)}`);
}

/**
 * A page of a group's posts with photos (section 10.16), read from its site and checked, not kept: all of them, or
 * those in one album (`album`), newest first, before `before` (a time) if given. As groupPosts returns.
 */
export const groupPhotoPosts = (env, from, group, { album = null, before = null } = {}) =>
  readOlder(env, from, group, new URLSearchParams({ ...(album ? { album } : { photos: "1" }), ...(before && { before: String(Number(before)) }) }).toString());

/** A page of a group's posts read from its site (GET /_p/items?<query>), each checked as a copy would be, not kept. */
async function readOlder(env, from, group, query) {
  let data;
  try { data = await ask(env, from, group, `/_p/items?${query}`); } catch (e) { return { info: null, posts: [], error: e, next: null }; }
  const info = parseGroup(data.context, String(group.origin), Number(group.remote_id), env);
  await learnPeople(env, data.people, data, group);
  const rules = await copyRules(env, group, data);
  const rows = [];
  for (const item of Array.isArray(data.items) ? data.items.slice(0, PAGE_SIZE) : []) {
    // Checked as a copy would be, then shown from what was checked, without keeping it.
    const kept = await keepCopy(env, { group: Number(group.id), host: String(group.identity), site: String(group.origin), rules }, item, data.delegations);
    if (!kept) continue;
    // The row keepCopy would keep, as it is: its earlier versions and edit time the signed ones, not the group's word.
    rows.push({ ...kept.row, checked_n: null, checked_head: null });
  }
  const posts = await groupCopiesShown(env, group, rows, info?.people);
  return { info, posts, error: null, next: data.more === true && rows.length ? Number(rows.at(-1).created_at) : null };
}

/**
 * A group's site sends a post again only when it changes, and the photo links in it last until the end of the next day
 * (UTC), as a friend's do (friendcopies.js refreshLinks): posts about to be shown (`copies`) whose links have run out or
 * soon will are asked for again, from just before the oldest change among them, with new links. Not again for
 * LINKS_AGAIN if that didn't work. Returns whether the group's site answered.
 */
export async function refreshGroupLinks(env, from, group, copies) {
  const at = now();
  const stale = copies.filter((c) => linksRunningOut(c, at));
  if (!stale.length) return false;
  const marked = await env.DB.prepare("UPDATE groups SET links_asked_at = ?1 WHERE id = ?2 AND COALESCE(links_asked_at, 0) <= ?1 - ?3 RETURNING id")
    .bind(at, group.id, LINKS_AGAIN).first();
  if (!marked) return false;
  try {
    await pullGroup(env, from, group, { since: Math.max(0, Math.min(...stale.map((c) => c.changed_at)) - 1) });
    return true;
  } catch { return false; }
}

/**
 * Home's group posts (homeGroupPosts) whose photo links run out or soon will, asked for again from each group's site
 * (refreshGroupLinks). Returns whether any answered, so Home reads them again.
 */
export async function refreshHomeGroupLinks(env, from, shown) {
  let any = false;
  for (const id of [...new Set(shown.map((s) => s.group.id))]) {
    const group = await env.DB.prepare("SELECT * FROM groups WHERE id = ?").bind(id).first();
    if (group && await refreshGroupLinks(env, from, group, shown.filter((s) => s.group.id === id).map((s) => s.item))) any = true;
  }
  return any;
}

/** One of a group's posts kept here, as pages show it; null if it isn't. */
export async function groupCopy(env, group, id, people = []) {
  const row = await env.DB.prepare("SELECT * FROM copies WHERE id = ? AND group_id = ?").bind(id, group.id).first();
  return row ? (await groupCopiesShown(env, group, [row], people))[0] : null;
}

/**
 * Names for a group's members as its members list gives them (`people`: groupparse.js parseGroup's, with who they are),
 * for anyone whose own signed name, or a friend's name here, this site doesn't have.
 */
const namesListed = (people) => new Map((Array.isArray(people) ? people : []).filter((p) => p?.person && p.name).map((p) => [String(p.person), String(p.name)]));

/**
 * Who's an admin, as the owner's signed `role` records the group sent with a thread say (`roles`: {person: {join, role}},
 * each as signed): the owner made their `join` an admin. Readers take the group's word that they still were when they
 * acted (the group checks that, by the members list's `role_at`).
 */
export async function checkRoles(env, group, owner, roles, delegations) {
  const admins = new Set();
  const lookups = { ...lookupsWith(env, delegations), at: now() };
  for (const [person, proof] of Object.entries(roles ?? {}).slice(0, 50)) {
    if (!isId(person)) continue;
    const join = await checkRecord(proof?.join, lookups);
    const role = await checkRecord(proof?.role, lookups);
    if (join && role && join.record.kind === "join" && join.record.author === person && join.record.host === group.identity
      && join.record.item === group.identity && role.record.kind === "role" && role.record.author === owner && role.record.host === group.identity
      && role.record.about === join.fp && role.content?.role === "admin") admins.add(person);
  }
  return admins;
}

/** Who may call off someone's event in `group`, for checking its posts (friendcopies.js keepCopy): its owner, and admins. */
async function copyRules(env, group, data) {
  const state = await identityState(env, String(group.identity));
  const owner = state?.current.owner ? String(state.current.owner) : "";
  return { owner, admins: owner ? await checkRoles(env, group, owner, data.roles, data.delegations) : new Set() };
}

/**
 * A group's post opened: its list read from the group and checked. Returns {entries (as lists.js checkList shows them,
 * with each writer's name), problem, changed, seen, mine, host, owner} or {error}.
 */
export async function groupThread(env, from, group, id, people = []) {
  const db = env.DB;
  const copy = await db.prepare("SELECT author, checked_n, checked_head FROM copies WHERE id = ? AND group_id = ?").bind(id, group.id).first();
  // What this site checked before, kept (threads.js): then only what's after it is asked for, and checked from there.
  const kept = copy?.checked_n ? await keptThread(db, id, Number(copy.checked_n), String(copy.checked_head)) : null;
  const askedAt = now();
  let data;
  try { data = await ask(env, from, group, kept ? `/_p/items/${id}?after=${Number(copy.checked_n)}` : `/_p/items/${id}`); } catch (error) {
    return { error: busyText(group.name, error), status: error.status };
  }
  const state = await identityState(env, String(group.identity));
  if (!state || !state.current.owner) return { error: "The group's identity couldn't be checked." };
  const owner = String(state.current.owner);
  const host = String(group.identity);
  const me = await ownHost(env);
  let signed = await learnPeople(env, data.people, data, group);
  let admins = await checkRoles(env, group, owner, data.roles, data.delegations);
  const check = async (entries, from, kept = null) => checkList({ host, hostingKey: state.current.hosting, list: id,
    rules: await makeRules({ host, list: id, owner: copy ? String(copy.author) : String(data.owner ?? ""), group: { owner, admin: (p) => admins.has(p) } }).carryOn(kept ?? []), entries, signedHead: data.signedHead, from, lookups: lookupsWith(env, data.delegations) });
  // A removal by an admin says so, worked out from the owner's signed roles while they're at hand (and kept so).
  const flagged = (list) => list.map((e) => (e.removedBy ? { ...e, removedByAdmin: Boolean(e.removedByAdmin || (e.removedBy !== owner && admins.has(e.removedBy))) } : e));
  let result = null;
  let changed = false;
  if (kept) {
    const entries = Array.isArray(data.entries) ? data.entries : [];
    // Checked against what was kept, so a delete or removal of something from before is held to the same rules.
    const next = await check(entries, null, kept);
    if (!next.problem) {
      const heads = new Map(entries.map((e) => [e.n, e.head]));
      const fresh = next.entries.map((e) => ({ ...e, head: heads.get(e.n) ?? null }));
      result = { entries: flagged(withNew(kept, fresh)), problem: null };
      if (fresh.length && fitToKeep(fresh)) await keepThread(db, id, result.entries, firstChanged(result.entries, fresh));
      else if (fresh.length) await db.prepare("DELETE FROM thread_cache WHERE list = ?").bind(id).run(); // read whole next time
    } else {
      // Doesn't follow on from where this site got to: the whole conversation, as before, to show what it is now.
      try { data = await ask(env, from, group, `/_p/items/${id}`); } catch (error) { return { error: busyText(group.name, error), status: error.status }; }
      signed = new Map([...signed, ...(await learnPeople(env, data.people, data, group))]);
      admins = await checkRoles(env, group, owner, data.roles, data.delegations);
    }
  }
  if (!result) {
    const entries = Array.isArray(data.entries) ? data.entries : [];
    const from0 = data.checkpoint && (await checkHead(data.checkpoint, { hostingKey: state.current.hosting, host, list: id }));
    const whole = await check(entries, from0 ? { n: from0.n, head: from0.head } : null);
    const before = copy?.checked_n ? entries.find((e) => e.n === Number(copy.checked_n)) : null;
    changed = Boolean(copy?.checked_n && (!before || before.head !== copy.checked_head));
    const heads = new Map(entries.map((e) => [e.n, e.head]));
    result = { entries: flagged(whole.entries.map((e) => ({ ...e, head: heads.get(e.n) ?? null }))), problem: whole.problem };
    if (copy && !whole.problem && !changed && result.entries.length && fitToKeep(result.entries)) await keepThread(db, id, result.entries);
  }
  const last = result.entries.at(-1);
  if (copy && !result.problem && !changed && last && last.n !== Number(copy.checked_n ?? 0)) {
    await db.prepare("UPDATE copies SET checked_n = ?, checked_head = ? WHERE id = ? AND group_id = ?").bind(last.n, last.head, id, group.id).run();
  }
  const known = await namesFor(db, [...new Set(result.entries.map((e) => e.by).filter(Boolean))]);
  const names = new Map([...namesListed(people), ...signed, ...known]);
  // Named as the owner here knows them (names.js): their friends marked, and look-alikes of friends, the owner or admins.
  const shown = await peopleShown(db, result.entries.map((e) => e.by), { signed: new Map([...namesListed(people), ...signed]),
    group: { owner, names, admins }, me: me?.person ?? null });
  // What the owner here sent to it, compared with what the group shows (sentchecks.js).
  if (me && !result.problem) await attempt(env, "Checking a group's comments", compareThread(env, { where: { group }, host, list: id, entries: result.entries, me: me.person, names, askedAt }));
  const mine = [...result.entries].reverse().find((e) => e.record?.author === me?.person)?.fp ?? null;
  return { entries: result.entries.map((e) => ({ ...e, name: e.by ? shown.names.get(e.by) ?? names.get(e.by) ?? "Someone" : null,
    ...(e.by && shown.tags.get(e.by)) })),
  problem: result.problem, changed, seen: last ? { n: last.n, h: last.head } : null, mine, host, owner, admins, names: new Map([...names, ...shown.names]), tags: shown.tags,
    commentsOff: data?.commentsOff === true, likes: cleanLikes(data?.likes) };
}

/** The owner's signed record, with the delegation behind it and their signed name, ready to pass on to `group`. */
async function ready(env, group, sent, check) {
  const me = await ownHost(env);
  const record = recordOf(sent);
  if (!me || !record || record.author !== me.person || record.host !== group.identity || !check(record)) throw new Refusal("That didn't work. Try again.");
  const delegation = await ownDelegation(env.DB, record.key);
  if (!delegation) throw new Refusal("This browser can't sign for you any more. Sign out and sign in again.");
  const profile = await ownProfile(env.DB);
  // `sent` as it goes: stamped by this site (keys.js stampOwnRecord).
  return { record, sent: await stampOwnRecord(env, sent), delegation, ...(profile && { profile }) };
}

/**
 * Keeps the owner's own copy of what they sent a group, with the group's receipt. `item` is the list it's on (lists.js
 * listOf): for one date of a repeating event, that date's, so the owner's next answer to it follows this one (prev).
 */
const keepSent = (env, record, sent, receipt, error = null) => keepSentAs(env, { record, sent, receipt, error });

/**
 * POST /_groups/<id>/items: the owner's new post (or event) in `group`, signed by the composer, its photos (uploaded
 * here first: `files`) sent as signed links for the group to copy, then let go here. Returns {id}.
 */
export async function postSigned(env, url, group, body) {
  const files = Array.isArray(body?.files) ? body.files : [];
  const photos = Array.isArray(body?.photos) ? body.photos : [];
  try {
    if (photos.length !== files.length || photos.length > MAX_GROUP_PHOTOS) throw new Refusal(`Up to ${MAX_GROUP_PHOTOS} photos in a group post.`);
    if (files.length) {
      const trouble = await checkPhotos(env, files, MAX_GROUP_PHOTOS);
      if (trouble) throw new Refusal(trouble);
    }
    const post = await ready(env, group, body?.sent, (r) => r.kind === "item");
    const photosSent = [];
    for (const p of photos) photosSent.push((await ready(env, group, p, (r) => r.kind === "item")).sent);
    const links = await Promise.all(files.map(async (f) => ({ src: await signedFile(env, url.origin, f.hash), thumbSrc: await signedFile(env, url.origin, f.thumb_hash) })));
    let reply;
    try {
      reply = await ask(env, url.origin, group, "/_p/items", { sent: post.sent, photos: photosSent, files: links, delegation: post.delegation, ...(post.profile && { profile: post.profile }) });
    } catch (error) {
      // Kept if the group may have taken it (sentchecks.js).
      await keepSent(env, post.record, post.sent, null, error);
      throw new Refusal(`Couldn't post in ${group.name}: ${error.message}`);
    }
    const id = await keepSent(env, post.record, post.sent, reply.receipt ?? null);
    for (const p of photosSent) await keepSent(env, recordOf(p), p, null);
    // Asked again when the group's page opens, which shows it.
    await env.DB.prepare("UPDATE groups SET items_checked_at = 0 WHERE id = ?").bind(group.id).run();
    return { id };
  } finally {
    // The group has its own copies now (or the post wasn't made): these were only uploaded to be sent.
    await removeUnusedFiles(env, files.flatMap((f) => [f?.hash, f?.thumb_hash]).filter((h) => typeof h === "string"));
  }
}

/** POST /_groups/<id>/items/<item>/records: the owner's signed record on a group's post, passed on. */
export async function relayToGroup(request, env, url, group, id) {
  const form = await request.formData().catch(() => new FormData());
  const back = backTo(form, url, `/groups/${group.id}`);
  const refused = (message, status = 400) => htmlResponse(messagePage(message, { href: back.pathname + back.search, label: "Go back" }), status);
  let sent = null;
  try { sent = JSON.parse(String(form.get("sent") ?? "")); } catch {}
  if (!sent) return refused("This browser can't sign for you yet. Choose Let this browser sign, on Home or in Your devices.");
  let ready_;
  try { ready_ = await ready(env, group, sent, (r) => r.item === id && r.kind !== "item"); } catch (error) {
    if (!(error instanceof Refusal)) throw error; // a fault is logged (errors.js), not shown as words
    return refused(error.message);
  }
  const { record } = ready_;
  sent = ready_.sent;
  let answer;
  try {
    answer = await ask(env, url.origin, group, "/_p/records", { sent, delegation: ready_.delegation, ...(ready_.profile && { profile: ready_.profile }) });
  } catch (error) {
    // Kept if it may have been taken, or is a delete to send again (sentchecks.js).
    await keepSent(env, record, sent, null, error);
    if (isDuplicate(error)) answer = {};
    else return refused(`Couldn't send it: ${String(error.message).replace(/\.$/, "")}.${willRetry(record)}`);
  }
  const fp = await keepSent(env, record, sent, answer.receipt ?? null);
  // Those it mentions are sent the group's receipt too, from here (receipts.js).
  if (answer.receipt) await queueReceipts(env, url.origin, record, fp);
  const db = env.DB;
  if (answer.deleted) {
    await db.prepare("DELETE FROM copies WHERE id = ? AND group_id = ?").bind(id, group.id).run();
    return Response.redirect(`${url.origin}/groups/${group.id}`, 303);
  }
  // The owner's own vote or answer, in their copy's totals at once (the group's are asked for again when it opens).
  if (record.kind === "vote" || record.kind === "answer") {
    const copy = await db.prepare("SELECT tally FROM copies WHERE id = ? AND group_id = ?").bind(id, group.id).first();
    const content = sent.content ? decode(fromB64url(sent.content)) : null;
    if (copy && content) {
      const tally = JSON.parse(String(copy.tally ?? "null")) ?? (record.kind === "vote" ? { votes: {}, ended_at: null } : { answers: {} });
      if (record.kind === "vote") {
        const mask = (Array.isArray(content.choices) ? content.choices : []).reduce((m, i) => (Number.isInteger(i) && i >= 0 && i < 10 ? m | (1 << i) : m), 0);
        tally.votes ??= {};
        if (mask) tally.votes[record.author] = mask;
        else delete tally.votes[record.author];
      } else if (ANSWERS.includes(content.answer) && record.date) {
        // One date of a repeating event: that date's answers, and where its list is up to now (the receipt).
        const took = answer.receipt?.bytes ? decode(fromB64url(answer.receipt.bytes)) : null;
        const day = tally.dates?.[record.date] ?? { answers: {}, off: null, list: null };
        day.answers = { ...day.answers, [record.author]: { answer: content.answer, version: record.version ?? null } };
        if (Number.isSafeInteger(took?.n) && typeof took.head === "string") day.list = { n: took.n, head: took.head };
        tally.dates = { ...tally.dates, [record.date]: day };
      } else if (ANSWERS.includes(content.answer)) {
        tally.answers ??= {};
        tally.answers[record.author] = { answer: content.answer, version: record.version ?? null };
      }
      await db.prepare("UPDATE copies SET tally = ? WHERE id = ? AND group_id = ?").bind(JSON.stringify(tally), id, group.id).run();
    }
  }
  await db.prepare("UPDATE groups SET items_checked_at = 0 WHERE id = ?").bind(group.id).run();
  back.hash = record.date && back.pathname.endsWith(`/posts/${id}`) ? `d-${record.date}` : `gi-${id}`;
  return Response.redirect(back.href, 303);
}

// --- notes from a group ------------------------------------------------------------------------------------------------

/** Someone's name as a group's note says its members list has it: only when there's no better (memberNames). */
const groupSays = (note, person) => (typeof note.names?.[person] === "string" && note.names[person].trim() ? note.names[person].trim().slice(0, 100) : null);
/**
 * Who did something, as a group's note tells it: by their own signed name, else the one the group says, with "not your
 * friend …" when that looks like a friend's (names.js actorName), so a member can't pass as one in a notification.
 */
const noteActor = (env, note, person, signed = new Map()) => {
  const said = signed.get(person) ?? groupSays(note, person);
  return actorName(env.DB, person, { signed: said ? new Map([[person, said]]) : new Map() });
};

const eventWords = (e) => `${e.title} · ${eventWhen(e)}${e.place ? ` · ${e.place}` : ""}`.slice(0, 400);

/** What this site's owner answered to a group's event, as its copy here says. */
const myAnswer = (copy, me) => (copy ? JSON.parse(String(copy.tally ?? "{}"))?.answers?.[me]?.answer ?? null : null);

/**
 * A note from a group the owner's in (POST /_p/notes, a signed call from the group's site: groupjoin.js signedGroup),
 * checked as a friend's are (notes.js): a new post that mentions the owner or is for everyone (@here); a comment, with
 * the group's receipt; a change to an event, or its calling off; or a post gone.
 */
export async function receiveGroupNote(env, url, work, group, me, note) {
  const host = String(group.identity);
  const g = Number(group.id);
  const link = (target) => `/groups/${g}/posts/${target}`;
  if (note.kind === "item") {
    // Within today's allowance of copies from this group (as a friend's: notes.js receiveItem): past it, the post comes
    // at the next pull instead.
    if (!(await copyAllowance(env.DB, groupCopies(g)))) return json({ ok: true }, 202);
    await learnPeople(env, note.people, note, group);
    const kept = await keepCopy(env, { group: g, host, site: String(group.origin), rules: await copyRules(env, group, {}) }, note.item, note.delegations);
    if (!kept) return json({ error: "That isn't a post in this group." }, 400);
    await env.DB.batch([kept.statement, countCopies(env.DB, groupCopies(g), 1)]);
    await trimGroup(env, group);
    const id = String(note.item.id);
    const author = kept.record.author;
    // Their own, or from someone the owner's blocked (kept, folded away on the group's page: blocks.js): nothing to tell.
    if (author === me.person || (await isBlocked(env.DB, author))) return json({ ok: true }, 202);
    const actor = await noteActor(env, note, author);
    const text = kept.content.text || (kept.content.photos.length ? "Shared photos." : "");
    if ((kept.record.mentions ?? []).includes(me.person)) {
      if (await keepNotice(env.DB, { kind: "mention", fp: id, group: g, item: id, target: id, actor, text, author })) {
        await tellMention(env, url.origin, work, { group: g, title: String(group.name), actor, text, url: link(id), tag: `mention-g${g}-${id}`, author });
      }
    } else if (note.here === true && kept.content.here) {
      // @here: on Notifications always; on the phone, only the first from this group in a day.
      const told = await env.DB.prepare("SELECT 1 FROM notices WHERE group_id = ? AND kind = 'here' AND created_at > ? LIMIT 1").bind(g, now() - 86400).first();
      if (await keepNotice(env.DB, { kind: "here", fp: id, group: g, item: id, target: id, actor, text, author }) && !told
        && (await pushAllowed(env.DB, "SELECT COUNT(*) AS n FROM notices WHERE group_id = ?1 AND kind IN ('mention', 'here') AND created_at > ?2", g, now()))
        && (await writerMayBuzz(env.DB, author))) {
        notifyLater(env, url.origin, work, { kind: "mention", title: String(group.name), text: `${actor} wrote to everyone: ${snippet(text)}`,
          hidden: "Wrote to everyone in a group", url: link(id), tag: `here-g${g}-${id}` });
      }
    }
    return json({ ok: true }, 202);
  }
  if (note.kind === "gone") {
    const id = String(note.item ?? "");
    if (!isId(id)) return json({ error: "That didn't work." }, 400);
    const copy = await env.DB.prepare("SELECT content, tally FROM copies WHERE id = ? AND group_id = ?").bind(id, g).first();
    await env.DB.batch([
      env.DB.prepare("DELETE FROM copies WHERE id = ? AND group_id = ?").bind(id, g),
      env.DB.prepare("DELETE FROM notices WHERE item = ? AND group_id = ?").bind(id, g),
    ]);
    const was = copy && JSON.parse(String(copy.content));
    if (note.cancelled === true && was?.event && !was.event.cancelled && myAnswer(copy, me.person) !== "no") {
      const words = eventWords(was.event);
      if (await keepNotice(env.DB, { kind: "cancelled", fp: `gone-${id}`, group: g, item: id, target: id, actor: String(group.name), text: words })
        && await eventsMayBuzz(env.DB, { group: g })) {
        notifyLater(env, url.origin, work, { title: String(group.name), text: `Called off: ${words}`, hidden: "Called off an event you were going to",
          url: `/groups/${g}`, tag: `event-g${g}-${id}` });
      }
    }
    return json({ ok: true }, 202);
  }
  if (note.kind === "closed") return groupClosed(env, url, group, me, note);
  // Something raised with the admins (reports.js), for this site's owner as one of them: quietly in Notifications, and on
  // the phone too if it might be illegal (a few a day from one group at most). What it is, they see on Things to look at.
  // Only if they are one as the group's owner signed it, not on the group's word (its site could say anyone is).
  if (note.kind === "report") {
    if (typeof note.id !== "string" || !/^[A-Za-z0-9_-]{16,64}$/.test(note.id) || !isAdmin(group) || (await signedRole(env, group)) === "member") {
      return json({ ok: true }, 202);
    }
    const illegal = note.illegal === true;
    const at = now();
    // A budget of their own (REPORT_NOTICES a day from a group), outside the one other notices share (notes.js), so
    // neither can crowd out the other; and of those that might be illegal, the phone hears of the first 3 a day,
    // counted in the same statement, so several at once can't all pass.
    const kept = await env.DB.prepare(`INSERT INTO notices (kind, fp, group_id, own, target, actor, text, created_at, item, about)
      SELECT 'report', ?1, ?2, 0, 'reports', ?3, ?4, ?5, 'reports', ?6
      WHERE (SELECT COUNT(*) FROM notices WHERE group_id = ?2 AND kind = 'report' AND created_at > ?5 - 86400) < ?7
      ON CONFLICT (kind, fp) DO NOTHING
      RETURNING id, (SELECT COUNT(*) FROM notices WHERE group_id = ?2 AND kind = 'report' AND about = 'illegal' AND created_at > ?5 - 86400) AS buzzed`)
      .bind(`report-${note.id}`, g, String(group.name), illegal ? "someone thinks something here might be illegal." : "someone has raised something with the admins.",
        at, illegal ? "illegal" : null, REPORT_NOTICES).first();
    if (kept && illegal && Number(kept.buzzed) <= 3) {
      notifyLater(env, url.origin, work, { title: String(group.name), text: "Someone thinks something here might be illegal. Have a look.",
        hidden: "Something to look at", url: `/groups/${g}/reports`, tag: `report-g${g}-${note.id}` });
    }
    return json({ ok: true }, 202);
  }
  if (!["comment", "change", "calloff"].includes(note.kind)) return json({ error: "That didn't work." }, 400);
  const { entry, receipt } = note;
  const item = String(note.item ?? "");
  // One date of a repeating event called off: on that date's own list, where it may be the first entry.
  const date = note.kind === "calloff" && note.date !== undefined ? note.date : null;
  if (date !== null && (typeof date !== "string" || !DATE_RE.test(date))) return json({ error: "That didn't work." }, 400);
  const list = date ? dateList(item, date) : item;
  if (!isId(item) || !Number.isSafeInteger(entry?.n) || entry.n < (date ? 1 : 2) || !Number.isSafeInteger(entry.taken)
    || !isId(entry.fp) || typeof entry.prev !== "string") return json({ error: "That didn't work." }, 400);
  // The group took it at that point: the head worked out again, and signed by the group.
  const state = await identityState(env, host);
  if (!state) return json({ error: "The group's identity couldn't be checked." }, 400);
  const head = await headOf({ host, list, prev: entry.prev, n: entry.n, fp: entry.fp, taken: entry.taken });
  const took = await checkHead(receipt, { hostingKey: state.current.hosting, host, list });
  if (!took || took.n !== entry.n || took.head !== head) return json({ error: "That receipt doesn't check." }, 400);
  const signed = await learnPeople(env, note.people, note, group);
  const got = await checkRecord(entry.sent, { ...lookupsWith(env, note.delegations), at: entry.taken });
  if (!got || got.fp !== entry.fp || got.record.kind !== note.kind || got.record.host !== host || got.record.item !== item
    || (got.record.date ?? null) !== date) {
    return json({ error: "That doesn't check." }, 400);
  }
  const author = got.record.author;
  if (author === me.person) return json({ ok: true }, 202);
  if (note.kind === "comment" && (await isBlocked(env.DB, author))) return json({ ok: true }, 202); // blocks.js
  const actor = await noteActor(env, note, author, signed);
  const photo = note.photo && isId(note.photo.post) && Number.isSafeInteger(note.photo.index) && note.photo.index >= 1 && note.photo.index <= 20 ? note.photo : null;
  const target = photo ? `${photo.post}/photos/${photo.index}` : item;
  if (note.kind === "comment") {
    const mentioned = (got.record.mentions ?? []).includes(me.person);
    const copy = await env.DB.prepare("SELECT author FROM copies WHERE id = ? AND group_id = ?").bind(photo ? photo.post : item, g).first();
    const own = copy && String(copy.author) === me.person ? 1 : 0;
    const there = !mentioned && !own && (await env.DB.prepare(`SELECT 1 FROM sent WHERE item = ? AND kind = 'comment' AND ${TAKEN_SQL} LIMIT 1`).bind(item).first());
    if (!mentioned && !own && !there) return json({ ok: true }, 202);
    const text = got.content?.text ?? "";
    const kept = await keepNotice(env.DB, { kind: mentioned ? "mention" : "comment", fp: entry.fp, group: g, own, item, target, actor, text, author });
    if (kept && mentioned) {
      await tellMention(env, url.origin, work, { group: g, title: String(group.name), actor, text, comment: true, url: link(target), tag: `mention-g${g}-${target}`, author });
    }
    return json({ ok: true }, 202);
  }
  // An event changed by whoever added it, or called off by an admin: the copy here brought up to date, and the owner
  // told, if it moved or is off and they hadn't said no.
  const copy = await env.DB.prepare("SELECT author, content, tally FROM copies WHERE id = ? AND group_id = ?").bind(item, g).first();
  if (!copy) return json({ ok: true }, 202);
  const was = JSON.parse(String(copy.content));
  if (!was.event) return json({ error: "That isn't a change to an event." }, 400);
  // Called off only by whoever added it, the group's owner, or an admin (as the owner's signed roles say: not the owner's
  // own event). Otherwise it isn't applied here, and the next pull, which checks the whole post, settles it.
  if (note.kind === "calloff") {
    const owner = (await identityState(env, String(group.identity)))?.current.owner ?? null;
    const writer = String(copy.author);
    const may = author === writer || author === owner
      || (owner && writer !== owner && (await checkRoles(env, group, String(owner), note.roles, note.delegations)).has(author));
    if (!may) return json({ ok: true }, 202);
  }
  if (date) return dateCalledOff(env, url, work, { group, me, copy, was, item, date, entry, actor });
  if (note.kind === "change" && author !== String(copy.author)) return json({ error: "That isn't theirs to change." }, 400);
  // A repeating one stays one, with its dates called off as they were.
  const event = note.kind === "calloff" ? { ...was.event, cancelled: true } : cleanEvent(got.content?.event, { repeats: Boolean(was.event.rrule) });
  if (!event || Boolean(event.rrule) !== Boolean(was.event.rrule)) return json({ error: "That isn't a change to an event." }, 400);
  const { cancelled_at: _, skipped: __, ...plain } = event;
  void _; void __;
  const cancelled = Boolean(event.cancelled) && !was.event.cancelled;
  const moved = eventChanged(was.event, plain);
  const now_ = { ...was, event: { ...plain, ...(event.cancelled ? { cancelled_at: was.event.cancelled_at ?? entry.taken } : {}),
    ...(plain.rrule && was.event.skipped?.length ? { skipped: was.event.skipped.filter((d) => hasDate(plain, d)) } : {}) },
    ...(note.kind === "change" && typeof got.content.text === "string" ? { text: got.content.text.slice(0, 5000) } : {}) };
  await env.DB.prepare("UPDATE copies SET content = ?, changed_at = ? WHERE id = ? AND group_id = ?").bind(JSON.stringify(now_), entry.taken, item, g).run();
  if ((moved || cancelled) && myAnswer(copy, me.person) !== "no") {
    const kind = cancelled ? "cancelled" : "changed";
    const words = eventWords(now_.event);
    if (await keepNotice(env.DB, { kind, fp: entry.fp, group: g, item, target: item, actor, text: words })
      && await eventsMayBuzz(env.DB, { group: g })) {
      notifyLater(env, url.origin, work, { title: String(group.name), text: `${cancelled ? "Called off" : "Changed"}: ${words}`,
        hidden: cancelled ? "Called off an event you're going to" : "Changed an event you're going to", url: link(item), tag: `event-g${g}-${item}` });
    }
  }
  return json({ ok: true }, 202);
}

/**
 * The group's owner closed it (groups.js): their `close` on its members list, with the group's receipt for
 * it, checked. The group's marked closed here (it goes 30 days after), and the owner told on Notifications.
 */
async function groupClosed(env, url, group, me, note) {
  const host = String(group.identity);
  const { entry, receipt } = note;
  if (!Number.isSafeInteger(entry?.n) || entry.n < 1 || !Number.isSafeInteger(entry.taken) || !isId(entry.fp) || typeof entry.prev !== "string") {
    return json({ error: "That didn't work." }, 400);
  }
  const state = await identityState(env, host);
  if (!state?.current.owner) return json({ error: "The group's identity couldn't be checked." }, 400);
  const head = await headOf({ host, list: host, prev: entry.prev, n: entry.n, fp: entry.fp, taken: entry.taken });
  const took = await checkHead(receipt, { hostingKey: state.current.hosting, host, list: host });
  if (!took || took.n !== entry.n || took.head !== head) return json({ error: "That receipt doesn't check." }, 400);
  const signed = await learnPeople(env, note.people, note, group);
  const got = await checkRecord(entry.sent, { ...lookupsWith(env, note.delegations), at: entry.taken });
  // Only the group's owner closes it.
  if (!got || got.fp !== entry.fp || got.record.kind !== "close" || got.record.host !== host || got.record.item !== host
    || got.record.author !== String(state.current.owner)) return json({ error: "That doesn't check." }, 400);
  const g = Number(group.id);
  const marked = await env.DB.prepare("UPDATE groups SET closed_at = ?, closed_by = ? WHERE id = ? AND (closed_by IS NULL OR closed_by != ?)")
    .bind(entry.taken, entry.fp, g, entry.fp).run();
  if (marked.meta.changes && got.record.author !== me.person) {
    const actor = await noteActor(env, note, got.record.author, signed);
    await keepNotice(env.DB, { kind: "closed", fp: entry.fp, group: g, item: host, target: "", actor, text: String(group.name) });
  }
  return json({ ok: true }, 202);
}

/**
 * One date of a repeating event called off (the note checked by receiveGroupNote): the copy here marks it
 * off, and the owner is told if they'd said they were going that day, or might.
 */
async function dateCalledOff(env, url, work, { group, me, copy, was, item, date, entry, actor }) {
  const g = Number(group.id);
  if (!was.event.rrule || !hasDate(was.event, date)) return json({ error: "That isn't one of its dates." }, 400);
  const skipped = [...new Set([...(was.event.skipped ?? []), date])].sort();
  const tally = JSON.parse(String(copy.tally ?? "null"));
  const mine = tally?.dates?.[date]?.answers?.[me.person]?.answer ?? null;
  if (tally?.dates?.[date]) tally.dates[date].off = { by: recordOf(entry.sent)?.author, at: entry.taken };
  await env.DB.prepare("UPDATE copies SET content = ?, tally = ?, changed_at = ? WHERE id = ? AND group_id = ?")
    .bind(JSON.stringify({ ...was, event: { ...was.event, skipped } }), tally ? JSON.stringify(tally) : null, entry.taken, item, g).run();
  if (mine === "going" || mine === "maybe") {
    const words = eventWords({ ...onDate(was.event, date), rrule: null });
    if (await keepNotice(env.DB, { kind: "cancelled", fp: entry.fp, group: g, item, target: `${item}?date=${date}`, actor, text: words })
      && await eventsMayBuzz(env.DB, { group: g })) {
      notifyLater(env, url.origin, work, { title: String(group.name), text: `Called off: ${words}`, hidden: "Called off a date you were going to",
        url: `/groups/${g}/posts/${item}?date=${date}`, tag: `event-g${g}-${item}-${date}` });
    }
  }
  return json({ ok: true }, 202);
}

/**
 * One date of a repeating event, read from the group and checked: its list (lists.js dateList), under the
 * same rules as the event's (the event's writer and the group's admins may call it off). Returns {answers (as
 * itemkinds.js dateTally counts them, from what's signed), off, seen (where it's up to: null if nobody has answered),
 * mine, problem} or {error}.
 * @returns {Promise<{ error?: string, answers?: Record<string, any>, off?: any, seen?: { n: number, h: string } | null, mine?: string | null, problem?: string | null }>}
 */
export async function groupDate(env, from, group, id, date, admins = new Set()) {
  let data;
  try { data = await ask(env, from, group, `/_p/items/${id}/dates/${date}`); } catch (error) { return { error: busyText(group.name, error) }; }
  const mine = (await env.DB.prepare(`SELECT fp FROM sent WHERE item = ? AND ${TAKEN_SQL} ORDER BY created_at DESC, rowid DESC LIMIT 1`).bind(dateList(id, date)).first())?.fp ?? null;
  if (data?.empty === true) return { answers: {}, off: null, seen: null, mine, problem: null };
  await learnPeople(env, data.people, data, group);
  const state = await identityState(env, String(group.identity));
  if (!state || !state.current.owner) return { error: "The group's identity couldn't be checked." };
  const copy = await env.DB.prepare("SELECT author FROM copies WHERE id = ? AND group_id = ?").bind(id, group.id).first();
  const host = String(group.identity);
  const list = dateList(id, date);
  // An admin who called this date off: the owner's signed `role` the group sends with it.
  const dateAdmins = await checkRoles(env, group, String(state.current.owner), data.roles, data.delegations);
  const entries = Array.isArray(data.entries) ? data.entries : [];
  const from0 = data.checkpoint && (await checkHead(data.checkpoint, { hostingKey: state.current.hosting, host, list }));
  const rules = makeRules({ host, list, owner: copy ? String(copy.author) : "", group: { owner: String(state.current.owner), admin: (p) => admins.has(p) || dateAdmins.has(p) } });
  const result = await checkList({ host, hostingKey: state.current.hosting, list, rules, entries,
    signedHead: data.signedHead, from: from0 ? { n: from0.n, head: from0.head } : null, lookups: lookupsWith(env, data.delegations) });
  const day = dateTally(result.entries.map((e) => ({ e, r: e.record ? { record: e.record, content: e.content } : null })));
  const last = entries.find((e) => e.n === result.upTo);
  return { ...day, seen: last ? { n: last.n, h: last.head } : null, mine, problem: result.problem };
}

/** One of a group's posts this site doesn't keep (an older one, opened by a link): asked for, checked, and kept. */
export async function fetchGroupItem(env, from, group, id, people = []) {
  let data;
  try { data = await ask(env, from, group, `/_p/items?id=${id}`); } catch { return null; }
  await learnPeople(env, data.people, data, group);
  const item = Array.isArray(data.items) ? data.items.find((i) => i?.id === id) : null;
  const kept = item && (await keepCopy(env, { group: Number(group.id), host: String(group.identity), site: String(group.origin), rules: await copyRules(env, group, data) }, item, data.delegations));
  if (kept) await kept.statement.run();
  return kept ? groupCopy(env, group, id, people) : null;
}

/** The albums a group last listed (membership.js refresh), as kept in its row here: a list, checked as it was kept. */
const albumsHere = (group) => JSON.parse(group.albums);

/** The posts a group last said are pinned (membership.js refresh), as kept in its row here: ids, checked as they were kept. */
const pinnedHere = (group) => JSON.parse(group.pinned);

/**
 * A group's pinned posts (`ids`, newest pin first), as pages show them: each from what's kept here, or read from the
 * group and checked (then kept: trim leaves pinned ones), and read again when its photo links run out. One that isn't
 * there, or doesn't check, is left out.
 */
export async function pinnedPosts(env, from, group, ids, people = []) {
  const shown = [];
  for (const id of ids) {
    let item = await groupCopy(env, group, id, people);
    if (!item || linksRunningOut(item)) item = (await fetchGroupItem(env, from, group, id, people)) ?? item;
    if (item) shown.push(item);
  }
  return shown;
}

/**
 * A signed group's events kept here (copies), as pages show them: for its calendar, and (only those that could fall
 * between `span.from` and `span.to`, soonest first) the owner's Events.
 */
export async function groupEvents(env, group, people = [], span = null) {
  const { results } = span
    ? await env.DB.prepare(`SELECT * FROM copies c WHERE group_id = ?3 AND json_extract(content, '$.type') = 'event' AND ${eventMayFall("c")}
      ORDER BY json_extract(content, '$.event.starts_at') LIMIT 500`).bind(span.from, span.to, group.id).all()
    : await env.DB.prepare(`SELECT * FROM copies WHERE group_id = ? AND json_extract(content, '$.type') = 'event'
      ORDER BY created_at DESC LIMIT 500`).bind(group.id).all();
  return groupCopiesShown(env, group, results, people);
}
