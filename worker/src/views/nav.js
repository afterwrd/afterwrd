// The site header shared by every signed-in page: the logo, the main menu (Home, Photos, Friends, Groups, Notifications),
// and the person's picture, behind which sits everything else (profile, Memories, the owner's tools, Sign out).
import { nonce } from "../base/nonce.js";
import pkg from "../../package.json";
import { now } from "../base/util.js";
import { dataScript, html, raw, scriptJson } from "./html.js";
import { asset, importMap, integrity, UI_PRELOAD } from "./assets.js";
import { icon } from "./icons.js";
import { ONWARD_COOKIE, TABS } from "../../public/static/onward.js";

// Prefetch on tap (Chrome, Edge; others ignore it): a link to one of the owner's own pages starts loading when the
// pointer goes down on it (or rests on it, with a mouse), which saves 100–300 ms. Only pages that just read this site:
// not Home (it can ask friends' sites whose copies have run out), Events (it asks groups' sites), friends' or a group's own
// pages (the list of groups reads only this site), Notifications (opening it marks things seen), or anything under /_ (actions, sign-in).
const OWN_PAGES = ["/posts", "/posts/*", "/photos", "/photos/*", "/memories", "/diary", "/friend", "/friend/lists", "/friend/lists/*", "/timeline", "/overview",
  "/comments", "/likes", "/friends", "/people/*", "/groups", "/help"];
const PREFETCH_RULES = scriptJson({ prefetch: [{
  where: { and: [{ or: OWN_PAGES.map((page) => ({ href_matches: page })) }, { not: { href_matches: "/*.ics" } }] },
  eagerness: "moderate",
}] });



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
  const name = ${scriptJson(ONWARD_COOKIE)};
  const found = document.cookie.match(new RegExp("(?:^|; )" + name + "=([^;]*)"));
  if (!found) return;
  let way = null;
  try { way = JSON.parse(decodeURIComponent(found[1])); } catch {}
  // Only on to one of the tabs (onward.js TABS): never anywhere a cookie could name (security review 2026-11 W4).
  if (!way || way.from !== location.pathname + location.search || !${scriptJson(TABS)}.includes(way.to)) return;
  document.cookie = name + "=; path=/; max-age=0; samesite=strict";
  document.documentElement.dataset.onward = "";
  location.replace(way.to);
})();
</script>`;

// What every page's head shares: the icon in the browser's tab, the home-screen app's manifest and icon (public/static/app/),
// the look (look()) and the onward script. Drawn for each page, as the look script carries the
// page's nonce (nonce.js).
export const headParts = () => html`${look()}${onward()}
<link rel="manifest" href="/static/app/manifest.webmanifest">
<link rel="apple-touch-icon" href="/static/app/icon-180.png">
<meta name="apple-mobile-web-app-title" content="afterwrd">
<link rel="icon" href="data:image/svg+xml,${encodeURIComponent(
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><rect width="24" height="24" rx="6" fill="#ff8a3d"/><path d="${BUBBLE}" transform="translate(2.4 2.2) scale(0.8)" fill="none" stroke="#16201b" stroke-width="3.6" stroke-linejoin="round"/></svg>`,
)}">`;

/** One link in a row of tabs: the page it leads to is marked (`current`) for screen readers, and looks it. */
export const tabLink = (href, current, content) => html`<a href="${href}"${current && raw(' aria-current="page"')}>${content}</a>`;

/**
 * The header. `main`: [{ key, label, href, badge? }] (badge: a count, or true for a dot); `menu`: the same, shown
 * behind the person's picture, with Sign out last (a small form, so another site can't sign people out with a link);
 * `current`: the key of the page you're on; `face`: { initial, picture? } for the picture.
 * @param {{ main: MenuItem[], menu: MenuItem[], current?: string, face?: { picture?: string, initial?: string }, updateKnown?: boolean }} options
 */
export function siteHeader({ main, menu, current, face = {}, updateKnown = true }) {
  const badge = (b) => (b === true ? html`<span class="dot" aria-hidden="true"></span>`
    : b ? html`<span class="count">${Number(b) >= 100 ? "99+" : Number(b)}<span class="hidden"> new</span></span>` : null); // pages/notifications.js NEW_COUNT_MAX
  const link = ({ key, label, href, badge: b }) =>
    tabLink(href, key === current, html`${icon(key)}<span>${label}</span>${badge(b)}`);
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
<script type="speculationrules" nonce="${nonce()}">${PREFETCH_RULES}</script>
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
  { key: "app", label: "Add to home screen", href: "/app" }, // hidden in the app itself (ui/homescreen.js)
  { key: "import", label: "Import", href: "/_admin/import" },
  { key: "export", label: "Download everything", href: "/_admin/export" },
  { key: "update", label: updateWaiting ? "Update available" : "Update", href: "/_admin/update", badge: updateWaiting },
  { key: "help", label: "Help", href: "/help" },
];


/** A name's first letter, for when there's no picture. */
export const initial = (name) => [...String(name).trim()][0]?.toUpperCase() ?? "?";

/**
 * The header for the owner's own pages (People, Import, Update…), which sit behind the picture. `me`: the owner as
 * owner/ownerheader.js headerMe gives them, so the picture (or their initial) shows as on every other page.
 */
export function ownerHeader(current, me = null) {
  const header = siteHeader({ main: ownerMain(), menu: ownerMenu(), current, updateKnown: false,
    face: me ? { initial: initial(me.name), picture: me.picture } : {} });
  // The owner's profile, signed by this browser's key in the background when it needs it (owner.js profileToSign). The
  // profile reaches the script as data; the script's address is ours, written in as JSON (escaped, it wouldn't be).
  // Likewise the owner's birthday say-so (birthdays.js birthdayToSign).
  return html`${header}${me?.signProfile && html`
${dataScript("sign-profile", me.signProfile)}
<script type="module" nonce="${nonce()}">import(${scriptJson(asset("/static/signprofile.js"))}).then((m) => m.signProfile(JSON.parse(document.getElementById("sign-profile").textContent))).catch(() => {});</script>`}${me?.signBirthday && html`
${dataScript("sign-birthday", me.signBirthday)}
<script type="module" nonce="${nonce()}">import(${scriptJson(asset("/static/signprofile.js"))}).then((m) => m.signBirthday(JSON.parse(document.getElementById("sign-birthday").textContent))).catch(() => {});</script>`}`;
}
