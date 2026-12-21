// Notes between friends' sites about signed posts (docs/signed-conversations.md, section 6), so a
// friend's site hears of something new without asking every site in turn. Each is a "fat note": it carries what it's
// about, signed, so the site it reaches checks it there and then and needn't call back.
//   POST /_p/notes   a signed call from a friend's site (calls.js friendCalling), one of:
//     {v: 2, kind: "item", item, delegations}
//         a new post of its owner's, exactly as /_p/items?since sends it (friendhost.js itemForCaller), with links to
//         its photos for this friend. Kept in `copies` at once; a notice for the live bar; and, if its record mentions
//         the owner here, a mention.
//     {v: 2, kind: "comment", item, photo?: {post, index}, entry: {n, fp, taken, prev, sent}, receipt, delegations, people}
//         a comment on one of its owner's items (`photo`: a photo in a post, for linking to it), with the list's head
//         before it and the host's receipt for it, so the receiver can work the head out again and check the host took
//         it there. Kept as a mention if it mentions the owner here, or as "also commented" if they've commented there
//         (`sent`); otherwise nothing.
//     {v: 2, kind: "change", …as a comment}
//         a change to one of its owner's events, its record signed by them: the copy here brought up to date (notesin.js).
//     {v: 2, kind: "gone", item, cancelled?}
//         a post the owner here may no longer see (deleted, or an invitation taken back): its copy goes (notesin.js).
// Sent by the Outbox (outbox.js), one row per note (queueItemNote, queueCommentNote), each built for its recipient as
// it's sent (noteFor): a post's photo links are per friend.
//
// The owner's own posts: a friend's comment, or the owner's, also tells the owner here (notices, own), when it's someone
// else's: notices.js noticeOwn.
//
// A group's site sends notes to the same address, about its members' posts: groups/groupnotesin.js receiveGroupNote.
import { entryOnList } from "../signed/listentry.js";
import { isBlocked } from "../friends/blocks.js";
import { bodyJson, friendCalling } from "../signed/calls.js";
import { signedGroup } from "../groups/groupjoin.js";
import { receiveGroupNote } from "../groups/groupnotesin.js";
import { delegationsFor, itemForCaller, signingKeyOf, peopleFor } from "../friends/friendhost.js";
import { allowedFrom, countFrom, keepFrom, trimSource } from "./copies.js";
import { friendSource, groupSource } from "./sources.js";
import { listEntries } from "../signed/listhost.js";
import { learnPeopleIn } from "../signed/identities.js";
import { TAKEN_SQL } from "../friends/sentchecks.js";
import { signHead } from "../signed/lists.js";
import { outbox } from "../base/objects.js";
import { actorName } from "../signed/names.js";
import { isId, json } from "../base/util.js";
import { recordOf } from "../../public/static/records.js";

import { ownHost } from "../owner/owner.js";
import { friendSql } from "./predicates.js";
import { eventWords, isBirthdayPost, keepNotice, photoTarget, tellAboutEvent, tellMention } from "./notices.js";
import { applyEventChange, receiveGone } from "./notesin.js";

// --- sending ----------------------------------------------------------------------------------------------------------

/**
 * Tells every friend about the owner's new post `id`, a batch at a time (the Outbox), or, for an event, those invited.
 * `origin`: this site.
 */
export async function queueItemNote(env, origin, id) {
  const row = await env.DB.prepare("SELECT audience FROM items WHERE id = ?").bind(id).first();
  if (row?.audience === "invited") {
    const { results } = await env.DB.prepare("SELECT connection_id FROM item_guests WHERE item = ? ORDER BY connection_id").bind(id).all();
    if (results.length) await outbox(env).sendNote({ origin, kind: "item", item: id, recipients: results.map((r) => Number(r.connection_id)) });
    return;
  }
  await outbox(env).sendNote({ origin, kind: "item", item: id, audience: "friends" });
}

