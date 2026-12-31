// Connecting with a friend's afterwrd site. The owner makes an invite on /_admin/connections (invites.js: a short link,
// which is also a code to read out) and sends it to a friend, who opens it and goes on to their own site, or pastes or
// types it there, and presses Be friends. Their site then makes a signed call (calls.js) to POST /_connect/<token>/accept
// here, with its owner's signed name. This site checks the call was signed by the identity their own address gives
// (/.well-known/afterwrd), and answers with its owner's signed name; their site checks this site's identity at this
// address the same way. So each site knows the other by identity, and nothing secret is handed over or kept: every later
// call between them is signed too.
// Connections are mutual: both owners read each other's posts from their own sites, on Home and on friend pages, and can
// comment on them (friendhost.js, friendcopies.js). Sending an invite is the owner's yes: it works once, for a week, and
// whoever uses it is a friend at once. Home then says who did, with a way to remove them (views/notices.js), as an invite
// passed on, or seen by someone else, works for them too.
// Two kinds only ask, and wait for the owner to approve on Home or Friends, with nothing shared until then: a link made by
// 3.2 or before, whose owner was told so; and an invite made for one person in the Facebook download ("Invite" on Friends,
// POST …/invite) used by someone going by another name. The friend one of those makes is linked to that person.
//
// Asking without a link: the same handshake, sent to POST /_connect/ask instead of a link's accept, and only
// accepted from someone in a group with this site's owner (checked by asking the group) or introduced to them by one
// of their friends (an introduction this site was sent: POST /_p/introduce, introductions.js). Anyone else needs an invite. A
// declined request can't be made again this way; still nothing is shared until the owner approves.
//
// Asking a friend's friend: tapping the name of someone who commented on a friend's post (views/items.js)
// asks that friend's site to pass it on (POST /_p/ask-through, introductions.js). If they're its owner's friend too, it
// introduces this site to theirs, marked `asked`; then this site asks theirs as after any introduction. So no new
// kind of trust: the friend in common vouches, and nobody can ask a site who its owner's friends are.
//
// Without a session:   GET /f/<code>  (the page an invite opens; GET /_connect/<token> is the same), GET /_connect/<token>/info,
//                      POST …/accept, POST /_connect/ask
// The owner's:         GET /_admin/connections, POST …/link, GET|POST …/new?link=, POST …/<id>/disconnect,
//                      POST …/<id>/seen (Home's "you're friends now" put away),
//                      POST …/<id>/facebook (name, or none=1): which person in the Facebook download they are,
//                      POST …/ask (origin, group, through or introduction, back), GET|POST …/<id>/introduce (to, note),
//                      POST …/introductions/<n>/dismiss
import { isBlocked } from "./blocks.js";
import { backPath, safeNext } from "../owner/redirects.js";
import { connectLinkPage, messagePage } from "../views/pages.js";
import { callSite, siteOrigin } from "../signed/sites.js";
import { cleanName, DAY, htmlResponse, json, now, pageData, readJson, Refusal, sha256Hex } from "../base/util.js";
import { headerMe } from "../owner/ownerheader.js";
import { confirmPage, connectionsMessage, connectionsPage, togetherPage } from "../views/connections.js";
import { rateWindow } from "../base/limits.js";
import { bodyBytes, bodyJson, siteCalling } from "../signed/caller.js";
import { ownerName, ownProfile } from "../owner/owner.js";
import { fold } from "../signed/names.js";
import { friendAskingSql, friendSql } from "../copies/predicates.js";
import { inviteWords, isCode, newCode, readInvite, tokenOf } from "./invites.js";
import { takeLog } from "../base/counted.js";
import { answerFrom } from "../base/routes.js";
import { dismissIntroduction, introduceTogether, introducible, introducing, MAX_NOTE, reasonFor, TOGETHER_MAX } from "./introductions.js";
import { approve, askToBeFriends, decideRequest, handshake, linkToFacebook, removeFriend, renameFriend, signedName } from "./friendship.js";

// An invite lasts a week: it's the owner's yes, so it isn't left lying about, and someone new can still set up their own
// site first.
const LINK_SECONDS = 7 * DAY;
const ASKS_WAITING = 20; // requests waiting for the owner, at most
const ASKS = { hour: 30, perSite: 5 }; // requests without a link (with a reason) in an hour, at most: overall, and from one site
const NOT_ALLOWED = "Without an invite, you can only ask someone you're in a group with, or a friend has introduced you to.";

