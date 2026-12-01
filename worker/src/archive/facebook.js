// The owner's pages of their Facebook download and their own photos and posts (routes.js): Overview, Timeline, Posts,
// Comments, Likes, Photos and albums, Friends and people from Facebook, Memories.
import { tidyLabel } from "../../public/static/labels.js";
import { audienceChoices } from "../friendlists.js";
import { friendsSee } from "../share.js";
import { ownItemCount, ownItemsWhere, ownLabels, photoItem } from "../items.js";
import { findTarget, hasOldThread, loadThreads, photoKey } from "./comments.js";
import { safeNext } from "../auth.js";
import { fmtDate, fmtMonth } from "../views/format.js";
import { AFTERWRD_KIND, COMMENT_SQL, Filters, MEDIA_ORDER, PAGE_SIZE, PERSON_TABS, PHOTO_PAGE_SIZE, POST_SQL, REACTION_SQL, all, first, groupBy, loadComments, loadPosts, marks, pageNumber, paginate, years } from "./data.js";
import { itemPost } from "./posts.js";

export async function overview(ctx) {
  const { db } = ctx;
  const tables = { posts: "posts", comments: "facebook_comments", reactions: "facebook_reactions", media: "media", albums: "albums",
    tagged_photos: "facebook_tagged_photos" };
  const counts = {};
  const results = await db.batch([
    ...Object.values(tables).map((t) => db.prepare(`SELECT COUNT(*) AS n FROM ${t}`)),
    db.prepare("SELECT COUNT(*) AS n FROM facebook_people WHERE friend_since IS NOT NULL"),
  ]);
  Object.keys(tables).forEach((name, i) => { counts[name] = results[i].results[0].n; });
  counts.friends = results.at(-1).results[0].n;
  const byYear = await all(db, `
    SELECT year, SUM(t = 'p') AS posts, SUM(t = 'c') AS comments, SUM(t = 'r') AS reactions, SUM(t = 'm') AS photos
    FROM (
      SELECT strftime('%Y', created_at, 'unixepoch') AS year, 'p' AS t FROM posts
      UNION ALL SELECT strftime('%Y', created_at, 'unixepoch'), 'c' FROM facebook_comments
      UNION ALL SELECT strftime('%Y', created_at, 'unixepoch'), 'r' FROM facebook_reactions
      UNION ALL SELECT strftime('%Y', created_at, 'unixepoch'), 'm' FROM media WHERE created_at IS NOT NULL
    )
    GROUP BY year ORDER BY year DESC`);
  const topPeople = await all(db, `
    SELECT p.id, p.name, p.friend_since,
      (SELECT COUNT(*) FROM facebook_comments c WHERE c.target_owner_id = p.id) AS comments,
      (SELECT COUNT(*) FROM facebook_reactions r WHERE r.target_owner_id = p.id) AS reactions
    FROM facebook_people p WHERE p.is_me = 0
    ORDER BY comments + reactions DESC LIMIT 15`);
  return { counts, byYear, topPeople };
}

export async function timeline(ctx, params) {
  const { db } = ctx;
  const year = params.get("year") ?? "";
  const f = new Filters();
  if (year) f.add("strftime('%Y', created_at, 'unixepoch') = ?", year);
  const sql = `
    SELECT * FROM (
      SELECT 'post' AS type, id, created_at FROM posts
      UNION ALL SELECT 'comment', id, created_at FROM facebook_comments
      UNION ALL SELECT 'reaction', id, created_at FROM facebook_reactions
    ) ${f.sql} ORDER BY created_at DESC, type, id DESC`;
  const { rows, paging } = await paginate(db, sql, f.params, pageNumber(params));

  async function load(type, baseSql, alias, loader) {
    const ids = rows.filter((r) => r.type === type).map((r) => r.id);
    if (!ids.length) return new Map();
    let found = await all(db, `${baseSql} WHERE ${alias}.id IN (${marks(ids)})`, ids);
    if (loader) found = await loader(db, found);
    return new Map(found.map((r) => [r.id, r]));
  }
  const lookup = {
    post: await load("post", POST_SQL, "p", loadPosts),
    comment: await load("comment", COMMENT_SQL, "c", loadComments),
    reaction: await load("reaction", REACTION_SQL, "r"),
  };
  const items = rows.map((r) => [r.type, lookup[r.type].get(r.id)]);
  const allYears = [...new Set([...await years(db, "posts"), ...await years(db, "facebook_comments"), ...await years(db, "facebook_reactions")])]
    .sort().reverse();
  return { items, paging, years: allYears, year };
}

