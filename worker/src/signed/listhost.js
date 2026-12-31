// The host's side of lists (docs/signed-conversations.md, section 2): taking a record onto an item this
// site hosts, and reading a list back. The rules are lists.js's, the same ones readers check by.
//
// Taking a record: its signatures are checked first, any number at once. Then records for the same list take turns
// (the site's object runs one at a time, so a queue in memory is enough), and each is written with a compare-and-swap:
// the list's head is read, the new entry worked out (its running fingerprint needs code, which a database batch can't
// run part-way), then written in one batch that only goes through if the list is still where it was read. The queue
// stops a crowd of comments retrying each other out; the compare-and-swap is the guarantee if anything else writes
// (a restart, another copy of the code). So two records never get the same number, and none is lost.
import { contentOf, parseRecord, recordOf } from "../../public/static/records.js";
import { fingerprintOf, fromB64url } from "../../public/static/signed.js";
import { makeRules } from "../groupsite/memberrules.js";
import { checkRecord, makeStamp } from "./recordcheck.js";
import { CHECKPOINT, listOf, PAGE, signHead } from "./lists.js";
import { daySecondsNow, LIMITS } from "../base/limits.js";
import { ownWire } from "../owner/owner.js";

const TRIES = 8;
const turns = new Map(); // list -> the last take queued for it

/** Runs `fn` after every take already queued for `list`. */
function inTurn(list, fn) {
  const before = turns.get(list) ?? Promise.resolve();
  const mine = before.then(fn, fn);
  const settled = mine.catch(() => {});
  turns.set(list, settled);
  settled.then(() => { if (turns.get(list) === settled) turns.delete(list); });
  return mine;
}

/** The records in a list's entries, read (the ones that still have theirs, and parse): entries as listEntries gives them. */
export const entryRecords = (entries) => entries.map((e) => recordOf(e.sent)).filter(Boolean);

/** A list's entries, in order, from its pages (`after`: only those after that number). */
export async function listEntries(db, list, after = 0) {
  const { results } = await db.prepare("SELECT entries FROM list_pages WHERE list = ? AND page >= ? ORDER BY page")
    .bind(list, Math.floor(after / PAGE)).all();
  return results.flatMap((r) => JSON.parse(String(r.entries))).filter((e) => e.n > after);
}

/**
 * The rules as they stand after a list's entries (this site's own, already checked: their records are only parsed),
 * and those entries. The rules are memberrules.js makeRules's; `group`: on a group's site, for a post's.
 */
export async function rulesFor(db, list, owner, host, group = null) {
  const rules = makeRules({ host, list, owner, group });
  return { rules, entries: await replay(db, rules) };
}

/** `rules` (fresh, for the list they're for) taken through that list's entries as stored; the entries. */
export async function replay(db, rules) {
  const entries = await listEntries(db, rules.list);
  for (const e of entries) {
    const record = recordOf(e.sent);
    const content = record && rules.readsContent && e.sent.content ? await contentOf(record, e.sent.content, e.sent.salt) : undefined;
    await rules.add({ fp: e.fp, taken: e.taken, record, byHost: Boolean(e.by_host), head: e.head, content });
  }
  return entries;
}

// Records that never count towards a writer's daily cap: taking back what's theirs, and an admin's clear-up (removing,
// calling off), which mustn't stop half way.
const UNCOUNTED = new Set(["delete", "leave", "remove", "calloff"]);

/**
 * Whether `author` has already left LIMITS.records records here in the last day, across every post (on top of
 * 20 an item), so `kind` is refused. One count from the `authored` index, which has the writer and when. A
 * group's members list (`members`: joins, approvals, roles) isn't counted: letting people in mustn't use up posting.
 * @param {D1Database} db @param {string} author @param {string} kind @param {string} [members]
 */
export async function overDailyRecords(db, author, kind, members = "") {
  if (UNCOUNTED.has(kind)) return false;
  const row = await db.prepare("SELECT COUNT(*) AS n FROM authored WHERE author = ? AND taken > ? AND list != ?")
    .bind(author, Math.floor(Date.now() / 1000) - daySecondsNow(), members).first();
  return Number(row?.n ?? 0) >= LIMITS.records;
}
export const DAILY_RECORDS_SAID = "That's a lot for one day here. Try again tomorrow.";
const COMMENTS_OFF_SAID = "Comments are turned off on this post.";
/**
 * Takes a record (`sent`: {record, sig, content?, salt?}) onto the list it belongs to, as host `host` ({person, privateKey}:
 * the site's identity and hosting key), at `taken` (now). `lookups` find writers' identities and browser keys
 * (recordcheck.js). A record for one date of a repeating event (lists.js dateList) starts that date's list if it's the first:
 * `owner` is then the event's writer (the caller has checked the event is here, and has that date). Returns {entry,
 * receipt} or {refused: why}.
 */
