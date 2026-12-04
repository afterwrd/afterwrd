// Groups, from a person's site. Each group is its own Worker (groups.js); this site reads it from there in calls signed
// by this site (calls.js), keeps copies of its newest posts (groupcopies.js), and passes on what the owner here signs
// there: their posts and comments, and, if they run the group, their decisions (groupjoin.js). Everything a group sends
// is checked here and turned into plain shapes for the pages, as with friends' sites.
//
// Joining: the owner opens an invite link (/_join/<token> on the group's site), which brings them to
// /groups/join?link=… here to confirm; their browser signs a `join`, and this site sends it to the group's
// /_join/<token>/accept (groupjoin.js). Starting a group (groupsites.js) ends with /_group/claim instead, then the
// owner's passkey signs the group's identity (groupidentity.js).
//
// What a group's site may ask of this one (signed by the group: groupjoin.js signedGroup):
//   POST /_member/removed     the group removed this site, or turned down its request
//   POST /_p/notes            a note about its posts, or its closing (groupcopies.js receiveGroupNote, via notes.js)
// The owner's own actions, from their pages (views/groups.js):
//   POST /_groups/join(/point)            {link, sent}: asking to join (groupjoin.js)
//   POST /_groups/create/…                starting a group (groupsites.js)
//   POST /_groups/<id>/items              a new post or event (groupcopies.js)
//   POST /_groups/<id>/items/<item>/records   a record on one (groupcopies.js)
//   POST /_groups/<id>/point, …/records   the members list: approving, removing, roles, leaving and (its owner)
//                                         closing it (groupjoin.js)
//   Running a group (its admins): POST /_groups/<id>/link (JSON), /_groups/<id>/about (name, about), /_groups/<id>/here;
//   its owner: /_groups/<id>/delete once it's closed and gone (groupsites.js), /_groups/<id>/identity/(start|finish)
//   and /_groups/<id>/key/(start|finish)
//   POST /_groups/<id>/forget             a group that isn't set up, or one that's closed and gone: off the list here
// A group with no identity (one this site started whose setting up didn't finish) is never asked anything.
import { MAX_GROUP_LABELS, readLabels } from "../public/static/labels.js";
import { relayLike } from "./likes.js";
import { groupId } from "../public/static/activity.js";
import { safeNext } from "./auth.js";
import { ALBUM_RE, cleanName, closedGroup, MAX_ALBUM_TITLE, MAX_ALBUMS, MAX_GROUP_ABOUT, MAX_GROUP_NAME, MAX_GROUP_PHOTOS, MAX_GROUP_RULES, MAX_PINNED } from "./groups.js";
import { handleGroupSites } from "./groupsites.js";
import { handleGroupIdentity } from "./groupidentity.js";
import { callFriend } from "./calls.js";
import { outbox } from "./outbox.js";
import { checkedMembers, joinPoint, joinSigned, membersPoint, relayGroupRecord, signedGroup, waitingPoint } from "./groupjoin.js";
import { keptList } from "./threads.js";
import { MemberRules } from "./members.js";
import { ID_RE, ownHost } from "./items.js";
import { checkRoles, postSigned, relayToGroup } from "./groupcopies.js";
import { lookupsWith } from "./friendcopies.js";
import { identityState, learnPeopleIn, signersIn } from "./identities.js";
import { checkRecord } from "./records.js";
import { checkHead, headOf } from "./lists.js";
import { ownOrigin } from "./keys.js";
import { messagePage } from "./views/pages.js";
import { callSite, ownerName, siteOrigin } from "./sites.js";
import { html, json, now, Refusal } from "./util.js";

// People kept from a group's list of them (its members, or those to mention): what it sends is only trusted so far.
// Well above any group's cap (groups.js maxMembers): cut short, admins couldn't see or let in anyone past the end.
const MAX_LISTED = 5000;
const LINK_RE = /^\/_join\/([\w-]{40,100})$/;
const ROLES = ["owner", "admin", "member"];
const unexpected = () => new Error("Their site sent something unexpected.");
export const isAdmin = (group) => group.role === "owner" || group.role === "admin";

// --- reading what a group's site sends -----------------------------------------------------------------------------------

const text = (v, max) => (typeof v === "string" && v.length <= max ? v : null);
const count = (n) => (Number.isSafeInteger(n) && n > 0 ? n : null);
const seconds = (iso) => { const t = typeof iso === "string" ? Date.parse(iso) : NaN; return Number.isFinite(t) ? Math.floor(t / 1000) : null; };

