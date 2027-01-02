// A group's signed members list, on the group's own site (the rules are memberrules.js). Members' sites
// call it with signed calls (calls.js), recognised by the identity each joined with; it calls them back the same way.
// group_members is worked out from the list as each record is taken, so the rest of the group (its posts, notes and
// limits) reads it.
//   POST /_join/<token>/accept   (signed) {sent, delegation, profile}: the joiner's own `join`, through an invite link
//   POST /_group/records         (signed, a member) {sent, delegation}: an approve, remove, role, leave, or (the
//                                owner) close (groups.js)
//   GET  /_group/members         …with `list`: the members list as signed, for members' sites to check
import { checkCall, signCall } from "../signed/signedcalls.js";
import { markMemberRemoved } from "./reports.js";
import { fetchIdentity, identityState } from "../signed/identities.js";
import { hostingKeyFor, mayRefetch } from "../signed/callerkeys.js";
import { checkProfile, keepNewerProfile } from "../signed/profiles.js";
import { keepKnown, lookupsFor, sentDelegationOf, withDelegation } from "../signed/delegations.js";
import { delegationsFor, entryRecords, peopleFor, readList, replay, takeRecord } from "../signed/listhost.js";
import { MemberRules } from "./memberrules.js";
import { PAGE } from "../signed/lists.js";
import { contentOf, recordOf } from "../../public/static/records.js";

import { ID_PATTERN, json, now } from "../base/util.js";
import { later } from "../base/later.js";
import { admit } from "../base/allowances.js";
import { ownHost, ownOrigin } from "../owner/owner.js";
import { memberSql, memberWaitingSql } from "../copies/predicates.js";
import { attempt, logError } from "../base/errors.js";

const TIMEOUT_MS = 8000;

/** The labels members may put on posts here, as the group's admins set them (`group.labels`, JSON): a list of words. */
export function groupLabels(group) {
  try {
    const labels = JSON.parse(String(group?.labels ?? "[]"));
    return Array.isArray(labels) ? labels : [];
  } catch { return []; }
}

/** The group's own identity, and its members list's id (the same): null before it has one. */
export async function groupSelf(env) {
  const host = await ownHost(env);
  return host ? { ...host, list: host.person } : null;
}

const KEYID_RE = new RegExp(String.raw`keyid="(${ID_PATTERN})"`);

/**
 * The member a signed call is from (their row in group_members), or null. Only addresses of members who joined with
 * an identity are looked at, so a stranger can't make this site fetch anything. A member calling from somewhere else
 * (the call's keyid names them) is followed there once their identity, as this site has it, is at that address: they
 * moved (4.13), and that's in effect here, 7 days after this site first saw it. If this site hasn't seen it, their
 * identity is fetched again from where this site knows them to be, never from where the call says it's from (at most
 * every 10 minutes, after the answer has gone): a site they've moved from says where they've gone, so it starts
 * counting. (From the call's address, anyone could have learnt who's in the group, by naming someone and seeing whether
 * this site came asking: the call isn't checked yet. And by asking every 10 minutes they could have kept a member who
 * really had moved from being looked up.)
 * @param {Request} request @param {Env} env @param {URL} url @returns {Promise<Row<"group_members"> | null>}
 */
export async function signedMember(request, env, url) {
  const from = request.headers.get("Afterwrd-From") ?? "";
  if (!from) return null;
  let member = await env.DB.prepare("SELECT * FROM group_members WHERE origin = ? AND identity IS NOT NULL").bind(from).first();
  let moved = false;
  if (!member) {
    const person = KEYID_RE.exec(request.headers.get("Signature-Input") ?? "")?.[1];
    const known = person && (await env.DB.prepare("SELECT * FROM group_members WHERE identity = ?").bind(person).first());
    if (!known) return null;
    const state = await identityState(env, person);
    if (!state || state.problem || state.current.origin !== from) {
      await refetchLater(env, person, String(state?.current?.origin ?? known.origin));
      return null;
    }
    member = known;
    moved = true;
  }
  const body = request.method === "POST" ? new Uint8Array(await request.clone().arrayBuffer()) : null;
  const caller = await checkCall({ method: request.method, url: request.url, headers: request.headers, body },
    { ownOrigin: url.origin, hostingKeyOf: (person, site, options) => (person === member.identity && site === from ? hostingKeyFor(env, person, site, options) : null) });
  if (!caller) return null;
  // Followed to where they've moved (the signature checked with the key their site there serves): called there from now
  // on, unless someone else is a member from there already.
  if (moved && (await moveRow(env, member, from))) member.origin = from;
  // Within their allowance here today, or refused (allowances.js); not the group's owner, whose own account it is.
  if (member.role !== "owner") await admit(env, String(member.identity));
  return /** @type {Row<"group_members">} */ (/** @type {unknown} */ (member));
}

