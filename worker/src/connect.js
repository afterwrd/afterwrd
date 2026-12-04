// Connecting with a friend's afterwrd site. The owner makes a one-time Connect link on /_admin/connections and
// sends it to a friend, who opens it, says where their own site is, and confirms there. Their site then makes a signed
// call (calls.js) to POST /_connect/<token>/accept here, with its owner's signed name. This site checks the call was
// signed by the identity their own address gives (/.well-known/afterwrd), and answers with its owner's signed name; their
// site checks this site's identity at this address the same way. So each site knows the other by identity, and nothing
// secret is handed over or kept: every later call between them is signed too.
// Connections are mutual: both owners read each other's posts from their own sites, on Home and on friend pages, and can
// comment on them (friendhost.js, friendcopies.js). A link only asks: the site that made it shares nothing until its
// owner approves the request on Friends, so a link passed on to someone else gets them nowhere.
// Links made with "Invite to afterwrd" on Friends (POST …/invite) are for one person in the Facebook download, last
// 30 days, and link the new friend to that person when approved.
//
// Asking without a link (0.32.0): the same handshake, sent to POST /_connect/ask instead of a link's accept, and only
// accepted from someone in a group with this site's owner (checked by asking the group) or introduced to them by one
// of their friends (an introduction this site was sent: POST /_p/introduce, below). Anyone else needs a link. A
// declined request can't be made again this way; still nothing is shared until the owner approves.
//
// Asking a friend's friend (2.3.0): tapping the name of someone who commented on a friend's post (views/items.js)
// asks that friend's site to pass it on (POST /_p/ask-through, below). If they're its owner's friend too, it
// introduces this site to theirs, marked `asked`; then this site asks theirs as after any introduction. So no new
// kind of trust: the friend in common vouches, and nobody can ask a site who its owner's friends are.
//
// Without a session:   GET /_connect/<token>  (the page the link opens), GET …/info, POST …/accept, POST /_connect/ask
// The owner's:         GET /_admin/connections, POST …/link, GET|POST …/new?link=, POST …/<id>/disconnect,
//                      POST …/<id>/facebook (name, or none=1): which person in the Facebook download they are,
//                      POST …/ask (origin, group, through or introduction, back), GET|POST …/<id>/introduce (to, note),
//                      POST …/introductions/<n>/dismiss
import { isBlocked } from "./blocks.js";
import { peopleShown } from "./names.js";
import { friendGone } from "./events.js";
import { safeNext } from "./auth.js";
import { testingHere } from "./cloudflare.js";
import { loadMembers } from "./membership.js";
import { connectLinkPage, messagePage } from "./views/pages.js";
import { callSite, host, ownerName, siteOrigin } from "./sites.js";
import { html, json, now, pageData, randomToken, Refusal, sha256 } from "./util.js";
import { headerMe } from "./photos.js";
import { confirmPage, connectionsMessage, connectionsPage, introducedPage, introducePage, togetherPage } from "./views/connections.js";
import { rateWindow } from "./limits.js";
import { later } from "./later.js";
import { bodyBytes, bodyJson, callFriend, siteCalling } from "./calls.js";
import { checkProfile, fetchIdentity, identityState } from "./identities.js";
import { pullItems } from "./friendcopies.js";

// A friend link lasts 30 days, enough for someone new to set up their own site first (and wait for Facebook's
// download, if they want it). It works once, and only asks: nothing is shared until its owner approves.
const LINK_SECONDS = 30 * 24 * 3600;
const INSTALLER = "https://install.afterwrd.app/";
const LINK_RE = /^\/_connect\/([\w-]{40,100})$/;
const ASKS_WAITING = 20; // requests waiting for the owner, at most
const ASKS = { hour: 30, perSite: 5 }; // requests without a link (with a reason) in an hour, at most: overall, and from one site
// A group's member list, kept to check a request's reason: it counts this long, and is asked for again (after answering,
// never while a stranger waits: security review 2026-11 M4) no more often than this, whether or not the group answers.
const MEMBERS = { trust: 3600, refresh: 3600 };
const MAX_NOTE = 300; // an introduction's note
// Introductions: from one friend a day, and kept, at most; kept overall at most; for how long.
const INTRODUCTIONS = { perFriendDay: 20, perFriend: 20, kept: 100, days: 60 };
// Requests passed on for friends (ask-through): from one friend in a day, and overall in an hour, at most.
const PASSED_ON = { perFriendDay: 10, hour: 30 };
const NOT_ALLOWED = "Without a friend link, you can only ask someone you're in a group with, or a friend has introduced you to.";

const cleanName = (name) => (typeof name === "string" && name.trim() ? name.trim().slice(0, 100) : "A friend");

async function openLink(db, token) {
  return db.prepare("SELECT * FROM connect_links WHERE token_hash = ? AND used_at IS NULL AND expires_at > ?")
    .bind(await sha256(token), now()).first();
}

// --- the link, opened by a friend (no session) ---------------------------------------------------------------

export async function handleConnectLink(request, env, url) {
  if (url.pathname === "/_connect/ask") {
    return request.method === "POST" ? ask(request, env, url) : new Response("Not found", { status: 404 });
  }
  const match = /^\/_connect\/([\w-]{40,100})(\/info|\/accept)?$/.exec(url.pathname);
  if (!match) return new Response("Not found", { status: 404 });
  const [, token, action] = match;
  const db = env.DB;
  const link = await openLink(db, token);
  if (!link) {
    const message = "This friend link has expired or has already been used. Ask your friend for a new one.";
    return action ? json({ error: message }, 404) : html(messagePage(message, { href: "https://afterwrd.app/", label: "About afterwrd" }), 404);
  }
  if (request.method === "GET" && !action) {
    return html(connectLinkPage(await ownerName(db), { invitedAs: link.person_name ?? null,
      installer: (testingHere(env, url.origin) && env.INSTALLER_URL) || INSTALLER }));
  }
  if (request.method === "GET" && action === "/info") return json({ name: await ownerName(db) });
  if (request.method === "POST" && action === "/accept") return accept(request, env, url, token);
  return new Response("Not found", { status: 404 });
}

