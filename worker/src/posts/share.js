// What this site shows a friend's site of the owner's Facebook archive and albums (friendcalls.js, in signed calls), so
// its owner can see them from their own site, as ActivityStreams (public/static/activity.js). The owner's signed posts
// go by friendhost.js instead.
//   posts(page)      Facebook's posts, newest first, with photos, if the owner shares them
//   post(key)        one of those
//   albums()         the albums, with covers
//   album(key, page) one album's photos and videos
//   photo(hash)      one photo or video, the Facebook post it came with, and its neighbours
// Photos and videos aren't sent: each comes with a link signed here ("afterwrd:fetch") for that one friend, which
// their browser loads straight from this site for the next day or two, while they're still a friend (signedFile,
// checked in app.js).
// Every answer is for one friend (`peer`, their connection): their links to files are theirs alone. postShared and
// photoShared are the rule for what's shown.
import { actorId, iso, mediaObject, postId } from "../../public/static/activity.js";
import { mediaSet } from "../pages/facebook.js";
import { profilePictures } from "../owner/owner.js";
import { fromBase64Url, isId, now, randomToken, toBase64Url } from "../base/util.js";
import { getSetting, getSettingStatement, SETTING, setSetting, setSettingIfNone } from "../base/settings.js";
import { friendSql, memberSql } from "../copies/predicates.js";

const POSTS_PAGE = 30;
const PHOTOS_PAGE = 150;
// A photo's place in its set ("12 / 300") is counted only in a set this size or smaller: past it, the count would read
// most of the set on every photo opened, so it isn't given.
const PLACE_COUNTED = 1000;

// How many of Facebook's posts, and of its photos and videos in no album, there are, kept (`share_counts`) so friends'
// pages needn't count the whole download every time (security review 2026-12 G1). Counted again whenever they change:
// importing (importer.js), moving (move.js), deleting from the download (photos.js removeFacebookMedia).
const RECOUNT = [
  "DELETE FROM share_counts",
  "INSERT INTO share_counts (key, n) SELECT 'posts', COUNT(*) FROM posts WHERE source = 'facebook'",
  `INSERT INTO share_counts (key, n) SELECT CASE kind WHEN 'video' THEN 'videos' ELSE 'other' END, COUNT(*) FROM media
    WHERE album_id IS NULL AND source = 'facebook' AND hash IS NOT NULL AND kind IN ('photo', 'video') GROUP BY kind`,
];
/** The statements that count Facebook's posts and loose photos and videos again, for a batch. */
export const recountShared = (db) => RECOUNT.map((s) => db.prepare(s));
/** A kept count (`posts`, `other`, `videos`), or null if there isn't one. */
const keptCount = async (db, key) => {
  const row = await db.prepare("SELECT n FROM share_counts WHERE key = ?").bind(key).first();
  return row ? Number(row.n) : null;
};

// --- signed links to files ------------------------------------------------------------------------------------------

let mediaKey = null;
async function key(env) {
  if (!mediaKey) {
    await setSettingIfNone(env.DB, SETTING.mediaKey, randomToken()).run();
    const value = await getSetting(env.DB, SETTING.mediaKey);
    mediaKey = await crypto.subtle.importKey("raw", fromBase64Url(value), { name: "HMAC", hash: "SHA-256" }, false, ["sign", "verify"]);
  }
  return mediaKey;
}

const DAY = 86400;
const encode = (text) => new TextEncoder().encode(text);
const signature = async (env, hash, exp) =>
  toBase64Url(new Uint8Array(await crypto.subtle.sign("HMAC", await key(env), encode(`${hash}.${exp}`))));

// A friend's link (signedFile with `friend`) keeps the shape every site checks for (facebookfriends.js signedLink:
// ?exp=<digits>&sig=<43 characters>, 32 bytes), so older friends' sites take it as they always have. Its 32 bytes are
// the friend's connection number (FRIEND_BYTES) and then as much of an HMAC of the file, the expiry and that number as
// fits. That message is unlike a plain link's, so neither can stand in for the other.
const FRIEND_BYTES = 4;
const friendMac = async (env, hash, exp, friend) =>
  new Uint8Array(await crypto.subtle.sign("HMAC", await key(env), encode(`${hash}.${exp}.friend.${friend}`)));

