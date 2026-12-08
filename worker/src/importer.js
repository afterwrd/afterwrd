// The owner's import, driven by the browser (public/static/import/main.js), which reads the Facebook export
// and sends only what the chosen sections need:
//   POST /_admin/import/start      empty <table>_next copies of the archive's tables
//   POST /_admin/import/rows       {table, rows} into <table>_next
//   POST /_admin/import/missing    {hashes} -> which files aren't stored yet
//   PUT  /_admin/import/files/<sha256>   one photo, video or thumbnail
//   POST /_admin/import/finish     {sections}: swap every _next table in at once (leaving out what the owner deleted
//                                  from an earlier one: photos.js), then delete unused files
// /_admin/import/move is the other kind of import: a whole afterwrd site from its Download everything (move.js).
// Visitors keep seeing the previous import until finish swaps the tables in one transaction. Posts, photos and albums
// made on afterwrd share their tables with Facebook's (schema.js `merged`) and are never touched by an import.
import { POST_KEY_RE } from "../public/static/activity.js";
import { ARCHIVE, createTable, MAX_FILE, SERVABLE_TYPES } from "../public/static/import/schema.js";
import { SECTIONS } from "../public/static/import/select.js";
import { importPage } from "./views/import.js";
import { handleMove, PAST_RE } from "./move.js";
import { HASH_RE } from "./media.js";
import { mediaStore } from "./objects.js";
import { html, json, pageData, readJson, Refusal } from "./util.js";
import { ACCOUNT, dayOf } from "./limits.js";
import { ownUsage } from "./allowances.js";
import { selfHosted } from "./hosting.js";
import { headerMe } from "./photos.js";
import { friendsSee, recountShared } from "./share.js";
import { removeSetting, SETTING, setSetting } from "./settings.js";

// Of the Facebook download, what friends' sites can be shown (share.js), if the owner says so.
const FRIENDS_CAN_SEE = ["posts", "photos"];

// D1 limits statements to 100 KB of UTF-8; a JavaScript character is at most 3 bytes of it.
const STATEMENT_CHARS = 30_000;
const MAX_UPLOAD_ID = 100_000_000; // far more rows than any download has
const SHARDS = [..."0123456789abcdef"];

export async function handleImport(request, env, url, owner) {
  const path = url.pathname.slice("/_admin/import".length);
  if (path === "/move" || path.startsWith("/move/")) return handleMove(request, env, url, owner);
  if (request.method === "GET" && path === "") {
    return html(importPage(pageData(env, { owner: owner.name, friendsSee: await friendsSee(env.DB), me: await headerMe(env.DB, owner) })));
  }

  const file = /^\/files\/([0-9a-f]{64})$/.exec(path);
  if (request.method === "PUT" && file) return storeFile(request, env, file[1]);
  if (request.method !== "POST") return new Response("Not found", { status: 404 });

  const body = await readJson(request);
  try {
    if (path === "/check") return json(await writesCheck(env, ARCHIVE, body, { replacing: true }));
    if (path === "/start") return await start(env);
    if (path === "/rows") return await rows(env, body);
    if (path === "/missing") return await missing(env, body);
    if (path === "/finish") return await finish(env, body);
  } catch (error) {
    if (error instanceof Refusal) return json({ error: error.message }, error.status);
    throw error; // a fault is logged and answered as one (app.js), not shown as words
  }
  return new Response("Not found", { status: 404 });
}

// How much an import or a move may write (security review 2026-12 H4). Cloudflare's free plan allows ACCOUNT.written
// rows written a day for the whole account (an index entry is a row too), and once they're used the site and its
// groups can't save anything until midnight UTC. The rows go in all at once at the end, so rows that need more than
// ROWS_AT_MOST of a day are refused; a whole import that would take today past SAFE is asked about first. Photos and
// videos already sent aren't sent again, so those can carry on another day.
const ROWS_AT_MOST = 0.9;
const SAFE = 0.9;
const WRITES_A_FILE = 8; // a file and its thumbnail, each a row and a chunk, with their keys (media.js)

