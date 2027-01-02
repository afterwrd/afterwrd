// Photos the owner adds on afterwrd: the helpers shared by signed posts (items.js) and albums (photos.js).
import { HASH_RE } from "../base/media.js";
import { mediaStore } from "../base/objects.js";
import { now, randomHex } from "../base/util.js";
import { logError } from "../base/errors.js";

const MAX_PHOTOS = 20;
const MAX_SIDE = 20_000;

// Albums afterwrd keeps for a purpose (albums.role): photos posted without an album of their own, and the owner's
// profile pictures and covers.
export const ROLE_ALBUMS = { posts: "Posted on afterwrd", profile: "Profile pictures", cover: "Cover photos" };

/** A statement making the album for `role` (ROLE_ALBUMS), unless there is one. */
export function roleAlbum(db, role) {
  return db.prepare(`INSERT INTO albums (source, name, created_at, role) SELECT 'afterwrd', ?, ?, ?
    WHERE NOT EXISTS (SELECT 1 FROM albums WHERE role = ?)`).bind(ROLE_ALBUMS[role], now(), role, role);
}

/**
 * Statements adding photos (in order) to an album: `albumId`, or else the one for `role`; and to the post whose
 * address is `postKey`, if given.
 */
export function addPhotos(db, photos, { albumId = null, role = null }) {
  return [...photos.map((f) => db.prepare(`INSERT INTO media (source, path, kind, created_at, width, height, album_id,
      hash, thumb_hash, size, type)
    VALUES ('afterwrd', ?, 'photo', ?, ?, ?, COALESCE(?, (SELECT id FROM albums WHERE role = ?)), ?, ?, ?, 'image/jpeg')`)
    .bind(`afterwrd/${f.hash}.jpg`, now(), f.width, f.height, albumId, role, f.hash, f.thumb_hash, f.size)),
  filesUsed(db, photos.flatMap((f) => [f.hash, f.thumb_hash]))];
}

/** An error message if these uploaded photos' details aren't right, or they aren't all stored yet; else null. Until
 * they're used (filesUsed) or WANTED_SECONDS are up, they aren't deleted. */
export async function checkPhotos(env, photos, max = MAX_PHOTOS) {
  if (!Array.isArray(photos) || photos.length > max) return `Up to ${max} photos at a time.`;
  const side = (n) => Number.isSafeInteger(n) && n > 0 && n <= MAX_SIDE;
  if (!photos.every((f) => f && HASH_RE.test(f.hash) && HASH_RE.test(f.thumb_hash) && side(f.width) && side(f.height)
    && Number.isSafeInteger(f.size) && f.size > 0)) {
    return "Unexpected photo details.";
  }
  const hashes = [...new Set(photos.flatMap((f) => [f.hash, f.thumb_hash]))];
  await note(env.DB, hashes, randomHex(8), now() + WANTED_SECONDS).run(); // (before asking if they're stored: removeUnusedFiles)
  const stored = (await Promise.all([...new Set(hashes.map((h) => h[0]))].map((shard) =>
    mediaStore(env, shard).has(hashes.filter((h) => h[0] === shard))))).flat();
  return stored.length === hashes.length ? null : "Some photos didn't finish uploading. Try again.";
}

// How long files are left alone for what they're going into to be kept (it's seconds).
const WANTED_SECONDS = 300;
const REMOVE_TRIES = 5;

/** Notes files as maybe unused, with a new mark; `wanted`: not to be deleted until then (if not given, left as it was). */
const note = (db, files, mark, wanted = null) => db.prepare(`INSERT INTO unused_files (hash, mark, wanted)
  SELECT DISTINCT value, ?2, COALESCE(?3, 0) FROM json_each(?1) WHERE true
  ON CONFLICT (hash) DO UPDATE SET mark = excluded.mark, wanted = COALESCE(?3, wanted)`).bind(JSON.stringify(files), mark, wanted);

/** A statement for the batch that puts files in media: they're used now, so there's nothing to note. */
export const filesUsed = (db, files) => db.prepare("DELETE FROM unused_files WHERE hash IN (SELECT value FROM json_each(?))").bind(JSON.stringify(files));

/** Files noted before are left alone for `seconds`, as they may be used again (an import, which asks what's here already). */
export const wantAgain = (db, files, seconds) => db.prepare(`UPDATE unused_files SET mark = ?2, wanted = MAX(wanted, ?3)
  WHERE hash IN (SELECT value FROM json_each(?1))`).bind(JSON.stringify(files), randomHex(8), now() + seconds).run();