/**
 * A link to one stored file that works without signing in until it expires.
 * - For a friend (`friend`: their connection's id, as in their site's copy of the feed): until the end of the next
 *   day (UTC), 24 to 48 hours, the same all day, and only while they're still a friend (signedFor). A day rather than
 *   an hour so the copies friends' sites keep stay usable, and aren't rewritten, for a day, and their browsers keep the
 *   photos (docs/speed-and-scale-plan.md, "Scale test").
 * - A profile picture or cover (`long`): six to seven days, so friends' sites can keep showing it.
 * - Anything else (a group's photos, or ones a group copies from a member's site): one to two hours, on the hour.
 * @param {any} env
 * @param {string} site
 * @param {string} hash
 * @param {{ long?: boolean, friend?: number | null }} [options]
 */
export async function signedFile(env, site, hash, { long = false, friend = null } = {}) {
  if (!long && Number.isSafeInteger(friend) && friend > 0 && friend < 2 ** 32) {
    const exp = (Math.floor(now() / DAY) + 2) * DAY;
    const sig = new Uint8Array(32);
    new DataView(sig.buffer).setUint32(0, friend);
    sig.set((await friendMac(env, hash, exp, friend)).subarray(0, sig.length - FRIEND_BYTES), FRIEND_BYTES);
    return `${site}/files/${hash}?exp=${exp}&sig=${toBase64Url(sig)}`;
  }
  const exp = long ? (Math.floor(now() / DAY) + 7) * DAY : (Math.floor(now() / 3600) + 2) * 3600;
  return `${site}/files/${hash}?exp=${exp}&sig=${await signature(env, hash, exp)}`;
}

/**
 * Whether a request for /files/<hash> carries a good, unexpired signature; returns seconds left, or 0. A friend's
 * link also needs them to be a friend still, so removing someone stops their links at once.
 */
export async function signedFor(env, hash, params) {
  const exp = Number(params.get("exp"));
  const sig = params.get("sig") ?? "";
  if (!Number.isSafeInteger(exp) || exp <= now() || !isId(sig)) return 0;
  const bytes = fromBase64Url(sig);
  if (await crypto.subtle.verify("HMAC", await key(env), bytes, encode(`${hash}.${exp}`))) return exp - now();
  // Never longer than a friend's link is ever signed for.
  if (exp > (Math.floor(now() / DAY) + 2) * DAY) return 0;
  const friend = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getUint32(0);
  const mac = (await friendMac(env, hash, exp, friend)).subarray(0, bytes.length - FRIEND_BYTES);
  if (!crypto.subtle.timingSafeEqual(mac, bytes.subarray(FRIEND_BYTES))) return 0;
  // On a group's site, the link is a member's: only while they're in.
  const still = env.GROUP_KEY ? await env.DB.prepare(`SELECT 1 FROM group_members WHERE id = ? AND ${memberSql()}`).bind(friend).first()
    : await env.DB.prepare(`SELECT 1 FROM connections WHERE id = ? AND ${friendSql()}`).bind(friend).first();
  return still ? exp - now() : 0;
}

// --- what's shared --------------------------------------------------------------------------------------------------

/** The owner as a Person, with their profile picture (icon) and cover (image): see profilePictures. */
export async function ownerActor(env, site, name) {
  const db = env.DB;
  const pictures = await profilePictures(db);
  const pick = async (p) => {
    const m = p && await db.prepare("SELECT * FROM media WHERE id = ?").bind(p.id).first();
    return m ? media(env, site, m, { long: true }) : undefined;
  };
  return { type: "Person", id: actorId(site), name, icon: await pick(pictures.profile), image: await pick(pictures.cover) };
}

/** Of the Facebook download's sections, those friends' sites can be shown, if the owner says so. */
export const FRIENDS_CAN_SEE = ["posts", "photos"];

/**
 * What friends may see of the Facebook download: "posts", "photos", both or neither, as the owner chose (on Memories, or
 * when importing; the friends_see setting), and only of what's published here at all.
 * @param {D1Database} db @returns {Promise<string[]>}
 */
export async function friendsSee(db) {
  const [published, chosen] = await db.batch([
    getSettingStatement(db, SETTING.sections),
    getSettingStatement(db, SETTING.friendsSee),
  ]);
  const list = (rows) => { try { const v = JSON.parse(String(rows.results[0]?.value ?? "[]")); return Array.isArray(v) ? v : []; } catch { return []; } };
  const here = list(published);
  return list(chosen).filter((s) => FRIENDS_CAN_SEE.includes(s) && here.includes(s));
}