/**
 * About how many rows an import or move of `rows` ({table: how many}) and `files` (how many photos and videos at
 * most) would write, how many the account has written today, and whether that's too many: { writes, files, today,
 * limit, tooBig, mayStop }. Nothing to say on a self-hosted site (hosting.js: no daily limits). `replacing`: an import,
 * whose rows take the place of the last import's (each of those deleted is written too).
 * @param {Env} env @param {Record<string, any>} known the tables that may come, by name @param {any} body
 */
export async function writesCheck(env, known, { rows = {}, files = 0 } = {}, { replacing = false } = {}) {
  if (selfHosted(env)) return { ok: true };
  const db = env.DB;
  let writes = 0;
  for (const [table, n] of Object.entries(rows && typeof rows === "object" ? rows : {})) {
    if (!Object.hasOwn(known, table) || !Number.isSafeInteger(n) || n < 0) throw new Refusal("Bad rows.");
    // Its indexes (one that covers only some rows, as media's for photos in no album or in an album, counted once).
    const index = await db.prepare(`SELECT SUM(sql IS NULL OR sql NOT LIKE '% WHERE %') AS full, SUM(sql LIKE '% WHERE %') AS some
      FROM sqlite_master WHERE type = 'index' AND tbl_name = ?`).bind(table).first();
    const indexes = Number(index?.full ?? 0) + Math.min(1, Number(index?.some ?? 0));
    // Each row twice (taken in, then put in place), and its index entries once.
    writes += n * (2 + indexes);
    if (replacing) {
      const merged = ARCHIVE[table]?.merged;
      const there = Number((await db.prepare(`SELECT COUNT(*) AS n FROM ${table}${merged ? " WHERE source = 'facebook'" : ""}`).first().catch(() => null))?.n ?? 0);
      writes += there * (1 + indexes);
    }
  }
  const fileWrites = (Number.isSafeInteger(files) && files > 0 ? files : 0) * WRITES_A_FILE;
  const day = dayOf();
  const own = (await ownUsage(db)).find((d) => d.day === day)?.written ?? 0;
  const groups = Number((await db.prepare("SELECT SUM(rows_written) AS n FROM usage WHERE site LIKE 'group:%' AND day = ?").bind(day).first())?.n ?? 0);
  const today = own + groups;
  return { writes, files: fileWrites, today, limit: ACCOUNT.written,
    tooBig: writes > ACCOUNT.written * ROWS_AT_MOST, mayStop: today + writes + fileWrites > ACCOUNT.written * SAFE };
}

async function start(env) {
  const statements = Object.keys(ARCHIVE).flatMap((table) => [
    `DROP TABLE IF EXISTS ${table}_next`,
    createTable(`${table}_next`, table),
  ]);
  await env.DB.batch(statements.map((s) => env.DB.prepare(s)));
  return json({ ok: true });
}

// Values go into the SQL as literals: D1 allows only 100 bound parameters per statement, far fewer than a
// batch of rows needs. Only known columns and plain values are accepted, and strings are quoted.
async function rows(env, { table, rows: list }) {
  const spec = ARCHIVE[table];
  if (!spec || !Array.isArray(list) || !list.length || list.length > 5000) throw new Refusal("Bad rows.");
  const columns = Object.keys(spec.columns);
  const tuples = list.map((row) => {
    if (!row || typeof row !== "object" || Object.keys(row).some((k) => !columns.includes(k))) {
      throw new Refusal(`Unexpected columns for ${table}.`);
    }
    return `(${columns.map((c) => literal(checked(table, c, spec.columns[c], row[c]))).join(", ")})`;
  });
  await env.DB.batch(insertStatements(`${table}_next`, columns, tuples).map((s) => env.DB.prepare(s)));
  return json({ ok: true });
}

