// The site's pages for the owner: their posts and photos (made on afterwrd, and from their Facebook download, in the
// same tables, told apart by `source`), Facebook's record of their life there (facebook_*), friends, groups and
// events. Of the Facebook download, only the sections chosen when importing are served.
//
// This file is the router: which address is which page (ROUTES), and drawing it with the header every page shares. The
// loaders, which gather each page's data, are beside it by area, as views/ draws them: facebook.js (the Facebook
// download, Posts, Photos, Memories), posts.js (a post's own page, the owner's or a friend's), home.js (Home,
// Notifications, Help), friends.js and groups.js (with Events); what they share is in data.js.
import { audienceChoices } from "../friendlists.js";
import { connectedToken } from "../cloudflare.js";
import { newCount } from "./comments.js";
import { profilePictures } from "../photos.js";
import { waitingRelease } from "../update.js";
import { ID_PATTERN, now, pageData } from "../util.js";
import { Problem, all, first } from "./data.js";
import * as archiveViews from "../views/archive.js";
import * as eventViews from "../views/events.js";
import * as friendViews from "../views/friends.js";
import * as groupViews from "../views/groups.js";
import * as homeViews from "../views/home.js";
import * as itemViews from "../views/items.js";
import * as notificationViews from "../views/notifications.js";
import * as reportViews from "../views/reports.js";
import { album, comments, friends, likes, memories, overview, person, photo, photoByHash, photos, post, posts, tagged, timeline } from "./facebook.js";
import { friendAlbum, friendHome, friendListEdit, friendPhoto, friendPhotos, friendPost, friendPosts, friendReportForm, friendsIndex, groupReportForm, groupReports, ownReports } from "./friends.js";
import { eventsIndex, groupAlbum, groupCalendar, groupHome, groupItemEventEdit, groupItemEventFile, groupItemPost, groupJoin, groupMembers, groupNew, groupPhotos, groupsIndex } from "./groups.js";
import { activity, helpData, home } from "./home.js";
import { diary, friendItemEventFile, friendItemPhoto, friendItemPost, itemEventEdit, itemEventFile, itemPost } from "./posts.js";
import { getSettingStatement, SETTING } from "../settings.js";
import { ownerName } from "../owner.js";
import { friendAskingSql, friendSql } from "../predicates.js";

// The signed-in pages' views, by area (each file in views/ draws one area). Built here, where it's used, and not in a
// file the loaders share: they import each other, and a list built as one of them loads could be made before the views
// it spreads have loaded.
const views = { ...archiveViews, ...homeViews, ...friendViews, ...groupViews, ...eventViews, ...itemViews, ...notificationViews, ...reportViews };

