// The host's side of signed posts as a person's site and a group's both answer it (friends/friendhost.js,
// groupsite/groupposts.js): each is a table of routes over named route functions, given who's calling once their site's
// signature and standing have checked. Who may call, and what they may see, stays each side's own: a friend is checked
// by calls.js friendCalling and sees only what's for them (friendhost.js mayCallerSee); a group's member by
// groupmembers.js signedMember, and sees all of it. What's the same is here.
import { delegationsFor, entryRecords, peopleFor } from "./listhost.js";
import { answerCheck } from "../friends/sentchecks.js";
import { json } from "../base/util.js";

/**
 * Who's calling a host's /_p/ routes, once checked: `person` (their identity), `id` (their connection here, or their
 * row in the group's members), `name`, and `mayRead(item)`: whether they may see that post or photo here.
 * @typedef {{ person: string, id: number, name: string, mayRead: (item: string) => Promise<boolean> }} Caller
 */

/**
 * A route table: [method, path (exact) or a RegExp (its match is passed on), answer], tried in order.
 * @template C
 * @typedef {[string, string | RegExp, (ctx: C, match: RegExpExecArray | null) => Promise<Response>][]} Routes
 */

/**
 * The answer to a request from `table`, or a 404.
 * @template C
 * @param {Routes<C>} table @param {Request} request @param {URL} url @param {C} ctx
 */
export function answerFrom(table, request, url, ctx) {
  for (const [method, path, answer] of table) {
    if (method !== request.method) continue;
    if (typeof path === "string" ? path === url.pathname : path.test(url.pathname)) {
      return answer(ctx, typeof path === "string" ? null : path.exec(url.pathname));
    }
  }
  return Promise.resolve(json({ error: "Not found." }, 404));
}

/**
 * A post's (or photo's, or one date's) list as a reader is sent it (GET /_p/items/<id>; listhost.js readList's answer):
 * its entries, signed head and checkpoint, whether its comments are turned off (`item`: the post or photo, for one),
 * and the delegations, identity chains and signed names of everyone in it, so a reader can check comments from people
 * it doesn't know. `keys` and `people`: more to send with them (a group's admins' roles); `more`: more fields.
 * @param {D1Database} db
 * @param {any} list
 * @param {{ item?: string | null, keys?: string[], people?: string[], more?: Record<string, any> }} [options]
 */
export async function listAnswer(db, list, { item = null, keys = [], people = [], more = {} } = {}) {
  if (list.deleted) return json({ error: "Deleted.", deleted: true }, 410);
  const records = entryRecords(list.entries);
  // Comments turned off (items.js, listhost.js): said, so a reader's site shows it rather than a comment box.
  const off = item && (await db.prepare("SELECT 1 FROM items WHERE id = ? AND comments_off_at IS NOT NULL").bind(item).first());
  return json({ v: 2, owner: list.owner, entries: list.entries, signedHead: list.signedHead, checkpoint: list.checkpoint ?? null, ...more,
    ...(off && { commentsOff: true }),
    delegations: await delegationsFor(db, [...records.map((r) => r.key), ...keys]),
    people: await peopleFor(db, [...new Set([...records.map((r) => r.author), ...people])]) });
}

/**
 * POST /_p/records/check: what became of the caller's records here (sentchecks.js answerCheck), as far as they may see.
 * `rolesOf`: in a group, what shows those who removed something are admins.
 * @param {Env} env @param {Caller} caller @param {any} body
 * @param {{ host: string, rolesOf?: (people: string[]) => Promise<Record<string, any>> }} where
 */
export async function checkRecords(env, caller, body, { host, rolesOf }) {
  const answer = await answerCheck(env, caller.person, body, { host, mayRead: caller.mayRead, ...(rolesOf && { rolesOf }) });
  return json(answer, answer.status ?? 200);
}