/** A member's row, at `to` from now on, if no one else's is: whether it moved. */
const moveRow = async (env, member, to) => Boolean((await env.DB.prepare(`UPDATE group_members SET origin = ?1 WHERE id = ?2
  AND NOT EXISTS (SELECT 1 FROM group_members WHERE origin = ?1)`).bind(to, member.id).run()).meta.changes);

/**
 * A member's identity fetched again from `origin`, where this site knows them to be, once the answer has gone, at most
 * every 10 minutes and within the day's budget for the whole site (callerkeys.js mayRefetch; signedMember).
 */
async function refetchLater(env, person, origin) {
  if (await mayRefetch(env, person)) later(fetchIdentity(env, origin).catch(() => null));
}

/**
 * POST /_group/member/identity {length}: a member's site saying their identity has changed (a passkey, their recovery
 * code, a change of address: keyroutes.js), and how many documents it has now. If that's more than this site knows, it's
 * fetched again from where they are, so a change of address starts its 7 days here when it starts for their friends,
 * not when their new site first calls. (Each call counts towards their allowance here: signedMember.)
 * @param {Env} env @param {Row<"group_members">} member @param {unknown} body
 */
export async function identityAgain(env, member, body) {
  const length = Number(/** @type {any} */ (body)?.length);
  const row = await env.DB.prepare("SELECT json_array_length(chain) AS n FROM identities WHERE person = ?").bind(member.identity).first();
  if (Number.isSafeInteger(length) && length > Number(row?.n ?? 0)) await fetchIdentity(env, String(member.origin)).catch(() => null);
  return json({ ok: true });
}

/**
 * A member whose change of address is in effect here, called there from now on (as signedMember follows them when
 * they call): the same rules, so the group needn't wait for them to call first. Returns whether `member.origin` may be
 * called: not when they've moved and the new address can't be confirmed just now, as the old one may be anyone's. Someone
 * just removed has no row to change: only where to tell them.
 * @param {Env} env @param {{ id: unknown, identity: unknown, origin: unknown }} member @returns {Promise<boolean>}
 */
export async function followMove(env, member) {
  if (!member.identity) return true;
  const row = await env.DB.prepare("SELECT moving_to FROM identities WHERE person = ?").bind(member.identity).first();
  const to = row?.moving_to ? String(row.moving_to) : null;
  if (!to || to === member.origin) return true;
  const state = await identityState(env, String(member.identity));
  if (!state || state.problem || state.current.origin !== to) return true; // not in effect yet

  // Their identity's word for where they are isn't enough (anyone's could name any address): the site there must give it.
  if ((await fetchIdentity(env, to).catch(() => null))?.id !== member.identity) return false;
  if (!(await moveRow(env, member, to)) && (await env.DB.prepare("SELECT 1 FROM group_members WHERE origin = ?1 OR id = ?2").bind(to, member.id).first())) return false;
  member.origin = to;
  return true;
}

/** A call from the group to a member's site, signed by the group (for one that joined with an identity). */
export async function callMember(env, member, path, body) {
  if (!(await followMove(env, member))) throw new Error("They've moved, and their new site can't be confirmed just now.");
  const self = await ownHost(env);
  const from = await ownOrigin(env.DB);
  const text = JSON.stringify(body ?? {});
  const headers = await signCall({ method: "POST", url: member.origin + path, body: text, person: self.person, from, privateKey: self.privateKey });
  return fetch(member.origin + path, { method: "POST", redirect: "manual", signal: AbortSignal.timeout(TIMEOUT_MS),
    headers: { ...headers, "Content-Type": "application/json" }, body: text });
}

/**
 * A member's signed record and the delegation behind it, checked as theirs: {record, state, delegation, lookups}, or
 * {error, status} saying why it isn't. `lookups` check what they sent with that delegation; it's kept (keepKnown) only once a record is taken.
 */
export async function theirs(env, person, { sent, delegation }) {
  const record = recordOf(sent);
  if (!record || record.author !== person) return { error: "That isn't yours to send.", status: 400 };
  const state = await identityState(env, person);
  const allowed = state && (await sentDelegationOf(env, person, delegation, record.key));
  if (!allowed) return { error: "That isn't signed by you.", status: 400 };
  return { record, state, delegation: allowed, lookups: withDelegation(lookupsFor(env), allowed) };
}

/**
 * Someone asking to join, through an invite link already counted (groups.js): `caller` is who signed the call
 * ({person, from}). Takes their `join`, and they wait, as group_members has it. Returns {ok, …} or {error, status}.
 */
