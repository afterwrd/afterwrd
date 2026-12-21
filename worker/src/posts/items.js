// The owner's own post actions (docs/signed-conversations.md): a new post, signed in the owner's browser and hosted in
// its list (listhost.js), and records on the owner's items (comments, edits, votes, answers, an event's changes,
// deletes), each checked and taken, after which the item's row is worked out again from its list (itemlist.js
// refreshItem). Pages read the rows through pages/items.js.
//   POST /_admin/items                 {sent}: a new post, made and signed by the composer (compose.js)
//   POST /_admin/items/<id>/records    form: sent (JSON: a record signed in the browser, ui/sign.js), back: a comment,
//                                      an edit, a delete, on one of the owner's own items; then on to `back`
import { checkPhotos, removeUnusedFiles, roleAlbum } from "./photofiles.js";
import { identityState } from "../signed/identities.js";
import { checkDelegation } from "../signed/identitychain.js";
import { listEntries, takeRecord, tombstone } from "../signed/listhost.js";
import { audienceOf, says, WITH_CONTENT } from "../../public/static/records.js";
import { decode, fingerprintOf, fromB64url } from "../../public/static/signed.js";
import { MAX_COMMENT, MAX_POST_TEXT } from "../base/limits.js";
import { backTo } from "../owner/auth.js";
import { messagePage } from "../views/pages.js";
import { cleanText, htmlResponse, ID_PATTERN, json, now, Refusal, readJson } from "../base/util.js";
import { queueChangeNotes, queueCommentNote, queueItemNote } from "../copies/notes.js";
import { CHANGE_SECONDS, eventTrouble } from "./itemkinds.js";
import { dateOver, readEntry, refreshItem, sentRecord } from "./itemlist.js";
import { CANT_SIGN_YET, signedForm } from "../copies/relay.js";
import { ANSWERS, cleanEvent, eventChanged, finishedAt, hasDate, ruleDates } from "./calendar.js";
import { choicesMask, pollTrouble } from "./polls.js";
import { markRemoved } from "../groupsite/reports.js";
import { canMakeList, makeList } from "../friends/audiences.js";
import { labelsOk } from "../../public/static/labels.js";
import { sealedOk } from "./diary.js";
import { ownHost, ownIdentity, ownMove, ownPerson } from "../owner/owner.js";
import { friendSql } from "../copies/predicates.js";

const ITEM_COMMENTS_RE = new RegExp(String.raw`^/_admin/items/(${ID_PATTERN})/comments$`);
const ITEM_RECORDS_RE = new RegExp(String.raw`^/_admin/items/(${ID_PATTERN})/(records|remove-photo)$`);

/** How records here find writers' identities and browser keys (recordcheck.js lookups). */
export function lookupsFor(env) {
  return {
    async identityOf(person) {
      const own = await ownIdentity(env.DB);
      if (own?.person === person) return own.state;
      return identityState(env, person);
    },
    async delegationOf(key) {
      // The owner's keys only while they may sign here (signing out ends one at once); their keys that have stopped are
      // kept in known_delegations only to pass on with what they signed before (keys.js rememberOwn).
      const mine = await env.DB.prepare("SELECT bytes, proof FROM delegations WHERE key = ?").bind(key).first()
        ?? await env.DB.prepare(`SELECT bytes, proof FROM known_delegations WHERE key = ?
          AND person != COALESCE((SELECT person FROM own_identity WHERE id = 1), '')`).bind(key).first();
      return mine ? { bytes: String(mine.bytes), proof: JSON.parse(String(mine.proof)) } : null;
    },
  };
}

/**
 * A writer's delegation as their site sent it beside what they signed ({bytes, proof}): checked against their identity
 * as allowing `key`. Returns {key, person, bytes, proof, expires}, or null. Nothing is kept: a delegation only says the
 * person's passkey vouched for a key, not that they hold it, so it's kept (keepKnown) once something that key signed has
 * been taken, never before.
 */
export async function sentDelegationOf(env, person, delegation, key) {
  const state = await identityState(env, person);
  const bytes = typeof delegation?.bytes === "string" ? fromB64url(delegation.bytes) : null;
  if (!state || !bytes || !key || (await checkDelegation(bytes, delegation.proof, state, now())) !== key) return null;
  const { expires } = decode(bytes);
  return { key, person, bytes: delegation.bytes, proof: delegation.proof, expires };
}

/** `lookups` that find `sent` (sentDelegationOf) for its own key before anything kept here. */
export function withDelegation(lookups, sent) {
  return { ...lookups, delegationOf: async (key) => (sent && key === sent.key ? { bytes: sent.bytes, proof: sent.proof } : lookups.delegationOf(key)) };
}

