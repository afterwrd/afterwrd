// Other people's identities (afterwrd 2: docs/signed-conversations.md, section 1), and this site's own, as others see it.
//   GET /.well-known/afterwrd   this site's owner's identity: every identity document, and nothing else (keys, the
//                               site's address, a recovery key: no name or picture). Public, so anyone can check
//                               something the owner signed, wherever they met it.
// Friends get the owner's signed profile (their name) with their posts (friendhost.js) and when making friends
// (connect.js), never on its own.
// Learning someone's identity checks every document (identity.js), notes when this site first saw each (the 7 days of
// a slow change run from then) and keeps the longest chain that reads cleanly. Where two versions of it disagree (a
// fork), the one its own site serves is kept, and one from anywhere else is dropped: a passkey that was ever in it can
// sign another version of any document from its time, long after it was removed, so a fork proves nothing against the
// owner (security review 2026-12 A4).
import { forked, moveOf, ownerOf, parseIdentity, readIdentity } from "./identity.js";
import { readBytesLimited, siteOrigin } from "./sites.js";
import { b64url, checkAs, decode, fingerprintOf, fromB64url } from "../public/static/signed.js";
import { checkDelegation } from "./identity.js";
import { json, now } from "./util.js";
import { later } from "./later.js";
import { dayOf } from "./limits.js";
import { keptStamp, recordTrouble } from "./records.js";

const MAX_CHAIN = 200;
const MAX_REPLY = 512 * 1024;
const FETCH_MS = 8000;

/** A chain as sent or stored ([{bytes: base64url, sig}]) decoded; null if it isn't one. */
export function parseChain(value) {
  if (!Array.isArray(value) || !value.length || value.length > MAX_CHAIN) return null;
  const chain = [];
  for (const d of value) {
    const bytes = typeof d?.bytes === "string" ? fromB64url(d.bytes) : null;
    if (!bytes || !d.sig || typeof d.sig !== "object") return null;
    chain.push({ bytes, sig: d.sig });
  }
  return chain;
}

const storedChain = (chain) => JSON.stringify(chain.map(({ bytes, sig }) => ({ bytes: b64url(bytes), sig })));

/**
 * When this site first saw each document of `chain`, as a lookup: now for any it hasn't. Nothing is noted here: only a
 * document that has read cleanly is (noteSeen), or anyone could hand this site a change's bytes, unsigned, days before
 * signing them, and so start its 7 days early. Beside it, `confirmed`: when the identity's own site said a slow change
 * had taken effect there (confirmFrom; identity.js readIdentity), or null.
 * @returns {Promise<((fp: string) => number) & { confirmed: (fp: string) => number | null }>}
 */
export async function seenTimes(db, chain) {
  const fps = await Promise.all(chain.map((d) => fingerprintOf("identity", d.bytes)));
  const at = now();
  const { results } = await db.prepare("SELECT fp, first_seen, confirmed_at FROM identity_seen WHERE fp IN (SELECT value FROM json_each(?))")
    .bind(JSON.stringify(fps)).all();
  const seen = new Map(results.map((r) => [String(r.fp), Number(r.first_seen)]));
  const confirmed = new Map(results.filter((r) => r.confirmed_at !== null).map((r) => [String(r.fp), Number(r.confirmed_at)]));
  return Object.assign((fp) => seen.get(fp) ?? at, { confirmed: (fp) => confirmed.get(fp) ?? null });
}

/** Notes now as when this site first saw each document of `chain` (one that has read cleanly), unless it saw it before. */
export async function noteSeen(db, chain) {
  const fps = await Promise.all(chain.map((d) => fingerprintOf("identity", d.bytes)));
  const at = now();
  await db.batch(fps.map((fp) => db.prepare("INSERT OR IGNORE INTO identity_seen (fp, first_seen) VALUES (?, ?)").bind(fp, at)));
}