/** This site's owner's signed profile (their name), as sent to someone asking to be friends, or null. */
async function ownProfile(db) {
  const row = await db.prepare("SELECT profile FROM own_identity WHERE id = 1").first();
  return row?.profile ? JSON.parse(String(row.profile)) : null;
}

/**
 * Their owner's name: from their signed profile, if it's `person`'s (identities.js checkProfile); otherwise the name
 * their site gave (`said`), as before signing, until their browser has signed a profile.
 */
async function signedName(env, person, profile, said) {
  const state = profile && (await identityState(env, person));
  const checked = state && (await checkProfile(profile, state));
  return cleanName(checked?.name ?? said);
}

/**
 * Someone with a friend link asking to be friends: their site's signed call, with their signed profile. Connected,
 * but waiting for this site's owner to approve (approved_at): nothing is shared until then.
 */
async function accept(request, env, url, token) {
  const db = env.DB;
  const bytes = await bodyBytes(request);
  if (!bytes) return json({ error: "That's too big." }, 413);
  if (!(await openLink(db, token))) return json({ error: "This friend link has already been used." }, 404);
  const caller = await siteCalling(request, env, url, bytes);
  if (!caller) return json({ error: "Couldn't confirm your site: it needs a newer afterwrd, with signing set up in Your devices." }, 400);
  const origin = caller.from;
  if (origin === url.origin) return json({ error: "That's a link to your own site." }, 400);
  const existing = await db.prepare("SELECT 1 FROM connections WHERE origin = ? AND connected_at IS NOT NULL").bind(origin).first();
  if (existing) return json({ error: "Your sites are already connected." }, 409);
  const link = await openLink(db, token);
  const spent = await db.prepare("UPDATE connect_links SET used_at = ? WHERE token_hash = ? AND used_at IS NULL")
    .bind(now(), await sha256(token)).run();
  if (!link || !spent.meta.changes) return json({ error: "This friend link has already been used." }, 404);
  const asked = bodyJson(bytes);
  // Someone the owner's blocked (blocks.js): as if the link had gone, and nothing kept.
  if (await isBlocked(db, caller.person)) return json({ error: "This friend link has already been used." }, 404);
  const name = await signedName(env, caller.person, asked.profile, asked.name);
  await db.batch([
    db.prepare("DELETE FROM connections WHERE origin = ?").bind(origin),
    db.prepare(`INSERT INTO connections (origin, name, identity, created_at, connected_at, invited_as)
      VALUES (?, ?, ?, ?, ?, ?)`).bind(origin, name, caller.person, now(), now(), link.person_name ?? null),
  ]);
  return json({ name: await ownerName(db), profile: await ownProfile(db) });
}

/**
 * Someone asking to be friends without a link: only from someone in a group with the owner here, or introduced to
 * them by a friend. Otherwise as accept, above: their call is checked with their identity, and the owner here decides.
 */
async function ask(request, env, url) {
  const db = env.DB;
  const bytes = await bodyBytes(request);
  if (!bytes) return json({ error: "That's too big." }, 413);
  const body = bodyJson(bytes);
  const origin = siteOrigin(request.headers.get("Afterwrd-From"), env);
  if (!origin || origin === url.origin) return json({ error: "That doesn't look like an afterwrd site." }, 400);
  // Until the asker has proved it's that site, every refusal is the same, so nobody can find out from here who the
  // owner is friends with, has turned down, has been introduced to, or shares a group with.
  const notAllowed = () => json({ error: NOT_ALLOWED }, 403);
  const via = await reasonFor(env, origin, body.via);
  if (!via) return notAllowed();
  // With a reason, the call has earned a check of its signature. An asker whose identity isn't known here yet is learnt
  // from their address after this answer has gone, and asks again (askToBeFriends): fetching first would make this
  // refusal take a round trip longer, telling a stranger the owner had a reason for that address (security review
  // 2026-12 C1). Only then is it counted, so nobody can use up another site's asks by naming it.
  const caller = await siteCalling(request, env, url, bytes, { learnLater: true });
  if (!caller || caller.from !== origin) return notAllowed();
  // Counted in the same statement, so ones sent all at once can't slip past.
  const at = now();
  const [, counted] = await db.batch([
    db.prepare("DELETE FROM ask_log WHERE at < ?").bind(at - 3600),
    db.prepare(`INSERT INTO ask_log (at, origin) SELECT ?1, ?2 WHERE (SELECT COUNT(*) FROM ask_log WHERE at > ?1 - ?5) < ?3
      AND (SELECT COUNT(*) FROM ask_log WHERE origin = ?2 AND at > ?1 - ?5) < ?4 RETURNING at`).bind(at, origin, ASKS.hour, ASKS.perSite, rateWindow(3600)),
  ]);
  if (!counted.results.length) return json({ error: "Lots of people are asking to be friends just now. Try again later." }, 429);
  // Proved: now it may hear how things stand between it and the owner here.
  const existing = await db.prepare("SELECT approved_at FROM connections WHERE origin = ? AND connected_at IS NOT NULL").bind(origin).first();
  if (existing?.approved_at) return json({ error: "You're already friends." }, 409);
  // Already asking, turned down, or blocked (blocks.js): the same answer.
  if (existing || await db.prepare("SELECT 1 FROM declined_asks WHERE origin = ?").bind(origin).first()
    || await isBlocked(db, caller.person)) return json({ error: "You've already asked." }, 409);
  const name = await signedName(env, caller.person, body.profile, body.name);
  const [, added] = await db.batch([
    db.prepare("DELETE FROM connections WHERE origin = ? AND connected_at IS NULL").bind(origin),
    // Limits checked in the same statement as the insert, so requests sent all at once can't slip past.
    db.prepare(`INSERT INTO connections (origin, name, identity, created_at, connected_at, via_kind, via_name)
      SELECT ?1, ?2, ?3, ?4, ?4, ?5, ?6 WHERE NOT EXISTS (SELECT 1 FROM connections WHERE origin = ?1)
        AND (SELECT COUNT(*) FROM connections WHERE connected_at IS NOT NULL AND approved_at IS NULL) < ?7 RETURNING id`)
      .bind(origin, name, caller.person, at, via.kind, via.name, ASKS_WAITING),
  ]);
  if (!added.results.length) return json({ error: `${await ownerName(db)} has a lot of friend requests waiting. Try again later.` }, 429);
  return json({ name: await ownerName(db), profile: await ownProfile(db) });
}