/**
 * Keeps `sent` (sentDelegationOf) to pass on with what its key signed, once something it signed has been taken here:
 * that proves its person holds the key. Never over another person's delegation for the same key.
 * @param {D1Database} db
 */
export async function keepKnown(db, sent) {
  if (!sent) return;
  await db.prepare(`INSERT INTO known_delegations (key, person, bytes, proof, expires_at, learnt_at)
    VALUES (?, ?, ?, ?, ?, CAST(strftime('%s', 'now') AS INTEGER))
    ON CONFLICT(key) DO UPDATE SET bytes = excluded.bytes, proof = excluded.proof, expires_at = excluded.expires_at,
      learnt_at = excluded.learnt_at WHERE known_delegations.person = excluded.person`)
    .bind(sent.key, sent.person, sent.bytes, JSON.stringify(sent.proof), sent.expires).run();
}

const PHOTO_FIELDS = ["hash", "thumb_hash", "width", "height", "size"];

/**
 * A new post and its photos as the composer sends them (each photo an item of its own, signed first, then the post
 * listing them): a message saying what's wrong, or null. Checked in full before anything is taken.
 */
async function checkNewPost(env, host, post, photos, audience = null) {
  const type = post?.content?.type;
  if (!post?.record || post.record.kind !== "item" || post.record.author !== host.person || (type !== "post" && type !== "event")) return "That isn't a post of yours.";
  const text = typeof post.content.text === "string" ? post.content.text : "";
  if (text !== cleanText(text)) return "That post's words aren't as written.";
  if (text.length > MAX_POST_TEXT) return `Posts can be up to ${MAX_POST_TEXT} characters.`;
  const listed = Array.isArray(post.content.photos) ? post.content.photos : [];
  // A diary entry (diary.js, 7.12): locked in the owner's browser, for nobody but them, with nothing beside it in the clear.
  if (post.content.sealed !== undefined) {
    if (type !== "post" || !sealedOk(post.content.sealed) || !audience || audience.length !== 0 || text || listed.length || photos.length
      || post.content.poll !== undefined || post.content.labels !== undefined || post.content.mentions !== undefined
      || post.content.to !== undefined || post.record.mentions !== undefined) return "A diary entry is for you alone, and locked.";
    return null;
  }
  // For nobody but the owner: a diary entry, so locked (above), never in the clear.
  if (type === "post" && audience && audience.length === 0 && post.content.to === undefined) {
    return "A post for you alone goes in your diary, locked: unlock it on Diary (behind your picture) first.";
  }
  // An event (itemkinds.js): its details, for its guests only; a post may ask a poll.
  if (type === "event") {
    if (listed.length || post.content.poll !== undefined) return "An event can't have photos or a poll.";
    if (!post.record.audience) return "An event is for those invited.";
    const wrong = eventTrouble(post.content.event, now());
    if (wrong) return wrong;
  } else {
    // A post may be for chosen friends, or the owner alone (7.7): its guests are checked against the record first.
    if (post.record.audience && !audience) return "That isn't a post of yours.";
    const wrong = pollTrouble(post.content.poll, now());
    if (wrong) return wrong;
    if (!text && !listed.length && !post.content.poll) return "Write something, or add photos.";
    if (post.content.poll && !text) return "Write the question your poll asks.";
  }
  if (!text && !listed.length && type === "post") return "Write something, or add photos.";
  // Labels of the writer's own (public/static/labels.js): a few short words, tidied as the composer tidies them.
  if (!labelsOk(post.content.labels)) return "Labels can be up to 3, each up to 30 characters.";
  // Written to one friend (`to`: their identity): for them alone, as its signed audience says (7.7).
  if (post.content.to !== undefined && (type !== "post" || typeof post.content.to !== "string" || !audience || audience.length !== 1
    || audience[0] !== post.content.to)) return "A post written to someone is for them alone.";
  if (listed.length !== photos.length) return "That post's photos aren't all here.";
  const wrong = await wrongMentions(env, post, text, null, audience);
  if (wrong) return wrong;
  for (let i = 0; i < photos.length; i++) {
    const p = photos[i];
    if (!p?.record || p.record.kind !== "item" || p.record.author !== host.person || p.content?.type !== "photo") return "That isn't a photo of yours.";
    if (listed[i]?.item !== (await fingerprintOf("record", p.bytes)) || PHOTO_FIELDS.some((f) => listed[i][f] !== p.content[f])) return "That post's photos aren't the ones sent.";
  }
  return checkPhotos(env, photos.map((p) => p.content));
}

