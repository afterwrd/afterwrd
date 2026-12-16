// The notes a group's site sends about its posts (outbox.js sends them): to whom (those who wrote or commented on a
// post, those going to an event, or every member), and what each member's copy says (groupNoteFor: the same note for
// everyone, with what each needs to check it). groupposts.js queues them as it takes posts and records.
import { delegationsFor, itemForCaller, peopleFor, signingKeyOf } from "../friends/friendhost.js";
import { groupOwner, groupSelf, membersAmong } from "./groupmembers.js";
import { listEntries } from "../signed/listhost.js";
import { dateOver } from "../posts/items.js";
import { parseListId, signHead } from "../signed/lists.js";
import { outbox } from "../base/objects.js";
import { recordOf } from "../../public/static/records.js";
import { now } from "../base/util.js";
import { hostOf, memberItem } from "./grouphost.js";

/**
 * Those going to an event, or who might (from its tally as stored). For a repeating one, to `date`, or (with
 * none) to any of its dates still to come.
 */
export function answering(tally, event = null, date = null) {
  const t = JSON.parse(String(tally ?? "{}")) ?? {};
  const coming = (answers) => Object.entries(answers ?? {}).filter(([, a]) => a?.answer === "going" || a?.answer === "maybe").map(([p]) => p);
  if (!event?.rrule) return coming(t.answers);
  const at = now();
  const dates = Object.entries(t.dates ?? {}).filter(([d, x]) => (date ? d === date : !x?.off && dateOver(event, d) > at));
  return [...new Set(dates.flatMap(([, x]) => coming(x?.answers)))];
}

/** Queues a note to members by who they are (`people`, person ids), apart from `except`. */
export async function queueToPeople(env, origin, { kind, item, fp = null, people, except }) {
  const wanted = [...new Set(people)].filter((p) => p !== except);
  if (!wanted.length) return;
  const results = await membersAmong(env.DB, wanted, "id");
  if (results.length) await outbox(env).sendNote({ origin, kind, item, fp, recipients: results.map((r) => Number(r.id)) });
}

/**
 * A comment on a post (or a photo in one): its writer, those who've commented there, and those it mentions are told,
 * apart from whoever wrote it.
 */
export async function queueComment(env, origin, id, item, record, fp) {
  const people = new Set(record.mentions ?? []);
  // The post's writer: a photo's is the post's.
  people.add(String(item.author));
  for (const e of await listEntries(env.DB, id)) {
    const r = recordOf(e.sent);
    if (r?.kind === "comment") people.add(r.author);
  }
  await queueToPeople(env, origin, { kind: "comment", item: id, fp, people: [...people], except: record.author });
}

/**
 * Names for `people` as this group's members list has them (the name each signed into their join, or the owner's), for
 * members' sites that have no signed name or friend's name for someone (groupcopies.js).
 */
async function namesInGroup(env, people, host) {
  const results = await membersAmong(env.DB, people, "identity, name");
  const own = await groupOwner(env.DB);
  const out = Object.fromEntries(results.map((r) => [String(r.identity), String(r.name)]));
  if (host && own && people.includes(host.owner)) out[host.owner] = String(own.name);
  return out;
}

/**
 * A note (an Outbox row: {kind, item, fp}) as member `member` is sent it, or null if what it's about has gone meanwhile.
 * "item" and "here": a new post (with this member's photo links); "comment", "change", "calloff": a record on one, with
 * its place in the list and the group's receipt; "gone", "gone-off": a post deleted or removed.
 */
