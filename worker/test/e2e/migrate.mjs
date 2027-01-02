// The oldest database a site can update from (src/base/migrate.js), on the real migrations over Node's SQLite, as the site's
// object has them. Each case is a new process's first ensureSchema (it runs once a process, once it has worked), so the
// refusal comes first.
//   node --no-warnings migrate.mjs   (after test/quick.sh has built $OUT/bundle.mjs)
// - the list of the 87 folded migrations is whole;
// - a database with some of them, not all (from before 2.11), is refused as too old, and nothing in it is changed, and
//   its health says not ready (so an update to here is put back: auto.mjs);
// - one listing all 87 starts normally: taken on from where it is, without the baseline, and brought up to date.
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { pathToFileURL } from "node:url";
import { statements } from "../../src/base/statements.js";
import { checks } from "./helpers.mjs";
const { check, finish } = checks();

const { ensureSchema, FOLDED, TooOld, health, local } = await import(pathToFileURL(`${process.env.OUT}/bundle.mjs`).href);

/** A database as a site from 2.11 to 2.14 has it (the baseline's tables), listing `names` as its migrations. */
function siteDatabase(names) {
  const raw = new DatabaseSync(":memory:");
  for (const s of statements(readFileSync(new URL("../../migrations/0000_baseline.sql", import.meta.url), "utf8"))) raw.exec(s);
  raw.exec("CREATE TABLE d1_migrations (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT UNIQUE, applied_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP NOT NULL)");
  for (const name of names) raw.prepare("INSERT INTO d1_migrations (name) VALUES (?)").run(name);
  // A group as such a site keeps one before it's refreshed: no pinned posts or albums yet.
  raw.exec("INSERT INTO groups (name, created_at, pinned, albums) VALUES ('Walkers', 1, NULL, NULL)");
  const total = () => raw.prepare("SELECT total_changes() AS t").get().t;
  const storage = {
    sql: { exec(text, ...params) {
      const before = total();
      const rows = raw.prepare(text).all(...params);
      return { toArray: () => rows, one: () => rows[0], rowsRead: rows.length, rowsWritten: total() - before, columnNames: rows[0] ? Object.keys(rows[0]) : [] };
    } },
    transactionSync(fn) { raw.exec("BEGIN"); try { const r = fn(); raw.exec("COMMIT"); return r; } catch (e) { raw.exec("ROLLBACK"); throw e; } },
  };
  return { raw, env: { DB: local(storage), VERSION: { id: "v-test" } } };
}
const listed = (raw) => raw.prepare("SELECT name FROM d1_migrations ORDER BY id").all().map((r) => r.name);
const schemaOf = (raw) => JSON.stringify(raw.prepare("SELECT type, name, sql FROM sqlite_master ORDER BY name").all());

// The frozen list: every migration 2.11.0 to 2.14 had, by the names they were recorded under (the six .js ones without
// their extension, as migrate.js always named them).
check("the folded migrations are the 87 from 0001 to 0087, in order, each once", FOLDED.length === 87 && new Set(FOLDED).size === 87
  && FOLDED.every((name, i) => name.startsWith(`${String(i + 1).padStart(4, "0")}_`))
  && FOLDED.filter((name) => !name.endsWith(".sql")).join() === "0013_one_set_of_tables,0024_group_counts,0025_feed_changed,0044_learnt,0075_afterwrd_1_gone,0081_members_changed",
  `${FOLDED.length} ${FOLDED[0]} … ${FOLDED.at(-1)}`);

// From before 2.11: half the names (every other one), as a site some releases behind would list them.
{
  const { raw, env } = siteDatabase(FOLDED.filter((_, i) => i % 2 === 0));
  const namesBefore = listed(raw);
  const schemaBefore = schemaOf(raw);
  const error = await ensureSchema(env).then(() => null, (e) => e);
  check("a database with half the folded migrations is refused as too old", error instanceof TooOld && /before 2\.11/.test(error.message)
    && error.message.includes("hello@afterwrd.app"), String(error?.message ?? error));
  check("…and nothing in it is changed: no migration run or noted, its groups as they were", JSON.stringify(listed(raw)) === JSON.stringify(namesBefore)
    && schemaOf(raw) === schemaBefore && raw.prepare("SELECT pinned FROM groups").get().pinned === null
    && raw.prepare("SELECT COUNT(*) AS n FROM updates").get().n === 0);
  const answer = await health(env);
  check("…and its health says it isn't ready, so an update to here doesn't count", answer.ok === false && answer.id === "v-test", JSON.stringify(answer));
  check("…asked again, it's refused again (nothing kept from the first try)", (await ensureSchema(env).then(() => null, (e) => e)) instanceof TooOld);
}

// Listing all 87: as every site from 2.11.0 to 2.14 is.
{
  const { raw, env } = siteDatabase(FOLDED);
  // What friends' checks of the site found, kept as words by releases before 0089.
  const upload = "Since the last check, something other than a signed afterwrd release was uploaded or made live as your site's code.";
  const setup = "Your site isn't set up the way afterwrd sets it up (what it's connected to, or where its requests and logs go).";
  const keptAs = raw.prepare("INSERT INTO checked (connection_id, name, version, checked_at, problems) VALUES (?, ?, ?, ?, ?)");
  keptAs.run(1, "Sam Taylor", "2.11.1", 100, JSON.stringify([upload, setup]));
  keptAs.run(1, "Sam Taylor", "2.11.1", 200, null);
  keptAs.run(1, "Sam Taylor", "2.11.1", 300, JSON.stringify(["Words no release had."]));
  const error = await ensureSchema(env).then(() => null, (e) => e);
  check("a database listing all 87 folded migrations starts normally", error === null, String(error?.message ?? error));
  check("…what friends' checks found is kept as codes now, in order; a pass stays a pass; words it can't place go",
    JSON.stringify(raw.prepare("SELECT checked_at, problems FROM checked ORDER BY id").all())
    === JSON.stringify([{ checked_at: 100, problems: '["upload","setup"]' }, { checked_at: 200, problems: null }]),
    JSON.stringify(raw.prepare("SELECT checked_at, problems FROM checked ORDER BY id").all()));
  const names = listed(raw);
  check("…taken on from where it is: the baseline isn't run on it, only what came after", names.length === 90 && !names.includes("0000_baseline.sql")
    && names.at(-1) === "0090_members_asked.sql", names.slice(-2).join());
  check("…and brought up to date: its group's pinned posts and albums are lists now", JSON.stringify(raw.prepare("SELECT pinned, albums FROM groups").get())
    === JSON.stringify({ pinned: "[]", albums: "[]" }));
  check("…its version noted, as every start notes it", raw.prepare("SELECT COUNT(*) AS n FROM updates").get().n === 1);
  const answer = await health(env);
  check("…and its health says it's ready", answer.ok === true, JSON.stringify(answer));
}

await finish();
