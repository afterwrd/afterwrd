// The owner's area (/_admin): every owner page and action is routed from here, by the table below. Each area's own
// module does the work; Your devices is devices.js.
import { handleBlocks } from "../friends/blocks.js";
import { handleMutes } from "../friends/mutes.js";
import { handleReportsAdmin } from "../groupsite/reports.js";
import { handleSentAdmin } from "../friends/sentchecks.js";
import { handleKeys } from "./keyroutes.js";
import { handleItems } from "../posts/items.js";
import { relayToFriend } from "../friends/friendcopies.js";
import { relayLike } from "../posts/likes.js";
import { handleNotificationsAdmin } from "./push.js";
import { handleCheckAdmin } from "../update/checkadmin.js";
import { handleConnections } from "../friends/connect.js";
import { handleExport } from "../move/export.js";
import { handleImport } from "../move/importer.js";
import { handlePhotos } from "../posts/photos.js";
import { handleEvents } from "../posts/events.js";
import { handleFriendLists } from "../friends/audiences.js";
import { handleBirthday } from "../posts/birthdaypage.js";
import { handleDiaryDevice, handleDiaryKeys } from "../posts/diary.js";
import { handleUpdate } from "../update/update.js";
import { devicesAdminPage, handleDevices } from "./devices.js";
import { chooseFriendsSee } from "../posts/share.js";
import { putFriendsAway } from "../pages/home.js";
import { htmlResponse, ID_PATTERN } from "../base/util.js";
import { setupDonePage } from "../views/pages.js";

/** A path that is `path`, or below it. */
const under = (path) => (p) => p === path || p.startsWith(`${path}/`);
/** A path that is exactly `path`. */
const is = (path) => (p) => p === path;
/** A path that `re` matches (its match is passed to the handler). */
const matching = (re) => (p) => re.exec(p);

/**
 * The owner's routes, tried in order: `path` (a test of the path: truthy to take it), `method` if only one is taken
 * (anything else is "Not found"), and `handle(request, env, url, owner, match)`.
 * @type {{ path: (p: string) => any, method?: string, handle: (request: Request, env: Env, url: URL, owner: any, match: any) => Promise<Response> | Response }[]}
 */
const ROUTES = [
  { path: under("/_admin/keys"), handle: handleKeys },
  { path: under("/_admin/items"), handle: handleItems },
  // The owner's likes on friends' posts and photos (likes.js), and their signed comments, passed on to their sites
  // (friendcopies.js).
  {
    path: matching(new RegExp(String.raw`^/_admin/friend/(\d+)/items/(${ID_PATTERN})/like$`)), method: "POST",
    handle: (request, env, url, owner, m) => relayLike(request, env, url, { connectionId: Number(m[1]), id: m[2] }),
  },
  {
    path: matching(new RegExp(String.raw`^/_admin/friend/(\d+)/items/(${ID_PATTERN})/records$`)), method: "POST",
    handle: (request, env, url, owner, m) => relayToFriend(request, env, url, Number(m[1]), m[2]),
  },
  { path: under("/_admin/import"), handle: handleImport },
  { path: under("/_admin/update"), handle: handleUpdate },
  { path: (p) => p.startsWith("/_admin/checks/"), handle: (request, env, url) => handleCheckAdmin(request, env, url) },
  { path: under("/_admin/events"), handle: (request, env, url) => handleEvents(request, env, url) },
  // The diary's locked keys (diary.js), from the owner's browser.
  { path: is("/_admin/diary/keys"), handle: (request, env) => handleDiaryKeys(request, env) },
  { path: under("/_admin/diary/device"), handle: (request, env) => handleDiaryDevice(request, env) },
  // The owner's birthday (birthdays.js): the choices, and the signed say-so a browser that signs for them makes.
  { path: (p) => /^\/_admin\/birthday(\/sign|\/to-sign)?$/.test(p), handle: handleBirthday },
  // The owner's friend lists, for choosing who sees a post (audiences.js).
  { path: under("/_admin/lists"), handle: (request, env, url) => handleFriendLists(request, env, url) },
  { path: (p) => /^\/_admin\/(photos|albums|profile|facebook)(\/|$)/.test(p), handle: handlePhotos },
  { path: under("/_admin/export"), handle: handleExport },
  { path: under("/_admin/connections"), handle: handleConnections },
  { path: is("/_admin"), method: "GET", handle: (request, env, url, owner) => devicesAdminPage(env, owner) },
  // Where a new site's setup ends, after its permissions (views/pages.js afterPasskey).
  { path: is("/_admin/setup/done"), method: "GET", handle: () => htmlResponse(setupDonePage()) },
  // Notifications about events (push.js): turning a device off from Your devices, and "That was me" on Home's notice.
  { path: (p) => /^\/_admin\/notifications\/(\d+\/forget|seen)$/.test(p), method: "POST", handle: (request, env, url) => handleNotificationsAdmin(request, env, url) },
  // "Put it away" on Home's line about friends' sites not answering or without an identity yet (home.js).
  { path: is("/_admin/notices/friends-away"), method: "POST", handle: (request, env, url) => putFriendsAway(request, env, url) },
  // "Friends can see" on Memories (share.js).
  { path: is("/_admin/friends-see"), method: "POST", handle: (request, env, url) => chooseFriendsSee(request, env, url) },
  // What the owner sent elsewhere (sentchecks.js): stop sending a delete again; clear "signed as you".
  { path: (p) => p === "/_admin/sent/stop" || p === "/_admin/notices/dismiss", method: "POST", handle: (request, env, url) => handleSentAdmin(request, env, url) },
  // Blocking someone, and unblocking (blocks.js); muting, and unmuting (mutes.js).
  { path: under("/_admin/blocks"), method: "POST", handle: (request, env, url) => handleBlocks(request, env, url) },
  { path: under("/_admin/mutes"), method: "POST", handle: (request, env, url) => handleMutes(request, env, url) },
  // Telling a friend or a group's admins about something, and leaving what's been raised (reports.js).
  { path: (p) => p.startsWith("/_admin/reports/"), method: "POST", handle: (request, env, url) => handleReportsAdmin(request, env, url) },
  // Your devices' actions (devices.js).
  { path: (p) => /^\/_admin\/devices\/(link|cancel-links|sign-out|delete-passkey|seen|recovered-seen)$/.test(p), method: "POST", handle: handleDevices },
];

export async function handleAdmin(request, env, url, owner) {
  for (const route of ROUTES) {
    const match = route.path(url.pathname);
    if (!match) continue;
    if (route.method && request.method !== route.method) break;
    return route.handle(request, env, url, owner, match);
  }
  return new Response("Not found", { status: 404 });
}