export async function groupNoteFor(env, note, member, shared = new Map()) {
  const db = env.DB;
  if (note.kind === "gone" || note.kind === "gone-off") return { v: 2, kind: "gone", item: note.item, cancelled: note.kind === "gone-off" };
  // Something raised with the admins (reports.js): to the owner and admins, saying only that, and whether it might be
  // illegal. What it is, and who raised it, they see on the group's Things to look at.
  if (note.kind === "report") {
    const row = await db.prepare("SELECT reason, handled_at FROM reports WHERE id = ?").bind(note.fp).first();
    return row && !row.handled_at ? { v: 2, kind: "report", id: note.fp, illegal: row.reason === "illegal" } : null;
  }
  // What's the same for every member, worked out once a run (shared: the Outbox's, as notes.js noteFor's).
  const once = (part, work) => {
    const key = `${note.id ?? note.item}\n${part}`;
    if (!shared.has(key)) shared.set(key, work());
    return shared.get(key);
  };
  // The group as host (its chain is checked, so it's read once a run, not for each note): it names the owner.
  const host = () => {
    if (!shared.has("\nhost")) shared.set("\nhost", hostOf(env));
    return shared.get("\nhost");
  };
  if (note.kind === "item" || note.kind === "here") {
    const base = await once("item", async () => {
      const row = await db.prepare(`SELECT i.*, l.n AS list_n, l.head AS list_head FROM items i JOIN lists l ON l.id = i.id
        WHERE i.id = ? AND i.type = 'post' AND l.deleted_at IS NULL`).bind(note.item).first();
      if (!row) return null;
      const entries = await listEntries(db, note.item);
      const sample = await memberItem(env, String(note.origin), row, member, entries);
      return { row, entries, records: sample.records, delegations: await delegationsFor(db, [signingKeyOf(sample.sent)]),
        people: await peopleFor(db, [String(row.author)]), names: await namesInGroup(env, [String(row.author)], await host()) };
    });
    if (!base) return null;
    // Only the photo links are each member's.
    const item = { ...(await itemForCaller(env, String(note.origin), base.row, Number(member.id), base.entries)), records: base.records };
    return { v: 2, kind: "item", item, here: note.kind === "here", delegations: base.delegations, people: base.people, names: base.names };
  }
  return once("body", async () => sameForMembers(env, note, await host()));
}

/** A note's body that's the same for every member it goes to: a comment, a change, an answer, the group closing. */
async function sameForMembers(env, note, host) {
  const db = env.DB;
  // The owner closed the group: their `close` on the members list, with the group's receipt for it.
  if (note.kind === "closed") {
    const self = await groupSelf(env);
    const entries = self ? await listEntries(db, self.list) : [];
    const at = entries.findIndex((e) => e.fp === note.fp);
    const entry = entries[at];
    if (!entry?.sent) return null;
    const record = recordOf(entry.sent);
    return { v: 2, kind: "closed", item: self.list,
      entry: { n: entry.n, fp: entry.fp, taken: entry.taken, prev: at > 0 ? entries[at - 1].head : "", sent: entry.sent },
      receipt: await signHead(self.privateKey, { host: self.person, list: self.list, n: entry.n, head: entry.head }),
      delegations: await delegationsFor(db, [record.key]), people: await peopleFor(db, [record.author]) };
  }
  const self = await groupSelf(env);
  // The record's list: the post's (or photo's), or one date's of a repeating event.
  const where = parseListId(note.item);
  if (!self || !where) return null;
  const entries = await listEntries(db, note.item);
  const at = entries.findIndex((e) => e.fp === note.fp);
  const entry = entries[at];
  if (!entry?.sent) return null; // deleted since
  const record = recordOf(entry.sent);
  const receipt = await signHead(self.privateKey, { host: self.person, list: note.item, n: entry.n, head: entry.head });
  const photo = where.date ? null : await db.prepare("SELECT post, position FROM item_photos WHERE photo = ?").bind(note.item).first();
  return {
    v: 2, kind: note.kind, item: where.item, ...(where.date && { date: where.date }),
    ...(photo && { photo: { post: String(photo.post), index: Number(photo.position) + 1 } }),
    entry: { n: entry.n, fp: entry.fp, taken: entry.taken, prev: at > 0 ? entries[at - 1].head : "", sent: entry.sent },
    receipt, delegations: await delegationsFor(db, [record.key]), people: await peopleFor(db, [record.author]),
    names: await namesInGroup(env, [record.author], host),
  };
}
