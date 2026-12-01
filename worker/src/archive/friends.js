// Friends' pages (routes.js): the list of friends, the owner's lists, a friend's posts and photos (and their shared
// Facebook archive, read from their site), and telling a friend or a group's admins about something.
import { tidyLabel } from "../../public/static/labels.js";
import { friendProblem } from "../views/friends.js";
import { audienceChoices } from "../friendlists.js";
import { blockedList } from "../blocks.js";
import { isMuted, mutedList } from "../mutes.js";
import { connectionById, friendItems, friendThread, noteAnswer, olderItems, pullItems, refreshLinks, rememberPicture } from "../friendcopies.js";
import { namesFor } from "../items.js";
import { callFriend } from "../calls.js";
import { raised } from "../reports.js";
import * as friend from "../friends.js";
import * as groups_ from "../groupcopies.js";
import { onCloudflare } from "../hosting.js";
import { now } from "../util.js";
import { safeNext } from "../auth.js";
import { peopleShown } from "../names.js";
import { FRIEND_PAGE, Problem, first, pageNumber } from "./data.js";
import { fromGroup } from "./groups.js";
import { INTRODUCTIONS_SQL, INTRODUCTION_DAYS } from "./home.js";

/** One of the owner's lists of friends, to change: it, and the friends who can be on it. */
export async function friendListEdit(ctx, params, id) {
  const { lists, friends, waiting } = await audienceChoices(ctx.db);
  const list = lists.find((l) => l.id === Number(id));
  return list ? { list, friends, waiting } : null;
}

/** Only the owner reads friends' sites from here. `load` gets the connection and returns the page's data. */
export async function fromFriend(ctx, id, load) {
  /** @type {(Row<"connections"> & Record<string, any>) | null} the row, and what the page adds to it (facebook, avatar…) */
  const connection = await connectionById(ctx.db, id);
  if (!connection) return null;
  // Who they are in the Facebook download is looked up while their site is asked (nothing there needs it).
  const facebook = facebookSelf(ctx.db, connection);
  facebook.catch(() => {}); // waited for below, either way
  // A self-hosted friend's site can't be checked (hosting.js): their page says so.
  connection.selfHosted = !onCloudflare(connection.origin, ctx.env);
  // Their identity seen in two versions (identities.js): said on their page (security review 2026-11 L7).
  connection.frozen = Boolean(connection.identity
    && (await first(ctx.db, "SELECT frozen_at FROM identities WHERE person = ? AND frozen_at IS NOT NULL", [String(connection.identity)])));
  try {
    const data = await load(connection);
    // Their signed name, if it's changed since the owner approved them (names.js): shown, with a way to use it.
    if (connection.identity) connection.renamed = (await peopleShown(ctx.db, [String(connection.identity)])).tags.get(String(connection.identity))?.renamed ?? null;
    // Muted (mutes.js): their page says so, with Unmute.
    connection.muted = await isMuted(ctx.db, connection.identity);
    connection.facebook = await facebook;
    await noteAnswer(ctx.db, connection).run();
    if (data instanceof Response) return data; // somewhere else to go (a photo in a signed post: friendPhoto)
    return { ...data, friend: connection };
  } catch (error) {
    connection.facebook = await facebook;
    await noteAnswer(ctx.db, connection, error).run();
    throw new Problem(friendProblem, { friend: connection, message: error.message });
  }
}

/**
 * The owner's Friends: friends on afterwrd (connected sites), each linked, if the owner says so, to who they are in
 * the Facebook download; then everyone else from that download. Matching names are suggested, never assumed.
 */
