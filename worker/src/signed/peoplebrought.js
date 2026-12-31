// People this site learns of because a friend's or a group's site brought them (their records came in an answer or a
// note): learnPeopleIn checks one of each new person's records before learning them, within quotas on how many a
// site may bring (security review 2026-12 3m-2), and forgetPeople lets go of those no longer needed. Learning an
// identity itself is identities.js's.
import { parseIdentity } from "./identitychain.js";
import { decode, fingerprintOf, fromB64url } from "../../public/static/signed.js";
import { checkProfile, keepNewerProfile } from "./profiles.js";
import { isId, now } from "../base/util.js";
import { recordTrouble } from "./recordcheck.js";
import { learnIdentity, parseChain, readChain, seenTimes } from "./identities.js";
import { OWN_PERSON_SQL } from "../owner/owner.js";

const MAX_NEW = 1100; // identities new to this site one answer can have it learn: a group's or a friend's thousand, and a few
// …and one site sending them, in a day (UTC): a 1,000-member group's first pull (table `learning`).
const NEW_PER_DAY = 3000;
// …and in all (table `learnt_by`): FIRST of them as fast as NEW_PER_DAY lets, then AFTER a day, so a group's or a
// friend's site that makes people up can't have this site keep thousands more every day (security review 2026-12 3m-2).
// A real group's first pull, and a friend's commenters, fit in FIRST; what comes after grows slowly.
const FIRST = { group: 3000, friend: 300 };
const AFTER = { group: 50, friend: 10 };

/**
 * Everyone who wrote a record anywhere in `value` (an answer or note, as decoded: records are `{record, sig}`, often
 * as an entry's `sent` beside its `taken`), with those records: person -> [{sent, at}]. Only a claim: learnPeopleIn
 * checks one of each new person's records before learning them.
 * @returns {Map<string, { sent: { record: string, sig: string }, at: number }[]>}
 */
export function signersIn(value) {
  const out = new Map();
  const walk = (v, depth, taken) => {
    if (!v || typeof v !== "object" || depth > 8) return;
    if (typeof v.record === "string" && typeof v.sig === "string") {
      try {
        const author = decode(fromB64url(v.record))?.author;
        if (typeof author === "string") {
          if (!out.has(author)) out.set(author, []);
          const mine = out.get(author);
          if (mine.length < 3) mine.push({ sent: v, at: Number.isSafeInteger(taken) ? taken : now() }); // with its words, if any
        }
      } catch {}
    }
    const here = Number.isSafeInteger(v.taken) ? v.taken : taken;
    for (const x of Array.isArray(v) ? v : Object.values(v)) walk(x, depth + 1, here);
  };
  walk(value, 0, null);
  return out;
}

/**
 * Learns, from `people` as another site passed them on ({person: {chain, profile?}}), only those in `signers` (who wrote
 * something in what it sent: signersIn); someone this site doesn't know yet only once one of their records there
 * checks against their chain (read here first, keeping nothing), with `delegations` (the answer's) or those kept here;
 * at most MAX_NEW new ones an answer, and, from the friend or group `by` (its identity; `kind` says which), NEW_PER_DAY
 * a day until FIRST in all, then AFTER a day. So a host can't fill this site with identities, or use up its writes, by
 * sending ones nobody signed anything with, nor by making people up. Each is noted as one `by` brought
 * (`identity_hosts`), so they're forgotten once no friend or group that brought them is left (forgetPeople). Returns
 * their signed names, checked (person -> name).
 * @param {Env} env @param {any} people @param {Map<string, { sent: any, at: number }[]>} signers
 * @param {{ delegations?: any, by: string, kind: "group" | "friend" }} options
 */
