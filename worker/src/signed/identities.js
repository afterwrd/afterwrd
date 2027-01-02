// Other people's identities (docs/signed-conversations.md, section 1). This site serves its own owner's at
// /.well-known/afterwrd (owner/wellknown.js).
// Learning someone's identity checks every document (identitychain.js), notes when this site first saw each (the 7 days of
// a slow change run from then) and keeps the longest chain that reads cleanly. Where two versions of it disagree (a
// fork), the one its own site serves is kept, and one from anywhere else is dropped: a passkey that was ever in it can
// sign another version of any document from its time, long after it was removed, so a fork proves nothing against the
// owner (security review 2026-12 A4).
import { forked, moveOf, SLOW_SECONDS, groupOwnerOf, parseIdentity, readIdentity } from "./identitychain.js";
import { readBytesLimited, readLimited, siteOrigin } from "./sites.js";
import { b64url, decode, fingerprintOf, fromB64url } from "../../public/static/signed.js";
import { now } from "../base/util.js";
import { later } from "../base/later.js";

const MAX_CHAIN = 200;
const MAX_REPLY = 512 * 1024;
const FETCH_MS = 8000;
const GONE_SECONDS = 30 * 86400; // how long a move by someone known here waits when their old site can't confirm it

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
 * had taken effect there (confirmFrom; identitychain.js readIdentity), or null.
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
 * How `chain` reads here now: a group's with its owner's identity beside it, as this site knows them. Someone
 * else's waits for their own site to confirm each slow change (`firstSeen.confirmed`, from seenTimes; with none, nothing
 * slow takes effect); `own`: this site's own identity, which it decides by its own 7 days (or, for a move here, when
 * the old site confirmed it).
 * @param {D1Database} db @param {any[]} chain @param {((fp: string) => number) & { confirmed?: (fp: string) => number | null }} firstSeen
 * @param {number} [at] @param {{ own?: boolean }} [options]
 */
