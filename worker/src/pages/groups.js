// Groups and events (routes.js): the list of groups, making and joining one, a group's posts, members and calendar
// (each read from the group's own site), and the Events calendar.
import { tidyLabel } from "../../public/static/labels.js";
import { groupProblem } from "../views/groups.js";
import { likedHere } from "../posts/likes.js";
import { blockedAmong } from "../friends/blocks.js";
import { friendshipsOf } from "../friends/friendship.js";
import { friendEvents } from "../friends/friendcopies.js";
import { dateOver } from "../posts/items.js";
import { workOut } from "../posts/itemkinds.js";
import { thread as itemComments } from "../posts/items.js";
import { dateKey, datesOf, eventDays, finishedAt, hasDate, icsFile, monthAround, monthSpan, readDay, readMonth, readWeek, ruleDates, weekSpan } from "../posts/calendar.js";
import { MAX_GROUP_PHOTOS, maxMembers } from "../base/limits.js";
import { whereAmI } from "../update/deploy.js";
import * as membership from "../groups/membership.js";
import * as groupcopies from "../groups/groupcopies.js";
import { readThread } from "../copies/readthread.js";
import { groupSource } from "../copies/sources.js";
import { selfHosted, serverCommand } from "../base/hosting.js";
import { now, withoutKeys } from "../base/util.js";
import { safeNext } from "../owner/auth.js";
import { peopleShown } from "../signed/names.js";
import { Problem, all, first } from "./data.js";
import { forgetGoneWords } from "./posts.js";
import { ownHost } from "../owner/owner.js";
import { friendSql, groupJoinedSql, groupSignedSql } from "../copies/predicates.js";
import { linkInfo } from "../groups/groupjoin.js";

/** The owner's groups, with comments waiting in each. (What's coming up in them is on Events.) */
export async function groupsIndex(ctx) {
  const list = await all(ctx.db, `SELECT g.*, (SELECT COUNT(*) FROM notices n WHERE n.group_id = g.id AND n.created_at > ?) AS notes
    FROM groups g WHERE ${groupJoinedSql("g")} ORDER BY g.name COLLATE NOCASE`, [ctx.user.activity_seen_at ?? 0]);
  // Groups whose Worker this site made, but which it didn't finish claiming.
  const unfinished = await all(ctx.db, "SELECT id, name, origin FROM groups WHERE joined_at IS NULL AND script != '' ORDER BY created_at");
  return { groups: list.map(withoutKeys), unfinished, connected: ctx.connected };
}

const LIST_SECONDS = 366 * 86400; // the List view: from now, up to a year ahead
const PAST_SHOWN = 30; // a group's calendar says earlier months may be missing events once this many past ones are listed

/**
 * Which view of a calendar a page asks for (?view=month, week or list; month by default), and the moments it covers:
 * { view, month, day, week, from, to }. `month` and `day` for the month's grid, `week` (its Monday) for a week.
 */
function calendarView(params, zone) {
  const view = ["week", "list"].includes(params.get("view")) ? params.get("view") : "month";
  const month = readMonth(params.get("month"), zone);
  const week = readWeek(params.get("week"), zone);
  const at = now();
  const [from, to] = view === "week" ? weekSpan(week, zone) : view === "list" ? [at, at + LIST_SECONDS] : monthSpan(month, zone);
  return { view, month, day: view === "month" ? readDay(params.get("day"), month) : null, week, from, to };
}

/** What a calendar page needs to know about the view it's showing (calendarView), as plain data. */
const calendarShown = ({ view, month, day, week, from, to }) => ({ view, month, day, week, from, to });

/** An event as the calendar shows it: when, where, whose, where it's answered, and the owner's answer. */
const calendarItem = (e, more) => ({ title: e.title, starts_at: e.starts_at, ends_at: e.ends_at ?? null, all_day: e.all_day ? 1 : 0,
  time_zone: e.time_zone, place: e.place ?? null, cancelled_at: e.cancelled_at ?? null, ...more });

/**
 * Events: a month's calendar of everything the owner could go to (their own events, friends' they're invited to, and
 * their groups', read from each group now), invitations still to answer, and making an event.
 */
