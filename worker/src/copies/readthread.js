// A post opened, from a friend's site or a group's (a Source: sources.js): its list read from that site and checked
// (lists.js checkList), with what this site kept of it before (threads.js), so a host that has changed what was checked
// is caught, and with markers for what was deleted, removed or left out.
//
// The copy, and what's kept of its conversation, are read and written only for the source whose post it is, through
// the copy's id and the source's own column (security review 2026-12 D1): another friend's or group's site asked about
// the same id can't spoil them, nor make the one whose post it is look as if they'd changed it.
//
// What stays different: a group's owner and admins (from the owner's signed roles, read again after a refetch) may
// remove comments, and a removal by an admin says so; a group's roles are signed too, so their writers are learnt; a
// group's members list, and names kept here, name people; a friend is named as the owner here approved them.
import { firstChanged, fitToKeep, keepThread, keptThread, withNew } from "./threads.js";
import { callSource } from "./sources.js";
import { cleanLikes } from "./copies.js";
import { busyText, friendPerson } from "../signed/calls.js";
import { identityState, lookupsWith } from "../signed/identities.js";
import { learnPeopleIn, signersIn } from "../signed/peoplebrought.js";
import { checkHead, checkList } from "../signed/lists.js";
import { checkRoles, makeRules } from "../groupsite/memberrules.js";
import { namesListed } from "../groups/groupparse.js";
import { compareThread } from "../friends/sentchecks.js";
import { namesFor } from "../signed/names.js";
import { peopleShown } from "../signed/names.js";
import { now } from "../base/util.js";
import { TAKEN_AHEAD } from "../base/limits.js";
import { ownHost } from "../owner/owner.js";
import { attempt } from "../base/errors.js";

/** An answer that's only an error (not a list): its words. */
const failed = (data) => (typeof data?.error === "string" && !Array.isArray(data.entries) ? data : null);

/**
 * A post opened (`id`, from `src`): its list read and checked. Returns {entries (as lists.js checkList shows them, each
 * with its writer's name and how they're known here), problem, changed, seen, mine, host, owner (a group's), admins (a
 * group's; none for a friend), names, tags, commentsOff, likes}, or {error, status}.
 * @param {Env} env
 * @param {string} from this site's origin
 * @param {Source} src
 * @param {string} id
 * @param {{ people?: any[] }} [options] a group's members, as groupparse.js parseGroup gives them, to name people by
 */
