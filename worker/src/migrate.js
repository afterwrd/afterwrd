// Brings the database up to date on the first request each Worker instance handles, so a site set up from the
// installer (or updated) never needs wrangler. Uses wrangler's own bookkeeping table, so `wrangler d1
// migrations apply` and this agree on what's been applied.
//
// Most migrations are .sql files. One that needs to work something out from the rows (which SQL can't) is a .js
// module instead: its default export takes the database (and the Worker's env, for one that must reach the site's
// stores, as 0075 deletes files), reads what it needs, and returns the statements to run.
// Either way a migration runs as one batch (one transaction), recorded in the same batch. wrangler only knows the
// .sql files, so apply migrations through the Worker (any request does it), not `wrangler d1 migrations apply`.
//
// Migrations may change anything, not only add: a release can rename, reshape or drop tables. So an older version can
// find itself on a database a newer one has already changed: while an update spreads (Cloudflare takes a few minutes
// to send everyone to the new version), or if an update is undone. It knows, because the database lists a migration
// it has never heard of (databaseIsNewer); it then shows "being updated" and writes nothing (index.js), and an update
// that has got that far is never undone (auto.js switchCarefully).
import m0001 from "../migrations/0001_schema.sql";
import m0002 from "../migrations/0002_groups.sql";
import m0003 from "../migrations/0003_events.sql";
import m0004 from "../migrations/0004_friend_answers.sql";
import m0005 from "../migrations/0005_site_checks.sql";
import m0006 from "../migrations/0006_check_site_fixed.sql";
import m0007 from "../migrations/0007_friend_asks.sql";
import m0008 from "../migrations/0008_checked.sql";
import m0009 from "../migrations/0009_check_requests.sql";
import m0010 from "../migrations/0010_messages.sql";
import m0011 from "../migrations/0011_group_chats.sql";
import m0012 from "../migrations/0012_polls.sql";
import m0013 from "../migrations/0013_one_set_of_tables.js";
import m0014 from "../migrations/0014_updates.sql";
import m0015 from "../migrations/0015_editing.sql";
import m0016 from "../migrations/0016_friend_checks.sql";
import m0017 from "../migrations/0017_personal_events.sql";
import m0018 from "../migrations/0018_answer_limits.sql";
import m0019 from "../migrations/0019_no_messages.sql";
import m0020 from "../migrations/0020_friend_copies.sql";
import m0021 from "../migrations/0021_mentions.sql";
import m0022 from "../migrations/0022_day_index.sql";
import m0023 from "../migrations/0023_feed_copies.sql";
import m0024 from "../migrations/0024_group_counts.js";
import m0025 from "../migrations/0025_feed_changed.js";
import m0026 from "../migrations/0026_keys.sql";
import m0027 from "../migrations/0027_enrolment.sql";
import m0028 from "../migrations/0028_identities.sql";
import m0029 from "../migrations/0029_lists.sql";
import m0030 from "../migrations/0030_items.sql";
import m0031 from "../migrations/0031_friend_items.sql";
import m0032 from "../migrations/0032_notices.sql";
import m0033 from "../migrations/0033_polls_events.sql";
import m0034 from "../migrations/0034_signed_friends.sql";
import m0035 from "../migrations/0035_move.sql";
import m0036 from "../migrations/0036_mention_receipts.sql";
import m0037 from "../migrations/0037_group_identity.sql";
import m0038 from "../migrations/0038_group_members.sql";
import m0039 from "../migrations/0039_group_items.sql";
import m0040 from "../migrations/0040_groups_signed.sql";
import m0041 from "../migrations/0041_checks_names_blocks.sql";
import m0042 from "../migrations/0042_limits.sql";
import m0043 from "../migrations/0043_scale_indexes.sql";
import m0044 from "../migrations/0044_learnt.js";
import m0045 from "../migrations/0045_crossover.sql";
import m0046 from "../migrations/0046_bringing_over.sql";
import m0047 from "../migrations/0047_bringing_comments.sql";
import m0048 from "../migrations/0048_bringing_groups.sql";
import m0049 from "../migrations/0049_bringing_group_history.sql";
import m0050 from "../migrations/0050_invited_lists.sql";
import m0051 from "../migrations/0051_no_enrolment.sql";
import m0052 from "../migrations/0052_learning.sql";
import m0053 from "../migrations/0053_comment_counts.sql";
import m0054 from "../migrations/0054_comments_off.sql";
import m0055 from "../migrations/0055_mutes.sql";
import m0056 from "../migrations/0056_reports.sql";
import m0057 from "../migrations/0057_group_safety.sql";
import m0058 from "../migrations/0058_asking_through.sql";
import m0059 from "../migrations/0059_friends_see.sql";
import m0060 from "../migrations/0060_copy_allowance.sql";
import m0061 from "../migrations/0061_photo_tries.sql";
import m0062 from "../migrations/0062_lists_deleted.sql";
import m0063 from "../migrations/0063_introduce_log.sql";
import m0064 from "../migrations/0064_links_asked.sql";
import m0065 from "../migrations/0065_no_check_links.sql";
import m0066 from "../migrations/0066_post_audiences.sql";
import m0067 from "../migrations/0067_older_posts.sql";
import m0068 from "../migrations/0068_errors.sql";
import m0069 from "../migrations/0069_likes.sql";
import m0070 from "../migrations/0070_birthdays.sql";
import m0071 from "../migrations/0071_labels.sql";
import m0072 from "../migrations/0072_diary.sql";
import m0073 from "../migrations/0073_pinned.sql";
import m0074 from "../migrations/0074_albums.sql";
import m0075 from "../migrations/0075_afterwrd_1_gone.js";
import m0076 from "../migrations/0076_identity_confirmed.sql";
import m0077 from "../migrations/0077_facebook_removed.sql";
import m0078 from "../migrations/0078_no_freezing.sql";
import m0079 from "../migrations/0079_copies_kept.sql";
import m0080 from "../migrations/0080_group_word.sql";
import m0081 from "../migrations/0081_members_changed.js";
import m0082 from "../migrations/0082_likes_index.sql";
import m0083 from "../migrations/0083_refetches.sql";
import m0084 from "../migrations/0084_people_brought.sql";
import m0085 from "../migrations/0085_introductions_dismissed.sql";
import m0086 from "../migrations/0086_share_counts.sql";
import m0087 from "../migrations/0087_allowance_writes.sql";
import pkg from "../package.json";