/**
 * How `chain` reads here now: a group's (step 6) with its owner's identity beside it, as this site knows them. Someone
 * else's waits for their own site to confirm each slow change (`firstSeen.confirmed`, from seenTimes; with none, nothing
 * slow takes effect); `own`: this site's own identity, which it decides by its own 7 days (or, for a move here, when
 * the old site confirmed it).
 * @param {D1Database} db @param {any[]} chain @param {((fp: string) => number) & { confirmed?: (fp: string) => number | null }} firstSeen
 * @param {number} [at] @param {{ own?: boolean }} [options]
 */
export async function readChain(db, chain, firstSeen, at = now(), { own = false } = {}) {
  const ownerId = ownerOf(chain);
  const owner = ownerId ? await stateIn(db, ownerId) : null;
  if (ownerId && !owner) return null;
  return readIdentity(chain, firstSeen, at, { owner, confirmed: firstSeen.confirmed ?? (() => null), own });
}

/** The longest start of `chain` that reads without a problem, and how it reads; null if not even the first does. */
async function cleanest(db, chain, firstSeen, at) {
  const state = await readChain(db, chain, firstSeen, at);
  if (!state) return null;
  if (!state.problem) return { chain, state };
  // Read once more, up to the document with the problem (readIdentity says how far it got), to see how that reads alone.
  const clean = chain.slice(0, state.clean);
  const again = clean.length ? await readChain(db, clean, firstSeen, at) : null;
  return again && !again.problem ? { chain: clean, state: again } : null;
}

/**
 * Learns an identity from `chain` (decoded). Returns how it reads now; null if it isn't an identity at all. A group's
 * comes with its owner's (`owner`, decoded), learnt first. `from`: the site `chain` was fetched from, if it was. A
 * chain that disagrees with the one known here (a fork) replaces it only if `from` is the identity's own site, the
 * address in effect in the one known here; from anywhere else it's dropped, and the one known is kept.
 * @param {Env} env @param {any[]} chain @param {{ owner?: any[] | null, from?: string | null }} [options]
 */
export async function learnIdentity(env, chain, { owner = null, from = null } = {}) {
  const db = env.DB;
  if (ownerOf(chain) && owner && !ownerOf(owner)) await learnIdentity(env, owner);
  const firstSeen = await seenTimes(db, chain);
  const at = now();
  const found = await cleanest(db, chain, firstSeen, at);
  if (!found) return null;
  await noteSeen(db, found.chain);
  const { state } = found;
  const row = await db.prepare("SELECT chain, origin, moving_to, moving_at FROM identities WHERE person = ?").bind(state.id).first();
  const known = row && parseChain(JSON.parse(String(row.chain)));
  const fork = known && (await forked(known, found.chain));
  if (fork) {
    // Its own site decides: the address in effect in the chain known here, which nobody can change without that site
    // (a slow change waits for it to confirm: confirmFrom). Anyone else's version is dropped.
    const kept = await cleanest(db, known, await seenTimes(db, known), at);
    if (!from || from !== (kept?.state.current.origin ?? row.origin)) return kept && kept.state;
  } else if (known && known.length >= found.chain.length) {
    const kept = await cleanest(db, known, await seenTimes(db, known), at);
    // The same chain can read differently now: a change its own site has confirmed since (confirmFrom), a move among
    // them. A new address forgets the last check, as below.
    const move = kept && moveOf(kept.state);
    if (kept && (kept.state.current.origin !== row.origin || (move?.to ?? null) !== row.moving_to || (move?.at ?? null) !== row.moving_at)) {
      await db.prepare(`UPDATE identities SET origin_checked_at = CASE WHEN origin = ?1 THEN origin_checked_at END, origin = ?1,
        moving_to = ?2, moving_at = ?3 WHERE person = ?4`).bind(kept.state.current.origin, move?.to ?? null, move?.at ?? null, state.id).run();
    }
    return kept && kept.state;
  }
  // A change of address (waiting or done) is kept beside it: friends' sites switch to the new address when it's in
  // effect here (calls.js), and Home says they're moving meanwhile.
  const move = moveOf(state);
  // Its address is only its own claim until this site fetches it from there (fetchIdentity, origin_checked_at): a new
  // address forgets the last check (security review 2026-11 H1).
  await db.prepare(`INSERT INTO identities (person, origin, chain, updated_at, moving_to, moving_at) VALUES (?, ?, ?, ?, ?, ?)
    ON CONFLICT(person) DO UPDATE SET origin_checked_at = CASE WHEN identities.origin = excluded.origin THEN identities.origin_checked_at END,
      origin = excluded.origin, chain = excluded.chain, updated_at = excluded.updated_at,
      moving_to = excluded.moving_to, moving_at = excluded.moving_at`)
    .bind(state.id, state.current.origin, storedChain(found.chain), at, move?.to ?? null, move?.at ?? null).run();
  return state;
}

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
        const author = JSON.parse(new TextDecoder().decode(fromB64url(v.record)))?.author;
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
  const asked = Object.entries(people && typeof people === "object" ? people : {}).filter(([p]) => signers.has(p) && /^[A-Za-z0-9_-]{43}$/.test(p));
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
  const used = Number(today?.n ?? 0);
  const before = Number(ever?.n ?? 0) - used;
  const room = Math.min(MAX_NEW, Math.min(NEW_PER_DAY, Math.max(FIRST[kind] - before, AFTER[kind])) - used);
  let fresh = 0;
  const learnt = [], brought = [];
  for (const [p, info] of asked) {
    const chain = parseChain(info?.chain);
    if (!chain) continue;
    const isNew = !known.has(p);
    if (isNew) {
      if (fresh >= room || !(await wroteHere(env, chain, p, signers.get(p) ?? [], delegations))) continue;
      fresh++;
    }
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
    ...(fresh ? [
      db.prepare(`INSERT INTO learning (host, day, n) VALUES (?, ?, ?) ON CONFLICT(host, day) DO UPDATE SET n = n + excluded.n`).bind(by, day, fresh),
      db.prepare(`INSERT INTO learnt_by (host, n) VALUES (?, ?) ON CONFLICT(host) DO UPDATE SET n = n + excluded.n`).bind(by, fresh),
      db.prepare("DELETE FROM learning WHERE day < ?").bind(day - 1),
    ] : []),
  ]);
  return names;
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
    AND person NOT IN (SELECT person FROM own_identity)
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

