// A group's identity (docs/signed-conversations.md). A group has no devices of its own:
// its identity is owned by the person who made it (identitychain.js), whose passkey signs its first document once its site
// is set up, and any change to it later. From then on, its site has an identity like a person's site: it publishes it
// (/.well-known/afterwrd, with its owner's beside it), and signs what it does as host with its hosting key.
//
// The owner's site, once the group's Worker is claimed (groupsites.js, membership.js):
//   POST /_groups/<id>/identity/start    -> {nonce, doc, allow}: the group's first identity document (its address, its
//                                         hosting key, and the owner), for one of the owner's passkeys here to sign
//   POST /_groups/<id>/identity/finish   {doc, response}: sent on to the group's site, and kept here as the group's
// The group's site, once, from its owner's site only (a signed call from the site that claimed it):
//   POST /_group/identity                {chain, owner}: its first identity document, signed, and its owner's identity
//
// A new key for the group's site (security review 2026-12 A1): anyone who could once read the group's storage (someone
// in its owner's Cloudflare account) may have kept a copy of its hosting key, and could act as the group with it. As
// for a person's site (keyroutes.js "hosting"), the group's site makes a new key, keeps it beside the one in use, and names
// it in its next identity document, which the owner's passkey signs. It takes effect after 7 days.
// The owner's site:
//   POST /_groups/<id>/key/start         -> {nonce, doc, allow}: the group's next document, from the group's site
//   POST /_groups/<id>/key/finish        {doc, response}: sent on to the group's site -> {effectiveAt}
// The group's site, from its owner only (groups.js, a member's signed call):
//   POST /_group/admin/key/start         -> {doc}
//   POST /_group/admin/key/finish        {doc, passkey, owner}: the document, the owner's passkey's proof, and the
//                                        owner's identity as their site has it now -> {effectiveAt}
import { learnIdentity, parseChain } from "../signed/identities.js";
import { parseIdentity, readIdentity } from "../signed/identitychain.js";
import { appendDocument, proofFrom } from "../owner/ownchain.js";
import { hostingKey, newHostingKey } from "../owner/hostingkey.js";
import { readChallenge, spendChallenge, withChallenge } from "../owner/challenge.js";
import { callSite } from "../signed/sites.js";
import { callFriend } from "../signed/calls.js";
import { bodyBytes, bodyJson, siteCalling } from "../signed/caller.js";
import { b64url, encode, fingerprintOf, fromB64url } from "../../public/static/signed.js";
import { json, now, randomToken, readJson } from "../base/util.js";
import { ownIdentity, signingSetUp } from "../owner/owner.js";
import { GROUP_TIMEOUT } from "../copies/sources.js";

const stored = (chain) => chain.map(({ bytes, sig }) => ({ bytes: b64url(bytes), sig }));

// --- the owner's site -------------------------------------------------------------------------------------------------

/** POST /_groups/<id>/identity/(start|finish), for `group` (a row of `groups` here): the owner's only. */
export async function handleGroupIdentity(request, env, url, group, action) {
  const body = await readJson(request);
  if (group.role !== "owner") return json({ error: "Only the group's owner can do that." }, 403);
  if (action === "/key/start" || action === "/key/finish") return newGroupKey(request, env, url, group, action, body);
  if (group.identity) return json({ error: "This group's identity is already set up." }, 409);
  const own = await ownIdentity(env.DB);
  if (!own) return json({ error: "Set up signing first, in Your devices." }, 409);
  if (action === "/identity/start") {
    let ping;
    try { ping = await callSite(String(group.origin), "/_group/ping"); } catch (error) { return json({ error: `Couldn't reach the group's site: ${error.message}` }, 502); }
    if (typeof ping?.hosting !== "string") return json({ error: "The group's site sent something unexpected." }, 502);
    const doc = encode({ v: 2, kind: "identity", seq: 0, prev: null, origin: String(group.origin), passkeys: [], hosting: ping.hosting, owner: own.person });
    // Only passkeys that work here (they're tied to an address) and sign for the owner now.
    const allow = own.state.current.passkeys.filter((p) => p.origin === url.origin).map((p) => p.id);
    if (!allow.length) return json({ error: "No passkey here signs for you yet. Let one from Your devices." }, 409);
    const nonce = randomToken();
    return withChallenge(env, "group-identity", nonce, json({ nonce, doc: b64url(doc), allow }));
  }
  if (action === "/identity/finish") {
    const nonce = await readChallenge(request, env, "group-identity");
    const bytes = typeof body.doc === "string" ? fromB64url(body.doc) : null;
    const doc = bytes && parseIdentity(bytes);
    if (!nonce || !doc || doc.owner !== own.person || doc.origin !== group.origin || doc.seq !== 0) return json({ error: "That didn't work. Try again." }, 400);
    const proof = proofFrom(body.response, nonce, [await fingerprintOf("identity", bytes)]);
    const chain = [{ bytes, sig: { passkey: proof } }];
    const state = await readIdentity(chain, () => now(), now(), { owner: own.state });
    if (!state || state.problem || !(await spendChallenge(env, nonce))) return json({ error: "Your passkey's signature didn't check. Try again." }, 400);
    try {
      await callFriend(env, url.origin, String(group.origin), "/_group/identity", { body: { chain: stored(chain), owner: stored(own.chain) }, timeout: GROUP_TIMEOUT });
    } catch (error) { return json({ error: `The group's site didn't take it: ${error.message}` }, 400); }
    // Known here as any identity is (identities.js), and the group tied to it.
    await learnIdentity(env, chain, { owner: own.chain });
    await env.DB.prepare("UPDATE groups SET identity = ? WHERE id = ?").bind(state.id, group.id).run();
    return json({ ok: true, person: state.id });
  }
  return json({ error: "Not found." }, 404);
}

