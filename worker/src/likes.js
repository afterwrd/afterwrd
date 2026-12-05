// Likes (PROTOCOL.md 7.10, migrations/0069): one kind, on posts and photos, never comments. A like is a signed record
// (`like`, or `unlike` to take it back), made in the liker's browser like anything else they write, but never on the
// item's list: the list is read and checked by everyone who can see the item, so likes kept there would be counted by
// all. Its host keeps them apart (`likes`), and only ever shows them to whoever wrote what's liked: on a person's site
// that's its owner, who reads them here; in a group, the group tells the writer's site alone (memberItem, `likes`).
// Nobody else sees a count, or who. The liker's own site remembers what they've liked (`liked`), to fill in the heart.
// A like is never news: no notification, no notice, no note.
import { stampSent } from "./keys.js";
import { checkRecord } from "./records.js";
import { lookupsFor, namesFor, sentDelegationOf, withDelegation } from "./items.js";
import { callFriend } from "./calls.js";
import { safeNext } from "./auth.js";
import { messagePage } from "./views/pages.js";
import { parseRecord } from "../public/static/records.js";
import { fromB64url } from "../public/static/signed.js";
import { html, now } from "./util.js";
import { ownHost } from "./owner.js";

const ID_RE = /^[A-Za-z0-9_-]{43}$/;
// How far from now a like's own time may be when it arrives: it's sent as it's made, so an older one is being sent
// again by someone, and a newer one's clock is wrong.
const FRESH_SECONDS = 3600;
// Likes and unlikes one person may send a site in a day (rows written are what the free plan counts).
const LIKES_A_DAY = 200;

/**
 * A like or unlike from `person` (the caller, already recognised), as `body` ({sent, delegation}) carries it, on an item
 * here of `host` (this site's identity: the owner's, or the group's), checked: well-formed, signed by a browser key
 * their identity allowed, theirs, for this host, about an item that's here, isn't theirs, and that `mayLike` (they can
 * see it). Kept if it's newer than what they last said about it. Returns {liked} or {error, status}.
 * @param {Env} env @param {{ person: string, host: string, body: any, mayLike: (item: string) => Promise<boolean> }} what
 */
export async function takeLike(env, { person, host, body, mayLike }) {
  const db = env.DB;
  const sent = body?.sent;
  const record = typeof sent?.record === "string" ? parseRecord(fromB64url(sent.record)) : null;
  if (!record || (record.kind !== "like" && record.kind !== "unlike") || !ID_RE.test(record.item ?? "")) return { error: "That isn't a like.", status: 400 };
  if (record.author !== person) return { error: "That isn't your site's to send.", status: 403 };
  if (record.host !== host) return { error: "That belongs somewhere else.", status: 400 };
  if (Math.abs(record.at - now()) > FRESH_SECONDS) return { error: "That like is too old, or its clock is wrong.", status: 400 };
  const item = await db.prepare("SELECT author, type FROM items WHERE id = ?").bind(record.item).first();
  if (!item || (item.type !== "post" && item.type !== "photo") || !(await mayLike(record.item))) return { error: "That post isn't here any more.", status: 404 };
  if (String(item.author) === person) return { error: "You can't like what you wrote.", status: 400 };
  const allowed = await sentDelegationOf(env, person, body.delegation, record.key);
  if (!allowed) return { error: "That isn't signed by them.", status: 400 };
  const got = await checkRecord(sent, { ...withDelegation(lookupsFor(env), allowed), at: now() });
  if (!got) return { error: "That isn't signed by them.", status: 400 };
  const liked = record.kind === "like" ? 1 : 0;
  const was = await db.prepare("SELECT liked, at FROM likes WHERE item = ? AND person = ?").bind(record.item, person).first();
  // Saying again what's already so changes nothing, and writes nothing.
  if (was && Number(was.liked) === liked) return { liked: Boolean(liked), changed: false };
  // At most LIKES_A_DAY a day from one person, so nobody can wear out the site's daily writes by liking and unliking.
  const today = Number((await db.prepare("SELECT COUNT(*) AS n FROM likes_taken WHERE person = ? AND at > ?").bind(person, now() - 86400).first())?.n ?? 0);
  if (today >= LIKES_A_DAY) return { error: "That's a lot of likes for one day. Try again tomorrow.", status: 429 };
  // Each record counts once (likes_taken), and the newest they've signed wins, or, signed in the same second (a quick
  // change of mind), the one that came last: so one sent again can't undo a later change of mind.
  const fresh = await db.prepare("INSERT OR IGNORE INTO likes_taken (fp, person, at) VALUES (?, ?, ?) RETURNING fp").bind(got.fp, person, now()).first();
  if (!fresh || (was && record.at < Number(was.at))) return { liked: Boolean(was?.liked), changed: false };
  await db.batch([
    db.prepare(`INSERT INTO likes (item, person, liked, at, sent) VALUES (?, ?, ?, ?, ?)
      ON CONFLICT (item, person) DO UPDATE SET liked = excluded.liked, at = excluded.at, sent = excluded.sent`)
      .bind(record.item, person, liked, record.at, JSON.stringify(sent)),
    // Kept a day (as long as the count above looks back), then let go: a record that old is refused anyway.
    db.prepare("DELETE FROM likes_taken WHERE at < ?").bind(now() - 86400 - FRESH_SECONDS),
  ]);
  return { liked: Boolean(liked), changed: true };
}

