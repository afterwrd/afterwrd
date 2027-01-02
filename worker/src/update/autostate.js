// What automatic updates keep (the `auto_update` setting: on or off, the last run, a release that didn't take, the
// newest signed list seen), the lock that lets one run go at a time, and how long a release waits before sites take
// it. Read by Home, the Update page, friends' checks and getting back in, none of which need the run itself (auto.js).
import { DAY, HOUR, now, randomHex } from "../base/util.js";
import { getSetting, SETTING } from "../base/settings.js";

const WAIT_SECONDS = 3 * DAY; // a release has been out this long before sites take it by themselves…
const SECURITY_WAIT_SECONDS = DAY; // …or this long, if it fixes a security problem

// A security fix signed this long ago has had its chance: its wait, then a day for each site's daily run (at its own
// random time) to come round. Before then a site without it isn't behind, so nothing says so: not its own Home while
// automatic updates are on, nor a friend's check (checks.js).
export const FIX_SETTLED_SECONDS = SECURITY_WAIT_SECONDS + DAY + HOUR;

/**
 * How long a signed release waits before sites take it: none for a site whose owner chose to get updates first (for
 * people helping to test afterwrd: setEarly), so a problem shows there before it reaches everyone else.
 */
export const waitFor = (fixes, early) => (early ? 0 : fixes ? SECURITY_WAIT_SECONDS : WAIT_SECONDS);

export const LOCK_SECONDS = 360; // one run at a time (a run takes at most about four minutes; one cut off frees itself after this)

export const SETTINGS_KEY = SETTING.autoUpdate;

/** What the Update page and Home show, and what the run needs: {on, origin, cron, since, last, waiting, failed}. */
export async function autoState(db) {
  const raw = await getSetting(db, SETTINGS_KEY).catch(() => null);
  const state = raw ? JSON.parse(raw) : {};
  return { on: false, failed: [], ...state };
}

/**
 * Whether a signed list may be taken: never one older than the newest this site has seen, nor a different list with the
 * same `seq` (security review 2026-12 I1: a list signed from an older checkout had the same `seq` as one already out,
 * so it could undo a pull or drop a release). A newer one is noted. `state` is autoState's.
 * @param {D1Database} db @param {{ seq: number, hash: string }} list @param {any} state
 */
export async function listForward(db, list, state) {
  if (state.listSeq === list.seq && state.listHash === list.hash && (await autoState(db)).listSeq === list.seq) return true;
  // Compared with what's kept now, in the statement that changes it: `state` was read a while ago, and another run may
  // have seen a newer list since.
  const took = await db.prepare(`INSERT INTO settings (key, value) VALUES (?1, json_patch('{}', ?2))
    ON CONFLICT(key) DO UPDATE SET value = json_patch(settings.value, ?2)
    WHERE COALESCE(json_extract(settings.value, '$.listSeq'), 0) < ?3 OR (json_extract(settings.value, '$.listSeq') = ?3
      AND COALESCE(json_extract(settings.value, '$.listHash'), ?4) = ?4)`)
    .bind(SETTINGS_KEY, JSON.stringify({ listSeq: list.seq, listHash: list.hash }), list.seq, list.hash).run();
  return Boolean(took.meta.changes);
}

// Merged in one statement (JSON merge patch: a null removes that field), so writes from a run, its steps and the
// owner's page can't undo each other.
export async function saveState(db, change) {
  await db.prepare(`INSERT INTO settings (key, value) VALUES (?1, json_patch('{}', ?2))
    ON CONFLICT(key) DO UPDATE SET value = json_patch(settings.value, ?2)`).bind(SETTINGS_KEY, JSON.stringify(change)).run();
}

/** "Not now" on Home's offer. */
export const laterAuto = (env) => saveState(env.DB, { later: now() });

/** "Get updates first" on the Update page: on or off. */
export async function setEarly(env, on) {
  await saveState(env.DB, { early: on ? true : null });
}

/** When a run that's still going started (seconds), or null: for "already running" on the Update page. */
export async function runningSince(db) {
  const raw = await getSetting(db, SETTING.autoLock).catch(() => null);
  const since = Number.parseInt(String(raw), 10); // the lock is "<time>:<run>"
  return Number.isFinite(since) && since > now() - LOCK_SECONDS ? since : null;
}

/**
 * The lock one run at a time takes ("<time>:<run>"), if there isn't a fresh one: its run id, or null. Getting back in
 * through Cloudflare (recover.js) takes it too, as that makes a version live as well.
 */
export async function takeLock(db) {
  const run = randomHex().slice(0, 16);
  const taken = await db.prepare(`INSERT INTO settings (key, value) VALUES ('auto_lock', ?1)
    ON CONFLICT(key) DO UPDATE SET value = ?1 WHERE CAST(settings.value AS INTEGER) < ?2`).bind(`${now()}:${run}`, now() - LOCK_SECONDS).run();
  return taken.meta?.changes ? run : null;
}

/** Lets go of the lock, if it's still `run`'s. */
export async function releaseLock(db, run) {
  await db.prepare("DELETE FROM settings WHERE key = 'auto_lock' AND value LIKE ?").bind(`%:${run}`).run();
}
