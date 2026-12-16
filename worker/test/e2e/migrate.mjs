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

const { ensureSchema, FOLDED, TooOld, health, local } = await import(pathToFileURL(`${process.env.OUT}/bundle.mjs`).href);
const results = [];
const check = (name, ok, extra = "") => { results.push(ok); console.log(`${ok ? "PASS" : "FAIL"}  ${name}${extra ? `  (${extra})` : ""}`); };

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
  const error = await ensureSchema(env).then(() => null, (e) => e);
  check("a database listing all 87 folded migrations starts normally", error === null, String(error?.message ?? error));
  const names = listed(raw);
  check("…taken on from where it is: the baseline isn't run on it, only what came after", names.length === 88 && !names.includes("0000_baseline.sql")
    && names.at(-1) === "0088_pinned_albums.sql", names.slice(-2).join());
  check("…and brought up to date: its group's pinned posts and albums are lists now", JSON.stringify(raw.prepare("SELECT pinned, albums FROM groups").get())
    === JSON.stringify({ pinned: "[]", albums: "[]" }));
  check("…its version noted, as every start notes it", raw.prepare("SELECT COUNT(*) AS n FROM updates").get().n === 1);
  const answer = await health(env);
  check("…and its health says it's ready", answer.ok === true, JSON.stringify(answer));
}

const failed = results.filter((ok) => !ok).length;
console.log(failed ? `${failed} of ${results.length} failed` : `${results.length}/${results.length} passed`);
process.exit(failed ? 1 : 0);