// [pattern, section(s) any of which must be published (null: always), loader, view]. A loader gathers the page's
// data and returns it as plain data (no HTML, and never a key: util.js pageData), or a Response (a redirect, a file),
// or null for 404; the view (views/: archive, home, friends, groups, events) turns the data into the page. A loader that can't reach a friend's or
// group's site throws a Problem, shown by that view instead.
/** @type {Array<[RegExp, string | string[] | null, (ctx: any, params: URLSearchParams, ...match: string[]) => any, ((frame: any, data: any) => any) | null]>} */
const ROUTES = [
  [/^\/$/, null, home, views.homePage],
  [/^\/overview$/, "overview", overview, views.overviewPage],
  [/^\/memories$/, null, memories, views.memoriesPage],
  // Where to turn when something's wrong that afterwrd can't put right (views/help.js).
  [/^\/help$/, null, helpData, views.helpPage],
  // Telling a friend, or a group's admins, about something; and what's been raised with the owner, or a group they run.
  [/^\/friend\/(\d+)\/report$/, null, friendReportForm, views.reportFormPage],
  [/^\/groups\/(\d+)\/report$/, null, groupReportForm, views.reportFormPage],
  [/^\/reports$/, null, ownReports, views.reportsPage],
  [/^\/groups\/(\d+)\/reports$/, null, groupReports, views.reportsPage],
  [/^\/timeline$/, "timeline", timeline, views.timelinePage],
  [/^\/posts$/, "posts", posts, views.postsPage],
  // (Always shown: Posts is always published, for posts written here. So it can start alongside the header.)
  [/^\/posts\/(post-\d+-[0-9a-f]{8})$/, null, post, views.postPage],
  // afterwrd 2: the owner's own signed posts (items.js), by their id.
  [new RegExp(String.raw`^/posts/(${ID_PATTERN})$`), null, itemPost, views.itemPage],
  // …and a friend's, read and checked from their site (friendcopies.js).
  [new RegExp(String.raw`^/friend/(\d+)/posts/(${ID_PATTERN})$`), null, friendItemPost, views.friendItemPage],
  [new RegExp(String.raw`^/friend/(\d+)/posts/(${ID_PATTERN})/photos/(\d{1,2})$`), null, friendItemPhoto, views.friendItemPhotoPage],
  // …and signed events: changing one's own, and adding one to a calendar.
  [new RegExp(String.raw`^/posts/(${ID_PATTERN})/event$`), null, itemEventEdit, views.itemEventEditPage],
  [new RegExp(String.raw`^/posts/(${ID_PATTERN})/event\.ics$`), null, itemEventFile, null],
  [new RegExp(String.raw`^/friend/(\d+)/posts/(${ID_PATTERN})/event\.ics$`), null, friendItemEventFile, null],
  [/^\/comments$/, "comments", comments, views.commentsPage],
  [/^\/likes$/, "likes", likes, views.likesPage],
  [/^\/photos$/, "photos", photos, views.photosPage],
  [/^\/photos\/tagged$/, "photos", tagged, views.taggedPage],
  [/^\/photos\/album\/([^/]+)$/, "photos", album, views.albumPage],
  [/^\/photos\/(\d+)$/, "photos", photo, views.photoPage],
  [/^\/photos\/sha256\/([0-9a-f]{64})$/, "photos", photoByHash, null],
  [/^\/friends$/, "friends", friends, views.friendsPage],
  [/^\/people\/(\d+)$/, "friends", person, views.personPage],
  [/^\/activity$/, null, activity, views.activityPage],
  [/^\/friend$/, null, friendsIndex, views.friendsIndexPage],
  // The owner's diary: their posts for nobody but them, locked in their browser (diary.js).
  [/^\/diary$/, null, diary, views.diaryPage],
  // The owner's lists of friends, for who sees a post (friendlists.js).
  [/^\/friend\/lists$/, null, (ctx) => audienceChoices(ctx.db), views.friendListsPage],
  [/^\/friend\/lists\/(\d{1,15})$/, null, friendListEdit, views.friendListPage],
  [/^\/friend\/(\d+)$/, null, friendHome, null],
  [/^\/friend\/(\d+)\/posts$/, null, friendPosts, views.friendPostsPage],
  [/^\/friend\/(\d+)\/posts\/(post-\d+-[0-9a-f]{8})$/, null, friendPost, views.friendPostPage],
  [/^\/friend\/(\d+)\/photos$/, null, friendPhotos, views.friendPhotosPage],
  [/^\/friend\/(\d+)\/photos\/album\/(\d+|other|videos)$/, null, friendAlbum, views.friendAlbumPage],
  [/^\/friend\/(\d+)\/photos\/([0-9a-f]{64})$/, null, friendPhoto, views.friendPhotoPage],
  [/^\/app$/, null, () => ({}), views.appPage], // Add to home screen
  [/^\/groups$/, null, groupsIndex, views.groupsIndexPage],
  [/^\/events$/, null, eventsIndex, views.eventsPage],
  [/^\/groups\/new$/, null, groupNew, views.groupNewPage],
  [/^\/groups\/join$/, null, groupJoin, views.groupJoinPage],
  [/^\/groups\/(\d{1,15})$/, null, groupHome, views.groupPage],
  // A group's posts (groupcopies.js), by their id.
  [new RegExp(String.raw`^/groups/(\d{1,15})/posts/(${ID_PATTERN})$`), null, (ctx, params, id, item) => groupItemPost(ctx, params, id, item), views.groupItemPage],
  // …and one of its photos.
  [new RegExp(String.raw`^/groups/(\d{1,15})/posts/(${ID_PATTERN})/photos/(\d{1,2})$`), null, groupItemPost, views.groupItemPhotoPage],
  [new RegExp(String.raw`^/groups/(\d{1,15})/posts/(${ID_PATTERN})/edit$`), null, groupItemEventEdit, views.groupItemEventEditPage],
  [new RegExp(String.raw`^/groups/(\d{1,15})/posts/(${ID_PATTERN})/event\.ics$`), null, groupItemEventFile, null],
  [/^\/groups\/(\d{1,15})\/members$/, null, groupMembers, views.groupMembersPage],
  [/^\/groups\/(\d{1,15})\/calendar$/, null, groupCalendar, views.groupCalendarPage],
  [/^\/groups\/(\d{1,15})\/photos$/, null, groupPhotos, views.groupPhotosPage],
  [/^\/groups\/(\d{1,15})\/albums\/([A-Za-z0-9_-]{16})$/, null, groupAlbum, views.groupAlbumPage],
];