export async function friendsIndex(ctx) {
  const { db } = ctx;
  const [connections, links, people, requests, invites, introductions] = await db.batch([
    // (`frozen`: their identity seen in two versions, said on Friends: security review 2026-11 L7.)
    db.prepare(`SELECT c.*, (SELECT 1 FROM identities i WHERE i.person = c.identity AND i.frozen_at IS NOT NULL) AS frozen FROM connections c
      WHERE c.connected_at IS NOT NULL AND c.approved_at IS NOT NULL ORDER BY c.name COLLATE NOCASE`),
    db.prepare("SELECT * FROM friend_links"),
    db.prepare("SELECT id, name, friend_since FROM facebook_people WHERE is_me = 0 AND friend_since IS NOT NULL ORDER BY name COLLATE NOCASE"),
    db.prepare(`SELECT id, origin, name, identity, invited_as, via_kind, via_name, connected_at FROM connections
      WHERE connected_at IS NOT NULL AND approved_at IS NULL ORDER BY connected_at DESC`),
    db.prepare(`SELECT person_name, MAX(created_at) AS invited_at FROM connect_links
      WHERE person_name IS NOT NULL AND used_at IS NULL AND expires_at > ? GROUP BY person_name`).bind(now()),
    db.prepare(INTRODUCTIONS_SQL).bind(now() - INTRODUCTION_DAYS * 86400),
  ]);
  const same = (a, b) => a.localeCompare(b, "en", { sensitivity: "accent" }) === 0;
  const linked = new Map(links.results.map((l) => [l.connection_id, l]));
  const taken = links.results.filter((l) => l.person_name);
  const friends = connections.results.map((c) => {
    const link = linked.get(c.id);
    if (link?.person_name) return { ...c, person: people.results.find((p) => same(p.name, link.person_name)) ?? { name: link.person_name } };
    if (link) return c; // they said the suggestion wasn't them
    const matches = people.results.filter((p) => same(p.name, c.name) && !taken.some((t) => same(t.person_name, p.name)));
    return matches.length === 1 ? { ...c, suggestion: matches[0] } : c;
  });
  // Where each Facebook friend stands: on afterwrd, asking to connect, invited, or not yet.
  const facebook = people.results.map((p) => ({
    ...p,
    friend: friends.find((f) => f.person && same(f.person.name, p.name)),
    asking: requests.results.find((r) => r.invited_as && same(r.invited_as, p.name)),
    invited: invites.results.find((i) => same(i.person_name, p.name))?.invited_at,
  }));
  // Requests show only what their site said when it connected: nothing is fetched from a site you haven't approved,
  // so a stranger can't slow this page down or see when you look at it.
  return { friends, facebook, requests: requests.results, introductions: introductions.results,
    blocked: await blockedList(db), muted: await mutedList(db) };
}

/** Who a friend on afterwrd is in the owner's Facebook download, if the owner has linked them. */
export async function facebookSelf(db, connection) {
  return first(db, `SELECT p.id, p.name FROM friend_links l JOIN facebook_people p ON p.name = l.person_name COLLATE NOCASE AND p.is_me = 0
    WHERE l.connection_id = ? LIMIT 1`, [connection.id]);
}

/** The form for telling someone about something (reports.js): what, from the link that opened it. */
export function reportAsk(ctx, params, base) {
  const [item, about, post] = ["item", "about", "post"].map((k) => String(params.get(k) ?? ""));
  if (![item, about, post].every((x) => /^[A-Za-z0-9_-]{43}$/.test(x))) return null;
  return { ...base, item, about, post, back: safeNext(params.get("back") ?? "/", ctx.url) };
}

/**
 * What's being reported, as read and checked from where it is (a thread just read): its writer's name and words, or
 * null if it isn't there, so the form only ever asks about something the owner can see.
 */
export function reportedIn(t, about) {
  const e = Array.isArray(t?.entries) ? t.entries.find((x) => x.fp === about && x.state === "ok" && x.record) : null;
  return e ? { name: String(e.name ?? "Someone"), text: String(e.content?.text ?? "").slice(0, 2000), post: e.record.kind === "item",
    photos: Array.isArray(e.content?.photos) ? e.content.photos.length : 0 } : null;
}

export async function friendReportForm(ctx, params, id) {
  const c = await first(ctx.db, "SELECT * FROM connections WHERE id = ? AND approved_at IS NOT NULL", [Number(id)]);
  const ask = c && reportAsk(ctx, params, { where: "friend", place: Number(c.id), to: String(c.name), placeName: String(c.name) });
  const what = ask && reportedIn(await friendThread(ctx.env, ctx.url.origin, c, ask.item).catch(() => null), ask.about);
  return what ? { ...ask, what } : null;
}

