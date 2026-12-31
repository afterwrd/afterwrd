// Connecting with a friend's afterwrd site. The owner makes a one-time Connect link on /_admin/connections and
// sends it to a friend, who opens it, says where their own site is, and confirms there. Their site then makes a signed
// call (calls.js) to POST /_connect/<token>/accept here, with its owner's signed name. This site checks the call was
// signed by the identity their own address gives (/.well-known/afterwrd), and answers with its owner's signed name; their
// site checks this site's identity at this address the same way. So each site knows the other by identity, and nothing
// secret is handed over or kept: every later call between them is signed too.
// Connections are mutual: both owners read each other's posts from their own sites, on Home and on friend pages, and can
// comment on them (friendhost.js, friendcopies.js). A link only asks: the site that made it shares nothing until its
// owner approves the request on Friends, so a link passed on to someone else gets them nowhere.
// This file is the link and what another site may do with it, and the owner's Friends routes; the friendship itself
// (asking, approving, removing: friendship.js) and introductions (introductions.js) are next to it.
// Links made with "Invite to afterwrd" on Friends (POST …/invite) are for one person in the Facebook download, last
// 30 days, and link the new friend to that person when approved.
//
// Asking without a link: the same handshake, sent to POST /_connect/ask instead of a link's accept, and only
// accepted from someone in a group with this site's owner (checked by asking the group) or introduced to them by one
// of their friends (an introduction this site was sent: POST /_p/introduce, introductions.js). Anyone else needs a link. A
// declined request can't be made again this way; still nothing is shared until the owner approves.
//
// Asking a friend's friend: tapping the name of someone who commented on a friend's post (views/items.js)
// asks that friend's site to pass it on (POST /_p/ask-through, introductions.js). If they're its owner's friend too, it
// introduces this site to theirs, marked `asked`; then this site asks theirs as after any introduction. So no new
// kind of trust: the friend in common vouches, and nobody can ask a site who its owner's friends are.
//
// Without a session:   GET /_connect/<token>  (the page the link opens), GET …/info, POST …/accept, POST /_connect/ask
// The owner's:         GET /_admin/connections, POST …/link, GET|POST …/new?link=, POST …/<id>/disconnect,
//                      POST …/<id>/facebook (name, or none=1): which person in the Facebook download they are,
//                      POST …/ask (origin, group, through or introduction, back), GET|POST …/<id>/introduce (to, note),
//                      POST …/introductions/<n>/dismiss
import { isBlocked } from "./blocks.js";
import { backPath, safeNext } from "../owner/redirects.js";
import { connectLinkPage, messagePage } from "../views/pages.js";
import { callSite, linkTarget, siteOrigin } from "../signed/sites.js";
import { cleanName, htmlResponse, json, now, pageData, randomToken, readJson, Refusal, sha256Hex } from "../base/util.js";
import { headerMe } from "../owner/ownerheader.js";
import { confirmPage, connectionsMessage, connectionsPage, togetherPage } from "../views/connections.js";
import { rateWindow } from "../base/limits.js";
import { bodyBytes, bodyJson, siteCalling } from "../signed/caller.js";
import { ownerName, ownProfile } from "../owner/owner.js";
import { friendAskingSql } from "../copies/predicates.js";
import { takeLog } from "../base/counted.js";
import { answerFrom } from "../base/routes.js";
import { dismissIntroduction, introduceTogether, introducible, introducing, MAX_NOTE, reasonFor, TOGETHER_MAX } from "./introductions.js";
import { askToBeFriends, decideRequest, handshake, linkToFacebook, removeFriend, renameFriend, signedName } from "./friendship.js";