export async function eventsIndex(ctx, params) {
  const { db } = ctx;
  const shown = calendarView(params, ctx.zone);
  const { from, to } = shown;
  const at = now();
  const joined = await db.prepare(`SELECT * FROM groups WHERE ${groupSignedSql()} ORDER BY name COLLATE NOCASE`).all();
  // The owner's signed events, and friends' they're invited to (kept as copies), with their answers.
  // Friends' read twice: those that could be in the view, and those still to come (for invitations), each at most so many
  // a friend (friendcopies.js friendEvents).
  const [ownSigned, friendSigned, friendComing] = await Promise.all([
    db.prepare("SELECT id, content FROM items WHERE audience = 'invited'").all(),
    friendEvents(db, from, to),
    friendEvents(db, at, Number.MAX_SAFE_INTEGER),
  ]);
  const inSpan = (e) => finishedAt(e) >= from && e.starts_at < to;
  const items = [
    ...ownSigned.results.map((r) => ({ id: String(r.id), e: JSON.parse(String(r.content)).event })).filter(({ e }) => e && inSpan(e))
      .map(({ id, e }) => calendarItem({ ...e, cancelled_at: e.cancelled ? e.cancelled_at ?? 1 : null }, { kind: "own", href: `/posts/${id}`, who: "Your event" })),
    ...friendSigned.filter((c) => c.event.answer !== "no" && inSpan(c.event))
      .map((c) => calendarItem(c.event, { kind: "friend", href: `/friend/${c.connection.id}/posts/${c.id}`, who: `${c.connection.name}'s event`,
        answer: c.event.answer })),
  ];
  // Groups' events are kept here as copies (groupcopies.js): nothing to ask. Each date of a repeating one (6d) on its
  // own, with the owner's answer to it.
  for (const g of joined.results) {
    for (const p of await groupcopies.groupEvents(ctx.env, g, [], { from, to })) {
      for (const d of datesOf(p.event, { from, to })) {
        if (d.answer === "no" || !inSpan(d)) continue;
        items.push(calendarItem(d, { kind: "group", href: `/groups/${g.id}/posts/${p.id}${d.date ? `?date=${d.date}` : ""}`, who: g.name, answer: d.answer }));
      }
    }
  }
  items.sort((a, b) => a.starts_at - b.starts_at);
  return {
    ...calendarShown(shown), items,
    invitations: [
      // Invitations still to answer, for events still to come and not called off: answered here as anywhere else,
      // signed, and passed on by this site (friendcopies.js).
      ...friendComing.filter((c) => !c.event.answer && !c.event.cancelled_at && finishedAt(c.event) >= at && c.list)
        .map((c) => calendarItem(c.event, { connection: c.connection.id, key: c.id, who: c.connection.name, href: `/friend/${c.connection.id}/posts/${c.id}`,
          relay: `/_admin/friend/${c.connection.id}/items/${c.id}/records`, list: c.list, version: c.version })),
    ].sort((a, b) => a.starts_at - b.starts_at),
    // Friends who can be invited to a signed event: those with an identity.
    friends: await all(db, `SELECT id, name FROM connections WHERE ${friendSql()} AND identity IS NOT NULL
      ORDER BY name COLLATE NOCASE`),
    // The site's public signing key for notifications, which a device is given when it turns them on (push.js).
  };
}

/** Starting a group: its own Worker, made in the owner's Cloudflare account (groupsites.js), or on their own server. */
export async function groupNew(ctx) {
  // Self-hosted (hosting.js): a group's site made on the server by a command, then claimed here.
  if (selfHosted(ctx.env)) return { selfHosted: true, command: serverCommand("new-group"), maxPhotos: MAX_GROUP_PHOTOS };
  let address = null;
  try {
    address = whereAmI(ctx.url);
  } catch {}
  return { connected: ctx.connected, domain: address?.domain ?? null, maxPhotos: MAX_GROUP_PHOTOS };
}

/** Opened from a group's invite link: join it? */
export async function groupJoin(ctx, params) {
  const link = params.get("link") ?? "";
  // From a link on another site (a group's invite page sends people here): nothing is fetched until the owner says so,
  // so another site can't make this one fetch an address of its choosing just by being visited.
  if (ctx.fromElsewhere) return { confirm: true, link };
  try {
    const info = await linkInfo(ctx.env, ctx.url, link);
    if (info.joined) return Response.redirect(`${ctx.url.origin}/groups/${info.joined}`, 302);
    return { info, link };
  } catch (error) {
    return { error: error.message };
  }
}

