// Home, Memories and Add to home screen. Views only draw: they read nothing and change nothing.
import { friendItemCard, groupItemCard, itemCard } from "./items.js";
import { summary, thumbUrl } from "./format.js";
import { nonce } from "../base/nonce.js";

import { asset, integrity } from "./assets.js";
import { icon } from "./icons.js";
import { html, raw } from "./html.js";
import { MEMORIES, page } from "./layout.js";
import { helpBody } from "./help.js";
import pkg from "../../package.json";
import { composer, friendFace, olderLink } from "./parts.js";
import { friendsNotices, homeNotices } from "./notices.js";

// --- Home and Memories ----------------------------------------------------------------------------------------------

/** Posts from this day in past years, from the Facebook download (and anything posted here a year or more ago). */
function onThisDayCard(ctx, memories) {
  if (!memories.length) return "";
  return html`<section class="card onthisday">
  <h2>On this day</h2>
  ${memories.map((p) => {
    const photo = p.media?.find((m) => m.hash && m.kind === "photo");
    const href = photo ? `/photos/${photo.id}` : `/posts/${p.key}`;
    const words = p.text ? p.text.slice(0, 140) + (p.text.length > 140 ? "…" : "") : summary(p.title, ctx.me.name);
    return html`<a class="memory" href="${href}">
      ${photo && html`<img src="${thumbUrl(photo)}" alt="" loading="lazy">`}
      <span class="year">${new Date(p.created_at * 1000).getUTCFullYear()}</span>
      <span>${words}</span>
    </a>`;
  })}
</section>`;
}

/** Home with nothing on it yet: what to do first. It goes as soon as there's a post to show. */
const firstSteps = (hasFriends) => html`<section class="card first-steps">
  <h2>Getting started</h2>
  <ol>
    <li><strong>Write your first post</strong> in the box above. Only your friends will see it.</li>
    ${!hasFriends && html`<li><strong><a href="/_admin/connections">Invite a friend</a></strong>. Their posts will show here too. If they're new,
      your invite shows them how to get a site.</li>`}
    <li><strong><a href="/posts">Add a picture of yourself</a></strong>, so friends know it's you.</li>
  </ol>
  <p class="meta">Anything else? <a href="/help">Help</a> has steps for most things. It's always behind your picture, at the top right.</p>
</section>`;

const SIDE_FRIENDS = 12; // on Home; the rest are on Friends

/**
 * The owner's Home: write something, then your posts and your friends' together, newest first; beside them, anything
 * that needs you (views/notices.js), your friends and On this day. `data` is pages/home.js home's.
 * @param {any} ctx
 * @param {{ stream: { own: any[], friendOwn?: any[], groupOwn?: any[], next?: number | null }, older?: boolean,
 *   notices?: any, friends?: { shown: any[], unreachable: any[], waiting: any[] }, onThisDay?: any[],
 *   composer?: { audience?: any, knownLabels?: string[] } }} data
 */
