// The site header shared by every signed-in page: the logo, the main menu (Home, Photos, Friends, Groups, Notifications),
// and the person's picture, behind which sits everything else (profile, Memories, the owner's tools, Sign out).
// Icons are inline SVG so nothing is fetched.
import { nonce } from "../nonce.js";
import pkg from "../../package.json";
import HASHES from "../../generated/asset-hashes.json";
import { now } from "../util.js";
import { html, raw } from "./html.js";
import { mentionData } from "./layout.js";

/**
 * A site file's address with its fingerprint (the start of its SHA-256), which static.js serves to be kept for good:
 * a changed file has a new address, so a browser never asks about a file it already has. A file the release doesn't
 * list keeps the version instead, and is checked each time.
 */
export const asset = (path) => `${path}?v=${Object.hasOwn(HASHES, path) ? HASHES[path].slice(0, 16) : pkg.version}`;

// The scripts' own imports (./ui/menus.js and the like) by their fingerprinted addresses too: an import map, before
// any module script. (The service worker isn't imported, and keeps its own address.)
// Prefetch on tap (Chrome, Edge; others ignore it): a link to one of the owner's own pages starts loading when the
// pointer goes down on it (or rests on it, with a mouse), which saves 100–300 ms. Only pages that just read this site:
// not Home (it can ask friends' sites whose copies have run out), Events (it asks groups' sites), friends' or a group's own
// pages (the list of groups reads only this site), Notifications (opening it marks things seen), or anything under /_ (actions, sign-in).
const OWN_PAGES = ["/posts", "/posts/*", "/photos", "/photos/*", "/memories", "/diary", "/friend", "/friend/lists", "/friend/lists/*", "/timeline", "/overview",
  "/comments", "/likes", "/friends", "/people/*", "/groups", "/help"];
const PREFETCH_RULES = JSON.stringify({ prefetch: [{
  where: { and: [{ or: OWN_PAGES.map((page) => ({ href_matches: page })) }, { not: { href_matches: "/*.ics" } }] },
  eagerness: "moderate",
}] });

// Each script's SHA-256 too ("integrity"), so a browser runs only the release's own scripts, whatever serves them: the
// same hashes static.js checks before sending a file, built into this code (scripts/asset-hashes.mjs).
/** A site file's Subresource Integrity value ("sha256-…"), or "" for one the release doesn't list. */
export const integrity = (path) => (Object.hasOwn(HASHES, path)
  ? `sha256-${btoa(String.fromCharCode(...HASHES[path].match(/../g).map((h) => Number.parseInt(h, 16))))}` : "");
const MODULES = Object.keys(HASHES).filter((path) => path.endsWith(".js") && !path.startsWith("/static/vendor/") && !path.startsWith("/static/app/"));
const IMPORTS = JSON.stringify({
  imports: Object.fromEntries(MODULES.map((path) => [path, asset(path)])),
  integrity: Object.fromEntries(MODULES.map((path) => [asset(path), integrity(path)])),
});
/**
 * The import map, for a page's head before any module script (siteHeader, and pages.js's pages). Its JSON is our own
 * (the release's file addresses), so it goes in as it is: escaped, it wouldn't be JSON.
 */
export const importMap = () => html`<script type="importmap" nonce="${nonce()}">${raw(IMPORTS)}</script>`;