/**
 * After the owner changes their event `id` (`fp`: the change; none when it's been deleted): those just invited are sent
 * it (`added`), those whose invitation was taken back are told it's gone (`removed`, with `cancelled` if it was still
 * to come and they're to hear it's off), and everyone else invited is sent the change, which updates their copy (their
 * site decides whether to tell them).
 */
export async function queueChangeNotes(env, origin, id, fp, { added = [], removed = [], cancelled = false } = {}) {
  const box = outbox(env);
  if (added.length) await box.sendNote({ origin, kind: "item", item: id, recipients: added });
  if (removed.length) await box.sendNote({ origin, kind: cancelled ? "gone-off" : "gone", item: id, recipients: removed });
  if (!fp) return;
  const { results } = await env.DB.prepare("SELECT connection_id FROM item_guests WHERE item = ? ORDER BY connection_id").bind(id).all();
  const rest = results.map((r) => Number(r.connection_id)).filter((c) => !added.includes(c));
  if (rest.length) await box.sendNote({ origin, kind: "change", item: id, fp, recipients: rest });
}

/**
 * Tells those who'll want to know about a comment (`fp`) on one of the owner's items (`item`): everyone it mentions
 * and everyone else who has commented there, as friends of this site, apart from its writer.
 */
export async function queueCommentNote(env, origin, item, record, fp) {
  const entries = await listEntries(env.DB, item);
  const people = new Set(record.mentions ?? []);
  // On a birthday post (birthdays.js), nobody's told about everyone else's wishes: only someone a comment mentions.
  const birthday = await isBirthdayPost(env.DB, item);
  for (const e of entries) {
    const r = recordOf(e.sent);
    if (r?.kind === "comment" && !birthday) people.add(r.author);
  }
  people.delete(record.author);
  if (!people.size) return;
  const { results } = await env.DB.prepare(`SELECT id FROM connections WHERE ${friendSql()}
    AND identity IN (SELECT value FROM json_each(?)) ORDER BY id`).bind(JSON.stringify([...people])).all();
  if (!results.length) return;
  await outbox(env).sendNote({ origin, kind: "comment", item, fp, recipients: results.map((r) => Number(r.id)) });
}

/**
 * A note (an Outbox row: {kind, item, fp}) as `connection` is sent it, or null if what it's about has gone meanwhile
 * (nothing is sent). `shared` (a Map the Outbox keeps for one run) holds what's the same for every recipient, worked
 * out once a run: from the Outbox's object each statement is a call to the site's object, billed as a request, and a
 * note to 40 friends otherwise read the same rows 40 times (as the scale runs measured).
 */
export async function noteFor(env, note, connection, shared = new Map()) {
  const db = env.DB;
  if (note.kind === "gone" || note.kind === "gone-off") return { v: 2, kind: "gone", item: note.item, cancelled: note.kind === "gone-off" };
  const once = (part, work) => {
    const key = `${note.id ?? note.item}\n${part}`;
    if (!shared.has(key)) shared.set(key, work());
    return shared.get(key);
  };
  // An event's notes, or a post's for chosen friends, go only to those it's still for when they're sent. A photo's go
  // by its post (a comment on one of its photos).
  const invited = await once("audience", () => db.prepare("SELECT id, audience FROM items WHERE id = COALESCE((SELECT post FROM item_photos WHERE photo = ?1), ?1)")
    .bind(note.item).first());
  if (invited?.audience === "invited"
    && !(await db.prepare("SELECT 1 FROM item_guests WHERE item = ? AND connection_id = ?").bind(String(invited.id), connection.id).first())) return null;
  if (note.kind === "item") {
    const base = await once("item", async () => {
      const row = await db.prepare(`SELECT i.*, l.n AS list_n, l.head AS list_head FROM items i JOIN lists l ON l.id = i.id
        WHERE i.id = ? AND i.type = 'post' AND l.deleted_at IS NULL`).bind(note.item).first();
      if (!row) return null;
      const entries = await listEntries(db, note.item);
      // The delegations are the same for everyone: only the photo links are each friend's.
      const sample = await itemForCaller(env, note.origin, row, connection.id, entries);
      return { row, entries, delegations: await delegationsFor(db, [sample.sent, ...sample.records.map((x) => x.sent)].map(signingKeyOf)) };
    });
    if (!base) return null;
    return { v: 2, kind: "item", item: await itemForCaller(env, note.origin, base.row, connection.id, base.entries), delegations: base.delegations };
  }
  return once("body", () => sameForEveryone(env, note));
}