// Introductions still good: from a friend still here who has also approved the owner here (their site has answered).
const LIVE_INTRODUCTION = `JOIN connections c ON c.id = i.connection_id AND c.approved_at IS NOT NULL AND c.reached_at IS NOT NULL
  WHERE i.origin = ? AND i.created_at > ? AND i.dismissed_at IS NULL`;

/** The introduction to `origin` the owner here holds, as { id, name, by }, or null. */
export const liveIntroduction = (db, origin) => db.prepare(`SELECT i.id, i.name, i.asked, c.name AS by FROM introductions i ${LIVE_INTRODUCTION}
  ORDER BY i.created_at DESC LIMIT 1`).bind(origin, now() - INTRODUCTIONS.days * 86400).first();

/**
 * Why `origin` may ask without a link, as { kind, name }, or null: an introduction to them from a friend, or a group
 * the owner here is in (never an address the asker chose) that lists them as a member. The group is asked at most
 * once a minute; what it said counts for 10 minutes.
 */
async function reasonFor(env, origin, via) {
  const db = env.DB;
  if (via?.introduction === true) {
    const made = await liveIntroduction(db, origin);
    // One passed on by a friend in common (ask-through) says so: "you're both friends with Ann".
    return made && { kind: made.asked ? "friend" : "introduction", name: made.by };
  }
  const groupOrigin = siteOrigin(via?.group, env);
  const id = Number(via?.id);
  if (!groupOrigin || !Number.isSafeInteger(id) || id <= 0) return null;
  const group = await db.prepare("SELECT * FROM groups WHERE origin = ? AND remote_id = ? AND joined_at IS NOT NULL").bind(groupOrigin, id).first();
  if (!group) return null;
  // From the list kept here only: someone not yet proved (this is before their signature is checked) never makes this
  // site call the group, so how long the answer takes says nothing about which groups the owner is in, and nobody can
  // spend the owner's allowance at the group. A list that's old is asked for again after answering (the asker's site
  // tries once more, a few seconds later).
  const cached = await db.prepare("SELECT * FROM group_member_cache WHERE group_id = ?").bind(group.id).first();
  const age = cached ? now() - cached.checked_at : Infinity;
  if (age >= MEMBERS.refresh) later(refreshMembers(env, group, cached).catch(() => null));
  let listed = [];
  try { listed = JSON.parse(cached?.origins ?? "[]"); } catch {}
  return age < MEMBERS.trust && listed.includes(origin) ? { kind: "group", name: cached.name } : null;
}

/** Asks a group for its members again, for reasonFor; noted as asked even when it doesn't answer (kept as it was). */
async function refreshMembers(env, group, cached) {
  const db = env.DB;
  await db.prepare(`INSERT INTO group_member_cache (group_id, name, origins, checked_at) VALUES (?, ?, ?, ?)
    ON CONFLICT(group_id) DO UPDATE SET checked_at = excluded.checked_at`).bind(group.id, cached?.name ?? String(group.name ?? ""), cached?.origins ?? "[]", now()).run();
  const { group: info, members } = await loadMembers(env, group);
  const origins = members.filter((m) => m.from && !m.waiting).map((m) => m.from);
  await db.prepare("INSERT OR REPLACE INTO group_member_cache (group_id, name, origins, checked_at) VALUES (?, ?, ?, ?)")
    .bind(group.id, info.name, JSON.stringify(origins), now()).run();
}

/**
 * A friend's site introducing the owner here to someone else: kept to show on Friends and Home. Returns [body, status].
 * @returns {Promise<import("./util.js").Answer>}
 */