/**
 * What a group's site said was wrong, from the status it answered (its words are only for showing, and can change): "waiting"
 * (403: not let in yet) or "gone" (401, 409, 410: not a member any more, or closed). Anything else is null: couldn't load it.
 */
function problemKind(error) {
  if (error?.kind) return error.kind;
  if (error?.status === 403) return "waiting";
  return [401, 409, 410].includes(error?.status) ? "gone" : null;
}

/**
 * Only the owner reads a group from here. `load` gets the owner's membership (with the key to call the group's site)
 * and returns the page's data, or a Response, or throws to say what's wrong; the page is given the membership
 * without its keys.
 */
export async function fromGroup(ctx, id, load) {
  const joined = await first(ctx.db, `SELECT * FROM groups WHERE id = ? AND ${groupJoinedSql()}`, [Number(id)]);
  if (!joined) return null;
  let data;
  try {
    data = await load(joined);
  } catch (error) {
    throw new Problem(groupProblem, { membership: withoutKeys(joined), message: error.message, kind: problemKind(error) });
  }
  // The membership last, so nothing the group's site said can stand in for it.
  return data instanceof Response ? data : { ...data, membership: withoutKeys(joined) };
}

export async function groupHome(ctx, params, id) {
  return fromGroup(ctx, id, async (g) => {
    // One whose setting up didn't finish (no identity): only finishing it, or taking it off the list.
    if (!g.identity) return { unset: true };
    // Closed, and its 30 days are up: gone (groups.js).
    if (membership.groupGoneHere(g)) return { gone: true };
    // Its newest posts kept here, after asking what's changed (groupcopies.js); older ones read.
    const before = Number(params.get("before")) || null;
    // With one of the group's labels (public/static/labels.js), from what's kept here.
    const label = tidyLabel(params.get("label") ?? "") ?? "";
    const got = await groupcopies.groupPosts(ctx.env, ctx.url.origin, g, { before: label ? null : before, label });
    if (got.error || !got.info) throw got.error ?? new Error("The group's site sent something unexpected.");
    // Its pinned posts, at the top of its newest page (and not again below them).
    const pinned = !before && !label ? await groupcopies.pinnedPosts(ctx.env, ctx.url.origin, g, got.info.pinned ?? [], got.info.people) : [];
    const pinnedIds = new Set(pinned.map((p) => p.id));
    return { group: got.info, posts: got.posts.filter((p) => !pinnedIds.has(p.id)), pinned, next: label ? null : got.next, before,
      maxPhotos: MAX_GROUP_PHOTOS, label };
  });
}

/**
 * A group's Photos (PROTOCOL.md 10.16): its albums, as its site says, and every photo posted there, newest first, a page
 * of posts at a time (`before`), read from the group and checked.
 */
export async function groupPhotos(ctx, params, id) {
  return fromGroup(ctx, id, async (g) => {
    if (!g.identity) throw new Error("This group isn't set up yet: finish setting it up from its page.");
    if (membership.groupGoneHere(g)) throw Object.assign(new Error("This group has closed, and gone."), { kind: "gone" });
    const info = await groupcopies.pullGroup(ctx.env, ctx.url.origin, g);
    const before = Number(params.get("before")) || null;
    const [albums, got] = await Promise.all([membership.albumsOf(ctx.env, g), groupcopies.groupPhotoPosts(ctx.env, ctx.url.origin, g, { before })]);
    if (got.error) throw got.error;
    return { group: info, albums, posts: got.posts, next: got.next, before, me: (await ownHost(ctx.env))?.person ?? null };
  });
}

/** One of a group's albums (PROTOCOL.md 10.16): its photos, newest first, a page of posts at a time, and adding to it. */
export async function groupAlbum(ctx, params, id, albumId) {
  return fromGroup(ctx, id, async (g) => {
    if (!g.identity || membership.groupGoneHere(g)) throw new Error("That album isn't there any more.");
    const info = await groupcopies.pullGroup(ctx.env, ctx.url.origin, g);
    const before = Number(params.get("before")) || null;
    const [albums, got] = await Promise.all([membership.albumsOf(ctx.env, g), groupcopies.groupPhotoPosts(ctx.env, ctx.url.origin, g, { album: albumId, before })]);
    const album = albums.albums.find((a) => a.id === albumId);
    if (!album) throw new Error("That album isn't there any more. Its photos are still in Photos.");
    if (got.error) throw got.error;
    return { group: info, album, posts: got.posts, next: got.next, before, me: (await ownHost(ctx.env))?.person ?? null };
  });
}