export async function handleItems(request, env, url, owner) {
  const host = await ownHost(env);
  if (request.method !== "POST") return new Response("Not found", { status: 404 });
  // Moved away (keys.js): nothing new here; its passkeys no longer sign for the owner anyway.
  const gone = await ownMove(env.DB, url.origin);
  if (gone?.done) {
    const said = `You've moved to ${new URL(gone.to).host}: post there.`;
    return url.pathname === "/_admin/items" ? json({ error: said }, 410) : htmlResponse(messagePage(said, { href: gone.to, label: "Go there" }), 410);
  }
  if (url.pathname === "/_admin/items") {
    const body = await readJson(request);
    if (!host) return json({ error: "Set up signing first, in Your devices." }, 409);
    try {
      const made = await createItem(env, host, body.sent, Array.isArray(body.photos) ? body.photos : [],
        { guests: body.guests, salt: body.salt, list: body.list, save: body.save });
      await queueItemNote(env, url.origin, made.id);
      return json(made);
    } catch (error) {
      if (error instanceof Refusal) return json({ error: error.message }, error.status);
      throw error;
    }
  }
  // Comments off, and on again (docs/safety-plan.md 3.1): on a post and its photos. It's this site's own choice as their
  // host (listhost.js refuses comments meanwhile), so nothing's signed. Turned off again, it keeps when it first was.
  const comments = ITEM_COMMENTS_RE.exec(url.pathname);
  if (comments) {
    const form = await request.formData().catch(() => new FormData());
    const back = backTo(form, url);
    const id = comments[1];
    if (!(await env.DB.prepare("SELECT 1 FROM items WHERE id = ? AND type = 'post'").bind(id).first())) {
      return htmlResponse(messagePage("That post isn't here any more.", { href: back.pathname + back.search, label: "Go back" }), 404);
    }
    const off = form.get("off") === "1";
    await env.DB.prepare(`UPDATE items SET comments_off_at = ${off ? "COALESCE(comments_off_at, ?2)" : "NULL"}
      WHERE id = ?1 OR id IN (SELECT photo FROM item_photos WHERE post = ?1)`).bind(id, ...(off ? [now()] : [])).run();
    back.hash = `i-${id}`;
    return Response.redirect(back.href, 303);
  }
  const on = ITEM_RECORDS_RE.exec(url.pathname);
  if (on) {
    const { form, back, sent, field: parse, refused } = await signedForm(request, url);
    if (!host) return refused("Set up signing first, in Your devices.");
    if (!sent) return refused(CANT_SIGN_YET);
    if (on[2] === "remove-photo") {
      const answer = await removePhoto(env, host, on[1], sent, parse("change"));
      if (answer.refused) return refused(answer.refused);
      return Response.redirect(`${url.origin}/posts/${answer.post}`, 303);
    }
    const answer = await recordOn(env, host, on[1], sent, url.origin, { guests: parse("guests"), salt: form.get("salt") });
    if (answer.refused) return refused(answer.refused);
    if (answer.deleted) return Response.redirect(`${url.origin}/`, 303);
    back.hash = `i-${on[1]}`;
    return Response.redirect(back.href, 303);
  }
  return new Response("Not found", { status: 404 });
}

const NO_SIGNATURE = "This browser's signature didn't check. Sign out and in again.";

export const MAX_GUESTS = 100; // friends invited to one event
const MAX_HOSTING = 100; // events the owner has coming up

/**
 * An event's guests as the owner's browser chose them (`ids`: connection ids, and the `salt` it made the record's
 * audience fingerprint with), checked: approved friends with an identity, no more than MAX_GUESTS, and exactly the
 * people the fingerprint (`fp`) says. Returns {guests: [{connection, person}]}, or {refused} saying what's wrong.
 */
export async function guestsFor(env, ids, salt, fp, { post = false } = {}) {
  const list = Array.isArray(ids) ? [...new Set(ids.map(Number).filter(Number.isSafeInteger))] : [];
  if (list.length > MAX_GUESTS) return { refused: post ? `A post can be for up to ${MAX_GUESTS} friends. To share with everyone, choose Friends.`
    : `You can invite up to ${MAX_GUESTS} friends to an event.` };
  if (typeof salt !== "string" || !/^[A-Za-z0-9_-]{22}$/.test(salt)) return { refused: "That invitation list didn't work. Try again." };
  const { results } = list.length ? await env.DB.prepare(`SELECT id, identity FROM connections WHERE ${friendSql()}
    AND identity IS NOT NULL AND id IN (SELECT value FROM json_each(?))`).bind(JSON.stringify(list)).all() : { results: [] };
  if (results.length !== list.length) return { refused: "Someone you picked can't be invited yet." };
  const guests = results.map((r) => ({ connection: Number(r.id), person: String(r.identity) }));
  if ((await audienceOf(salt, guests.map((g) => g.person))) !== fp) return { refused: "That invitation list isn't the one signed." };
  return { guests };
}

