// Introductions, and who may ask to be friends without a link. A friend's site introduces its owner's friends to the
// owner here (POST /_p/introduce: receiveIntroduction), or passes on someone asking through them (POST /_p/ask-through:
// passOnAsk); the owner here introduces friends to each other (introduceFriend, introduceTogether). An introduction
// still good, or a group the owner is in that lists them as a member, is the only reason a site may ask without a
// link (reasonFor). Each kind is capped, from one friend and overall (INTRODUCTIONS, PASSED_ON), and kept 60 days.
import { loadMembers } from "../groups/membership.js";
import { siteOrigin } from "../signed/sites.js";
import { cleanName, cleanText, htmlResponse, now, pageData, Refusal } from "../base/util.js";
import { connectionsMessage, introducedPage, introducePage } from "../views/connections.js";
import { rateWindow } from "../base/limits.js";
import { later } from "../base/later.js";
import { callFriend } from "../signed/calls.js";
import { pullItems, pullNew } from "./friendpull.js";
import { ownerName } from "../owner/owner.js";
import { friendReachedSql, groupJoinedSql } from "../copies/predicates.js";
import { attempt } from "../base/errors.js";
import { takeLog } from "../base/counted.js";

// A group's member list, kept to check a request's reason: it counts this long, and is asked for again (after answering,
// never while a stranger waits: security review 2026-11 M4) no more often than this, whether or not the group answers.
const MEMBERS = { trust: 3600, refresh: 3600 };
export const MAX_NOTE = 300; // an introduction's note
// Introductions: from one friend a day, and kept, at most; kept overall at most; for how long.
const INTRODUCTIONS = { perFriendDay: 20, perFriend: 20, kept: 100, days: 60 };
// Requests passed on for friends (ask-through): from one friend in a day, and overall in an hour, at most.
const PASSED_ON = { perFriendDay: 10, hour: 30 };

// Introductions still good (`i`, with `c` the friend who made it): from a friend still here who has also approved the
// owner here (their site has answered), not put away, and younger than INTRODUCTIONS.days. One ? : stillGoodSince().
const STILL_GOOD = `JOIN connections c ON c.id = i.connection_id AND ${friendReachedSql("c")}
  WHERE i.created_at > ? AND i.dismissed_at IS NULL`;
const stillGoodSince = () => now() - INTRODUCTIONS.days * 86400;

/** The introduction to `origin` the owner here holds, as { id, name, by }, or null. */
export const liveIntroduction = (db, origin) => db.prepare(`SELECT i.id, i.name, i.asked, c.name AS by FROM introductions i ${STILL_GOOD}
  AND i.origin = ? ORDER BY i.created_at DESC LIMIT 1`).bind(stillGoodSince(), origin).first();

/**
 * The introductions to show the owner (Home, Friends), newest first, as a statement (for db.batch or .all()): those
 * still good, to people the owner isn't connected with or asking yet. Not one a friend passed on for someone asking
 * (ask-through): their request follows it at once.
 * @param {any} db @param {{ limit?: number }} [options]
 */
export const introductionsToShow = (db, { limit } = {}) => db.prepare(`SELECT i.id, i.origin, i.name, i.note, c.name AS by_name
  FROM introductions i ${STILL_GOOD} AND i.asked IS NULL
    AND NOT EXISTS (SELECT 1 FROM connections k WHERE k.origin = i.origin AND k.connected_at IS NOT NULL)
  ORDER BY i.created_at DESC${limit ? ` LIMIT ${Number(limit)}` : ""}`).bind(stillGoodSince());

/**
 * Why `origin` may ask without a link, as { kind, name }, or null: an introduction to them from a friend, or a group
 * the owner here is in (never an address the asker chose) that lists them as a member. The group is asked at most
 * once a minute; what it said counts for 10 minutes.
 */