/**
 * A signed group's post, with its comments read from the group and checked. `photo`: one of its photos
 * (from 1), with that photo's own comments instead.
 */
export async function groupItemPost(ctx, params, id, itemId, photo = null) {
  return fromGroup(ctx, id, async (g) => {
    if (!g.identity) throw new Error("That post isn't there any more.");
    const info = await groupcopies.pullGroup(ctx.env, ctx.url.origin, g);
    let item = (await groupcopies.groupCopy(ctx.env, g, itemId, info?.people)) ?? (await groupcopies.fetchGroupItem(ctx.env, ctx.url.origin, g, itemId, info?.people));
    if (!item) throw new Error("That post isn't there any more.");
    // Its photo links run out or soon will (groupcopies.js refreshGroupLinks): asked for again, with new ones.
    if (await groupcopies.refreshGroupLinks(ctx.env, ctx.url.origin, g, [item])) item = (await groupcopies.groupCopy(ctx.env, g, itemId, info?.people)) ?? item;
    if (photo !== null) {
      const at = Number(photo);
      if (!(at >= 1 && at <= item.photos.length) || !item.photos[at - 1]?.item) throw new Error("That photo isn't there any more.");
      const back = params.get("back") ? safeNext(params.get("back"), ctx.url) : `/groups/${g.id}#gi-${itemId}`;
      const { admins: _, ...photoComments } = await groupComments(ctx, g, item.photos[at - 1].item, info?.people);
      void _;
      // A post with one photo: its photo's page is the post's, with the post's comments (as Facebook does).
      const onPost = item.photos.length === 1 ? await groupComments(ctx, g, itemId, info?.people) : null;
      const photoId = item.photos[at - 1].item;
      // Its heart (likes.js): filled if the owner here likes it; on the owner's own, who likes it, as the group told them alone.
      const photoLiked = (await likedHere(ctx.db, [photoId])).has(photoId);
      return { group: info, item, index: at, back, ...photoComments, photoLiked,
        ...(onPost && { postThread: onPost.thread && { thread: onPost.thread, list: onPost.list }, postProblem: onPost.problem }) };
    }
    const shown = await groupComments(ctx, g, itemId, info?.people);
    // A poll counted again from its checked list, as a friend's is (friendItemPost).
    if (item.poll && shown.counted) {
      const worked = workOut(shown.counted, { id: itemId, author: item.author });
      const ordered = (o) => JSON.stringify(Object.fromEntries(Object.entries(o).sort()));
      if (item.tally && ordered(item.tally.votes ?? {}) !== ordered(worked.tally.votes)) {
        shown.problem ??= `${g.name}'s site's totals were wrong; these are counted from the votes themselves.`;
      }
      await ctx.db.prepare("UPDATE copies SET tally = ? WHERE id = ? AND group_id = ?").bind(JSON.stringify(worked.tally), itemId, g.id).run();
    }
    // A repeating event: the date asked for (?date=), or its next, read from the group and checked too, and
    // its answers counted from what's signed.
    if (item.event?.rrule) {
      const asked = params.get("date");
      const at = now();
      const date = asked && hasDate(item.event, asked) ? asked
        : ruleDates(item.event).find((d) => !item.event.skipped.includes(d) && dateOver(item.event, d) > at) ?? null;
      const t = date ? await groupcopies.groupDate(ctx.env, ctx.url.origin, g, itemId, date, shown.admins ?? new Set()) : null;
      if (t && !t.error) {
        if (t.problem) shown.problem ??= `${g.name}'s site sent answers for ${date} that don't add up, so what's after that isn't shown.`;
        const copy = await ctx.db.prepare("SELECT tally FROM copies WHERE id = ? AND group_id = ?").bind(itemId, g.id).first();
        const tally = JSON.parse(String(copy?.tally ?? "null")) ?? { answers: {} };
        const said = tally.dates?.[date]?.answers ?? {};
        const plain = (o) => JSON.stringify(Object.entries(o).map(([p, a]) => [p, a.answer]).sort());
        if (plain(said) !== plain(t.answers)) shown.problem ??= `${g.name}'s site's answers for that date were wrong; these are counted from the answers themselves.`;
        tally.dates = { ...tally.dates, [date]: { answers: Object.fromEntries(Object.entries(t.answers).map(([p, a]) => [p, { answer: a.answer, version: a.version }])),
          off: t.off, list: t.seen ? { n: t.seen.n, head: t.seen.h } : null } };
        await ctx.db.prepare("UPDATE copies SET tally = ? WHERE id = ? AND group_id = ?").bind(JSON.stringify(tally), itemId, g.id).run();
        shown.checkedDate = date;
      }
    }
    item = (await groupcopies.groupCopy(ctx.env, g, itemId, info?.people)) ?? item;
    const { admins: _, ...rest } = shown;
    void _;
    return { group: info, item, ...rest };
  });
}

