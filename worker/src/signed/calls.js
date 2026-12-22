// Signed calls between sites (docs/signed-conversations.md). Every call one site makes to another about its
// owner (making friends, posts, checks, the shared Facebook archive) is signed with the calling site's hosting key
// (signedcalls.js), and the receiver works out who's calling from the caller's identity, fetched from the caller's own
// address (/.well-known/afterwrd): no passwords are handed over or kept. Each friend is tied to their identity when the
// friendship is made (connect.js), or the first time it's needed (friendPerson).
import { checkCall, signCall } from "./signedcalls.js";
import { fetchIdentity, identityState } from "./identities.js";
import { hostingKeyFor, knownHostingKey } from "./callerkeys.js";
import { callError, fetchAnswer, readBytesLimited } from "./sites.js";
import { admit } from "../base/allowances.js";
import { ownHost, ownMove, ownerName } from "../owner/owner.js";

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

/**
 * Who's calling, if it's a friend's site making a signed call: {connection, person}; otherwise a Response refusing.
 * The calling site's address is checked to be a friend's first, so a stranger can't make this site fetch anything,
 * and a stranger, an unsigned call and a call signed by anyone but that friend all get the same answer (401), so
 * nobody can find out from here who the owner is friends with or has been asked by. A friend the owner hasn't
 * approved yet gets 403, unless `waiting` (they may still withdraw). `body` is the call's body as received (bytes).
 * @param {Request} request
 * @param {Env} env
 * @param {URL} url
 * @param {Uint8Array | null} [body]
 * @param {{ waiting?: boolean }} [options]
 * @returns {Promise<{ connection: Row<"connections">, person: string } | Response>}
 */
export async function friendCalling(request, env, url, body = null, { waiting = false } = {}) {
  const notConnected = () => Response.json({ error: "Not connected." }, { status: 401 });
  // The owner has moved: this site only says where (410), and friends' sites switch to there (switchConnection).
  const gone = await ownMove(env.DB, url.origin);
  if (gone?.done) return Response.json({ error: "Moved.", moved: gone.to }, { status: 410 });
  const from = request.headers.get("Afterwrd-From") ?? "";
  let connection = from && (await env.DB.prepare("SELECT * FROM connections WHERE origin = ? AND connected_at IS NOT NULL")
    .bind(from).first());
  // A friend calling from the address their identity says they're moving to (identities.js keeps it): once that's in
  // effect here (7 days after this site heard), they're called there, and this call counts; before, "not yet" (409),
  // which their site takes as "ask again later", not as having been removed.
  if (!connection && from) {
    const moving = await env.DB.prepare(`SELECT c.* FROM connections c JOIN identities i ON i.person = c.identity
      WHERE i.moving_to = ? AND c.connected_at IS NOT NULL`).bind(from).first();
    if (moving) {
      const state = await identityState(env, String(moving.identity));
      if (!state || state.problem || state.current.origin !== from) {
        return Response.json({ error: "Not moved here yet.", moving: true }, { status: 409 });
      }
      connection = moving;
    }
  }
  // A site someone is moving to, before their posts and friends have come (movein.js): not yet, rather than "no".
  if (!connection && (await env.DB.prepare("SELECT 1 FROM move_in WHERE id = 1").first())) {
    return Response.json({ error: "Not moved here yet.", moving: true }, { status: 409 });
  }
  if (!connection) return notConnected();
  const caller = await checkCall({ method: request.method, url: request.url, headers: request.headers, body },
    { ownOrigin: url.origin, hostingKeyOf: (person, site, options) => (connection.identity && connection.identity !== person ? null : hostingKeyFor(env, person, site, options)) });
  if (!caller) return notConnected();
  if (connection.origin !== from) await switchConnection(env, /** @type {Row<"connections">} */ (/** @type {unknown} */ (connection)), from);
  if (!connection.identity) {
    await env.DB.prepare("UPDATE connections SET identity = ? WHERE id = ? AND identity IS NULL").bind(caller.person, connection.id).run();
    connection.identity = caller.person;
  }
  if (!connection.approved_at && !waiting) {
    return Response.json({ error: `Waiting for ${await ownerName(env.DB)} to approve the connection.` }, { status: 403 });
  }
  await admit(env, caller.person); // within their allowance here today, or refused (allowances.js)
  return { connection: /** @type {Row<"connections">} */ (/** @type {unknown} */ (connection)), person: caller.person };
}

