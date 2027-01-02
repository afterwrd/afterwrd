// Answering signed calls: who's calling (docs/signed-conversations.md). The receiver works that out from the caller's
// identity, fetched from the caller's own address (/.well-known/afterwrd). There are three ways to ask, by who may call:
// a friend's site (friendCalling), any site with a reason to (siteCalling), and one whose identity is known here already
// (knownCalling). None says anything to a caller it can't confirm that a stranger wouldn't be told. Making calls is
// calls.js's; the signature itself, signedcalls.js's.
import { decode } from "../../public/static/signed.js";
import { checkCall } from "./signedcalls.js";
import { identityState } from "./identities.js";
import { hostingKeyFor, knownHostingKey, movingHostingKey } from "./callerkeys.js";
import { readBytesLimited } from "./sites.js";
import { admit } from "../base/allowances.js";
import { ownMove, ownerName } from "../owner/owner.js";
import { switchConnection } from "../friends/newaddress.js";

/**
 * The friend whose site is at `from`, as this site has them: { connection }, null if there isn't one, or { moving } if
 * it's too early to say, which their site takes as "ask again later", not as having been removed.
 * @param {Env} env @param {string} from
 * @returns {Promise<{ connection: Row<"connections"> | null, moving?: undefined } | { connection?: undefined, moving: true, person?: string }>}
 */
async function connectionFrom(env, from) {
  const row = async (sql, ...values) => /** @type {Row<"connections"> | null} */ (/** @type {unknown} */ (await env.DB.prepare(sql).bind(...values).first()));
  if (from) {
    const there = await row("SELECT * FROM connections WHERE origin = ? AND connected_at IS NOT NULL", from);
    if (there) return { connection: there };
    // A friend calling from the address their identity says they're moving to (identities.js keeps it): once that's in
    // effect here (7 days after this site heard), they're called there, and this call counts; before, not yet.
    const moving = await row(`SELECT c.* FROM connections c JOIN identities i ON i.person = c.identity
      WHERE i.moving_to = ? AND c.connected_at IS NOT NULL`, from);
    if (moving) {
      const state = await identityState(env, String(moving.identity));
      return state && !state.problem && state.current.origin === from ? { connection: moving } : { moving: true, person: String(moving.identity) };
    }
  }
  // A site someone is moving to, before their posts and friends have come (movein.js): not yet, rather than "no".
  return await row("SELECT 1 FROM move_in WHERE id = 1") ? { moving: true } : { connection: null };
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
  const found = await connectionFrom(env, from);
  const { connection, moving } = found;
  const mover = "person" in found ? found.person : null;
  // Only a friend's own site is told it's early: to anyone else, naming that address says nothing about who's a friend.
  if (moving && mover && !(await checkCall({ method: request.method, url: request.url, headers: request.headers, body },
    { ownOrigin: url.origin, hostingKeyOf: (person, site) => (person === mover ? movingHostingKey(env, person, site) : null) }))) return notConnected();
  if (moving) return Response.json({ error: "Not moved here yet.", moving: true }, { status: 409 });
  if (!connection) return notConnected();
  const caller = await checkCall({ method: request.method, url: request.url, headers: request.headers, body },
    { ownOrigin: url.origin, hostingKeyOf: (person, site, options) => (connection.identity && connection.identity !== person ? null : hostingKeyFor(env, person, site, options)) });
  if (!caller) return notConnected();
  if (connection.origin !== from) await switchConnection(env, connection, from);
  if (!connection.identity) {
    await env.DB.prepare("UPDATE connections SET identity = ? WHERE id = ? AND identity IS NULL").bind(caller.person, connection.id).run();
    connection.identity = caller.person;
  }
  if (!waiting && (await env.DB.prepare("SELECT 1 FROM blocks WHERE person = ?").bind(caller.person).first())) return notConnected();
  if (!connection.approved_at && !waiting) {
    return Response.json({ error: `Waiting for ${await ownerName(env.DB)} to approve the connection.` }, { status: 403 });
  }
  await admit(env, caller.person); // within their allowance here today, or refused (allowances.js)
  return { connection, person: caller.person };
}

/**
 * Who's calling, from a site that isn't a friend yet (asking to be friends: connect.js): {person, from}, the identity
 * whose hosting key signed the call, and whose identity names the calling address; null if it isn't signed so. This
 * fetches the caller's identity from their address, so call it only once the call has earned that (an invite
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

/** A call's body as bytes, read once; null if it's bigger than `limit`. */
export async function bodyBytes(request, limit = 64 * 1024) {
  if (Number(request.headers.get("Content-Length") ?? 0) > limit) return null;
  // Read only as far as the limit, whether or not the request said how long it is (security review 2026-11 L14).
  const bytes = await readBytesLimited(request, limit).catch((error) => (error?.tooBig ? null : new Uint8Array()));
  return bytes && bytes.length <= limit ? bytes : null;
}

/** JSON from a call's body (bytes); {} if it isn't an object. */
export function bodyJson(bytes) {
  const data = decode(bytes ?? new Uint8Array());
  return data && typeof data === "object" && !Array.isArray(data) ? data : {};
}
