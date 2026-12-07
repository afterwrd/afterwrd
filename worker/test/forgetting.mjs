// Forgetting a friend (src/forgetting.js), on the real migrations in an in-memory SQLite database:
// - every table with a `connection_id` column is either forgotten or listed as kept, with a reason (so a table added
//   later has to be put on one list or the other);
// - removing a friend leaves nothing of theirs behind, whichever of the four ways it happens, and only they go;
// - `declined` is the one difference: the owner's removing, declining or blocking stops them asking again without a link.
//   node --no-warnings test/forgetting.mjs
import { readdirSync, readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath, pathToFileURL } from "node:url";
import { FORGOTTEN, KEPT, forgetFriend } from "../src/forgetting.js";

const worker = fileURLToPath(new URL("..", import.meta.url));
const db = new DatabaseSync(":memory:");
const statements = (sql) => sql.split("\n").map((line) => line.replace(/--.*$/, "")).join("\n").split(";").map((s) => s.trim()).filter(Boolean);
const prepared = (sql, params = []) => ({ sql, params, bind: (...values) => prepared(sql, values),
  all: async () => ({ results: db.prepare(sql).all(...params) }), first: async () => db.prepare(sql).get(...params) ?? null,
  run: async () => db.prepare(sql).run(...params) });
for (const file of readdirSync(`${worker}migrations`).sort()) {
  if (file.endsWith(".sql")) for (const s of statements(readFileSync(`${worker}migrations/${file}`, "utf8"))) db.exec(s);
  else if (file.endsWith(".js")) {
    const { default: migration } = await import(pathToFileURL(`${worker}migrations/${file}`).href);
    for (const s of await migration({ prepare: (sql) => prepared(sql) })) db.prepare(s.sql).run(...s.params);
  }
}
// One batch is one transaction, as D1's is.
const d1 = { prepare: (sql) => prepared(sql),
  async batch(list) { db.exec("BEGIN"); try { const out = list.map((s) => ({ results: db.prepare(s.sql).all(...s.params) })); db.exec("COMMIT"); return out; } catch (e) { db.exec("ROLLBACK"); throw e; } } };

const results = [];
const check = (name, ok, extra = "") => { results.push(ok); console.log(`${ok ? "PASS" : "FAIL"}  ${name}${extra ? `  (${extra})` : ""}`); };

// Every table with a connection_id.
const tables = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'").all().map((t) => t.name)
  .filter((name) => db.prepare(`PRAGMA table_info(${name})`).all().some((c) => c.name === "connection_id"));
const unlisted = tables.filter((t) => !FORGOTTEN.includes(t) && !(t in KEPT));
check("every table with a connection_id is forgotten or kept on purpose", unlisted.length === 0, unlisted.join(", ") || `${tables.length} tables`);
check("…and nothing is listed that has no such column", [...FORGOTTEN, ...Object.keys(KEPT)].every((t) => tables.includes(t)));
check("…and every reason for keeping one is written", Object.values(KEPT).every((why) => typeof why === "string" && why.length > 20));

const count = (table, where = "1", ...params) => db.prepare(`SELECT COUNT(*) AS n FROM ${table} WHERE ${where}`).get(...params).n;
const ORIGIN = (n) => `https://friend${n}.example`;
const PERSON = (n) => `${String(n).repeat(43)}`;

/** Two friends (1 is the one who goes, 2 stays), each with a row in every table that names a connection. */
function setUp() {
  for (const t of [...FORGOTTEN, ...Object.keys(KEPT), "connections", "declined_asks", "likes", "items"]) db.exec(`DELETE FROM ${t}`);
  for (const n of [1, 2]) {
    db.prepare("INSERT INTO connections (id, origin, name, identity, created_at, connected_at, approved_at, via_kind) VALUES (?, ?, ?, ?, 1, 1, 1, 'link')")
      .run(n, ORIGIN(n), `Friend ${n}`, PERSON(n));
    db.prepare("INSERT INTO likes (item, person, liked, at, sent) VALUES ('x', ?, 1, 1, 's')").run(PERSON(n));
  }
  for (const t of tables) {
    const cols = db.prepare(`PRAGMA table_info(${t})`).all();
    for (const n of [1, 2]) {
      const set = cols.filter((c) => c.name === "connection_id" || (c.notnull && c.dflt_value === null && c.name !== "id") || c.name === "origin");
      const values = set.map((c) => c.name === "connection_id" ? n : c.name === "origin" ? ORIGIN(n + 5)
        : /INT/i.test(c.type) ? 1 : c.name === "item" || c.name === "post" ? `item${n}` : `v${n}`);
      db.prepare(`INSERT OR IGNORE INTO ${t} (${set.map((c) => c.name).join(", ")}) VALUES (${set.map(() => "?").join(", ")})`).run(...values);
    }
  }
  // An introduction OF the leaving friend's site, by the one who stays (what approving clears; the removal makes sure).
  db.prepare("INSERT OR IGNORE INTO introductions (connection_id, origin, name, created_at) VALUES (2, ?, 'Friend 1', 1)").run(ORIGIN(1));
}

for (const [way, declined] of [["the owner removes a friend", true], ["the owner declines a request, or blocks one", true], ["a friend removes this site", false]]) {
  setUp();
  const before = tables.map((t) => [t, count(t, "connection_id = 1")]);
  const had = before.filter(([, n]) => n > 0).map(([t]) => t);
  const connection = db.prepare("SELECT * FROM connections WHERE id = 1").get();
  await forgetFriend(d1, connection, { declined });
  const left = FORGOTTEN.filter((t) => count(t, "connection_id = 1") > 0);
  check(`${way}: nothing of theirs is left in the forgotten tables`, left.length === 0, `${had.length} tables had rows; left in: ${left.join(", ") || "none"}`);
  check(`${way}: the connection, their likes and the introduction of their site go`, count("connections", "id = 1") === 0 && count("likes", "person = ?", PERSON(1)) === 0
    && count("introductions", "origin = ?", ORIGIN(1)) === 0);
  check(`${way}: the kept tables keep their rows`, Object.keys(KEPT).every((t) => count(t, "connection_id = 1") === before.find(([name]) => name === t)[1]));
  const touched = tables.filter((t) => count(t, "connection_id = 2") !== 1);
  check(`${way}: the other friend is untouched`, touched.length === 0 && count("connections", "id = 2") === 1 && count("likes", "person = ?", PERSON(2)) === 1, touched.join(", "));
  check(`${way}: ${declined ? "they can't ask again without a link" : "they aren't marked as declined"}`, count("declined_asks", "origin = ?", ORIGIN(1)) === (declined ? 1 : 0));
}

const failed = results.filter((ok) => !ok).length;
console.log(failed ? `\n${failed} failed` : "\nAll passed.");
process.exit(failed ? 1 : 0);
