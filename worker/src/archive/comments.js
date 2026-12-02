// The Notifications page's list: notices about signed posts, friends' and groups'. Comments themselves are signed
// records on an item's list (items.js).

export const MAX_COMMENT = 2000;

export const photoKey = (m) => (m.hash ? `photo-${m.hash}` : null);

// Notifications: notices about signed posts, friends' and groups'. One list, newest first. For a friend or group, `connection_id` is the friend or group, `friend` their
// name, `target` the post. `kind` is 'comment', 'invite' (a friend's), 'changed' or 'cancelled' for an event, 'mention'
// (mentions.js: someone mentioned the owner, or used @here in a group), 'closed' (a group), or 'removed' or 'missing':
// one of the owner's own comments, posts, votes or answers there, removed or left out (sentchecks.js; `about` says which). `own_post`: whether the
// owner wrote it (groups). `date`: which date of a repeating group event, when it's about one date. `mentions`: who a
// comment mentions (mentions.js).
// Signed posts (afterwrd 2: notes.js): comments and mentions on friends' posts the owner's in, and on their own
// ('own' rows), friends' invitations to their events and changes to them, and posts written to the owner, from friends
// still here. (A friend's new
// post is a notice too, but only for the live bar.)
const NOTICES = `FROM notices n JOIN connections co ON co.id = n.connection_id AND co.approved_at IS NOT NULL
  WHERE n.kind IN ('comment', 'mention', 'hidden', 'invite', 'changed', 'cancelled', 'removed', 'missing', 'reported', 'wrote')`;
// A group's (groupcopies.js): comments, mentions, @here, changes to events, and its closing, while the owner's in it.
// One date of a repeating event called off (6d) has its target as "<post>?date=<date>".
const GROUP_NOTICES = `FROM notices n JOIN groups g ON g.id = n.group_id AND g.joined_at IS NOT NULL
  WHERE n.kind IN ('comment', 'mention', 'here', 'hidden', 'changed', 'cancelled', 'closed', 'removed', 'missing', 'report', 'reported')`;
const NOTIFICATIONS_SQL = `
  SELECT CASE WHEN n.own = 1 THEN 'own' ELSE 'signed' END AS source, n.id, n.target, n.text, n.created_at, n.actor AS name,
    NULL AS author_id, n.connection_id, co.name AS friend, NULL AS own_post, n.kind, NULL AS date, NULL AS mentions, n.about
  ${NOTICES}

  UNION ALL
  SELECT 'group', n.id, CASE WHEN instr(n.target, '?date=') > 0 THEN substr(n.target, 1, instr(n.target, '?date=') - 1) ELSE n.target END,
    n.text, n.created_at, n.actor, NULL, g.id, g.name, n.own, n.kind,
    CASE WHEN instr(n.target, '?date=') > 0 THEN substr(n.target, instr(n.target, '?date=') + 6) END, NULL, n.about
  ${GROUP_NOTICES}`;

/** The newest notifications, for the Notifications page. */
export async function latestComments(db, page, size) {
  const [count, rows] = await db.batch([
    db.prepare(`SELECT COUNT(*) AS n FROM (${NOTIFICATIONS_SQL})`),
    db.prepare(`SELECT * FROM (${NOTIFICATIONS_SQL}) ORDER BY created_at DESC, id DESC LIMIT ? OFFSET ?`).bind(size, (page - 1) * size),
  ]);
  const total = count.results[0].n;
  return { rows: rows.results, paging: { page, total, hasNext: page * size < total } };
}

/** Counted no further: the header shows "99+" past it. */
export const NEW_COUNT_MAX = 100;

/**
 * How many notifications arrived since this person last opened Notifications, up to
 * NEW_COUNT_MAX. Every page asks, so it stops counting there: someone who hasn't looked for a while would otherwise
 * have every unread one read again on every page (the scale run's sites read hundreds a page).
 */
export async function newCount(db, user) {
  const row = await db.prepare(`SELECT
    (SELECT COUNT(*) FROM (SELECT 1 ${NOTICES} AND n.created_at > ?1 LIMIT ?2))
    + (SELECT COUNT(*) FROM (SELECT 1 ${GROUP_NOTICES} AND n.created_at > ?1 LIMIT ?2)) AS n`)
    .bind(user.activity_seen_at ?? 0, NEW_COUNT_MAX).first();
  return Math.min(Number(row.n), NEW_COUNT_MAX);
}