/** A photo or video for a friend's site (`friend`: their connection's id), or with a `long` link for any of them. */
async function media(env, site, m, { long = false, friend = null } = {}) {
  const object = mediaObject(site, m, { "afterwrd:fetch": await signedFile(env, site, m.hash, { long, friend }) });
  if (object.preview && m.thumb_hash) object.preview["afterwrd:fetch"] = await signedFile(env, site, m.thumb_hash, { long, friend });
  delete object.location; // where photos were taken stays here
  return object;
}

/** Facebook's posts as Notes for a friend (`peer`, their connection), with photos (signed links for them), tags and place. */
async function notes(env, site, posts, peer) {
  const db = env.DB;
  if (!posts.length) return [];
  const ids = posts.map((p) => p.id);
  const marks = ids.map(() => "?").join(",");
  const [photos, tags] = await db.batch([
    db.prepare(`SELECT * FROM media WHERE post_id IN (${marks}) AND hash IS NOT NULL ORDER BY created_at, id`).bind(...ids),
    db.prepare(`SELECT t.post_id, p.name FROM facebook_post_tags t JOIN facebook_people p ON p.id = t.person_id
      WHERE t.post_id IN (${marks})`).bind(...ids),
  ]);
  return Promise.all(posts.map(async (p) => ({
    type: "Note",
    id: postId(site, p.key),
    attributedTo: actorId(site),
    published: iso(p.created_at),
    summary: p.title || undefined,
    mediaType: "text/plain",
    content: p.text ?? "",
    attachment: [
      ...await Promise.all(photos.results.filter((m) => m.post_id === p.id).map((m) => media(env, site, m, { friend: peer.id }))),
      ...(p.link_url ? [{ type: "Link", href: p.link_url }] : []),
    ],
    tag: tags.results.filter((t) => t.post_id === p.id).map((t) => ({ type: "Mention", name: t.name })),
    location: p.place_name ? { type: "Place", name: p.place_name } : undefined,
    context: p.group_name ? { type: "Group", name: p.group_name } : undefined,
    "afterwrd:kind": p.kind ?? undefined,
  })));
}

/** Facebook's posts a friend (`peer`) may see, a page at a time, newest first: all, if the owner shares them; else none. */
export async function sharePosts(env, site, page, name, peer) {
  const db = env.DB;
  const shared = (await friendsSee(db)).includes("posts");
  const where = "WHERE p.source = 'facebook'";
  const total = !shared ? 0
    : (await keptCount(db, "posts")) ?? Number((await db.prepare(`SELECT COUNT(*) AS n FROM posts p ${where}`).first())?.n ?? 0);
  // A page past the end (a friend's site asking for the owner's picture alone: facebookfriends.js friendPicture) reads nothing.
  const rows = shared && (page - 1) * POSTS_PAGE < total
    ? await db.prepare(`SELECT p.* FROM posts p ${where} ORDER BY p.created_at DESC, p.id DESC LIMIT ?1 OFFSET ?2`)
      .bind(POSTS_PAGE, (page - 1) * POSTS_PAGE).all()
    : { results: [] };
  return {
    type: "OrderedCollectionPage", attributedTo: await ownerActor(env, site, name), totalItems: total, "afterwrd:page": page,
    "afterwrd:hasNext": page * POSTS_PAGE < total, orderedItems: await notes(env, site, rows.results, peer),
  };
}

/** One of Facebook's posts (by its key), if `peer` may see it; else null. */
export async function sharePost(env, site, key, name, peer) {
  const post = await env.DB.prepare("SELECT * FROM posts WHERE key = ?").bind(key).first();
  if (!post || !(await postShared(env.DB, post))) return null;
  return { ...(await notes(env, site, [post], peer))[0], attributedTo: await ownerActor(env, site, name) };
}

/** The albums the friend may see: all of them if friends may see Photos, otherwise just those made on afterwrd. */
async function setKeys(db) {
  const imported = (await friendsSee(db)).includes("photos");
  const { results } = await db.prepare(`SELECT id FROM albums ${imported ? "" : "WHERE source = 'afterwrd'"}`).all();
  return [...results.map((a) => String(a.id)), ...(imported ? ["other", "videos"] : [])];
}