export async function takeJoin(env, group, caller, body, { maxWaiting }) {
  const self = await groupSelf(env);
  if (!self) return { error: "This group isn't ready yet.", status: 409 };
  const got = await theirs(env, caller.person, body);
  if (got.error) return { error: got.error, status: 400 };
  if (got.record.kind !== "join" || got.record.item !== self.list) return { error: "That isn't a request to join this group.", status: 400 };
  // Removed by an admin (docs/safety-plan.md 3.4): not again, until an admin lets them ask.
  if (await env.DB.prepare("SELECT 1 FROM group_removed WHERE person = ?").bind(got.record.author).first()) return { error: "You can't join this group.", status: 403 };
  const waiting = await env.DB.prepare(`SELECT COUNT(*) AS n FROM group_members WHERE ${memberWaitingSql()}`).first();
  if (Number(waiting?.n ?? 0) >= maxWaiting) return { error: "Too many people are waiting to join this group. Try again later.", status: 429 };
  const answer = await takeRecord(env.DB, { sent: body.sent, host: self, lookups: got.lookups });
  if (answer.refused) return { error: answer.refused, status: 409 };
  await keepKnown(env.DB, got.delegation);
  // Their name, as they signed it into their join (and their signed profile, kept to pass on, if they sent it).
  const said = await contentOf(got.record, body.sent.content, body.sent.salt);
  const named = { name: typeof said?.name === "string" && said.name.trim() ? said.name.trim().slice(0, 100) : null };
  const profile = body.profile && (await checkProfile(body.profile, got.state));
  if (profile) await keepNewerProfile(env.DB, caller.person, body.profile, profile.at);
  await env.DB.batch([
    env.DB.prepare(`DELETE FROM group_members WHERE origin = ? AND ${memberWaitingSql()}`).bind(caller.from),
    env.DB.prepare(`INSERT INTO group_members (group_id, origin, name, identity, join_fp, created_at)
      VALUES (?, ?, ?, ?, ?, ?)`).bind(group.id, caller.from, (named?.name ?? "Someone").slice(0, 100), caller.person, answer.entry.fp, now()),
  ]);
  return { ok: true, id: group.id, name: group.name, about: group.about, receipt: answer.receipt, person: self.person };
}

/**
 * A member's decision, their leaving, or the owner closing the group: `member` (their row) sent `body` ({sent,
 * delegation}). Taken onto the members list if its rules allow, then group_members brought into line, one block a kind.
 * `tell(member, proof)`: a removed member's site, told. `onRemoved(member, body, record)`: what's cleared up once a member
 * (not someone only asking) is out. `onClose(entry)`: the owner's close, just taken. (A group that has closed takes
 * nothing more: its caller says so before asking.)
 */
export async function takeMemberRecord(env, group, member, body, { maxMembers, tell, onRemoved, onClose }) {
  const self = await groupSelf(env);
  if (!self) return { error: "This group isn't ready yet.", status: 409 };
  const got = await theirs(env, String(member.identity), body);
  if (got.error) return { error: got.error, status: 400 };
  const { record } = got;
  if (!["approve", "remove", "role", "leave", "close"].includes(record.kind) || record.item !== self.list) return { error: "That isn't about this group's members.", status: 400 };
  if (record.kind === "close" && member.role !== "owner") return { error: "Only the group's owner can close it.", status: 403 };
  const target = record.kind === "leave" || record.kind === "close" ? member
    : await env.DB.prepare("SELECT * FROM group_members WHERE join_fp = ?").bind(record.about).first();
  if (!target) return { error: "They aren't in this group, or asking.", status: 404 };
  if (record.kind === "approve") {
    const inGroup = await env.DB.prepare(`SELECT COUNT(*) AS n FROM group_members WHERE ${memberSql()}`).first();
    if (Number(inGroup?.n ?? 0) >= maxMembers + 1) return { error: `The group is full: it can have up to ${maxMembers} members besides its owner.`, status: 409 };
  }
  const answer = await takeRecord(env.DB, { sent: body.sent, host: self, lookups: got.lookups });
  if (answer.refused) return { error: answer.refused, status: 409 };
  await keepKnown(env.DB, got.delegation);
  const db = env.DB;
  if (record.kind === "approve") await db.prepare("UPDATE group_members SET approved_at = ? WHERE id = ?").bind(now(), target.id).run();
  else if (record.kind === "role") await setRole(db, target, record, body);
  else if (record.kind === "leave") await db.prepare("DELETE FROM group_members WHERE id = ?").bind(target.id).run();
  else if (record.kind === "remove") await removeMember(env, self, target, { record, body, answer, tell, onRemoved });
  else await onClose(answer.entry);
  return { ok: true, receipt: answer.receipt, n: answer.entry?.n ?? null };
}

/** The owner's `role` record: the role in its content, if it is one. */
async function setRole(db, target, record, body) {
  const role = (await contentOf(record, body.sent.content, body.sent.salt))?.role;
  if (role === "admin" || role === "member") await db.prepare("UPDATE group_members SET role = ? WHERE id = ?").bind(role, target.id).run();
}