export async function receiveIntroduction(env, url, peer, body) {
  // (`peer`: the friend's connection, from their signed call: calls.js friendCalling.)
  const db = env.DB;
  const origin = siteOrigin(body?.origin, env);
  if (!origin || origin === url.origin || origin === peer.origin) return [{ error: "That isn't someone to be introduced to." }, 400];
  const note = typeof body.content === "string" ? body.content.replace(/\r\n?/g, "\n").trim().slice(0, MAX_NOTE) : "";
  // Only from a friend who has approved the owner here too (not just someone the owner asked): their site has
  // answered this one. If it never has, it's asked once now.
  if (!peer.reached_at && (await pullItems(env, url.origin, peer)) === null) {
    return [{ error: `You haven't approved ${await ownerName(db)} as a friend yet.` }, 403];
  }
  // Every introduction counts against the day's limit, kept or not, before anything is looked up, and the answer is the
  // same whatever's known: so nobody can find out by introducing people whom the owner here is friends with, has
  // turned down or has blocked (security review 2026-11 M3). Counted in the same statement, so ones sent at once can't
  // slip past.
  const at = now();
  const [, counted] = await db.batch([
    db.prepare("DELETE FROM introduce_log WHERE at < ?").bind(at - 86400),
    db.prepare(`INSERT INTO introduce_log (at, connection_id) SELECT ?1, ?2
      WHERE (SELECT COUNT(*) FROM introduce_log WHERE connection_id = ?2 AND at > ?1 - 86400) < ?3 RETURNING at`).bind(at, peer.id, INTRODUCTIONS.perFriendDay),
  ]);
  if (!counted.results.length) return [{ error: "That's a lot of introductions for now. Try again later." }, 429];
  // Already friends (or asking), turned down, already introduced by them, or put away by the owner when anyone
  // introduced them (kept for the 60 days, so the same ones can't come back each day: security review 2026-12 C2):
  // nothing to do. Over what's kept from one friend, or overall: not kept either. The same answer for all of them.
  const known = await db.prepare(`SELECT 1 FROM connections WHERE origin = ?1 AND connected_at IS NOT NULL
    UNION SELECT 1 FROM declined_asks WHERE origin = ?1
    UNION SELECT 1 FROM introductions WHERE origin = ?1 AND (connection_id = ?2 OR dismissed_at IS NOT NULL)
    UNION SELECT 1 FROM blocks b JOIN identities i ON i.person = b.person WHERE i.origin = ?1`)
    .bind(origin, peer.id).first();
  if (known) return [{ ok: true }, 200];
  await db.batch([
    db.prepare("DELETE FROM introductions WHERE created_at < ?").bind(at - INTRODUCTIONS.days * 86400),
    db.prepare(`INSERT INTO introductions (connection_id, origin, name, note, created_at, asked)
      SELECT ?1, ?2, ?3, ?4, ?5, ?8 WHERE (SELECT COUNT(*) FROM introductions WHERE connection_id = ?1 AND dismissed_at IS NULL) < ?6
        AND (SELECT COUNT(*) FROM introductions WHERE dismissed_at IS NULL) < ?7
      ON CONFLICT (connection_id, origin) DO NOTHING`).bind(peer.id, origin, cleanName(body.name), note || null, at, INTRODUCTIONS.perFriend,
      INTRODUCTIONS.kept, body.asked === true ? 1 : null),
  ]);
  return [{ ok: true }, 200];
}

/**
 * A friend's site asking this one to pass on a request to be friends with `origin`, someone they saw comment on its
 * owner's post (ask-through). If `origin` is a friend here too, both ways, its site is introduced to the asker, marked
 * `asked`; the asker's site then asks it as after any introduction (8.3). The answer is the same either way, so a friend
 * can't find out who the owner here is friends with by asking: only a request that then works says so, and that's
 * a request its owner sees. Returns [body, status].
 * @returns {Promise<import("./util.js").Answer>}
 */
export async function passOnAsk(env, url, peer, body) {
  const db = env.DB;
  const origin = siteOrigin(body?.origin, env);
  if (!origin || origin === url.origin || origin === peer.origin) return [{ error: "That isn't someone to ask." }, 400];
  // Only for a friend who has approved the owner here too (as for an introduction from them).
  if (!peer.reached_at && (await pullItems(env, url.origin, peer)) === null) {
    return [{ error: `You haven't approved ${await ownerName(db)} as a friend yet.` }, 403];
  }
  const at = now();
  const [, counted] = await db.batch([
    db.prepare("DELETE FROM passed_on WHERE at < ?").bind(at - 86400),
    db.prepare(`INSERT INTO passed_on (at, origin) SELECT ?1, ?2 WHERE (SELECT COUNT(*) FROM passed_on WHERE origin = ?2 AND at > ?1 - 86400) < ?3
      AND (SELECT COUNT(*) FROM passed_on WHERE at > ?1 - ?5) < ?4 RETURNING at`).bind(at, peer.origin, PASSED_ON.perFriendDay, PASSED_ON.hour, rateWindow(3600)),
  ]);
  if (!counted.results.length) return [{ error: "That's a lot of requests to pass on for now. Try again later." }, 429];
  const friend = await db.prepare(`SELECT origin FROM connections WHERE origin = ? AND connected_at IS NOT NULL AND approved_at IS NOT NULL
    AND reached_at IS NOT NULL`).bind(origin).first();
  if (friend) {
    // Whatever their site says, nothing is said back (it may already know them, or have turned them down); and it's
    // told after answering, so how long the answer takes doesn't say whether they're a friend here either (security
    // review 2026-11 L4). The asker's site tries again a few seconds later if it asked before this arrived.
    const tell = callFriend(env, url.origin, origin, "/_p/introduce", { body: { type: "Introduce", origin: peer.origin, name: peer.name, asked: true } })
      .catch(() => null);
    if (!later(tell)) await tell;
  }
  return [{ ok: true }, 200];
}

// --- the owner's side ---------------------------------------------------------------------------------------------