/** Someone, as a group names them: a name, and the site they're from (if it's a proper site address). */
function person(p, env) {
  const name = text(p?.name, 100)?.trim() || null;
  const from = typeof p?.id === "string" ? siteOrigin(p.id.replace(/\/$/, ""), env) : null;
  return { name, from };
}

/** The group itself, from the context of what its site sends; it must be the group asked for. */
export function parseGroup(g, site, n, env) {
  if (g?.type !== "Group" || g.id !== groupId(site, n)) throw unexpected();
  const waiting = g["afterwrd:waiting"];
  const owner = person(g.attributedTo, env);
  return {
    name: text(g.name, 300)?.trim() || "A group", about: text(g.about ?? g.summary, 2000), rules: text(g["afterwrd:rules"], 2000),
    owner: owner.name, ownerFrom: owner.from, members: count(g["afterwrd:members"]) ?? 1,
    role: ROLES.includes(g["afterwrd:role"]) ? g["afterwrd:role"] : "member",
    waiting: Number.isSafeInteger(waiting) && waiting >= 0 ? waiting : 0,
    // Mentions (mentions.js): its members, to pick from, and whether the owner here may use @here, and anyone may.
    people: (Array.isArray(g["afterwrd:people"]) ? g["afterwrd:people"].slice(0, MAX_LISTED) : [])
      .map((p) => ({ ...person(p, env), person: /^[A-Za-z0-9_-]{43}$/.test(p?.["afterwrd:person"] ?? "") ? p["afterwrd:person"] : null }))
      .filter((p) => p.name && p.from).map((p) => ({ name: p.name, origin: p.from, ...(p.person && { person: p.person }) })),
    // The labels members may put on posts there (public/static/labels.js), as its admins set them.
    labels: readLabels(Array.isArray(g["afterwrd:labels"]) ? g["afterwrd:labels"] : [], MAX_GROUP_LABELS) ?? [],
    mayHere: g["afterwrd:mayHere"] === true,
    // Posts its admins have pinned to the top of its page, newest pin first: the group's word, each post checked as it's shown.
    pinned: [...new Set((Array.isArray(g["afterwrd:pinned"]) ? g["afterwrd:pinned"] : []).filter((id) => /^[A-Za-z0-9_-]{43}$/.test(id ?? "")))].slice(0, MAX_PINNED),
    hereAnyone: g["afterwrd:hereAnyone"] === true,
    // Its albums (section 10.16), newest first: the group's word, like its name.
    albums: (Array.isArray(g["afterwrd:albums"]) ? g["afterwrd:albums"].slice(0, MAX_ALBUMS) : [])
      .filter((a) => ALBUM_RE.test(a?.id ?? "") && text(a?.name, MAX_ALBUM_TITLE)?.trim())
      .map((a) => ({ id: a.id, name: a.name.trim(), by: /^[A-Za-z0-9_-]{43}$/.test(a["afterwrd:by"] ?? "") ? a["afterwrd:by"] : null })),
    // How many photos a post there may have, as the group says (never more than this site allows).
    maxPhotos: Number.isSafeInteger(g["afterwrd:maxPhotos"]) && g["afterwrd:maxPhotos"] >= 1 ? Math.min(g["afterwrd:maxPhotos"], MAX_GROUP_PHOTOS) : MAX_GROUP_PHOTOS,
    // Closed by its owner (step 6e): the fingerprint of their signed `close`, as the group says. Only the close itself, checked,
    // closes it here (groupcopies.js groupClosed; membersAgain): never the group's word.
    closedBy: /^[A-Za-z0-9_-]{43}$/.test(g["afterwrd:close"] ?? "") ? g["afterwrd:close"] : null,
  };
}