const ICONS = {
  home: '<path d="M3 10.5 12 3l9 7.5V20a1 1 0 0 1-1 1h-5v-6H9v6H4a1 1 0 0 1-1-1z"/>',
  overview: '<path d="M4 20V10M10 20V4M16 20v-7M22 20H2"/>',
  timeline: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>',
  posts: '<path d="M6 3h9l4 4v13a1 1 0 0 1-1 1H6a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1z"/><path d="M9 12h6M9 16h4"/>',
  photos: '<rect x="3" y="4" width="18" height="16" rx="3"/><circle cx="9" cy="10" r="2"/><path d="m21 16-5-5-9 9"/>',
  comments: '<path d="M5 4h14a1 1 0 0 1 1 1v10a1 1 0 0 1-1 1H9l-5 4V5a1 1 0 0 1 1-1z"/>',
  heart: '<path d="M12 20s-7.5-4.6-7.5-10.2A4.2 4.2 0 0 1 12 7.3a4.2 4.2 0 0 1 7.5 2.5C19.5 15.4 12 20 12 20z"/>',
  likes: '<path d="M12 20s-7-4.4-7-10a4 4 0 0 1 7-2.6A4 4 0 0 1 19 10c0 5.6-7 10-7 10z"/>',
  friends: '<circle cx="9" cy="8" r="3"/><path d="M3 20c0-3.3 2.7-6 6-6s6 2.7 6 6"/><path d="M16 5a3 3 0 0 1 0 6M21 20c0-2.6-1.6-4.8-4-5.6"/>',
  // connected friends (their own afterwrd sites): two people
  connected: '<circle cx="7" cy="9" r="3"/><circle cx="17" cy="9" r="3"/><path d="M2 20c0-2.8 2.2-5 5-5s5 2.2 5 5"/><path d="M12 20c0-2.8 2.2-5 5-5s5 2.2 5 5"/>',
  // groups: three people, one in front
  groups: '<circle cx="12" cy="8" r="3"/><path d="M6 20c0-3.3 2.7-6 6-6s6 2.7 6 6"/><path d="M5.5 6.5a2.5 2.5 0 0 0 0 5M2 18c0-2 1.2-3.7 3-4.4M18.5 6.5a2.5 2.5 0 0 1 0 5M22 18c0-2-1.2-3.7-3-4.4"/>',
  poll: '<path d="M4 6h9M4 12h16M4 18h6"/>', // answers' bars
  diary: '<path d="M5 18V5a1 1 0 0 1 1-1h12v13H7a2 2 0 0 0-2 2 2 2 0 0 0 2 2h11"/><path d="M10 4v6l2-1.5 2 1.5V4"/>', // a book, ribboned
  label: '<path d="M20.6 13.4 13.4 20.6a2 2 0 0 1-2.8 0L3 12.9V3h9.9l7.7 7.6a2 2 0 0 1 0 2.8z"/><circle cx="7.5" cy="7.5" r="1.5"/>', // a tag
  calendar: '<rect x="3" y="5" width="18" height="16" rx="2"/><path d="M3 10h18M8 3v4M16 3v4"/>',
  events: '<rect x="3" y="5" width="18" height="16" rx="2"/><path d="M3 10h18M8 3v4M16 3v4"/><path d="M8 14h2M14 14h2M8 17h2"/>',
  profile: '<circle cx="12" cy="8" r="4"/><path d="M4 21c0-4.4 3.6-8 8-8s8 3.6 8 8"/>',
  memories: '<path d="M3 12a9 9 0 1 0 3-6.7L3 8"/><path d="M3 3v5h5"/><path d="M12 7v5l3 2"/>',
  devices: '<rect x="6" y="2.5" width="12" height="19" rx="2.5"/><path d="M11 18h2"/>', // a phone
  app: '<rect x="6" y="2.5" width="12" height="19" rx="2.5"/><path d="M12 8v7M8.5 11.5h7"/>', // a phone with a plus
  import: '<path d="M12 15V4M7 9l5-5 5 5"/><path d="M4 15v4a1 1 0 0 0 1 1h14a1 1 0 0 0 1-1v-4"/>',
  update: '<path d="M20 11a8 8 0 0 0-14.3-4.9L4 8M4 4v4h4"/><path d="M4 13a8 8 0 0 0 14.3 4.9L20 16M20 20v-4h-4"/>',
  connections: '<path d="M10 13a5 5 0 0 0 7.5.5l3-3a5 5 0 0 0-7-7l-1.7 1.7"/><path d="M14 11a5 5 0 0 0-7.5-.5l-3 3a5 5 0 0 0 7 7l1.7-1.7"/>',
  export: '<path d="M12 4v11M7 10l5 5 5-5"/><path d="M4 15v4a1 1 0 0 0 1 1h14a1 1 0 0 0 1-1v-4"/>',
  activity: '<path d="M6 8a6 6 0 0 1 12 0c0 7 3 9 3 9H3s3-2 3-9"/><path d="M10.3 21a1.94 1.94 0 0 0 3.4 0"/>',
  more: '<path d="m6 9 6 6 6-6"/>', // a small V: the menu on something you wrote (Edit, Delete)
  // Help: a lifebuoy
  help: '<circle cx="12" cy="12" r="9"/><circle cx="12" cy="12" r="4"/><path d="m5.6 5.6 3.6 3.6M14.8 14.8l3.6 3.6M18.4 5.6l-3.6 3.6M9.2 14.8l-3.6 3.6"/>',
  signout: '<path d="M15 4h3a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2h-3"/><path d="M10 16l-4-4 4-4M6 12h10"/>',
};