// The photos of a signed post for chosen friends, or the owner alone (PROTOCOL.md 7.7), are never in an album friends
// are shown: they're seen only through the post, by those it's for.
const LIMITED = "EXISTS (SELECT 1 FROM item_photos ip JOIN items i ON i.id = ip.post WHERE ip.photo = media.item_id AND i.audience = 'invited')";
const NOT_CHOSEN = `NOT ${LIMITED}`;

// Photos in a set in the order they're shown, as indexes media_loose and media_album_order have them, so a page, a
// cover or a photo's neighbours are read from where they are, not after reading the whole set.
const ORDER = "COALESCE(created_at, 0), id";
const ORDER_DESC = "COALESCE(created_at, 0) DESC, id DESC";

async function setInfo(db, key) {
  const { where, ...rest } = mediaSet(key);
  const set = { ...rest, where: `${where} AND ${NOT_CHOSEN}` };
  // Facebook's photos and videos in no album: counted ahead (RECOUNT), first and last from the index.
  const kept = key === "other" || key === "videos" ? await keptCount(db, key) : null;
  const stats = kept === null
    ? await db.prepare(`SELECT COUNT(*) AS count, MIN(created_at) AS first_ts, MAX(created_at) AS last_ts
      FROM media WHERE ${set.where} AND hash IS NOT NULL`).bind(...set.params).first()
    : { count: kept,
      first_ts: (await db.prepare(`SELECT created_at FROM media WHERE ${set.where} AND hash IS NOT NULL ORDER BY ${ORDER} LIMIT 1`).bind(...set.params).first())?.created_at ?? null,
      last_ts: (await db.prepare(`SELECT created_at FROM media WHERE ${set.where} AND hash IS NOT NULL ORDER BY ${ORDER_DESC} LIMIT 1`).bind(...set.params).first())?.created_at ?? null };
  const album = set.title === null ? await db.prepare("SELECT * FROM albums WHERE id = ?").bind(...set.params).first() : null;
  return { set, stats, name: set.title ?? album?.name, album };
}

export async function shareAlbums(env, site, peer) {
  const db = env.DB;
  const items = [];
  for (const key of await setKeys(db)) {
    const { set, stats, name, album } = await setInfo(db, key);
    if (!stats.count) continue;
    const cover = await db.prepare(`SELECT * FROM media WHERE ${album?.cover_media_id ? `id = ? AND ${NOT_CHOSEN}` : `${set.where} AND hash IS NOT NULL ORDER BY ${ORDER_DESC}`} LIMIT 1`)
      .bind(...(album?.cover_media_id ? [album.cover_media_id] : set.params)).first();
    items.push({
      type: "Collection", name, totalItems: stats.count, "afterwrd:key": key,
      published: iso(stats.first_ts), updated: iso(stats.last_ts), icon: cover?.hash ? await media(env, site, cover, { friend: peer.id }) : undefined,
    });
  }
  return { type: "Collection", totalItems: items.length, items };
}

export async function shareAlbum(env, site, key, page, peer) {
  const db = env.DB;
  if (!(await setKeys(db)).includes(key)) return null;
  const { set, stats, name, album } = await setInfo(db, key);
  const { results } = (page - 1) * PHOTOS_PAGE < Number(stats.count) ? await db.prepare(`SELECT * FROM media WHERE ${set.where} AND hash IS NOT NULL
    ORDER BY ${ORDER} LIMIT ? OFFSET ?`).bind(...set.params, PHOTOS_PAGE, (page - 1) * PHOTOS_PAGE).all() : { results: [] };
  return {
    type: "OrderedCollectionPage", name, summary: album?.description || undefined, totalItems: stats.count,
    published: iso(stats.first_ts), updated: iso(stats.last_ts), "afterwrd:key": key, "afterwrd:page": page,
    "afterwrd:hasNext": page * PHOTOS_PAGE < stats.count, orderedItems: await Promise.all(results.map((m) => media(env, site, m, { friend: peer.id }))),
  };
}

/** Whether friends may see this post: one of Facebook's, if the owner has shared those. */
async function postShared(db, post) {
  return post.source !== "afterwrd" && (await friendsSee(db)).includes("posts");
}

