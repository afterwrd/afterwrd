// "No keys in exports" (src/export.js), checked rather than trusted. Download everything gives a table's columns as the
// list says, and most of the 19 say `*`, so a column added to one of them later (by a migration whose writer won't be
// thinking of the download) would be handed over at once. This builds the real tables from the real migrations, in an
// in-memory SQLite database, as scripts/row-types.mjs does, and fails if any exported column is named like a key, a
// secret, a token, a setup code, a session or a hash of one, unless it is on the short list below of columns that are
// public, or locked with the recovery code, each with its reason. Also: every table named exists, and so does every column.
//   node --no-warnings test/exports.mjs   (after test/quick.sh has built $OUT/bundle.mjs)
import { readdirSync, readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath, pathToFileURL } from "node:url";

const { TABLES } = await import(pathToFileURL(`${process.env.OUT}/bundle.mjs`).href);
const worker = fileURLToPath(new URL("..", import.meta.url));
const db = new DatabaseSync(":memory:");
const statements = (sql) => sql.split("\n").map((line) => line.replace(/--.*$/, "")).join("\n").split(";").map((s) => s.trim()).filter(Boolean);
const prepared = (sql, params = []) => ({ sql, params, bind: (...values) => prepared(sql, values),
  all: async () => ({ results: db.prepare(sql).all(...params) }), first: async () => db.prepare(sql).get(...params) ?? null,
  run: async () => db.prepare(sql).run(...params) });
const d1 = { prepare: (sql) => prepared(sql), batch: async (list) => list.map((s) => db.prepare(s.sql).run(...s.params)) };
for (const file of readdirSync(`${worker}migrations`).sort()) {
  if (file.endsWith(".sql")) for (const s of statements(readFileSync(`${worker}migrations/${file}`, "utf8"))) db.exec(s);
  else if (file.endsWith(".js")) {
    const { default: migration } = await import(pathToFileURL(`${worker}migrations/${file}`).href);
    for (const s of await migration(d1)) db.prepare(s.sql).run(...s.params);
  }
}

const results = [];
const check = (name, ok, extra = "") => { results.push(ok); console.log(`${ok ? "PASS" : "FAIL"}  ${name}${extra ? `  (${extra})` : ""}`); };

// A column that looks like one of these may be a secret, or what lets one be found.
const SECRETISH = /key|secret|token|setup|private|session|hash|jwk|password|refresh|credential|wrapped|proof|p256dh/i;
// What is allowed through anyway, and why. Adding to this list is the decision "this is fine to hand over": say why.
const PUBLIC = {
  "settings.key": "the name of a setting (only the few named in export.js are given), not a key",
  "posts.key": "a post's own id (not a key that signs)",
  "media.hash": "the photo's content hash: its name in storage, shown in its public address",
  "media.thumb_hash": "the same, for the thumbnail",
  "known_delegations.key": "a browser's public key, which friends need to check what it signed",
  "known_delegations.proof": "the passkey's proof of that delegation: public, sent to friends with what it signed",
  "diary_keys.credential": "which passkey locked the copy: an id, not a secret",
  "diary_keys.wrapped": "the diary's key, locked with the recovery code: without the code it opens nothing",
};

const names = (table, entry) => entry.columns === "*"
  ? db.prepare(`PRAGMA table_info("${table}")`).all().map((c) => c.name)
  : entry.columns.split(",").map((c) => c.trim());

const found = [];
const unknown = [];
for (const [table, entry] of Object.entries(TABLES)) {
  const real = new Set(db.prepare(`PRAGMA table_info("${table}")`).all().map((c) => c.name));
  if (!real.size) { unknown.push(table); continue; }
  for (const column of names(table, entry)) {
    if (!real.has(column)) unknown.push(`${table}.${column}`);
    else if (SECRETISH.test(column) && !PUBLIC[`${table}.${column}`]) found.push(`${table}.${column}`);
  }
}
check("every table and column the download names exists", !unknown.length, unknown.join(", "));
check("no exported column is named like a key, secret, token, setup code, session or hash (unless listed as public, with a reason)", !found.length, found.join(", "));
const used = new Set(Object.entries(TABLES).flatMap(([t, e]) => names(t, e).map((c) => `${t}.${c}`)));
check("every column on the list of public ones is still exported (so the list doesn't grow stale)", Object.keys(PUBLIC).every((k) => used.has(k)),
  Object.keys(PUBLIC).filter((k) => !used.has(k)).join(", "));
// The private things the brief names are never exported by name, whatever the table.
const NEVER = ["setup", "their_key", "key_hash", "token_hash", "session_hash", "privateJwk", "p256dh", "refresh_token", "access_token", "auto_key", "auto_refresh"];
check("none of util.js's secret columns is exported", [...used].every((k) => !NEVER.includes(k.split(".")[1])));
// Settings: only the named keys.
check("settings are given only by name, not all of them", TABLES.settings.columns === "key, value" && /^key IN \(/.test(TABLES.settings.where ?? ""));

process.exit(results.every(Boolean) ? 0 : 1);