/** Who's in a group; for an admin, with requests to join and the numbers to act on everyone by. */
export function parseGroupMembers(data, site, n, env) {
  const items = Array.isArray(data?.items) ? data.items.slice(0, MAX_LISTED) : [];
  return {
    group: parseGroup(data?.context, site, n, env),
    members: items.map((m) => ({
      ...person(m, env), role: ROLES.includes(m?.["afterwrd:role"]) ? m["afterwrd:role"] : "member",
      id: Number.isSafeInteger(m?.["afterwrd:member"]) ? m["afterwrd:member"] : null, waiting: m?.["afterwrd:waiting"] === true,
      // Who they are, and their join: what a signed decision about them names.
      person: /^[A-Za-z0-9_-]{43}$/.test(m?.["afterwrd:person"] ?? "") ? m["afterwrd:person"] : null,
      join: /^[A-Za-z0-9_-]{43}$/.test(m?.["afterwrd:join"] ?? "") ? m["afterwrd:join"] : null,
    })).filter((m) => m.name),
    // For admins: who's been removed, and can't ask again until an admin lets them (docs/safety-plan.md 3.4).
    removed: (Array.isArray(data?.["afterwrd:removed"]) ? data["afterwrd:removed"].slice(0, 200) : [])
      .filter((r) => /^[A-Za-z0-9_-]{43}$/.test(r?.["afterwrd:person"] ?? ""))
      .map((r) => ({ person: r["afterwrd:person"], name: cleanName(r.name), at: seconds(r["afterwrd:removedAt"]) })),
  };
}

// --- loading a group for its pages -----------------------------------------------------------------------------------------

/** A call to a group's site, signed by this site (calls.js). Only groups with an identity are called. */
// A group's whole members list (groupmembers.js signedMembers): every join and approval, with each member's identity
// and delegation, about 4.6 MB at 1,000 members (the scale run found 509 members past the usual 2 MB). Fetched
// whole the first time a member's site checks it; after that, only what's new (groupjoin.js checkedMembers).
const MEMBERS_REPLY = 8_000_000;
const call = async (env, group, path, body) => {
  if (!group.identity) throw new Refusal("This group isn't set up, so it can't be asked anything.");
  return callFriend(env, await ownOrigin(env.DB), String(group.origin), path, { ...(body !== undefined && { body }), timeout: 25_000,
    ...(/^\/_group\/(admin\/)?members(\/list)?(\?|$)/.test(path) && { maxReply: MEMBERS_REPLY }) });
};

/**
 * Tells every group the owner's in that their identity has changed (keys.js appendDocument: a passkey, the recovery
 * code, a change of address or its cancelling), so each fetches it again from here (groupmembers.js identityAgain).
 * The first GROUPS_AT_ONCE now; any more from the outbox's alarm, as many at a time (a request may call only 50 other
 * sites on the free plan, so more than that at once would leave some never told: security review 2026-12, C5c-08).
 */
export async function tellGroupsIdentity(env) {
  const { more } = await tellGroupsAfter(env, 0, GROUPS_AT_ONCE);
  if (more !== null) await outbox(env).tellGroupsAfter(more);
}
const GROUPS_AT_ONCE = 40;

/**
 * tellGroupsIdentity for at most `limit` groups after group `after` (by id): {told, more}, `more` the last one told if
 * there may be others after it, else null.
 * @param {Env} env @param {number} after @param {number} limit
 */
export async function tellGroupsAfter(env, after, limit) {
  const [{ results }, own] = await env.DB.batch([
    env.DB.prepare(`SELECT id, origin, identity FROM groups WHERE joined_at IS NOT NULL AND identity IS NOT NULL AND closed_at IS NULL
      AND id > ? ORDER BY id LIMIT ?`).bind(after, limit),
    env.DB.prepare("SELECT json_array_length(chain) AS length FROM own_identity WHERE id = 1"),
  ]);
  const length = Number(/** @type {any} */ (own.results[0])?.length ?? 0);
  const groups = /** @type {any[]} */ (results);
  await Promise.all(groups.map((g) => call(env, g, "/_group/member/identity", { length }).catch(() => null)));
  return { told: groups.length, more: groups.length === limit ? Number(groups.at(-1).id) : null };
}

/**
 * Keeps a group's name, owner, our role, pins and albums up to date, from what it just said: the group's word, for its
 * pages (what it lets anyone do there, it decides). Whether it's closed is never taken from it (groupClosed), and our
 * role is checked against what's signed before this site does anything on its own because of it (signedRole).
 */
export async function refresh(db, group, info) {
  const pinned = JSON.stringify(info.pinned ?? []);
  const albums = JSON.stringify(info.albums ?? []);
  if (info.name === group.name && info.about === group.about && info.role === group.role && (info.owner ?? group.host_name) === group.host_name
    && pinned === (group.pinned ?? "[]") && albums === (group.albums ?? "[]")) return;
  Object.assign(group, { name: info.name, about: info.about, role: info.role, host_name: info.owner ?? group.host_name, pinned, albums });
  await db.prepare("UPDATE groups SET name = ?, about = ?, role = ?, host_name = ?, pinned = ?, albums = ? WHERE id = ?")
    .bind(group.name, group.about, group.role, group.host_name, pinned, albums, group.id).run();
}

