// Stamping what the owner signed before stamps (security review 2026-12 A3, 4b-1). Since 2.8.0 this site stamps each
// of its owner's records as it passes it on (keys.js stampSent), and readers check the browser key that signed it at
// that time, not at its host's word for when it took it. From STAMPS_REQUIRED (records.js) every record needs one,
// whenever it was taken, and so does a signed name or birthday say-so. So once, after updating, this site stamps the
// rest, a batch at a time from the outbox's alarm (outbox.js), from where it got to ('backstamp' in settings):
//   own      its owner's records on its own lists (`list_pages`: an entry holds the record as sent, and the writer is read
//            from it, because a site never indexes its owner's own records in `authored`), each at when this site took
//            it. A site that finished before this read them (no `own2` in its progress) does it once more;
//   sent     everything it passed on to friends' and groups' sites (`sent`), each at when it did, given to each host
//            (POST /_p/records/stamp: sentchecks.js answerStamps), which puts them on its entries. One a host didn't
//            answer about is tried again at the next run, daily (startBackStamp), until STAMPS_REQUIRED;
//   kept     its owner's signed name and birthday say-so, at when they were signed (they were checked then).
// Then, once STAMPS_REQUIRED has passed, `clear`: what this site kept of others' unstamped goes. Friends' and groups'
// posts copied here without a stamp (a host's own aside) are dropped, and each friend or group they came from is
// asked for everything again, now stamped; and signed names and birthdays without one, sent again at the next pull.
// What a host never stamps (its writer's site gone, or no longer a friend's or group's) stops showing: accepted
// (4 Dec 2026). A later release takes all of this away, with STAMPS_FROM and STAMPS_REQUIRED.
import { callFriend } from "./calls.js";
import { identityState } from "./identities.js";
import { hostingKey } from "./keys.js";
import { makeStamp, STAMPS_REQUIRED, stampKept } from "./records.js";
import { parseRecord } from "../public/static/records.js";
import { decode, fingerprintOf, fromB64url } from "../public/static/signed.js";
import { now } from "./util.js";
import { outbox } from "./objects.js";
import { getSetting, SETTING, setSetting } from "./settings.js";
import { ownIdentity, ownOrigin } from "./owner.js";
import { friendSql, groupJoinedSql } from "./predicates.js";

const OWN_AT_ONCE = 50; // list pages a batch (50 entries each)
const SENT_AT_ONCE = 1000; // sent rows a batch
const STAMPS_A_CALL = 200; // as a host takes (sentchecks.js)
const COPIES_AT_ONCE = 500;
const DAY = 86400;

/**
 * `own2`: the own stage has run reading the lists' entries (a site that finished before that has none, and does the
 * stage again once, even after STAMPS_REQUIRED: a stamp at when it was taken is as good then).
 * @typedef {{ step: "own" | "sent" | "kept" | "done" | "clear" | "cleared", after: number, ran?: number, own2?: boolean }} Progress
 */

/** @param {D1Database} db @returns {Promise<Progress | null>} */
async function progress(db) {
  const raw = await getSetting(db, SETTING.backstamp);
  try { return raw ? JSON.parse(raw) : null; } catch { return null; }
}
/** @param {D1Database} db @param {Progress} value */
const save = (db, value) => setSetting(db, SETTING.backstamp, JSON.stringify(value)).run();

/**
 * Whether there's stamping to do now (daily, and when the owner looks at Home): the first time after updating; again a
 * day after the last run while some of what was sent has no stamp, until STAMPS_REQUIRED; and the clearing after it.
 * The outbox's alarm does it (outbox.js backStamp). Not on a group's site: nothing there is by its owner.
 * @param {any} env
 */
async function backStampDue(env) {
  if (env.GROUP_KEY || !(await env.DB.prepare("SELECT 1 FROM own_identity WHERE id = 1").first())) return false;
  const at = now();
  const p = await progress(env.DB);
  if (!p) return true;
  if (!p.own2 && (p.step === "done" || p.step === "cleared")) return true; // the own stage, again
  if (p.step === "cleared") return false;
  if (p.step !== "done") return true;
  if (at >= STAMPS_REQUIRED) return true; // the clearing
  if (at - Number(p.ran ?? 0) < DAY) return false;
  return Boolean(await env.DB.prepare("SELECT 1 FROM sent WHERE json_extract(record, '$.stamp') IS NULL LIMIT 1").first());
}

/** Starts (or carries on) the stamping in the outbox's alarm, if it's due. @param {Env} env */
export async function startBackStamp(env) {
  if (await backStampDue(env)) await outbox(env).backStampSoon();
}

/**
 * One batch, using up to `room` calls to other sites. Returns how many it made, and whether there's more to do now.
 * @param {Env} env @param {number} room @returns {Promise<{ calls: number, more: boolean }>}
 */
