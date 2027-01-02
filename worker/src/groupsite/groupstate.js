// The group a group's own site holds, as the rest of its code reads it: the group's row, whether a member runs it, the
// group as members' sites read it (groupObject: every pull asks), and whether it has gone (closed more than
// CLOSE_SECONDS ago, and emptied then). The group's API (groups.js) and its posts (groupposts.js) both use it.
import { actorId, groupId, iso } from "../../public/static/activity.js";
import { groupLabels, ownerQuery } from "./groupmembers.js";
import { closingOf, memberSql, memberWaitingSql } from "../copies/predicates.js";
import { groupOwnerOf } from "../signed/identitychain.js";
import { ownIdentity } from "../owner/owner.js";
import { MAX_ALBUMS, MAX_GROUP_PHOTOS } from "../base/limits.js";
import { hasSetting, SETTING, setSetting } from "../base/settings.js";
import { removeUnusedFiles } from "../posts/photofiles.js";
import { now } from "../base/util.js";

/** Whether a member runs the group: its owner, or an admin. */
export const isAdmin = (member) => member.role === "owner" || member.role === "admin";

/** The group this Worker holds, or null before it's claimed. */
/** @type {(db: D1Database) => Promise<Row<"groups"> | null>} */
export const theGroup = (db) => db.prepare("SELECT * FROM groups WHERE origin IS NULL ORDER BY id LIMIT 1").first();

// --- what members' sites read ---------------------------------------------------------------------------------------

/** Names in the order SQLite's COLLATE NOCASE gives: ASCII letters without case, everything else as it is. */
const foldAscii = (name) => String(name).replace(/[A-Z]/g, (c) => c.toLowerCase());
const byName = (a, b) => {
  const [x, y] = [foldAscii(a), foldAscii(b)];
  return x < y ? -1 : x > y ? 1 : 0;
};

/**
 * The group's members as groupObject last read them, and the count of changes to them then (members_changed, which the
 * database moves on itself, by a trigger), in this object's memory.
 */
let membersKept = null;

/** The group as a Group: its owner, how many members it has, and (for the member asking) their role. */
export async function groupObject(db, site, group, member) {
  // Every member's every pull reads this, so what grows with the group is read only when it's changed: the members
  // are kept in memory until who's in changes (members_changed, one row to read: the database counts every change to
  // them itself, after the members list's record and with a move of address that has none), sorted here, not by
  // SQLite; those waiting are counted only for an admin, who's the only one told.
  const point = await db.prepare("SELECT n FROM members_changed WHERE id = 1").first();
  const known = point && membersKept?.n === Number(point.n) ? membersKept.results : null;
  const [owner, members, pinned, albums, waiting] = await db.batch([
    ownerQuery(db),
    known ? db.prepare("SELECT 1 WHERE 0") : db.prepare(`SELECT origin, name, identity FROM group_members WHERE ${memberSql()}`),
    pinnedQuery(db, group),
    db.prepare("SELECT id, title, author FROM group_albums ORDER BY created_at DESC LIMIT ?").bind(MAX_ALBUMS),
    ...(isAdmin(member) ? [db.prepare(`SELECT COUNT(*) AS n FROM group_members WHERE ${memberWaitingSql()}`)] : []),
  ]);
  if (known) members.results = known;
  else {
    members.results.sort((a, b) => byName(a.name, b.name));
    if (point) membersKept = { n: Number(point.n), results: members.results };
  }
  const o = owner.results[0];
  const closing = closingOf(group);
  return {
    type: "Group", id: groupId(site, group.id), name: group.name, summary: group.about || undefined, published: iso(group.created_at),
    "afterwrd:rules": group.rules || undefined,
    attributedTo: o ? { type: "Person", id: actorId(o.origin), name: o.name } : undefined,
    "afterwrd:members": members.results.length, "afterwrd:role": member.role,
    "afterwrd:waiting": waiting ? waiting.results[0].n : undefined,
    // @mentions: who's in it, with who they are, to mention, and who may use @here.
    "afterwrd:people": members.results.map((m) => ({ type: "Person", id: actorId(m.origin), name: m.name, ...(m.identity && { "afterwrd:person": m.identity }) })),
    // The labels members may put on posts here (public/static/labels.js), as its admins set them.
    "afterwrd:labels": groupLabels(group),
    "afterwrd:hereAnyone": Boolean(group.here_anyone), "afterwrd:mayHere": isAdmin(member) || Boolean(group.here_anyone),
    // Posts its admins have pinned to the top of its page, newest pin first: only those still here.
    "afterwrd:pinned": pinned.results.map((r) => String(r.id)),
    // Its albums, newest first, each with who started it (their posts name them: section 10.16), and how many photos
    // a post here may have.
    "afterwrd:albums": albums.results.map((a) => ({ id: String(a.id), name: String(a.title), "afterwrd:by": String(a.author) })),
    "afterwrd:maxPhotos": MAX_GROUP_PHOTOS,
    // Closed by its owner: when, and the `close` on its members list, which members' sites check.
    ...(closing && { "afterwrd:closedAt": iso(closing.at), "afterwrd:goesAt": iso(closing.goes), "afterwrd:close": group.closed_by ?? undefined }),
  };
}

