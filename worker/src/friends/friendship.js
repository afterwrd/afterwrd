// A friendship, once two sites know of each other: asking to be friends (askToBeFriends, by the same signed handshake
// an invite uses: handshake), the owner approving or declining a request (decideRequest, approve), removing a
// friend, linking them to who they are in the Facebook download, taking the name they sign, and which of a list of
// people are friends (friendshipsOf). The link itself, and what a stranger's site may do, are connect.js's.
import { peopleShown } from "../signed/names.js";
import { forgetFriend } from "./forgetting.js";
import { host, siteOrigin } from "../signed/sites.js";
import { cleanName, now, Refusal } from "../base/util.js";
import { callFriend } from "../signed/calls.js";
import { checkProfile } from "../signed/profiles.js";
import { fetchIdentity, identityState } from "../signed/identities.js";

import { ownerName, ownProfile } from "../owner/owner.js";
import { friendAskingSql, friendReachedSql, friendSql, groupJoinedSql } from "../copies/predicates.js";
import { liveIntroduction } from "./introductions.js";

/**
 * A friend's name here changed to the name their profile signs now (the "renamed" a page offers), if that's what was
 * asked for: only the signed name, never whatever the form says.
 */
export async function renameFriend(env, id, name) {
  const row = await env.DB.prepare(`SELECT identity FROM connections WHERE id = ? AND ${friendSql()}`).bind(id).first();
  const now_ = row?.identity ? (await peopleShown(env.DB, [String(row.identity)])).tags.get(String(row.identity))?.renamed : null;
  if (now_ && now_ === name) {
    await env.DB.prepare("UPDATE connections SET name = ? WHERE id = ?").bind(now_.slice(0, 100), id).run();
  }
}

/**
 * Someone asked to be friends (`id`, still waiting): approve (share, and link them to who the invite was for) or
 * decline (forget them; if they asked without a link, they can't again that way). Nothing if there's no such request.
 */
export async function decideRequest(env, origin, id, approving) {
  const db = env.DB;
  const connection = await db.prepare(`SELECT * FROM connections WHERE id = ? AND ${friendAskingSql()}`)
    .bind(id).first();
  if (connection && approving) await approve(env, connection);
  else if (connection) {
    await callFriend(env, origin, connection.origin, "/_p/disconnect", { body: {} }).catch(() => {});
    // Someone who asked without a link can't again that way; one who came by a link or an introduction can.
    await forgetFriend(db, connection, { declined: Boolean(connection.via_kind) });
  }
}

/**
 * Which person in the Facebook download friend `id` is: `name` (someone in the download), `none` (the suggestion
 * wasn't them), or `unlink`. Nothing changes if they aren't a friend, or the name isn't in the download.
 */
export async function linkToFacebook(env, id, { unlink, none, name }) {
  const db = env.DB;
  if (!(await db.prepare(`SELECT 1 FROM connections WHERE id = ? AND ${friendSql()}`).bind(id).first())) return;
  if (unlink) {
    await db.prepare("DELETE FROM friend_links WHERE connection_id = ?").bind(id).run();
    return;
  }
  const person = none ? { name: null }
    : await db.prepare("SELECT name FROM facebook_people WHERE is_me = 0 AND name = ? COLLATE NOCASE LIMIT 1").bind(name.trim()).first();
  if (person) {
    await db.prepare("INSERT OR REPLACE INTO friend_links (connection_id, person_name, created_at) VALUES (?, ?, ?)")
      .bind(id, person.name, now()).run();
  }
}

/** Removes friend `id`: their site is told if it can be reached; either way this side forgets them. */
export async function removeFriend(env, origin, id) {
  const db = env.DB;
  const connection = await db.prepare("SELECT * FROM connections WHERE id = ?").bind(id).first();
  if (!connection) return;
  if (connection.connected_at) await callFriend(env, origin, connection.origin, "/_p/disconnect", { body: {} }).catch(() => {});
  // Someone the owner removed can't ask again without a link (the owner still can).
  await forgetFriend(db, connection, { declined: true });
}

/**
 * Asks the site at `origin` to be friends, at `path` there (a link's accept, or /_connect/ask with `extra`): a signed
 * call with the owner's signed name. Their identity is learnt first, at their own address, so this site knows who it's
 * asking; their answer (their signed name) comes from that address too. Returns { name } or { error, status }: `status`
 * is what this site tells the owner; `theirs` what their site answered, when it did.
 */
