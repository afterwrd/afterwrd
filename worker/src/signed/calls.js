// Making signed calls to other sites (docs/signed-conversations.md): friends' sites and groups'. Every call one site makes
// to another about its owner (making friends, posts, checks, the shared Facebook archive) is signed with the calling
// site's hosting key (signedcalls.js): no passwords are handed over or kept. Answering one is caller.js's. Each friend is
// tied to their identity when the friendship is made (connect.js), or the first time it's needed (friendPerson).
import { signCall } from "./signedcalls.js";
import { fetchIdentity } from "./identities.js";
import { callError, fetchAnswer } from "./sites.js";
import { ownHost } from "../owner/owner.js";

/**
 * The identity a friend's site signs for, tied to them here the first time it's needed: their site's own
 * /.well-known/afterwrd, checked to name their address. null if it can't be had (their site is older, or away).
 */
export async function friendPerson(env, connection) {
  if (connection.identity) return String(connection.identity);
  const identity = await fetchIdentity(env, String(connection.origin)).catch(() => null);
  if (!identity) return null;
  await env.DB.prepare("UPDATE connections SET identity = ? WHERE id = ? AND identity IS NULL").bind(identity.id, connection.id).run();
  return identity.id;
}

/**
 * Calls another site, signed by this one (`from`: this site's address). Returns what it answered (JSON), or throws
 * an Error fit to show the owner, with `status`: what their site answered (0: couldn't reach it), as sites.js
 * fetchAnswer reads it. Callers ask what the error says with `isDuplicate`, `isBehind` and `busyUntil`/`busyText`.
 * @param {Env} env
 * @param {string} from
 * @param {string} origin
 * @param {string} path
 * @param {{ body?: object | null, timeout?: number, maxReply?: number }} [options]
 * @returns {Promise<Record<string, any>>}
 */
export async function callFriend(env, from, origin, path, { body = null, timeout, maxReply } = {}) {
  const me = await ownHost(env);
  if (!me) throw callError("Set up signing first, in Your devices.", 0);
  const text = body === null ? null : JSON.stringify(body);
  const method = body === null ? "GET" : "POST";
  const headers = await signCall({ method, url: origin + path, body: text, person: me.person, from, privateKey: me.privateKey });
  return fetchAnswer(origin, path, { method, body: text, timeout, maxReply,
    headers: { ...headers, ...(text !== null && { "Content-Type": "application/json" }) } });
}

/** When a site that refused a call (callFriend's error) says to try again, if it said this site had had its allowance. */
export const busyUntil = (error) => (error?.status === 429 && Number.isSafeInteger(error.retry) ? error.retry : null);

/** What to tell the owner when `who`'s site refused a call: that it has had a lot from this site today (busyUntil), else its own words. */
export const busyText = (who, error) => (busyUntil(error) ? `${who}'s site has had a lot of requests from you today. Try tomorrow.` : error.message);

/**
 * Whether a site refused a record because it already has it (409, "duplicate": the one answer whose words callers may
 * read, PROTOCOL.md 2.5): a record sent again, which counts as taken.
 */
export const isDuplicate = (error) => error?.status === 409 && error.message === "duplicate";

/**
 * Whether a call's error is a site on an older afterwrd, asked for a route it hasn't got yet: the "Not found." an unknown
 * path gets, or a 404 with nothing of its own to say (`bare`: a plain "Not found", not JSON). A 404 with words of its own
 * is about a thing that isn't there ("That post isn't here any more."), not a route. PROTOCOL.md 2.5 gives both the same
 * status, so, like `isDuplicate`, this reads what the site said.
 */
export const isBehind = (error) => error?.status === 404 && (error.bare === true || error.message === "Not found.");
