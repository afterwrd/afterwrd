// A group's signed members list (memberrules.js), from a member's own site. What the owner here does
// about it is signed in their browser (ui/groupsign.js) and passed on in a signed call, as their comments on a friend's
// post are; this site keeps its own copy (`sent`) with the group's receipt.
//   POST /_groups/join/point     {link} -> {host, item, seen, prev}: what a `join` through that link says
//   POST /_groups/join           {link, sent}: asking to join, with it (membership.js)
//   POST /_groups/<id>/point     -> {host, item, seen, prev, role_at}: what a record about the group's members says it
//                                saw, from the list as this site has checked it
//   POST /_groups/<id>/records   {sent}: an approve, remove, role, leave or (its owner) close, passed on
// And a group calls this site's /_member/… with signed calls (signedGroup). Every call to a group goes through
// callGroup, and the owner here's role in one is worked out from what's signed (signedRole).
import { callFriend } from "../signed/calls.js";
import { checkCall } from "../signed/signedcalls.js";
import { fetchIdentity, identityState } from "../signed/identities.js";
import { hostingKeyFor } from "../signed/callerkeys.js";
import { learnPeopleIn, signersIn } from "../signed/peoplebrought.js";
import { checkList } from "../signed/lists.js";
import { fitToKeep, keepThread, keptList } from "../copies/threads.js";
import { MemberRules } from "../groupsite/memberrules.js";
import { decode, fromB64url } from "../../public/static/signed.js";
import { cleanName, idOrNull, isId, now, Refusal } from "../base/util.js";
import { keepSent, lastSent, TAKEN_SQL } from "../friends/sentchecks.js";
import { passBody, passOn, signedToPass } from "../copies/relay.js";
import { admit } from "../base/allowances.js";
import { ownerName, ownHost, ownOrigin } from "../owner/owner.js";
import { groupJoinedSql, groupSignedSql, isAdmin } from "../copies/predicates.js";
import { callSite, linkTarget } from "../signed/sites.js";
import { text, unexpected } from "./groupparse.js";
import { GROUP_TIMEOUT } from "../copies/sources.js";

/** What a `join` through an invite link says: the group (from what the link's group says), and where its list is up to. */
export async function joinPoint(env, info) {
  if (!isId(info.person)) throw new Refusal("That group's site sent something unexpected.");
  // name: as the owner here calls themselves, signed into their join, so the group and its members can name them.
  return { host: info.person, item: info.person, seen: info.members ?? null, prev: await lastSent(env.DB, info.person), name: await ownerName(env.DB) };
}

/** The owner's signed record about the members of the group whose identity is `list`, ready to pass on (relay.js). */
const ready = (env, sent, kinds, list) => signedToPass(env, sent, { host: list, accepts: (r) => kinds.includes(r.kind) && r.item === list });

/** Asks to join a group with an identity (`info`: linkInfo's answer), with the owner's signed `join`. Returns its id here. */
export async function joinSigned(env, info, sent) {
  const join = await ready(env, sent, ["join"], String(info.person));
  // The group's identity, from its own address, must be the one the link's group says.
  const group = await fetchIdentity(env, info.origin);
  if (!group || group.id !== info.person) throw new Refusal("That group's identity doesn't check.");
  let reply;
  try {
    reply = await callFriend(env, await ownOrigin(env.DB), info.origin, `/_join/${info.token}/accept`, { body: passBody(join), timeout: GROUP_TIMEOUT });
  } catch (error) { throw new Refusal(error.message); }
  await keepSent(env, { record: join.record, sent: join.sent, list: join.record.item, receipt: reply.receipt ?? null });
  const db = env.DB;
  await db.prepare("DELETE FROM groups WHERE origin = ? AND remote_id = ? AND joined_at IS NULL").bind(info.origin, info.id).run();
  const row = await db.prepare(`INSERT INTO groups (name, about, created_at, origin, remote_id, host_name, role, identity, joined_at)
    VALUES (?, ?, ?, ?, ?, ?, 'member', ?, ?) RETURNING id`).bind(info.name, info.about, now(), info.origin, info.id, info.owner, info.person, now()).first();
  return Number(row.id);
}

/**
 * A group's members list as this site has checked it (`data`: what GET /_group/members gave as `afterwrd:list`): its
 * rules as they stand, and where it's up to. Throws a Refusal if it doesn't check.
 */