/**
 * What a site's /.well-known/afterwrd says: {origin, chain, owner, settled} (decoded; `settled`: how many of its
 * documents have been decided there, null from a site older than 2.8.0); "gone" if the site doesn't answer as an
 * afterwrd site at all (it's been deleted); null if it couldn't be asked, or said nothing that reads.
 * @param {Env} env @param {string} site @returns {Promise<{ origin: string, chain: any[], owner: any[] | null, settled: number | null } | "gone" | null>}
 */
export async function fetchServed(env, site) {
  const response = await fetch(`${site}/.well-known/afterwrd`, { redirect: "manual", signal: AbortSignal.timeout(FETCH_MS) }).catch(() => null);
  if (response?.status === 404 && !(await answersAsAfterwrd(env, site))) return "gone";
  if (!response?.ok) return null;
  const bytes = await readBytesLimited(response, MAX_REPLY).catch(() => new Uint8Array());
  const data = bytes.length ? decode(bytes) : null;
  const chain = parseChain(data?.chain);
  if (!chain) return null;
  const settled = Number.isSafeInteger(data.settled) && data.settled >= 0 && data.settled <= chain.length ? data.settled : null;
  return { origin: site, chain, owner: parseChain(data?.owner), settled };
}

/**
 * Fetches the identity a site's address gives, learns it, and checks it names that address; null if not. For a caller's
 * address (hostingKeyFor), `signed` says whether the call checks with the identity as that address gives it: nothing
 * is learnt or kept unless it does, so a call nobody signed can't make this site take anything from an address of the
 * caller's choosing (security review 2026-12 A4).
 * @param {Env} env @param {string} origin @param {{ signed?: ((state: any) => Promise<boolean>) | null }} [options]
 */
