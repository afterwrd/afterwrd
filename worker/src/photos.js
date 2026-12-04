// The owner's photos and albums made on the site, and choosing a profile picture and cover:
//   GET  /_admin/photos/add?album=<id>&for=profile|cover   the page for adding photos (public/static/add-photos.js)
//   POST /_admin/photos                     {album: <id>|"new", name?, description?, role?, photos}
//   POST /_admin/albums/<id>/edit           name, description (a form)
//   POST /_admin/albums/<id>/delete         (a form)
//   POST /_admin/photos/<id>/delete         (a form): one made here, or one from the Facebook download
//   POST /_admin/facebook/posts/<key>/delete   (a form): a post from the Facebook download, with its photos and videos
//   POST /_admin/profile                    role (profile|cover), hash, back (a form): any photo here
// Only albums made on afterwrd (source 'afterwrd') can change, and "Posted on afterwrd" (role 'posts', where photos
// posted without an album go) is neither renamed nor deleted. What's deleted from the Facebook download is remembered
// (facebook_removed), so importing it again leaves it out (importer.js finish).
import { profileToSign } from "./ownprofile.js";
import { birthdayToSign } from "./birthdays.js";
import { safeNext } from "./auth.js";
import { addPhotos, checkPhotos, removeUnusedFiles, roleAlbum, ROLE_ALBUMS } from "./posts.js";
import { html, json, now, pageData, Refusal } from "./util.js";
import { recountShared } from "./share.js";
import { addPage } from "./views/photos.js";

const MAX_BATCH = 50;
const ROLES = ["profile", "cover"];
// An album of the owner's own that they can change, add to and delete.
const OWN_ALBUM = "SELECT * FROM albums WHERE id = ? AND source = 'afterwrd' AND role IS NOT 'posts'";
const clean = (v, max) => (typeof v === "string" ? v.replace(/\r\n?/g, "\n").trim().slice(0, max) : "");

/**
 * The owner's profile picture and cover: the ones chosen here (settings), if those photos are still here, or else
 * Facebook's, from the download.
 */
/** The owner as the header on their own tools pages shows them (views/nav.js ownerHeader): name and picture. */
export async function headerMe(db, owner) {
  const [pictures, signProfile, signBirthday] = await Promise.all([profilePictures(db), profileToSign(db, owner), birthdayToSign(db, { renew: true })]);
  const picture = pictures.profile;
  // signProfile: the owner's profile for this browser to sign in the background, when it needs signing (keys.js); and
  // signBirthday, their birthday say-so, likewise (birthdays.js).
  return { name: owner.name, picture: picture ? `/files/${picture.thumb_hash ?? picture.hash}` : null, signProfile, signBirthday };
}

export async function profilePictures(db) {
  const [chosen, facebook] = await db.batch([
    db.prepare(`SELECT s.key, m.id, m.hash, m.thumb_hash FROM settings s
      JOIN media m ON m.hash = s.value WHERE s.key IN ('profile_hash', 'cover_hash') GROUP BY s.key`),
    db.prepare(`SELECT 'profile_hash' AS key, m.id, m.hash, m.thumb_hash FROM facebook_people p JOIN media m ON m.id = p.profile_media_id
        WHERE p.is_me = 1 AND m.hash IS NOT NULL
      UNION ALL SELECT 'cover_hash', m.id, m.hash, m.thumb_hash FROM facebook_people p JOIN media m ON m.id = p.cover_media_id
        WHERE p.is_me = 1 AND m.hash IS NOT NULL`),
  ]);
  const pick = (key) => chosen.results.find((r) => r.key === key) ?? facebook.results.find((r) => r.key === key) ?? null;
  return { profile: pick("profile_hash"), cover: pick("cover_hash") };
}