async function checkMembers(env, group, data, { rules = null } = {}) {
  const person = String(group.identity);
  if (!data || data.group !== person) throw new Refusal("The group didn't send its members list.");
  let state = await identityState(env, person);
  if (!state) state = await fetchIdentity(env, String(group.origin));
  if (!state || state.id !== person) throw new Refusal("The group's identity doesn't check.");
  // Only those who signed something on the list (peoplebrought.js learnPeopleIn).
  await learnPeopleIn(env, data.people, signersIn(data.entries), { delegations: data.delegations, by: person, kind: "group" });
  // A group with nobody in it yet but its owner has nothing on its list, and nothing for the group to sign.
  const entries = Array.isArray(data.entries) ? data.entries : [];
  if (!entries.length && !rules) {
    if (data.owner !== state.current.owner) throw new Refusal("The group's members list doesn't check.");
    return { entries: [], upTo: 0, head: "", problem: null, rules: new MemberRules({ host: person, list: person, owner: String(data.owner) }) };
  }
  const checked = await checkList({ host: person, hostingKey: state.current.hosting, list: person,
    rules: rules ?? new MemberRules({ host: person, list: person, owner: String(data.owner ?? "") }), entries, signedHead: data.signedHead,
    lookups: { identityOf: (p) => identityState(env, p), delegationOf: async (key) => data.delegations?.[key] ?? null } });
  if (checked.problem || data.owner !== state.current.owner) throw new Refusal("The group's members list doesn't check.");
  return checked;
}

/**
 * The group's members list as this site has checked it, through `fetch` (a path on the group's site: its answer).
 * Kept as checked (threads.js), so after the first time only what's after the point it got to is asked for and checked,
 * carrying on from who's in as it stood (checking it whole for every decision would make letting 1,000 people in
 * quadratic, with the list at 4.6 MB). If what's new doesn't follow on, it's read whole, as the first time.
 */
export async function checkedMembers(env, group, fetch) {
  const db = env.DB;
  const person = String(group.identity);
  const kept = await keptList(db, person);
  const state = kept && (await identityState(env, person));
  if (kept && state?.current.owner) {
    try {
      const data = (await fetch(`/_group/members/list?after=${kept.at(-1).n}`))?.["afterwrd:list"];
      const rules = await new MemberRules({ host: person, list: person, owner: String(state.current.owner) }).carryOn(kept);
      const checked = await checkMembers(env, group, data, { rules });
      const heads = new Map((Array.isArray(data.entries) ? data.entries : []).map((e) => [e.n, e.head]));
      const fresh = checked.entries.map((e) => ({ ...e, head: heads.get(e.n) ?? null }));
      if (fresh.length && fitToKeep(fresh)) await keepThread(db, person, [...kept, ...fresh], fresh[0].n);
      return checked;
    } catch (error) {
      if (!(error instanceof Refusal)) throw error;
      // Doesn't follow on from what's kept: read whole, below.
    }
  }
  const data = (await fetch("/_group/members/list"))?.["afterwrd:list"];
  const checked = await checkMembers(env, group, data);
  const heads = new Map((Array.isArray(data?.entries) ? data.entries : []).map((e) => [e.n, e.head]));
  const all = checked.entries.map((e) => ({ ...e, head: heads.get(e.n) ?? null }));
  // It must still hold what this site checked before, at the same place: a shorter list, or another one, would bring back
  // an admin or a member since removed.
  const last = kept?.at(-1);
  if (last && (checked.upTo < last.n || (last.head && heads.get(last.n) !== last.head))) throw new Refusal("The group's members list isn't the one this site saw before.");
  if (all.length && all[0].n === 1 && fitToKeep(all)) await keepThread(db, person, all);
  else await db.prepare("DELETE FROM thread_cache WHERE list = ?").bind(person).run();
  return checked;
}

/** POST /_groups/<id>/point: what a record about `group`'s members says it saw (`fetch`: as checkedMembers takes). */
export async function membersPoint(env, group, fetch) {
  const checked = await checkedMembers(env, group, fetch);
  const me = await ownHost(env);
  const at = checked.upTo ? { n: checked.upTo, h: checked.head } : null;
  return { host: group.identity, item: group.identity, seen: at, prev: checked.rules.lastOf.get(me.person) ?? null, role_at: at };
}

/**
 * What a record says it saw for someone still waiting to be let in, who can't read the list: the point their own newest
 * record there was taken at, as the group's receipt says.
 */
export async function waitingPoint(env, group) {
  const row = await env.DB.prepare(`SELECT fp, receipt FROM sent WHERE item = ? AND ${TAKEN_SQL} ORDER BY created_at DESC, rowid DESC LIMIT 1`).bind(group.identity).first();
  const head = row?.receipt ? decode(fromB64url(JSON.parse(String(row.receipt)).bytes)) : null;
  if (!head || !Number.isSafeInteger(head.n) || !isId(head.head)) throw new Refusal("Your request to join can't be found. Remove the group, and ask again.");
  return { host: group.identity, item: group.identity, seen: { n: head.n, h: head.head }, prev: String(row.fp), role_at: null };
}

/** POST /_groups/<id>/records: the owner's signed record about the group's members, passed on. Returns {record, fp}. */
export async function relayGroupRecord(env, group, sent, send, { clear = false } = {}) {
  const ready_ = await ready(env, sent, ["approve", "remove", "role", "leave", "close"], String(group.identity));
  const { record } = ready_;
  // A leave is kept to send again (sentchecks.js).
  const { fp } = await passOn(env, ready_, (body) => send("/_group/records", { ...body, ...(clear && record.kind === "remove" && { clear: true }) }),
    { list: record.item, saying: "" });
  return { record, fp };
}