/** INSERTs of these value tuples ("(1, 'a')"), as few as D1's statement size allows; also used by move.js. */
export function insertStatements(into, columns, tuples) {
  const statements = [];
  let batch = [];
  let chars = 0;
  const flush = () => {
    if (batch.length) statements.push(`INSERT INTO ${into} (${columns.join(", ")}) VALUES ${batch.join(", ")}`);
    batch = [];
    chars = 0;
  };
  for (const tuple of tuples) {
    if (chars + tuple.length > STATEMENT_CHARS) flush();
    batch.push(tuple);
    chars += tuple.length;
  }
  flush();
  if (statements.length > 40) throw new Refusal("Too many rows in one request.");
  return statements;
}

// Every value must suit its column, so nothing unexpected (markup in a number, a fake file address) can reach
// the pages even if the uploader were tampered with.
function checked(table, column, type, value) {
  const bad = () => new Refusal(`Unexpected value for ${table}.${column}.`);
  // Nothing where the column needs something: said here, not left to the database to fail on (that is a fault now).
  if (value === null || value === undefined) {
    if (type.includes("NOT NULL")) throw bad();
    return null;
  }
  if (type.startsWith("INTEGER")) {
    if (!Number.isSafeInteger(value)) throw bad();
    // A time that's in the past by nature, as a move takes it (move.js): never after now, or one made-up post could
    // stay at the top of every page that sorts by date, and of friends' views of them.
    if (PAST_RE.test(column) && (value < 0 || value > Math.floor(Date.now() / 1000) + 600)) throw bad();
  } else if (type.startsWith("REAL")) {
    if (typeof value !== "number" || !Number.isFinite(value)) throw bad();
  } else if (typeof value !== "string" || value.length > 1_000_000) throw bad();
  if (table === "media" && (column === "hash" || column === "thumb_hash") && !HASH_RE.test(value)) throw bad();
  if (table === "media" && column === "type" && !SERVABLE_TYPES.has(value)) throw bad();
  // Ids count up from 1 in an upload; finish moves them above the ones in use.
  if (type.startsWith("INTEGER") && column.endsWith("id") && (value < 1 || value > MAX_UPLOAD_ID)) throw bad();
  if (table === "posts" && column === "key" && !POST_KEY_RE.test(value)) throw bad();
  return value;
}

export function literal(value) {
  if (value === null || value === undefined) return "NULL";
  if (typeof value === "number" && Number.isFinite(value)) return String(value);
  if (typeof value === "string") return `'${value.replaceAll("'", "''")}'`;
  throw new Error("Unexpected value.");
}

async function missing(env, { hashes }) {
  if (!Array.isArray(hashes) || hashes.length > 1000 || !hashes.every((h) => HASH_RE.test(h))) {
    throw new Refusal("Bad hashes.");
  }
  const found = new Set((await Promise.all(SHARDS.map((shard) => {
    const mine = hashes.filter((h) => h[0] === shard);
    return mine.length ? mediaStore(env, shard).has(mine) : [];
  }))).flat());
  return json({ missing: hashes.filter((h) => !found.has(h)) });
}

async function storeFile(request, env, hash) {
  const type = request.headers.get("Content-Type");
  if (!SERVABLE_TYPES.has(type)) return json({ error: `Can't store files of type ${type}.` }, 415);
  if (Number(request.headers.get("Content-Length")) > MAX_FILE) return json({ error: "File too big." }, 413);
  return mediaStore(env, hash).fetch(new Request(`https://media/${hash}`, {
    method: "PUT",
    headers: { "Content-Type": type },
    body: request.body,
  }));
}