export function homePage(ctx, { stream: { own, friendOwn = [], groupOwn = [], next = null }, older = false, notices = {},
  friends: { shown: friends, unreachable, waiting } = { shown: [], unreachable: [], waiting: [] }, onThisDay = [], composer: { audience = null, knownLabels = [] } = {} }) {
  const stream = [
    ...own.map((item) => ({ at: item.created_at, card: itemCard(ctx, item) })),
    ...friendOwn.map((item) => ({ at: item.created_at, card: friendItemCard(ctx, item) })),
    ...groupOwn.map(({ group, item }) => ({ at: item.created_at, card: groupItemCard(ctx, group, item, { showGroup: true }) })),
  ].sort((a, b) => b.at - a.at);
  // An older page: its posts, and the way on, and back.
  if (older) {
    return page(ctx, "Home", html`<div class="home"><section class="stream" aria-label="Posts">
    <h1 class="hidden">Older posts</h1>
    ${stream.length ? stream.map((s) => s.card) : html`<p class="empty">Nothing older here.</p>`}
    ${olderLink(ctx, next, true)}
    ${!next && html`<p class="meta">Older posts by a friend are on their page, and older group posts on the group's.</p>`}
  </section></div>`);
  }
  return page(ctx, "Home", html`
<div class="home">
  <section class="stream" aria-label="Posts">
    <h1 class="hidden">Home</h1>
    ${raw(`<div class="notice browser-sign" data-browser-sign hidden><p>This browser can't sign what you write yet, so you can't post
  or comment from it. One face, fingerprint or PIN lets it.</p>
  <div class="row"><button class="chip primary">Let this browser sign</button></div><p class="error" role="alert"></p></div>`)}
    <script type="module" src="${asset("/static/pages/letsign.js")}" integrity="${integrity("/static/pages/letsign.js")}"></script>
${homeNotices(notices)}    ${composer("own", { audience, knownLabels })}
${friendsNotices({ unreachable, waiting, statusAway: notices.statusAway ?? "" })}    ${stream.length ? stream.map((s) => s.card) : firstSteps(friends.length > 0)}
    ${next && olderLink(ctx, next, false)}
  </section>
  <aside class="side">
    ${onThisDayCard(ctx, onThisDay)}
    <section class="card">
      <h2>Friends</h2>
      ${friends.length ? html`<ul class="mini-friends">
        ${friends.slice(0, SIDE_FRIENDS).map((c) => html`<li><a href="/friend/${c.id}/posts">${friendFace(ctx, c)}${c.name}</a></li>`)}
      </ul>
      ${friends.length > SIDE_FRIENDS && html`<p><a href="/friend">All ${friends.length} friends</a></p>`}`
        : html`<p class="meta">Add friends to see their posts here. Anyone can join: your invite shows them how.</p>`}
      <p><a class="chip" href="/_admin/connections">${icon("connections")}<span>Add a friend</span></a></p>
    </section>
  </aside>
</div>`, "wide");
}

/** Memories: the sections of the Facebook download that were published, and what happened on this day. */
/** Help (views/help.js): how afterwrd works, staying safe, and something not working. Behind the owner's picture. */
export function helpPage(ctx, { errors = [], hosting = "Cloudflare", versionId = null } = {}) {
  return page(ctx, "Help", html`<div class="help">
<h1>Help</h1>
${helpBody({ version: pkg.version, details: helpDetails({ errors, hosting, versionId }) })}
</div>`);
}

/**
 * "Copy details for help" (errors.js): the site's version, where it runs, this browser, and what went wrong lately,
 * as plain text the owner can read before copying it. Nothing else: no names, addresses, friends or posts.
 */
function helpDetails({ errors, hosting, versionId }) {
  const when = (at) => `${new Date(at * 1000).toISOString().slice(0, 16).replace("T", " ")} UTC`;
  const text = [
    `afterwrd ${pkg.version}${versionId ? ` (${versionId})` : ""}, on ${hosting}`,
    "Browser: (filled in when this page has loaded)",
    errors.length ? "What went wrong in the last week, newest first:" : "Nothing has gone wrong on this site in the last week.",
    ...errors.flatMap((e) => [`${when(e.at)} · ${e.place}${e.version !== pkg.version ? ` · on ${e.version}` : ""}`, `  ${e.message.replace(/\n/g, "\n  ")}`]),
  ].join("\n");
  return html`<strong>Send these details with it</strong>, so whoever helps can see what your site saw. It's all that's
  copied: your site's version, where it runs, your browser, and anything that went wrong on your site in the last week,
  with names, addresses and posts left out. (These are your site's own notes. Nobody helping you needs your recovery code
  or a passkey, and afterwrd never asks for them.)
  <div class="details" id="details">
    <textarea readonly rows="${Math.min(14, 4 + errors.length * 2)}" id="details-text" aria-label="Details for help">${text}</textarea>
    <div class="actions-row"><button type="button" class="chip primary" id="details-copy">Copy details</button>
      <span class="meta" id="details-said" role="status"></span></div>
  </div>
  <script nonce="${nonce()}">
    const box = document.getElementById("details-text");
    box.value = box.value.replace("Browser: (filled in when this page has loaded)", "Browser: " + navigator.userAgent);
    document.getElementById("details-copy").addEventListener("click", async () => {
      const said = document.getElementById("details-said");
      try { await navigator.clipboard.writeText(box.value); said.textContent = "Copied. Paste it into your email or issue."; }
      catch { box.select(); said.textContent = "Select it all and copy it yourself: this browser wouldn't let the page."; }
    });
  </script>`;
}

export function memoriesPage(ctx, { onThisDay, friendsSee = [] }) {
  const available = MEMORIES.filter(([s]) => ctx.chosen.includes(s));
  // Of what's published, what friends' sites may be shown (share.js friendsSee): Posts and Photos, each on or off.
  const shareable = [["posts", "Your Facebook posts"], ["photos", "Your Facebook photos and albums"]].filter(([s]) => ctx.chosen.includes(s));
  return page(ctx, "Memories", html`
<h1>Memories</h1>
<p class="meta">From your Facebook download.</p>
${available.length ? html`<ul class="memory-tiles">
  ${available.map(([s, label, about]) => html`<li><a href="/${s}">${icon(s)}<strong>${label}</strong><span class="meta">${about}</span></a></li>`)}
</ul>` : html`<p class="empty">Nothing from Facebook has been published here.</p>`}
${shareable.length > 0 && html`<form class="card friends-see" id="friends-see" method="post" action="/_admin/friends-see" data-stay data-said="Saved.">
  <h2>Friends can see</h2>
  ${shareable.map(([s, label]) => html`<label><input type="checkbox" name="friends" value="${s}"${friendsSee.includes(s) && raw(" checked")}> ${label}</label>`)}
  <p class="meta">All of them, from their own sites. Facebook's privacy settings didn't come across, so a post you kept to
  yourself there would show too. Your comments, likes and friends list are never shown to friends.</p>
  <p><button class="chip primary">Save</button></p>
</form>`}
${onThisDayCard(ctx, onThisDay)}`);
}

/**
 * Add to home screen: the browser's own Install where it has one (ui/homescreen.js), and how to do it on each kind of device.
 * ui/homescreen.js shows only the steps for the device it's looking at (data-device), with the rest a tap away; without
 * scripts, all of them show.
 */
export function appPage(ctx) {
  return page(ctx, "Add to home screen", html`
<h1>Add afterwrd to your home screen</h1>
<p>Then it opens like an app: full screen, in one tap, and you don't need to remember your site's address. It can
also tell you when a friend invites you to an event, or one you're going to changes: turn that on in
<a href="/_admin#notifications">Your devices</a>.</p>
<p><button class="chip primary" data-install hidden>Install afterwrd</button></p>
<section class="card" data-device="iphone-elsewhere" hidden>
  <h2>iPhone or iPad: open this page in Safari first</h2>
  <p>On an iPhone or iPad, afterwrd goes on the home screen from <strong>Safari</strong>, and this page is open
    somewhere else: another browser, or inside another app such as WhatsApp or an email app.</p>
  <ol>
    <li><button class="chip" data-copy-address>Copy this page's address</button></li>
    <li>Open <strong>Safari</strong>, tap the address bar, paste it, and go.</li>
    <li>Then follow the steps for Safari.</li>
  </ol>
</section>
<section class="card" data-device="iphone">
  <h2>iPhone or iPad (Safari)</h2>
  <ol>
    <li>Tap <strong>Share</strong>: a square with an arrow pointing up. Where it is depends on how Safari is set out:
      <ul>
        <li>With a row of buttons along the bottom of the screen, it's the one in the middle.</li>
        <li>Otherwise, tap <strong>⋯</strong> (three dots) next to the address, then <strong>Share</strong>.</li>
      </ul></li>
    <li>Under the row of apps, scroll down the list and tap <strong>Add to Home Screen</strong>.</li>
    <li>If you see <strong>Open as Web App</strong>, leave it switched on. Tap <strong>Add</strong>.</li>
    <li>Open afterwrd from its new icon on your home screen, and sign in once more: the app keeps its own sign-in,
      separate from Safari's.</li>
  </ol>
  <p class="meta">If a link to afterwrd opened inside another app (WhatsApp, or an email app), there's no
    <strong>Add to Home Screen</strong> there: open the page in Safari first.</p>
  <p class="meta">On an iPhone or iPad, notifications only work in the app on the home screen.</p>
</section>
<section class="card" data-device="android">
  <h2>Android (Chrome)</h2>
  <ol>
    <li>Tap <strong>⋮</strong>, at the top right.</li>
    <li>Tap <strong>Install app</strong> (on some phones, <strong>Add to Home screen</strong>).</li>
    <li>Open afterwrd from its new icon.</li>
  </ol>
  <p class="meta">If notifications only turn up when you unlock your phone, Android is saving battery:
  set Chrome's battery use to <strong>Unrestricted</strong> (Settings → Apps → Chrome → Battery). afterwrd's
  notifications come through Chrome.</p>
</section>
<section class="card" data-device="computer">
  <h2>A computer (Chrome or Edge)</h2>
  <p>Look for <strong>Install</strong> at the right-hand end of the address bar, or in the browser's menu.</p>
</section>
<p data-device-others hidden><button class="chip" data-show-devices>Steps for another phone or computer</button></p>`);
}
