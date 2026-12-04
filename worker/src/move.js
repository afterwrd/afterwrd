// Moving a whole afterwrd site here (to a server of your own, say, or back to Cloudflare): the other site's Download
// everything carries its rows as they are (site/ in the zip, export.js), and this takes them in. The browser reads the
// zip (public/static/import/move.js) and sends it a piece at a time:
//   GET  /_admin/import/move           the page
//   POST /_admin/import/move/check     {about}: can this download come here? (same database, nothing here yet)
//   POST /_admin/import/move/start     {about}: empty <table>_move copies of the tables that move
//   POST /_admin/import/move/rows      {table, rows} into <table>_move
//   POST /_admin/import/move/finish    {about}: every _move table in at once, once every photo is stored
// Photos and videos go first, through the Facebook import's /_admin/import/missing and /files/<sha256>.
//
// Only what's the owner's own moves: photos, albums, the Facebook archive and the profile pictures, and (with an
// identity) everything signed. The download is the owner's, but could have come from anyone
// else, so every value is checked as the Facebook import checks its own.
//
// afterwrd 2 (step 4f): a site with an identity moves with it. The identity comes first, by a signed change of address
// that waits 7 days (movein.js, keys.js); then the download brings its signed posts and their lists too, every list
// checked against that identity before anything is taken (POST /_admin/import/move/verify), and its friends, who are
// identities now, with nothing secret about them, the diary's key locked with the recovery code, and the groups they're in
// (each group follows them here once it sees their change of address in effect: groupmembers.js signedMember).
//   POST /_admin/import/move/identity/…   movein.js
//   POST /_admin/import/move/verify       {about, after}: checks the next lists in the download -> {next}
import { MAX_LIST_NAME } from "./friendlists.js";
import { POST_KEY_RE } from "../public/static/activity.js";
import { SERVABLE_TYPES } from "../public/static/import/schema.js";
import { SECTIONS } from "../public/static/import/select.js";
import { TABLES } from "./export.js";
import { insertStatements, literal } from "./importer.js";
import { HASH_RE, mediaStore } from "./media.js";
import { DATABASE } from "./migrate.js";
import { siteOrigin } from "./sites.js";
import { headerMe } from "./photos.js";
import { html, json, now, pageData } from "./util.js";
import { recountShared } from "./share.js";
import { writesCheck } from "./importer.js";
import { movePage } from "./views/import.js";
import { handleMoveIdentity, identityStatements, moveIn, sentOk, verifyLists } from "./movein.js";
import { b64url, utf8 } from "../public/static/signed.js";
import { CHECK_RE, WRAPPED_RE } from "./diary.js";
import { MAX_GROUP_ABOUT, MAX_GROUP_NAME, MAX_GROUP_RULES } from "./groups.js";
import { MAX_GROUP_LABELS, readLabels } from "../public/static/labels.js";

/** The tables that move, in the order they go in. */
export const MOVED = ["settings", "albums", "posts", "media", "facebook_people", "facebook_post_tags", "facebook_comments",
  "facebook_reactions", "facebook_tagged_photos"];
// With an identity, these come too: its signed posts and their lists, what the owner sent to friends' posts, their
// friends, and the browser keys behind it all (checked before they're taken: movein.js).
const SIGNED = ["items", "item_photos", "item_guests", "item_uninvited", "lists", "list_pages", "sent", "connections", "known_delegations",
  "friend_lists", "friend_list_members", "likes", "liked", "diary_keys", "groups"];
