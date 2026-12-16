// Muting (docs/safety-plan.md 3.2): quiet, local, and by key, as blocking is (blocks.js), but lighter. A muted friend's
// posts are left off Home; a muted member's posts in a group fold to one line, with a way to see each. Nothing else
// changes: you stay friends (or both in the group), their own page shows everything, their comments show as ever,
// and anything addressed to you (mentions, invitations, replies) still comes. They aren't told.
//   POST /_admin/mutes                    form: person, name, back: mute someone
//   POST /_admin/mutes/<person>/unmute    form: back
import { personList, shownName } from "./peoplelists.js";
import { friendSql } from "../copies/predicates.js";
import { now } from "../base/util.js";

const mutes = personList("mutes");
export const isMuted = mutes.has;
export const mutedAmong = mutes.among;
export const mutedList = mutes.all;

/** The owner's mute and unmute. */
export const handleMutes = (request, env, url) => mutes.handle(request, env, url, async ({ person, form }) => {
  // A friend by the name the owner knows them by; anyone else (a member of a group) by the name the page showed.
  const friend = await env.DB.prepare(`SELECT name FROM connections WHERE identity = ? AND ${friendSql()}`).bind(person).first();
  await env.DB.prepare("INSERT OR IGNORE INTO mutes (person, name, created_at) VALUES (?, ?, ?)").bind(person, shownName(friend, form), now()).run();
  return null;
});