export async function takeRecord(db, { sent, host, lookups, taken = Math.floor(Date.now() / 1000), group = null, owner = null }) {
  // The site's own owner's record, from their browser here: stamped as it's taken, as this site stamps what it passes
  // on to other sites (hostingkey.js stampOwnRecord; recordcheck.js). Nothing else here is ever by them.
  if (sent?.stamp === undefined && host.privateKey && typeof sent?.record === "string") {
    const bytes = fromB64url(sent.record);
    if (bytes && parseRecord(bytes)?.author === host.person) sent = { ...sent, stamp: await makeStamp(host.privateKey, await fingerprintOf("record", bytes), taken) };
  }
  const got = await checkRecord(sent, { ...lookups, at: taken });
  if (!got) return { refused: "That didn't check." };
  if (got.record.host !== host.person) return { refused: "That belongs somewhere else." };
  // (Only records carried over from unsigned posts said they were written earlier: lists keep those, but none is taken now.)
  if (got.record.before !== undefined) return { refused: "A record can't say it was written earlier." };
  // Comments turned off on it (docs/safety-plan.md 3.1): none from anyone but its writer, who may still have the last
  // word. Edits and deletes of what's there, and votes and answers, carry on.
  if (got.record.kind === "comment") {
    const row = await db.prepare("SELECT author, comments_off_at FROM items WHERE id = ?").bind(got.record.item).first();
    if (row?.comments_off_at !== null && row?.comments_off_at !== undefined && got.record.author !== String(row.author)) {
      return { refused: COMMENTS_OFF_SAID };
    }
  }
  const list = listOf(got.record, got.fp);
  return inTurn(list, () => take(db, got, { sent, host, taken, list, group, dateOwner: got.record.date ? owner : null }));
}

const pageOf = (n) => Math.floor((n - 1) / PAGE);

/** SQL that holds only while the list is still where it was read (entry `n`, running fingerprint `head`); its three values are `here.binds`. */
const stillAt = (list, n, head) => ({
  sql: `(SELECT n FROM lists WHERE id = ?) = ${n} AND (SELECT head FROM lists WHERE id = ?) = ?`,
  binds: [list, list, head],
});

/** One page of a list's entries written, only if the list is still where it was read. */
const writePage = (db, list, page, entries, here) => db.prepare(`INSERT INTO list_pages (list, page, entries) SELECT ?, ?, ? WHERE ${here.sql}
  ON CONFLICT(list, page) DO UPDATE SET entries = excluded.entries`).bind(list, page, JSON.stringify(entries), ...here.binds);

/**
 * Its owner deleting the whole item (or, in a group, an admin removing it): everything on it goes, for good; the list's
 * row stays as a tombstone. The first statement says whether this one won.
 */
const wholeItemGone = (db, list, { n, head, row, taken }, here) => [
  db.prepare("UPDATE lists SET n = ?, head = ?, deleted_at = ? WHERE id = ? AND n = ?").bind(n, head, taken, list, Number(row.n)),
  db.prepare(`DELETE FROM list_pages WHERE list = ? AND ${here.sql}`).bind(list, ...here.binds),
  db.prepare(`DELETE FROM checkpoints WHERE list = ? AND ${here.sql}`).bind(list, ...here.binds),
  db.prepare(`DELETE FROM authored WHERE list = ? AND ${here.sql}`).bind(list, ...here.binds),
];

/**
 * A delete or removal (`got`, entry `n`) of a record on this list: the record it names keeps only its fingerprint, from
 * now on, everywhere this site sends it, keeping which entry emptied it (`by`, `by_n`) so its writer's site, asking what
 * became of it, is shown the signed delete or removal from the same row (sentchecks.js). `target`: its entry. Returns the
 * new entries of the page being written (`pageEntries`: changed if the target is on it) and the statements for the rest.
 */