export async function groupReportForm(ctx, params, id) {
  const g = await first(ctx.db, "SELECT * FROM groups WHERE id = ? AND joined_at IS NOT NULL AND identity IS NOT NULL", [Number(id)]);
  const ask = g && reportAsk(ctx, params, { where: "group", place: Number(g.id), to: "the admins", placeName: String(g.name) });
  const what = ask && reportedIn(await groups_.groupThread(ctx.env, ctx.url.origin, g, ask.item).catch(() => null), ask.about);
  return what ? { ...ask, what } : null;
}

/** What friends have raised about comments on the owner's posts. */
export async function ownReports(ctx) {
  return { where: "own", reports: await raised(ctx.db, (people) => namesFor(ctx.db, people)) };
}

/** What members have raised with a group's admins, for an admin: from the group's site. */
export async function groupReports(ctx, params, id) {
  return fromGroup(ctx, id, async (g) => {
    if (!["owner", "admin"].includes(String(g.role))) throw new Error("Only the group's admins see what's been raised.");
    const data = await callFriend(ctx.env, ctx.url.origin, String(g.origin), "/_group/admin/reports");
    const text = (v, max = 5000) => (typeof v === "string" ? v.slice(0, max) : null);
    const list = (v) => (Array.isArray(v) ? v.map((x) => text(x, 500)).filter(Boolean).slice(0, 50) : []);
    const ok = /^[A-Za-z0-9_-]{43}$/;
    // As the group's site said it, kept to its shape.
    const reports = (Array.isArray(data?.reports) ? data.reports : []).filter((r) => ok.test(r?.about ?? "") && ok.test(r?.post ?? "")).slice(0, 500)
      .map((r) => ({ about: r.about, post: r.post, authorName: text(r.authorName, 100) ?? "Someone",
        copy: { kind: r.copy?.kind === "item" ? "item" : "comment", text: text(r.copy?.text) ?? "", photos: Number(r.copy?.photos) || 0 },
        reasons: list(r.reasons), notes: list(r.notes), reporters: list(r.reporters), unnamed: r.unnamed === true || Number(r.unnamed) > 0, first: Number(r.first) || 0,
        open: r.open === true, outcome: text(r.outcome, 20), handledByName: text(r.handledByName, 100), handledAt: Number(r.handledAt) || null, word: text(r.word, 300) }));
    return { where: "group", group: { id: Number(g.id), name: String(g.name) }, reports };
  });
}

export async function friendHome(ctx, params, id) {
  return Response.redirect(`${ctx.url.origin}/friend/${id}/posts`, 302);
}

