// Brings the database up to date on the first request each Worker instance handles, so a site set up from the
// installer (or updated) never needs wrangler. Uses wrangler's own bookkeeping table (d1_migrations), as it always has.
//
// A migration is a .sql file in migrations/, run as one batch (one transaction), recorded in the same batch. A new
// site's database starts from 0000_baseline.sql: 87 earlier migrations, folded into one. A site that had all 87 already
// has what the baseline makes, so it's recognised by their names (FOLDED) and goes on from there. One with some of
// them but not all is too old for this version, which
// changes nothing in it and says so (TooOld; health in auto.js), so an update to here is put back (auto.js
// switchCarefully) and the site keeps running the version it had.
//
// Migrations may change anything, not only add: a release can rename, reshape or drop tables. So an older version can
// find itself on a database a newer one has already changed: while an update spreads (Cloudflare takes a few minutes
// to send everyone to the new version), or if an update is undone. It knows, because the database lists a migration
// it has never heard of (databaseIsNewer); it then shows "being updated" and writes nothing (app.js), and an update
// that has got that far is never undone (switch.js switchCarefully).
import baseline from "../../migrations/0000_baseline.sql";
import m0088 from "../../migrations/0088_pinned_albums.sql";
import m0089 from "../../migrations/0089_check_codes.sql";
import m0090 from "../../migrations/0090_members_asked.sql";
import m0091 from "../../migrations/0091_unused_files.sql";
import pkg from "../../package.json";
import { getSetting, removeSetting, SETTING, setSetting } from "./settings.js";
import { statements } from "./statements.js";
import { now } from "./util.js";
import { isLaterVersion } from "./version.js";

/** What the baseline stands for: the names of the 87 migrations folded into it, as a site that ran them lists them. */
export const FOLDED = [
  "0001_schema.sql", "0002_groups.sql", "0003_events.sql", "0004_friend_answers.sql",
  "0005_site_checks.sql", "0006_check_site_fixed.sql", "0007_friend_asks.sql", "0008_checked.sql",
  "0009_check_requests.sql", "0010_messages.sql", "0011_group_chats.sql", "0012_polls.sql",
  "0013_one_set_of_tables", "0014_updates.sql", "0015_editing.sql", "0016_friend_checks.sql",
  "0017_personal_events.sql", "0018_answer_limits.sql", "0019_no_messages.sql", "0020_friend_copies.sql",
  "0021_mentions.sql", "0022_day_index.sql", "0023_feed_copies.sql", "0024_group_counts",
  "0025_feed_changed", "0026_keys.sql", "0027_enrolment.sql", "0028_identities.sql",
  "0029_lists.sql", "0030_items.sql", "0031_friend_items.sql", "0032_notices.sql",
  "0033_polls_events.sql", "0034_signed_friends.sql", "0035_move.sql", "0036_mention_receipts.sql",
  "0037_group_identity.sql", "0038_group_members.sql", "0039_group_items.sql", "0040_groups_signed.sql",
  "0041_checks_names_blocks.sql", "0042_limits.sql", "0043_scale_indexes.sql", "0044_learnt",
  "0045_crossover.sql", "0046_bringing_over.sql", "0047_bringing_comments.sql", "0048_bringing_groups.sql",
  "0049_bringing_group_history.sql", "0050_invited_lists.sql", "0051_no_enrolment.sql", "0052_learning.sql",
  "0053_comment_counts.sql", "0054_comments_off.sql", "0055_mutes.sql", "0056_reports.sql",
  "0057_group_safety.sql", "0058_asking_through.sql", "0059_friends_see.sql", "0060_copy_allowance.sql",
  "0061_photo_tries.sql", "0062_lists_deleted.sql", "0063_introduce_log.sql", "0064_links_asked.sql",
  "0065_no_check_links.sql", "0066_post_audiences.sql", "0067_older_posts.sql", "0068_errors.sql",
  "0069_likes.sql", "0070_birthdays.sql", "0071_labels.sql", "0072_diary.sql",
  "0073_pinned.sql", "0074_albums.sql", "0075_afterwrd_1_gone", "0076_identity_confirmed.sql",
  "0077_facebook_removed.sql", "0078_no_freezing.sql", "0079_copies_kept.sql", "0080_group_word.sql",
  "0081_members_changed", "0082_likes_index.sql", "0083_refetches.sql", "0084_people_brought.sql",
  "0085_introductions_dismissed.sql", "0086_share_counts.sql", "0087_allowance_writes.sql",
];
const BASELINE = "0000_baseline.sql";

