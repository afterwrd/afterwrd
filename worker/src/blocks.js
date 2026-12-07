// Blocking (afterwrd 2, step 7c: docs/signed-conversations.md, "Blocking", decision 20, threat model T22): quiet, and
// by key, so it holds if they move site. A blocked person's notes, replies, mentions and @here are dropped here; their
// friend asks and introductions of them are dropped as if declined; on the owner's own posts their records aren't
// taken; their comments and group posts are folded away ("Hidden: someone you've blocked"); polls and events still count
// them (the count is what's signed), without naming them. They aren't told. Blocking a friend ends the friendship
// first (they're told it ended, as now, not why). It's the owner's own: blocking a member of a group they own hides them
// from the owner only (Remove is for the group).
//   POST /_admin/blocks                    form: person, name, back: block someone
//   POST /_admin/blocks/<person>/unblock   form: back
import { removeFriend } from "./connect.js";
import { personList, shownName } from "./peoplelists.js";
import { now } from "./util.js";

const blocks = personList("blocks");
export const isBlocked = blocks.has;
export const blockedAmong = blocks.among;
export const blockedList = blocks.all;

/** The owner's block and unblock. */
export const handleBlocks = (request, env, url) => blocks.handle(request, env, url, async ({ person, form }) => {
  // A friend: the friendship ends first (they're told it ended, not why), under the name the owner knew them by. Someone
  // asking: their request goes, with nothing said (they see it waiting, as if declined).
  const friend = await env.DB.prepare("SELECT id, name, origin, approved_at FROM connections WHERE identity = ?").bind(person).first();
  const name = shownName(friend, form);
  if (friend?.approved_at) await removeFriend(env, url.origin, Number(friend.id)).catch(() => null);
  else if (friend) {
    await env.DB.batch([
      env.DB.prepare("DELETE FROM connections WHERE id = ?").bind(Number(friend.id)),
      env.DB.prepare("INSERT OR REPLACE INTO declined_asks (origin, declined_at) VALUES (?, ?)").bind(String(friend.origin), now()),
    ]);
  }
  await env.DB.prepare("INSERT OR REPLACE INTO blocks (person, name, created_at) VALUES (?, ?, ?)").bind(person, name, now()).run();
  return friend?.approved_at ? "/friend" : null;
});