export async function friendPosts(ctx, params, id) {
  return fromFriend(ctx, id, async (c) => {
    // Older posts (?before=<time>): read from their site, further back than this one keeps (friendcopies.js
    // olderItems); if their site can't say, those kept here.
    const before = Number(params.get("before")) || null;
    // With one of their labels (public/static/labels.js): their posts kept here that have it.
    const label = tidyLabel(params.get("label") ?? "") ?? "";
    if (label) {
      if (c.avatar_url && Number(c.avatar_exp) > now()) c.avatar = { thumbSrc: String(c.avatar_url) };
      return { posts: [], paging: null, items: await friendItems(ctx.db, { connection: c.id, label, limit: 100 }), older: { next: null, said: null }, label };
    }
    if (before) {
      if (c.avatar_url && Number(c.avatar_exp) > now()) c.avatar = { thumbSrc: String(c.avatar_url) };
      const older = await olderItems(ctx.env, ctx.url.origin, c, before);
      let { items, next } = older;
      let said = null;
      if (older.outdated || older.unreachable) {
        const kept = await friendItems(ctx.db, { connection: c.id, before, limit: FRIEND_PAGE + 1 });
        items = kept.slice(0, FRIEND_PAGE);
        next = kept.length > FRIEND_PAGE ? items.at(-1).created_at : null;
        said = older.outdated ? `${c.name}'s site needs updating before it can show posts older than ${items.length ? "these" : "this"}.`
          : `${c.name}'s site isn't answering just now${items.length ? ", so these are the older posts kept here" : ""}.`;
      }
      if (await refreshLinks(ctx.env, ctx.url.origin, items, { work: ctx.work })) items = await friendItems(ctx.db, { connection: c.id, ids: items.map((i) => i.id) });
      return { posts: [], paging: null, items, older: { next, said } };
    }
    const { posts, paging, avatar, cover } = await friend.friendPosts(ctx.env, ctx.url.origin, c, pageNumber(params));
    Object.assign(c, { avatar, cover });
    if (avatar) await rememberPicture(ctx.db, c, avatar)?.run();
    // Their signed posts, kept here (friendcopies.js), on the first page, asked for afresh first: the newest, then
    // older ones a page at a time (above).
    if (pageNumber(params) === 1) await pullItems(ctx.env, ctx.url.origin, c).catch(() => null);
    const read = () => (pageNumber(params) === 1 ? friendItems(ctx.db, { connection: c.id, limit: FRIEND_PAGE + 1 }) : Promise.resolve([]));
    let items = await read();
    // Those whose photo links run out or soon will, asked for again (friendcopies.js refreshLinks).
    if (await refreshLinks(ctx.env, ctx.url.origin, items, { work: ctx.work })) items = await read();
    const next = items.length > FRIEND_PAGE ? items[FRIEND_PAGE - 1].created_at : null;
    return { posts, paging, items: items.slice(0, FRIEND_PAGE), older: { next, said: null } };
  });
}

/** One of a friend's Facebook posts, if they share them. */
export async function friendPost(ctx, params, id, key) {
  return fromFriend(ctx, id, async (c) => {
    const p = await friend.friendPost(ctx.env, ctx.url.origin, c, key);
    if (!p) throw new Error("That post isn't there any more.");
    return { post: p };
  });
}

export async function friendPhotos(ctx, params, id) {
  return fromFriend(ctx, id, async (c) => ({ albums: await friend.friendAlbums(ctx.env, ctx.url.origin, c) }));
}

export async function friendAlbum(ctx, params, id, key) {
  return fromFriend(ctx, id, async (c) => ({ album: await friend.friendAlbum(ctx.env, ctx.url.origin, c, key, pageNumber(params)) }));
}

/**
 * A friend's photo, among the rest of its album; or, opened from their post (?in=post), among that post's photos, with
 * ✕ going back to where the post was (?back=, a page on this site). Worked out here from the post their site sends
 * with the photo, so it's the same whatever version their site is.
 */
export async function friendPhoto(ctx, params, id, hash) {
  return fromFriend(ctx, id, async (c) => {
    const m = await friend.friendPhoto(ctx.env, ctx.url.origin, c, hash);
    // afterwrd 2: a photo in their signed post opens on its own page there, with its signed comments (friendcopies.js).
    if (m.inItem) {
      const back = params.get("back") ? safeNext(params.get("back"), ctx.url) : m.album ? `/friend/${c.id}/photos/album/${m.album.key}` : `/friend/${c.id}/photos`;
      return Response.redirect(`${ctx.url.origin}/friend/${c.id}/posts/${m.inItem.post}/photos/${m.inItem.index}?${new URLSearchParams({ in: "post", back })}`, 302);
    }
    const photos = m.post?.photos ?? [];
    const at = params.get("in") === "post" ? photos.findIndex((p) => p.hash === m.hash) : -1;
    if (at < 0) return { photo: { ...m, inPost: null } };
    const back = params.get("back") ? safeNext(params.get("back"), ctx.url) : `/friend/${c.id}/posts#f${c.id}-${m.post.key}`;
    return { photo: { ...m, inPost: { index: at + 1, total: photos.length, prev: photos[at - 1]?.hash ?? null,
      next: photos[at + 1]?.hash ?? null, back, stay: `?${new URLSearchParams({ in: "post", back })}` } } };
  });
}

// --- groups, each its own Worker, read from there (membership.js) ------------------------------------------------------