// Every migration after the baseline, in order. A new migration needs adding here too.
const MIGRATIONS = [
  ["0088_pinned_albums.sql", m0088],
  ["0089_check_codes.sql", m0089],
  ["0090_members_asked.sql", m0090],
  ["0091_unused_files.sql", m0091],
];
const VERSION = pkg.version;
/** The database this code makes: its newest migration. Two sites have the same tables exactly when this matches. */
export const DATABASE = MIGRATIONS.at(-1)[0];
// A migration that failed, kept so the version left running can say so (the Update page): {version, migration, error, at}.
export const PROBLEM_KEY = SETTING.updateProblem;

const KNOWN = new Set([...FOLDED, BASELINE, ...MIGRATIONS.map(([name]) => name)]);
const RECHECK_MS = 30_000; // how often a version looks again (and every time, once it's found one newer)
let ready = null;
let newer = false;
let checkedAt = 0;

/** A database too old for this version (some of the folded migrations, not all): it can't bring it up to date. */
export class TooOld extends Error {
  constructor() {
    super("This site's database is from a version of afterwrd before 2.11, too old for this one to update, so nothing in it"
      + " was changed. Email hello@afterwrd.app for help.");
  }
}

/** Whether the database has had a migration this version doesn't know: a newer version has changed it. */
export async function databaseIsNewer(env) {
  if (newer || Date.now() - checkedAt > RECHECK_MS) await checkNewer(env);
  return newer;
}

/** Asks the database afresh (say, after something failed): has a newer version changed it since this one started? */
export async function checkNewer(env) {
  const { results } = await env.DB.prepare("SELECT name FROM d1_migrations").all().catch(() => ({ results: [] }));
  checkedAt = Date.now();
  newer = results.some((r) => !KNOWN.has(r.name));
  return newer;
}

/**
 * Whether `applied` (the migrations a database lists) is too old for this version: some of the folded ones, not all, and not
 * the baseline. A new database lists nothing yet.
 * @param {Set<string>} applied
 */
function tooOld(applied) {
  return applied.size > 0 && !applied.has(BASELINE) && !FOLDED.every((name) => applied.has(name));
}

/** Asks the database afresh whether it's too old for this version (health, in auto.js: an update to here then doesn't count). */
export async function databaseTooOld(env) {
  const { results } = await env.DB.prepare("SELECT name FROM d1_migrations").all().catch(() => ({ results: [] }));
  return tooOld(new Set(results.map((r) => r.name)));
}

export function ensureSchema(env) {
  ready ??= migrate(env).catch((error) => {
    ready = null; // try again on the next request
    throw error;
  });
  return ready;
}

async function migrate(env) {
  const db = env.DB;
  await db.prepare(`CREATE TABLE IF NOT EXISTS d1_migrations(
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    name       TEXT UNIQUE,
    applied_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP NOT NULL
  )`).run();
  const { results } = await db.prepare("SELECT name FROM d1_migrations").all();
  const applied = new Set(results.map((r) => r.name));
  checkedAt = Date.now();
  newer = [...applied].some((name) => !KNOWN.has(name));
  if (newer) return; // a newer version's database: not ours to change
  if (tooOld(applied)) throw new TooOld();

  // A new database starts from the baseline; one that had all the folded migrations already has what it makes.
  const steps = applied.size === 0 ? [[BASELINE, baseline], ...MIGRATIONS] : MIGRATIONS;
  for (const [name, sql] of steps) {
    if (applied.has(name)) continue;
    try {
      // One transaction per migration, recorded in the same batch.
      await db.batch([...statements(sql).map((s) => db.prepare(s)), db.prepare("INSERT INTO d1_migrations (name) VALUES (?)").bind(name)]);
    } catch (error) {
      // Another instance may have applied it at the same moment; that's fine.
      const done = await db.prepare("SELECT 1 FROM d1_migrations WHERE name = ?").bind(name).first();
      if (!done) {
        // Nothing of it happened (one transaction), so the database can still note why, for whoever looks after afterwrd.
        await setSetting(db, PROBLEM_KEY, JSON.stringify({
          version: VERSION, migration: name, error: String(error?.message ?? error).slice(0, 500), at: now(),
        })).run().catch(() => {});
        throw error;
      }
    }
  }
  // All done: this version notes itself the first time it runs, and a problem an older or this version had is over.
  await db.batch([
    db.prepare(`INSERT INTO updates (version, from_version, at)
      SELECT ?1, (SELECT version FROM updates ORDER BY id DESC LIMIT 1), ?2
      WHERE COALESCE((SELECT version FROM updates ORDER BY id DESC LIMIT 1), '') != ?1`).bind(VERSION, now()),
  ]);
  const problem = await getSetting(db, PROBLEM_KEY);
  if (problem && !isLaterVersion(JSON.parse(problem).version, VERSION)) {
    await removeSetting(db, PROBLEM_KEY).run();
  }
}