export const icon = (name) =>
  html`<svg class="icon" viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${raw(ICONS[name])}</svg>`;

// The logo: "the missing o". afterwrd drops the o from afterword; the logo puts it back as a speech bubble, so the
// name reads whole. On its own, the bubble on an ember tile is the site's icon.
const BUBBLE = "M12 4a8 8 0 1 1-4.7 14.5L3.8 20l1.2-3.6A8 8 0 0 1 12 4z";
export const LOGO = html`<span class="wordmark">afterw<svg class="o" viewBox="0 0 24 24" aria-hidden="true"><path d="${BUBBLE}" fill="none" stroke="currentColor" stroke-width="3" stroke-linejoin="round"/></svg>rd</span>`;
// Dark or light. The choice (Dark, Light, or Auto: as this device is set) is kept in this browser, and set on the page
// before anything shows, so a light page never flashes dark. ui/look.js changes it from the switch behind your picture
// and sends "afterwrd-look"; another tab changing it, or the device switching, applies at once too.
export const look = () => html`<script nonce="${nonce()}">
(() => {
  const root = document.documentElement, light = matchMedia("(prefers-color-scheme: light)");
  const apply = () => {
    let choice = null;
    try { choice = localStorage.getItem("afterwrd-look"); } catch {}
    if (choice !== "light" && choice !== "auto") choice = "dark";
    const look = choice === "light" || (choice === "auto" && light.matches) ? "light" : "dark";
    root.dataset.look = look;
    root.dataset.lookChoice = choice;
    const bar = document.querySelector('meta[name="theme-color"]');
    if (bar) bar.content = look === "light" ? "#f6f1e8" : "#16201b";
  };
  apply();
  light.addEventListener("change", apply);
  addEventListener("storage", (e) => { if (e.key === "afterwrd-look") apply(); });
  addEventListener("afterwrd-look", apply);
  document.addEventListener("DOMContentLoaded", apply);
})();
</script>`;

// On the way from one tab to another (ui/tabs.js), a page passed through only to have its place taken: shown from the
// browser's cache, it goes on to the tab before it's drawn (its main part hidden meanwhile: style.css).
const onward = () => html`<script nonce="${nonce()}">
(() => {
  const found = document.cookie.match(/(?:^|; )afterwrd_onward=([^;]*)/);
  if (!found) return;
  let way = null;
  try { way = JSON.parse(decodeURIComponent(found[1])); } catch {}
  // Only on to one of the tabs, as the site allows (app.js TABS): never anywhere a cookie could name (security review 2026-11 W4).
  if (!way || way.from !== location.pathname + location.search || !["/photos", "/friend", "/groups", "/events", "/activity"].includes(way.to)) return;
  document.cookie = "afterwrd_onward=; path=/; max-age=0; samesite=strict";
  document.documentElement.dataset.onward = "";
  location.replace(way.to);
})();
</script>`;

