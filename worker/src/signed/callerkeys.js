// The hosting key a caller signs its call with (caller.js and the calls that check a caller): from what this site knows,
// or by fetching the caller's identity from the address the call came from, within limits on how often (mayRefetch).
import { now } from "../base/util.js";
import { later } from "../base/later.js";
import { dayOf } from "../base/limits.js";
import { parseIdentity } from "./identitychain.js";
import { fetchIdentity, parseChain, readChain, seenTimes } from "./identities.js";

// Fetching someone's identity again because a call didn't check with the key known (hostingKeyFor `again`, and a
// group's refetchLater): at most every 10 minutes for each person, counted in this object's memory so it writes
// nothing, and REFETCH_A_DAY a day for the whole site (table `refetches`), so naming people this site knows in calls
// nobody signed can't make it write and fetch without end (security review 2026-12 3m-3). It doesn't write
// `updated_at`: that would put the person in every friend's next answer (listhost.js learntSince).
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
 * With `learnLater`, an identity not yet known from that address is fetched only after the answer has gone (null now):
 * for calls whose refusal must take the same time whoever they name (connect.js ask, security review 2026-12 C1).
 * @param {Env} env @param {string} person @param {string} from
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
    // Learnt only if the call checks with it; the caller asks again a few seconds later (friendship.js askToBeFriends).
    const learn = fetchIdentity(env, from, { signed }).catch(() => null);
    if (!later(learn)) await learn;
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

/**
 * The hosting key `person`'s identity gives the site they're moving to (`from`), before the move is in effect here: only to
 * tell that site it's early (caller.js friendCalling). Fetches nothing.
 * @param {Env} env @param {string} person @param {string} from
 */
export async function movingHostingKey(env, person, from) {
  const row = await env.DB.prepare("SELECT chain FROM identities WHERE person = ? AND moving_to = ?").bind(person, from).first();
  const docs = row ? (parseChain(JSON.parse(String(row.chain))) ?? []).map((d) => parseIdentity(d.bytes)) : [];
  return docs.findLast((d) => d?.origin === from)?.hosting ?? null;
}

async function keyIfKnown(db, row, from) {
  const chain = parseChain(JSON.parse(String(row.chain)));
  const state = chain && (await readChain(db, chain, await seenTimes(db, chain), now()));
  return state && !state.problem && state.current.origin === from ? state.current.hosting : null;
}