export async function posts(ctx, params) {
  const { db } = ctx;
  const [q, year, kind] = ["q", "year", "kind"].map((k) => params.get(k) ?? "");
  // With one of the owner's labels (public/static/labels.js): their signed posts that have it.
  const label = tidyLabel(params.get("label") ?? "") ?? "";
  if (label) {
    const found = await ownItemsWhere(db, { label, limit: PAGE_SIZE });
    return { posts: [], items: found, paging: null, q, year, kind, years: [], kinds: [], audience: null, next: null, label };
  }
  // Further back than the last page of the archive's (?before=<time>): the owner's signed posts alone, a page at a time.
  const olderThan = Number(params.get("before")) || null;
  if (olderThan && (kind === AFTERWRD_KIND || !kind)) {
    const found = await ownItemsWhere(db, { to: olderThan, q, year, limit: PAGE_SIZE + 1 });
    return { posts: [], items: found.slice(0, PAGE_SIZE), paging: null, q, year, kind, years: [], kinds: [], audience: null,
      next: found.length > PAGE_SIZE ? found[PAGE_SIZE - 1].created_at : null };
  }
  const chosen = await ctx.chosen;
  const f = new Filters();
  if (!chosen.includes("posts")) f.add("p.source = 'afterwrd'");
  if (q) f.add("(p.text LIKE ? OR p.title LIKE ? OR p.link_url LIKE ?)", ...Array(3).fill(`%${q}%`));
  if (year) f.add("strftime('%Y', p.created_at, 'unixepoch') = ?", year);
  // Facebook's kinds, or AFTERWRD_KIND for posts written here (which have none).
  if (kind === AFTERWRD_KIND) f.add("p.source = 'afterwrd'");
  else if (kind) f.add("p.kind = ?", kind);
  const own = chosen.includes("posts") ? "" : "WHERE source = 'afterwrd'";
  // All at once: none needs another's answer.
  const [{ rows, paging }, kinds, postYears] = await Promise.all([
    paginate(db, `${POST_SQL} ${f.sql} ORDER BY p.created_at DESC`, f.params, pageNumber(params)),
    all(db, `SELECT COALESCE(kind, '${AFTERWRD_KIND}') AS kind FROM posts ${own} GROUP BY 1 ORDER BY COUNT(*) DESC`).then((r) => r.map((k) => k.kind)),
    all(db, `SELECT DISTINCT strftime('%Y', created_at, 'unixepoch') AS y FROM posts ${own} ORDER BY y DESC`).then((r) => r.map((y) => y.y)),
  ]);
  // afterwrd 2: the owner's signed posts (items.js), on the page whose dates they fall between, as posts here always
  // were: the first page takes the newest, the last the oldest. "Written on afterwrd" lists only them.
  let items = [];
  if (kind === AFTERWRD_KIND || !kind) {
    // Each page takes them down to its own oldest post, from the previous page's oldest (so none falls between).
    const dates = rows.map((r) => r.created_at);
    const oldest = paging.hasNext && dates.length ? dates.at(-1) : null;
    const before = paging.page > 1
      ? (await all(db, `${POST_SQL} ${f.sql} ORDER BY p.created_at DESC LIMIT 1 OFFSET ?`, [...f.params, (paging.page - 1) * PAGE_SIZE - 1]))[0]?.created_at ?? null
      : null;
    if (paging.page === 1 || before !== null) items = await ownItemsWhere(db, { from: oldest, to: before, q, year, limit: PAGE_SIZE + 1 });
  }
  // On the archive's last page, more of the owner's own than fit: the rest a page at a time, from the oldest shown.
  const next = !paging.hasNext && items.length > PAGE_SIZE ? items[PAGE_SIZE - 1].created_at : null;
  items = items.slice(0, PAGE_SIZE);
  const hasItems = (await ownItemCount(db)) > 0;
  return { posts: await loadPosts(db, rows), items, paging, next, q, year, kind, years: postYears, audience: await audienceChoices(db), knownLabels: await ownLabels(db),
    kinds: hasItems && !kinds.includes(AFTERWRD_KIND) ? [...kinds, AFTERWRD_KIND] : kinds };
}