const MEMBERS_AGAIN_SECONDS = 86400;

/**
 * The group's members list read again and checked (groupjoin.js checkedMembers), when the group says something only
 * that list can show (that its owner closed it; that the owner here is an admin) and what this site keeps doesn't say
 * so: at most once a day a group, or a group could have this site read it every time it asks. A close found there is
 * kept, as its note would have been (groupcopies.js groupClosed). Returns what checkedMembers does, or null.
 * @param {Env} env @param {Row<"groups">} group
 */
async function membersAgain(env, group) {
  const at = now();
  const claimed = await env.DB.prepare("UPDATE groups SET members_checked_at = ? WHERE id = ? AND COALESCE(members_checked_at, 0) <= ?")
    .bind(at, group.id, at - MEMBERS_AGAIN_SECONDS).run();
  if (!claimed.meta.changes) return null;
  const checked = await checkedMembers(env, group, (path) => call(env, group, path)).catch(() => null);
  if (!checked) return null;
  const close = [...((await keptList(env.DB, String(group.identity))) ?? []), ...checked.entries].find((e) => e.record?.kind === "close");
  if (close && Number.isSafeInteger(close.taken) && ID_RE.test(close.fp ?? "")) {
    await env.DB.prepare("UPDATE groups SET closed_at = ?, closed_by = ? WHERE id = ? AND closed_by IS NULL").bind(close.taken, close.fp, group.id).run();
  }
  return checked;
}

/**
 * A group that says its owner has closed it, when this site hasn't had their signed close (its note didn't arrive):
 * looked for on its members list (at most once a day: membersAgain).
 * @param {Env} env @param {Row<"groups">} group
 */
export const lookForClose = (env, group) => membersAgain(env, group);

/**
 * The owner here's role in `group` as what's signed says, never on the group's word alone: "owner" if the group's
 * identity names them; "admin" if its members list, as this site checked it, says its owner made them one (read again
 * from the group at most once a day, when the group says so and what's kept doesn't); otherwise "member".
 * @param {Env} env @param {Row<"groups">} group @returns {Promise<"owner" | "admin" | "member">}
 */
export async function signedRole(env, group) {
  const host = group.identity ? String(group.identity) : null;
  const state = host && (await identityState(env, host));
  const owner = state?.current.owner ? String(state.current.owner) : null;
  if (!host || !owner) return "member";
  const me = await ownHost(env);
  if (owner === me.person) return "owner";
  const kept = await keptList(env.DB, host);
  if (kept && (await new MemberRules({ host, list: host, owner }).carryOn(kept)).roleOf(me.person) === "admin") return "admin";
  if (!isAdmin(group)) return "member";
  const checked = await membersAgain(env, group);
  return checked?.rules.roleOf(me.person) === "admin" ? "admin" : "member";
}

/** Who's in a group, as it says; for an admin, everyone, with requests to join. */
export async function loadMembers(env, group) {
  const data = parseGroupMembers(await call(env, group, isAdmin(group) ? "/_group/admin/members" : "/_group/members"),
    group.origin, group.remote_id, env);
  await refresh(env.DB, group, data.group);
  return data;
}

// --- joining ---------------------------------------------------------------------------------------------------------

function parseLink(link, url, env) {
  let parsed;
  try {
    parsed = new URL(link.trim());
  } catch {
    throw new Error("That isn't a group invite link. It should look like https://…/_join/…");
  }
  const origin = siteOrigin(parsed.origin, env);
  const match = LINK_RE.exec(parsed.pathname);
  if (!origin || !match) throw new Error("That isn't a group invite link. It should look like https://…/_join/…");
  if (origin === url.origin) throw new Error("That link is to this site, not a group.");
  return { origin, token: match[1] };
}