async function openLink(db, token) {
  return db.prepare("SELECT * FROM connect_links WHERE token_hash = ? AND used_at IS NULL AND expires_at > ?")
    .bind(await sha256Hex(token), now()).first();
}

// --- the link, opened by a friend (no session) ---------------------------------------------------------------

export async function handleConnectLink(request, env, url) {
  if (url.pathname === "/_connect/ask") {
    return request.method === "POST" ? ask(request, env, url) : new Response("Not found", { status: 404 });
  }
  const [, token, action] = url.pathname.startsWith("/f/") ? [null, tokenOf(url.pathname.slice(3).replace(/\/$/, "")), null]
    : /^\/_connect\/([\w-]{40,100})(\/info|\/accept)?$/.exec(url.pathname) ?? [];
  const db = env.DB;
  const link = token && await openLink(db, token);
  if (!link) {
    const message = "This invite has been used, or has run out. Ask your friend for a new one, and if you haven't used it yourself, tell them: someone else may have.";
    return action ? json({ error: message }, 404) : htmlResponse(messagePage(message, { href: "https://afterwrd.app/", label: "About afterwrd" }), 404);
  }
  if (request.method === "GET" && !action) {
    // Handed on as every site takes it (invites.js): the visitor's own may be an older one.
    return htmlResponse(connectLinkPage(await ownerName(db), { link: `${url.origin}/_connect/${token}`,
      code: isCode(token) ? inviteWords(url.origin, token.slice(0, 10)).code : null, invitedAs: link.person_name ?? null }));
  }
  if (request.method === "GET" && action === "/info") return json({ name: await ownerName(db) });
  if (request.method === "POST" && action === "/accept") return accept(request, env, url, token);
  return new Response("Not found", { status: 404 });
}

/**
 * Someone using an invite: their site's signed call, with their signed profile. They're friends at once, the invite being
 * the owner's yes, except by one that only asks (see the top): then they're connected but waiting for the owner to
 * approve (approved_at), with nothing shared until then. `via_kind` 'invite' is Home still saying so (inviteSeen).
 */
