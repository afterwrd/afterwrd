// What one site keeps of another's posts (its copies table): a friend's post, or a group's (with group set), the photo
// links in it and when they run out, and the conversations it has kept.
import { siteSql } from "./db.mjs";

/** @param {string} id @param {number | null} group */
const which = (id, group) => `id = '${id}'${group == null ? "" : ` AND group_id = ${group}`}`;

/**
 * A copy's content, as the site keeps it ({} if it has none).
 * @param {string} state the site's state dir
 * @param {string} id the post's id
 * @param {number | null} [group] the group it's in, for a group's post
 * @returns {any}
 */
export const copyOf = (state, id, group = null) =>
  JSON.parse(String(siteSql(state, `SELECT content FROM copies WHERE ${which(id, group)}`)[0]?.content ?? "{}"));

/**
 * Every photo link in a copy's content: each photo's and its thumbnail's.
 * @param {any} content
 * @returns {string[]}
 */
export const photoLinks = (content) => (content.photos ?? []).flatMap((/** @type {any} */ p) => [p.src, p.thumbSrc]);

/**
 * When the first of a copy's photo links runs out (seconds).
 * @param {string} state @param {string} id @param {number | null} [group]
 * @returns {number}
 */
export const firstExpiry = (state, id, group = null) =>
  Math.min(...photoLinks(copyOf(state, id, group)).map((l) => Number(/exp=(\d+)/.exec(l)?.[1])));

/**
 * Makes a copy's photo links run out at `exp` (seconds), as if they had been given then.
 * @param {string} state @param {string} id @param {number} exp @param {number | null} [group]
 */
export function endLinks(state, id, exp, group = null) {
  const content = copyOf(state, id, group);
  for (const p of content.photos) for (const k of ["src", "thumbSrc"]) p[k] = p[k].replace(/exp=\d+/, `exp=${exp}`);
  siteSql(state, `UPDATE copies SET content = '${JSON.stringify(content).replaceAll("'", "''")}' WHERE ${which(id, group)}`);
}

/**
 * Forgets the conversation a site has kept for a post (threads.js), so it's read afresh, as a site that hadn't kept it
 * would read it.
 * @param {string} state @param {string} list the post's id
 */
export const freshRead = (state, list) => siteSql(state, `DELETE FROM thread_cache WHERE list = '${list}'`);
