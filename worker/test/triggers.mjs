// What the database keeps for itself (migrations/0024_group_counts.js), on the real migrations in an in-memory SQLite
// database, run as src/migrate.js runs them:
//   node --no-warnings test/triggers.mjs
// - groups kept without keys, and nothing left counting old groups' posts (step 6e);
// - the old feed's bookkeeping (0025_feed_changed.js) is gone again (0034_signed_friends.sql).
import { readdirSync, readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath, pathToFileURL } from "node:url";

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

const results = [];
const check = (name, ok, extra = "") => { results.push(ok); console.log(`${ok ? "PASS" : "FAIL"}  ${name}${extra ? `  (${extra})` : ""}`); };
// The old feed's bookkeeping (migrations/0025_feed_changed.js) went with the old feed (0034_signed_friends.sql): no
// trigger left to write rows nothing reads.
check("the old feed's triggers and table are gone", db.prepare("SELECT COUNT(*) AS n FROM sqlite_master WHERE name LIKE 'feed%'").get().n === 0
  && !db.prepare("SELECT sql FROM sqlite_master WHERE name = 'posts'").get().sql.includes("changed_at"));
check("…and friends are kept without passwords", !/their_key|key_hash/.test(db.prepare("SELECT sql FROM sqlite_master WHERE name = 'connections'").get().sql));

// Groups (step 6e): signed only, so kept without keys; old groups' posts are read-only, with nothing left counting them.
check("groups and their members are kept without keys", !/their_key|key_hash/.test(db.prepare("SELECT sql FROM sqlite_master WHERE name = 'groups'").get().sql)
  && !/their_key|key_hash/.test(db.prepare("SELECT sql FROM sqlite_master WHERE name = 'group_members'").get().sql));
check("…and no triggers count old groups' posts", db.prepare("SELECT COUNT(*) AS n FROM sqlite_master WHERE type = 'trigger' AND name LIKE 'group%'").get().n === 0);

// Who's in a group (migration 0081): the count the members kept in memory go by (groups.js groupObject) moves on with
// every change to who's in, by the database itself, and not with a change nothing kept shows (a role).
const changes = () => db.prepare("SELECT n FROM members_changed WHERE id = 1").get().n;
const cols = db.prepare("PRAGMA table_info(group_members)").all();
const filler = Object.fromEntries(cols.filter((c) => c.notnull && c.dflt_value === null && !c.pk).map((c) => [c.name, c.type === "INTEGER" ? 1 : "x"]));
const at0 = changes();
db.prepare(`INSERT INTO group_members (${Object.keys({ ...filler, origin: 0, name: 0 }).join(", ")}) VALUES (${Object.keys({ ...filler, origin: 0, name: 0 }).map(() => "?").join(", ")})`)
  .run(...Object.values({ ...filler, origin: "https://sam.example", name: "Sam Taylor" }));
const at1 = changes();
db.prepare("UPDATE group_members SET approved_at = 5 WHERE origin = 'https://sam.example'").run();
const at2 = changes();
db.prepare("UPDATE group_members SET origin = 'https://sam2.example' WHERE origin = 'https://sam.example'").run();
const at3 = changes();
db.prepare("UPDATE group_members SET role = 'admin' WHERE origin = 'https://sam2.example'").run();
const at4 = changes();
db.prepare("DELETE FROM group_members WHERE origin = 'https://sam2.example'").run();
check("who's in a group is counted as it changes: someone asking, let in, moving, gone", at1 === at0 + 1 && at2 === at1 + 1 && at3 === at2 + 1 && changes() === at4 + 1,
  [at0, at1, at2, at3, at4, changes()].join());
check("…but not a role, which nothing kept shows", at4 === at3);

const failed = results.filter((ok) => !ok).length;
console.log(failed ? `${failed} of ${results.length} failed` : `${results.length}/${results.length} passed`);
process.exit(failed ? 1 : 0);