export async function handshake(env, site, origin, path, extra = {}, expect = null) {
  const db = env.DB;
  const existing = await db.prepare("SELECT * FROM connections WHERE origin = ?").bind(origin).first();
  if (existing?.connected_at) return { error: `You're already connected with ${existing.name}.`, status: 409 };
  const identity = await fetchIdentity(env, origin).catch(() => null);
  if (!identity) return { error: `${host(origin)} didn't answer as an afterwrd site.`, status: 400 };
  if (expect && identity.id !== expect) return { error: `The site at ${host(origin)} isn't theirs, so nothing was asked.`, status: 409 };
  let reply;
  try {
    reply = await callFriend(env, site, origin, path,
      { body: { name: await ownerName(db), profile: await ownProfile(db), ...extra }, timeout: 25_000 });
  } catch (error) {
    return { error: error.message, status: 400, theirs: error.status };
  }
  const name = await signedName(env, identity.id, reply.profile, reply.name);
  // This side asked, so it's approved here; theirs waits for their owner.
  await db.batch([
    db.prepare("DELETE FROM connections WHERE origin = ?").bind(origin),
    db.prepare(`INSERT INTO connections (origin, name, identity, created_at, connected_at, approved_at) VALUES (?, ?, ?, ?, ?, ?)`)
      .bind(origin, name, identity.id, now(), now(), now()),
    db.prepare("DELETE FROM declined_asks WHERE origin = ?").bind(origin),
  ]);
  return { name };
}

/**
 * How the owner here stands with each of `people` (person ids whose identity this site knows), by their site: a Map of
 * person -> {origin, id (the connection, if any), state: "friends" | "asked" (by the owner, not answered yet) | "asking"
 * (they asked) | "invited" (they asked with an invite, decided on Friends) | "none"}.
 * @param {D1Database} db @param {(string | null | undefined)[]} people
 * @returns {Promise<Map<string, { origin: string, id: number | null, state: string }>>}
 */
export async function friendshipsOf(db, people) {
  const list = [...new Set(people.filter(Boolean))];
  if (!list.length) return new Map();
  // By identity: someone's address is only their own claim until this site has fetched it from there, so a friendship
  // is matched by the identity it's tied to (or, for one not tied yet, by an address this site has confirmed), never
  // by an address alone (security review 2026-11 H1, F7).
  const { results } = await db.prepare(`SELECT i.person, i.origin, c.id, c.approved_at, c.reached_at, c.invited_as FROM identities i
    LEFT JOIN connections c ON c.connected_at IS NOT NULL
      AND (c.identity = i.person OR (c.identity IS NULL AND c.origin = i.origin AND i.origin_checked_at IS NOT NULL))
    WHERE i.person IN (SELECT value FROM json_each(?))`).bind(JSON.stringify(list)).all();
  return new Map(results.map((r) => [String(r.person), { origin: String(r.origin), id: r.id == null ? null : Number(r.id),
    state: r.id == null ? "none" : r.approved_at ? (r.reached_at ? "friends" : "asked") : r.invited_as ? "invited" : "asking" }]));
}

/**
 * Approves someone's request: they're friends now (tied to their identity when they asked). `byInvite`: an invite of the
 * owner's did it, not the owner just now, so Home says so (via_kind 'invite', until it's put away: connect.js).
 */
export async function approve(env, connection, { byInvite = false } = {}) {
  const db = env.DB;
  await db.batch([
    db.prepare("UPDATE connections SET approved_at = ?, via_kind = CASE WHEN ? THEN 'invite' ELSE via_kind END WHERE id = ?")
      .bind(now(), byInvite ? 1 : 0, connection.id),
    db.prepare("DELETE FROM introductions WHERE origin = ?").bind(connection.origin),
    db.prepare("DELETE FROM declined_asks WHERE origin = ?").bind(connection.origin),
    ...(connection.invited_as ? [db.prepare("INSERT OR REPLACE INTO friend_links (connection_id, person_name, created_at) VALUES (?, ?, ?)")
      .bind(connection.id, connection.invited_as, now())] : []),
  ]);
}

/**
 * handshake with `/_connect/ask`, again if their site says no (403: it only ever says that for want of a reason it can
 * check yet). Their site learns who's asking (this site's identity) only after answering, checks a group reason against
 * the member list it keeps (asking the group for it again only after answering: reasonFor), and, when the ask came through
 * a friend, hears of it from that friend's site only after that has answered this one: so up to twice more, a few
 * seconds apart, in case that's what it was waiting for (security review 2026-12 C1).
 */
