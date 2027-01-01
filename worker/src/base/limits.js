// Limits that go by time: rate limits' windows, the day the daily allowances count in (allowances.js), the account's
// daily figures, and today's usage counters. Other sites' signed answers are held to each list's caps instead (lists.js).
import { DAY, now } from "./util.js";

// A scale test (test/scale: self-hosted, with TEST_SCALE) squeezes a day into an hour or a few, so its rate limits' short
// windows (ten minutes, an hour) shrink by the same factor (TEST_SQUEEZE), or they'd bite that many times sooner than
// for real; so do the hourly pulls of friends' and groups' sites (friendcopies.js, groupcopies.js) and the background
// checks' schedule (sentchecks.js), so the squeezed day does a day's work; and the daily limits' day (allowances, caps)
// is the squeezed one. Set by timing.js scaleTest, the only place
// that knows a site is a scale test's; each site runs in its own isolate there, so this is that site's. Always 1
// anywhere else.
let squeeze = 1;
/** @param {Record<string, any>} env */
export function squeezeFrom(env) {
  const factor = env?.TEST_SCALE && env.HOSTING === "self" ? Number(env.TEST_SQUEEZE) : 1;
  squeeze = factor > 1 ? factor : 1;
  // The daily limits' day too, so a squeezed day's limits are a day's, and the days before it (setting up) don't count.
  if (squeeze > 1) daySeconds = Math.round(DAY / squeeze);
}
/** A rate limit's window (seconds), as long as it is, or shorter in a squeezed scale test (see above). */
export const rateWindow = (seconds) => Math.max(1, Math.round(seconds / squeeze));

// --- Daily limits (PROTOCOL.md 2.6) ----------------------------------------------
//
// calls, rows: each caller's allowance on this site a day (allowances.js), by their identity: 2% of the account's
//   requests and 1% of its reads. written: the rows a caller's calls, and this site's pulls from them, may have this
//   site write a day, 10% of the account's (security review 2026-12 3m-3: one budget for everything a friend or group
//   causes, rather than a cap for each route). records: the records one writer's site may leave here a day, across every post (on
//   top of 20 an item: lists.js). notices, pushes: what one writer may set off on the owner's Notifications, and on
//   their phones, a day, across every friend's site and group (notes.js).
export const LIMITS = { calls: 2000, rows: 50_000, written: 10_000, records: 200, notices: 20, pushes: 5 };
// The free plan's daily limits for a whole Cloudflare account, which the busy-account warning measures against.
export const ACCOUNT = { requests: 100_000, read: 5_000_000, written: 100_000 };
let daySeconds = DAY;

// --- Lengths and windows a page and the code that enforces them both need ----------------------------------------------
// (A view may read a constant from here and nothing else outside views/: docs/architecture.md.)
/** How long a post's words may be (a comment's is MAX_COMMENT). */
export const MAX_POST_TEXT = 5000;
export const MAX_COMMENT = 2000;
/** How long a post's or comment's words can still be changed (lists.js), if nobody has answered since. */
export const EDIT_SECONDS = 15 * 60;
/** A report's note, and a word back to whoever raised it (reports.js). */
export const MAX_REPORT_NOTE = 500;
export const MAX_REPORT_WORD = 300;

// --- A group's sizes: its own site holds to them, and members' sites (and their pages) go by them ----------------------
/** A group's members, besides its owner (docs/signed-conversations.md: up to 1,000 members). */
export const MAX_MEMBERS = 1000;
/**
 * The member cap: MAX_MEMBERS, or in a scale test (self-hosted, with TEST_SCALE) whatever TEST_MAX_MEMBERS says.
 * @param {Record<string, any>} env
 */
export const maxMembers = (env) => (env.TEST_SCALE && env.HOSTING === "self" && Number(env.TEST_MAX_MEMBERS)) || MAX_MEMBERS;
// A post's photos: each is two files for the group's site to copy from the member's, in the one request: 40 calls out,
// within the free plan's 50.
export const MAX_GROUP_PHOTOS = 20;
export const MAX_GROUP_NAME = 100;
export const MAX_GROUP_RULES = 2000;
export const MAX_GROUP_ABOUT = 1000;
/** Posts pinned to the top of a group's page. */
export const MAX_PINNED = 3;
export const MAX_ALBUMS = 100;
export const MAX_ALBUM_TITLE = 100;
/** An album's id, as the group's site makes them. */
/** Another site's "taken at", for a post, edit or comment, no later than this ahead of now: pages sort by it, and show it. */
export const TAKEN_AHEAD = 86400;

export const ALBUM_RE = /^[A-Za-z0-9_-]{16}$/;

/**
 * Local test sites only (testing.js applyTestSettings, its only caller): smaller limits (TEST_LIMITS, as "calls=40,records=3") and a
 * shorter day (TEST_DAY_SECONDS), so a test can reach them and see a day end.
 * @param {Record<string, any>} env
 */
export function testLimits(env) {
  for (const pair of String(env.TEST_LIMITS ?? "").split(",")) {
    const [name, value] = pair.split("=");
    if (name in LIMITS && Number.isSafeInteger(Number(value)) && Number(value) > 0) LIMITS[name] = Number(value);
  }
  const day = Number(env.TEST_DAY_SECONDS);
  if (Number.isSafeInteger(day) && day > 0) daySeconds = day;
}

/** The day `at` (seconds) is in: UTC days, as Cloudflare's limits are. */
export const dayOf = (at = now()) => Math.floor(at / daySeconds);
/** When the day after `at`'s starts. */
export const nextDayAt = (at = now()) => (dayOf(at) + 1) * daySeconds;
/** Seconds in a day (shorter on a test site). */
export const daySecondsNow = () => daySeconds;

// What this object has done today, counted in memory, so counting costs nothing: requests answered, and rows read and
// written by SQLite (sqlite.js). `saved`: how much of it is in the `usage` table already (allowances.js keepCounts);
// `earlier`: a previous day's not yet saved, when the day turned over before it was.
export const usage = { day: -1, requests: 0, read: 0, written: 0, saved: { requests: 0, read: 0, written: 0 }, earlier: /** @type {any[]} */ ([]) };
function usageToday() {
  const day = dayOf();
  if (usage.day !== day) {
    const { requests, read, written, saved } = usage;
    if (usage.day >= 0 && (requests > saved.requests || read > saved.read || written > saved.written)) {
      usage.earlier.push({ day: usage.day, requests: requests - saved.requests, read: read - saved.read, written: written - saved.written });
    }
    Object.assign(usage, { day, requests: 0, read: 0, written: 0, saved: { requests: 0, read: 0, written: 0 } });
  }
  return usage;
}
/** A request answered by this object. */
export function countRequest() { usageToday().requests++; }
/** Rows SQLite read and wrote for one statement (sqlite.js runStatements). */
export function countRows(read, written) {
  const u = usageToday();
  u.read += Number(read) || 0;
  u.written += Number(written) || 0;
}