export async function fetchIdentity(env, origin, { signed = null } = {}) {
  const site = siteOrigin(origin, env);
  if (!site) return null;
  const answer = await fetchServed(env, site);
  if (!answer || answer === "gone") return null;
  const { chain, owner } = answer;
  // Learnt only if it's that site's to give: an identity that has been at that address (now, before a move, or moving
  // there). Otherwise any site could hand this one someone else's chain, as if from them.
  const offered = await readOffered(env.DB, chain, owner);
  if (!offered || ![...offered.history.map((h) => h.doc), offered.pending].some((d) => d?.origin === site)) return null;
  if (signed) {
    // As it would read here once learnt (with what its own site says of a change waiting), without keeping it.
    let reads = await readOffered(env.DB, chain, owner, { confirmed: true });
    if (reads?.pending && (await confirmFrom(env, chain, answer))) reads = await readOffered(env.DB, chain, owner, { confirmed: true });
    if (!reads || reads.problem || reads.current.origin !== site || !(await signed(reads))) return null;
  }
  let state = await learnIdentity(env, chain, { owner, from: site });
  // Any change waiting here that its own site has decided: read again with what it said.
  if (state && (await confirmFrom(env, chain, answer))) state = await learnIdentity(env, chain, { owner, from: site });
  if (!state || state.current.origin !== site) return null;
  // Only the first time: fetched again with nothing new, it writes nothing.
  await env.DB.prepare("UPDATE identities SET origin_checked_at = ? WHERE person = ? AND origin_checked_at IS NULL").bind(now(), state.id).run();
  return state;
}

/**
 * Asks the identity's own site about each slow change in `chain` that's waiting here (security review 2026-11 M1), and
 * notes as confirmed each it says has taken effect there: in its chain, among those it has decided (`settled`), and
 * not cancelled right after. Its own site is the one at the address in effect before the change, the only place the
 * owner can cancel it. If that site has gone (deleted after a move), the site `given` answered for is asked instead,
 * if the chain ends there: a person's site now. Returns whether any was noted.
 * @param {Env} env @param {any[]} chain @param {Exclude<Awaited<ReturnType<typeof fetchServed>>, "gone" | null>} [given]
 */
export async function confirmFrom(env, chain, given) {
  const db = env.DB;
  /** @type {Map<string, Awaited<ReturnType<typeof fetchServed>>>} */
  const asked = new Map(given ? [[given.origin, given]] : []);
  const ask = async (origin) => {
    if (!asked.has(origin)) asked.set(origin, asked.size < 3 ? await fetchServed(env, origin) : null);
    return asked.get(origin);
  };
  let noted = false;
  for (let tries = 0; tries < 4; tries++) {
    const state = await readChain(db, chain, await seenTimes(db, chain), now());
    if (!state?.pending) break;
    let answer = await ask(state.current.origin);
    if (answer === "gone" && given && parseIdentity(chain.at(-1).bytes)?.origin === given.origin) answer = given;
    if (!answer || answer === "gone") break;
    // A site older than 2.8.0 doesn't say: every document but its last has been decided there (it adds one only to a
    // chain that reads cleanly, so never after a change still waiting).
    const decided = answer.settled ?? answer.chain.length - 1;
    const seq = state.pending.seq;
    const there = answer.chain[seq];
    const next = answer.chain[seq + 1] && parseIdentity(answer.chain[seq + 1].bytes);
    if (seq >= decided || !there || (await fingerprintOf("identity", there.bytes)) !== state.pendingFp || next?.cancels === state.pendingFp) break;
    const at = now();
    await db.prepare(`INSERT INTO identity_seen (fp, first_seen, confirmed_at) VALUES (?, ?, ?)
      ON CONFLICT(fp) DO UPDATE SET confirmed_at = COALESCE(identity_seen.confirmed_at, excluded.confirmed_at)`).bind(state.pendingFp, at, at).run();
    noted = true;
  }
  return noted;
}

const CONFIRM_SECONDS = 3600;
/** person -> when this isolate last thought of asking about them (confirmLater). */
const askedHere = new Map();

/**
 * For a change waiting here past the 7 days this site gave it: asks the identity's own site whether it has taken effect
 * (confirmFrom), not more than hourly for anyone, after the answer has gone when there's a request to hand it to.
 * @param {Env} env @param {string} person
 */