// Only to check the download by: the identities of everyone who wrote in it, learnt again here as they're met.
const CHECK_ONLY = ["identities"];
/** The tables a download brings: with its identity, or (a site that never had one) without. */
const tablesOf = (about) => (about?.person ? [...MOVED, ...SIGNED, ...CHECK_ONLY] : MOVED);
const ALL = [...MOVED, ...SIGNED, ...CHECK_ONLY];
// Only the owner's choices move from settings; the rest of it is the site's own keys, which the download hasn't got.
const SETTINGS = ["sections", "friends_see", "profile_hash", "cover_hash", "birthday", "diary_check"];
// A site that has anything in these isn't new: moving would mix two sites together, and its rows would be replaced.
const IN_USE = [...MOVED.filter((t) => t !== "settings"), "connections", "groups", "items", "lists", "sent"];
// Checked again in the same transaction as the move itself, so nothing made in the meantime (in another tab) is lost.
// (A chain of EXISTS, not one UNION: D1 allows only a few terms in a compound SELECT.)
const STILL_NEW = `SELECT CASE WHEN ${IN_USE.map((t) => `EXISTS (SELECT 1 FROM ${t})`).join(" OR ")} THEN json('not new') END`;
const ID_RE = /^[A-Za-z0-9_-]{43}$/;
const MAX_TEXT = 1_000_000; // the Facebook archive's own text (its posts can be long)
const MAX_NAME = 100;
const MAX_ID = 1e12; // as the Facebook import's ids (importer.js): room to spare, far inside JavaScript's safe integers
// Times that are in the past by nature: none may be later than now (a comment dated 2099 would use up a friend's
// allowance for good, limits counting what's recent), here or in the Facebook import (importer.js). A start, an end or a poll's closing time may be ahead.
export const PAST_RE = /^(created|edited|replaced|voted|changed|cancelled|closed|taken)_at$|^last_modified$/;
// Longest text a column may hold: as afterwrd lets it be written. Posts written here are checked as rows (rows()).
// Looked up when used, not when this file starts: limits read from other files as it starts could be found before
// they're set, if a change elsewhere altered the order files start in, and silently fall back to MAX_TEXT.
const longest = (column) => ({ "connections.name": MAX_NAME, "friend_lists.name": MAX_LIST_NAME,
  "items.audience_label": MAX_LIST_NAME, "groups.name": MAX_GROUP_NAME, "groups.about": MAX_GROUP_ABOUT, "groups.rules": MAX_GROUP_RULES,
  "groups.host_name": MAX_NAME, "groups.labels": 1000,
  // 50 entries of a list, each up to a record and its content (lists.js)
  "list_pages.entries": 3_000_000 })[column];
// What a row of one table points at in another, as in the Facebook import (schema.js refs): after the move, pointers
// to rows the download didn't bring are removed (NOT NULL) or emptied, so nothing made later on this site picks up a
// planted photo by being given that number.
const POINTERS = [["media", "album_id", "albums", "id"], ["media", "post_id", "posts", "id"], ["albums", "cover_media_id", "media", "id"],
  ["facebook_people", "profile_media_id", "media", "id"], ["facebook_people", "cover_media_id", "media", "id"],
  ["facebook_post_tags", "post_id", "posts", "id", true], ["facebook_post_tags", "person_id", "facebook_people", "id", true],
  // The owner's lists of friends (friendlists.js): of friends who came, and posts naming a list that did.
  ["friend_list_members", "list_id", "friend_lists", "id", true], ["friend_list_members", "connection_id", "connections", "id", true],
  ["items", "audience_list", "friend_lists", "id"], ["likes", "item", "items", "id", true]];

export async function handleMove(request, env, url, owner) {
  const path = url.pathname.slice("/_admin/import/move".length);
  if (request.method === "GET" && path === "") {
    const mi = await moveIn(env, url);
    const own = Boolean(await env.DB.prepare("SELECT 1 FROM own_identity WHERE id = 1").first());
    const moving = mi && { stage: mi.stage, from: mi.from, at: mi.at,
      agree: `${mi.from}/_admin/keys/move?move=${b64url(utf8(JSON.stringify({ request: mi.request, proof: mi.proof })))}` };
    return html(movePage(pageData(env, { me: await headerMe(env.DB, owner), site: url.origin, moving, own })));
  }
  if (request.method !== "POST") return new Response("Not found", { status: 404 });
  if (path.startsWith("/identity/")) return handleMoveIdentity(request, env, url, owner, path.slice("/identity".length));
  const body = await request.json().catch(() => ({}));
  try {
    if (path === "/check") {
      const { ok, from, tables } = await ready(env, url, body.about);
      return json({ ok, from, tables });
    }
    // How much it will write today (importer.js writesCheck): any table a download can bring.
    if (path === "/size") {
      return json(await writesCheck(env, Object.fromEntries([...MOVED, ...SIGNED, ...CHECK_ONLY].map((t) => [t, true])), body)
        .catch((error) => { throw new MoveRefused(error.message); }));
    }
    if (path === "/start") return json(await start(env, url, body.about));
    if (path === "/rows") return json(await rows(env, url, body));
    if (path === "/verify") return json(await verify(env, url, body));
    if (path === "/finish") return json(await finish(env, url, body.about));
  } catch (error) {
    if (error instanceof MoveRefused) return json({ error: error.message }, 400);
    throw error;
  }
  return new Response("Not found", { status: 404 });
}

class MoveRefused extends Error {}
const refuse = (message) => { throw new MoveRefused(message); };