export async function renderArchive(request, env, url, user, work) {
  const db = env.DB;
  const ctx = {
    env, db, url, user, work,
    zone: request.cf?.timezone ?? "Europe/London", // where the reader is, as near as Cloudflare can tell
    connected: Boolean(connectedToken(request)), // an hour's Cloudflare token from Connect (cloudflare.js), for groups
    // Opened from a link on another site, not from this site's own pages or typed in (the session cookie is Lax, so it
    // comes along): a page that does outbound work on a GET asks first (security review 2026-12 K2).
    fromElsewhere: ["cross-site", "same-site"].includes(request.headers.get("Sec-Fetch-Site") ?? ""),
  };
  const framing = db.batch([
    getSettingStatement(db, SETTING.sections),
    db.prepare(`SELECT p.*, pm.hash AS profile_hash, cm.hash AS cover_hash FROM facebook_people p
      LEFT JOIN media pm ON pm.id = p.profile_media_id
      LEFT JOIN media cm ON cm.id = p.cover_media_id
      WHERE p.is_me = 1`),
  ]);
  // `chosen` is what the owner published from Facebook: until it's known, a loader waits for it (await ctx.chosen).
  ctx.chosen = framing.then(([settings]) => settings.results[0] ? JSON.parse(settings.results[0].value) : []);
  ctx.chosen.catch(() => {}); // a failure comes through `framing` below
  // A page shown whatever's published needs nothing else the header looks up, so its own lookups start now,
  // alongside the header's, instead of after them: on Cloudflare each wait for the database costs 10–15 ms.
  const route = ROUTES.find(([pattern]) => pattern.test(url.pathname));
  const early = route && (!route[1] || [route[1]].flat().some((s) => ALWAYS_SHOWN.includes(s))) ? loaded(route, ctx) : null;
  // The header's own lookups, all at once (each would otherwise wait for the one before).
  const [[settings, me], [newComments, requests, newRelease, name, profile, faces]] = await Promise.all([
    framing,
    Promise.all([
      newCount(db, user),
      first(db, `SELECT COUNT(*) AS n FROM connections WHERE ${friendAskingSql()}`),
      waitingRelease(env, work, url.origin),
      ownerName(db),
      profilePictures(db),
      friendFaces(db),
    ]),
  ]);
  const chosen = settings.results[0] ? JSON.parse(settings.results[0].value) : [];
  const sections = [...new Set([...chosen, ...ALWAYS_SHOWN])];
  Object.assign(ctx, {
    chosen, sections, newComments,
    requests: requests.n,
    newRelease, // the newer afterwrd that's out, if any
    me: me.results[0] ?? { id: -1, name, is_me: 1 },
    ownerName: name, // their name here, which can differ from the Facebook one (me.name)
    profile,
    friendFaces: faces.faces,
    people: faces.people, // friends to mention (ui/mentions.js)
  });
  ctx.updateWaiting = Boolean(ctx.newRelease);
  // A profile picture or cover chosen here takes over from Facebook's.
  if (ctx.profile.profile) Object.assign(ctx.me, { profile_hash: ctx.profile.profile.hash, profile_media_id: ctx.profile.profile.id });
  if (ctx.profile.cover) Object.assign(ctx.me, { cover_hash: ctx.profile.cover.hash, cover_media_id: ctx.profile.cover.id });

  for (const r of ROUTES) {
    const [pattern, section, , view] = r;
    if (!pattern.test(url.pathname) || (section && ![section].flat().some((s) => sections.includes(s)))) continue;
    const outcome = await (r === route && early ? early : loaded(r, ctx));
    if (outcome.error && !(outcome.error instanceof Problem)) throw outcome.error;
    const [show, data] = outcome.error ? [outcome.error.view, outcome.error.data] : [view, outcome.data];
    // The Notifications page has been seen: nothing new on its menu item now.
    if (ctx.activitySeen) ctx.newComments = 0;
    if (data instanceof Response) return data;
    if (!data) break;
    const shown = pageData(env, data);
    try {
      return page(show(frame(ctx), shown));
    } catch (error) {
      // Something from a friend's or group's site that its page couldn't show: said on the page, as it always was.
      if (show !== view || !(data.friend || data.membership)) throw error;
      return page(data.friend ? views.friendProblem(frame(ctx), { friend: data.friend, message: error.message })
        : views.groupProblem(frame(ctx), { membership: data.membership, message: error.message }));
    }
  }
  return new Response("Not found", { status: 404 });
}