export async function confirmLater(env, person) {
  // (A thread with fifty comments by them asks the database once, not fifty times.)
  if ((askedHere.get(person) ?? 0) > now() - 60) return;
  if (askedHere.size >= 1000) askedHere.clear();
  askedHere.set(person, now());
  const asking = (async () => {
    const { meta } = await env.DB.prepare("UPDATE identities SET confirm_asked_at = ? WHERE person = ? AND COALESCE(confirm_asked_at, 0) < ?")
      .bind(now(), person, now() - CONFIRM_SECONDS).run();
    if (!meta?.changes) return;
    const state = await identityState(env, person, { confirming: false });
    if (state?.pending) await fetchIdentity(env, state.current.origin);
  })().catch(() => null);
  if (!later(asking)) await asking;
}

/**
 * How `chain` (with a group's `owner` chain beside it) reads here, keeping nothing: as its own site would read it, or,
 * with `confirmed`, as a reader does (identityState), up to any problem.
 * @param {D1Database} db @param {any[]} chain @param {any[] | null} owner @param {{ confirmed?: boolean }} [options]
 */
async function readOffered(db, chain, owner, { confirmed = false } = {}) {
  const at = now();
  const ownerId = ownerOf(chain);
  let ownerState = null;
  if (ownerId) {
    ownerState = owner && !ownerOf(owner) ? await readIdentity(owner, await seenTimes(db, owner), at) : null;
    if (ownerState?.id !== ownerId) ownerState = await stateIn(db, ownerId);
    if (!ownerState) return null;
  }
  const read = async (c) => {
    const firstSeen = await seenTimes(db, c);
    return readIdentity(c, firstSeen, at, { owner: ownerState, confirmed: confirmed ? firstSeen.confirmed : null });
  };
  const state = await read(chain);
  if (!confirmed || !state?.problem) return state;
  return state.clean ? read(chain.slice(0, state.clean)) : null;
}

/**
 * Whether the site at `origin` answers as an afterwrd site does (its public /_version, which every release since
 * 0.17 has: {id}), for a site with no identity at /.well-known/afterwrd: one whose owner hasn't set up signing yet. A site that's gone answers nothing, or something else (Cloudflare's own 404 page).
 * @param {Env} env @param {string} origin
 */
export async function answersAsAfterwrd(env, origin) {
  const site = siteOrigin(origin, env);
  if (!site) return false;
  const response = await fetch(`${site}/_version`, { redirect: "manual", signal: AbortSignal.timeout(FETCH_MS) }).catch(() => null);
  if (!response?.ok) return false;
  const text = await response.text().catch(() => "");
  if (text.length > 1000) return false;
  try {
    const data = JSON.parse(text);
    return Boolean(data) && typeof data === "object" && !Array.isArray(data) && "id" in data;
  } catch {
    return false;
  }
}

/**
 * How `person`'s identity reads now, from what this site knows (null if it knows nothing of them). A change waiting
 * past the 7 days this site gave it has its own site asked about it (confirmLater), unless `confirming` is false.
 * @param {Env} env @param {string} person @param {{ confirming?: boolean }} [options]
 */
export async function identityState(env, person, { confirming = true } = {}) {
  const state = await stateIn(env.DB, person);
  if (confirming && state?.pending && now() >= state.effectiveAt) await confirmLater(env, person);
  return state;
}

/** identityState, from the database alone. @param {D1Database} db @param {string} person */
async function stateIn(db, person) {
  const row = await db.prepare("SELECT chain FROM identities WHERE person = ?").bind(person).first();
  const chain = row && parseChain(JSON.parse(String(row.chain)));
  if (!chain) return null;
  return readChain(db, chain, await seenTimes(db, chain), now());
}

// Fetching someone's identity again because a call didn't check with the key known (hostingKeyFor `again`, and a
// group's refetchLater): at most every 10 minutes for each person, counted in this object's memory so it writes
// nothing, and REFETCH_A_DAY a day for the whole site (table `refetches`), so naming people this site knows in calls
// nobody signed can't make it write and fetch without end (security review 2026-12 3m-3). Before, each time wrote
// `updated_at`, which also put that person in every friend's next answer (friendhost.js learntSince).
const REFETCH_SECONDS = 600;
const REFETCH_A_DAY = 300;
/** @type {Map<string, number>} person -> when last fetched again */
const refetched = new Map();