/** Whether `about` (the download's site/about.json) can come here; returns where it's from. */
async function ready(env, url, about) {
  if (about?.format !== 1) refuse("This isn't a download this version of afterwrd can read. Make it again from Download everything on your old site.");
  const from = siteOrigin(about.site, env);
  if (!from) refuse("This download doesn't say which site it came from.");
  if (from === url.origin) refuse("This download is from this site.");
  // afterwrd 2: a site with an identity moves with it, which comes first (movein.js): the download is taken only once
  // that's in effect here, and only for that identity, from that site.
  let mi = null;
  if (about.person) {
    mi = await moveIn(env, url);
    if (!mi || mi.stage === "agree" || mi.stage === "cancelled" || mi.person !== about.person || mi.from !== from) {
      refuse("This download has your identity in it, so it can only come once your identity has moved here. Start at the top of this page, with your old site's address.");
    }
    if (mi.stage === "waiting") refuse(`Your identity moves here on ${new Date(mi.at * 1000).toUTCString().slice(0, 16)}. Make your download on your old site then, and bring it in.`);
  } else if (Number(about.signed) > 0) {
    refuse("This download has signed posts but not the identity they're signed by. Make it again from Download everything on your old site.");
  }
  if (about.database !== DATABASE) {
    refuse(`This download was made by afterwrd ${String(about.version ?? "?").slice(0, 20)}, which keeps things differently from `
      + "this site's version. Update whichever of the two sites is older, so both run the same version, then make the download again.");
  }
  const counts = await env.DB.batch(IN_USE.map((t) => env.DB.prepare(`SELECT COUNT(*) AS n FROM ${t}`)));
  if (counts.some((c) => c.results[0].n > 0)) {
    refuse("This site already has posts, photos, friends or an import of its own. A site can only be moved into a new one, before anything is on it.");
  }
  return { ok: true, from, tables: tablesOf(about), mi };
}

async function start(env, url, about) {
  await ready(env, url, about);
  await env.DB.batch([...ALL.map((t) => `DROP TABLE IF EXISTS ${t}_move`), "DROP TABLE IF EXISTS move_checked", ...tablesOf(about).map((t) =>
    `CREATE TABLE ${t}_move AS SELECT ${columnsOf(t, null) ?? "*"} FROM ${t} WHERE 0`)].map((s) => env.DB.prepare(s)));
  return { ok: true };
}

/** Checks the download's next lists (movein.js verifyLists); once checking has started, no more rows come. */
async function verify(env, url, { about, after = "" }) {
  const { mi } = await ready(env, url, about);
  if (!mi) refuse("There's nothing to check in this download.");
  if (typeof after !== "string" || after.length > 43) refuse("Bad request.");
  /** @type {any} */
  let checked;
  try { checked = await verifyLists(env, url, mi, after); } catch (error) {
    if (error?.status === 409) refuse(error.message);
    throw error;
  }
  if (checked.problem === "stale") {
    refuse("This download is older than what your old site holds now, so nothing was moved. Make it again on your old site (Download everything), now the move has taken effect, and bring that one in.");
  }
  if (checked.problem) {
    refuse("One of your posts doesn't check against your identity, so nothing was moved. Make the download again on your old site, and if it happens again, tell whoever runs it.");
  }
  return checked;
}

/** The columns that move for a table: export.js's list where it gives one, else every column (null: ask the table). */
function columnsOf(table, info) {
  const listed = TABLES[table].columns;
  if (listed !== "*") return listed.split(",").map((c) => c.trim()).join(", ");
  return info ? info.map((c) => c.name).join(", ") : null;
}

/** The table's columns: name, declared type and whether it may be empty. */
async function tableInfo(env, table) {
  const { results } = await env.DB.prepare(`PRAGMA table_info(${table})`).all();
  const wanted = columnsOf(table, results).split(", ");
  return results.filter((c) => wanted.includes(c.name)).map((c) => ({ name: c.name, type: String(c.type).toUpperCase(),
    required: Boolean(c.notnull) && c.dflt_value === null && !c.pk, key: Boolean(c.pk) }));
}

