// A friend's row here (connections), as code outside the pull reads and changes it: finding a friend by their id, and
// remembering their profile picture's link. The pull itself, and how a friend's site last answered, are friendcopies.js's.
import { friendSql } from "../copies/predicates.js";

/** @type {(db: D1Database, id: unknown) => Promise<Row<"connections"> | null>} */
export const connectionById = (db, id) => db.prepare(`SELECT * FROM connections WHERE id = ? AND ${friendSql()}`)
  .bind(Number(id) || 0).first();

/**
 * Remembers a friend's profile picture link (and when it stops working), from what their site just sent.
 * @param {D1Database} db
 * @param {Row<"connections">} connection
 * @param {{ thumbSrc?: string } | null | undefined} avatar
 */
export function rememberPicture(db, connection, avatar) {
  const exp = Number(/[?&]exp=(\d+)/.exec(avatar?.thumbSrc ?? "")?.[1]) || null;
  if (!exp || connection.avatar_url === avatar.thumbSrc) return null;
  connection.avatar_url = avatar.thumbSrc;
  connection.avatar_exp = exp;
  return db.prepare("UPDATE connections SET avatar_url = ?, avatar_exp = ? WHERE id = ?").bind(avatar.thumbSrc, exp, connection.id);
}
