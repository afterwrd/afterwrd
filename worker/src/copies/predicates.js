// The conditions on a person's, a friend's or a group's rows that many files ask, named once. Each is a piece of SQL
// to put in a WHERE or an ON, and takes the table's alias if the query gives it one: friendSql("c") is
// "c.approved_at IS NOT NULL AND c.connected_at IS NOT NULL". There is nothing here to import but util.js, so any file may
// use them (docs/architecture.md, "Where SQL goes"). Writing one of these by hand is how a new state (a friend who is paused,
// a group that is muted) gets missed in one place, so a query that wants one of them uses it. At the end, the few of the same
// kind that read a row already in memory (a friend gone quiet, a group that has closed): pages may use these too.
import { DAY, now } from "../base/util.js";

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

/**
 * Not someone the owner has blocked (blocks.js). Blocking ends every connection they have; this is for the two places
 * something would reach them if one were left: answering their site, and sending to it.
 * @param {string} [alias]
 */
export const notBlockedSql = (alias) => `NOT EXISTS (SELECT 1 FROM blocks b WHERE b.person = ${col(alias || "connections", "identity")})`;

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

// --- the same, for a row already read: where a friend or a group stands ---------------------------------------------------

// A friend's site that hasn't answered for a day (or says this site isn't connected) stops being mentioned on Home, and
// Friends says so instead, with a way to remove them (views/friends.js). It's still asked, once an hour (friendcopies.js).
const QUIET_SECONDS = DAY;

/**
 * Whether the owner here asked to be friends and is still waiting for them to approve: their site has been asked, is
 * there, and has never shared anything (friendpull.js noteAnswer). Home says so, and asks their site each time it opens.
 */
export const isWaitingForThem = (c) => Boolean(c.items_checked_at && !c.reached_at && !c.missing_since && !c.said_no);

/** Whether a friend's site has gone quiet, or says this site isn't connected any more: shown on Friends, not Home. */
export const isQuiet = (c, at = now()) => Boolean(c.said_no || (c.missing_since && c.missing_since <= at - QUIET_SECONDS));

// How long a closed group goes on answering. Shorter only on local test sites (testing.js,
// TEST_CLOSE_SECONDS), so a test can see one end.
export let CLOSE_SECONDS = 30 * DAY;
export function testCloseSeconds(seconds) {
  if (Number.isSafeInteger(seconds) && seconds > 0) CLOSE_SECONDS = seconds;
}

/** Whether a group (its row) has closed, and when it goes. */
export const closingOf = (group) => (group?.closed_at ? { at: Number(group.closed_at), goes: Number(group.closed_at) + CLOSE_SECONDS } : null);

export const isAdmin = (group) => group.role === "owner" || group.role === "admin";