async function rows(env, url, { table, rows: list }) {
  if (!ALL.includes(table) || !Array.isArray(list) || !list.length || list.length > 5000) refuse("Bad rows.");
  // Nothing more once the lists have been checked: what's checked is what goes in (movein.js).
  if (await env.DB.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'move_checked'").first()) refuse("Start the move again.");
  if (!(await env.DB.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").bind(`${table}_move`).first())) refuse("Bad rows.");
  // What the owner signed on friends' posts must be the records it says, and theirs.
  if (table === "sent") {
    const mi = await moveIn(env, url);
    for (const row of list) if (!mi?.person || !(await sentOk(row, mi.person))) refuse("The download has something unexpected in sent, so nothing was moved.");
  }
  const info = await tableInfo(env, table);
  const names = info.map((c) => c.name);
  const tuples = list.map((row) => {
    if (!row || typeof row !== "object" || Object.keys(row).some((k) => !names.includes(k))) {
      refuse(`The download's ${table} don't match this site's: is it from the same version of afterwrd?`);
    }
    return `(${info.map((c) => literal(checked(env, table, c, row[c.name] ?? null))).join(", ")})`;
  });
  await env.DB.batch(insertStatements(`${table}_move`, names, tuples).map((s) => env.DB.prepare(s)));
  return { ok: true };
}

/** A value from the download, if it suits its column; anything else stops the move. */
function checked(env, table, { name, type, required, key }, value) {
  const bad = () => refuse(`The download has something unexpected in ${table}.${name}, so nothing was moved.`);
  if (value === null) return required || key ? bad() : null;
  if (type.startsWith("INTEGER")) {
    if (!Number.isSafeInteger(value)) bad();
    if ((name === "id" || name.endsWith("_id")) && (value < 1 || value > MAX_ID)) bad();
    if (PAST_RE.test(name) && (value < 0 || value > now() + 600)) bad();
  } else if (type.startsWith("REAL")) {
    if (typeof value !== "number" || !Number.isFinite(value)) bad();
  } else if (typeof value !== "string" || value.length > (longest(`${table}.${name}`) ?? MAX_TEXT)) bad();
  const ok = RULES[`${table}.${name}`]?.(value, env) ?? true;
  return ok ? value : bad();
}

const isOrigin = (v, env) => siteOrigin(v, env) === v;
const parsed = (v) => { try { return JSON.parse(v); } catch { return undefined; } };

// Values that end up in addresses, links or code paths that trust them: the same shapes afterwrd itself makes.
const RULES = {
  "settings.key": (v) => SETTINGS.includes(v),
  "media.hash": (v) => HASH_RE.test(v),
  "media.thumb_hash": (v) => HASH_RE.test(v),
  "media.type": (v) => SERVABLE_TYPES.has(v),
  "posts.key": (v) => POST_KEY_RE.test(v),
  // afterwrd 2's: ids are fingerprints; addresses are sites' (each list is checked in full before it's taken: movein.js).
  ...Object.fromEntries(["items.id", "items.author", "items.author_last", "item_photos.photo", "item_photos.post", "item_guests.item",
    "item_guests.person", "item_uninvited.item", "lists.id", "lists.owner", "lists.head", "list_pages.list", "sent.fp", "sent.host",
    "sent.item", "connections.identity", "known_delegations.key", "known_delegations.person", "identities.person", "media.item_id",
    "likes.item", "likes.person", "liked.item"]
    .map((c) => [c, (v) => ID_RE.test(v)])),
  "items.type": (v) => v === "post" || v === "photo",
  "items.audience": (v) => v === "friends" || v === "invited",
  "connections.origin": isOrigin,
  // Only the diary's copy locked with the recovery code moves (export.js): the recovery code moves with the identity.
  "diary_keys.kind": (v) => v === "recovery",
  "diary_keys.credential": (v) => CHECK_RE.test(v), // the recovery key's public half
  "diary_keys.wrapped": (v) => WRAPPED_RE.test(v),
  // The owner's groups (each its own site, which they're a member of by their identity): where, who, and their part in it.
  "groups.origin": isOrigin,
  "groups.identity": (v) => ID_RE.test(v),
  "groups.closed_by": (v) => ID_RE.test(v),
  // Only their word, as the download has it, until the group's own says otherwise (membership.js refresh, at the first read).
  "groups.role": (v) => ["owner", "admin", "member"].includes(v),
  "groups.here_anyone": (v) => v === 0 || v === 1,
  "groups.off_home": (v) => v === 0 || v === 1,
  "groups.labels": (v) => { const l = parsed(v); return Array.isArray(l) && JSON.stringify(readLabels(l, MAX_GROUP_LABELS)) === v; },
};

/** The settings that moved must hold what afterwrd would put there. */
function settingOk({ key, value }) {
  if (key === "sections") return Array.isArray(parsed(value)) && parsed(value).every((s) => SECTIONS.includes(s));
  if (key === "friends_see") return Array.isArray(parsed(value)) && parsed(value).every((s) => s === "posts" || s === "photos");
  // The owner's birthday choice (birthdays.js): their signed say-so is made again on the new site.
  if (key === "birthday") {
    const b = parsed(value);
    return Boolean(b) && typeof b === "object" && typeof b.share === "boolean" && typeof b.post === "boolean"
      && (b.month === null || (Number.isSafeInteger(b.month) && b.month >= 1 && b.month <= 12))
      && (b.day === null || (Number.isSafeInteger(b.day) && b.day >= 1 && b.day <= 31)) && (typeof b.zone === "string" && b.zone.length <= 64);
  }
  // The diary key's fingerprint (diary.js), which its copies must match.
  if (key === "diary_check") return CHECK_RE.test(value);
  return HASH_RE.test(value);
}

async function finish(env, url, about) {
  const { from, mi } = await ready(env, url, about);
  const tables = tablesOf(about);
  const db = env.DB;
  const { results: settings } = await db.prepare("SELECT key, value FROM settings_move").all();
  if (!settings.every(settingOk)) refuse("The download has something unexpected in its settings, so nothing was moved.");

  // Every photo, video and thumbnail the rows name must be here first, or posts would show holes.
  const { results: files } = await db.prepare(`SELECT hash FROM media_move WHERE hash IS NOT NULL
    UNION SELECT thumb_hash FROM media_move WHERE thumb_hash IS NOT NULL`).all();
  const wanted = [...new Set([...files.map((f) => f.hash), ...settings.filter((s) => s.key.endsWith("_hash")).map((s) => s.value)])];
  const stored = new Set((await Promise.all([..."0123456789abcdef"].map((shard) => {
    const mine = wanted.filter((h) => h[0] === shard);
    return mine.length ? mediaStore(env, shard).has(mine) : [];
  }))).flat());
  const missing = wanted.filter((h) => !stored.has(h)).length;
  if (missing) refuse(`${missing} of the download's photos and videos haven't reached this site. Was it made with "Include photos and videos" ticked?`);

  // One transaction: if anything doesn't fit (a row the tables refuse), none of it happened.
  const statements = [];
  for (const table of tables.filter((t) => !CHECK_ONLY.includes(t))) {
    const names = (await tableInfo(env, table)).map((c) => c.name);
    statements.push(table === "settings" ? `DELETE FROM settings WHERE key IN (${SETTINGS.map(literal).join(", ")})` : `DELETE FROM ${table}`);
    statements.push(`INSERT INTO ${table} (${names.join(", ")}) SELECT ${names.join(", ")} FROM ${table}_move`);
  }
  // With an identity (movein.js): only if every list was checked as it now is; the identity becomes this site's.
  const signed = mi ? identityStatements(url, mi).map(([sql, ...binds]) => db.prepare(sql).bind(...binds)) : [];
  const dropping = [...tables.map((t) => `DROP TABLE ${t}_move`), ...(mi ? ["DROP TABLE move_checked", "DROP TABLE IF EXISTS move_people"] : [])];
  // Nothing from afterwrd 1, in a download made before its posts were removed (migrations/0075): the same as went here.
  statements.push("DELETE FROM posts WHERE source = 'afterwrd'",
    "DELETE FROM media WHERE source = 'afterwrd' AND post_id IS NOT NULL AND item_id IS NULL");
  // No pointers to rows that didn't come (see POINTERS).
  for (const [table, column, target, id, required] of POINTERS) {
    statements.push(required ? `DELETE FROM ${table} WHERE ${column} NOT IN (SELECT ${id} FROM ${target})`
      : `UPDATE ${table} SET ${column} = NULL WHERE ${column} IS NOT NULL AND ${column} NOT IN (SELECT ${id} FROM ${target})`);
  }
  // Only groups with an identity carry on from here.
  if (tables.includes("groups")) statements.push("DELETE FROM groups WHERE identity IS NULL OR origin IS NULL");
  try {
    await db.batch([
      db.prepare(STILL_NEW),
      ...(mi ? [db.prepare("SELECT CASE WHEN EXISTS (SELECT 1 FROM own_identity) THEN json('not new') END")] : []),
      ...statements.map((s) => db.prepare(s)),
      ...signed,
      ...dropping.map((s) => db.prepare(s)),
      db.prepare("INSERT OR REPLACE INTO settings (key, value) VALUES ('moved_from', ?)").bind(from),
      // A download from before friends' choice was its own (migrations/0059): friends see what was published, as there.
      db.prepare(`INSERT OR IGNORE INTO settings (key, value) SELECT 'friends_see', (SELECT json_group_array(j.value) FROM settings s,
        json_each(s.value) j WHERE s.key = 'sections' AND j.value IN ('posts', 'photos')) WHERE EXISTS (SELECT 1 FROM settings WHERE key = 'sections')`),
      ...recountShared(db),
    ]);
  } catch (error) {
    await ready(env, url, about); // something was made here meanwhile: say so
    console.error("move finish", error);
    refuse("This site couldn't take some of the download's rows, so nothing was moved. Is the download from the same version of afterwrd?");
  }
  return { ok: true, from };
}