/**
 * An admin's `remove` of `target` (a member, or someone only asking), taken as `answer`. Out first, in the same breath as
 * the list takes it: they lose access at once, and for good even if what follows (telling their site, which may be slow
 * on purpose) is cut off (security review 2026-11 L11). Only once they're out is anything more done: it mustn't leave
 * them in if it goes wrong.
 */
async function removeMember(env, self, target, { record, body, answer, tell, onRemoved }) {
  const db = env.DB;
  await db.prepare("DELETE FROM group_members WHERE id = ?").bind(target.id).run();
  const wasMember = Boolean(target.identity && target.approved_at);
  // Anything reported about what they wrote here is dealt with (reports.js); and a member (not someone only asking)
  // can't ask to join again until an admin lets them (docs/safety-plan.md 3.4).
  if (target.identity) await markMemberRemoved(db, String(target.identity), record.author);
  if (wasMember) {
    await db.prepare("INSERT OR REPLACE INTO group_removed (person, name, removed_at) VALUES (?, ?, ?)").bind(String(target.identity), String(target.name ?? "Someone"), now()).run();
  }
  // The removal as signed, and where the group took it, so their site needn't take the group's word for it.
  const { n, fp, taken } = answer.entry;
  const proof = { sent: body.sent, entry: { n, fp, taken, prev: await headAt(db, self.list, n - 1) }, receipt: answer.receipt };
  const told = attempt(env, "Telling a removed member", Promise.resolve().then(() => tell(target, proof)));
  if (!later(told)) await told;
  if (wasMember) {
    try { await onRemoved(target, body, record); } catch (error) { logError("After removing a member", error); }
  }
}

/** A list's running fingerprint at entry `n` ("" before the first), from its stored pages; null if it isn't there. */
async function headAt(db, list, n) {
  if (n < 1) return "";
  const row = await db.prepare("SELECT entries FROM list_pages WHERE list = ? AND page = ?").bind(list, Math.floor((n - 1) / PAGE)).first();
  const entry = row ? JSON.parse(String(row.entries)).find((e) => e.n === n) : null;
  return entry?.head ?? null;
}

// --- the group's own people, from its `group_members` table ---------------------------------------------------------------

/** The statement for the group's owner's row (their site's address and name), to run or to put in a batch. */
export const ownerQuery = (db) => db.prepare("SELECT origin, name FROM group_members WHERE role = 'owner' LIMIT 1");

/** The group's owner's row, or null. */
export const groupOwner = (db) => ownerQuery(db).first();

/** What someone still waiting to be let in is told to every call but the one that takes their request back: {error, status}. */
export async function waitingAnswer(db) {
  return { error: `Waiting for ${(await groupOwner(db))?.name ?? "the group"} to let you in.`, status: 403 };
}

/**
 * Those of `people` (person ids) who are in the group, in the order they joined: `columns` of each member's row (a fixed
 * list of column names written in the code, never anything a site sent). Someone waiting or removed isn't one.
 * @param {D1Database} db
 * @param {string[]} people
 * @param {string} columns
 */
export async function membersAmong(db, people, columns) {
  const { results } = await db.prepare(`SELECT ${columns} FROM group_members WHERE ${memberSql()} AND identity IN (SELECT value FROM json_each(?))
    ORDER BY id`).bind(JSON.stringify(people)).all();
  return results;
}

/** The members list's rules as they stand (who's in, waiting, and admin). */
export async function membersNow(env, self) {
  const row = await env.DB.prepare("SELECT owner FROM lists WHERE id = ?").bind(self.list).first();
  const rules = new MemberRules({ host: self.person, list: self.list, owner: row ? String(row.owner) : null });
  await replay(env.DB, rules);
  return rules;
}

/** The members list as signed, for members' sites to check: its entries, the group's signature on its end, and who's in it. */
export async function signedMembers(env, { after = 0 } = {}) {
  const self = await groupSelf(env);
  if (!self) return null;
  // Whole, from its first entry: who's in follows from every join and approval since (the scale run found a group
  // past about 250 members sent from a checkpoint, which no member's site could check). Or, for a site that checked
  // and kept it up to `after` (groupjoin.js), only what's after.
  const list = await readList(env.DB, self.list, { host: self, whole: true, after });
  if (!list) return null;
  const records = entryRecords(list.entries);
  const people = [...new Set([list.owner, ...records.map((r) => r.author)])];
  return { group: self.person, owner: list.owner, entries: list.entries, signedHead: list.signedHead, checkpoint: list.checkpoint ?? null,
    delegations: await delegationsFor(env.DB, records.map((r) => r.key)), people: await peopleFor(env.DB, people) };
}