/**
 * A friend whose identity has moved to `to` (in effect here: the caller checks), called there from now on. What this
 * site kept from their old site (copies of their posts, with links to its files) goes, and is asked for again at the
 * new address. Not if another friend is already at that address (their new site asked to be friends separately): then
 * both stay, for the owner to sort out. Returns whether it switched.
 * @param {Env} env @param {Row<"connections">} connection @param {string} to
 */
export async function switchConnection(env, connection, to) {
  const taken = await env.DB.prepare("SELECT 1 FROM connections WHERE origin = ? AND id != ?").bind(to, connection.id).first();
  if (taken) return false;
  await env.DB.batch([
    env.DB.prepare(`UPDATE connections SET origin = ?, items_since = NULL, items_checked_at = NULL, avatar_url = NULL, avatar_exp = NULL,
      missing_since = NULL, said_no = 0 WHERE id = ?`).bind(to, connection.id),
    env.DB.prepare("DELETE FROM copies WHERE connection_id = ?").bind(connection.id),
    env.DB.prepare("UPDATE identities SET origin = ? WHERE person = ?").bind(to, connection.identity),
  ]);
  Object.assign(connection, { origin: to, items_since: null, items_checked_at: null, avatar_url: null, avatar_exp: null, missing_since: null, said_no: 0 });
  return true;
}

/**
 * Who's calling, from a site that isn't a friend yet (asking to be friends: connect.js): {person, from}, the identity
 * whose hosting key signed the call, and whose identity names the calling address; null if it isn't signed so. This
 * fetches the caller's identity from their address, so call it only once the call has earned that (a friend link
 * that works, or a reason to ask).
 * @param {Request} request
 * @param {Env} env
 * @param {URL} url
 * @param {Uint8Array | null} body
 */
export async function siteCalling(request, env, url, body, { learnLater = false } = {}) {
  const caller = await checkCall({ method: request.method, url: request.url, headers: request.headers, body },
    { ownOrigin: url.origin, hostingKeyOf: (person, site, options) => hostingKeyFor(env, person, site, { ...options, learnLater }) });
  if (caller) await admit(env, caller.person); // within their allowance here today, or refused (allowances.js)
  return caller;
}

/**
 * siteCalling, for a caller whose identity this site knows already: nothing is fetched to check it, so the call can't
 * make this site reach out to anywhere, or say by how long it takes whom this site knows. null if it doesn't check.
 */
export async function knownCalling(request, env, url, body) {
  const caller = await checkCall({ method: request.method, url: request.url, headers: request.headers, body },
    { ownOrigin: url.origin, hostingKeyOf: (person, site, options) => (options?.again ? null : knownHostingKey(env, person, site)) });
  if (caller) await admit(env, caller.person);
  return caller;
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

/** A call's body as bytes, read once; null if it's bigger than `limit`. */
export async function bodyBytes(request, limit = 64 * 1024) {
  if (Number(request.headers.get("Content-Length") ?? 0) > limit) return null;
  // Read only as far as the limit, whether or not the request said how long it is (security review 2026-11 L14).
  const bytes = await readBytesLimited(request, limit).catch((error) => (error?.tooBig ? null : new Uint8Array()));
  return bytes && bytes.length <= limit ? bytes : null;
}

/** JSON from a call's body (bytes); {} if it isn't an object. */
export function bodyJson(bytes) {
  try {
    const data = JSON.parse(new TextDecoder().decode(bytes ?? new Uint8Array()));
    return data && typeof data === "object" && !Array.isArray(data) ? data : {};
  } catch { return {}; }
}