export async function handleConnections(request, env, url, owner) {
  const db = env.DB;
  const me = await headerMe(db, owner); // for the header (views/nav.js ownerHeader)
  const path = url.pathname.slice("/_admin/connections".length);
  if (request.method === "GET" && path === "") {
    const { results } = await db.prepare(`SELECT id, origin, name, connected_at FROM connections WHERE connected_at IS NOT NULL
      AND approved_at IS NOT NULL ORDER BY name COLLATE NOCASE`).all();
    return html(connectionsPage(pageData(env, { friends: results, me })));
  }
  if (path === "/new") {
    const link = url.searchParams.get("link") ?? "";
    if (request.method === "GET") {
      const target = parseLink(link, url, env);
      if (target.error) return html(connectionsMessage({ message: target.error, me }), 400);
      try {
        const info = await callSite(target.origin, `/_connect/${target.token}/info`);
        return html(confirmPage(pageData(env, { name: cleanName(info.name), origin: target.origin, me })));
      } catch (error) {
        return html(connectionsMessage({ message: error.message, me }), 400);
      }
    }
    if (request.method === "POST") return answerJson(async () => ({ ok: true, ...await addFriendByLink(env, url.origin, link) }));
  }
  if (request.method === "POST" && path === "/link") return json(await makeFriendLink(env, url.origin));
  // An invitation for someone in the Facebook download: a friend link for them alone, and a message to send.
  if (request.method === "POST" && path === "/invite") {
    const body = await request.json().catch(() => ({}));
    return answerJson(() => inviteFromFacebook(env, url.origin, String(body.name ?? "")));
  }
  // Someone asked to be friends: approve or decline. From Home's line (?back=home) it goes back to Home, from a
  // group's members to there (?back=<path>); otherwise to Friends.
  const decide = /^\/(\d+)\/(approve|decline)$/.exec(path);
  if (request.method === "POST" && decide) {
    await decideRequest(env, url.origin, Number(decide[1]), decide[2] === "approve");
    const back = url.searchParams.get("back");
    return Response.redirect(`${url.origin}${back === "home" ? "/" : back ? safeNext(back, url) : "/friend"}`, 303);
  }
  // A friend's new signed name, which the owner chooses to call them by (names.js: until then, the name they approved).
  const rename = /^\/(\d+)\/rename$/.exec(path);
  if (request.method === "POST" && rename) {
    const form = await request.formData().catch(() => new FormData());
    const row = await env.DB.prepare("SELECT identity FROM connections WHERE id = ? AND approved_at IS NOT NULL").bind(Number(rename[1])).first();
    const now_ = row?.identity ? (await peopleShown(env.DB, [String(row.identity)])).tags.get(String(row.identity))?.renamed : null;
    // Only the name their profile signs now, not whatever the form says.
    if (now_ && now_ === String(form.get("name") ?? "")) {
      await env.DB.prepare("UPDATE connections SET name = ? WHERE id = ?").bind(now_.slice(0, 100), Number(rename[1])).run();
    }
    return Response.redirect(`${url.origin}/friend/${Number(rename[1])}`, 303);
  }
  // Asking someone to be friends without a link: someone in one of the owner's groups, or someone a friend introduced.
  if (request.method === "POST" && path === "/ask") {
    const form = await request.formData().catch(() => new FormData());
    const back = safeNext(String(form.get("back") ?? "/friend"), url);
    try {
      const asked = await askToBeFriends(env, url.origin, { origin: form.get("origin"), group: form.get("group"),
        through: form.get("through"), name: form.get("name"), person: form.get("person") });
      // A request from an invite is decided on Friends, which warns if the name isn't the one invited.
      return Response.redirect(`${url.origin}${asked.decideOnFriends ? "/friend" : back}`, 303);
    } catch (error) {
      if (error instanceof Refusal) return html(messagePage(error.message, { href: back, label: "Go back" }), error.status);
      throw error;
    }
  }
  // Introducing several friends to each other at once: the page, then one friend's site told about the rest per call.
  if (path === "/together") {
    if (request.method === "GET") {
      const friends = await introducible(env.DB);
      return html(togetherPage(pageData(env, { friends, max: TOGETHER_MAX, maxNote: MAX_NOTE, me })));
    }
    if (request.method !== "POST") return new Response("Not found", { status: 404 });
    const body = await request.json().catch(() => ({}));
    return answerJson(async () => {
      await introduceTogether(env, url.origin, body);
      return { ok: true };
    });
  }
  // Introducing a friend to another friend: each of their sites is told about the other.
  const introduce = /^\/(\d+)\/introduce$/.exec(path);
  if (introduce) return introducing(request, env, Number(introduce[1]), me);
  const dismiss = /^\/introductions\/(\d+)\/dismiss$/.exec(path);
  if (request.method === "POST" && dismiss) {
    await dismissIntroduction(env, Number(dismiss[1]));
    return Response.redirect(`${url.origin}${url.searchParams.get("back") === "home" ? "/" : "/friend"}`, 303);
  }
  // Which person in the owner's Facebook download a friend is (a form from Friends); kept by name.
  const facebook = /^\/(\d+)\/facebook$/.exec(path);
  if (request.method === "POST" && facebook) {
    const form = await request.formData().catch(() => new FormData());
    await linkToFacebook(env, Number(facebook[1]), { unlink: Boolean(form.get("unlink")), none: Boolean(form.get("none")),
      name: String(form.get("name") ?? "") });
    return Response.redirect(`${url.origin}/friend`, 303);
  }
  const disconnect = /^\/(\d+)\/disconnect$/.exec(path);
  if (request.method === "POST" && disconnect) {
    await removeFriend(env, url.origin, Number(disconnect[1]));
    // From a form (Remove friend on their page, or on Friends), back to Friends; from this site's script, JSON.
    const form = /form/.test(request.headers.get("Content-Type") ?? "");
    return form ? Response.redirect(`${url.origin}/friend`, 303) : json({ ok: true });
  }
  return new Response("Not found", { status: 404 });
}

/** An action's result as JSON, or {error} with its status if it said no. */
async function answerJson(act) {
  try {
    return json(await act());
  } catch (error) {
    if (error instanceof Refusal) return json({ error: error.message }, error.status);
    throw error;
  }
}