/** Whether `person`'s identity may be fetched again now (see above); counts it if so. */
export async function mayRefetch(env, person) {
  const at = now();
  if ((refetched.get(person) ?? 0) > at - REFETCH_SECONDS) return false;
  if (refetched.size >= 10_000) for (const [p, t] of refetched) if (t <= at - REFETCH_SECONDS) refetched.delete(p);
  const day = dayOf(at);
  const took = await env.DB.prepare(`INSERT INTO refetches (id, day, n) VALUES (1, ?1, 1)
    ON CONFLICT(id) DO UPDATE SET n = CASE WHEN day = ?1 THEN n + 1 ELSE 1 END, day = ?1 WHERE day != ?1 OR n < ?2 RETURNING n`)
    .bind(day, REFETCH_A_DAY).first();
  if (!took) return false;
  refetched.set(person, at);
  return true;
}

/**
 * The hosting key `person` signs calls from `from` with: from what's known, or by fetching their identity from there.
 * `verifies(key)`: whether the call checks with a key; what's fetched is learnt only if the call checks with it.
 * @param {Env} env @param {string} person @param {string} from
 * With `learnLater`, an identity not yet known from that address is fetched only after the answer has gone (null now):
 * for calls whose refusal must take the same time whoever they name (connect.js ask, security review 2026-12 C1).
 * @param {{ again?: boolean, verifies?: ((key: string) => Promise<boolean>) | null, learnLater?: boolean }} [options]
 */
export async function hostingKeyFor(env, person, from, { again = false, verifies = null, learnLater = false } = {}) {
  const row = await env.DB.prepare("SELECT chain, updated_at, origin, origin_checked_at FROM identities WHERE person = ?").bind(person).first();
  const signed = verifies && (async (state) => state.id === person && (await verifies(state.current.hosting)));
  // Asked again (a signature that didn't check with the key known): fetched afresh, within mayRefetch's limits, so bad
  // signatures can't make this site fetch from them over and over.
  if (again) {
    if (!row || !(await mayRefetch(env, person))) return null;
    const refresh = fetchIdentity(env, from, { signed }).catch(() => null);
    // Fetched after the answer has gone, when there's a request to hand it to: how long a refused call takes then says
    // nothing about whether the caller named someone this site knows (a friend, a member). They're let in next time.
    if (later(refresh)) return null;
    const fetched = await refresh;
    return fetched?.id === person ? fetched.current.hosting : null;
  }
  // Known without asking only once this site has fetched the identity from that very address: an identity's address
  // is otherwise just what it says of itself, and anyone can make one that names someone else's site (security review
  // 2026-11 H1). Otherwise it's fetched from there, which is what the real site at that address says.
  const confirmed = row && row.origin_checked_at && row.origin === from;
  const known = confirmed ? await keyIfKnown(env.DB, row, from) : null;
  if (known) return known;
  if (learnLater) {
    // Learnt only if the call checks with it; the caller asks again a few seconds later (connect.js askToBeFriends).
    if (!later(fetchIdentity(env, from, { signed }).catch(() => null))) await fetchIdentity(env, from, { signed }).catch(() => null);
    return null;
  }
  const fetched = await fetchIdentity(env, from, { signed });
  return fetched?.id === person ? fetched.current.hosting : null;
}

/**
 * The hosting key `person` signs calls from `from` with, from what this site knows alone (it fetches nothing); or null.
 * The address may be only the identity's own claim: only for calls whose content is checked for itself (a mention
 * receipt carries the writer's own signed comment), never to say who a caller is (hostingKeyFor).
 */
export async function knownHostingKey(env, person, from) {
  const row = await env.DB.prepare("SELECT chain FROM identities WHERE person = ?").bind(person).first();
  return row ? keyIfKnown(env.DB, row, from) : null;
}

async function keyIfKnown(db, row, from) {
  const chain = parseChain(JSON.parse(String(row.chain)));
  const state = chain && (await readChain(db, chain, await seenTimes(db, chain), now()));
  return state && !state.problem && state.current.origin === from ? state.current.hosting : null;
}