export async function comments(ctx, params) {
  const { db } = ctx;
  const [q, year, kind] = ["q", "year", "kind"].map((k) => params.get(k) ?? "");
  const f = new Filters();
  if (q) f.add("(c.text LIKE ? OR o.name LIKE ? OR c.group_name LIKE ?)", ...Array(3).fill(`%${q}%`));
  if (year) f.add("strftime('%Y', c.created_at, 'unixepoch') = ?", year);
  if (kind) f.add("c.target_kind = ?", kind);
  const [{ rows, paging }, kinds, commentYears] = await Promise.all([
    paginate(db, `${COMMENT_SQL} ${f.sql} ORDER BY c.created_at DESC`, f.params, pageNumber(params)),
    all(db, `SELECT target_kind FROM facebook_comments WHERE target_kind IS NOT NULL
      GROUP BY target_kind ORDER BY COUNT(*) DESC`).then((r) => r.map((k) => k.target_kind)),
    years(db, "facebook_comments"),
  ]);
  return { comments: await loadComments(db, rows), paging, q, year, kind, years: commentYears, kinds };
}

export async function likes(ctx, params) {
  const { db } = ctx;
  const [q, year, reaction] = ["q", "year", "reaction"].map((k) => params.get(k) ?? "");
  const f = new Filters();
  if (q) f.add("(o.name LIKE ? OR r.group_name LIKE ?)", ...Array(2).fill(`%${q}%`));
  if (year) f.add("strftime('%Y', r.created_at, 'unixepoch') = ?", year);
  if (reaction) f.add("r.reaction = ?", reaction);
  const [{ rows, paging }, reactionTypes, reactionYears] = await Promise.all([
    paginate(db, `${REACTION_SQL} ${f.sql} ORDER BY r.created_at DESC`, f.params, pageNumber(params)),
    all(db, "SELECT reaction FROM facebook_reactions GROUP BY reaction ORDER BY COUNT(*) DESC").then((r) => r.map((k) => k.reaction)),
    years(db, "facebook_reactions"),
  ]);
  return { reactions: rows, paging, q, year, reaction, years: reactionYears, reactionTypes };
}

/**
 * Filter for a photo set: an album id, or 'other' and 'videos' (Facebook's photos and videos outside albums: every
 * photo made on afterwrd is in an album).
 */
export function mediaSet(key) {
  if (key === "videos") return { title: "Videos", where: "album_id IS NULL AND source = 'facebook' AND kind = 'video'", params: [] };
  if (key === "other") return { title: "Other photos", where: "album_id IS NULL AND source = 'facebook' AND kind = 'photo'", params: [] };
  if (/^\d+$/.test(key)) return { title: null, where: "album_id = ?", params: [Number(key)] };
  return null;
}

export const setStats = (db, where, params) => first(db,
  `SELECT COUNT(*) AS count, MIN(created_at) AS first_ts, MAX(created_at) AS last_ts FROM media WHERE ${where}`, params);