/** Introducing friend `id` to another: GET the page to choose who, POST {to, note} (a form) to do it. */
async function introducing(request, env, id, me) {
  if (request.method === "POST") {
    const form = await request.formData().catch(() => new FormData());
    try {
      const { friend, other, trouble } = await introduceFriend(env, new URL(request.url).origin, id, { to: Number(form.get("to")), note: String(form.get("note") ?? "") });
      return html(introducedPage(pageData(env, { friend, other, trouble, me })), trouble.length === 2 ? 400 : 200);
    } catch (error) {
      if (error instanceof Refusal) return html(connectionsMessage({ message: error.message, me }), error.status);
      throw error;
    }
  }
  const friends = await introducible(env.DB);
  const friend = friends.find((c) => c.id === id);
  if (!friend) return html(connectionsMessage({ message: NOT_INTRODUCIBLE, me }), 404);
  if (request.method !== "GET") return new Response("Not found", { status: 404 });
  const others = friends.filter((c) => c.id !== id);
  return html(introducePage(pageData(env, { friend, others, maxNote: MAX_NOTE, me })));
}

// --- actions (see util.js Refusal) -----------------------------------------------------------------------------------

/** Adds a friend from their friend link: this site asks theirs, and is approved here at once. Returns { name }. */
export async function addFriendByLink(env, origin, link) {
  const here = new URL(origin);
  const target = parseLink(link, here, env);
  if (target.error) throw new Refusal(target.error, 400);
  const done = await handshake(env, here, target.origin, `/_connect/${target.token}/accept`);
  if (done.error) throw new Refusal(done.error, done.status);
  return { name: done.name };
}

/** A new friend link (it works once, for 30 days), and a message to send with it: { link, message }. */
export async function makeFriendLink(env, origin) {
  const db = env.DB;
  const token = randomToken();
  await db.batch([
    db.prepare("DELETE FROM connect_links WHERE expires_at < ?").bind(now()),
    db.prepare("INSERT INTO connect_links (token_hash, expires_at, created_at) VALUES (?, ?, ?)").bind(await sha256(token), now() + LINK_SECONDS, now()),
  ]);
  const link = `${origin}/_connect/${token}`;
  return { link, message: `I'm on afterwrd, a small private social network where each of us has our own site, `
    + `free. Let's be friends! Already on afterwrd? Copy this link and paste it into Add a friend on your site. New `
    + `to it? Open the link, and it shows you how to set up your own. ${link}` };
}

/** A friend link for someone in the Facebook download alone (replacing one made for them before): { name, link, message }. */
export async function inviteFromFacebook(env, origin, name) {
  const db = env.DB;
  const person = await db.prepare("SELECT name FROM facebook_people WHERE is_me = 0 AND name = ? COLLATE NOCASE LIMIT 1")
    .bind(name.trim()).first();
  if (!person) throw new Refusal("That name isn't in your Facebook download.", 404);
  const token = randomToken();
  await db.batch([
    db.prepare("DELETE FROM connect_links WHERE (person_name = ? AND used_at IS NULL) OR expires_at < ?").bind(person.name, now()),
    db.prepare("INSERT INTO connect_links (token_hash, expires_at, person_name, created_at) VALUES (?, ?, ?, ?)")
      .bind(await sha256(token), now() + LINK_SECONDS, person.name, now()),
  ]);
  const link = `${origin}/_connect/${token}`;
  const first = person.name.split(" ")[0];
  const message = `Hi ${first}, I've moved my posts and photos to afterwrd, a small private social network where each `
    + `of us has our own site, free. Let's be friends! Open this link, and it shows you how to set up your own first. `
    + `(Already on afterwrd? Copy the link and paste it into Add a friend on your site.) ${link}`;
  return { name: person.name, link, message };
}

/**
 * Someone asked to be friends (`id`, still waiting): approve (share, and link them to who the invite was for) or
 * decline (forget them; if they asked without a link, they can't again that way). Nothing if there's no such request.
 */
export async function decideRequest(env, origin, id, approving) {
  const db = env.DB;
  const connection = await db.prepare("SELECT * FROM connections WHERE id = ? AND connected_at IS NOT NULL AND approved_at IS NULL")
    .bind(id).first();
  if (connection && approving) await approve(env, connection);
  else if (connection) {
    await callFriend(env, origin, connection.origin, "/_p/disconnect", { body: {} }).catch(() => {});
    await db.batch([
      ...friendGone(db, connection.id), // first: it reads who they were
      db.prepare("DELETE FROM connections WHERE id = ?").bind(connection.id),
      db.prepare("DELETE FROM introductions WHERE origin = ?").bind(connection.origin),
      ...(connection.via_kind ? [db.prepare("INSERT OR REPLACE INTO declined_asks (origin, declined_at) VALUES (?, ?)").bind(connection.origin, now())] : []),
    ]);
  }
}

/** Puts an introduction away: off Home and Friends, and not taken again for its 60 days, from anyone (receiveIntroduction). */
export async function dismissIntroduction(env, id) {
  await env.DB.prepare("UPDATE introductions SET dismissed_at = ? WHERE id = ?").bind(now(), id).run();
}

/**
 * Which person in the Facebook download friend `id` is: `name` (someone in the download), `none` (the suggestion
 * wasn't them), or `unlink`. Nothing changes if they aren't a friend, or the name isn't in the download.
 */
