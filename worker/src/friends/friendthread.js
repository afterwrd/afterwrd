// A friend's post opened: its whole list read from their site and checked (lists.js checkList), with what this site
// kept of it before (threads.js) so a host that has changed what was checked is caught, and with markers for what was
// deleted, removed or left out. A group's post opened is groupcopies.js's groupThread.
import { firstChanged, fitToKeep, keepThread, keptThread, withNew } from "../copies/threads.js";
import { busyText, callFriend, friendPerson } from "../signed/calls.js";
import { identityState, learnPeopleIn, lookupsWith, signersIn } from "../signed/identities.js";
import { compareThread } from "./sentchecks.js";
import { checkHead, checkList } from "../signed/lists.js";
import { makeRules } from "../groupsite/memberrules.js";
import { peopleShown } from "../signed/names.js";
import { now } from "../base/util.js";
import { ownHost } from "../owner/owner.js";
import { attempt } from "../base/errors.js";

/**
 * A friend's post opened: its list read from their site and checked. Returns {entries (as lists.js checkList shows
 * them, with each comment's writer's name), problem, changed, seen, mine}, or {error}.
 */
export async function friendThread(env, from, connection, id) {
  const db = env.DB;
  const person = await friendPerson(env, connection);
  if (!person) return { error: "Their site doesn't take signed comments yet." };
  // This friend's copy of it, if it's theirs: what this site keeps of a thread (threads.js) is only ever read or written
  // for the friend whose post it is, never for another friend's site asked about the same id (which could otherwise
  // spoil it, and make the friend whose post it is look as if they'd changed it).
  const copy = await db.prepare("SELECT author, checked_n, checked_head FROM copies WHERE id = ? AND connection_id = ?").bind(id, connection.id).first();
  // What this site checked before, kept (threads.js): then only what's after it is asked for, and checked from there.
  const kept = copy?.checked_n ? await keptThread(db, id, Number(copy.checked_n), String(copy.checked_head)) : null;
  const askedAt = now();
  const fetchList = async (after) => {
    try { return await callFriend(env, from, String(connection.origin), after ? `/_p/items/${id}?after=${after}` : `/_p/items/${id}`); } catch (error) {
      return { error: busyText(connection.name, error) };
    }
  };
  let data = await fetchList(kept ? Number(copy.checked_n) : 0);
  if (data.error && typeof data.error === "string" && !Array.isArray(data.entries)) return { error: data.error };
  // Everyone in it: their identities as their site passed them on (each checked as it's learnt), and their names.
  const names = new Map();
  const me = await ownHost(env);
  // Only those who wrote something in it (identities.js learnPeopleIn); their names kept, so pages elsewhere (a poll's
  // voters, an event's guests) can name them too.
  const learn = async (answer) => {
    for (const [p, name] of await learnPeopleIn(env, answer.people, signersIn(answer.entries), { delegations: answer.delegations, by: person, kind: "friend" })) names.set(p, name);
  };
  await learn(data);
  const hostState = await identityState(env, person);
  if (!hostState) return { error: "Their site's identity couldn't be checked." };
  const check = async (entries, from, kept = null) => checkList({ host: person, hostingKey: hostState.current.hosting, list: id,
    rules: await makeRules({ host: person, list: id, owner: copy ? String(copy.author) : String(data.owner ?? person) }).carryOn(kept ?? []), entries, signedHead: data.signedHead, from, lookups: lookupsWith(env, data.delegations) });
  let result = null;
  let changed = false;
  if (kept) {
    const entries = Array.isArray(data.entries) ? data.entries : [];
    // Checked against what was kept, so a delete or removal of something from before is held to the same rules.
    const next = await check(entries, null, kept);
    if (!next.problem) {
      const heads = new Map(entries.map((e) => [e.n, e.head]));
      const fresh = next.entries.map((e) => ({ ...e, head: heads.get(e.n) ?? null }));
      result = { entries: withNew(kept, fresh), problem: null };
      if (fresh.length && fitToKeep(fresh)) await keepThread(db, id, result.entries, firstChanged(result.entries, fresh));
      else if (fresh.length) await db.prepare("DELETE FROM thread_cache WHERE list = ?").bind(id).run(); // read whole next time
    } else {
      // Doesn't follow on from where this site got to: the whole conversation, as before, to show what it is now.
      data = await fetchList(0);
      if (data.error && !Array.isArray(data.entries)) return { error: data.error };
      await learn(data);
    }
  }
  if (!result) {
    const entries = Array.isArray(data.entries) ? data.entries : [];
    const from0 = data.checkpoint && (await checkHead(data.checkpoint, { hostingKey: hostState.current.hosting, host: person, list: id }));
    const whole = await check(entries, from0 ? { n: from0.n, head: from0.head } : null);
    // What this site checked before must still be there.
    const before = copy?.checked_n ? entries.find((e) => e.n === Number(copy.checked_n)) : null;
    changed = Boolean(copy?.checked_n && (!before || before.head !== copy.checked_head));
    const heads = new Map(entries.map((e) => [e.n, e.head]));
    result = { entries: whole.entries.map((e) => ({ ...e, head: heads.get(e.n) ?? null })), problem: whole.problem };
    if (copy && !whole.problem && !changed && result.entries.length && fitToKeep(result.entries)) await keepThread(db, id, result.entries);
  }
  names.set(person, String(connection.name));
  const last = result.entries.at(-1);
  if (copy && !result.problem && !changed && last && last.n !== Number(copy.checked_n ?? 0)) {
    await db.prepare("UPDATE copies SET checked_n = ?, checked_head = ? WHERE id = ? AND connection_id = ?").bind(last.n, last.head, id, connection.id).run();
  }
  // What the owner here sent to it, compared with what their site shows (sentchecks.js).
  if (me && !result.problem) await attempt(env, "Checking a friend's comments", compareThread(env, { where: { connection }, host: person, list: id, entries: result.entries, me: me.person, names, askedAt }));
  const mine = [...result.entries].reverse().find((e) => e.record?.author === me?.person)?.fp ?? null;
  // Named as the owner here knows them (names.js): friends by the name they approved, others as "friend of Ann".
  const shown = await peopleShown(db, result.entries.map((e) => e.by), { signed: names, friendHost: { person, name: String(connection.name) }, me: me?.person ?? null });
  return { entries: result.entries.map((e) => ({ ...e, name: e.by ? shown.names.get(e.by) ?? names.get(e.by) ?? "Someone" : null,
    ...(e.by && shown.tags.get(e.by)) })), problem: result.problem, changed,
    seen: last ? { n: last.n, h: last.head } : null, mine, host: person, commentsOff: data.commentsOff === true };
}