/** What the group an invite link is for says about itself, to show before joining, and to sign a join by. */
export async function linkInfo(env, url, link) {
  const target = parseLink(link, url, env);
  const info = await callSite(target.origin, `/_join/${target.token}/info`);
  const id = Number(info.id);
  if (!Number.isSafeInteger(id) || id <= 0) throw unexpected();
  const joined = await env.DB.prepare("SELECT id FROM groups WHERE origin = ? AND remote_id = ? AND joined_at IS NOT NULL")
    .bind(target.origin, id).first();
  const person = typeof info.person === "string" && /^[A-Za-z0-9_-]{43}$/.test(info.person) ? info.person : null;
  if (!person) throw new Refusal("That group's site needs updating before anyone can join it. Its owner can update it from their Update page.");
  const members = info.members && Number.isSafeInteger(info.members.n) && /^[A-Za-z0-9_-]{43}$/.test(info.members.h ?? "")
    ? { n: info.members.n, h: info.members.h } : null;
  return { ...target, id, name: cleanName(info.name, "A group"), about: text(info.about, 2000), rules: text(info.rules, 2000), owner: cleanName(info.owner), joined: joined?.id ?? null,
    person, members };
}

/**
 * Claims a group whose Worker this site has just made (groupsites.js): its row here holds the setup code the Worker
 * was made with, sent in a call signed by this site. Returns the group's id here.
 */
export async function claimGroup(env, url, id) {
  const db = env.DB;
  const group = await db.prepare("SELECT * FROM groups WHERE id = ? AND joined_at IS NULL AND origin IS NOT NULL AND setup IS NOT NULL")
    .bind(Number(id)).first();
  if (!group) throw new Error("That group isn't waiting to be set up.");
  const reply = await callFriend(env, url.origin, String(group.origin), "/_group/claim", {
    body: { setup: group.setup, name: group.name, about: group.about, owner: await ownerName(db) }, timeout: 25_000,
  });
  if (Number(reply.id) !== Number(group.remote_id)) throw unexpected();
  const row = await db.prepare(`UPDATE groups SET name = ?, about = ?, host_name = ?, setup = NULL, role = 'owner', joined_at = ?
    WHERE id = ? AND joined_at IS NULL RETURNING id`)
    .bind(cleanName(reply.name, "A group"), text(reply.about, 2000), cleanName(reply.owner), now(), group.id).first();
  if (!row) throw unexpected();
  return Number(row.id);
}

// --- the owner's part in a group (actions: see util.js Refusal) -----------------------------------------------------------

/**
 * One of the owner's groups by its id here (or, `unfinished`, one whose Worker this site made but didn't set up).
 * @returns {Promise<Row<"groups"> | null>}
 */
export async function findGroup(db, id, { unfinished = false } = {}) {
  const also = unfinished ? "OR (joined_at IS NULL AND script != '')" : "";
  return db.prepare(`SELECT * FROM groups WHERE id = ? AND (joined_at IS NOT NULL ${also})`).bind(Number(id)).first();
}

/** Whether a group's closed and its 30 days are up: it's gone (its site empties itself: groups.js). */
export const groupGoneHere = (group) => { const shut = closedGroup(group); return Boolean(shut && shut.goes <= now()); };

/** Forgets a group here (its signed posts kept here, and notices). The owner's own copies of what they said stay. */
export const forgetGroup = (db, group) => db.batch([
  db.prepare("DELETE FROM copies WHERE group_id = ?").bind(group.id),
  db.prepare("DELETE FROM notices WHERE group_id = ?").bind(group.id),
  db.prepare("DELETE FROM mention_receipts WHERE group_id = ?").bind(group.id),
  db.prepare("DELETE FROM groups WHERE id = ?").bind(group.id),
]);

/**
 * A group's albums (groups.js GET /_group/albums), as its site says: each with how many photos it has and a link to its
 * cover's thumbnail; how many photos the group has; for an admin, how much room its photos take, of how much.
 */
export async function albumsOf(env, group) {
  let data;
  try {
    data = await call(env, group, "/_group/albums");
  } catch (error) {
    // A group's site from before albums (2.6.0): its photos are still shown, without them, and why.
    if (behind(error)) return { photos: null, albums: [], behind: groupBehind(group, "it has no albums") };
    throw new Refusal(error.message);
  }
  const files = `${String(group.origin)}/files/`;
  const count = (n) => (Number.isSafeInteger(n) && n >= 0 ? n : 0);
  return {
    photos: count(data?.photos),
    albums: (Array.isArray(data?.albums) ? data.albums.slice(0, MAX_ALBUMS) : [])
      .filter((a) => ALBUM_RE.test(a?.id ?? "") && text(a?.name, MAX_ALBUM_TITLE)?.trim())
      .map((a) => ({ id: a.id, name: a.name.trim(), by: /^[A-Za-z0-9_-]{43}$/.test(a.by ?? "") ? a.by : null, photos: count(a.photos),
        // Only a link to the group's own files: anything else isn't shown.
        cover: typeof a.cover === "string" && a.cover.startsWith(files) && a.cover.length < 300 ? a.cover : null })),
    ...(Number.isSafeInteger(data?.bytes) && Number.isSafeInteger(data?.room) && { bytes: data.bytes, room: data.room }),
  };
}

