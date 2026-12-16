// The "count, then write, in one statement" helper (src/base/counted.js), on a real SQLite database: a sender over its limit is
// refused, everyone together over theirs is refused, a window lets rows age out, and many calls at once (as a site's
// object may take) can't add up to more than the limit, because the count and the insert are one statement.
//   node --no-warnings test/counted.mjs
import { DatabaseSync } from "node:sqlite";
import { takeLog } from "../src/base/counted.js";

const db = new DatabaseSync(":memory:");
db.exec(`CREATE TABLE ask_log (at INTEGER NOT NULL, origin TEXT NOT NULL);
  CREATE TABLE introduce_log (at INTEGER NOT NULL, connection_id INTEGER NOT NULL);
  CREATE TABLE here_log (member_id INTEGER NOT NULL, at INTEGER NOT NULL);`);
const prepared = (sql, params = []) => ({ sql, params, bind: (...values) => prepared(sql, values) });
const d1 = { prepare: (sql) => prepared(sql),
  // One batch is one transaction, as D1's is.
  async batch(list) { db.exec("BEGIN"); try { const out = list.map((s) => ({ results: db.prepare(s.sql).all(...s.params) })); db.exec("COMMIT"); return out; } catch (e) { db.exec("ROLLBACK"); throw e; } } };

const results = [];
const check = (name, ok, extra = "") => { results.push(ok); console.log(`${ok ? "PASS" : "FAIL"}  ${name}${extra ? `  (${extra})` : ""}`); };
const rows = (table) => db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get().n;
const NOW = 1_800_000_000;

// One sender, three allowed: five calls at once let exactly three in.
const five = await Promise.all([1, 2, 3, 4, 5].map(() => takeLog(d1, { table: "ask_log", value: "https://ann.example", at: NOW, keep: 3600, perKey: [3, 3600] })));
check("five at once, three allowed: exactly three go in", five.filter(Boolean).length === 3 && rows("ask_log") === 3, `${five.filter(Boolean).length} in, ${rows("ask_log")} rows`);
check("the one refused gets null, the ones let in get their row", five.filter((r) => !r).length === 2 && five.find(Boolean).at === NOW);

// Another sender has an allowance of its own, but everyone together are held to a lower one.
const other = await takeLog(d1, { table: "ask_log", value: "https://bob.example", at: NOW, keep: 3600, perKey: [3, 3600], overall: [4, 3600] });
const next = await takeLog(d1, { table: "ask_log", value: "https://cat.example", at: NOW, keep: 3600, perKey: [3, 3600], overall: [4, 3600] });
check("a second sender is let in while everyone together are under theirs", Boolean(other));
check("…and refused once everyone together are over it, though its own count is nil", next === null && rows("ask_log") === 4, String(rows("ask_log")));

// A window lets them age out; rows older than `keep` are dropped in the same call.
const later = await takeLog(d1, { table: "ask_log", value: "https://ann.example", at: NOW + 3601, keep: 3600, perKey: [3, 3600] });
check("an hour on, the same sender is let in again, and the old rows are gone", Boolean(later) && rows("ask_log") === 1, String(rows("ask_log")));

// No overall limit (null): only the sender's own counts. A number as the sender (a connection) works the same.
const mine = await Promise.all([1, 2, 3, 4].map(() => takeLog(d1, { table: "introduce_log", value: 7, at: NOW, keep: 86400, perKey: [2, 86400] })));
check("with no overall limit, only the sender's own count applies", mine.filter(Boolean).length === 2);

// An admin's @here: held to their own allowance, not the group's; "rowid" says which row to take back out.
const admins = await Promise.all([1, 2, 3].map(() => takeLog(d1, { table: "here_log", value: 5, at: NOW, keep: 172800, returning: "rowid", perKey: [5, 86400], overall: null })));
check("a null overall lets one sender up to their own limit, whatever others have had", admins.filter(Boolean).length === 3 && admins.every((r) => typeof r.rowid === "number"));

let refused = false;
try { await takeLog(d1, { table: "sqlite_master", value: 1, at: NOW, keep: 1, perKey: [1, 1] }); } catch { refused = true; }
check("a table that isn't one of the log tables is refused outright", refused);

const failed = results.filter((ok) => !ok).length;
console.log(failed ? `\n${failed} failed` : "\nAll passed.");
process.exit(failed ? 1 : 0);
