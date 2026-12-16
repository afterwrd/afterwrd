// Which calls under /_p/ other sites may make: one table for a person's site, one for a group's own Worker (app.js
// asks the right one). PROTOCOL.md's "Appendix: every call" is the same list, with who may make each call. A call
// added to the protocol is a row here; anything under /_p/ not in a table isn't answered (app.js: a plain 404, never
// the sign-in page). Who may call is checked by each handler, not here: this only says where a call goes.
import { handleFriendCalls, SHARED } from "./friends/friendcalls.js";
import { handleFriendItems } from "./friends/friendhost.js";
import { handleGroupItems } from "./groupsite/groupposts.js";
import { answerNewSite } from "./move/movein.js";
import { receiveNotes } from "./copies/notes.js";
import { receiveReceipt } from "./copies/receipts.js";
import { handleReportCheck } from "./groupsite/reports.js";

/** @typedef {(request: Request, env: any, url: URL, work: any) => Promise<Response>} Answer */
/**
 * A call: its method (any, if not given: the handler tells them apart), its path (exactly; one ending in "/" is
 * everything under it; or a pattern), and what answers it. `cloudflareOnly`: a friends' check call, which a
 * self-hosted site hasn't got at all (hosting.js; app.js answers it as if it didn't exist).
 * @typedef {{ method?: string, path: string | RegExp, cloudflareOnly?: boolean, answer: Answer }} Call
 */

/** The posts and records calls, which a person's site and a group answer alike (friendhost.js, groupposts.js). */
const ITEMS = ["/_p/items", "/_p/items/", "/_p/records", "/_p/records/check", "/_p/report", "/_p/like"];

/** @type {Call[]} */
export const SITE_CALLS = [
  // What became of reports, asked by their secret ids alone (reports.js): unsigned, so asking doesn't say who reported.
  { path: "/_p/reports/check", answer: handleReportCheck },
  // Moved away: the new site asking what this one holds, to check the download it was given (movein.js).
  { path: "/_p/moved", answer: answerNewSite },
  // Friends' sites asking about the owner's signed posts, and passing on their owners' comments (friendhost.js).
  ...ITEMS.map((path) => ({ path, answer: handleFriendItems })),
  // Notes from friends and groups, and mentions in comments on others' sites (notes.js, receipts.js).
  { method: "POST", path: "/_p/notes", answer: receiveNotes },
  { method: "POST", path: "/_p/mention", answer: receiveReceipt },
  // The rest (friendcalls.js): removing, introductions, which version, friends' checks, and the Facebook archive.
  { method: "POST", path: "/_p/disconnect", answer: handleFriendCalls },
  { method: "POST", path: "/_p/introduce", answer: handleFriendCalls },
  { method: "POST", path: "/_p/ask-through", answer: handleFriendCalls },
  { method: "POST", path: "/_p/version", answer: handleFriendCalls },
  { method: "POST", path: "/_p/check-token", cloudflareOnly: true, answer: handleFriendCalls },
  { method: "POST", path: "/_p/check-soon", cloudflareOnly: true, answer: handleFriendCalls },
  { method: "POST", path: "/_p/check-failed", cloudflareOnly: true, answer: handleFriendCalls },
  { method: "POST", path: "/_p/checked", cloudflareOnly: true, answer: handleFriendCalls },
  { method: "GET", path: SHARED, answer: handleFriendCalls },
];

/** @type {Call[]} */
export const GROUP_CALLS = [
  // What became of reports, unsigned, as on a person's site (reports.js).
  { path: "/_p/reports/check", answer: handleReportCheck },
  // Its posts, as signed items, to members' signed calls, and what members may know of each other (groupposts.js).
  ...[...ITEMS, "/_p/people"].map((path) => ({ path, answer: handleGroupItems })),
];

/** @param {Call} call @param {string} pathname */
const at = (call, pathname) => (typeof call.path !== "string" ? call.path.test(pathname)
  : call.path.endsWith("/") ? pathname.startsWith(call.path) : pathname === call.path);

/**
 * The call in `calls` that `method` `pathname` is, or undefined.
 * @param {Call[]} calls @param {string} method @param {string} pathname
 */
export const callFor = (calls, method, pathname) => calls.find((call) => (!call.method || call.method === method) && at(call, pathname));

/** Whether `pathname` is a friends' check call (by any method), which a self-hosted site hasn't got. */
export const cloudflareOnlyCall = (/** @type {string} */ pathname) => SITE_CALLS.some((call) => call.cloudflareOnly && at(call, pathname));