/** An admin's request to the group (its invite link, its name and about, @here); returns its answer. */
export const admin = (env, group, path, body = {}) => groupCall(env, group, `/_group/admin/${path}`, body);

/**
 * Whether a call's error is a group's site on an older afterwrd, asked for something it hasn't got yet: its own plain
 * "Not found." for a path it doesn't know (groups.js, groupposts.js). A group's site is brought up to its owner's
 * version from the owner's Update page (update.js), so until they do, a member's newer site can ask for more than it has.
 */
const behind = (error) => error?.status === 404 && error.message === "Not found.";

/** What's said when a group's site hasn't been updated to do what was asked (`so`: what that means). */
export const groupBehind = (group, so = "it can't do that") => `${String(group.name ?? "This group")} hasn't been updated to the newest afterwrd yet, so ${so}. `
  + `${group.host_name ? `${String(group.host_name)} can` : "Whoever runs it can"} update it from their site's Update page.`;

/** A call to a group's site, its refusal (in its status or its answer) thrown as a Refusal. */
export async function groupCall(env, group, path, body = {}) {
  let reply;
  try {
    reply = await call(env, group, path, body);
  } catch (error) {
    throw new Refusal(behind(error) ? groupBehind(group) : error.message);
  }
  // A group saying no in its answer, rather than with its status, is a no too.
  if (reply?.error) throw new Refusal(reply.error);
  return reply;
}