// A friend link lasts 30 days, enough for someone new to set up their own site first (and wait for Facebook's
// download, if they want it). It works once, and only asks: nothing is shared until its owner approves.
const LINK_SECONDS = 30 * 24 * 3600;
const LINK_RE = /^\/_connect\/([\w-]{40,100})$/;
const ASKS_WAITING = 20; // requests waiting for the owner, at most
const ASKS = { hour: 30, perSite: 5 }; // requests without a link (with a reason) in an hour, at most: overall, and from one site
const NOT_ALLOWED = "Without a friend link, you can only ask someone you're in a group with, or a friend has introduced you to.";

async function openLink(db, token) {
  return db.prepare("SELECT * FROM connect_links WHERE token_hash = ? AND used_at IS NULL AND expires_at > ?")
    .bind(await sha256Hex(token), now()).first();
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
    return action ? json({ error: message }, 404) : htmlResponse(messagePage(message, { href: "https://afterwrd.app/", label: "About afterwrd" }), 404);
  }
  if (request.method === "GET" && !action) {
    return htmlResponse(connectLinkPage(await ownerName(db), { invitedAs: link.person_name ?? null }));
  }
  if (request.method === "GET" && action === "/info") return json({ name: await ownerName(db) });
  if (request.method === "POST" && action === "/accept") return accept(request, env, url, token);
  return new Response("Not found", { status: 404 });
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
  if (!caller) return json({ error: "Couldn't confirm which site is asking." }, 400);
  const origin = caller.from;
  if (origin === url.origin) return json({ error: "That's a link to your own site." }, 400);
  const existing = await db.prepare("SELECT 1 FROM connections WHERE origin = ? AND connected_at IS NOT NULL").bind(origin).first();
  if (existing) return json({ error: "Your sites are already connected." }, 409);
  const link = await openLink(db, token);
  const spent = await db.prepare("UPDATE connect_links SET used_at = ? WHERE token_hash = ? AND used_at IS NULL")
    .bind(now(), await sha256Hex(token)).run();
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
  const counted = await takeLog(db, { table: "ask_log", value: origin, at, keep: 3600,
    perKey: [ASKS.perSite, rateWindow(3600)], overall: [ASKS.hour, rateWindow(3600)] });
  if (!counted) return json({ error: "Lots of people are asking to be friends just now. Try again later." }, 429);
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
        AND (SELECT COUNT(*) FROM connections WHERE ${friendAskingSql()}) < ?7 RETURNING id`)
      .bind(origin, name, caller.person, at, via.kind, via.name, ASKS_WAITING),
  ]);
  if (!added.results.length) return json({ error: `${await ownerName(db)} has a lot of friend requests waiting. Try again later.` }, 429);
  return json({ name: await ownerName(db), profile: await ownProfile(db) });
}

// --- the owner's side ---------------------------------------------------------------------------------------------

/**
 * What the owner's routes are given. `me`: for the header of the pages (views/nav.js ownerHeader), looked up when asked.
 * @typedef {{ request: Request, env: any, url: URL, me: () => Promise<any> }} Ctx
 */

/** @type {import("../base/routes.js").Routes<Ctx>} */
const ROUTES = [
  ["GET", at(""), async ({ env, me }) => htmlResponse(connectionsPage(pageData(env, { me: await me() })))],
  // A friend link, pasted: whose it is, then adding them.
  ["GET", at("/new"), confirmLink],
  ["POST", at("/new"), ({ env, url }) => answerJson(async () => ({ ok: true, ...await addFriendByLink(env, url.origin, url.searchParams.get("link") ?? "") }))],
  ["POST", at("/link"), async ({ env, url }) => json(await makeFriendLink(env, url.origin))],
  // An invitation for someone in the Facebook download: a friend link for them alone, and a message to send.
  ["POST", at("/invite"), async ({ request, env, url }) => {
    const { name } = await readJson(request);
    return answerJson(() => inviteFromFacebook(env, url.origin, String(name ?? "")));
  }],
  ["POST", at("/(\\d+)/(approve|decline)"), decide],
  ["POST", at("/(\\d+)/rename"), rename],
  // Asking someone to be friends without a link: someone in one of the owner's groups, or someone a friend introduced.
  ["POST", at("/ask"), askSomeone],
  // Introducing several friends to each other at once: the page, then one friend's site told about the rest per call.
  ["GET", at("/together"), async ({ env, url, me }) => htmlResponse(togetherPage(pageData(env,
    { friends: await introducible(env, url.origin), max: TOGETHER_MAX, maxNote: MAX_NOTE, me: await me() })))],
  ["POST", at("/together"), async ({ request, env, url }) => {
    const body = await readJson(request);
    return answerJson(async () => (await introduceTogether(env, url.origin, body), { ok: true }));
  }],
  // Introducing a friend to another friend: each of their sites is told about the other.
  ["GET", at("/(\\d+)/introduce"), async ({ request, env, me }, [, id]) => introducing(request, env, Number(id), await me())],
  ["POST", at("/(\\d+)/introduce"), async ({ request, env, me }, [, id]) => introducing(request, env, Number(id), await me())],
  ["POST", at("/introductions/(\\d+)/dismiss"), async ({ env, url }, [, id]) => {
    await dismissIntroduction(env, Number(id));
    return seeOther(url, url.searchParams.get("back") === "home" ? "/" : "/friend");
  }],
  ["POST", at("/(\\d+)/facebook"), whoTheyAre],
  // From Remove friend, on their page or on Friends: back to Friends.
  ["POST", at("/(\\d+)/disconnect"), async ({ env, url }, [, id]) => {
    await removeFriend(env, url.origin, Number(id));
    return seeOther(url, "/friend");
  }],
];

/** A path under /_admin/connections, as a pattern. */
function at(path) {
  return new RegExp(`^/_admin/connections${path}$`);
}
const seeOther = (url, path) => Response.redirect(`${url.origin}${path}`, 303);

/** The owner's connections: /_admin/connections and everything below it. */
export function handleConnections(request, env, url, owner) {
  return answerFrom(ROUTES, request, url, { request, env, url, me: () => headerMe(env.DB, owner) },
    () => new Response("Not found", { status: 404 }));
}

/** A friend link opened on this site: whose it is, and a button to add them. @param {Ctx} ctx */
async function confirmLink({ env, url, me }) {
  const sorry = async (message) => htmlResponse(connectionsMessage({ message, me: await me() }), 400);
  const target = parseLink(url.searchParams.get("link") ?? "", url, env);
  if (target.error) return sorry(target.error);
  try {
    const info = await callSite(target.origin, `/_connect/${target.token}/info`);
    return htmlResponse(confirmPage(pageData(env, { name: cleanName(info.name, "A friend"), origin: target.origin, me: await me() })));
  } catch (error) {
    return sorry(error.message);
  }
}

/**
 * Someone asked to be friends: approve or decline. From Home's line (?back=home) it goes back to Home, from a group's
 * members to there (?back=<path>); otherwise to Friends.
 * @param {Ctx} ctx @param {string[]} match
 */
async function decide({ env, url }, [, id, answer]) {
  await decideRequest(env, url.origin, Number(id), answer === "approve");
  const back = url.searchParams.get("back");
  return seeOther(url, back === "home" ? "/" : back ? safeNext(back, url) : "/friend");
}

/**
 * A friend's new signed name, which the owner chooses to call them by (names.js: until then, the name they approved).
 * @param {Ctx} ctx @param {string[]} match
 */
async function rename({ request, env, url }, [, id]) {
  const form = await request.formData().catch(() => new FormData());
  await renameFriend(env, Number(id), String(form.get("name") ?? ""));
  return seeOther(url, `/friend/${Number(id)}`);
}

/** Asking `origin` to be friends (askToBeFriends), back to the page it was asked from. @param {Ctx} ctx */
async function askSomeone({ request, env, url }) {
  const form = await request.formData().catch(() => new FormData());
  const back = backPath(form, url, "/friend");
  try {
    const asked = await askToBeFriends(env, url.origin, { origin: form.get("origin"), group: form.get("group"),
      through: form.get("through"), name: form.get("name"), person: form.get("person") });
    // A request from an invite is decided on Friends, which warns if the name isn't the one invited.
    return seeOther(url, asked.decideOnFriends ? "/friend" : back);
  } catch (error) {
    if (error instanceof Refusal) return htmlResponse(messagePage(error.message, { href: back, label: "Go back" }), error.status);
    throw error;
  }
}

/** Which person in the owner's Facebook download a friend is (a form from Friends); kept by name. @param {Ctx} ctx @param {string[]} match */
async function whoTheyAre({ request, env, url }, [, id]) {
  const form = await request.formData().catch(() => new FormData());
  await linkToFacebook(env, Number(id), { unlink: Boolean(form.get("unlink")), none: Boolean(form.get("none")),
    name: String(form.get("name") ?? "") });
  return seeOther(url, "/friend");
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

// --- actions (see util.js Refusal) -----------------------------------------------------------------------------------

/** Adds a friend from their friend link: this site asks theirs, and is approved here at once. Returns { name }. */
async function addFriendByLink(env, origin, link) {
  const here = new URL(origin);
  const target = parseLink(link, here, env);
  if (target.error) throw new Refusal(target.error, 400);
  const done = await handshake(env, here.origin, target.origin, `/_connect/${target.token}/accept`);
  if (done.error) throw new Refusal(done.error, done.status);
  return { name: done.name };
}

/** A new friend link (it works once, for 30 days), and a message to send with it: { link, message }. */
async function makeFriendLink(env, origin) {
  const db = env.DB;
  const token = randomToken();
  await db.batch([
    db.prepare("DELETE FROM connect_links WHERE expires_at < ?").bind(now()),
    db.prepare("INSERT INTO connect_links (token_hash, expires_at, created_at) VALUES (?, ?, ?)").bind(await sha256Hex(token), now() + LINK_SECONDS, now()),
  ]);
  const link = `${origin}/_connect/${token}`;
  return { link, message: `I'm on afterwrd, a small private social network where each of us has our own site, `
    + `free. Let's be friends! Already on afterwrd? Copy this link and paste it into Add a friend on your site. New `
    + `to it? Open the link, and it shows you how to set up your own. ${link}` };
}

