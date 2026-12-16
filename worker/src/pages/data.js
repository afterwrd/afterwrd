// What the owner's pages share (routes.js and the loaders beside it): page sizes, the archive's queries, and small
// helpers for reading the database.


export const PAGE_SIZE = 50;
export const FRIEND_PAGE = 30; // a friend's signed posts a page (their page; older ones read from their site)
export const HOME_PAGE = 30; // posts a page on Home
export const AFTERWRD_KIND = "afterwrd"; // the Posts filter's choice for posts written here
export const PHOTO_PAGE_SIZE = 150;

export const POST_SQL = `
  SELECT p.*, t.name AS target_name FROM posts p
  LEFT JOIN facebook_people t ON t.id = p.target_id`;
// The owner's comments and likes on Facebook (not comments here, which are pages/notifications.js).
export const COMMENT_SQL = `
  SELECT c.*, o.name AS owner_name, a.name AS author_name, a.is_me AS author_is_me
  FROM facebook_comments c
  LEFT JOIN facebook_people o ON o.id = c.target_owner_id
  LEFT JOIN facebook_people a ON a.id = c.author_id`;
export const REACTION_SQL = `
  SELECT r.*, o.name AS owner_name FROM facebook_reactions r
  LEFT JOIN facebook_people o ON o.id = r.target_owner_id`;
export const MEDIA_ORDER = "ORDER BY COALESCE(created_at, 0), id";
export const PERSON_TABS = {
  comments: ["Comments", `${COMMENT_SQL} WHERE c.target_owner_id = ? ORDER BY c.created_at DESC`],
  likes: ["Likes", `${REACTION_SQL} WHERE r.target_owner_id = ? ORDER BY r.created_at DESC`],
  wall: ["Wall posts", `${POST_SQL} WHERE p.target_id = ? ORDER BY p.created_at DESC`],
  tags: ["Tagged together", `${POST_SQL} JOIN facebook_post_tags pt ON pt.post_id = p.id WHERE pt.person_id = ? ORDER BY p.created_at DESC`],
  photos: ["Photos of you", "SELECT * FROM facebook_tagged_photos t WHERE t.owner_id = ? ORDER BY t.created_at DESC"],
};

/** A friend's or group's site couldn't give a page what it needed: `view` shows `data` instead. */
export class Problem extends Error {
  constructor(view, data) {
    super(data.message);
    this.view = view;
    this.data = data;
  }
}

export const all = (db, sql, params = []) => db.prepare(sql).bind(...params).all().then((r) => r.results);
export const first = (db, sql, params = []) => db.prepare(sql).bind(...params).first();
/**
 * Each of `promises` waited for at once, as an object with the same names: a page's lookups started side by side, so it
 * waits once, for the slowest, and named, so a lookup added among them can't put the rest out of step.
 * @template {Record<string, any>} T @param {T} promises @returns {Promise<{ [K in keyof T]: Awaited<T[K]> }>}
 */
export async function together(promises) {
  const names = Object.keys(promises);
  const values = await Promise.all(Object.values(promises));
  return /** @type {any} */ (Object.fromEntries(names.map((name, i) => [name, values[i]])));
}
export const marks = (list) => list.map(() => "?").join(",");
export const pageNumber = (params) => Math.min(10_000, Math.max(1, Number.parseInt(params.get("page"), 10) || 1));

/** Accumulates WHERE clauses and their parameters. */
export class Filters {
  clauses = [];
  params = [];
  add(clause, ...params) {
    this.clauses.push(clause);
    this.params.push(...params);
  }
  get sql() {
    return this.clauses.length ? `WHERE ${this.clauses.join(" AND ")}` : "";
  }
}

export async function paginate(db, sql, params, page, size = PAGE_SIZE) {
  const [count, rows] = await db.batch([
    db.prepare(`SELECT COUNT(*) AS n FROM (${sql})`).bind(...params),
    db.prepare(`${sql} LIMIT ? OFFSET ?`).bind(...params, size, (page - 1) * size),
  ]);
  const total = count.results[0].n;
  return { rows: rows.results, paging: { page, total, hasNext: page * size < total } };
}

export async function years(db, table) {
  const rows = await all(db, `SELECT DISTINCT strftime('%Y', created_at, 'unixepoch') AS y FROM ${table} ORDER BY y DESC`);
  return rows.map((r) => r.y);
}

/** Rows with a `media` list attached via media.<column>. */
export async function withMedia(db, rows, column) {
  if (!rows.length) return rows;
  const ids = rows.map((r) => r.id);
  const media = await all(db, `SELECT * FROM media WHERE ${column} IN (${marks(ids)}) ORDER BY created_at, id`, ids);
  return rows.map((r) => ({ ...r, media: media.filter((m) => m[column] === r.id) }));
}

/** Facebook's posts with their photos and who's tagged; `linked`: each leads to its own page (views/parts.js postCard). */
export async function loadPosts(db, rows, { linked = true } = {}) {
  if (!rows.length) return rows;
  const ids = rows.map((p) => p.id);
  // All at once: neither needs the other's answer.
  const [posts, tags] = await Promise.all([
    withMedia(db, rows, "post_id"),
    all(db, `SELECT t.post_id, p.id, p.name FROM facebook_post_tags t JOIN facebook_people p ON p.id = t.person_id
      WHERE t.post_id IN (${marks(ids)})`, ids),
  ]);
  return posts.map((p) => ({ ...p, linked, tags: tags.filter((t) => t.post_id === p.id) }));
}

export const loadComments = (db, rows) => withMedia(db, rows, "comment_id");

export function groupBy(items, key) {
  const groups = [];
  for (const item of items) {
    const k = key(item);
    if (groups.length && groups.at(-1)[0] === k) groups.at(-1)[1].push(item);
    else groups.push([k, [item]]);
  }
  return groups;
}

// --- pages -------------------------------------------------------------------