export async function reasonFor(env, origin, via) {
  const db = env.DB;
  if (via?.introduction === true) {
    const made = await liveIntroduction(db, origin);
    // One passed on by a friend in common (ask-through) says so: "you're both friends with Ann".
    return made && { kind: made.asked ? "friend" : "introduction", name: made.by };
  }
  const groupOrigin = siteOrigin(via?.group, env);
  const id = Number(via?.id);
  if (!groupOrigin || !Number.isSafeInteger(id) || id <= 0) return null;
  const group = await db.prepare(`SELECT * FROM groups WHERE origin = ? AND remote_id = ? AND ${groupJoinedSql()}`).bind(groupOrigin, id).first();
  if (!group) return null;
  // From the list kept here only: someone not yet proved (this is before their signature is checked) never makes this
  // site call the group, so how long the answer takes says nothing about which groups the owner is in, and nobody can
  // spend the owner's allowance at the group. A list that's old is asked for again after answering (the asker's site
  // tries once more, a few seconds later).
  const cached = await db.prepare("SELECT * FROM group_member_cache WHERE group_id = ?").bind(group.id).first();
  const age = cached ? now() - cached.checked_at : Infinity;
  const asked = now() - Math.max(Number(cached?.asked_at ?? 0), Number(cached?.checked_at ?? 0));
  if (asked >= MEMBERS.refresh) later(attempt(env, "Refreshing a group's members", refreshMembers(env, group, cached)));
  let listed = [];
  try { listed = JSON.parse(cached?.origins ?? "[]"); } catch {}
  return age < MEMBERS.trust && listed.includes(origin) ? { kind: "group", name: cached.name } : null;
}

/** Asks a group for its members again, for reasonFor; noted as asked even when it doesn't answer (kept as it was, and no fresher). */
async function refreshMembers(env, group, cached) {
  const db = env.DB;
  await db.prepare(`INSERT INTO group_member_cache (group_id, name, origins, checked_at, asked_at) VALUES (?, ?, ?, 0, ?)
    ON CONFLICT(group_id) DO UPDATE SET asked_at = excluded.asked_at`).bind(group.id, cached?.name ?? String(group.name ?? ""), cached?.origins ?? "[]", now()).run();
  const { group: info, members } = await loadMembers(env, group);
  const origins = members.filter((m) => m.from && !m.waiting).map((m) => m.from);
  await db.prepare("INSERT OR REPLACE INTO group_member_cache (group_id, name, origins, checked_at, asked_at) VALUES (?1, ?2, ?3, ?4, ?4)")
    .bind(group.id, info.name, JSON.stringify(origins), now()).run();
}

/**
 * A friend's site introducing the owner here to someone else: kept to show on Friends and Home. Returns [body, status].
 * @returns {Promise<import("../base/util.js").Answer>}
 */