/**
 * Who has liked each of `items` (ids) here, for whoever wrote them: {count, people (person ids, newest first)} by item.
 * @param {D1Database} db @param {string[]} items
 */
export async function likesOf(db, items) {
  const out = new Map();
  if (!items.length) return out;
  const { results } = await db.prepare(`SELECT item, person FROM likes WHERE liked = 1 AND item IN (SELECT value FROM json_each(?))
    ORDER BY at DESC`).bind(JSON.stringify(items)).all();
  for (const r of results) {
    const was = out.get(String(r.item)) ?? { count: 0, people: [] };
    was.count++;
    if (was.people.length < 200) was.people.push(String(r.person));
    out.set(String(r.item), was);
  }
  return out;
}

/** likesOf, with each person named as the owner here knows them: {count, names} by item, for the owner's own pages. */
export async function likesShown(db, items) {
  const found = await likesOf(db, items);
  const names = await namesFor(db, [...found.values()].flatMap((l) => l.people));
  return new Map([...found].map(([item, l]) => [item, { count: l.count, names: l.people.map((p) => names.get(p) ?? "Someone") }]));
}

/** Which of `items` the owner here has liked (on friends' and groups' sites), as a Set. @param {D1Database} db */
export async function likedHere(db, items) {
  if (!items.length) return new Set();
  const { results } = await db.prepare("SELECT item FROM liked WHERE item IN (SELECT value FROM json_each(?))").bind(JSON.stringify(items)).all();
  return new Set(results.map((r) => String(r.item)));
}

/** Notes, after their host took it, that the owner here now likes (or doesn't) `item`. @param {D1Database} db */
const rememberLiked = (db, item, liked) => (liked
  ? db.prepare("INSERT INTO liked (item, at) VALUES (?, ?) ON CONFLICT (item) DO UPDATE SET at = excluded.at").bind(item, now())
  : db.prepare("DELETE FROM liked WHERE item = ?").bind(item)).run();

/**
 * The owner liking (or taking back a like on) a friend's post or photo (`connectionId`), or one in a group (`group`, its
 * row): their browser signed it (ui/sign.js); this site passes it on with the delegation behind it (POST /_p/like),
 * remembers it once taken (to fill in the heart), and goes back where the owner was. A form, sent in place.
 * @param {Request} request @param {Env} env @param {URL} url
 * @param {{ id: string, connectionId?: number | null, group?: any }} where
 */
export async function relayLike(request, env, url, { id, connectionId = null, group = null }) {
  const db = env.DB;
  const form = await request.formData().catch(() => new FormData());
  const back = new URL(safeNext(String(form.get("back") ?? "/"), url), url.origin);
  const refused = (message) => html(messagePage(message, { href: back.pathname + back.search, label: "Go back" }), 400);
  let sent = null;
  try { sent = JSON.parse(String(form.get("sent") ?? "")); } catch {}
  if (!sent) return refused("This browser can't sign for you yet. Choose Let this browser sign, on Home or in Your devices.");
  const me = await ownHost(env);
  const record = typeof sent.record === "string" ? parseRecord(fromB64url(sent.record)) : null;
  if (!me || !record || record.author !== me.person || record.item !== id || (record.kind !== "like" && record.kind !== "unlike")) {
    return refused("That didn't work. Try again.");
  }
  const delegation = await db.prepare("SELECT bytes, proof FROM delegations WHERE key = ? AND expires_at > ?").bind(record.key, now()).first();
  if (!delegation) return refused("This browser can't sign for you any more. Sign out and sign in again.");
  const body = { sent: await stampSent(env, sent), delegation: { bytes: String(delegation.bytes), proof: JSON.parse(String(delegation.proof)) } };
  const there = connectionId !== null
    ? await db.prepare("SELECT origin, name FROM connections WHERE id = ? AND approved_at IS NOT NULL").bind(connectionId).first()
    : group && { origin: group.origin, name: group.name };
  if (!there) return refused("That post isn't here any more.");
  let answer;
  try {
    answer = await callFriend(env, url.origin, String(there.origin), "/_p/like", { body, ...(group && { timeout: 25_000 }) });
  } catch (error) {
    // A site from before likes doesn't know the call.
    if (error.status === 404 && /^Not found/.test(String(error.message))) return refused(`${there.name}'s site needs updating before you can like things there.`);
    return refused(`Couldn't send it: ${String(error.message).replace(/\.$/, "")}.`);
  }
  await rememberLiked(db, id, answer.liked === true);
  return Response.redirect(back.href, 303);
}