function emptiedTarget(db, list, { got, n, target, entries, page, pageEntries }, here) {
  const targetPage = pageOf(target.n);
  const empty = (some) => some.map((e) => (e.fp === target.fp ? { n: e.n, fp: e.fp, taken: e.taken, head: e.head, by: got.fp, by_n: n } : e));
  const statements = [
    // Nothing kept says whose it was (decision 7): only where it was, for its writer's check.
    db.prepare(`UPDATE authored SET author = NULL WHERE fp = ? AND ${here.sql}`).bind(target.fp, ...here.binds),
    // …and its words go from Notifications too, as from the conversation (security review 2026-11 L16).
    db.prepare("UPDATE notices SET text = NULL WHERE fp = ? AND text IS NOT NULL").bind(target.fp),
  ];
  if (targetPage === page) return { pageEntries: empty(pageEntries), statements };
  const onThatPage = entries.filter((e) => pageOf(e.n) === targetPage);
  statements.unshift(db.prepare(`UPDATE list_pages SET entries = ? WHERE list = ? AND page = ? AND ${here.sql}`)
    .bind(JSON.stringify(empty(onThatPage)), list, targetPage, ...here.binds));
  return { pageEntries, statements };
}

async function take(db, got, { sent, host, taken, list, group, dateOwner }) {
  const { record } = got;
  const ends = record.kind === "delete" || record.kind === "remove";
  for (let attempt = 0; attempt < TRIES; attempt++) {
    const row = await db.prepare("SELECT owner, n, head, deleted_at FROM lists WHERE id = ?").bind(list).first();
    if (row?.deleted_at) return { refused: "That's been deleted." };
    // An item starts its list (one that's there already is a duplicate); a record for one date of a repeating event
    // starts that date's; nothing else can start one.
    if (record.kind === "item" && row) return { refused: "duplicate" };
    if (record.kind !== "item" && !row && !dateOwner) return { refused: "That isn't here." };
    const owner = row ? String(row.owner) : dateOwner ?? record.author;
    const { rules, entries } = row ? await rulesFor(db, list, owner, host.person, group) : { rules: makeRules({ host: host.person, list, owner, group }), entries: [] };
    const why = rules.refuse(got, taken);
    if (why) return { refused: why };
    const head = await rules.add({ fp: got.fp, taken, record, byHost: got.byHost, content: got.content });
    const n = rules.n;
    const entry = { n, fp: got.fp, taken, head, sent, ...(got.byHost ? { by_host: 1 } : {}) };
    // Everything is written only if the list is still where it was read: the first statement says whether this one won.
    const here = stillAt(list, n, head);
    if (ends && record.about === list) {
      const [won] = await db.batch(wholeItemGone(db, list, { n, head, row, taken }, here));
      if (won.meta.changes !== 1) continue;
      // Its words, and any comments' on it, out of Notifications too (security review 2026-11 L16).
      await db.prepare("UPDATE notices SET text = NULL WHERE item = ? AND text IS NOT NULL").bind(list).run();
      return { entry: { n, fp: got.fp, taken, head }, deleted: true, removed: record.kind === "remove" };
    }
    const page = pageOf(n);
    let pageEntries = [...entries.filter((e) => pageOf(e.n) === page), entry];
    const more = [];
    // Not on a group's members list (its id is the host's own), where removing someone is about their `join`, which
    // stays: without it nobody could check the list (who was let in, or removed) again.
    const target = ends && list !== host.person ? entries.find((e) => e.fp === record.about) : null;
    if (target) {
      const emptied = emptiedTarget(db, list, { got, n, target, entries, page, pageEntries }, here);
      pageEntries = emptied.pageEntries;
      more.push(...emptied.statements);
    }
    // Indexed by fingerprint and writer (sentchecks.js): not the owner's own records on their own site.
    if (record.author !== host.person) {
      more.push(db.prepare(`INSERT OR IGNORE INTO authored (fp, author, list, n, taken) SELECT ?, ?, ?, ?, ? WHERE ${here.sql}`)
        .bind(got.fp, record.author, list, n, taken, ...here.binds));
    }
    const receipt = await signHead(host.privateKey, { host: host.person, list, n, head });
    if (n % CHECKPOINT === 0) {
      more.push(db.prepare(`INSERT OR IGNORE INTO checkpoints (list, n, signed) SELECT ?, ?, ? WHERE ${here.sql}`)
        .bind(list, n, JSON.stringify(receipt), ...here.binds));
    }
    const [won] = await db.batch([
      row ? db.prepare("UPDATE lists SET n = ?, head = ? WHERE id = ? AND n = ?").bind(n, head, list, Number(row.n))
        : db.prepare("INSERT OR IGNORE INTO lists (id, owner, n, head, created_at) VALUES (?, ?, ?, ?, ?)").bind(list, owner, n, head, taken),
      writePage(db, list, page, pageEntries, here),
      ...more,
    ]);
    if (won.meta.changes === 1) return { entry, receipt };
  }
  return { refused: "This is busy. Try again." };
}

