// A group's albums, on its own site (groups.js routes /_group/albums here): listing them, and members making, renaming
// and deleting them. A post names its album in what its writer signed (groupposts.js newPost), so deleting an album
// leaves its photos in their posts.
import { MAX_ALBUM_TITLE, MAX_ALBUMS } from "../base/limits.js";
import { cleanText, json, now, readJson, toBase64Url } from "../base/util.js";
import { iso } from "../../public/static/activity.js";
import { signedFile } from "../posts/share.js";
import { GROUP_BYTES } from "./groupphotos.js";
import { isAdmin } from "./groupstate.js";

const albumTitle = (title) => (typeof title === "string" ? cleanText(title).replace(/\s+/g, " ").trim().slice(0, MAX_ALBUM_TITLE) : "");
// The posts in an album (their signed content names it: groupposts.js newPost).
const IN_ALBUM = "i.type = 'post' AND json_extract(i.content, '$.album') = a.id";

/**
 * GET /_group/albums: every album, newest first, with how many photos it has and its newest photo's thumbnail (a link
 * for this member), and how many photos the group has; for an admin, how much room its photos take, of GROUP_BYTES.
 * POST /_group/albums {title}: a new album. POST /_group/albums/<id> {title}: renamed. POST /_group/albums/<id>/delete.
 */
export async function albumCall(request, env, url, group, member, shut) {
  const db = env.DB;
  const route = `${request.method} ${url.pathname}`;
  if (route === "GET /_group/albums") {
    const [albums, all, bytes] = await db.batch([
      db.prepare(`SELECT a.id, a.title, a.author, a.created_at,
        (SELECT COALESCE(SUM(json_array_length(i.content, '$.photos')), 0) FROM items i WHERE ${IN_ALBUM}) AS photos,
        (SELECT json_extract(i.content, '$.photos[#-1].thumb_hash') FROM items i WHERE ${IN_ALBUM} ORDER BY i.created_at DESC, i.rowid DESC LIMIT 1) AS cover
        FROM group_albums a ORDER BY a.created_at DESC LIMIT ?`).bind(MAX_ALBUMS),
      db.prepare("SELECT COALESCE(SUM(json_array_length(content, '$.photos')), 0) AS n FROM items WHERE type = 'post'"),
      db.prepare("SELECT COALESCE(SUM(size), 0) AS n FROM media WHERE item_id IS NOT NULL"),
    ]);
    const link = (hash) => (typeof hash === "string" && /^[0-9a-f]{64}$/.test(hash) ? signedFile(env, url.origin, hash, { friend: Number(member.id) }) : null);
    return json({ v: 2, photos: Number(all.results[0]?.n ?? 0),
      albums: await Promise.all(albums.results.map(async (a) => ({ id: String(a.id), name: String(a.title), by: String(a.author), published: iso(a.created_at),
        photos: Number(a.photos), cover: await link(a.cover) }))),
      ...(isAdmin(member) && { bytes: Number(bytes.results[0]?.n ?? 0), room: GROUP_BYTES }) });
  }
  if (request.method !== "POST") return json({ error: "Not found." }, 404);
  if (shut) return json({ error: "This group has closed." }, 409);
  const body = await readJson(request);
  if (url.pathname === "/_group/albums") {
    const title = albumTitle(body?.title);
    if (!title) return json({ error: "Give the album a name." }, 400);
    const id = toBase64Url(crypto.getRandomValues(new Uint8Array(12)));
    const made = await db.prepare(`INSERT INTO group_albums (id, title, author, created_at) SELECT ?1, ?2, ?3, ?4
      WHERE (SELECT COUNT(*) FROM group_albums) < ?5 RETURNING id`).bind(id, title, String(member.identity), now(), MAX_ALBUMS).first();
    if (!made) return json({ error: `A group can have ${MAX_ALBUMS} albums. Delete one first.` }, 409);
    return json({ ok: true, id });
  }
  const one = /^\/_group\/albums\/([A-Za-z0-9_-]{16})(\/delete)?$/.exec(url.pathname);
  const album = one && await db.prepare("SELECT id, author FROM group_albums WHERE id = ?").bind(one[1]).first();
  if (!album) return json({ error: "That album isn't there any more." }, 404);
  if (String(album.author) !== String(member.identity) && !isAdmin(member)) return json({ error: "Only whoever started the album, or the group's admins, can do that." }, 403);
  if (one[2]) {
    // Its photos stay in their posts (and in All photos): only the album goes.
    await db.prepare("DELETE FROM group_albums WHERE id = ?").bind(album.id).run();
    return json({ ok: true });
  }
  const title = albumTitle(body?.title);
  if (!title) return json({ error: "Give the album a name." }, 400);
  await db.prepare("UPDATE group_albums SET title = ? WHERE id = ?").bind(title, album.id).run();
  return json({ ok: true });
}
