// Photos the owner adds on afterwrd: the helpers shared by signed posts (items.js) and albums (photos.js).
import { HASH_RE } from "../base/media.js";
import { mediaStore } from "../base/objects.js";
import { now } from "../base/util.js";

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
  return photos.map((f) => db.prepare(`INSERT INTO media (source, path, kind, created_at, width, height, album_id,
      hash, thumb_hash, size, type)
    VALUES ('afterwrd', ?, 'photo', ?, ?, ?, COALESCE(?, (SELECT id FROM albums WHERE role = ?)), ?, ?, ?, 'image/jpeg')`)
    .bind(`afterwrd/${f.hash}.jpg`, now(), f.width, f.height, albumId, role, f.hash, f.thumb_hash, f.size));
}

/** An error message if these uploaded photos' details aren't right, or they aren't all stored yet; else null. */
export async function checkPhotos(env, photos, max = MAX_PHOTOS) {
  if (!Array.isArray(photos) || photos.length > max) return `Up to ${max} photos at a time.`;
  const side = (n) => Number.isSafeInteger(n) && n > 0 && n <= MAX_SIDE;
  if (!photos.every((f) => f && HASH_RE.test(f.hash) && HASH_RE.test(f.thumb_hash) && side(f.width) && side(f.height)
    && Number.isSafeInteger(f.size) && f.size > 0)) {
    return "Unexpected photo details.";
  }
  const hashes = [...new Set(photos.flatMap((f) => [f.hash, f.thumb_hash]))];
  const stored = (await Promise.all([...new Set(hashes.map((h) => h[0]))].map((shard) =>
    mediaStore(env, shard).has(hashes.filter((h) => h[0] === shard))))).flat();
  return stored.length === hashes.length ? null : "Some photos didn't finish uploading. Try again.";
}

const REMOVE_TRIES = 5;
/**
 * Deletes stored files nothing in the archive uses any more (a photo can share a file with an imported one). If anything
 * is uploaded meanwhile (the same photo, in someone else's new post), what's used is looked up again (media.js remove).
 * Any left after REMOVE_TRIES are noted (unused_files), and go the next time something is deleted.
 */
export async function removeUnusedFiles(env, files) {
  const before = (await env.DB.prepare("SELECT hash FROM unused_files LIMIT 200").all()).results.map((r) => String(r.hash));
  files = [...new Set([...files.filter(Boolean), ...before])];
  for (let tries = 0; files.length && tries < REMOVE_TRIES; tries++) files = await removeUnused(env, files);
  const done = before.filter((h) => !files.includes(h));
  if (done.length) await env.DB.prepare("DELETE FROM unused_files WHERE hash IN (SELECT value FROM json_each(?))").bind(JSON.stringify(done)).run();
  if (files.length) await env.DB.prepare("INSERT OR IGNORE INTO unused_files (hash) SELECT value FROM json_each(?)").bind(JSON.stringify(files)).run();
}

/** One go at it: returns the files to look up again. */
async function removeUnused(env, files) {
  /** @type {Map<string, string>} */
  const marks = new Map();
  await Promise.all([...new Set(files.map((h) => h[0]))].map(async (shard) => { marks.set(shard, await mediaStore(env, shard).mark()); }));
  // (The hashes go as one JSON list, not a ? each: SQLite here takes at most 100 bound values, and a post's 20 photos
  // and their thumbnails, looked for in each table, came to more.)
  // …including by an import under way, whose photos are waiting in media_next.
  const importing = await env.DB.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'media_next'").first();
  const tables = importing ? ["media", "media_next"] : ["media"];
  const { results: used } = await env.DB.prepare(tables.map((t) => `SELECT hash FROM ${t} WHERE hash IN (SELECT value FROM json_each(?1))
    UNION SELECT thumb_hash FROM ${t} WHERE thumb_hash IN (SELECT value FROM json_each(?1))`).join(" UNION "))
    .bind(JSON.stringify(files)).all();
  const unused = files.filter((h) => !used.some((u) => u.hash === h));
  return (await Promise.all([...new Set(unused.map((h) => h[0]))].map(async (shard) => {
    const these = unused.filter((h) => h[0] === shard);
    return (await mediaStore(env, shard).remove(these, marks.get(shard))) === null ? these : [];
  }))).flat();
}