/** POST /_groups/<id>/key/(start|finish), the owner's: a new key for the group's site, signed by their passkey here. */
async function newGroupKey(request, env, url, group, action, body) {
  const own = await ownIdentity(env.DB);
  if (!own) return json({ error: "Set up signing first, in Your devices." }, 409);
  if (!group.identity) return json({ error: "This group's identity isn't set up yet." }, 409);
  const ask = (path, sent) => callFriend(env, url.origin, String(group.origin), path, { body: sent, timeout: GROUP_TIMEOUT });
  /** The group's document, if it's one its owner here would sign: theirs, at its address, a new key and nothing else. */
  const fits = (bytes) => {
    const doc = bytes && parseIdentity(bytes);
    return doc && doc.owner === own.person && doc.origin === group.origin && doc.seq > 0 && !doc.closed && !doc.cancels ? doc : null;
  };
  if (action === "/key/start") {
    let reply;
    try { reply = await ask("/_group/admin/key/start", {}); } catch (error) { return json({ error: error.message }, 409); }
    const bytes = typeof reply?.doc === "string" ? fromB64url(reply.doc) : null;
    if (!fits(bytes)) return json({ error: "The group's site didn't answer as it should." }, 502);
    const allow = own.state.current.passkeys.filter((p) => p.origin === url.origin).map((p) => p.id);
    if (!allow.length) return json({ error: "No passkey here signs for you yet. Let one from Your devices." }, 409);
    const nonce = randomToken();
    return withChallenge(env, "group-key", nonce, json({ nonce, doc: b64url(bytes), allow }));
  }
  const nonce = await readChallenge(request, env, "group-key");
  const bytes = typeof body.doc === "string" ? fromB64url(body.doc) : null;
  if (!nonce || !fits(bytes)) return json({ error: "That didn't work. Try again." }, 400);
  const passkey = proofFrom(body.response, nonce, [await fingerprintOf("identity", bytes)]);
  if (!(await spendChallenge(env, nonce))) return json({ error: "That didn't work. Try again." }, 400);
  try {
    const done = await ask("/_group/admin/key/finish", { doc: b64url(bytes), passkey, owner: stored(own.chain) });
    return json({ ok: true, effectiveAt: Number(done?.effectiveAt) || null });
  } catch (error) { return json({ error: `The group's site didn't take it: ${error.message}` }, 400); }
}

// --- the group's site ---------------------------------------------------------------------------------------------------

const day = (seconds) => new Date(seconds * 1000).toUTCString().slice(0, 16);

/**
 * POST /_group/admin/key/(start|finish), from the owner (`member`, its row in group_members; groups.js has checked the
 * call is theirs and signed by their site). `finish`: whether it's the signed document coming back. Returns the answer
 * body or {error, status}.
 */