/** The comments on a signed group's post or photo (its own list, `id`), read from the group and checked. */
async function groupComments(ctx, g, id, people = []) {
  const t = await readThread(ctx.env, ctx.url.origin, groupSource(g), id, { people });
  if (t.error) return { thread: null, list: null, problem: t.error };
  const read = t.entries.map((e) => ({ n: e.n, fp: e.fp, taken: e.taken, failed: e.state === "failed",
    r: e.record ? { record: e.record, content: e.content } : null }));
  const comments = itemComments(read, { item: id });
  const name = (p) => t.names.get(p) ?? "Someone";
  const photoLikes = t.likes ? { count: t.likes.count, names: t.likes.people.map(name) } : null;
  const blocked = await blockedAmong(ctx.db, comments.map((c) => c.author));
  for (const c of comments) {
    c.blocked = blocked.has(c.author); // folded away (blocks.js)
    if (c.author) c.name = name(c.author);
    // How each is known here (names.js): "your friend", "not your friend Bob", a friend's new name.
    if (c.author) Object.assign(c, t.tags.get(c.author));
    // Removed by the group's owner, or one of its admins (lists.js GroupRules).
    // …or by the group itself, clearing up after someone removed (grouphost.js clearUp).
    if (c.removedBy) c.removedByName = c.removedBy === t.host ? "the group" : c.removedBy === t.owner ? `the group's owner, ${name(c.removedBy)}`
      : t.admins.has(c.removedBy) ? `${name(c.removedBy)}, an admin` : name(c.removedBy);
  }
  await forgetGoneWords(ctx.db, comments);
  // As on a friend's post: a friend's name leads to their page, and any other member can be asked to be friends.
  const ties = await friendshipsOf(ctx.db, comments.map((c) => c.author));
  for (const c of comments) c.tie = c.author ? ties.get(c.author) ?? null : null;
  const me = await ownHost(ctx.env);
  const problem = t.problem ? `${g.name}'s site sent a conversation that doesn't add up, so what's after that isn't shown.`
    : t.changed ? `${g.name}'s site has changed this conversation since you last saw it.` : null;
  const counted = read[0]?.n === 1 ? read.map((e) => ({ e, r: e.failed ? null : e.r })) : null; // as friendComments
  return { thread: comments, list: { host: t.host, me: me?.person, seen: t.seen, mine: t.mine, commentsOff: t.commentsOff === true,
    askVia: { group: g.id } }, problem, counted, admins: t.admins, photoLikes };
}

/** Changing an event the owner here added to a signed group. */
export async function groupItemEventEdit(ctx, params, id, itemId) {
  return fromGroup(ctx, id, async (g) => {
    if (!g.identity) throw new Error("That isn't an event you added.");
    const info = await groupcopies.pullGroup(ctx.env, ctx.url.origin, g);
    const item = await groupcopies.groupCopy(ctx.env, g, itemId, info?.people);
    if (!item?.event || !item.mine || !item.list) throw new Error("That isn't an event you added.");
    return { group: info, item, list: item.list };
  });
}

/** A signed group's event as a calendar file. */
export async function groupItemEventFile(ctx, params, id, itemId) {
  return fromGroup(ctx, id, async (g) => {
    const item = g.identity && (await groupcopies.groupCopy(ctx.env, g, itemId));
    if (!item?.event) throw new Error("That isn't an event.");
    const page = `${ctx.url.origin}/groups/${g.id}/posts/${item.id}`;
    const body = icsFile(item.event, { uid: `${item.id}@${new URL(g.origin).host}`, url: page, about: [item.text, `${g.name}: ${page}`].filter(Boolean).join("\n\n") });
    return new Response(body, { headers: { "Content-Type": "text/calendar; charset=utf-8",
      "Content-Disposition": 'attachment; filename="event.ics"', "Cache-Control": "private, no-store" } });
  });
}