export async function linkToFacebook(env, id, { unlink, none, name }) {
  const db = env.DB;
  if (!(await db.prepare("SELECT 1 FROM connections WHERE id = ? AND connected_at IS NOT NULL AND approved_at IS NOT NULL").bind(id).first())) return;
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
  await db.batch([
    ...friendGone(db, connection.id), // first: it reads who they were
    db.prepare("DELETE FROM connections WHERE id = ?").bind(connection.id),
    db.prepare("DELETE FROM friend_links WHERE connection_id = ?").bind(connection.id),
    db.prepare("DELETE FROM introductions WHERE connection_id = ? OR origin = ?").bind(connection.id, connection.origin),
    // Someone the owner removed can't ask again without a link (the owner still can).
    db.prepare("INSERT OR REPLACE INTO declined_asks (origin, declined_at) VALUES (?, ?)").bind(connection.origin, now()),
  ]);
}

function parseLink(link, url, env) {
  let parsed;
  try {
    parsed = new URL(link.trim());
  } catch {
    return { error: "That isn't a friend link. It should look like https://…/_connect/…" };
  }
  const origin = siteOrigin(parsed.origin, env);
  const match = LINK_RE.exec(parsed.pathname);
  if (!origin || !match) return { error: "That isn't a friend link. It should look like https://…/_connect/…" };
  if (origin === url.origin) return { error: "That's a link to your own site. Send it to a friend instead." };
  return { origin, token: match[1] };
}

/**
 * Asks the site at `origin` to be friends, at `path` there (a link's accept, or /_connect/ask with `extra`): a signed
 * call with the owner's signed name. Their identity is learnt first, at their own address, so this site knows who it's
 * asking; their answer (their signed name) comes from that address too. Returns { name } or { error, status }.
 */