// Every file in migrations/, in order. A new migration needs adding here too.
const MIGRATIONS = [
  ["0001_schema.sql", m0001],
  ["0002_groups.sql", m0002],
  ["0003_events.sql", m0003],
  ["0004_friend_answers.sql", m0004],
  ["0005_site_checks.sql", m0005],
  ["0006_check_site_fixed.sql", m0006],
  ["0007_friend_asks.sql", m0007],
  ["0008_checked.sql", m0008],
  ["0009_check_requests.sql", m0009],
  ["0010_messages.sql", m0010],
  ["0011_group_chats.sql", m0011],
  ["0012_polls.sql", m0012],
  ["0013_one_set_of_tables", m0013],
  ["0014_updates.sql", m0014],
  ["0015_editing.sql", m0015],
  ["0016_friend_checks.sql", m0016],
  ["0017_personal_events.sql", m0017],
  ["0018_answer_limits.sql", m0018],
  ["0019_no_messages.sql", m0019],
  ["0020_friend_copies.sql", m0020],
  ["0021_mentions.sql", m0021],
  ["0022_day_index.sql", m0022],
  ["0023_feed_copies.sql", m0023],
  ["0024_group_counts", m0024],
  ["0025_feed_changed", m0025],
  ["0026_keys.sql", m0026],
  ["0027_enrolment.sql", m0027],
  ["0028_identities.sql", m0028],
  ["0029_lists.sql", m0029],
  ["0030_items.sql", m0030],
  ["0031_friend_items.sql", m0031],
  ["0032_notices.sql", m0032],
  ["0033_polls_events.sql", m0033],
  ["0034_signed_friends.sql", m0034],
  ["0035_move.sql", m0035],
  ["0036_mention_receipts.sql", m0036],
  ["0037_group_identity.sql", m0037],
  ["0038_group_members.sql", m0038],
  ["0039_group_items.sql", m0039],
  ["0040_groups_signed.sql", m0040],
  ["0041_checks_names_blocks.sql", m0041],
  ["0042_limits.sql", m0042],
  ["0043_scale_indexes.sql", m0043],
  ["0044_learnt", m0044],
  ["0045_crossover.sql", m0045],
  ["0046_bringing_over.sql", m0046],
  ["0047_bringing_comments.sql", m0047],
  ["0048_bringing_groups.sql", m0048],
  ["0049_bringing_group_history.sql", m0049],
  ["0050_invited_lists.sql", m0050],
  ["0051_no_enrolment.sql", m0051],
  ["0052_learning.sql", m0052],
  ["0053_comment_counts.sql", m0053],
  ["0054_comments_off.sql", m0054],
  ["0055_mutes.sql", m0055],
  ["0056_reports.sql", m0056],
  ["0057_group_safety.sql", m0057],
  ["0058_asking_through.sql", m0058],
  ["0059_friends_see.sql", m0059],
  ["0060_copy_allowance.sql", m0060],
  ["0061_photo_tries.sql", m0061],
  ["0062_lists_deleted.sql", m0062],
  ["0063_introduce_log.sql", m0063],
  ["0064_links_asked.sql", m0064],
  ["0065_no_check_links.sql", m0065],
  ["0066_post_audiences.sql", m0066],
  ["0067_older_posts.sql", m0067],
  ["0068_errors.sql", m0068],
  ["0069_likes.sql", m0069],
  ["0070_birthdays.sql", m0070],
  ["0071_labels.sql", m0071],
  ["0072_diary.sql", m0072],
  ["0073_pinned.sql", m0073],
  ["0074_albums.sql", m0074],
  ["0075_afterwrd_1_gone", m0075],
  ["0076_identity_confirmed.sql", m0076],
  ["0077_facebook_removed.sql", m0077],
  ["0078_no_freezing.sql", m0078],
  ["0079_copies_kept.sql", m0079],
  ["0080_group_word.sql", m0080],
  ["0081_members_changed", m0081],
  ["0082_likes_index.sql", m0082],
  ["0083_refetches.sql", m0083],
  ["0084_people_brought.sql", m0084],
  ["0085_introductions_dismissed.sql", m0085],
  ["0086_share_counts.sql", m0086],
  ["0087_allowance_writes.sql", m0087],
];
const VERSION = pkg.version;
/** The database this code makes: its newest migration. Two sites have the same tables exactly when this matches. */
export const DATABASE = MIGRATIONS.at(-1)[0];
// A migration that failed, kept so the version left running can say so (the Update page): {version, migration, error, at}.
export const PROBLEM_KEY = "update_problem";