export async function learnPeopleIn(env, people, signers, { delegations = null, by, kind }) {
  const names = new Map();
  const asked = Object.entries(people && typeof people === "object" ? people : {}).filter(([p]) => signers.has(p) && isId(p));
  if (!asked.length || !by) return names;
  const db = env.DB;
  const { results } = await db.prepare("SELECT person FROM identities WHERE person IN (SELECT value FROM json_each(?))")
    .bind(JSON.stringify(asked.map(([p]) => p))).all();
  const known = new Set(results.map((r) => String(r.person)));
  const day = Math.floor(now() / 86400);
  const [today, ever] = await Promise.all([
    db.prepare("SELECT n FROM learning WHERE host = ? AND day = ?").bind(by, day).first(),
    db.prepare("SELECT n FROM learnt_by WHERE host = ?").bind(by).first(),
  ]);
  // How many more `by` may bring, when it has brought `used` today and `inAll` ever (today's included).
  const leftAfter = (used, inAll) => Math.min(NEW_PER_DAY - used, Math.max(FIRST[kind] - inAll, AFTER[kind] - used));
  const room = Math.min(MAX_NEW, leftAfter(Number(today?.n ?? 0), Number(ever?.n ?? 0)));
  // Who can be learnt: checked first, so what nobody signed writes nothing, and only then is their room taken.
  const found = [];
  let fresh = 0;
  for (const [p, info] of asked) {
    const chain = parseChain(info?.chain);
    if (!chain) continue;
    const isNew = !known.has(p);
    if (isNew) {
      if (fresh >= room || !(await wroteHere(env, chain, p, signers.get(p) ?? [], delegations))) continue;
      fresh++;
    }
    found.push({ p, info, chain, isNew });
  }
  let taken = fresh ? await takeRoom(db, by, day, fresh, leftAfter) : 0;
  const learnt = [], brought = [];
  for (const { p, info, chain, isNew } of found) {
    if (isNew && taken-- <= 0) continue;
    const state = await learnIdentity(env, chain);
    if (!state || state.id !== p) continue;
    learnt.push(p);
    if (isNew) brought.push(p);
    const profile = info.profile && (await checkProfile(info.profile, state));
    if (profile) {
      names.set(p, profile.name);
      await keepNewerProfile(db, p, info.profile, profile.at);
    }
  }
  await db.batch([
    ...(learnt.length ? [db.prepare("INSERT OR IGNORE INTO identity_hosts (person, host) SELECT value, ? FROM json_each(?)").bind(by, JSON.stringify(learnt))] : []),
    ...(brought.length ? [db.prepare(`UPDATE identities SET brought_at = ? WHERE brought_at IS NULL
      AND person IN (SELECT value FROM json_each(?))`).bind(now(), JSON.stringify(brought))] : []),
    ...(fresh ? [db.prepare("DELETE FROM learning WHERE day < ?").bind(day - 1)] : []),
  ]);
  return names;
}

/**
 * Takes room for up to `want` new people from `by`'s quotas, and says how many it got. Added to the counts first, in one
 * go, then whatever turns out to be over is given back: so two answers from `by` handled at once each count what the
 * other took, and can't both use the same room.
 * @param {D1Database} db @param {string} by @param {number} day @param {number} want
 * @param {(used: number, inAll: number) => number} leftAfter
 */
async function takeRoom(db, by, day, want, leftAfter) {
  const add = async (n) => (await db.batch([
    db.prepare("INSERT INTO learning (host, day, n) VALUES (?, ?, ?) ON CONFLICT(host, day) DO UPDATE SET n = n + excluded.n RETURNING n").bind(by, day, n),
    db.prepare("INSERT INTO learnt_by (host, n) VALUES (?, ?) ON CONFLICT(host) DO UPDATE SET n = n + excluded.n RETURNING n").bind(by, n),
  ])).map((r) => Number(/** @type {any} */ (r.results[0]).n));
  const [used, inAll] = await add(want);
  const got = Math.max(0, Math.min(want, leftAfter(used - want, inAll - want)));
  if (got < want) await add(got - want);
  return got;
}

const FORGET_AFTER = 30 * 86400;
const FORGET_A_DAY = 2000;