// Posts and Photos are always there, for posts written on afterwrd, even before anything is imported; without their
// sections published from Facebook they show only those.
const ALWAYS_SHOWN = ["posts", "photos"];

/**
 * A route's loader run on `ctx`: { data } or { error }, never a rejection (it may be waited for later).
 * @param {typeof ROUTES[number]} route
 * @returns {Promise<{ data?: any, error?: any }>}
 */
function loaded([pattern, , load], ctx) {
  const match = pattern.exec(ctx.url.pathname);
  return Promise.resolve().then(() => load(ctx, ctx.url.searchParams, ...match.slice(1))).then((data) => ({ data }), (error) => ({ error }));
}

/**
 * What every page's header and links need, apart from its own data: who's signed in, where they are, their
 * picture, what they've published, and the counts on the menu. No database or secrets: views only draw.
 */
function frame(ctx) {
  const { url, chosen, sections, newComments, zone, requests, updateWaiting, me, ownerName, profile, friendFaces, people } = ctx;
  return { url, user: { id: ctx.user.id, name: ctx.user.name }, chosen, sections, newComments, zone, requests, updateWaiting,
    me, ownerName, profile, friendFaces, people };
}

function page(body) {
  return new Response(String(body), {
    headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "private, no-cache" },
  });
}

// --- data access ---------------------------------------------------------------

/**
 * Every friend's site, with their profile picture where the link their site gave is still good (else null). Pages use
 * it for faces, and to show a site address only beside someone who isn't a friend.
 */
/** Friends as every page knows them: their pictures by site (faces), and who can be mentioned (people: ui/mentions.js). */
async function friendFaces(db) {
  const rows = await all(db, `SELECT origin, name, identity, CASE WHEN avatar_exp > ? THEN avatar_url END AS avatar_url FROM connections
    WHERE ${friendSql()} ORDER BY name COLLATE NOCASE`, [now()]);
  // Each with their identity (afterwrd 2), which signed posts mention them by.
  return { faces: Object.fromEntries(rows.map((r) => [r.origin, r.avatar_url])),
    people: rows.map((r) => ({ name: r.name, origin: r.origin, ...(r.identity && { person: r.identity }) })) };
}