export async function readThread(env, from, src, id, { people = [] } = {}) {
  const db = env.DB;
  const host = src.host ?? (src.kind === "friend" ? await friendPerson(env, src.row) : null);
  if (!host) return { error: "Their site doesn't take signed comments yet." };
  const copy = await db.prepare(`SELECT author, checked_n, checked_head FROM copies WHERE id = ? AND ${src.column} = ?`).bind(id, src.id).first();
  // What this site checked before, kept (threads.js): then only what's after it is asked for, and checked from there.
  const kept = copy?.checked_n ? await keptThread(db, id, Number(copy.checked_n), String(copy.checked_head)) : null;
  const askedAt = now();
  const fetchList = async (after) => {
    try { return await callSource(env, from, src, after ? `/_p/items/${id}?after=${after}` : `/_p/items/${id}`); } catch (error) {
      return { error: busyText(src.name, error), status: error.status };
    }
  };
  let data = await fetchList(kept ? Number(copy.checked_n) : 0);
  if (failed(data)) return { error: data.error, status: data.status };
  const state = await identityState(env, host);
  if (!state || (src.kind === "group" && !state.current.owner)) {
    return { error: src.kind === "group" ? "The group's identity couldn't be checked." : "Their site's identity couldn't be checked." };
  }
  const owner = src.kind === "group" ? String(state.current.owner) : null;
  const me = await ownHost(env);
  // Those who signed something in it (peoplebrought.js learnPeopleIn), each checked as they're learnt, with their signed
  // names, so pages elsewhere (a poll's voters, an event's guests) can name them too; and a group's admins.
  const signed = new Map();
  let admins = new Set();
  const learn = async (answer) => {
    const signers = signersIn(src.kind === "group" ? answer : answer.entries); // a group's roles are signed too
    for (const [p, name] of await learnPeopleIn(env, answer.people, signers, { delegations: answer.delegations, by: host, kind: src.kind })) signed.set(p, name);
    if (src.kind === "group") admins = await checkRoles(env, src.row, owner, answer.roles, answer.delegations);
  };
  await learn(data);
  const postOwner = () => (copy ? String(copy.author) : String(data.owner ?? (src.kind === "friend" ? host : "")));
  const check = async (entries, from, kept = null) => checkList({ host, hostingKey: state.current.hosting, list: id,
    rules: await makeRules({ host, list: id, owner: postOwner(), ...(src.kind === "group" && { group: { owner, admin: (p) => admins.has(p) } }) })
      .carryOn(kept ?? []), entries, signedHead: data.signedHead, from, lookups: lookupsWith(env, data.delegations), latest: now() + TAKEN_AHEAD });
  // A removal by a group's admin says so, worked out from the owner's signed roles while they're at hand (and kept so).
  const flagged = (list) => (src.kind === "group"
    ? list.map((e) => (e.removedBy ? { ...e, removedByAdmin: Boolean(e.removedByAdmin || (e.removedBy !== owner && admins.has(e.removedBy))) } : e))
    : list);
  let result = null;
  let changed = false;
  if (kept) {
    const entries = Array.isArray(data.entries) ? data.entries : [];
    // Checked against what was kept, so a delete or removal of something from before is held to the same rules.
    const next = await check(entries, null, kept);
    if (!next.problem) {
      const heads = new Map(entries.map((e) => [e.n, e.head]));
      const fresh = next.entries.map((e) => ({ ...e, head: heads.get(e.n) ?? null }));
      result = { entries: flagged(withNew(kept, fresh)), problem: null };
      if (fresh.length && fitToKeep(fresh)) await keepThread(db, id, result.entries, firstChanged(result.entries, fresh));
      else if (fresh.length) await db.prepare("DELETE FROM thread_cache WHERE list = ?").bind(id).run(); // read whole next time
    } else {
      // Doesn't follow on from where this site got to: the whole conversation, as before, to show what it is now.
      data = await fetchList(0);
      if (failed(data)) return { error: data.error, status: data.status };
      await learn(data);
    }
  }
  if (!result) {
    const entries = Array.isArray(data.entries) ? data.entries : [];
    const from0 = data.checkpoint && (await checkHead(data.checkpoint, { hostingKey: state.current.hosting, host, list: id }));
    const whole = await check(entries, from0 ? { n: from0.n, head: from0.head } : null);
    // What this site checked before must still be there.
    const before = copy?.checked_n ? entries.find((e) => e.n === Number(copy.checked_n)) : null;
    changed = Boolean(copy?.checked_n && (!before || before.head !== copy.checked_head));
    const heads = new Map(entries.map((e) => [e.n, e.head]));
    result = { entries: flagged(whole.entries.map((e) => ({ ...e, head: heads.get(e.n) ?? null }))), problem: whole.problem };
    if (copy && !whole.problem && !changed && result.entries.length && fitToKeep(result.entries)) await keepThread(db, id, result.entries);
  }
  const last = result.entries.at(-1);
  if (copy && !result.problem && !changed && last && last.n !== Number(copy.checked_n ?? 0)) {
    await db.prepare(`UPDATE copies SET checked_n = ?, checked_head = ? WHERE id = ? AND ${src.column} = ?`).bind(last.n, last.head, id, src.id).run();
  }
  // Names: as they sign themselves, or as a group's members list gives them; a friend by the name the owner approved;
  // in a group, also as kept here.
  const writers = [...new Set(result.entries.map((e) => e.by).filter(Boolean))];
  const signedNames = new Map([...namesListed(people), ...signed, ...(src.kind === "friend" ? [/** @type {[string, string]} */ ([host, src.name])] : [])]);
  const names = new Map([...signedNames, ...(src.kind === "group" ? await namesFor(db, writers) : [])]);
  // What the owner here sent to it, compared with what the host shows (sentchecks.js).
  if (me && !result.problem) {
    await attempt(env, src.kind === "group" ? "Checking a group's comments" : "Checking a friend's comments", compareThread(env,
      { where: src.kind === "group" ? { group: src.row } : { connection: src.row }, host, list: id, entries: result.entries, me: me.person, names, askedAt }));
  }
  const mine = [...result.entries].reverse().find((e) => e.record?.author === me?.person)?.fp ?? null;
  // Named as the owner here knows them (names.js): friends by the name they approved, others as "friend of Ann";
  // look-alikes of friends, the owner or a group's admins marked.
  const shown = await peopleShown(db, result.entries.map((e) => e.by), { signed: signedNames, me: me?.person ?? null,
    ...(src.kind === "group" ? { group: { owner, names, admins } } : { friendHost: { person: host, name: src.name } }) });
  return { entries: result.entries.map((e) => ({ ...e, name: e.by ? shown.names.get(e.by) ?? names.get(e.by) ?? "Someone" : null,
    ...(e.by && shown.tags.get(e.by)) })),
  problem: result.problem, changed, seen: last ? { n: last.n, h: last.head } : null, mine, host, owner, admins,
  names: new Map([...names, ...shown.names]), tags: shown.tags, commentsOff: data?.commentsOff === true, likes: cleanLikes(data?.likes) };
}
