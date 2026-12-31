// This site's owner's identity, public at /.well-known/afterwrd (docs/signed-conversations.md, section 1): every
// identity document, and nothing else (keys, the site's address, a recovery key: no name or picture), so anyone can
// check something the owner signed, wherever they met it. A group's site gives its owner's identity beside its own.
// Friends get the owner's signed profile (their name) with their posts (friendhost.js) and when making friends
// (connect.js), never on its own.
import { ownWire } from "./owner.js";
import { parseChain, readChain, seenTimes } from "../signed/identities.js";
import { groupOwnerOf } from "../signed/identitychain.js";
import { json, now } from "../base/util.js";

/** GET /.well-known/afterwrd; null for anything else. */
export async function handleIdentity(request, env, url) {
  if (request.method !== "GET") return null;
  if (url.pathname === "/.well-known/afterwrd") {
    const own = await ownWire(env.DB);
    if (!own) return json({ error: "Not found." }, 404);
    // A group's site gives its owner's identity too, which a reader needs to check the group's.
    const chain = own.chain;
    const decoded = parseChain(chain);
    const ownerId = groupOwnerOf(decoded);
    const owner = ownerId && (await env.DB.prepare("SELECT chain FROM identities WHERE person = ?").bind(ownerId).first());
    // How many of its documents have been decided here (all but a change still waiting): other sites wait for this
    // site to say a change has taken effect before it does there (confirmFrom; security review 2026-11 M1).
    const state = decoded && (await readChain(env.DB, decoded, await seenTimes(env.DB, decoded), now(), { own: true }));
    const settled = state && !state.problem ? decoded.length - (state.pending ? 1 : 0) : 0;
    const response = json({ v: 2, chain, settled, ...(owner && { owner: JSON.parse(String(owner.chain)) }) });
    response.headers.set("Cache-Control", "public, max-age=60");
    response.headers.set("Access-Control-Allow-Origin", "*");
    return response;
  }
  return null;
}
