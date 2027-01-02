// An item as its list says it is (docs/signed-conversations.md): a record read from a list's entry, an item's row
// worked out again from its list (after every record taken here, and for every row a move brings), one date of a
// repeating event, and its comments as pages show them. Used for the owner's own items (items.js), and the same rules
// for a group's (groupposts.js), friends' copies and moves.
import { listEntries } from "../signed/listhost.js";
import { parseRecord, writtenAt, recordOf } from "../../public/static/records.js";
import { decode, fromB64url } from "../../public/static/signed.js";
import { EDIT_SECONDS } from "../base/limits.js";
import { now } from "../base/util.js";
import { dateTally, workOut } from "./itemkinds.js";
import { dateList } from "../signed/lists.js";

/** A record as stored in an entry ({sent}), read: {record, content} (content undefined once it's gone). */
export function readEntry(e) {
  if (!e.sent) return null;
  const record = recordOf(e.sent);
  const content = e.sent.content ? decode(fromB64url(e.sent.content)) : undefined;
  return record && { record, content };
}

/** A record as a writer's site sends it ({record, content}: base64url), read: {bytes, record, content}, or null. */
export const sentRecord = (sent) => {
  const bytes = typeof sent?.record === "string" ? fromB64url(sent.record) : null;
  return bytes && { bytes, record: parseRecord(bytes), content: sent.content ? decode(fromB64url(sent.content)) : undefined };
};

/** A record's words, as text whatever was signed: a friend's or group's site may take what this one refuses (notWords). */
const wordsIn = (content) => (typeof content?.text === "string" ? content.text : "");

/** Who a record mentions as pages show them: its content's {name, person}, for those its signed list names. */
export const shownMentions = (record, content) => (Array.isArray(content?.mentions) ? content.mentions : [])
  .filter((m) => typeof m?.name === "string" && (record?.mentions ?? []).includes(m.person)).slice(0, 10)
  .map((m) => ({ name: m.name.slice(0, 100), person: m.person }));

/** Works an item's row out again from its list: its words now, what they were, its comments, and who else has written. */
export async function refreshItem(db, id) {
  const row = await db.prepare("SELECT author, content, audience, tally FROM items WHERE id = ?").bind(id).first();
  if (!row) return;
  const entries = await listEntries(db, id);
  // A poll's votes, an event's details as last changed and its guests' answers (itemkinds.js).
  const guests = row.audience === "invited"
    ? (await db.prepare("SELECT person FROM item_guests WHERE item = ?").bind(id).all()).results.map((r) => String(r.person)) : null;
  const w = itemFromList(id, row, entries, guests);
  // A repeating event's dates are worked out from their own lists (refreshDate): kept as they are.
  const dates = row.tally ? JSON.parse(String(row.tally)).dates : null;
  const tally = dates && w.tally ? JSON.stringify({ ...JSON.parse(w.tally), dates }) : w.tally;
  await db.prepare(`UPDATE items SET content = ?, earlier = ?, edited_at = ?, comments = ?, others = ?, author_last = ?, changed_at = ?,
    version = ?, tally = ? WHERE id = ?`)
    .bind(w.content, w.earlier, w.edited_at, w.comments, w.others, w.author_last, now(), w.version, tally, id).run();
}

/**
 * Works one date of a repeating event out again from its own list (lists.js dateList), into the event's
 * `tally.dates`: that date's answers, whether it's called off and by whom, and where its list is up to (for members to
 * sign an answer to it). The event counts as changed, so members' sites ask for it again.
 */
export async function refreshDate(db, id, date) {
  const list = dateList(id, date);
  const [row, head] = await Promise.all([db.prepare("SELECT tally FROM items WHERE id = ?").bind(id).first(),
    db.prepare("SELECT n, head FROM lists WHERE id = ?").bind(list).first()]);
  if (!row || !head) return;
  const day = dateTally((await listEntries(db, list)).map((e) => ({ e, r: readEntry(e) })));
  const tally = JSON.parse(String(row.tally ?? "null")) ?? { answers: {} };
  tally.dates = { ...tally.dates, [date]: { ...day, list: { n: Number(head.n), head: String(head.head) } } };
  await db.prepare("UPDATE items SET tally = ?, changed_at = ? WHERE id = ?").bind(JSON.stringify(tally), now(), id).run();
}

/** A post's photos, as a list of things that could be one. @param {any} content @returns {any[]} */
export const photosIn = (content) => (Array.isArray(content?.photos) ? content.photos.filter((p) => p && typeof p === "object" && !Array.isArray(p)) : []);

/**
 * An item's row as its list says it should be (refreshItem; and a site taking a move, which works every row out again
 * rather than trust the download): {content, earlier, edited_at, comments, others, author_last, version, tally}, as
 * stored. `row`: its author, its content as stored (used only if its first record is gone), and its audience.
 */