const KNOWN = new Set(MIGRATIONS.map(([name]) => name));
const RECHECK_MS = 30_000; // how often a version looks again (and every time, once it's found one newer)
let ready = null;
let newer = false;
let checkedAt = 0;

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

  for (const [name, migration] of MIGRATIONS) {
    if (applied.has(name)) continue;
    try {
      const work = typeof migration === "function" ? await migration(db, env) : statements(migration).map((s) => db.prepare(s));
      // One transaction per migration, recorded in the same batch.
      await db.batch([...work, db.prepare("INSERT INTO d1_migrations (name) VALUES (?)").bind(name)]);
    } catch (error) {
      // Another instance may have applied it at the same moment; that's fine.
      const done = await db.prepare("SELECT 1 FROM d1_migrations WHERE name = ?").bind(name).first();
      if (!done) {
        // Nothing of it happened (one transaction), so the database can still note why, for whoever looks after afterwrd.
        await db.prepare("INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)").bind(PROBLEM_KEY, JSON.stringify({
          version: VERSION, migration: name, error: String(error?.message ?? error).slice(0, 500), at: Math.floor(Date.now() / 1000),
        })).run().catch(() => {});
        throw error;
      }
    }
  }
  // All done: this version notes itself the first time it runs, and a problem an older or this version had is over.
  await db.batch([
    db.prepare(`INSERT INTO updates (version, from_version, at)
      SELECT ?1, (SELECT version FROM updates ORDER BY id DESC LIMIT 1), ?2
      WHERE COALESCE((SELECT version FROM updates ORDER BY id DESC LIMIT 1), '') != ?1`).bind(VERSION, Math.floor(Date.now() / 1000)),
  ]);
  const problem = await db.prepare("SELECT value FROM settings WHERE key = ?").bind(PROBLEM_KEY).first();
  if (problem && !laterVersion(JSON.parse(problem.value).version, VERSION)) {
    await db.prepare("DELETE FROM settings WHERE key = ?").bind(PROBLEM_KEY).run();
  }
}

/** Whether version a is newer than b (both x.y.z). */
function laterVersion(a, b) {
  const [x, y] = [a, b].map((v) => String(v).split(".").map(Number));
  for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] > y[i];
  return false;
}

// Migration files hold plain DDL: no semicolons inside strings, so splitting on them is safe once comments
// (which can contain semicolons) are gone.
function statements(sql) {
  return sql
    .split("\n")
    .map((line) => line.replace(/--.*$/, ""))
    .join("\n")
    .split(";")
    .map((s) => s.trim())
    .filter(Boolean);
}
