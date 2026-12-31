// A table of routes over named functions, for a part of the site that answers several addresses: which are answered, and by
// what, is read in one place, and each answer is a function of its own. Friends' and groups' sides of signed posts
// (hostroutes.js says how) and the owner's connections (connect.js) are answered from one.
import { json } from "./util.js";

/**
 * A route table: [method, path (exact) or a RegExp (its match is passed on), answer], tried in order.
 * @template C
 * @typedef {[string, string | RegExp, (ctx: C, match: any) => Promise<Response> | Response][]} Routes
 */

/**
 * The answer to a request from `table`, or `notFound` (a 404, as JSON unless it says otherwise).
 * @template C
 * @param {Routes<C>} table @param {Request} request @param {URL} url @param {C} ctx @param {() => Response} [notFound]
 * @returns {Promise<Response>}
 */
export async function answerFrom(table, request, url, ctx, notFound = () => json({ error: "Not found." }, 404)) {
  for (const [method, path, answer] of table) {
    if (method !== request.method) continue;
    const match = typeof path === "string" ? path === url.pathname : path.exec(url.pathname);
    if (match) return answer(ctx, match);
  }
  return notFound();
}