export async function handlePhotos(request, env, url, owner) {
  const db = env.DB;
  if (request.method === "GET" && url.pathname === "/_admin/photos/add") {
    const { results: albums } = await db.prepare(`SELECT id, name FROM albums WHERE source = 'afterwrd' AND role IS NOT 'posts'
      ORDER BY created_at DESC`).all();
    const role = ROLES.includes(url.searchParams.get("for")) ? url.searchParams.get("for") : null;
    // `chosen` is the one to start with.
    return html(addPage(pageData(env, { albums,
      chosen: Number(url.searchParams.get("album")), role, max: role ? 1 : MAX_BATCH, me: await headerMe(db, owner) })));
  }
  if (request.method !== "POST") return new Response("Not found", { status: 404 });

  if (url.pathname === "/_admin/photos") {
    try {
      const { album, role } = await addToAlbum(env, url.origin, await request.json().catch(() => ({})));
      return json({ href: role ? "/posts" : `/photos/album/${album}` });
    } catch (error) {
      if (error instanceof Refusal) return json({ error: error.message }, error.status);
      throw error;
    }
  }

  const form = await request.formData().catch(() => new FormData());
  const back = new URL(safeNext(String(form.get("back") ?? "/photos"), url), url.origin);
  if (url.pathname === "/_admin/profile") {
    await choosePicture(env, { role: String(form.get("role")), hash: String(form.get("hash") ?? "") });
    return Response.redirect(back.href, 303);
  }

  const album = /^\/_admin\/albums\/(\d+)\/(edit|delete)$/.exec(url.pathname);
  if (album) {
    const id = Number(album[1]);
    if (album[2] === "edit") {
      const edited = await editAlbum(env, id, { name: form.get("name"), description: form.get("description") });
      return Response.redirect(edited ? `${url.origin}/photos/album/${id}` : back.href, 303);
    }
    return Response.redirect(await deleteAlbum(env, id) ? `${url.origin}/photos` : back.href, 303);
  }

  const photo = /^\/_admin\/photos\/(\d+)\/delete$/.exec(url.pathname);
  if (photo) {
    const gone = await deletePhoto(env, Number(photo[1]));
    if (!gone) return Response.redirect(back.href, 303);
    const to = gone.post ? `/posts/${gone.post}` : gone.album !== null ? `/photos/album/${gone.album}` : gone.inPost ? "/posts" : "/photos";
    return Response.redirect(`${url.origin}${to}`, 303);
  }
  const facebookPost = /^\/_admin\/facebook\/posts\/(post-\d+-[0-9a-f]{8})\/delete$/.exec(url.pathname);
  if (facebookPost) {
    await deleteFacebookPost(env, facebookPost[1]);
    return Response.redirect(`${url.origin}/posts`, 303);
  }
  return new Response("Not found", { status: 404 });
}

// --- actions (see util.js Refusal) -----------------------------------------------------------------------------------

/** A profile picture or cover (`role`), from any photo here (`hash`). Does nothing if either isn't right. */
export async function choosePicture(env, { role, hash }) {
  const db = env.DB;
  if (ROLES.includes(role) && (await db.prepare("SELECT 1 FROM media WHERE hash = ?").bind(hash).first())) {
    await db.prepare("INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)").bind(`${role}_hash`, hash).run();
  }
}

/** Renames an album made here (an empty name changes nothing). False if it isn't one. */
export async function editAlbum(env, albumId, { name, description }) {
  const db = env.DB;
  if (!(await db.prepare(OWN_ALBUM).bind(albumId).first())) return false;
  name = clean(name, 200);
  if (name) {
    await db.prepare("UPDATE albums SET name = ?, description = ? WHERE id = ?").bind(name, clean(description, 2000) || null, albumId).run();
  }
  return true;
}

/** Deletes an album made here and its photos, apart from any also in a post, which move to "Posted on afterwrd". False if it isn't one. */
export async function deleteAlbum(env, albumId) {
  const db = env.DB;
  if (!(await db.prepare(OWN_ALBUM).bind(albumId).first())) return false;
  const { results: photos } = await db.prepare("SELECT * FROM media WHERE album_id = ?").bind(albumId).all();
  const going = photos.filter((f) => f.post_id === null);
  await db.batch([
    ...(going.length < photos.length ? [roleAlbum(db, "posts")] : []),
    db.prepare("DELETE FROM media WHERE album_id = ? AND post_id IS NULL").bind(albumId),
    db.prepare("UPDATE media SET album_id = (SELECT id FROM albums WHERE role = 'posts') WHERE album_id = ?").bind(albumId),
    db.prepare("DELETE FROM albums WHERE id = ?").bind(albumId),
  ]);
  await removeUnusedFiles(env, going.flatMap((f) => [f.hash, f.thumb_hash]));
  return true;
}

/** Deletes a photo made here. Returns where it was: { album } (its id) and { inPost }; or null if it isn't one. */
export async function deletePhoto(env, photoId) {
  const db = env.DB;
  const f = await db.prepare("SELECT * FROM media WHERE id = ? AND source IN ('afterwrd', 'facebook')").bind(photoId).first();
  if (!f) return null;
  if (f.source === "facebook") {
    // From the Facebook download: every copy of it there (a video is often both in a post and in Videos), for good.
    const post = f.post_id === null ? null : await db.prepare("SELECT key FROM posts WHERE id = ? AND source = 'facebook'").bind(f.post_id).first();
    const files = await removeFacebookMedia(env, f.hash ? { hashes: [f.hash] } : { ids: [f.id] });
    await removeUnusedFiles(env, files);
    return { album: f.album_id, inPost: f.post_id !== null, post: post?.key ?? null };
  }
  // A photo in a signed post goes only with a signed change to it (its post's own Delete: views/items.js photoDelete),
  // never on its own here: the post would go on naming a photo this site no longer has (security review 2026-12 K3).
  if (f.item_id !== null) return null;
  await db.prepare("DELETE FROM media WHERE id = ?").bind(f.id).run();
  await removeUnusedFiles(env, [f.hash, f.thumb_hash]);
  return { album: f.album_id, inPost: f.post_id !== null };
}