async function handshake(env, url, origin, path, extra = {}, expect = null) {
  const db = env.DB;
  const existing = await db.prepare("SELECT * FROM connections WHERE origin = ?").bind(origin).first();
  if (existing?.connected_at) return { error: `You're already connected with ${existing.name}.`, status: 409 };
  const identity = await fetchIdentity(env, origin).catch(() => null);
  if (!identity) return { error: `${host(origin)} needs a newer afterwrd, with signing set up in Your devices.`, status: 400, gone: true };
  if (expect && identity.id !== expect) return { error: `The site at ${host(origin)} isn't theirs, so nothing was asked.`, status: 409 };
  let reply;
  try {
    reply = await callFriend(env, url.origin, origin, path,
      { body: { name: await ownerName(db), profile: await ownProfile(db), ...extra }, timeout: 25_000 });
  } catch (error) {
    return { error: error.message, status: 400, gone: error.status === 404 };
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

/** Approves someone's request: they're friends now (tied to their identity when they asked). */
async function approve(env, connection) {
  const db = env.DB;
  await db.batch([
    db.prepare("UPDATE connections SET approved_at = ? WHERE id = ?").bind(now(), connection.id),
    db.prepare("DELETE FROM introductions WHERE origin = ?").bind(connection.origin),
    db.prepare("DELETE FROM declined_asks WHERE origin = ?").bind(connection.origin),
    ...(connection.invited_as ? [db.prepare("INSERT OR REPLACE INTO friend_links (connection_id, person_name, created_at) VALUES (?, ?, ?)")
      .bind(connection.id, connection.invited_as, now())] : []),
  ]);
}

/**
 * The owner asks someone to be friends without a link: someone (`origin`) in one of their groups (`group`, its id
 * here), or else someone a friend introduced. If they've already asked, asking back is saying yes, apart from a
 * request from an invite, which is decided on Friends: then { decideOnFriends: true }.
 */
export async function askToBeFriends(env, here, { origin: asked, group: groupId, through = null, name: knownAs = null, person = null }) {
  const db = env.DB;
  const url = new URL(here);
  const origin = siteOrigin(asked, env);
  if (!origin || origin === url.origin) throw new Refusal("That isn't someone to ask.");
  const theirs = await db.prepare("SELECT * FROM connections WHERE origin = ? AND connected_at IS NOT NULL").bind(origin).first();
  if (theirs?.invited_as && !theirs.approved_at) return { decideOnFriends: true };
  if (theirs && !theirs.approved_at) await approve(env, theirs);
  if (theirs) return {};
  let via;
  let name = typeof knownAs === "string" && knownAs.trim() ? knownAs.trim().slice(0, 100) : host(origin);
  if (through) {
    // Someone who commented on a friend's post: that friend's site passes it on (passOnAsk), then it's an introduction.
    const friend = await db.prepare(`SELECT * FROM connections WHERE id = ? AND connected_at IS NOT NULL AND approved_at IS NOT NULL
      AND reached_at IS NOT NULL`).bind(Number(through)).first();
    if (!friend) throw new Refusal("You can ask a friend's friends once you've seen that friend's posts here.");
    try {
      await callFriend(env, url.origin, String(friend.origin), "/_p/ask-through", { body: { origin } });
    } catch (error) {
      throw new Refusal(error.status === 404 ? `${friend.name}'s site needs a newer afterwrd before it can pass this on. Ask ${friend.name} to introduce you instead.`
        : `Couldn't ask through ${friend.name}: ${error.message}`);
    }
    via = { introduction: true };
    // The commenter's own site, as its address says now: only if it's theirs (whoever wrote the comment), so a name that
    // claims someone else's address can't send this request to that someone else.
    const expect = typeof person === "string" ? person : null;
    let done = await handshake(env, url, origin, "/_connect/ask", { via }, expect);
    // Their friend's site tells theirs after answering this one, and theirs learns who's asking only after answering
    // (C1): up to twice more, a few seconds apart, while they hadn't yet.
    for (let again = 0; again < 2 && done.error?.startsWith("Without a friend link"); again++) {
      await new Promise((resolve) => setTimeout(resolve, 4000));
      done = await handshake(env, url, origin, "/_connect/ask", { via }, expect);
    }
    if (done.error) {
      throw new Refusal(done.gone ? `${name}'s site needs a newer afterwrd before you can ask this way. Send them a friend link instead.`
        : /already|try again later|isn't theirs/i.test(done.error) ? `Couldn't ask ${name}: ${done.error}`
        : `${name}'s site didn't take the request. Perhaps they're no longer friends with ${friend.name}, or their site needs a newer afterwrd. You could ask ${friend.name} to introduce you, or send ${name} a friend link.`);
    }
    await db.prepare("DELETE FROM introductions WHERE origin = ?").bind(origin).run();
    return {};
  }
  if (groupId) {
    const group = await db.prepare("SELECT origin, remote_id FROM groups WHERE id = ? AND joined_at IS NOT NULL").bind(Number(groupId)).first();
    if (!group) throw new Refusal("That group isn't here any more.");
    via = { group: group.origin, id: group.remote_id };
  } else {
    const made = await liveIntroduction(db, origin);
    if (!made) throw new Refusal("That introduction isn't here any more.");
    via = { introduction: true };
    name = made.name;
  }
  let done = await handshake(env, url, origin, "/_connect/ask", { via });
  // Their site learns who's asking (this site's identity) only after answering, and checks a group reason against the
  // group's member list it keeps, asking the group for it again only after answering (reasonFor): once more, a few
  // seconds later, in case that's what it was waiting for.
  for (let again = 0; again < 2 && done.error?.startsWith("Without a friend link"); again++) {
    await new Promise((resolve) => setTimeout(resolve, 4000));
    done = await handshake(env, url, origin, "/_connect/ask", { via });
  }
  if (done.error) {
    throw new Refusal(done.gone ? `${name}'s site needs a newer afterwrd before you can ask this way. Send them a friend link instead.`
      : `Couldn't ask ${name}: ${done.error}`);
  }
  // Asking someone answers any introduction to them (and, in handshake, takes back having turned them down).
  await db.prepare("DELETE FROM introductions WHERE origin = ?").bind(origin).run();
  return {};
}

const NOT_INTRODUCIBLE = "You can introduce friends once you've seen their posts here (they've approved you too).";

/**
 * Introduces friend `id` to another friend (`to`), with a note: both their sites are told. Returns { friend, other,
 * trouble } (the two, and what went wrong telling either; both going wrong is a failure too, shown as such).
 */
export async function introduceFriend(env, origin, id, { to, note }) {
  // Friends both ways: their sites have answered this one, so they've approved the owner here too.
  const friends = await introducible(env.DB);
  const friend = friends.find((c) => c.id === id);
  if (!friend) throw new Refusal(NOT_INTRODUCIBLE, 404);
  const others = friends.filter((c) => c.id !== id);
  const other = others.find((c) => c.id === to);
  if (!other) throw new Refusal("Choose who to introduce them to.", 400);
  note = note.replace(/\r\n?/g, "\n").trim().slice(0, MAX_NOTE);
  const tell = (whom, about) => callFriend(env, origin, whom.origin, "/_p/introduce",
    { body: { type: "Introduce", origin: about.origin, name: about.name, ...(note && { content: note }) } });
  const told = await Promise.allSettled([tell(friend, other), tell(other, friend)]);
  const trouble = told.map((t, i) => t.status === "rejected" && `${[friend, other][i].name}'s site: ${t.reason.status === 404
    ? "it needs a newer afterwrd first" : t.reason.message}`).filter(Boolean);
  return { friend, other, trouble };
}

/** Friends both ways (their sites have answered this one, so they've approved the owner here too), by name. */
const introducible = async (db) => (await db.prepare(`SELECT * FROM connections WHERE connected_at IS NOT NULL
  AND approved_at IS NOT NULL AND reached_at IS NOT NULL ORDER BY name COLLATE NOCASE`).all()).results;

const TOGETHER_MAX = 10; // people introduced to each other at once (each site takes 20 introductions a day from one friend)

/**
 * Several friends introduced to each other, as if each pair had been: nothing is made or kept here. Each call
 * {to, others, note} tells one of them (to) about each of the rest; the page calls it once for each person chosen, so
 * a call never needs more than TOGETHER_MAX - 1 of the 50 calls to other sites a request gets.
 */
export async function introduceTogether(env, origin, body) {
  const friends = await introducible(env.DB);
  const byId = new Map(friends.map((c) => [c.id, c]));
  const friend = byId.get(Number(body.to));
  const ids = [...new Set(Array.isArray(body.others) ? body.others.map(Number) : [])].filter((id) => id !== friend?.id);
  const others = ids.map((id) => byId.get(id)).filter(Boolean);
  if (!friend || !others.length || others.length !== ids.length) throw new Refusal("Choose friends who've approved you too.", 400);
  if (others.length > TOGETHER_MAX - 1) throw new Refusal(`Up to ${TOGETHER_MAX} people at a time.`, 400);
  const note = String(body.note ?? "").replace(/\r\n?/g, "\n").trim().slice(0, MAX_NOTE);
  const told = await Promise.allSettled(others.map((about) => callFriend(env, origin, friend.origin, "/_p/introduce",
    { body: { type: "Introduce", origin: about.origin, name: about.name, ...(note && { content: note }) } })));
  const failed = told.find((t) => t.status === "rejected")?.reason;
  if (!failed) return;
  throw new Refusal(failed.status === 404 ? "their site needs a newer afterwrd first"
    : failed.status === 429 ? "their site has had a lot of introductions today; try tomorrow" : failed.message, 502);
}