export async function backStamp(env, room) {
  const db = env.DB;
  const own = await ownIdentity(db);
  if (!own) return { calls: 0, more: false };
  const at = now();
  /** @type {Progress} */
  let p = (await progress(db)) ?? { step: "own", after: 0 };
  if ((p.step === "done" || p.step === "cleared") && !p.own2) p = { step: "own", after: 0 };
  if (p.step === "cleared") return { calls: 0, more: false };
  if (p.step === "done") {
    if (at >= STAMPS_REQUIRED) p = { step: "clear", after: 0, own2: true };
    else if (at - Number(p.ran ?? 0) >= DAY) p = { step: "sent", after: 0, own2: true };
    else return { calls: 0, more: false };
  }
  let calls = 0;
  if (p.step === "own") {
    const after = await stampOwn(env, own.person, p.after);
    p = after === null ? { step: "sent", after: 0, own2: true } : { step: "own", after };
  } else if (p.step === "sent") {
    const done = await stampSent(env, p.after, room);
    calls = done.calls;
    p = { step: done.after === null ? "kept" : "sent", after: done.after ?? 0, ...(p.own2 && { own2: true }) };
  } else if (p.step === "kept") {
    await stampKeptOnes(env);
    p = { step: "done", after: 0, ran: at, ...(p.own2 && { own2: true }) };
  } else if (p.step === "clear") {
    const after = await clearUnstamped(env, p.after);
    p = { step: after === null ? "cleared" : "clear", after: after ?? 0, ...(p.own2 && { own2: true }) };
  }
  await save(db, p);
  return { calls, more: p.step !== "done" && p.step !== "cleared" };
}

/** Rewrites one list page with `change` applied to its entries, if it's still as read; tried again if not. */
async function onPage(db, list, page, change) {
  for (let attempt = 0; attempt < 3; attempt++) {
    const row = await db.prepare("SELECT entries FROM list_pages WHERE list = ? AND page = ?").bind(list, page).first();
    if (!row) return;
    const entries = JSON.parse(String(row.entries));
    if (!(await change(entries))) return;
    const updated = await db.prepare("UPDATE list_pages SET entries = ? WHERE list = ? AND page = ? AND entries = ?")
      .bind(JSON.stringify(entries), list, page, String(row.entries)).run();
    if (updated.meta.changes) return;
  }
}

/**
 * The owner's own records on the lists here that have no stamp (before 2.8.0 a site stamped nothing as it took it), in
 * the next `OWN_AT_ONCE` pages after rowid `after` in `list_pages`: each stamped at when it was taken, as hosted.js does
 * for the owner's records it takes now. Only a record whose writer is this site's owner, read from the record itself
 * (and its fingerprint checked): a stamp is the writer's site's word, so a friend's record is never stamped here, and
 * neither is one the host put up as itself.
 */
async function stampOwn(env, person, after) {
  const db = env.DB;
  const { results } = await db.prepare("SELECT rowid AS r, list, page FROM list_pages WHERE rowid > ? ORDER BY rowid LIMIT ?")
    .bind(after, OWN_AT_ONCE).all();
  if (!results.length) return null;
  const { privateKey } = await hostingKey(env);
  for (const r of results) {
    await onPage(db, String(r.list), Number(r.page), async (entries) => {
      let changed = false;
      for (const e of entries) {
        if (!e?.sent || e.sent.stamp || e.by_host || typeof e.sent.record !== "string") continue;
        let bytes = null;
        try { bytes = fromB64url(e.sent.record); } catch {}
        if (!bytes || parseRecord(bytes)?.author !== person || (await fingerprintOf("record", bytes)) !== e.fp) continue;
        e.sent = { ...e.sent, stamp: await makeStamp(privateKey, String(e.fp), Number(e.taken)) };
        changed = true;
      }
      return changed;
    });
  }
  return Number(results.at(-1).r);
}

/**
 * What this site passed on without a stamp, after rowid `after` in `sent`: each stamped at when it was sent, and the
 * stamps given to its host, up to `room` calls. Kept here with its stamp once its host has answered, whatever it did
 * with it (it may no longer have the record); one whose host didn't answer stays as it was, for the next run.
 */
async function stampSent(env, after, room) {
  const db = env.DB;
  const { results } = await db.prepare(`SELECT rowid AS r, fp, host, item, created_at FROM sent WHERE rowid > ?
    AND json_extract(record, '$.stamp') IS NULL ORDER BY rowid LIMIT ?`).bind(after, SENT_AT_ONCE).all();
  if (!results.length) return { calls: 0, after: null };
  const { privateKey } = await hostingKey(env);
  const from = await ownOrigin(db);
  /** @type {Map<string, any[]>} */
  const byHost = new Map();
  for (const r of results) {
    if (!byHost.has(String(r.host))) byHost.set(String(r.host), []);
    byHost.get(String(r.host))?.push(r);
  }
  let calls = 0;
  let last = after;
  for (const [host, rows] of byHost) {
    const origin = await originOf(db, host);
    for (let i = 0; i < rows.length; i += STAMPS_A_CALL) {
      if (calls >= room) return { calls, after: last };
      const chunk = rows.slice(i, i + STAMPS_A_CALL);
      if (origin) {
        const stamps = await Promise.all(chunk.map(async (r) => ({ fp: String(r.fp), list: String(r.item), ...(await makeStamp(privateKey, String(r.fp), Number(r.created_at))) })));
        calls++;
        const answered = await callFriend(env, from, origin, "/_p/records/stamp", { body: { stamps }, timeout: 15_000 }).then(() => true, () => false);
        if (answered) {
          await db.batch(stamps.map((x) => db.prepare("UPDATE sent SET record = json_set(record, '$.stamp', json(?)) WHERE fp = ?")
            .bind(JSON.stringify({ at: x.at, sig: x.sig }), x.fp)));
        }
      }
    }
    last = Math.max(last, ...rows.map((r) => Number(r.r)));
  }
  return { calls, after: last };
}