export async function handleGroupActions(request, env, url) {
  if (request.method !== "POST") return new Response("Not found", { status: 404 });
  const db = env.DB;
  const site = url.origin;
  const path = url.pathname.slice("/_groups".length);
  if (path.startsWith("/create/")) return handleGroupSites(request, env, url);
  if (path === "/join" || path === "/join/point") {
    const body = await request.json().catch(() => ({}));
    try {
      const info = await linkInfo(env, url, String(body.link ?? ""));
      // The owner's browser signs their `join` (ui/groupsign.js).
      if (path === "/join/point") return json(await joinPoint(env, info));
      if (info.joined) return json({ id: info.joined });
      if (!body.sent) return json({ error: "Joining this group needs your browser to sign: reload the page, and try again." }, 400);
      return json({ id: await joinSigned(env, info, body.sent) });
    } catch (error) {
      return json({ error: error.message }, 400);
    }
  }

  const match = /^\/(\d{1,15})(\/.*)$/.exec(path);
  // A group whose Worker this site made but couldn't finish setting up can still be deleted.
  const group = match && await findGroup(db, match[1], { unfinished: match[2] === "/delete" });
  if (!group) return problem("That group isn't here any more.", new URL("/groups", site), 404);
  const action = match[2];
  if (action === "/delete") return handleGroupSites(request, env, url, group);
  if (["/identity/start", "/identity/finish", "/key/start", "/key/finish"].includes(action)) return handleGroupIdentity(request, env, url, group, action);
  // A group that isn't set up, or one closed and gone (its owner deletes theirs instead): off the list here.
  if (action === "/forget") {
    // In it: leave instead, so the group's list says so. But a group that says this site isn't in it (turned down, or
    // removed by someone this site couldn't check) or is still only asking can't be left: forgetting it is all there is.
    if (group.identity && !groupGoneHere(group)) {
      const status = await membersPoint(env, group, (path) => call(env, group, path)).then(() => 200, (error) => Number(error?.status) || 0);
      if (status !== 401 && status !== 403) return problem("Leave the group instead.", new URL(`/groups/${group.id}/members`, site));
    }
    if (group.role === "owner" && group.script) return problem("Delete the group's site instead, from Members & settings.", new URL(`/groups/${group.id}/members`, site));
    await forgetGroup(db, group);
    return Response.redirect(`${site}/groups`, 303);
  }
  if (!group.identity) return problem("This group isn't set up, so it can't be changed.", new URL(`/groups/${group.id}`, site));
  // The group's signed members list (groupjoin.js): decisions, leaving, and its owner closing it.
  if (action === "/point" || action === "/records") {
    try {
      if (action === "/point") {
        try {
          return json(await membersPoint(env, group, (path) => call(env, group, path)));
        } catch (error) {
          // Still waiting to be let in: from their own request's receipt.
          if (/** @type {any} */ (error).status === 403) return json(await waitingPoint(env, group));
          throw error;
        }
      }
      const body = await request.json().catch(() => ({}));
      // "Remove and clear up" (docs/safety-plan.md 3.4): the group removes everything they wrote there too.
      const { record, fp } = await relayGroupRecord(env, group, body.sent, (p, b) => call(env, group, p, b), { clear: body.clear === true });
      if (record.kind === "leave") {
        await forgetGroup(db, group);
        return json({ ok: true, go: "/groups" });
      }
      if (record.kind === "close") {
        await db.prepare("UPDATE groups SET closed_at = COALESCE(closed_at, ?), closed_by = COALESCE(closed_by, ?) WHERE id = ?").bind(now(), fp, group.id).run();
        return json({ ok: true, go: `/groups/${group.id}/members` });
      }
      return json({ ok: true });
    } catch (error) {
      return json({ error: error.message }, error instanceof Refusal ? error.status ?? 400 : 400);
    }
  }
  // A signed group's posts (groupcopies.js): a new post or event, and records on its posts, signed here.
  if (action === "/items") {
    try {
      const made = await postSigned(env, url, group, await request.json().catch(() => ({})));
      return json({ ok: true, id: made.id, go: `/groups/${group.id}/posts/${made.id}` });
    } catch (error) {
      if (error instanceof Refusal) return json({ error: error.message }, error.status ?? 400);
      throw error;
    }
  }
  // Liking a post or photo in the group, or taking it back (likes.js).
  const liking = /^\/items\/([A-Za-z0-9_-]{43})\/like$/.exec(action);
  if (liking) return relayLike(request, env, url, { group, id: liking[1] });
  const onItem = /^\/items\/([A-Za-z0-9_-]{43})\/records$/.exec(action);
  if (onItem) return relayToGroup(request, env, url, group, onItem[1]);
  try {
    if (action === "/link") return json({ link: (await admin(env, group, "link")).link });
  } catch (error) {
    if (error instanceof Refusal) return json({ error: error.message }, error.status);
    throw error;
  }

  // Everything else is a form, landing back on Members & settings.
  const form = await request.formData().catch(() => new FormData());
  const back = new URL(safeNext(String(form.get("back") ?? `/groups/${group.id}/members`), url), site);
  try {
    if (action === "/home") {
      // Whether its posts are on the owner's Home (views/home.js), or only on its own page: theirs alone to choose.
      await db.prepare("UPDATE groups SET off_home = ? WHERE id = ?").bind(form.get("on") === "1" ? 0 : 1, group.id).run();
    } else if (action === "/here") {
      // Whether anyone in it may use @here, or only its owner and admins (mentions.js).
      await admin(env, group, "here", { on: form.get("anyone") === "1" });
    } else if (action === "/about") {
      await admin(env, group, "about", {
        name: String(form.get("name") ?? "").slice(0, MAX_GROUP_NAME), about: String(form.get("about") ?? "").slice(0, MAX_GROUP_ABOUT),
        ...(form.has("rules") && { rules: String(form.get("rules") ?? "").slice(0, MAX_GROUP_RULES) }),
        ...(form.has("labels") && { labels: String(form.get("labels") ?? "").slice(0, 600) }),
      });
    } else if (action === "/pin") {
      // A post pinned to the top of the group's page, or unpinned (admins: groups.js); kept here as the group now has it.
      const reply = await admin(env, group, "pin", { item: String(form.get("item") ?? ""), on: form.get("on") === "1" });
      const pinned = (Array.isArray(reply?.pinned) ? reply.pinned : []).filter((id) => /^[A-Za-z0-9_-]{43}$/.test(id ?? "")).slice(0, MAX_PINNED);
      await db.prepare("UPDATE groups SET pinned = ? WHERE id = ?").bind(JSON.stringify(pinned), group.id).run();
    } else if (action === "/albums") {
      // A new album (any member: groups.js), and on to it.
      const made = await groupCall(env, group, "/_group/albums", { title: String(form.get("title") ?? "").slice(0, MAX_ALBUM_TITLE) });
      if (!ALBUM_RE.test(made?.id ?? "")) throw new Refusal("The group's site sent something unexpected.");
      await db.prepare("UPDATE groups SET items_checked_at = 0 WHERE id = ?").bind(group.id).run();
      return Response.redirect(`${site}/groups/${group.id}/albums/${made.id}`, 303);
    } else if (/^\/albums\/[A-Za-z0-9_-]{16}(\/delete)?$/.test(action)) {
      // Renamed, or deleted (its photos stay in their posts): whoever started it, or an admin.
      const deleting = action.endsWith("/delete");
      await groupCall(env, group, `/_group${action}`, deleting ? {} : { title: String(form.get("title") ?? "").slice(0, MAX_ALBUM_TITLE) });
      await db.prepare("UPDATE groups SET items_checked_at = 0 WHERE id = ?").bind(group.id).run();
      if (deleting) return Response.redirect(`${site}/groups/${group.id}/photos`, 303);
    } else if (action === "/unremove") {
      // Someone removed may ask to join again (docs/safety-plan.md 3.4).
      await admin(env, group, "unremove", { person: String(form.get("person") ?? "") });
    } else {
      return new Response("Not found", { status: 404 });
    }
  } catch (error) {
    if (error instanceof Refusal) return problem(error.message, back, error.status);
    throw error;
  }
  return Response.redirect(back.href, 303);
}

