// The conditions on a person's, a friend's or a group's rows that many files ask, named once. Each is a piece of SQL
// to put in a WHERE or an ON, and takes the table's alias if the query gives it one: friendSql("c") is
// "c.approved_at IS NOT NULL AND c.connected_at IS NOT NULL". There is nothing here to import, so any file may use them
// (docs/architecture.md, "Where SQL goes"). Writing one of these by hand is how a new state (a friend who is paused, a
// group that is muted) gets missed in one place, so a query that wants one of them uses it.

const col = (alias, name) => (alias ? `${alias}.${name}` : name);

// --- `connections`: the people this site's owner is friends with ------------------------------------------------------

/**
 * A friend here: their site has connected and the owner has approved them (nothing is shared before). Approving only
 * ever happens to a connected request, so "approved" alone has always meant the same.
 * @param {string} [alias]
 */
export const friendSql = (alias) => `${col(alias, "approved_at")} IS NOT NULL AND ${col(alias, "connected_at")} IS NOT NULL`;

/**
 * A friend whose site has also answered this site (reached_at: the rule for introductions and for asking someone
 * through a friend: they approved us too).
 * @param {string} [alias]
 */
export const friendReachedSql = (alias) => `${friendSql(alias)} AND ${col(alias, "reached_at")} IS NOT NULL`;

/**
 * A request waiting for the owner's answer: their site has connected and the owner hasn't approved yet.
 * @param {string} [alias]
 */
export const friendAskingSql = (alias) => `${col(alias, "connected_at")} IS NOT NULL AND ${col(alias, "approved_at")} IS NULL`;

// --- `group_members`: who is in a group, on the group's own site ------------------------------------------------------

/**
 * In the group: an admin has let them in. Someone removed has no row at all, so this is the whole of "is in".
 * @param {string} [alias]
 */
export const memberSql = (alias) => `${col(alias, "approved_at")} IS NOT NULL`;

/**
 * Asked to join, and not let in yet.
 * @param {string} [alias]
 */
export const memberWaitingSql = (alias) => `${col(alias, "approved_at")} IS NULL`;

// --- `groups`: the groups this site's owner is in (a member's site) ---------------------------------------------------

/**
 * A group this site has joined: the handshake with the group's site finished (the group still has to let us in).
 * @param {string} [alias]
 */
export const groupJoinedSql = (alias) => `${col(alias, "joined_at")} IS NOT NULL`;

/**
 * A joined group that has told this site its identity, which signed calls to it and from it need.
 * @param {string} [alias]
 */
export const groupSignedSql = (alias) => `${groupJoinedSql(alias)} AND ${col(alias, "identity")} IS NOT NULL`;