/** A friend link for someone in the Facebook download alone (replacing one made for them before): { name, link, message }. */
async function inviteFromFacebook(env, origin, name) {
  const db = env.DB;
  const person = await db.prepare("SELECT name FROM facebook_people WHERE is_me = 0 AND name = ? COLLATE NOCASE LIMIT 1")
    .bind(name.trim()).first();
  if (!person) throw new Refusal("That name isn't in your Facebook download.", 404);
  const token = randomToken();
  await db.batch([
    db.prepare("DELETE FROM connect_links WHERE (person_name = ? AND used_at IS NULL) OR expires_at < ?").bind(person.name, now()),
    db.prepare("INSERT INTO connect_links (token_hash, expires_at, person_name, created_at) VALUES (?, ?, ?, ?)")
      .bind(await sha256Hex(token), now() + LINK_SECONDS, person.name, now()),
  ]);
  const link = `${origin}/_connect/${token}`;
  const first = person.name.split(" ")[0];
  const message = `Hi ${first}, I've moved my posts and photos to afterwrd, a small private social network where each `
    + `of us has our own site, free. Let's be friends! Open this link, and it shows you how to set up your own first. `
    + `(Already on afterwrd? Copy the link and paste it into Add a friend on your site.) ${link}`;
  return { name: person.name, link, message };
}

function parseLink(link, url, env) {
  const target = linkTarget(link, url, env, LINK_RE);
  if ("problem" in target) {
    return { error: target.problem === "own" ? "That's a link to your own site. Send it to a friend instead."
      : "That isn't a friend link. It should look like https://…/_connect/…" };
  }
  return { origin: target.origin, token: target.token };
}

