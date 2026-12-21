// Where a copy came from: a friend's site or a group's, as one plain object (a Source: types/afterwrd.d.ts), so code
// that does the same for both is told which in one way. Made only here (friendSource, groupSource, sourceByHost). The
// SQL column a source's copies, notices and receipts are kept under is one of the two constants below, never built from
// anything a caller passed. What must stay different for friends and groups (who may call, which people a note may
// teach this site, a group's roles) stays in each side's own files, called with the source.
import { callFriend } from "../signed/calls.js";
import { friendSql, groupJoinedSql } from "./predicates.js";

/** How long a group's site is given to answer (it answers for all its members); a friend's site, the usual. */
export const GROUP_TIMEOUT = 25_000;

/**
 * A friend as a source.
 * @param {Row<"connections">} connection
 * @param {string | null} [person] their identity, if known
 * @returns {FriendSource}
 */
export function friendSource(connection, person = connection.identity ? String(connection.identity) : null) {
  const id = Number(connection.id);
  return {
    kind: "friend", id, column: "connection_id", key: `c${id}`, tag: String(id), host: person, origin: String(connection.origin),
    name: String(connection.name ?? ""), page: `/friend/${id}/posts`, timeout: undefined, row: connection, person,
  };
}

/**
 * A group the owner here is in, as a source.
 * @param {Row<"groups">} group
 * @returns {GroupSource}
 */
export function groupSource(group) {
  const id = Number(group.id);
  return {
    kind: "group", id, column: "group_id", key: `g${id}`, tag: `g${id}`, host: String(group.identity), origin: String(group.origin),
    name: String(group.name ?? ""), page: `/groups/${id}/posts`, timeout: GROUP_TIMEOUT, row: group,
  };
}

/**
 * The friend or group whose site hosts `host` (their identity, or the group's): a friend still here, or a group the
 * owner here has joined; null for anyone else.
 * @param {D1Database} db
 * @param {string} host
 * @returns {Promise<Source | null>}
 */
export async function sourceByHost(db, host) {
  const connection = await db.prepare(`SELECT * FROM connections WHERE identity = ? AND ${friendSql()}`).bind(host).first();
  if (connection) return friendSource(/** @type {Row<"connections">} */ (connection));
  const group = await db.prepare(`SELECT * FROM groups WHERE identity = ? AND ${groupJoinedSql()} AND origin IS NOT NULL`).bind(host).first();
  return group ? groupSource(/** @type {Row<"groups">} */ (group)) : null;
}

/**
 * A signed call to a source's site (calls.js callFriend), with a group's longer wait.
 * @param {Env} env
 * @param {string} from this site's origin
 * @param {Source} src
 * @param {string} path
 * @param {any} [body]
 */
export const callSource = (env, from, src, path, body = null) =>
  callFriend(env, from, src.origin, path, { ...(body !== null && { body }), ...(src.timeout && { timeout: src.timeout }) });

/**
 * The `{ connection: id }` or `{ group: id }` the shared leaves (notices, mentions) take, until they take the source.
 * @param {Source} src
 */
export const holderOf = (src) => (src.kind === "friend" ? { connection: src.id } : { group: src.id });