/** The album (or Facebook set) a photo is shown in: share.js setKeys' key for it; null for none. */
const setKey = (m) => (m.album_id ? String(m.album_id) : m.source !== "facebook" ? null : m.kind === "video" ? "videos" : "other");

const postById = (db, id) => db.prepare("SELECT * FROM posts WHERE id = ?").bind(id).first();

/**
 * Whether friends may see this photo or video: it's in an album they're shown, or it came with a post they're shown.
 * Anything else isn't theirs to see, even if they know its fingerprint.
 */
async function photoShared(db, m) {
  const post = m.post_id ? await postById(db, m.post_id) : null;
  // A photo of a post for chosen friends: only through that post (friendhost.js mayCallerSee), never by its fingerprint.
  if (m.item_id && (await db.prepare(`SELECT 1 FROM media WHERE id = ? AND ${LIMITED}`).bind(m.id).first())) return false;
  const key = setKey(m);
  if (key && (await setKeys(db)).includes(key)) return true;
  return Boolean(post) && postShared(db, post);
}

export async function sharePhoto(env, site, hash, peer) {
  const db = env.DB;
  // A picture both imported and posted on afterwrd is shown as afterwrd's.
  const m = await db.prepare("SELECT * FROM media WHERE hash = ? ORDER BY source = 'afterwrd' DESC, id LIMIT 1").bind(hash).first();
  if (!m || !(await photoShared(db, m))) return null;
  const key = setKey(m);
  const neighbours = {};
  if (key && (await setKeys(db)).includes(key)) {
    const { set, stats, name } = await setInfo(db, key);
    const order = `(${ORDER})`;
    const at = [m.created_at ?? 0, m.id];
    const counted = Number(stats.count) <= PLACE_COUNTED;
    const [prev, next, before] = await db.batch([
      db.prepare(`SELECT hash FROM media WHERE ${set.where} AND hash IS NOT NULL AND ${order} < (?, ?)
        ORDER BY ${ORDER_DESC} LIMIT 1`).bind(...set.params, ...at),
      db.prepare(`SELECT hash FROM media WHERE ${set.where} AND hash IS NOT NULL AND ${order} > (?, ?)
        ORDER BY ${ORDER} LIMIT 1`).bind(...set.params, ...at),
      ...(counted ? [db.prepare(`SELECT COUNT(*) AS n FROM media WHERE ${set.where} AND hash IS NOT NULL AND ${order} < (?, ?)`).bind(...set.params, ...at)] : []),
    ]);
    Object.assign(neighbours, {
      // Its place, "12 / 300", only in a set small enough to count (PLACE_COUNTED); otherwise neither, and none is shown.
      "afterwrd:album": counted ? { key, name, totalItems: stats.count, index: before.results[0].n + 1 } : { key, name },
      "afterwrd:prev": prev.results[0]?.hash, "afterwrd:next": next.results[0]?.hash,
    });
  }
  // a photo in a signed post is an item of its own, whose comments are signed (items.js): where it is, so
  // the friend's site opens it there (and it takes no comments here).
  if (m.item_id) {
    const at = await db.prepare("SELECT post, position FROM item_photos WHERE photo = ?").bind(m.item_id).first();
    if (at) return { ...await media(env, site, m, { friend: peer.id }), ...neighbours, "afterwrd:item": { post: String(at.post), index: Number(at.position) + 1 } };
  }
  // The post it came with, if that's one the friend may see.
  const withPost = m.post_id && await postById(db, m.post_id);
  const post = withPost && (await postShared(db, withPost)) ? withPost : null;
  return {
    ...await media(env, site, m, { friend: peer.id }),
    ...neighbours,
    "afterwrd:postedWith": post ? (await notes(env, site, [post], peer))[0] : undefined,
  };
}

/** "Friends can see" on Memories (POST /_admin/friends-see): which of the Facebook download's Posts and Photos are shown. */
export async function chooseFriendsSee(request, env, url) {
  const form = await request.formData().catch(() => new FormData());
  const chosen = ["posts", "photos"].filter((s) => form.getAll("friends").includes(s));
  await setSetting(env.DB, SETTING.friendsSee, JSON.stringify(chosen)).run();
  return Response.redirect(`${url.origin}/memories`, 303);
}
