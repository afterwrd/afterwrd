// afterwrd 1 is gone (2 December 2026: every site had come over to afterwrd 2). What was kept only so sites and groups
// could bring things over from it goes, with whatever didn't come over (docs/afterwrd-1-removal.md):
// - on a person's site, the owner's posts from before signing (posts with source 'afterwrd', and their photos never
//   brought over), their comments, polls, events, earlier words and who they were for; their copies of what they said
//   on friends' sites and in groups; what was waiting to come over, and where old posts went (old links stop working);
//   groups from afterwrd 1 others ran that never came over;
// - on a group's site, its posts, comments, photos, polls and events from before, and its members from before;
// - the columns and settings that kept track of bringing things over.
// A code step, not an .sql file, because the photos that go have files to delete too, which only the site's stores can
// do (`env`: migrate.js; scripts/row-types.mjs runs it without, for the tables alone).

const TABLES = ["before_comments", "brought", "comments", "comment_versions", "comments_elsewhere", "comments_elsewhere_versions",
  "polls", "poll_votes", "events", "event_answers", "post_audience", "post_versions", "group_mine", "group_mine_versions",
  "group_posts", "group_post_versions", "group_comments", "group_comment_versions", "group_photos", "group_polls",
  "group_poll_votes", "group_events", "group_answers", "group_event_skips", "group_members_before"];

/** @param {D1Database} db @param {any} [env] */
export default async function afterwrd1Gone(db, env) {
  if (env) {
    // The files of photos that go: those of posts never brought over, and a group's from before. Rows first, then
    // whatever nothing else uses (a file can be shared with an imported photo, or one brought over).
    const { results: going } = await db.prepare(`SELECT hash, thumb_hash FROM media WHERE source = 'afterwrd' AND post_id IS NOT NULL AND item_id IS NULL
      UNION ALL SELECT hash, thumb_hash FROM group_photos`).all();
    await db.batch([
      db.prepare("DELETE FROM media WHERE source = 'afterwrd' AND post_id IS NOT NULL AND item_id IS NULL"),
      db.prepare("DELETE FROM group_photos"),
    ]);
    const { removeUnusedFiles } = await import("../src/posts.js");
    await removeUnusedFiles(env, going.flatMap((f) => [f.hash, f.thumb_hash]).map((h) => (h ? String(h) : null)));
  }
  // Groups from afterwrd 1 someone else ran, never come over (no identity). One the owner here started stays: it can
  // still be finished, or deleted with its Worker (views/groups.js).
  const old = "SELECT id FROM groups WHERE identity IS NULL AND role != 'owner'";
  return [
    db.prepare("DELETE FROM media WHERE source = 'afterwrd' AND post_id IS NOT NULL AND item_id IS NULL"),
    db.prepare("DELETE FROM posts WHERE source = 'afterwrd'"),
    db.prepare(`DELETE FROM copies WHERE group_id IN (${old})`),
    db.prepare(`DELETE FROM notices WHERE group_id IN (${old})`),
    db.prepare(`DELETE FROM groups WHERE id IN (${old})`),
    ...TABLES.map((t) => db.prepare(`DROP TABLE IF EXISTS ${t}`)),
    db.prepare("ALTER TABLE items DROP COLUMN before_until"),
    db.prepare("ALTER TABLE groups DROP COLUMN brought_at"),
    db.prepare("ALTER TABLE groups DROP COLUMN before_asked_at"),
    db.prepare("DELETE FROM settings WHERE key IN ('crossover_at', 'group_brought_at', 'before_cleared_at')"),
  ];
}