async function finish(env, { sections, friends = [] }) {
  if (!Array.isArray(sections) || !sections.length || !sections.every((s) => SECTIONS.includes(s))) {
    throw new Refusal("Bad sections.");
  }
  // What friends may see (share.js friendsSee): of Posts and Photos, only what's published.
  const friendsSee = Array.isArray(friends) ? FRIENDS_CAN_SEE.filter((s) => friends.includes(s) && sections.includes(s)) : [];
  const db = env.DB;
  // How far each merged table's uploaded ids move: above every id it has used, so a Facebook row never takes an
  // afterwrd row's id, or one a deleted row had.
  const shift = {};
  for (const table of Object.keys(ARCHIVE).filter((t) => ARCHIVE[t].merged)) {
    const max = await db.prepare(`SELECT COALESCE(MAX(id), 0) AS n FROM ${table}`).first();
    const used = await db.prepare("SELECT COALESCE(MAX(seq), 0) AS n FROM sqlite_sequence WHERE name = ?").bind(table)
      .first().catch(() => ({ n: 0 }));
    shift[table] = Math.max(max.n, used.n);
  }
  // One transaction: if any _next table is missing the whole swap rolls back and the old import stays.
  const statements = Object.entries(ARCHIVE).flatMap(([table, { columns, merged, refs = {}, indexes = {} }]) => {
    const names = Object.keys(columns);
    const values = names.map((c) => (c === "id" && merged ? `id + ${shift[table]}`
      : refs[c] ? `${c} + ${shift[refs[c]]}` : c)).join(", "); // NULL + n stays NULL
    return merged ? [
      `DELETE FROM ${table} WHERE source = 'facebook'`,
      `INSERT OR IGNORE INTO ${table} (source, ${names.join(", ")}) SELECT 'facebook', ${values} FROM ${table}_next`,
      `DROP TABLE ${table}_next`,
    ] : [
      `DROP TABLE IF EXISTS ${table}`,
      createTable(table, table),
      `INSERT OR IGNORE INTO ${table} (${names.join(", ")}) SELECT ${values} FROM ${table}_next`,
      `DROP TABLE ${table}_next`,
      ...Object.entries(indexes).map(([name, column]) => `CREATE INDEX ${name} ON ${table}(${column})`),
    ];
  });
  // What the owner deleted from an earlier import (photos.js), left out of this one: a post with its photos and
  // videos, and a photo or video wherever it's shown.
  const deleted = (what) => `(SELECT key FROM facebook_removed WHERE what = '${what}')`;
  const leftOut = [
    `DELETE FROM media WHERE source = 'facebook' AND (hash IN ${deleted("media")}
      OR post_id IN (SELECT id FROM posts WHERE source = 'facebook' AND key IN ${deleted("post")}))`,
    `DELETE FROM posts WHERE source = 'facebook' AND key IN ${deleted("post")}`,
  ];
  // Then no link to a row this import didn't bring (a section left out) or didn't keep: unlinked, so a row made later
  // and given that number (an album of the owner's, say) can't pick up Facebook's photos, or share them.
  const kept = (target) => (ARCHIVE[target].merged ? `(SELECT id FROM ${target} WHERE source = 'facebook')` : `(SELECT id FROM ${target})`);
  const unlinked = Object.entries(ARCHIVE).flatMap(([table, { columns, merged, refs = {} }]) => Object.entries(refs).map(([column, target]) =>
    (columns[column].includes("NOT NULL") ? `DELETE FROM ${table} WHERE ${column} NOT IN ${kept(target)}`
      : `UPDATE ${table} SET ${column} = NULL WHERE ${merged ? "source = 'facebook' AND " : ""}${column} IS NOT NULL
        AND ${column} NOT IN ${kept(target)}`)));
  await db.batch([
    ...statements.map((s) => db.prepare(s)),
    ...leftOut.map((s) => db.prepare(s)),
    ...unlinked.map((s) => db.prepare(s)),
    setSetting(db, SETTING.sections, JSON.stringify(sections)),
    setSetting(db, SETTING.friendsSee, JSON.stringify(friendsSee)),
    // Imported again: Home stops asking for it (sitecopy.js, when the archive was too big to move).
    removeSetting(db, SETTING.archiveDropped),
    ...recountShared(db),
  ]);

  const { results } = await env.DB.prepare(`
    SELECT hash FROM media WHERE hash IS NOT NULL
    UNION SELECT thumb_hash FROM media WHERE thumb_hash IS NOT NULL`).all();
  const live = results.map((r) => r.hash);
  const removed = await Promise.all(SHARDS.map((shard) =>
    mediaStore(env, shard).keepOnly(live.filter((h) => h[0] === shard))));
  return json({ ok: true, removed: removed.reduce((a, b) => a + b, 0) });
}