async function accept(request, env, url, token) {
  const db = env.DB;
  const bytes = await bodyBytes(request);
  if (!bytes) return json({ error: "That's too big." }, 413);
  if (!(await openLink(db, token))) return json({ error: "This invite has already been used." }, 404);
  const caller = await siteCalling(request, env, url, bytes);
  if (!caller) return json({ error: "Couldn't confirm which site is asking." }, 400);
  const origin = caller.from;
  if (origin === url.origin) return json({ error: "That's an invite to your own site." }, 400);
  const existing = await db.prepare("SELECT 1 FROM connections WHERE origin = ? AND connected_at IS NOT NULL").bind(origin).first();
  if (existing) return json({ error: "Your sites are already connected." }, 409);
  const link = await openLink(db, token);
  const spent = await db.prepare("UPDATE connect_links SET used_at = ? WHERE token_hash = ? AND used_at IS NULL")
    .bind(now(), await sha256Hex(token)).run();
  if (!link || !spent.meta.changes) return json({ error: "This invite has already been used." }, 404);
  const asked = bodyJson(bytes);
  // Someone the owner's blocked (blocks.js): as if the link had gone, and nothing kept.
  if (await isBlocked(db, caller.person)) return json({ error: "This invite has already been used." }, 404);
  const name = await signedName(env, caller.person, asked.profile, asked.name);
  const madeFor = link.person_name == null ? null : String(link.person_name);
  const friends = isCode(token) && (madeFor === null || fold(madeFor) === fold(name));
  const at = now();
  const added = await db.batch([
    db.prepare("DELETE FROM connections WHERE origin = ?").bind(origin),
    db.prepare(`INSERT INTO connections (origin, name, identity, created_at, connected_at, invited_as)
      VALUES (?, ?, ?, ?, ?, ?) RETURNING *`).bind(origin, name, caller.person, at, at, madeFor),
  ]);
  if (friends) await approve(env, added[1].results[0], { byInvite: true });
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
  // An invite, pasted, typed or opened: whose it is, then being friends.
  ["GET", at("/new"), confirmLink],
  ["POST", at("/new"), ({ env, url }) => answerJson(async () => ({ ok: true, ...await addFriendByLink(env, url.origin, url.searchParams.get("link") ?? "") }))],
  ["POST", at("/link"), async ({ env, url }) => json(await makeFriendLink(env, url.origin))],
  // An invite for someone in the Facebook download alone.
  ["POST", at("/invite"), async ({ request, env, url }) => {
    const { name } = await readJson(request);
    return answerJson(() => inviteFromFacebook(env, url.origin, String(name ?? "")));
  }],
  ["POST", at("/(\\d+)/(approve|decline)"), decide],
  // Home's "you're friends now" (someone used an invite), put away.
  ["POST", at("/(\\d+)/seen"), async ({ env, url }, [, id]) => {
    await env.DB.prepare(`UPDATE connections SET via_kind = NULL WHERE id = ? AND via_kind = 'invite' AND ${friendSql()}`).bind(Number(id)).run();
    return seeOther(url, "/");
  }],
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

/**
 * An invite on the owner's own site: whose it is, and a button to be friends. Come from another site (the page an invite
 * opens, by way of afterwrd.app/invite/), nothing is asked of the site that made it until the button is pressed, and it's
 * named as the link says, which is all its own answer would be worth: otherwise any page could send the owner here and,
 * by the call that made, learn whose site this is. `name` is always there on that way, so it holds after signing in too.
 * @param {Ctx} ctx
 */
async function confirmLink({ request, env, url, me }) {
  const sorry = async (message) => htmlResponse(connectionsMessage({ message, me: await me() }), 400);
  const said = url.searchParams.get("name");
  const fromElsewhere = ["cross-site", "same-site"].includes(request.headers.get("Sec-Fetch-Site") ?? "");
  try {
    const target = parseLink(url.searchParams.get("link") ?? "", url, env);
    const name = said !== null || fromElsewhere ? cleanName(said, "")
      : cleanName((await callSite(target.origin, `/_connect/${target.token}/info`)).name, "A friend");
    return htmlResponse(confirmPage(pageData(env, { name, origin: target.origin, me: await me() })));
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

/** Uses a friend's invite: this site asks theirs, and they're approved here at once. Returns { name }. */
async function addFriendByLink(env, origin, link) {
  const here = new URL(origin);
  const target = parseLink(link, here, env);
  const done = await handshake(env, here.origin, target.origin, `/_connect/${target.token}/accept`);
  if (done.error) throw new Refusal(done.error, done.status);
  return { name: done.name };
}

/** What the owner is given to send: the link, the code to read out, and a message with the link in it. */
function toSend(origin, code, hello = "") {
  const words = inviteWords(origin, code);
  return { ...words, message: `${hello ? `${hello}, be` : "Be"} friends with me on afterwrd: ${words.link}` };
}

/** A new invite (it works once, for a week): { link, code, message }. */
async function makeFriendLink(env, origin) {
  const db = env.DB;
  const code = newCode();
  await db.batch([
    db.prepare("DELETE FROM connect_links WHERE expires_at < ?").bind(now()),
    db.prepare("INSERT INTO connect_links (token_hash, expires_at, created_at) VALUES (?, ?, ?)")
      .bind(await sha256Hex(String(tokenOf(code))), now() + LINK_SECONDS, now()),
  ]);
  return toSend(origin, code);
}

/** An invite for someone in the Facebook download alone (replacing one made for them before): { name, link, code, message }. */
async function inviteFromFacebook(env, origin, name) {
  const db = env.DB;
  const person = await db.prepare("SELECT name FROM facebook_people WHERE is_me = 0 AND name = ? COLLATE NOCASE LIMIT 1")
    .bind(name.trim()).first();
  if (!person) throw new Refusal("That name isn't in your Facebook download.", 404);
  const code = newCode();
  await db.batch([
    db.prepare("DELETE FROM connect_links WHERE (person_name = ? AND used_at IS NULL) OR expires_at < ?").bind(person.name, now()),
    db.prepare("INSERT INTO connect_links (token_hash, expires_at, person_name, created_at) VALUES (?, ?, ?, ?)")
      .bind(await sha256Hex(String(tokenOf(code))), now() + LINK_SECONDS, person.name, now()),
  ]);
  return { name: person.name, ...toSend(origin, code, `Hi ${person.name.split(" ")[0]}`) };
}

/** An invite the owner pasted, typed or opened (readInvite); refuses, in words to show, anything else. */
function parseLink(link, url, env) {
  const target = readInvite(link, url, env);
  if ("problem" in target) {
    throw new Refusal(target.problem === "own" ? "That's your own invite. Send it to a friend instead."
      : "That isn't an invite. Paste the link your friend sent (or their whole message), or type their code: it starts with the name of their site.");
  }
  return target;
}
