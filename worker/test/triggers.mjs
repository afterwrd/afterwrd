// What the database keeps for itself, by its own triggers, on the real migrations in an in-memory SQLite database
// (scripts/schema.mjs), as a new site makes them:
//   node --no-warnings test/triggers.mjs
// - who's in a group is counted as it changes (members_changed);
// - a group's pinned posts and albums are lists, never missing (migration 0088).
import { freshDatabase } from "../scripts/schema.mjs";

const db = freshDatabase();
const results = [];
const check = (name, ok, extra = "") => { results.push(ok); console.log(`${ok ? "PASS" : "FAIL"}  ${name}${extra ? `  (${extra})` : ""}`); };

// Who's in a group: the count the members kept in memory go by (groups.js groupObject) moves on with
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

// A group's pinned posts and albums (3d2-19): '[]' until the group says otherwise, and never NULL.
db.prepare("INSERT INTO groups (name, created_at) VALUES ('Walkers', 1)").run();
const walkers = db.prepare("SELECT pinned, albums FROM groups WHERE name = 'Walkers'").get();
let nullRefused = false;
try { db.prepare("UPDATE groups SET pinned = NULL WHERE name = 'Walkers'").run(); } catch { nullRefused = true; }
check("a group's pinned posts and albums start as empty lists, and can't be missing", walkers.pinned === "[]" && walkers.albums === "[]" && nullRefused,
  JSON.stringify(walkers));

const failed = results.filter((ok) => !ok).length;
console.log(failed ? `${failed} of ${results.length} failed` : `${results.length}/${results.length} passed`);
process.exit(failed ? 1 : 0);
