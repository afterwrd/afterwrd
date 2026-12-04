// Stamping what the owner signed before stamps (security review 2026-12 A3, 4b-1). Since 2.8.0 this site stamps each
// of its owner's records as it passes it on (keys.js stampSent), and readers check the browser key that signed it at
// that time, not at its host's word for when it took it. From STAMPS_REQUIRED (records.js) every record needs one,
// whenever it was taken, and so does a signed name or birthday say-so. So once, after updating, this site stamps the
// rest, a batch at a time from the outbox's alarm (outbox.js), from where it got to ('backstamp' in settings):
//   own      its owner's records on its own lists, each at when this site took it (`authored`, `list_pages`);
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
import { hostingKey, ownIdentity, ownOrigin } from "./keys.js";
import { PAGE } from "./lists.js";
import { makeStamp, STAMPS_REQUIRED, stampKept } from "./records.js";
import { parseRecord } from "../public/static/records.js";
import { decode, fromB64url } from "../public/static/signed.js";
import { now } from "./util.js";
import { outbox } from "./outbox.js";

const OWN_AT_ONCE = 500; // authored rows a batch
const SENT_AT_ONCE = 1000; // sent rows a batch
const STAMPS_A_CALL = 200; // as a host takes (sentchecks.js)
const COPIES_AT_ONCE = 500;
const DAY = 86400;

/** @typedef {{ step: "own" | "sent" | "kept" | "done" | "clear" | "cleared", after: number, ran?: number }} Progress */

/** @param {D1Database} db @returns {Promise<Progress | null>} */
async function progress(db) {
  const row = await db.prepare("SELECT value FROM settings WHERE key = 'backstamp'").first();
  try { return row ? JSON.parse(String(row.value)) : null; } catch { return null; }
}
/** @param {D1Database} db @param {Progress} value */
const save = (db, value) => db.prepare("INSERT INTO settings (key, value) VALUES ('backstamp', ?1) ON CONFLICT (key) DO UPDATE SET value = ?1")
  .bind(JSON.stringify(value)).run();

/**
 * Whether there's stamping to do now (daily, and when the owner looks at Home): the first time after updating; again a
 * day after the last run while some of what was sent has no stamp, until STAMPS_REQUIRED; and the clearing after it.
 * The outbox's alarm does it (outbox.js backStamp). Not on a group's site: nothing there is by its owner.
 * @param {any} env
 */
export async function backStampDue(env) {
  if (env.GROUP_KEY || !(await env.DB.prepare("SELECT 1 FROM own_identity WHERE id = 1").first())) return false;
  const at = now();
  const p = await progress(env.DB);
  if (!p) return true;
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
  if (p.step === "cleared") return { calls: 0, more: false };
  if (p.step === "done") {
    if (at >= STAMPS_REQUIRED) p = { step: "clear", after: 0 };
    else if (at - Number(p.ran ?? 0) >= DAY) p = { step: "sent", after: 0 };
    else return { calls: 0, more: false };
  }
  let calls = 0;
  if (p.step === "own") {
    const after = await stampOwn(env, own.person, p.after);
    p = after === null ? { step: "sent", after: 0 } : { step: "own", after };
  } else if (p.step === "sent") {
    const done = await stampSent(env, p.after, room);
    calls = done.calls;
    p = done.after === null ? { step: "kept", after: 0 } : { step: "sent", after: done.after };
  } else if (p.step === "kept") {
    await stampKeptOnes(env);
    p = { step: "done", after: 0, ran: at };
  } else if (p.step === "clear") {
    const after = await clearUnstamped(env, p.after);
    p = after === null ? { step: "cleared", after: 0 } : { step: "clear", after };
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

/** The owner's records on lists here, after rowid `after` in `authored`: each stamped at when it was taken. */
async function stampOwn(env, person, after) {
  const db = env.DB;
  const { results } = await db.prepare("SELECT rowid AS r, fp, list, n, taken FROM authored WHERE author = ? AND rowid > ? ORDER BY rowid LIMIT ?")
    .bind(person, after, OWN_AT_ONCE).all();
  if (!results.length) return null;
  const { privateKey } = await hostingKey(env);
  /** @type {Map<string, any[]>} */
  const pages = new Map();
  for (const r of results) {
    const key = `${r.list}\n${Math.floor((Number(r.n) - 1) / PAGE)}`;
    if (!pages.has(key)) pages.set(key, []);
    pages.get(key)?.push(r);
  }
  for (const [key, rows] of pages) {
    const [list, page] = key.split("\n");
    await onPage(db, list, Number(page), async (entries) => {
      let changed = false;
      for (const r of rows) {
        const e = entries.find((x) => x.n === Number(r.n) && x.fp === String(r.fp));
        if (!e?.sent || e.sent.stamp || e.by_host) continue;
        e.sent = { ...e.sent, stamp: await makeStamp(privateKey, String(r.fp), Number(e.taken)) };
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
  const row = await db.prepare(`SELECT origin FROM connections WHERE identity = ?1 AND approved_at IS NOT NULL AND connected_at IS NOT NULL
    UNION ALL SELECT origin FROM groups WHERE identity = ?1 AND joined_at IS NOT NULL AND origin IS NOT NULL LIMIT 1`).bind(host).first();
  return row ? String(row.origin) : null;
}

/** The owner's signed name and birthday say-so, if kept without a stamp: stamped at when they were signed. */
async function stampKeptOnes(env) {
  const db = env.DB;
  const { privateKey } = await hostingKey(env);
  const own = await db.prepare("SELECT profile FROM own_identity WHERE id = 1").first();
  const birthday = await db.prepare("SELECT value FROM settings WHERE key = 'birthday_signed'").first();
  for (const [kind, text, write] of /** @type {const} */ ([
    ["profile", own?.profile, (v) => db.prepare("UPDATE own_identity SET profile = ? WHERE id = 1 AND profile = ?").bind(v, String(own?.profile))],
    ["birthday", birthday?.value, (v) => db.prepare("UPDATE settings SET value = ? WHERE key = 'birthday_signed' AND value = ?").bind(v, String(birthday?.value))],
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