async function askWithRetry(env, site, origin, extra, expect = null) {
  let done = await handshake(env, site, origin, "/_connect/ask", extra, expect);
  for (let again = 0; again < 2 && done.theirs === 403; again++) {
    await new Promise((resolve) => setTimeout(resolve, 4000));
    done = await handshake(env, site, origin, "/_connect/ask", extra, expect);
  }
  return done;
}

/**
 * What the owner is told when asking `name` to be friends didn't go (`done`: askWithRetry's answer): the words of
 * whoever said why, when that's worth showing (already friends or asked, busy, or the site isn't theirs: 409 and 429,
 * and this site's own); otherwise `otherwise`, when there is one, for their site not taking it.
 */
function notAsked(name, done, otherwise = null) {
  const said = !otherwise || done.theirs === undefined || done.theirs === 409 || done.theirs === 429;
  return new Refusal(said ? `Couldn't ask ${name}: ${done.error}` : otherwise);
}

/**
 * The owner asks someone to be friends without a link: someone (`origin`) in one of their groups (`group`, its id
 * here), or else someone a friend introduced. If they've already asked, asking back is saying yes, apart from a
 * request from an invite, which is decided on Friends: then { decideOnFriends: true }.
 */
export async function askToBeFriends(env, here, { origin: asked, group: groupId, through = null, name: knownAs = null, person = null }) {
  const db = env.DB;
  const site = new URL(here).origin; // this site's own address
  const origin = siteOrigin(asked, env);
  if (!origin || origin === site) throw new Refusal("That isn't someone to ask.");
  const theirs = await db.prepare("SELECT * FROM connections WHERE origin = ? AND connected_at IS NOT NULL").bind(origin).first();
  if (theirs?.invited_as && !theirs.approved_at) return { decideOnFriends: true };
  if (theirs && !theirs.approved_at) await approve(env, theirs);
  if (theirs) return {};
  let via;
  let name = typeof knownAs === "string" && knownAs.trim() ? knownAs.trim().slice(0, 100) : host(origin);
  if (through) {
    // Someone who commented on a friend's post: that friend's site passes it on (passOnAsk), then it's an introduction.
    const friend = await db.prepare(`SELECT * FROM connections WHERE id = ? AND ${friendReachedSql()}`).bind(Number(through)).first();
    if (!friend) throw new Refusal("You can ask a friend's friends once you've seen that friend's posts here.");
    try {
      await callFriend(env, site, String(friend.origin), "/_p/ask-through", { body: { origin } });
    } catch (error) {
      throw new Refusal(`Couldn't ask through ${friend.name}: ${error.message}`);
    }
    via = { introduction: true };
    // The commenter's own site, as its address says now: only if it's theirs (whoever wrote the comment), so a name that
    // claims someone else's address can't send this request to that someone else.
    const expect = typeof person === "string" ? person : null;
    const done = await askWithRetry(env, site, origin, { via }, expect);
    if (done.error) {
      throw notAsked(name, done, `${name}'s site didn't take the request. Perhaps they're no longer friends with ${friend.name}. `
        + `You could ask ${friend.name} to introduce you, or send ${name} an invite.`);
    }
    await db.prepare("DELETE FROM introductions WHERE origin = ?").bind(origin).run();
    return {};
  }
  if (groupId) {
    const group = await db.prepare(`SELECT origin, remote_id FROM groups WHERE id = ? AND ${groupJoinedSql()}`).bind(Number(groupId)).first();
    if (!group) throw new Refusal("That group isn't here any more.");
    via = { group: group.origin, id: group.remote_id };
  } else {
    const made = await liveIntroduction(db, origin);
    if (!made) throw new Refusal("That introduction isn't here any more.");
    via = { introduction: true };
    name = made.name;
  }
  const done = await askWithRetry(env, site, origin, { via });
  if (done.error) throw notAsked(name, done);
  // Asking someone answers any introduction to them (and, in handshake, takes back having turned them down).
  await db.prepare("DELETE FROM introductions WHERE origin = ?").bind(origin).run();
  return {};
}

/**
 * Their owner's name: from their signed profile, if it's `person`'s (profiles.js checkProfile); otherwise the name
 * their site gave (`said`), as before signing, until their browser has signed a profile.
 */
export async function signedName(env, person, profile, said) {
  const state = profile && (await identityState(env, person));
  const checked = state && (await checkProfile(profile, state));
  return cleanName(checked?.name ?? said, "A friend");
}