/**
 * A post from the Facebook download, with its photos and videos (wherever else they're shown too), for good: importing
 * the download again leaves them out. False if there's no such post.
 * @param {any} env @param {string} key
 */
export async function deleteFacebookPost(env, key) {
  const db = env.DB;
  const post = await db.prepare("SELECT id FROM posts WHERE key = ? AND source = 'facebook'").bind(key).first();
  if (!post) return false;
  const { results } = await db.prepare("SELECT id, hash FROM media WHERE post_id = ? AND source = 'facebook'").bind(post.id).all();
  const files = await removeFacebookMedia(env, { hashes: results.map((m) => m.hash).filter(Boolean), ids: results.map((m) => m.id) }, [
    db.prepare("INSERT OR IGNORE INTO facebook_removed (what, key, removed_at) VALUES ('post', ?, ?)").bind(key, now()),
    db.prepare("DELETE FROM facebook_post_tags WHERE post_id = ?").bind(post.id),
    db.prepare("DELETE FROM posts WHERE id = ?").bind(post.id),
  ]);
  await removeUnusedFiles(env, files);
  return true;
}

/**
 * Deletes Facebook's photos and videos, by file (`hashes`: remembered, so an import leaves them out, and every row
 * with that file goes) or by row (`ids`: those without a file), with `also` in the same batch; nothing is left
 * pointing at them (an album's cover, Facebook's profile picture). Returns their files, to remove if nothing else uses them.
 * @param {any} env @param {{ hashes?: string[], ids?: number[] }} which @param {any[]} [also]
 */
async function removeFacebookMedia(env, { hashes = [], ids = [] }, also = []) {
  const db = env.DB;
  const where = "source = 'facebook' AND (hash IN (SELECT value FROM json_each(?1)) OR id IN (SELECT value FROM json_each(?2)))";
  const list = [JSON.stringify(hashes), JSON.stringify(ids)];
  const { results: gone } = await db.prepare(`SELECT id, hash, thumb_hash FROM media WHERE ${where}`).bind(...list).all();
  const goneIds = JSON.stringify(gone.map((m) => m.id));
  await db.batch([
    ...hashes.map((h) => db.prepare("INSERT OR IGNORE INTO facebook_removed (what, key, removed_at) VALUES ('media', ?, ?)").bind(h, now())),
    db.prepare("UPDATE albums SET cover_media_id = NULL WHERE cover_media_id IN (SELECT value FROM json_each(?))").bind(goneIds),
    db.prepare("UPDATE facebook_people SET profile_media_id = NULL WHERE profile_media_id IN (SELECT value FROM json_each(?))").bind(goneIds),
    db.prepare("UPDATE facebook_people SET cover_media_id = NULL WHERE cover_media_id IN (SELECT value FROM json_each(?))").bind(goneIds),
    db.prepare("DELETE FROM media WHERE id IN (SELECT value FROM json_each(?))").bind(goneIds),
    ...also,
    ...recountShared(db),
  ]);
  return gone.flatMap((m) => [m.hash, m.thumb_hash]);
}

/**
 * Adds uploaded photos to an album here (a new one, one made before, or, for a profile picture or cover (`role`),
 * the album kept for those). Friends see them in that album (share.js), not on Home: only signed posts are on Home.
 * Returns { album } (its id) and { role }.
 */
export async function addToAlbum(env, origin, body) {
  const db = env.DB;
  const photos = Array.isArray(body.photos) ? body.photos : [];
  if (!photos.length) throw new Refusal("Choose some photos first.");
  const problem = await checkPhotos(env, photos, MAX_BATCH);
  if (problem) throw new Refusal(problem);
  const role = ROLES.includes(body.role) ? body.role : null;

  // Which album: a new one, one made here before, or (for a profile picture or cover) the album kept for those.
  let albumId = null;
  let name;
  if (role) {
    name = ROLE_ALBUMS[role];
  } else if (body.album === "new") {
    name = clean(body.name, 200);
    if (!name) throw new Refusal("Give the new album a name.");
    albumId = (await db.prepare("INSERT INTO albums (source, name, description, created_at) VALUES ('afterwrd', ?, ?, ?) RETURNING id")
      .bind(name, clean(body.description, 2000) || null, now()).first()).id;
  } else {
    const found = await db.prepare(OWN_ALBUM).bind(Number(body.album)).first();
    if (!found) throw new Refusal("That album isn't there any more.");
    [albumId, name] = [found.id, found.name];
  }

  await db.batch([
    ...(role ? [roleAlbum(db, role)] : []),
    ...addPhotos(db, photos, { albumId, role }),
    ...(role ? [db.prepare("INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)").bind(`${role}_hash`, photos[0].hash)] : []),
  ]);
  albumId ??= (await db.prepare("SELECT id FROM albums WHERE role = ?").bind(role).first()).id;
  return { album: albumId, role };
}