/** A comment or change note's body, the same for every friend it goes to. */
async function sameForEveryone(env, note) {
  const db = env.DB;
  const host = await ownHost(env);
  const entries = host ? await listEntries(db, note.item) : [];
  const at = entries.findIndex((e) => e.fp === note.fp);
  const entry = entries[at];
  if (!entry?.sent) return null; // deleted since
  const record = recordOf(entry.sent);
  const receipt = await signHead(host.privateKey, { host: host.person, list: note.item, n: entry.n, head: entry.head });
  // A photo in a post: which post, and where in it, so the note can say where to look.
  const photo = await db.prepare("SELECT post, position FROM item_photos WHERE photo = ?").bind(note.item).first();
  return {
    v: 2, kind: note.kind === "change" ? "change" : "comment", item: note.item,
    ...(photo && { photo: { post: String(photo.post), index: Number(photo.position) + 1 } }),
    entry: { n: entry.n, fp: entry.fp, taken: entry.taken, prev: at > 0 ? entries[at - 1].head : "", sent: entry.sent },
    receipt, delegations: await delegationsFor(db, [record.key]), people: await peopleFor(db, [record.author]),
  };
}

// --- receiving --------------------------------------------------------------------------------------------------------

/**
 * What each kind of note from a friend's site does (`kind` is the other site's word: looked up in a Map, never a plain
 * object, which would find "constructor").
 * @type {Map<string, (ctx: NoteContext, src: FriendSource, note: any) => Promise<Response>>}
 */
const FRIEND_NOTES = new Map([["item", receiveItem], ["comment", receiveComment], ["change", receiveComment], ["gone", receiveGone]]);

/** POST /_p/notes: a note from a friend's site, or from a group's (groups/groupnotesin.js). */
export async function receiveNotes(request, env, url, work) {
  const group = await signedGroup(request, env, url);
  const body = new Uint8Array(await request.arrayBuffer());
  const caller = group ?? (await friendCalling(request, env, url, body));
  if (caller instanceof Response) return caller;
  const note = bodyJson(body);
  const me = await ownHost(env);
  if (!me || note.v !== 2) return json({ error: "That didn't work." }, 400);
  const ctx = { env, url, work, me };
  if (group) return receiveGroupNote(ctx, groupSource(group), note);
  const receive = FRIEND_NOTES.get(String(note.kind));
  return receive ? receive(ctx, friendSource(caller.connection, caller.person), note) : json({ error: "That didn't work." }, 400);
}

/** A friend's new post (or event, if the owner here is invited): kept, and told of. */
async function receiveItem({ env, url, work, me }, src, note) {
  // Within today's allowance of copies from this friend (copies.js: security review 2026-11 H3, M6): past it, the post
  // comes at the next pull of their site instead.
  if (!(await allowedFrom(env.DB, src, 1))) return json({ ok: true }, 202);
  const kept = await keepFrom(env, src, note.item, note.delegations);
  if (!kept) return json({ error: "That isn't a post of theirs." }, 400);
  await env.DB.batch([kept.statement, countFrom(env.DB, src, 1)]);
  await trimSource(env, src);
  const id = String(note.item.id);
  const at = `${src.page}/${id}`;
  // An invitation to their event: on Notifications and the owner's phones.
  if (kept.content.event) {
    await tellAboutEvent(env, url.origin, work, src, { kind: "invite", fp: id, item: id, words: eventWords(kept.content.event), said: "Invited you",
      hidden: "Invited you to an event", url: at, tag: `event-${src.tag}-${id}` });
    return json({ ok: true }, 202);
  }
  const text = kept.content.text || (kept.content.photos.length ? "Shared photos." : "");
  await keepNotice(env.DB, { kind: "post", fp: id, connection: src.id, item: id, target: id, actor: src.name, text });
  // Written to the owner here, from their page: on Notifications, never the phone (a post is never a buzz).
  if (kept.content.to === me.person) await keepNotice(env.DB, { kind: "wrote", fp: `wrote-${id}`, connection: src.id, item: id, target: id, actor: src.name, text });
  if ((kept.record.mentions ?? []).includes(me.person)
    && (await keepNotice(env.DB, { kind: "mention", fp: id, connection: src.id, item: id, target: id, actor: src.name, text, author: kept.record.author }))) {
    await tellMention(env, url.origin, work, { connection: src.id, title: src.name, actor: src.name, text, author: kept.record.author,
      url: at, tag: `mention-${src.tag}-${id}` });
  }
  return json({ ok: true }, 202);
}