export async function photos(ctx) {
  const { db } = ctx;
  const imported = (await ctx.chosen).includes("photos");
  const albums = await all(db, `
    SELECT a.id, a.name, m.hash, m.thumb_hash, m.kind, m.width, m.height,
      COUNT(x.id) AS count, MIN(x.created_at) AS first_ts, MAX(x.created_at) AS last_ts
    FROM albums a
    JOIN media x ON x.album_id = a.id
    LEFT JOIN media m ON m.id = COALESCE(a.cover_media_id, (SELECT MAX(id) FROM media y WHERE y.album_id = a.id))
    ${imported ? "" : "WHERE a.source = 'afterwrd'"}
    GROUP BY a.id ORDER BY first_ts DESC`);
  const byYear = groupBy(albums, (a) => fmtDate(a.first_ts).slice(-4));

  const collections = [];
  for (const key of imported ? ["other", "videos"] : []) {
    const { title, where, params } = mediaSet(key);
    const stats = await setStats(db, where, params);
    const cover = await first(db, `SELECT * FROM media WHERE ${where} ORDER BY created_at DESC LIMIT 1`, params);
    if (cover) collections.push({ key, title, cover, ...stats });
  }
  const taggedCount = imported ? (await first(db, "SELECT COUNT(*) AS n FROM facebook_tagged_photos")).n : 0;
  return { byYear, collections, tagged: taggedCount };
}

export async function album(ctx, params, key) {
  const { db } = ctx;
  const set = mediaSet(key);
  if (!set) return null;
  let { title } = set;
  let info = null;
  if (title === null) {
    info = await first(db, "SELECT * FROM albums WHERE id = ?", set.params);
    if (!info) return null;
    title = info.name;
  }
  // Facebook's albums only if Photos was published from the download.
  if (info?.source !== "afterwrd" && !(await ctx.chosen).includes("photos")) return null;
  const stats = await setStats(db, set.where, set.params);
  const { rows, paging } = await paginate(db, `SELECT * FROM media WHERE ${set.where} ${MEDIA_ORDER}`, set.params,
    pageNumber(params), PHOTO_PAGE_SIZE);
  // Long-running sets read better split by month; a single trip's album doesn't need it.
  const spansMonths = fmtMonth(stats.first_ts) !== fmtMonth(stats.last_ts);
  const groups = spansMonths ? groupBy(rows, (m) => fmtMonth(m.created_at)) : [[null, rows]];
  return { key, title, info, stats, groups, paging };
}

export async function tagged(ctx, params) {
  if (!(await ctx.chosen).includes("photos")) return null;
  const { rows, paging } = await paginate(ctx.db, `
    SELECT t.*, p.name AS owner_name FROM facebook_tagged_photos t LEFT JOIN facebook_people p ON p.id = t.owner_id
    ORDER BY t.created_at DESC`, [], pageNumber(params));
  return { tagged: rows, paging };
}

/**
 * A photo or video, among the rest of its album; or, opened from a post (?in=post), among that post's photos, with
 * ✕ going back to where the post was (?back=, a page on this site), not into the middle of an album.
 */