export async function receiveIntroduction(env, url, peer, body) {
  // (`peer`: the friend's connection, from their signed call: caller.js friendCalling.)
  const db = env.DB;
  const origin = siteOrigin(body?.origin, env);
  if (!origin || origin === url.origin || origin === peer.origin) return [{ error: "That isn't someone to be introduced to." }, 400];
  const note = cleanText(body.content).slice(0, MAX_NOTE);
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
  const counted = await takeLog(db, { table: "introduce_log", value: Number(peer.id), at, keep: 86400, perKey: [INTRODUCTIONS.perFriendDay, 86400] });
  if (!counted) return [{ error: "That's a lot of introductions for now. Try again later." }, 429];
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
      ON CONFLICT (connection_id, origin) DO NOTHING`).bind(peer.id, origin, cleanName(body.name, "A friend"), note || null, at, INTRODUCTIONS.perFriend,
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
 * @returns {Promise<import("../base/util.js").Answer>}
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
  const counted = await takeLog(db, { table: "passed_on", value: String(peer.origin), at, keep: 86400,
    perKey: [PASSED_ON.perFriendDay, 86400], overall: [PASSED_ON.hour, rateWindow(3600)] });
  if (!counted) return [{ error: "That's a lot of requests to pass on for now. Try again later." }, 429];
  const friend = await db.prepare(`SELECT origin FROM connections WHERE origin = ? AND ${friendReachedSql()}`).bind(origin).first();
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

/** Introducing friend `id` to another: GET the page to choose who, POST {to, note} (a form) to do it. */
export async function introducing(request, env, id, me) {
  if (request.method === "POST") {
    const form = await request.formData().catch(() => new FormData());
    try {
      const { friend, other, trouble } = await introduceFriend(env, new URL(request.url).origin, id, { to: Number(form.get("to")), note: String(form.get("note") ?? "") });
      return htmlResponse(introducedPage(pageData(env, { friend, other, trouble, me })), trouble.length === 2 ? 400 : 200);
    } catch (error) {
      if (error instanceof Refusal) return htmlResponse(connectionsMessage({ title: NOT_YET, message: error.message, me }), error.status);
      throw error;
    }
  }
  const friends = await introducible(env, new URL(request.url).origin);
  const friend = friends.find((c) => c.id === id);
  if (!friend) return htmlResponse(connectionsMessage({ title: NOT_YET, message: NOT_INTRODUCIBLE, me }), 404);
  if (request.method !== "GET") return new Response("Not found", { status: 404 });
  const others = friends.filter((c) => c.id !== id);
  return htmlResponse(introducePage(pageData(env, { friend, others, maxNote: MAX_NOTE, me })));
}

/** Puts an introduction away: off Home and Friends, and not taken again for its 60 days, from anyone (receiveIntroduction). */
export async function dismissIntroduction(env, id) {
  await env.DB.prepare("UPDATE introductions SET dismissed_at = ? WHERE id = ?").bind(now(), id).run();
}

const NOT_YET = "Can't introduce them yet";
const NOT_INTRODUCIBLE = "Their site hasn't answered yours yet, which it does once they've approved you as a friend too. If they have,"
  + " their site may be offline for now: try again later.";

/**
 * Introduces friend `id` to another friend (`to`), with a note: both their sites are told. Returns { friend, other,
 * trouble } (the two, and what went wrong telling either; both going wrong is a failure too, shown as such).
 */
async function introduceFriend(env, origin, id, { to, note }) {
  // Friends both ways: their sites have answered this one, so they've approved the owner here too.
  const friends = await introducible(env, origin);
  const friend = friends.find((c) => c.id === id);
  if (!friend) throw new Refusal(NOT_INTRODUCIBLE, 404);
  const others = friends.filter((c) => c.id !== id);
  const other = others.find((c) => c.id === to);
  if (!other) throw new Refusal("Choose who to introduce them to.", 400);
  note = cleanText(note).slice(0, MAX_NOTE);
  const tell = (whom, about) => callFriend(env, origin, whom.origin, "/_p/introduce",
    { body: { type: "Introduce", origin: about.origin, name: about.name, ...(note && { content: note }) } });
  const told = await Promise.allSettled([tell(friend, other), tell(other, friend)]);
  const trouble = told.map((t, i) => t.status === "rejected" && `${[friend, other][i].name}'s site: ${t.reason.message}`).filter(Boolean);
  return { friend, other, trouble };
}

/**
 * Friends both ways (their sites have answered this one, so they've approved the owner here too), by name. A friend
 * whose site this one hasn't heard from yet (just approved, say: it's only noted when their posts are next fetched,
 * usually as Home loads) is asked first, as Home would, so someone approved a minute ago can be introduced straight away.
 */
export async function introducible(env, origin) {
  await pullNew(env, origin, 8000);
  return (await env.DB.prepare(`SELECT * FROM connections WHERE ${friendReachedSql()} ORDER BY name COLLATE NOCASE`).all()).results;
}

export const TOGETHER_MAX = 10; // people introduced to each other at once (each site takes 20 introductions a day from one friend)
/**
 * Several friends introduced to each other, as if each pair had been: nothing is made or kept here. Each call
 * {to, others, note} tells one of them (to) about each of the rest; the page calls it once for each person chosen, so
 * a call never needs more than TOGETHER_MAX - 1 of the 50 calls to other sites a request gets.
 */
export async function introduceTogether(env, origin, body) {
  const friends = await introducible(env, origin);
  const byId = new Map(friends.map((c) => [c.id, c]));
  const friend = byId.get(Number(body.to));
  const ids = [...new Set(Array.isArray(body.others) ? body.others.map(Number) : [])].filter((id) => id !== friend?.id);
  const others = ids.map((id) => byId.get(id)).filter(Boolean);
  if (!friend || !others.length || others.length !== ids.length) throw new Refusal("Choose friends who've approved you too.", 400);
  if (others.length > TOGETHER_MAX - 1) throw new Refusal(`Up to ${TOGETHER_MAX} people at a time.`, 400);
  const note = cleanText(String(body.note ?? "")).slice(0, MAX_NOTE);
  const told = await Promise.allSettled(others.map((about) => callFriend(env, origin, friend.origin, "/_p/introduce",
    { body: { type: "Introduce", origin: about.origin, name: about.name, ...(note && { content: note }) } })));
  const failed = told.find((t) => t.status === "rejected")?.reason;
  if (!failed) return;
  throw new Refusal(failed.status === 429 ? "their site has had a lot of introductions today; try tomorrow" : failed.message, 502);
}
