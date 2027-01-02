// The group's own site as host of its posts: who it is (hostOf: its identity, hosting key, members list and owner),
// who may act on a post there (its owner, and its admins for a remove or a calloff), the proofs of an admin's role a
// reader needs (roleProofs), a post as a member's site is sent it (memberItem), a member's signed profile kept, and
// clearing up what a removed member wrote. groups.js, groupposts.js and groupnotes.js all need these, and none of them
// needs the rest of each other.
import { groupSelf, membersNow } from "./groupmembers.js";
import { listEntries, takeRecord, tombstoneDates } from "../signed/listhost.js";
import { checkProfile, keepNewerProfile } from "../signed/profiles.js";
import { identityState } from "../signed/identities.js";
import { deleteWithPhotos } from "../posts/items.js";
import { lookupsFor } from "../signed/delegations.js";
import { hostingKey } from "../owner/hostingkey.js";
import { makeRecord, recordOf } from "../../public/static/records.js";
import { decode, fromB64url } from "../../public/static/signed.js";
import { markRemoved } from "./reports.js";
import { ownIdentity } from "../owner/owner.js";
import { likesOf } from "../posts/likes.js";
import { itemForCaller } from "../friends/friendhost.js";
import { dateList } from "../signed/lists.js";

/**
 * This group as host: its identity and hosting key, its members list's id, and its owner (from its identity); null
 * before it has an identity.
 */
export async function hostOf(env) {
  const self = await groupSelf(env);
  const own = self && (await ownIdentity(env.DB));
  return self && own?.state.current.owner ? { ...self, owner: String(own.state.current.owner) } : null;
}

/** The group's side of GroupRules (lists.js) where no admin can act (anything but a remove or a calloff): only its owner. */
export const ownerOnlyRules = (self) => ({ owner: self.owner, admin: () => false });

/**
 * The group's side of GroupRules (lists.js) for a remove or a calloff: its owner, and who's an admin at a point in its
 * members list (read here, so only these two ask).
 */
export async function adminRules(env, self) {
  const roles = await membersNow(env, self);
  return {
    owner: self.owner,
    admin: (person, at) => roles.roleOf(person) === "admin" && Boolean(at) && Number.isSafeInteger(at.n) && roles.heads.get(at.n) === at.h
      && (roles.changedAt.get(person) ?? 0) <= at.n,
  };
}

/**
 * Everything `author` wrote here removed by the group itself, with its hosting key (lists.js GroupRules lets the host
 * remove), once an admin has removed them and asked for it: "Remove and clear up" (docs/safety-plan.md 3.4). Their posts
 * go whole (photos and comments with them); their comments on others' posts go one by one. Readers see each "removed
 * by" the group. Uncapped, as admins' removals are; at most `limit` a go, so one go fits in a request. Returns
 * {removed, more}: `more` when there's still some to go.
 */
export async function clearUp(env, author, { limit = 300 } = {}) {
  const db = env.DB;
  const self = await hostOf(env);
  if (!self) return { removed: 0, more: false };
  const key = await hostingKey(env);
  const rules = ownerOnlyRules(self);
  const lookups = lookupsFor(env);
  // Every list they wrote on that's an item's (one date's answers of a repeating event aren't words), to the end, a page
  // at a time: it's only finished once there are none left.
  const page = async (after) => (await db.prepare(`SELECT DISTINCT a.list, i.author, i.type FROM authored a JOIN items i ON i.id = a.list
    WHERE a.author = ? AND a.list > ? ORDER BY a.list LIMIT 500`).bind(author, after).all()).results;
  let removed = 0;
  for (let results = await page(""); results.length; results = await page(String(results.at(-1)?.list))) for (const item of results) {
    const { list } = item;
    let targets;
    if (String(item.author) === author) {
      targets = item.type === "post" ? [String(list)] : []; // a photo goes with its post
    } else {
      const entries = await listEntries(db, String(list));
      const records = entries.map((e) => (recordOf(e.sent)));
      const gone = new Set(records.filter((r) => r && (r.kind === "delete" || r.kind === "remove")).map((r) => r.about));
      targets = entries.filter((e, i) => records[i]?.kind === "comment" && records[i].author === author && !gone.has(e.fp)).map((e) => e.fp);
    }
    for (const about of targets) {
      if (removed >= limit) return { removed, more: true };
      const at = await db.prepare("SELECT n, head, deleted_at FROM lists WHERE id = ?").bind(String(list)).first();
      if (!at || at.deleted_at) break;
      const made = await makeRecord({ kind: "remove", author: self.person, host: self.person, item: String(list),
        seen: { n: Number(at.n), h: String(at.head) }, prev: null, about }, undefined, key);
      const answer = await takeRecord(db, { sent: made.sent, host: self, lookups, group: rules });
      if (answer.refused) continue;
      removed += 1;
      await markRemoved(db, about, self.person);
      if (answer.deleted) {
        await tombstoneDates(db, String(list)); // a repeating event's dates go with it
        await deleteWithPhotos(env, String(list));
      }
    }
  }
  return { removed, more: false };
}