/**
 * The group a signed call to /_member/… is from (its row here), or null: only a group with an identity, at the address
 * it joined from, signing as itself.
 */
export async function signedGroup(request, env, url) {
  const from = request.headers.get("Afterwrd-From") ?? "";
  const group = from && (await env.DB.prepare(`SELECT * FROM groups WHERE origin = ? AND ${groupSignedSql()}`).bind(from).first());
  if (!group) return null;
  const body = request.method === "POST" ? new Uint8Array(await request.clone().arrayBuffer()) : null;
  const caller = await checkCall({ method: request.method, url: request.url, headers: request.headers, body },
    { ownOrigin: url.origin, hostingKeyOf: (person, site, options) => (person === group.identity && site === group.origin ? hostingKeyFor(env, person, site, options) : null) });
  if (!caller) return null;
  await admit(env, String(group.identity)); // within its allowance here today, or refused (allowances.js)
  return group;
}

// --- calling a group, and the owner's role in it --------------------------------------------------------------------

// A group's whole members list (groupmembers.js signedMembers): every join and approval, with each member's identity
// and delegation, about 4.6 MB at 1,000 members (the scale run found 509 members past the usual 2 MB). Fetched
// whole the first time a member's site checks it; after that, only what's new (checkedMembers).
const MEMBERS_REPLY = 8_000_000;
/** A call to a group's site, signed by this site (calls.js). Only groups with an identity are called. */
export const callGroup = async (env, group, path, body) => {
  if (!group.identity) throw new Refusal("This group isn't set up, so it can't be asked anything.");
  return callFriend(env, await ownOrigin(env.DB), String(group.origin), path, { ...(body !== undefined && { body }), timeout: GROUP_TIMEOUT,
    ...(/^\/_group\/(admin\/)?members(\/list)?(\?|$)/.test(path) && { maxReply: MEMBERS_REPLY }) });
};

const MEMBERS_AGAIN_SECONDS = 86400;

/**
 * The group's members list read again and checked (groupjoin.js checkedMembers), when the group says something only
 * that list can show (that its owner closed it; that the owner here is an admin) and what this site keeps doesn't say
 * so: at most once a day a group, or a group could have this site read it every time it asks. A close found there is
 * kept, as its note would have been (groupcopies.js groupClosed). Returns what checkedMembers does, or null.
 * @param {Env} env @param {Row<"groups">} group
 */
export async function membersAgain(env, group) {
  const at = now();
  const claimed = await env.DB.prepare("UPDATE groups SET members_checked_at = ? WHERE id = ? AND COALESCE(members_checked_at, 0) <= ?")
    .bind(at, group.id, at - MEMBERS_AGAIN_SECONDS).run();
  if (!claimed.meta.changes) return null;
  const checked = await checkedMembers(env, group, (path) => callGroup(env, group, path)).catch(() => null);
  if (!checked) return null;
  const close = [...((await keptList(env.DB, String(group.identity))) ?? []), ...checked.entries].find((e) => e.record?.kind === "close");
  if (close && Number.isSafeInteger(close.taken) && isId(close.fp)) {
    await env.DB.prepare("UPDATE groups SET closed_at = ?, closed_by = ? WHERE id = ? AND closed_by IS NULL").bind(close.taken, close.fp, group.id).run();
  }
  return checked;
}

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

// --- an invite link, read before joining -----------------------------------------------------------------------------

const LINK_RE = /^\/_join\/([\w-]{40,100})$/;
function parseLink(link, url, env) {
  const target = linkTarget(link, url, env, LINK_RE);
  if ("problem" in target) {
    throw new Refusal(target.problem === "own" ? "That link is to this site, not a group." : "That isn't a group invite link. It should look like https://…/_join/…");
  }
  return target;
}

/** What the group an invite link is for says about itself, to show before joining, and to sign a join by. */
export async function linkInfo(env, url, link) {
  const target = parseLink(link, url, env);
  const info = await callSite(target.origin, `/_join/${target.token}/info`);
  const id = Number(info.id);
  if (!Number.isSafeInteger(id) || id <= 0) throw unexpected();
  const joined = await env.DB.prepare(`SELECT id FROM groups WHERE origin = ? AND remote_id = ? AND ${groupJoinedSql()}`)
    .bind(target.origin, id).first();
  const person = idOrNull(info.person);
  if (!person) throw unexpected();
  const members = info.members && Number.isSafeInteger(info.members.n) && isId(info.members.h)
    ? { n: info.members.n, h: info.members.h } : null;
  return { ...target, id, name: cleanName(info.name, "A group"), about: text(info.about, 2000), rules: text(info.rules, 2000), owner: cleanName(info.owner), joined: joined?.id ?? null,
    person, members };
}