/**
 * A new post with its photos (each an item, taken first): rows for each, and each photo's file. Returns {id}. An event,
 * or a post for chosen friends (or the owner alone), comes with who it's for (`guests`: connection ids, and the `salt`
 * of its record's audience fingerprint). A post's may come from one of the owner's lists (`list`), or be saved as a new
 * one (`save`: its name), which is what the owner sees it was for (audiences.js).
 */
async function createItem(env, host, sent, photosSent, { guests: guestIds = null, salt = null, list = null, save = null } = {}) {
  const post = sentRecord(sent);
  const photos = photosSent.slice(0, 21).map(sentRecord);
  const isEvent = post?.content?.type === "event";
  let guests = [];
  if (post?.record?.audience) {
    const checked = await guestsFor(env, guestIds, salt, post.record.audience.fp, { post: !isEvent });
    if (checked.refused) throw new Refusal(checked.refused, 400);
    guests = checked.guests;
  }
  const wrong = await checkNewPost(env, host, post, photos, post?.record?.audience ? guests.map((g) => g.person) : null);
  if (wrong) throw new Refusal(wrong, 400);
  if (isEvent) {
    // (Posts can be for chosen friends too: only events count here.)
    const upcoming = (await env.DB.prepare("SELECT content FROM items WHERE audience = 'invited' AND json_extract(content, '$.type') = 'event'").all()).results
      .filter((r) => finishedAt(JSON.parse(String(r.content)).event) > now()).length;
    if (upcoming >= MAX_HOSTING) throw new Refusal(`You can have up to ${MAX_HOSTING} events coming up.`, 400);
  }
  // What the owner sees a post was for: "Only you", or the list's name as it is now (null: friends picked one by one).
  let audience = null;
  if (post.record.audience && !isEvent) {
    if (!guests.length) audience = { label: "Only you", list: null };
    else if (post.content.to) {
      const named = await env.DB.prepare("SELECT name FROM connections WHERE id = ?").bind(guests[0].connection).first();
      audience = { label: `To ${named?.name ?? "a friend"}`, list: null };
    }
    else if (typeof save === "string" && save.trim()) audience = { label: await canMakeList(env.DB, save), list: null, save: true };
    else {
      const named = Number.isSafeInteger(Number(list)) && Number(list) > 0
        ? await env.DB.prepare("SELECT id, name FROM friend_lists WHERE id = ?").bind(Number(list)).first() : null;
      audience = { label: named ? String(named.name) : null, list: named ? Number(named.id) : null };
    }
  }
  const made = await takePost(env, host, { sent, post, photosSent, photos, guests, audience });
  // Saved as a list only once the post is in, so a post that's refused leaves no list behind.
  if (audience?.save) {
    const id = await makeList(env.DB, audience.label, guests.map((g) => String(g.connection)));
    await env.DB.prepare("UPDATE items SET audience_list = ? WHERE id = ?").bind(id, made.id).run();
  }
  return made;
}

/**
 * Takes a post's photos (each an item of its own, first) and then the post, checked already, and writes their rows
 * (createItem, birthdays.js). Returns {id, photos (their item ids)}.
 * @param {Env} env @param {{ person: string, privateKey: CryptoKey }} host
 * @param {{ sent: any, post: any, photosSent: any[], photos: any[], guests: { connection: number, person: string }[],
 *   audience?: { label: string | null, list: number | null } | null }} what
 */