/** A photo in a group's post, among that post's photos, with ✕ going back to where the post was (?back=, on this site). */

/** A group's calendar: events to come, and adding one. */
export async function groupCalendar(ctx, params, id) {
  const shown = calendarView(params, ctx.zone);
  return fromGroup(ctx, id, async (g) => {
    // Its events kept here, after asking what's changed (groupcopies.js).
    if (!g.identity) throw new Error("This group isn't set up yet: finish setting it up from its page.");
    const info = await groupcopies.pullGroup(ctx.env, ctx.url.origin, g);
    const events = await groupcopies.groupEvents(ctx.env, g, info?.people);
    const at = now();
    const upcoming = events.filter((p) => finishedAt(p.event) >= at).sort((a, b) => a.event.starts_at - b.event.starts_at);
    const past = events.filter((p) => finishedAt(p.event) < at).sort((a, b) => b.event.starts_at - a.event.starts_at);
    const { view, month, day, week, from, to } = shown;
    // Every date of every event, a repeating event's each on its own (with the owner's answer to it). Only the dates the
    // view shows are worked out: a group may hold many events that repeat.
    const posts = [...past.slice().reverse(), ...upcoming];
    const items = posts.flatMap((p) => datesOf(p.event, { from, to }).map((d) => ({ ...d, kind: "group", who: info?.name ?? g.name,
      href: `/groups/${g.id}/posts/${p.id}${d.date ? `?date=${d.date}` : ""}` })));
    // The month's (or the chosen day's) events, as the cards under the grid.
    const key = monthAround(month).key;
    const inView = (p) => datesOf(p.event, { from, to }).flatMap(eventDays).some((k) => (day ? k === dateKey(day) : k.startsWith(key)));
    return { group: info, items, coming: view === "list" ? items.filter((e) => finishedAt(e) >= at) : [], posts: posts.filter(inView),
      // A month before the oldest event the group still lists (`past` is newest first) may have had others.
      missing: past.length >= PAST_SHOWN && key < eventDays(past.at(-1).event)[0].slice(0, 7),
      noUpcoming: upcoming.length === 0, view, month, day, week };
  });
}

/** Changing an event the owner here added. */

/** An event as a calendar file, to open in the owner's own calendar. */

/** Who's in a group; for its admins, also requests to join, the invite link, and running it. */
export async function groupMembers(ctx, params, id) {
  return fromGroup(ctx, id, async (g) => ({
    // Closed, and its 30 days are up: nobody's left to list, and its owner can delete its site (groupsites.js).
    ...(membership.groupGoneHere(g) ? { gone: true, members: [], group: null } : await taggedMembers(ctx, await membership.loadMembers(ctx.env, g))),
    max: maxMembers(ctx.env), connected: ctx.connected,
    // Self-hosted, its data stays on the server until a command removes it (hosting.js).
    deleteCommand: selfHosted(ctx.env) && g.role === "owner" ? serverCommand(`delete-group ${new URL(g.origin).host}`) : null,
    // Where the owner stands with each member, to offer asking them to be friends (connect.js).
    friends: await all(ctx.db, "SELECT id, origin, approved_at, reached_at, invited_as FROM connections WHERE connected_at IS NOT NULL"),
  }));
}

/**
 * A group's members, each marked as the owner here knows them (names.js): "your friend", a friend's new name, or "not
 * your friend Bob" for a look-alike of a friend, the group's owner or an admin.
 */
async function taggedMembers(ctx, data) {
  const members = Array.isArray(data.members) ? data.members : [];
  const owner = members.find((m) => m.role === "owner" && m.person)?.person ?? "";
  const names = new Map(members.filter((m) => m.person).map((m) => [m.person, m.name]));
  const admins = new Set(members.filter((m) => m.role === "admin" && m.person).map((m) => m.person));
  const me = (await ownHost(ctx.env))?.person ?? null;
  const shown = await peopleShown(ctx.db, members.map((m) => m.person), { signed: names, group: { owner, names, admins }, me });
  return { ...data, members: members.map((m) => (m.person && m.person !== me ? { ...m, name: shown.names.get(m.person) ?? m.name, ...shown.tags.get(m.person) } : m)) };
}