// A signed profile dated further ahead than this isn't taken: its time is the signer's word, and one dated years ahead
// would stay the newest for good, so nothing the person signs later would ever replace it (security review 2026-11 L6).
const PROFILE_AHEAD = 600;

/**
 * Whether a signed profile ({bytes, key, signature, delegation: {bytes, proof}, stamp}) is `state`'s person's, as signed
 * by one of their browser keys while it was allowed to, and kept by their site (`stamp`; needed from STAMPS_REQUIRED).
 * Returns the profile ({name, at}) or null.
 */
export async function checkProfile(envelope, state, clock = now()) {
  const bytes = typeof envelope?.bytes === "string" ? fromB64url(envelope.bytes) : null;
  const profile = bytes && decode(bytes);
  if (!profile || profile.v !== 2 || profile.kind !== "profile" || profile.person !== state.id || typeof profile.name !== "string"
    || !Number.isSafeInteger(profile.at) || profile.at > clock + PROFILE_AHEAD) return null;
  // Its owner's site's stamp, when it kept it (security review 2026-12 A3): the delegation is checked then, not at the
  // time its signer wrote in it, so a browser signed out (or a removed passkey's) can't date one to before.
  const stamped = await keptStamp(envelope.stamp, "profile", bytes, state, clock);
  if (stamped === false || (stamped !== null && profile.at > stamped + PROFILE_AHEAD)) return null;
  const delegation = typeof envelope.delegation?.bytes === "string" ? fromB64url(envelope.delegation.bytes) : null;
  const key = delegation && (await checkDelegation(delegation, envelope.delegation.proof, state, stamped ?? profile.at));
  if (!key || key !== envelope.key || !(await checkAs("profile", key, bytes, envelope.signature))) return null;
  return { name: profile.name.slice(0, 100), at: profile.at };
}

/**
 * Keeps `profile` (checked: checkProfile gave `at`) as `person`'s signed name, unless the one kept is as new or newer:
 * anyone passing on an old signed profile can't put back an old name. Whether it was kept.
 */
export async function keepNewerProfile(db, person, profile, at) {
  const row = await db.prepare("SELECT profile FROM identities WHERE person = ?").bind(person).first();
  if (!row) return false;
  let kept = null;
  try { kept = row.profile ? decode(fromB64url(JSON.parse(String(row.profile)).bytes))?.at : null; } catch {}
  if (Number.isSafeInteger(kept) && kept >= at) return false;
  // Only if no one kept another meanwhile.
  const { meta } = await db.prepare("UPDATE identities SET profile = ? WHERE person = ? AND profile IS ?")
    .bind(JSON.stringify(profile), person, row.profile ?? null).run();
  return Number(meta?.changes ?? 0) > 0;
}

/** GET /.well-known/afterwrd; null for anything else. */
export async function handleIdentity(request, env, url) {
  if (request.method !== "GET") return null;
  if (url.pathname === "/.well-known/afterwrd") {
    const row = await env.DB.prepare("SELECT chain FROM own_identity WHERE id = 1").first();
    if (!row) return json({ error: "Not found." }, 404);
    // A group's site (step 6) gives its owner's identity too, which a reader needs to check the group's.
    const chain = JSON.parse(String(row.chain));
    const decoded = parseChain(chain);
    const ownerId = ownerOf(decoded);
    const owner = ownerId && (await env.DB.prepare("SELECT chain FROM identities WHERE person = ?").bind(ownerId).first());
    // How many of its documents have been decided here (all but a change still waiting): other sites wait for this
    // site to say a change has taken effect before it does there (confirmFrom; security review 2026-11 M1).
    const state = decoded && (await readChain(env.DB, decoded, await seenTimes(env.DB, decoded), now(), { own: true }));
    const settled = state && !state.problem ? decoded.length - (state.pending ? 1 : 0) : 0;
    const response = json({ v: 2, chain, settled, ...(owner && { owner: JSON.parse(String(owner.chain)) }) });
    response.headers.set("Cache-Control", "public, max-age=60");
    response.headers.set("Access-Control-Allow-Origin", "*");
    return response;
  }
  return null;
}