export async function groupNewKey(env, member, body, finish) {
  const own = await ownIdentity(env.DB);
  if (!own) return { error: "This group's identity isn't set up yet.", status: 409 };
  const { current, pending, effectiveAt } = own.state;
  if (pending) return { error: `The group's site is already getting a new key, from ${day(Number(effectiveAt))}.`, status: 409 };
  if (!finish) {
    const doc = encode({ v: 2, kind: "identity", seq: own.chain.length, prev: await fingerprintOf("identity", own.chain.at(-1).bytes),
      origin: current.origin, passkeys: [], hosting: await newHostingKey(env), owner: current.owner });
    return { doc: b64url(doc) };
  }
  const bytes = typeof body?.doc === "string" ? fromB64url(body.doc) : null;
  const doc = bytes && parseIdentity(bytes);
  // Only a new key, never anything else: the group's site makes no other change.
  if (!doc || doc.seq !== own.chain.length || doc.origin !== current.origin || doc.owner !== current.owner || doc.hosting === current.hosting
    || doc.closed || doc.cancels || !body.passkey || typeof body.passkey !== "object") return { error: "That isn't the group's next key.", status: 400 };
  // The owner's identity as their site has it now (a passkey added since this site last heard is one that signs).
  const ownerChain = parseChain(body.owner);
  const owner = ownerChain && (await learnIdentity(env, ownerChain, { from: String(member.origin) }));
  if (!owner || owner.problem || owner.id !== current.owner || owner.id !== member.identity) return { error: "That isn't the owner's identity.", status: 400 };
  // appendDocument: only a hosting key this site holds, and only if the owner's passkey signed it.
  const state = await appendDocument(env, own, { bytes, sig: { passkey: body.passkey } });
  if (!state || state.pending?.hosting !== doc.hosting) return { error: "Your passkey's signature didn't check, or something changed meanwhile. Try again.", status: 400 };
  return { ok: true, effectiveAt: state.effectiveAt };
}


/**
 * POST /_group/identity, from the owner's site: a call signed by the site that claimed this group (its owner's row in
 * group_members, the only one until now), whose owner's identity must name that site. Returns the answer body or
 * {error, status}.
 */
export async function setGroupIdentity(request, env, url) {
  const bytes = await bodyBytes(request);
  const member = await env.DB.prepare("SELECT * FROM group_members WHERE role = 'owner' AND identity IS NULL LIMIT 1").first();
  const caller = member && (await siteCalling(request, env, url, bytes));
  if (!member || !caller || caller.from !== member.origin) return { error: "Only the group's owner can do that.", status: 403 };
  const db = env.DB;
  if (await signingSetUp(db)) return { error: "This group's identity is already set up.", status: 409 };
  const body = bodyJson(bytes);
  const chain = parseChain(body.chain);
  const ownerChain = parseChain(body.owner);
  if (!chain || chain.length !== 1 || !ownerChain) return { error: "That didn't work.", status: 400 };
  // The owner's identity, as their own site has it: it must be the site that owns this group.
  const owner = await learnIdentity(env, ownerChain, { from: caller.from });
  if (!owner || owner.problem || owner.current.origin !== member.origin) return { error: "That isn't the owner's identity.", status: 400 };
  const doc = parseIdentity(chain[0].bytes);
  if (!doc || doc.owner !== owner.id || doc.origin !== url.origin || doc.hosting !== (await hostingKey(env)).publicKey) {
    return { error: "That isn't this group's identity.", status: 400 };
  }
  const state = await readIdentity(chain, () => now(), now(), { owner });
  if (!state || state.problem) return { error: "Its signature doesn't check.", status: 400 };
  const [made] = await db.batch([
    db.prepare("INSERT INTO own_identity (id, person, chain, created_at) SELECT 1, ?, ?, ? WHERE NOT EXISTS (SELECT 1 FROM own_identity)")
      .bind(state.id, JSON.stringify(stored(chain)), now()),
    db.prepare("INSERT OR IGNORE INTO identity_seen (fp, first_seen) VALUES (?, ?)").bind(state.id, now()),
    // Its members list (memberrules.js): its id is the group's own, and its owner the group's.
    db.prepare("INSERT OR IGNORE INTO lists (id, owner, n, head, created_at) VALUES (?, ?, 0, '', ?)").bind(state.id, owner.id, now()),
    // The owner is a member by the group's identity, and recognised by theirs.
    db.prepare("UPDATE group_members SET identity = ? WHERE id = ?").bind(owner.id, member.id),
  ]);
  if (!made.meta.changes) return { error: "This group's identity is already set up.", status: 409 };
  return { ok: true, person: state.id };
}