/** A member's signed name, if they sent one: kept, to name them to others in the group. */
export async function keepMemberProfile(env, person, profile) {
  if (!profile) return;
  const state = await identityState(env, person);
  const named = state && (await checkProfile(profile, state));
  if (named) await keepNewerProfile(env.DB, person, profile, named.at);
}

/**
 * For each of `people` (admins who removed something or called it off), what shows they're an admin: the owner's
 * newest signed `role` record making them one, and the `join` it's about, both as the members list holds them.
 */
export async function roleProofs(env, self, people) {
  const wanted = new Set(people);
  const joins = new Map();
  const out = {};
  for (const e of await listEntries(env.DB, self.list)) {
    const record = recordOf(e.sent);
    if (!record) continue;
    if (record.kind === "join" && wanted.has(record.author)) joins.set(e.fp, { person: record.author, sent: e.sent });
    // The owner's newest record making them an admin: a later one making them a member again doesn't undo what they did
    // as an admin before it (the group checked their role at the time, role_at), so it isn't the proof sent.
    if (record.kind === "role" && record.author === self.owner && joins.has(record.about)
      && decode(fromB64url(e.sent.content ?? ""))?.role === "admin") {
      const j = joins.get(record.about);
      out[j.person] = { join: j.sent, role: e.sent };
    }
  }
  return out;
}

/**
 * A post (an `items` row joined with its list's n and head) as `member` is sent it: as a friend's site sends one
 * (friendhost.js itemForCaller, with photo links for them), plus the signed records that make it what it is now (its
 * writer's edits and changes, and an admin calling it off), each with when it was taken, so a member's site works its
 * words and details out from what's signed, not from this site's say-so (copies.js keepCopy).
 */
export async function memberItem(env, origin, row, member, entries = null) {
  entries ??= await listEntries(env.DB, String(row.id));
  const item = await itemForCaller(env, origin, row, Number(member.id), entries);
  const records = [...item.records];
  for (const e of entries.slice(1)) {
    const r = recordOf(e.sent);
    if (r?.kind === "calloff") records.push({ n: e.n, fp: e.fp, taken: e.taken, sent: e.sent });
  }
  records.sort((a, b) => a.n - b.n);
  // A repeating event's dates called off, each from its own list, so members see which are off by signature.
  const tally = row.tally ? JSON.parse(String(row.tally)) : null;
  for (const [date, d] of Object.entries(tally?.dates ?? {})) {
    if (!d?.off) continue;
    const e = (await listEntries(env.DB, dateList(String(row.id), date))).find((x) => recordOf(x.sent)?.kind === "calloff");
    if (e) records.push({ n: e.n, fp: e.fp, taken: e.taken, date, sent: e.sent });
  }
  // Likes on it (likes.js): to the member who wrote it, and to nobody else.
  if (String(row.author) === String(member.identity)) {
    const l = (await likesOf(env.DB, [String(row.id)])).get(String(row.id));
    return { ...item, records, likes: { count: l?.count ?? 0, people: l?.people ?? [] } };
  }
  return { ...item, records };
}