/**
 * Deletes stored files nothing in the archive uses any more (a photo can share a file with an imported one). They're noted
 * first (unused_files), and each note goes only once its file has, or is found to be used: whatever's left, as storage
 * failed or uploads kept coming, goes the next time something is deleted. `done`: nothing's waiting to use them after all.
 * `all`: every file noted before too, rather than some (the last time anything's deleted here).
 *
 * A file going into something new is safe: that notes it as wanted, then asks whether it's stored (checkPhotos), which
 * counts as an upload. So either this sees that it's wanted, or `remove` is refused and it's looked up again, or it's gone
 * already and the person's asked to try again.
 */
export async function removeUnusedFiles(env, files, { done = false, all = false } = {}) {
  const db = env.DB;
  const mark = randomHex(8);
  const these = files.filter(Boolean).map(String);
  if (these.length) await note(db, these, mark, done ? 0 : null).run();
  const before = (await db.prepare("SELECT hash FROM unused_files WHERE mark != ? AND wanted <= ? LIMIT ?").bind(mark, now(), all ? -1 : 200).all()).results;
  const asked = JSON.stringify([...new Set([...these, ...before.map((r) => String(r.hash))])]);
  // Storage that fails is left for the next time (its files are noted), without stopping the rest: what they were in has
  // gone, as asked, and this is only tidying up.
  /** @type {Set<string>} */
  const failing = new Set();
  for (let tries = 0; tries < REMOVE_TRIES; tries++) {
    if (!(await removeUnused(env, asked, failing))) return;
  }
}

/** One go at it, leaving out (and adding to) the storage that's `failing`: whether any are to be looked up again. */
async function removeUnused(env, asked, failing) {
  const db = env.DB;
  /** @type {Map<string, string>} */
  const marks = new Map();
  /** One storage object's part, or null if it fails. */
  const each = async (shard, work) => {
    try { return await work(mediaStore(env, shard)); } catch (error) {
      failing.add(shard);
      logError("Deleting files nothing uses", error);
      return null;
    }
  };
  const shards = [...new Set(JSON.parse(asked).map((h) => h[0]))].filter((shard) => !failing.has(shard));
  await Promise.all(shards.map((shard) => each(shard, async (store) => { marks.set(shard, await store.mark()); })));
  // (The hashes go as one JSON list, not a ? each: SQLite here takes at most 100 bound values, and a post's 20 photos
  // and their thumbnails, looked for in each table, came to more.)
  const files = (await db.prepare("SELECT hash, mark FROM unused_files WHERE wanted <= ?2 AND hash IN (SELECT value FROM json_each(?1))")
    .bind(asked, now()).all()).results.map((r) => ({ hash: String(r.hash), mark: String(r.mark) })).filter((f) => marks.has(f.hash[0]));
  if (!files.length) return false;
  // …including by an import under way, whose photos are waiting in media_next.
  const importing = await db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'media_next'").first();
  const tables = importing ? ["media", "media_next"] : ["media"];
  const { results } = await db.prepare(tables.map((t) => `SELECT hash FROM ${t} WHERE hash IN (SELECT value FROM json_each(?1))
    UNION SELECT thumb_hash FROM ${t} WHERE thumb_hash IN (SELECT value FROM json_each(?1))`).join(" UNION "))
    .bind(JSON.stringify(files.map((f) => f.hash))).all();
  const used = new Set(results.map((u) => String(u.hash)));
  const unused = files.filter((f) => !used.has(f.hash));
  const went = await Promise.all([...new Set(unused.map((f) => f.hash[0]))].map(async (shard) => {
    const these = unused.filter((f) => f.hash[0] === shard);
    return (await each(shard, (store) => store.remove(these.map((f) => f.hash), marks.get(shard)))) === null ? [] : these;
  }));
  const seen = [...files.filter((f) => used.has(f.hash)), ...went.flat()];
  // (Only the notes looked at: one made again since, as the last thing using the file went, has another mark.)
  if (seen.length) {
    await db.prepare(`DELETE FROM unused_files WHERE (hash, mark) IN
      (SELECT value ->> 'hash', value ->> 'mark' FROM json_each(?))`).bind(JSON.stringify(seen)).run();
  }
  return files.filter((f) => !failing.has(f.hash[0])).length > seen.filter((f) => !failing.has(f.hash[0])).length;
}