/**
 * Forgets people this site learnt only because a friend or group brought them (learnPeopleIn), once none of those is
 * left, at least 30 days after they were learnt, and nothing here still needs them: not a friend, a group, a group's
 * member, the owner of an identity this site keeps, or the owner here. Their identity, browser keys and documents seen
 * go. At most once a day (from Home), FORGET_A_DAY at a time (security review 2026-12 3m-2).
 * @param {Env} env
 */
export async function forgetPeople(env) {
  const db = env.DB;
  const at = now();
  const claimed = await db.prepare(`INSERT INTO settings (key, value) VALUES ('people_forgotten_at', ?1)
    ON CONFLICT(key) DO UPDATE SET value = ?1 WHERE CAST(value AS INTEGER) <= ?2`).bind(String(at), at - 86400).run();
  if (!claimed.meta.changes) return 0;
  await db.prepare(`DELETE FROM identity_hosts WHERE host NOT IN (SELECT identity FROM connections WHERE identity IS NOT NULL)
    AND host NOT IN (SELECT identity FROM groups WHERE identity IS NOT NULL)`).run();
  const { results } = await db.prepare(`SELECT person, chain FROM identities i WHERE brought_at IS NOT NULL AND brought_at < ?
    AND NOT EXISTS (SELECT 1 FROM identity_hosts h WHERE h.person = i.person)
    AND person NOT IN (SELECT identity FROM connections WHERE identity IS NOT NULL)
    AND person NOT IN (SELECT identity FROM groups WHERE identity IS NOT NULL)
    AND person NOT IN (SELECT identity FROM group_members WHERE identity IS NOT NULL)
    AND person NOT IN (${OWN_PERSON_SQL})
    LIMIT ?`).bind(at - FORGET_AFTER, FORGET_A_DAY).all();
  if (!results.length) return 0;
  const going = new Map(results.map((r) => [String(r.person), String(r.chain)]));
  // An identity kept here whose owner (a group's) would go reads as nothing without them: those owners stay.
  const { results: others } = await db.prepare(`SELECT json_extract(chain, '$[0].bytes') AS first FROM identities
    WHERE person NOT IN (SELECT value FROM json_each(?))`).bind(JSON.stringify([...going.keys()])).all();
  for (const r of others) {
    const owner = typeof r.first === "string" ? parseIdentity(fromB64url(r.first))?.owner : null;
    if (owner) going.delete(String(owner));
  }
  if (!going.size) return 0;
  const people = JSON.stringify([...going.keys()]);
  const fps = [];
  for (const chain of going.values()) {
    for (const d of parseChain(JSON.parse(chain)) ?? []) fps.push(await fingerprintOf("identity", d.bytes));
  }
  await db.batch([
    db.prepare("DELETE FROM known_delegations WHERE person IN (SELECT value FROM json_each(?))").bind(people),
    db.prepare("DELETE FROM identity_seen WHERE fp IN (SELECT value FROM json_each(?))").bind(JSON.stringify(fps)),
    db.prepare("DELETE FROM identities WHERE person IN (SELECT value FROM json_each(?))").bind(people),
  ]);
  return going.size;
}

/** Whether one of `records` (by `person`) checks against `chain` read as it is here, keeping nothing. */
async function wroteHere(env, chain, person, records, delegations) {
  const state = await readChain(env.DB, chain, await seenTimes(env.DB, chain));
  if (!state || state.id !== person || state.problem) return false;
  const delegationOf = async (key) => delegations?.[key]
    ?? await env.DB.prepare("SELECT bytes, proof FROM known_delegations WHERE key = ? AND person = ?").bind(key, person).first()
      .then((r) => (r ? { bytes: String(r.bytes), proof: JSON.parse(String(r.proof)) } : null));
  for (const { sent, at } of records) {
    const answer = await recordTrouble(sent, { identityOf: async (q) => (q === person ? state : null), delegationOf, at });
    if (answer?.got) return true;
  }
  return false;
}