export async function readChain(db, chain, firstSeen, at = now(), { own = false } = {}) {
  const ownerId = groupOwnerOf(chain);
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
  if (groupOwnerOf(chain) && owner && !groupOwnerOf(owner)) await learnIdentity(env, owner);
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
  // effect here (caller.js), and Home says they're moving meanwhile.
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

/**
 * What a site's /.well-known/afterwrd says: {origin, chain, owner, settled} (decoded; `settled`: how many of its
 * documents have been decided there); "gone" if the site doesn't answer as an afterwrd site at all (it's been deleted);
 * null if it couldn't be asked, or said nothing that reads.
 * @param {Env} env @param {string} site @returns {Promise<{ origin: string, chain: any[], owner: any[] | null, settled: number } | "gone" | null>}
 */
export async function fetchServed(env, site) {
  const response = await fetch(`${site}/.well-known/afterwrd`, { redirect: "manual", signal: AbortSignal.timeout(FETCH_MS) }).catch(() => null);
  if (response?.status === 404 && !(await answersAsAfterwrd(env, site))) return "gone";
  if (!response?.ok) return null;
  const bytes = await readBytesLimited(response, MAX_REPLY).catch(() => new Uint8Array());
  const data = bytes.length ? decode(bytes) : null;
  const chain = parseChain(data?.chain);
  const settled = data?.settled;
  if (!chain || !Number.isSafeInteger(settled) || settled < 0 || settled > chain.length) return null;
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
  const known = Boolean(offered && (await env.DB.prepare("SELECT 1 FROM identities WHERE person = ?").bind(offered.id).first()));
  if (!offered || ![...offered.history.map((h) => h.doc), offered.pending].some((d) => d?.origin === site)) return null;
  if (signed) {
    // As it would read here once learnt (with what its own site says of a change waiting), without keeping it.
    let reads = await readOffered(env.DB, chain, owner, { confirmed: true });
    if (reads?.pending && (await confirmFrom(env, chain, answer, { known }))) reads = await readOffered(env.DB, chain, owner, { confirmed: true });
    if (!reads || reads.problem) return null;
    if (reads.current.origin !== site || !(await signed(reads))) {
      // A move there that's still waiting, and the call is signed by the site it's to: noted as first seen now, so its
      // wait runs (confirmFrom), but it isn't in effect.
      if (reads.pending?.origin === site && (await signed({ ...reads, current: reads.pending }))) await learnIdentity(env, chain, { owner, from: site });
      return null;
    }
  }
  let state = await learnIdentity(env, chain, { owner, from: site });
  // Any change waiting here that its own site has decided: read again with what it said.
  if (state && (await confirmFrom(env, chain, answer, { known }))) state = await learnIdentity(env, chain, { owner, from: site });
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
 * if the chain ends there: a person's site now. For someone this site knows already, only once the change has waited here
 * for GONE_SECONDS: that site's word is the mover's own, and a recovery code they've since replaced could have signed it, so
 * there's time for the real one to be heard from. Returns whether any was noted.
 * @param {Env} env @param {any[]} chain @param {Exclude<Awaited<ReturnType<typeof fetchServed>>, "gone" | null>} [given]
 * @param {{ known?: boolean }} [options] `known`: whether this site knew them before `given` was fetched
 */
export async function confirmFrom(env, chain, given, { known = true } = {}) {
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
    if (answer === "gone" && given && parseIdentity(chain.at(-1).bytes)?.origin === given.origin
      && (!known || now() - (await seenTimes(db, chain))(state.pendingFp) >= GONE_SECONDS)) answer = given;
    if (!answer || answer === "gone") break;
    const decided = answer.settled;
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

/**
 * Asks whether the change waiting in `state` has taken effect: their own site, and, if that leaves it waiting after
 * GONE_SECONDS, the site a move is to, which counts only if their own has gone (confirmFrom). Otherwise nothing would ever
 * ask there, and a friend whose old site was deleted would be waited for for good.
 * @param {Env} env @param {any} state as identityState gives it, with a change pending
 */
export async function askAboutMove(env, state) {
  await fetchIdentity(env, state.current.origin).catch(() => null);
  const left = await identityState(env, state.id, { confirming: false });
  if (!left?.pending || left.problem || left.pending.origin === left.current.origin) return;
  const firstSeen = Number(left.effectiveAt) - SLOW_SECONDS;
  if (now() >= firstSeen + GONE_SECONDS) await fetchIdentity(env, left.pending.origin).catch(() => null);
}

const CONFIRM_SECONDS = 3600;
/** person -> when this isolate last thought of asking about them (confirmLater). */
const askedHere = new Map();

/**
 * For a change waiting here past the 7 days this site gave it: asks the identity's own site whether it has taken effect
 * (confirmFrom), not more than hourly for anyone, after the answer has gone when there's a request to hand it to.
 * @param {Env} env @param {string} person
 */
async function confirmLater(env, person) {
  // (A thread with fifty comments by them asks the database once, not fifty times.)
  if ((askedHere.get(person) ?? 0) > now() - 60) return;
  if (askedHere.size >= 1000) askedHere.clear();
  askedHere.set(person, now());
  const asking = (async () => {
    const { meta } = await env.DB.prepare("UPDATE identities SET confirm_asked_at = ? WHERE person = ? AND COALESCE(confirm_asked_at, 0) < ?")
      .bind(now(), person, now() - CONFIRM_SECONDS).run();
    if (!meta?.changes) return;
    const state = await identityState(env, person, { confirming: false });
    if (state?.pending) await askAboutMove(env, state);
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
  const ownerId = groupOwnerOf(chain);
  let ownerState = null;
  if (ownerId) {
    ownerState = owner && !groupOwnerOf(owner) ? await readIdentity(owner, await seenTimes(db, owner), at) : null;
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
 * Whether the site at `origin` answers as an afterwrd site does (its public /_version, which every release has: {id}), for a site with no identity at /.well-known/afterwrd: one whose owner hasn't set up signing yet. A site that's gone answers nothing, or something else (Cloudflare's own 404 page).
 * @param {Env} env @param {string} origin
 */
export async function answersAsAfterwrd(env, origin) {
  const site = siteOrigin(origin, env);
  if (!site) return false;
  const response = await fetch(`${site}/_version`, { redirect: "manual", signal: AbortSignal.timeout(FETCH_MS) }).catch(() => null);
  if (!response?.ok) return false;
  const text = await readLimited(response, 1000).catch(() => ""); // no more than that is ever read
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

/** Lookups for checking records from another site: identities as known here; browser keys as `delegations` says. */
export const lookupsWith = (env, delegations) => ({
  identityOf: (person) => identityState(env, person),
  delegationOf: async (key) => delegations?.[key] ?? null,
});