// The icon in the browser's tab, and the home-screen app's manifest and icon (public/static/app/), for every page;
// with them, the look (look()), as every page's head has this. Drawn for each page, as the look script carries the
// page's nonce (nonce.js).
export const favicon = () => html`${look()}${onward()}
<link rel="manifest" href="/static/app/manifest.webmanifest">
<link rel="apple-touch-icon" href="/static/app/icon-180.png">
<meta name="apple-mobile-web-app-title" content="afterwrd">
<link rel="icon" href="data:image/svg+xml,${encodeURIComponent(
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><rect width="24" height="24" rx="6" fill="#ff8a3d"/><path d="${BUBBLE}" transform="translate(2.4 2.2) scale(0.8)" fill="none" stroke="#16201b" stroke-width="3.6" stroke-linejoin="round"/></svg>`,
)}">`;

/**
 * The header. `main`: [{ key, label, href, badge? }] (badge: a count, or true for a dot); `menu`: the same, shown
 * behind the person's picture, with Sign out last (a small form, so another site can't sign people out with a link);
 * `current`: the key of the page you're on; `face`: { initial, picture? } for the picture.
 * @param {{ main: MenuItem[], menu: MenuItem[], current?: string, face?: { picture?: string, initial?: string }, updateKnown?: boolean }} options
 */
export function siteHeader({ main, menu, current, face = {}, updateKnown = true }) {
  const badge = (b) => (b === true ? html`<span class="dot" aria-hidden="true"></span>`
    : b ? html`<span class="count">${Number(b) >= 100 ? "99+" : Number(b)}<span class="hidden"> new</span></span>` : null); // archive/comments.js NEW_COUNT_MAX
  const link = ({ key, label, href, badge: b }) =>
    html`<a href="${href}"${key === current && html` aria-current="page"`}>${icon(key)}<span>${label}</span>${badge(b)}</a>`;
  const waiting = menu.some((i) => i.badge);
  const picture = face.picture
    ? html`<img src="${face.picture}" alt="">`
    : face.initial || icon("profile");
  // data-now is when the page was made, so live.js can ask what's new since (see live.js).
  // data-ask-soon: this page doesn't know whether an update is waiting, so live.js asks right away.
  return html`<header class="site" data-now="${now()}"${!updateKnown && html` data-ask-soon`}><div class="bar">
  <a class="brand" href="/" aria-label="afterwrd, home">${LOGO}</a>
  <nav class="main" aria-label="Main">${main.map(link)}</nav>
  <details class="me">
    <summary aria-label="Your menu${waiting && " (something's waiting)"}"><span class="face">${picture}</span>${waiting && html`<span class="dot" aria-hidden="true"></span>`}</summary>
    <div class="menu">
      ${menu.map(link)}
      ${menu.length > 0 && html`<hr>`}
      <div class="look" role="radiogroup" aria-labelledby="look-name"><span class="name" id="look-name">Look</span><span class="options">
        <label><input type="radio" name="look" value="dark">Dark</label><label><input type="radio" name="look" value="light">Light</label><label title="Dark or light, as this device is set"><input type="radio" name="look" value="auto">Auto</label>
      </span></div>
      <hr>
      <form method="post" action="/_auth/logout"><button>${icon("signout")}<span>Sign out</span></button></form>
      <p class="about">afterwrd ${pkg.version} · free software ·
        <a href="https://github.com/${pkg.afterwrd.releases}/tree/v${pkg.version}" target="_blank" rel="noopener">Source</a> ·
        <a href="/static/licenses.txt" target="_blank">Licences</a></p>
    </div>
  </details>
</div></header>
${importMap()}
<script type="speculationrules" nonce="${nonce()}">${raw(PREFETCH_RULES)}</script>
<script src="${asset("/static/live.js")}" integrity="${integrity("/static/live.js")}" defer></script>
${UI_PRELOAD}
<script type="module" src="${asset("/static/ui/main.js")}" integrity="${integrity("/static/ui/main.js")}"></script>
<script nonce="${nonce()}">
  // Close the menu when clicking anywhere else.
  document.addEventListener("click", (e) => {
    const menu = document.querySelector("details.me[open]");
    if (menu && !menu.contains(e.target)) menu.open = false;
  });
</script>`;
}