export function itemFromList(id, row, entries, guests) {
  const author = String(row.author);
  const read = entries.map((e) => ({ e, r: readEntry(e) }));
  const worked = workOut(read, { id, author, guests });
  const tally = worked.tally && { ...worked.tally, ...(worked.movedAt ? { moved_at: worked.movedAt } : {}) };
  // (A diary entry has no words beside its locked ones, and can't be edited: its content is as it was sent.)
  let content = read[0]?.r ? (worked.content?.sealed ? worked.content : { ...worked.content, text: wordsIn(read[0].r.content) })
    : JSON.parse(String(row.content));
  // Only ever a list of photos, whatever was signed: one thing that isn't would stop every page it's on.
  if (content.photos !== undefined) content = { ...content, photos: photosIn(content) };
  const earlier = [];
  let editedAt = null;
  let others = 0;
  let authorLast = id;
  for (const { e, r } of read.slice(1)) {
    // A record gone (deleted or removed) isn't anyone's any more, as lists.js's edit rule has it: it doesn't hold the
    // post's words in place.
    if (!r) continue;
    if (r.record.author !== author) others++;
    else if (!e.by_host) authorLast = e.fp;
    if (r.record.kind === "edit" && r.record.about === id && r.record.author === author) {
      earlier.push({ text: content.text, replaced_at: e.taken });
      content = { ...content, text: r.content?.text === undefined ? content.text : wordsIn(r.content) };
      editedAt = e.taken;
    }
    // An event's words change with its details (the owner's change), at any time.
    if (r.record.kind === "change" && r.record.author === author && typeof r.content?.text === "string" && content.type === "event"
      && r.content.text !== content.text) {
      earlier.push({ text: content.text, replaced_at: e.taken });
      content = { ...content, text: r.content.text };
      editedAt = e.taken;
    }
    // The owner's change to what isn't words: which photos a post has (one deleted from it).
    if (r.record.kind === "change" && r.record.author === author && Array.isArray(r.content?.photos)) {
      const left = new Set(photosIn(r.content).map((p) => p.item));
      content = { ...content, photos: photosIn(content).filter((p) => left.has(p.item)) };
    }
  }
  const comments = thread(read.map(({ e, r }) => ({ ...e, r })), { item: id }).filter((c) => c.state === "ok").length;
  if (content.type === "event") content = { ...content, event: worked.content.event };
  return { content: JSON.stringify(content), earlier: earlier.length ? JSON.stringify(earlier) : null, edited_at: editedAt, comments,
    others, author_last: authorLast, version: worked.version ?? null, tally: tally ? JSON.stringify(tally) : null };
}

/**
 * An item's comments as pages show them, from its list's entries (each with `r`, its record read): in order, each
 * with its words now (and what they were), or a marker: "deleted" (by whoever wrote it), "removed" (by the post's
 * owner or this site). Edits and deletes aren't comments: they change one.
 */
export function thread(entries, { item }) {
  const comments = [];
  const byFp = new Map();
  for (const e of entries) {
    const r = e.r;
    // One whose signature doesn't check (a friend's site showed something its writer didn't sign): hidden, saying so.
    if (e.failed) { comments.push({ fp: e.fp, n: e.n, state: "failed", taken: e.taken }); continue; }
    if (!r) {
      // Gone: a comment whose words were thrown away. What became of it is said by a delete or removal after it.
      const c = { fp: e.fp, n: e.n, state: "gone", taken: e.taken };
      byFp.set(e.fp, c);
      if (e.n > 1) comments.push(c);
      continue;
    }
    const { record, content } = r;
    if (record.kind === "comment") {
      // Its time: when first written, for one carried over from an unsigned post (records.js `before`), else when taken.
      const c = { fp: e.fp, n: e.n, author: record.author, text: wordsIn(content), taken: writtenAt(record, e.taken), state: "ok", earlier: [], edited_at: null, mentions: shownMentions(record, content) };
      byFp.set(e.fp, c);
      comments.push(c);
    } else if (record.kind === "edit" && record.about !== item) {
      const c = byFp.get(record.about);
      if (c && c.state === "ok" && c.author === record.author) {
        c.earlier.push({ text: c.text, replaced_at: e.taken });
        c.text = content?.text === undefined ? c.text : wordsIn(content);
        c.edited_at = e.taken;
      }
    } else if (record.kind === "delete" || record.kind === "remove") {
      const c = byFp.get(record.about);
      if (c) { c.state = record.kind === "delete" ? "deleted" : "removed"; c.removedBy = record.author; c.text = ""; c.earlier = []; }
    }
  }
  // A comment that's gone with nothing signed saying why: left out. (Never happens here; a host's own pages say so anyway.)
  for (const c of comments) if (c.state === "gone") c.state = "left-out";
  // Whether each can still be changed: by its writer, within 15 minutes, and while nobody else has written after it
  // (what's been deleted since isn't anyone's: lists.js's edit rule, which the site holds it to).
  for (const c of comments) {
    if (c.state !== "ok") continue;
    const later = entries.some((e) => e.n > c.n && e.r && e.r.record.author !== c.author);
    c.editable = now() - c.taken < EDIT_SECONDS && !later;
  }
  return comments;
}