export async function photo(ctx, params, id) {
  const { db } = ctx;
  const m = await first(db, "SELECT * FROM media WHERE id = ?", [Number(id)]);
  if (!m) return null;
  const setKey = m.album_id ? String(m.album_id) : m.kind === "video" ? "videos" : "other";
  const inPost = params.get("in") === "post" && m.post_id != null;
  const { where, params: setParams, title } = inPost ? { where: "post_id = ?", params: [m.post_id], title: "Post" } : mediaSet(setKey);
  const setTitle = title ?? (await first(db, "SELECT name FROM albums WHERE id = ?", setParams)).name;
  const order = "(COALESCE(created_at, 0), id)";
  const position = [m.created_at ?? 0, m.id];
  const [prev, next, index] = await db.batch([
    db.prepare(`SELECT * FROM media WHERE ${where} AND ${order} < (?, ?)
      ORDER BY COALESCE(created_at, 0) DESC, id DESC LIMIT 1`).bind(...setParams, ...position),
    db.prepare(`SELECT * FROM media WHERE ${where} AND ${order} > (?, ?) ${MEDIA_ORDER} LIMIT 1`).bind(...setParams, ...position),
    db.prepare(`SELECT COUNT(*) AS n FROM media WHERE ${where} AND ${order} < (?, ?)`).bind(...setParams, ...position),
  ]);
  const before = index.results[0].n;
  // afterwrd 2: a photo in a signed post (items.js) is an item of its own, with its own signed comments, shown with its
  // post; opened from the post, it pages through the post's photos, and ✕ goes back there.
  const item = m.item_id ? await photoItem(ctx.env, m.id) : null;
  // A post with one photo: its photo's page is the post's, with the post's comments (as Facebook does).
  if (item && item.total === 1) {
    const onPost = await itemPost(ctx, params, item.post.id);
    if (onPost) item.postThread = { thread: onPost.thread, list: onPost.list };
  }
  if (item) {
    const inItem = params.get("in") === "post";
    const back = inItem ? (params.get("back") ? safeNext(params.get("back"), ctx.url) : `/posts/${item.post.id}`) : null;
    const album = { m, setKey, setTitle, prev: prev.results[0], next: next.results[0], index: before + 1,
      total: (await setStats(db, where, setParams)).count, albumPage: Math.floor(before / PHOTO_PAGE_SIZE) + 1, back: null, stay: "" };
    return { ...album, ...(inItem ? { prev: item.prev, next: item.next, index: item.index, total: item.total, setTitle: "Your post", back,
      stay: `?${new URLSearchParams({ in: "post", back })}` } : {}), post: null, comment: null, key: null, thread: null, itemPost: item.post, photoItem: item };
  }
  // The post a photo came with is shown for context; comments here are on the photo itself.
  const post = m.post_id
    ? (await loadPosts(db, await all(db, `${POST_SQL} WHERE p.id = ?`, [m.post_id]), { threads: false }))[0] : null;
  const comment = m.comment_id
    ? (await loadComments(db, await all(db, `${COMMENT_SQL} WHERE c.id = ?`, [m.comment_id])))[0] : null;
  // From a post: back where it was, and the post's other photos keep to the post too.
  const postPage = post && /^post-\d+-[0-9a-f]{8}$/.test(post.key) ? `/posts/${post.key}` : "/posts";
  const back = inPost ? (params.get("back") ? safeNext(params.get("back"), ctx.url) : postPage) : null;
  return {
    m, setKey, setTitle: inPost && post?.source === "afterwrd" ? "Your post" : setTitle, prev: prev.results[0], next: next.results[0],
    index: before + 1, total: (await setStats(db, where, setParams)).count, albumPage: Math.floor(before / PHOTO_PAGE_SIZE) + 1,
    post, comment, back, stay: inPost ? `?${new URLSearchParams({ in: "post", back })}` : "",
    ...await photoThread(db, m),
  };
}

export async function friends(ctx, params) {
  const [q, show, sort] = [params.get("q") ?? "", params.get("show") || "friends", params.get("sort") || "name"];
  const f = new Filters();
  f.add("p.is_me = 0");
  if (show === "friends") f.add("p.friend_since IS NOT NULL");
  else if (show === "removed") f.add("p.unfriended_at IS NOT NULL");
  if (q) f.add("p.name LIKE ?", `%${q}%`);
  const orders = {
    name: "p.name COLLATE NOCASE",
    since: "p.friend_since IS NULL, p.friend_since",
    activity: "comments + reactions DESC, p.name COLLATE NOCASE",
  };
  const order = Object.hasOwn(orders, sort) ? orders[sort] : orders.name;
  const people = await all(ctx.db, `
    SELECT p.*,
      (SELECT COUNT(*) FROM facebook_comments c WHERE c.target_owner_id = p.id) AS comments,
      (SELECT COUNT(*) FROM facebook_reactions r WHERE r.target_owner_id = p.id) AS reactions,
      (SELECT COUNT(*) FROM posts x WHERE x.target_id = p.id) AS wall,
      (SELECT COUNT(*) FROM facebook_tagged_photos t WHERE t.owner_id = p.id) AS tagged
    FROM facebook_people p ${f.sql} ORDER BY ${order}`, f.params);
  return { people, q, show, sort };
}