/**
 * A list as readers fetch it: its entries after `after` (all of them by default), and the host's signature on its
 * end now. A reader with nothing checked yet (`after` 0) of a list longer than CHECKPOINT starts from the newest
 * checkpoint: `checkpoint` is its signed head, and the entries run on from there; unless it's `whole`, a group's
 * members list, which can only be checked from its start (who's in follows from every join and approval). null if this site doesn't host it;
 * {deleted: true} if its owner deleted it.
 */
export async function readList(db, list, { host, after = 0, whole = false }) {
  const row = await db.prepare("SELECT owner, n, head, deleted_at FROM lists WHERE id = ?").bind(list).first();
  if (!row) return null;
  if (row.deleted_at) return { deleted: true };
  let checkpoint = null;
  if (after === 0 && !whole && Number(row.n) > CHECKPOINT) {
    const cp = await db.prepare("SELECT n, signed FROM checkpoints WHERE list = ? ORDER BY n DESC LIMIT 1").bind(list).first();
    if (cp) { checkpoint = JSON.parse(String(cp.signed)); after = Number(cp.n); }
  }
  const entries = await listEntries(db, list, after);
  return { owner: String(row.owner), entries, checkpoint,
    signedHead: await signHead(host.privateKey, { host: host.person, list, n: Number(row.n), head: String(row.head) }) };
}

/**
 * Deletes a list this site hosts along with the item it belongs to: a photo in a post its owner deleted (items.js),
 * whose delete covers it. Everything on it goes; its row stays as a tombstone, as a delete leaves one.
 */
export async function tombstone(db, list, at = Math.floor(Date.now() / 1000)) {
  await db.batch([
    db.prepare("UPDATE lists SET deleted_at = ? WHERE id = ? AND deleted_at IS NULL").bind(at, list),
    db.prepare("DELETE FROM list_pages WHERE list = ?").bind(list),
    db.prepare("DELETE FROM checkpoints WHERE list = ?").bind(list),
    db.prepare("DELETE FROM authored WHERE list = ?").bind(list),
  ]);
}

/**
 * Deletes the lists of a repeating event's dates (lists.js dateList) along with the event: everything on them goes, and
 * their rows stay as tombstones. By range ("<item>/" up to "<item>0": "/" comes just before "0"), not LIKE, whose "_"
 * would match any character in an id.
 */
export async function tombstoneDates(db, item, at = Math.floor(Date.now() / 1000)) {
  const [lo, hi] = [`${item}/`, `${item}0`];
  await db.batch([
    db.prepare("UPDATE lists SET deleted_at = ? WHERE id > ? AND id < ? AND deleted_at IS NULL").bind(at, lo, hi),
    db.prepare("DELETE FROM list_pages WHERE list > ? AND list < ?").bind(lo, hi),
    db.prepare("DELETE FROM checkpoints WHERE list > ? AND list < ?").bind(lo, hi),
    db.prepare("DELETE FROM authored WHERE list > ? AND list < ?").bind(lo, hi),
  ]);
}

// ---- A page of posts changed since a reader last asked (GET /_p/items?since), by a person's site or a group's ------

/**
 * Deletions since, as read (oldest first, one more than a page, each {id, at}), cut to a page: the ids sent, and, if
 * there were more than a page, the time of the last one sent (`goneCut`), else null.
 * @param {Record<string, any>[]} deleted each with `id` and `at` @param {number} page
 */
export function gonePage(deleted, page) {
  return { gone: deleted.slice(0, page).map((g) => String(g.id)), goneCut: deleted.length > page ? Number(deleted[page - 1].at) : null };
}

/**
 * `until`: where the reader's next ask starts (its next `since`), after a page of posts changed since `since` (`rows`,
 * oldest change first, each with `changed_at`; `more`: there were more than a page) and deletions (`goneCut`: gonePage's).
 * Up to the last change sent, but never this second (`at`, now): something changing later this second would otherwise
 * be missed, as times are to the second, so the next ask covers this second again (taking a copy twice is harmless).
 * Cut short by deletions: up to just before the last second of them sent, with every post changed by then sent too. A
 * second with more deletions than a page, if there ever were one, is moved past, not asked for again. Pure.
 * @param {{ since: number, rows: Record<string, any>[], more: boolean, goneCut: number | null, at: number }} page rows each with `changed_at`
 */