/**
 * The group's pinned posts that are still here (deleted or removed ones drop out by themselves), in the order pinned:
 * newest pin first.
 */
export const pinnedQuery = (db, group) => db.prepare(`SELECT i.id FROM json_each(?) j JOIN items i ON i.id = j.value
  WHERE i.type = 'post' ORDER BY j.key`).bind(group.pinned);

// --- closed and gone --------------------------------------------------------------------------------------------------

// What an emptied group keeps, so a table added later goes with the rest unless it's put here: its settings (the closed
// mark, its own keys), its own identity and when its documents were first seen (still served: owner/wellknown.js), and
// the list of migrations its database has had (migrate.js), and files still to be deleted (photofiles.js).
const STAYS = new Set(["settings", "own_identity", "identity_seen", "d1_migrations", "unused_files"]);

/**
 * Empties a closed group, once its 30 days are up: its posts, photos, albums, likes, lists, members, links and reports,
 * and everything else but STAYS and its owner's identity (public, and its own doesn't read without it). The closed mark
 * stays, so it can't be claimed again, until its owner's site deletes its Worker.
 */
export async function empty(env) {
  const db = env.DB;
  if (await hasSetting(db, SETTING.groupClosed)) return;
  const [{ results: photos }, { results: tables }, own] = await Promise.all([
    db.prepare("SELECT hash, thumb_hash FROM media").all(),
    db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all(),
    ownIdentity(db),
  ]);
  // (Not SQLite's own tables, or the runtime's, whose names start with _.)
  const going = tables.map((t) => String(t.name)).filter((name) => !STAYS.has(name) && name !== "identities" && !/^(sqlite_|_)/.test(name));
  await db.batch([
    ...going.map((name) => db.prepare(`DELETE FROM "${name}"`)),
    db.prepare("DELETE FROM identities WHERE person IS NOT ?").bind(own ? groupOwnerOf(own.chain) : null),
    setSetting(db, SETTING.groupClosed, "1"),
  ]);
  await removeUnusedFiles(env, photos.flatMap((f) => [f.hash, f.thumb_hash]), { all: true });
}

/**
 * Whether this group has gone: emptied, or closed more than CLOSE_SECONDS ago (and so emptied now). Every request but a
 * ping and its identity asks first.
 */
export async function groupHasGone(env) {
  const db = env.DB;
  if (await hasSetting(db, SETTING.groupClosed)) return true;
  const group = await theGroup(db);
  const shut = closingOf(group);
  if (!shut || shut.goes > now()) return false;
  await empty(env);
  return true;
}