export async function person(ctx, params, id) {
  const { db } = ctx;
  const personId = Number(id);
  const p = await first(db, "SELECT * FROM facebook_people WHERE id = ?", [personId]);
  if (!p) return null;
  const keys = Object.keys(PERSON_TABS);
  const countRows = await db.batch(keys.map((k) => db.prepare(`SELECT COUNT(*) AS n FROM (${PERSON_TABS[k][1]})`).bind(personId)));
  const counts = Object.fromEntries(keys.map((k, i) => [k, countRows[i].results[0].n]));
  let tab = params.get("tab") ?? "";
  if (!Object.hasOwn(PERSON_TABS, tab)) tab = keys.find((k) => counts[k]) ?? "comments";
  let { rows, paging } = await paginate(db, PERSON_TABS[tab][1], [personId], pageNumber(params));
  if (tab === "comments") rows = await loadComments(db, rows);
  else if (tab === "wall" || tab === "tags") rows = await loadPosts(db, rows);
  const tabs = Object.fromEntries(keys.map((k) => [k, PERSON_TABS[k][0]]));
  return { person: p, tabs, counts, tab, rows, paging };
}

export async function post(ctx, params, key) {
  const [row] = await all(ctx.db, `${POST_SQL} WHERE p.key = ?`, [key]);
  if (!row) {
    // Brought over from afterwrd 1 (before.js): it's a signed post now, at its new address.
    const brought = await first(ctx.db, "SELECT item FROM brought WHERE old = ?", [key]);
    return brought ? Response.redirect(`${ctx.url.origin}/posts/${brought.item}${ctx.url.hash}`, 301) : null;
  }
  const [p] = await loadPosts(ctx.db, [row]);
  return { post: p };
}

export async function memories(ctx) {
  return { onThisDay: await onThisDay(ctx, 6), friendsSee: await friendsSee(ctx.db) };
}

/** Posts from this day of the year (in London) in earlier years, newest first, with their photos. */
export async function onThisDay(ctx, limit) {
  const parts = Object.fromEntries(new Intl.DateTimeFormat("en-GB", { timeZone: "Europe/London", year: "numeric", month: "2-digit", day: "2-digit" })
    .formatToParts(new Date()).map(({ type, value }) => [type, value]));
  // Before this year (in UTC, as the day is), by the posts_day index (migrations/0022): the same expression exactly.
  const rows = await all(ctx.db, `${POST_SQL} WHERE strftime('%m-%d', p.created_at, 'unixepoch') = ?
    AND p.created_at < ? ORDER BY p.created_at DESC LIMIT ?`, [`${parts.month}-${parts.day}`, Date.UTC(Number(parts.year), 0, 1) / 1000, limit]);
  return loadPosts(ctx.db, rows, { threads: false });
}

/** A photo's comments ({key, thread}), if it takes them: only a picture posted on afterwrd, for now. */
export async function photoThread(db, m) {
  const key = photoKey(m);
  if (!key || !hasOldThread(await findTarget(db, key))) return { key: null, thread: null };
  return { key, thread: (await loadThreads(db, [key])).get(key) };
}

/** A photo's permanent address (public/static/activity.js) leads to its page: afterwrd's, if it's there too. */
export async function photoByHash(ctx, params, hash) {
  const m = await first(ctx.db, "SELECT id FROM media WHERE hash = ? ORDER BY source = 'afterwrd' DESC, id LIMIT 1", [hash]);
  return m ? Response.redirect(`${ctx.url.origin}/photos/${m.id}${ctx.url.hash}`, 302) : null;
}

// --- a friend's shared Facebook archive and albums, read from their site (friends.js) ---------------------------------