export async function takePost(env, host, { sent, post, photosSent, photos, guests, audience = null }) {
  const lookups = lookupsFor(env);
  const taken = [];
  for (let i = 0; i < photos.length; i++) {
    const answer = await takeRecord(env.DB, { sent: photosSent[i], host, lookups });
    if (answer.refused) {
      for (const t of taken) await tombstone(env.DB, t.id);
      throw new Refusal(answer.refused === "That didn't check." ? NO_SIGNATURE : answer.refused, 400);
    }
    taken.push({ id: answer.entry.fp, at: answer.entry.taken, content: photos[i].content });
  }
  const answer = await takeRecord(env.DB, { sent, host, lookups });
  if (answer.refused) {
    for (const t of taken) await tombstone(env.DB, t.id);
    throw new Refusal(answer.refused === "That didn't check." ? NO_SIGNATURE : answer.refused, 400);
  }
  const id = answer.entry.fp;
  const written = answer.entry.taken;
  const db = env.DB;
  await db.batch([
    // The "Posted on afterwrd" album, if there are photos and it isn't there yet.
    ...(taken.length ? [roleAlbum(db, "posts")] : []),
    db.prepare(`INSERT INTO items (id, author, type, content, created_at, changed_at, author_last, audience, version, tally,
      audience_label, audience_list) VALUES (?, ?, 'post', ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
      .bind(id, host.person, JSON.stringify(post.content), written, answer.entry.taken, id,
        post.record.audience ? "invited" : "friends", id, post.content.poll ? JSON.stringify({ votes: {}, ended_at: null })
          : post.content.type === "event" ? JSON.stringify({ answers: {} }) : null, audience?.label ?? null, audience?.list ?? null),
    ...(post.record.audience ? [db.prepare("UPDATE lists SET invited = 1 WHERE id = ?").bind(id)] : []),
    ...guests.map((g) => db.prepare("INSERT INTO item_guests (item, connection_id, person, added_at) VALUES (?, ?, ?, ?)")
      .bind(id, g.connection, g.person, answer.entry.taken)),
    ...taken.flatMap((t, i) => [
      db.prepare(`INSERT INTO items (id, author, type, content, created_at, changed_at, author_last) VALUES (?, ?, 'photo', ?, ?, ?, ?)`)
        .bind(t.id, host.person, JSON.stringify(t.content), t.at, t.at, t.id),
      db.prepare("INSERT INTO item_photos (photo, post, position) VALUES (?, ?, ?)").bind(t.id, id, i),
      db.prepare(`INSERT INTO media (source, path, kind, created_at, width, height, album_id, hash, thumb_hash, size, type, item_id)
        VALUES ('afterwrd', ?, 'photo', ?, ?, ?, (SELECT id FROM albums WHERE role = 'posts'), ?, ?, ?, 'image/jpeg', ?)`)
        .bind(`afterwrd/${t.content.hash}.jpg`, t.at, t.content.width, t.content.height, t.content.hash, t.content.thumb_hash, t.content.size, t.id),
    ]),
  ]);
  return { id, photos: taken.map((t) => t.id) };
}

/** The photo items of a post (in order), and the post a photo item is in. */
export const photosOf = async (db, post) => (await db.prepare("SELECT photo FROM item_photos WHERE post = ? ORDER BY position").bind(post).all()).results.map((r) => String(r.photo));
const postOf = async (db, photo) => (await db.prepare("SELECT post FROM item_photos WHERE photo = ?").bind(photo).first())?.post ?? null;

/** Everything of an item gone from here: its row, and a photo's file (if nothing else uses it) and its place in its post. */
export async function itemGone(env, id) {
  const db = env.DB;
  const files = (await db.prepare("SELECT hash, thumb_hash FROM media WHERE item_id = ?").bind(id).all()).results;
  await db.batch([
    // Its likes go with it (likes.js).
    db.prepare("DELETE FROM likes WHERE item = ?").bind(id),
    // An event for those invited: only they hear it's gone (friendhost.js `gone`), so nobody else learns it existed.
    // (A photo goes by its post.)
    db.prepare(`UPDATE lists SET invited = 1 WHERE id = ?1 AND EXISTS (SELECT 1 FROM items
      WHERE id = COALESCE((SELECT post FROM item_photos WHERE photo = ?1), ?1) AND audience = 'invited')`).bind(id),
    db.prepare("INSERT OR REPLACE INTO item_uninvited (item, connection_id, at) SELECT item, connection_id, ? FROM item_guests WHERE item = ?").bind(now(), id),
    db.prepare("DELETE FROM items WHERE id = ?").bind(id),
    db.prepare("DELETE FROM media WHERE item_id = ?").bind(id),
    db.prepare("DELETE FROM item_photos WHERE photo = ?").bind(id),
    db.prepare("DELETE FROM item_guests WHERE item = ?").bind(id),
    // The "Posted on afterwrd" album goes once nothing's in it.
    db.prepare("DELETE FROM albums WHERE role = 'posts' AND NOT EXISTS (SELECT 1 FROM media m WHERE m.album_id = albums.id)"),
  ]);
  await removeUnusedFiles(env, files.flatMap((f) => [String(f.hash), String(f.thumb_hash)]));
}

/**
 * What's wrong with who a record mentions (`got`: {record, content}), or null. Its content's `mentions` ({name, person})
 * must be in the record's and said in `text`. Who may be mentioned: on the owner's own new post (`item` null) or by
 * the owner on one of their items, their friends and anyone already in its thread; by someone else, the item's owner
 * and anyone already in its thread (as before: all the site tells). On a post or event for chosen friends, the owner
 * may mention only those (`audience`: their person ids, for a new one; the item's own guests otherwise), so a mention
 * never tells anyone else it exists.
 */
async function wrongMentions(env, got, text, item, audience = null) {
  const listed = got.record.mentions ?? [];
  const shown = Array.isArray(got.content?.mentions) ? got.content.mentions : [];
  if (!listed.length && !shown.length) return null;
  if (shown.length > listed.length || shown.some((m) => !listed.includes(m?.person) || typeof m.name !== "string" || !says(text, m.name))) {
    return "That mentions someone its words don't.";
  }
  const own = await ownPerson(env.DB);
  const allowed = new Set();
  if (item) {
    for (const e of await listEntries(env.DB, item)) {
      const r = readEntry(e)?.record;
      if (r) allowed.add(r.author);
    }
  }
  // Who it's for, if not every friend: a new post's chosen friends, or an item's guests (a photo's, its post's).
  let guests = audience;
  if (!guests && item) {
    const row = await env.DB.prepare(`SELECT id, audience FROM items WHERE id = COALESCE((SELECT post FROM item_photos WHERE photo = ?1), ?1)`).bind(item).first();
    if (row?.audience === "invited") {
      guests = (await env.DB.prepare("SELECT person FROM item_guests WHERE item = ?").bind(String(row.id)).all()).results.map((r) => String(r.person));
    }
  }
  if (got.record.author === own) {
    const who = guests ?? (await env.DB.prepare(`SELECT identity FROM connections WHERE ${friendSql()} AND identity IS NOT NULL`).all())
      .results.map((r) => String(r.identity));
    for (const p of who) allowed.add(p);
  }
  // Someone in its thread who has since been taken off who it's for can't be told about it either.
  if (guests) for (const p of [...allowed]) if (p !== own && !guests.includes(p)) allowed.delete(p);
  allowed.delete(got.record.author);
  return listed.every((p) => allowed.has(p)) ? null : "You can only mention people who can see this.";
}

const MAX_DATES_OFF = 10; // dates of one repeating event called off a day, each telling those going that day

/**
 * What a vote, an answer, a poll's end, an event's change or (in a group) its calling off on `item` (its row, and
 * `content` as it is now) would do, checked before it's taken: {refused}, or what it means ({guests} for a change that
 * says who's invited now, {moved}, {cancelled}). Anything else: {}. `isGuest(person)`: whether they may answer (in a
 * group, any member); otherwise the event's guests here.
 */
export async function kindPlan(env, item, content, { record, content: c }, { guestIds, salt, isGuest = null }) {
  const tally = item.tally ? JSON.parse(String(item.tally)) : null;
  const at = now();
  if (record.kind === "vote" || record.kind === "end") {
    const poll = content.poll;
    if (!poll) return { refused: "That post doesn't have a poll." };
    if (tally?.ended_at || (poll.closes_at && poll.closes_at <= at)) return { refused: "That poll has closed." };
    if (record.kind === "end") return {};
    if (record.version !== item.version) return { refused: "That poll has changed. Try again." };
    const mask = choicesMask(Array.isArray(c?.choices) ? c.choices : null, { options: JSON.stringify(poll.options), multiple: poll.multiple });
    return mask === null ? { refused: poll.multiple ? "Those aren't options in this poll." : "Pick one of the options." } : {};
  }
  if (content.type !== "event") return record.kind === "answer" ? { refused: "That isn't an event." } : {};
  const e = content.event;
  // One date of a repeating event (a group's): answers are always to one date, and a calloff may be.
  const date = record.date ?? null;
  if (record.kind === "answer" || (record.kind === "calloff" && date)) {
    if (date && !e.rrule) return { refused: "That event doesn't repeat." };
    if (!date && e.rrule) return { refused: "This event repeats: say which date. (Your site may need updating.)" };
    if (date && !hasDate(e, date)) return { refused: "That isn't one of its dates." };
  }
  const day = date ? tally?.dates?.[date] ?? null : null;
  if (record.kind === "answer") {
    if (!ANSWERS.includes(c?.answer)) return { refused: "Answer going, maybe or no." };
    const guest = isGuest ? await isGuest(record.author)
      : await env.DB.prepare("SELECT 1 FROM item_guests WHERE item = ? AND person = ?").bind(item.id, record.author).first();
    if (!guest) return { refused: "That event isn't there any more." };
    if (e.cancelled) return { refused: "That event's been called off." };
    if (day?.off) return { refused: "That date's been called off." };
    if ((date ? dateOver(e, date) : finishedAt(e)) <= at) return { refused: "That event is over." };
    if (record.version !== item.version) return { refused: "That event has just changed. Have a look, then answer again." };
    return {};
  }
  if (record.kind === "calloff") {
    if (e.cancelled) return { refused: "That event's been called off." };
    if (date) {
      if (day?.off) return { refused: "That date's already been called off." };
      if (dateOver(e, date) <= at) return { refused: "That date is over." };
      // Each tells everyone going that day: a few a day at most.
      const today = Object.values(tally?.dates ?? {}).filter((d) => d?.off && d.off.at > at - 86400).length;
      if (today >= MAX_DATES_OFF) return { refused: `You can call off up to ${MAX_DATES_OFF} dates of an event a day. Try again tomorrow.` };
      return { date };
    }
    if (finishedAt(e) <= at) return { refused: "That event is over." };
    return { cancelled: true };
  }
  if (record.kind !== "change") return {};
  const event = cleanEvent(c?.event, { repeats: Boolean(e.rrule) });
  if (!event) return { refused: "That event isn't as written." };
  if (Boolean(event.rrule) !== Boolean(e.rrule)) {
    return { refused: e.rrule ? "An event can't stop repeating: call it off, and add it again if you like." : "An event can't start repeating: add one that repeats instead." };
  }
  if (typeof c.text === "string" && c.text.length > MAX_POST_TEXT) return { refused: `The words about it can be up to ${MAX_POST_TEXT} characters.` };
  if (e.cancelled) return { refused: "That event's been called off." };
  if (finishedAt(e) <= at) return { refused: "That event is over." };
  // A repeating one can't be moved to start on a day that's already over (its time of day can change, under way or not).
  if (event.rrule && ruleDates(event)[0] !== ruleDates(e)[0] && dateOver(event, ruleDates(event)[0]) < at) return { refused: "Its first date would already be over." };
  const moved = eventChanged(e, event);
  const cancelled = Boolean(event.cancelled);
  if (moved && finishedAt(event) <= at) return { refused: "That would be over already: pick a time still to come." };
  if (moved && tally?.moved_at && tally.moved_at > at - CHANGE_SECONDS) return { refused: "You've just changed this event. Try again in a few minutes." };
  let guests = null;
  if (record.audience) {
    const checked = await guestsFor(env, guestIds, salt, record.audience.fp);
    if (checked.refused) return { refused: checked.refused };
    guests = checked.guests;
  }
  return { moved, cancelled, guests };
}

/**
 * A record on one of the owner's own items, taken, and the item worked out again. {refused} if not; {deleted} if it
 * was its writer deleting it. With `origin` (this site), a comment is noted to those who'll want to know (notes.js).
 */
export async function recordOn(env, host, id, sent, origin = null, { guests: guestIds = null, salt = null, delegation = null } = {}) {
  const item = await env.DB.prepare("SELECT id, type, content, version, tally, audience FROM items WHERE id = ?").bind(id).first();
  if (!item) return { refused: "That post isn't here any more." };
  const got = sentRecord(sent);
  if (!got?.record || got.record.item !== id) return { refused: "That didn't work. Try again." };
  const { record, content } = got;
  if (WITH_CONTENT.has(record.kind) !== (content !== undefined)) return { refused: "That didn't work. Try again." };
  const now_ = JSON.parse(String(item.content));
  // A diary entry is locked in its writer's browser: words beside it (an edit or a comment) would be for the site to read.
  if (now_.sealed && record.kind !== "delete" && record.kind !== "remove") return { refused: "A diary entry can't be changed or commented on." };
  if (content !== undefined) {
    const text = typeof content?.text === "string" ? content.text : "";
    if (record.kind === "comment" && (!text.trim() || text.length > MAX_COMMENT)) return { refused: `Comments need 1 to ${MAX_COMMENT} characters.` };
    if (record.kind === "edit" && text.length > (record.about === id ? MAX_POST_TEXT : MAX_COMMENT)) return { refused: "That's too long." };
    // A post with no photos needs its words (a poll, its question); an event needn't have any.
    if (record.kind === "edit" && record.about === id && !text.trim() && now_.type !== "event" && (now_.poll || !now_.photos?.length)) {
      return { refused: now_.poll ? "A poll needs its question." : "A post with no photos needs words." };
    }
    const wrong = await wrongMentions(env, got, text, id);
    if (wrong) return { refused: wrong };
  }
  // An event's words change with the event (its form: a change), at any time, not by the 15-minute edit.
  if (record.kind === "edit" && record.about === id && now_.type === "event") return { refused: "An event's words change with the event: use Change it." };
  // Who a post is for is fixed when it's posted (only narrowed later, by the owner's lists: audiences.js).
  if (record.audience && now_.type !== "event") return { refused: "Who a post is for can't be changed." };
  // Votes, answers, a poll's end and an event's changes (itemkinds.js).
  const plan = await kindPlan(env, item, now_, got, { guestIds, salt });
  if (plan.refused) return plan;
  const answer = await takeRecord(env.DB, { sent, host, lookups: withDelegation(lookupsFor(env), delegation) });
  if (answer.refused) {
    const said = { "Someone has replied since.": "Someone has replied since, so it can't be changed now.", "That's out of order.": "Something changed meanwhile. Try again." };
    return { refused: said[answer.refused] ?? answer.refused };
  }
  // Taken, so its key is the writer's: kept, to pass on with it.
  await keepKnown(env.DB, delegation);
  // Removed: anything reported about it is dealt with (reports.js).
  if (record.kind === "remove") await markRemoved(env.DB, record.about, record.author);
  if (answer.deleted) {
    // An event still to come: its guests are told it's off, and their copies go (notes.js).
    if (now_.type === "event" && origin) {
      const { results } = await env.DB.prepare("SELECT connection_id FROM item_guests WHERE item = ?").bind(id).all();
      const off = !now_.event.cancelled && finishedAt(now_.event) > now();
      await queueChangeNotes(env, origin, id, null, { removed: results.map((r) => Number(r.connection_id)), cancelled: off });
    }
    // A post's photos go with it: its delete covers them, so their lists are closed as its is.
    for (const photo of await photosOf(env.DB, id)) {
      await tombstone(env.DB, photo);
      await itemGone(env, photo);
    }
    await itemGone(env, id);
    return { deleted: true };
  }
  // Those invited, as the change says now: added and taken back, with who's left told what's changed.
  if (plan.guests) {
    const at = answer.entry.taken;
    const before = new Map((await env.DB.prepare("SELECT connection_id, person FROM item_guests WHERE item = ?").bind(id).all()).results
      .map((r) => [Number(r.connection_id), String(r.person)]));
    const after = new Map(plan.guests.map((g) => [g.connection, g.person]));
    plan.added = [...after.keys()].filter((c) => !before.has(c));
    plan.removed = [...before.keys()].filter((c) => !after.has(c));
    await env.DB.batch([
      ...plan.added.flatMap((c) => [
        env.DB.prepare("INSERT INTO item_guests (item, connection_id, person, added_at) VALUES (?, ?, ?, ?)").bind(id, c, after.get(c), at),
        env.DB.prepare("DELETE FROM item_uninvited WHERE item = ? AND connection_id = ?").bind(id, c)]),
      ...plan.removed.flatMap((c) => [
        env.DB.prepare("DELETE FROM item_guests WHERE item = ? AND connection_id = ?").bind(id, c),
        env.DB.prepare("INSERT OR REPLACE INTO item_uninvited (item, connection_id, at) VALUES (?, ?, ?)").bind(id, c, at)]),
    ]);
  }
  await refreshItem(env.DB, id);
  if (origin && record.kind === "comment") await queueCommentNote(env, origin, id, record, answer.entry.fp);
  if (origin && record.kind === "change" && now_.type === "event") {
    await queueChangeNotes(env, origin, id, answer.entry.fp, { added: plan.added ?? [], removed: plan.removed ?? [] });
  }
  return { ok: true, receipt: answer.receipt, entry: answer.entry, record, content };
}

/**
 * One photo deleted from a post: a delete on the photo's own list (its comments go with it), then the owner's change
 * to the post, listing the photos left. Both signed in the browser (ui/sign.js). Returns {post} or {refused}.
 */
async function removePhoto(env, host, photo, sent, changeSent) {
  const post = await postOf(env.DB, photo);
  const change = sentRecord(changeSent);
  if (!post || !change?.record || change.record.kind !== "change" || change.record.item !== post) return { refused: "That photo isn't in a post here." };
  const left = (await photosOf(env.DB, post)).filter((p) => p !== photo);
  const listed = Array.isArray(change.content?.photos) ? change.content.photos.map((p) => p?.item) : null;
  if (!listed || JSON.stringify(listed) !== JSON.stringify(left)) return { refused: "Something changed meanwhile. Try again." };
  const { text } = JSON.parse(String((await env.DB.prepare("SELECT content FROM items WHERE id = ?").bind(post).first()).content));
  if (!left.length && !String(text ?? "").trim()) return { refused: "That's the post's only photo, and it has no words: delete the post instead." };
  const deleted = await recordOn(env, host, photo, sent);
  if (deleted.refused) return deleted;
  const changed = await takeRecord(env.DB, { sent: changeSent, host, lookups: lookupsFor(env) });
  if (changed.refused) return { refused: changed.refused };
  await env.DB.batch(left.map((p, i) => env.DB.prepare("UPDATE item_photos SET position = ? WHERE photo = ?").bind(i, p)));
  await refreshItem(env.DB, post);
  return { post };
}