const problem = (message, back, status = 400) =>
  html(messagePage(message, { href: back.pathname + back.search, label: "Go back" }), status);

// --- calls from groups' sites ------------------------------------------------------------------------------------------

/**
 * Whether `body` ({sent, entry: {n, fp, taken, prev}, receipt, roles, delegations}) shows this site's owner removed from
 * `group`, or their request turned down: a `remove` of one of their joins, by the group's owner or an admin (with the
 * owner's signed role for them), taken by the group at that point in its members list.
 */
async function removedForSure(env, group, body) {
  try {
    const host = String(group.identity);
    const hostState = await identityState(env, host);
    const owner = hostState?.current.owner ? String(hostState.current.owner) : null;
    const entry = body?.entry;
    if (!owner || !Number.isSafeInteger(entry?.n) || !Number.isSafeInteger(entry.taken) || typeof entry.prev !== "string") return false;
    // Whoever decided, if this site doesn't know them yet (someone waiting has never pulled the group): learnt only once
    // what they signed here checks against them (identities.js learnPeopleIn).
    await learnPeopleIn(env, body.people, signersIn({ sent: body.sent, roles: body.roles }), { delegations: body.delegations, by: String(group.identity), kind: "group" });
    const got = await checkRecord(body.sent, { ...lookupsWith(env, body.delegations), at: entry.taken });
    if (!got || got.record.kind !== "remove" || got.record.host !== host || got.record.item !== host || got.fp !== entry.fp) return false;
    // About the newest join this site sent there: an older decision, replayed, says nothing about now.
    const newest = await env.DB.prepare("SELECT fp FROM sent WHERE item = ? AND kind = 'join' ORDER BY created_at DESC, rowid DESC LIMIT 1").bind(host).first();
    if (!newest || String(newest.fp) !== got.record.about) return false;
    if (got.record.author !== owner && !(await checkRoles(env, group, owner, body.roles, body.delegations)).has(got.record.author)) return false;
    const head = await headOf({ host, list: host, prev: entry.prev, n: entry.n, fp: got.fp, taken: entry.taken });
    const took = await checkHead(body.receipt, { hostingKey: hostState.current.hosting, host, list: host });
    return Boolean(took && took.n === entry.n && took.head === head);
  } catch { return false; }
}

export async function handleMember(request, env, url) {
  const route = `${request.method} ${url.pathname}`;
  const group = await signedGroup(request, env, url);
  if (!group?.joined_at) return json({ error: "Not a member." }, 401);
  if (route === "POST /_member/removed") {
    // A group this site made is only forgotten when its owner deletes it here, so its Worker is never lost track of.
    // Otherwise only on the signed removal itself, as the group took it: a group can't drop someone unseen (they'd
    // stop checking what it shows of their words) without a removal everyone in it can see.
    if (!group.script && (await removedForSure(env, group, await request.json().catch(() => ({}))))) await forgetGroup(env.DB, group);
    return json({ ok: true });
  }
  return json({ error: "Not found." }, 404);
}