/** A comment on one of a friend's posts, or a change to their event, with their site's receipt for it. */
async function receiveComment(ctx, src, note) {
  const { env, url, work, me } = ctx;
  const person = /** @type {string} */ (src.host);
  const { entry } = note;
  const item = String(note.item ?? "");
  if (!isId(item)) return json({ error: "That didn't work." }, 400);
  // Its writer, whose identity (and signed name) the note carries: theirs alone is learnt, and only their own name used;
  // someone new only once their comment checks against it, within the daily allowance for this friend's site
  // (learnPeopleIn: security review 2026-11 H1, M5).
  const writer = recordOf(entry?.sent)?.author ?? null;
  const info = isId(writer) ? note.people?.[writer] : null;
  const learn = async () => (info ? learnPeopleIn(env, { [writer]: info }, new Map([[writer, [{ sent: entry.sent, at: entry.taken }]]]),
    { delegations: note.delegations, by: person, kind: "friend" }) : new Map());
  // The host took it at that point, and it's signed by its writer (listentry.js).
  const on = await entryOnList(env, { host: person, list: item, entry, receipt: note.receipt, delegations: note.delegations, learn });
  if ("error" in on) return json({ error: on.error }, 400);
  const { got } = on;
  const name = on.learnt.get(writer) ?? null;
  if (got.record.kind !== note.kind || got.record.host !== person || got.record.item !== item) return json({ error: "That comment doesn't check." }, 400);
  if (note.kind === "change") {
    // Only their own event is theirs to change.
    if (got.record.author !== person) return json({ error: "That isn't theirs to change." }, 400);
    const copy = await env.DB.prepare("SELECT content, tally FROM copies WHERE id = ? AND connection_id = ?").bind(item, src.id).first();
    return copy ? applyEventChange(ctx, src, { copy, got, entry, actor: src.name }) : json({ ok: true }, 202);
  }
  const author = got.record.author;
  if (author === me.person) return json({ ok: true }, 202); // the owner's own comment
  if (await isBlocked(env.DB, author)) return json({ ok: true }, 202); // someone the owner's blocked: dropped, quietly (blocks.js)
  const mentioned = (got.record.mentions ?? []).includes(me.person);
  const there = !mentioned && (await env.DB.prepare(`SELECT 1 FROM sent WHERE item = ? AND kind = 'comment' AND ${TAKEN_SQL} LIMIT 1`).bind(item).first());
  if (!mentioned && !there) return json({ ok: true }, 202);
  // Named as the owner here knows them: the friend whose site it is, another friend, or as they sign themselves.
  const actor = author === person ? src.name
    : await actorName(env.DB, author, { signed: new Map(name ? [[author, name]] : []), friendHost: { person, name: src.name }, me: me.person });
  const { target } = photoTarget(note.photo, item);
  const text = got.content?.text ?? "";
  const kept = await keepNotice(env.DB, { kind: mentioned ? "mention" : "comment", fp: entry.fp, connection: src.id, item, target, actor, text, author });
  if (kept && mentioned) {
    await tellMention(env, url.origin, work, { connection: src.id, title: src.name, actor, text, comment: true, author,
      url: `${src.page}/${target}`, tag: `mention-${src.tag}-${target}` });
  }
  return json({ ok: true }, 202);
}