/** The owner's main menu. Notifications carries the count of new comments, and Friends of requests to connect. */
export const ownerMain = (newComments = 0, requests = 0) => [
  { key: "home", label: "Home", href: "/" },
  { key: "photos", label: "Photos", href: "/photos" },
  { key: "connected", label: "Friends", href: "/friend", badge: requests },
  { key: "groups", label: "Groups", href: "/groups" },
  { key: "events", label: "Events", href: "/events" },
  { key: "activity", label: "Notifications", href: "/activity", badge: newComments },
];

/** What's behind the owner's picture. `memories`: whether there's anything from Facebook to show. */
export const ownerMenu = ({ memories = true, updateWaiting = false } = {}) => [
  { key: "profile", label: "Your profile", href: "/posts" },
  { key: "diary", label: "Diary", href: "/diary" },
  ...(memories ? [{ key: "memories", label: "Memories", href: "/memories" }] : []),
  { key: "devices", label: "Your devices", href: "/_admin" },
  { key: "app", label: "Add to home screen", href: "/app" }, // hidden in the app itself (ui/app.js)
  { key: "import", label: "Import", href: "/_admin/import" },
  { key: "export", label: "Download everything", href: "/_admin/export" },
  { key: "update", label: updateWaiting ? "Update available" : "Update", href: "/_admin/update", badge: updateWaiting },
  { key: "help", label: "Help", href: "/help" },
];

// The parts public/static/ui/main.js imports, fetched alongside it rather than after it (a slow phone network would
// otherwise wait twice before asking first, in place and the rest work). Keep in step with main.js's imports; one
// missing here still works, just a moment later.
const UI_PARTS = ["confirm", "look", "menus", "drafts", "inplace", "sign", "threads", "arriving", "search", "autosubmit", "mentions", "app", "back", "viewer", "tabs"];
const UI_PRELOAD = UI_PARTS.map((part, i) =>
  html`${i > 0 && "\n"}<link rel="modulepreload" href="${asset(`/static/ui/${part}.js`)}" integrity="${integrity(`/static/ui/${part}.js`)}">`);

/** A name's first letter, for when there's no picture. */
export const initial = (name) => [...String(name).trim()][0]?.toUpperCase() ?? "?";

/**
 * The header for the owner's own pages (People, Import, Update…), which sit behind the picture. `me`: the owner as
 * photos.js headerMe gives them, so the picture (or their initial) shows as on every other page.
 */
export function ownerHeader(current, me = null) {
  const header = siteHeader({ main: ownerMain(), menu: ownerMenu(), current, updateKnown: false,
    face: me ? { initial: initial(me.name), picture: me.picture } : {} });
  // The owner's profile, signed by this browser's key in the background when it needs it (keys.js profileToSign). The
  // profile reaches the script as data; the script's address is ours, written in as JSON (escaped, it wouldn't be).
  // Likewise the owner's birthday say-so (birthdays.js birthdayToSign).
  return html`${header}${me?.signProfile && html`
${mentionData("sign-profile", me.signProfile)}
<script type="module" nonce="${nonce()}">import(${raw(JSON.stringify(asset("/static/signprofile.js")))}).then((m) => m.signProfile(JSON.parse(document.getElementById("sign-profile").textContent))).catch(() => {});</script>`}${me?.signBirthday && html`
${mentionData("sign-birthday", me.signBirthday)}
<script type="module" nonce="${nonce()}">import(${raw(JSON.stringify(asset("/static/signprofile.js")))}).then((m) => m.signBirthday(JSON.parse(document.getElementById("sign-birthday").textContent))).catch(() => {});</script>`}`;
}