/** Where `host` (a friend's or group's identity) is now, if it's still one; null if not. */
async function originOf(db, host) {
  const row = await db.prepare(`SELECT origin FROM connections WHERE identity = ?1 AND ${friendSql()}
    UNION ALL SELECT origin FROM groups WHERE identity = ?1 AND ${groupJoinedSql()} AND origin IS NOT NULL LIMIT 1`).bind(host).first();
  return row ? String(row.origin) : null;
}

/** The owner's signed name and birthday say-so, if kept without a stamp: stamped at when they were signed. */
async function stampKeptOnes(env) {
  const db = env.DB;
  const { privateKey } = await hostingKey(env);
  const own = await db.prepare("SELECT profile FROM own_identity WHERE id = 1").first();
  const birthday = await getSetting(db, SETTING.birthdaySigned);
  for (const [kind, text, write] of /** @type {const} */ ([
    ["profile", own?.profile, (v) => db.prepare("UPDATE own_identity SET profile = ? WHERE id = 1 AND profile = ?").bind(v, String(own?.profile))],
    ["birthday", birthday, (v) => db.prepare("UPDATE settings SET value = ? WHERE key = 'birthday_signed' AND value = ?").bind(v, String(birthday))],
  ])) {
    if (!text) continue;
    let envelope = null;
    try { envelope = JSON.parse(String(text)); } catch {}
    if (!envelope || envelope.stamp || typeof envelope.bytes !== "string") continue;
    const bytes = fromB64url(envelope.bytes);
    const at = decode(bytes)?.at;
    if (!Number.isSafeInteger(at)) continue;
    // When it was signed, by its signer's word: this site checked that was within minutes of when it kept it.
    await write(JSON.stringify({ ...envelope, stamp: await stampKept(privateKey, kind, bytes, Math.min(at, now())) })).run();
  }
}

/**
 * Past STAMPS_REQUIRED: copies of friends' and groups' posts kept here without a stamp (after rowid `after`) go, apart
 * from those a host put up as itself (a birthday post), and whoever they came from is asked for everything again; and
 * signed names and birthdays kept without one go, to be sent again at the next pull.
 */
async function clearUnstamped(env, after) {
  const db = env.DB;
  const { results } = await db.prepare(`SELECT rowid AS r, id, connection_id, group_id, author, record FROM copies WHERE rowid > ?
    AND json_extract(record, '$.stamp') IS NULL ORDER BY rowid LIMIT ?`).bind(after, COPIES_AT_ONCE).all();
  if (!results.length) {
    await db.batch([
      db.prepare("UPDATE identities SET profile = NULL WHERE profile IS NOT NULL AND json_extract(profile, '$.stamp') IS NULL"),
      db.prepare("UPDATE connections SET birthday = NULL WHERE birthday IS NOT NULL AND json_extract(birthday, '$.stamped') IS NULL"),
    ]);
    return null;
  }
  const going = [];
  for (const r of results) {
    let record = null;
    try { record = parseRecord(fromB64url(JSON.parse(String(r.record)).record)); } catch {}
    // A host's own (its birthday post) is signed with its hosting key, and needs no stamp.
    const state = record && record.author === record.host ? await identityState(env, String(record.author), { confirming: false }) : null;
    if (state && state.history.some((h) => h.doc.hosting === record.key)) continue;
    going.push(r);
  }
  if (going.length) {
    const ids = JSON.stringify(going.map((r) => String(r.id)));
    const friends = JSON.stringify([...new Set(going.map((r) => r.connection_id).filter((x) => x !== null))]);
    const groups = JSON.stringify([...new Set(going.map((r) => r.group_id).filter((x) => x !== null))]);
    await db.batch([
      db.prepare("DELETE FROM copies WHERE id IN (SELECT value FROM json_each(?))").bind(ids),
      db.prepare("UPDATE connections SET items_since = NULL, items_checked_at = 0 WHERE id IN (SELECT value FROM json_each(?))").bind(friends),
      db.prepare("UPDATE groups SET items_since = NULL, items_checked_at = 0 WHERE id IN (SELECT value FROM json_each(?))").bind(groups),
    ]);
  }
  return Number(results.at(-1).r);
}