export function pageEnd({ since, rows, more, goneCut, at }) {
  let until = more ? Number(rows.at(-1)?.changed_at) : Math.min(Number(rows.at(-1)?.changed_at ?? since), Math.max(since, at - 1));
  if (goneCut !== null) {
    const goneDone = goneCut - 1 > since ? goneCut - 1 : goneCut;
    until = more ? Math.min(until, goneDone) : goneDone;
  }
  return until;
}

// ---- What a reader needs to check what's sent: the identities and delegations behind it --------------------------
// Sent with posts, lists and notes, by a person's site and a group's alike: read from this site's own tables (the
// owner's, and those it has learnt from others).

/** The browser key a signed record (`sent`) says signed it. */
export const signingKeyOf = (sent) => recordOf(sent)?.key;

/** The delegations behind records signed with `keys` (browser keys): the owner's own, or ones friends' sites sent. */
export async function delegationsFor(db, keys) {
  const list = [...new Set(keys)];
  if (!list.length) return {};
  const json = JSON.stringify(list);
  const [own, known] = await db.batch([
    db.prepare("SELECT key, bytes, proof FROM delegations WHERE key IN (SELECT value FROM json_each(?))").bind(json),
    db.prepare("SELECT key, bytes, proof FROM known_delegations WHERE key IN (SELECT value FROM json_each(?))").bind(json),
  ]);
  // The owner's own last, so they're what's sent for the owner's keys.
  return Object.fromEntries([...known.results, ...own.results].map((r) => [String(r.key), { bytes: String(r.bytes), proof: JSON.parse(String(r.proof)) }]));
}

/**
 * Those of `keys` (delegations) and `people` (identities and profiles) that this site learnt, or saw change, after
 * `since` (its own clock): all a reader who asked before can be missing, found by when, not by listing every one (a
 * list of keys is read row by row: the scale run's group of 1,000 read about 2 million rows a day so). A little before
 * `since` too, as times are to the second. A reader missing an older one asks for it (POST /_p/people).
 * @param {D1Database} db @param {string[]} keys @param {string[]} people @param {number} since
 */
export async function learntSince(db, keys, people, since) {
  const [wantKeys, wantPeople] = [new Set(keys), new Set(people)];
  const from = since - 60;
  const [[own, known, identities], self] = await Promise.all([/** @type {Promise<D1Result<any>[]>} */ (db.batch([
    db.prepare("SELECT key, bytes, proof FROM delegations WHERE created_at > ?").bind(from),
    db.prepare("SELECT key, bytes, proof FROM known_delegations WHERE learnt_at > ?").bind(from),
    db.prepare("SELECT person, chain, profile FROM identities WHERE updated_at > ?").bind(from),
  ])), ownWire(db)]);
  const delegations = Object.fromEntries([...known.results, ...own.results].filter((r) => wantKeys.has(String(r.key)))
    .map((r) => [String(r.key), { bytes: String(r.bytes), proof: JSON.parse(String(r.proof)) }]));
  const out = {};
  for (const r of identities.results) {
    if (!wantPeople.has(String(r.person))) continue;
    out[String(r.person)] = { chain: JSON.parse(String(r.chain)), ...(r.profile ? { profile: JSON.parse(String(r.profile)) } : {}) };
  }
  if (self && wantPeople.has(self.person)) out[self.person] = { chain: self.chain, ...(self.profile ? { profile: self.profile } : {}) };
  return { delegations, people: out };
}

/** Identity chains and signed profiles of `people`: the owner's own, and those this site knows. */
export async function peopleFor(db, people) {
  const out = {};
  const own = await ownWire(db);
  const others = people.filter((p) => p !== own?.person);
  const { results } = others.length ? await db.prepare("SELECT person, chain, profile FROM identities WHERE person IN (SELECT value FROM json_each(?))")
    .bind(JSON.stringify(others)).all() : { results: [] };
  if (own && people.includes(own.person)) out[own.person] = { chain: own.chain, ...(own.profile ? { profile: own.profile } : {}) };
  for (const r of results) {
    out[String(r.person)] = { chain: JSON.parse(String(r.chain)), ...(r.profile ? { profile: JSON.parse(String(r.profile)) } : {}) };
  }
  return out;
}
