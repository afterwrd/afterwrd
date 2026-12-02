// A friend's page (their signed posts, and the Facebook archive and albums they share: friendcopies.js, friends.js), and
// Friends. Views only draw: they read nothing and change nothing.
import { nonce } from "../nonce.js";
import { friendItemCard } from "./items.js";
import { aspect, dateRange, fmtAgo, fmtDate, fmtDatetime, linkify, number, safeUrl, summary } from "./format.js";

import { icon, initial } from "./nav.js";
import { gone } from "../friendcopies.js";
import { host } from "../sites.js";
import { html, raw } from "./html.js";
import { layout, page } from "./layout.js";
import { blockButton, composer, feed, has, labelShown, moreMenu, muteButton, pager } from "./parts.js";
import { guestPicker } from "./events.js";

// --- a friend's shared Facebook archive and albums, read from their site (friends.js) ----------------------------

export const friendBase = (c) => `/friend/${c.id}`;

/** A photo or video from a friend's site: its signed link loads straight from there. */
export function remoteMedia(m, { full = false } = {}) {
  if (m.kind === "video") {
    return full ? html`<video src="${m.src}" controls autoplay playsinline preload="metadata"></video>`
      : html`<video src="${m.src}#t=0.5" preload="metadata" muted playsinline></video><span class="play" aria-hidden="true"></span>`;
  }
  return html`<img src="${full ? m.src : m.thumbSrc}" ${full && html`style="background-image: url('${m.thumbSrc}')"`} loading="${full ? "eager" : "lazy"}"
    alt="${m.description || ""}" ${m.width && html`width="${m.width}" height="${m.height}"`}>`;
}

/**
 * Someone known by their identity (a group member, a commenter): their picture if they're a friend here (as every page
 * knows friends: ctx.people, ctx.friendFaces), otherwise the first letter of their name. Nobody's picture is passed on
 * through a group: only friends' sites hand them over.
 */
export function personFace(ctx, person, name, n) {
  const origin = person ? ctx.people?.find((p) => p.person === person)?.origin : null;
  return faceFor(ctx, origin ?? "", name, n);
}

/** A friend's profile picture, or the first letter of their name. */
export const friendFace = (ctx, c) => faceFor(ctx, c.origin, c.name, c.id, c.avatar?.thumbSrc);

/**
 * The site of someone who isn't a friend, beside their name on a post or comment, so a look-alike of a friend's name
 * stands out. Friends' addresses are left off (they're on their page) to keep things uncluttered.
 */
export function notFriend(ctx, origin, cls = "from") {
  return origin && !Object.hasOwn(ctx.friendFaces ?? {}, origin) ? html`<span class="${cls}">${host(origin)}</span>` : "";
}

/** Someone from another site: the picture their site gave (just now, or remembered), or their initial. */
export function faceFor(ctx, origin, name, n, fresh = null) {
  const picture = fresh ?? ctx.friendFaces?.[origin];
  return picture ? html`<img class="who" src="${picture}" alt="" aria-hidden="true">`
    : html`<span class="who who-${n % 6}" aria-hidden="true">${initial(name)}</span>`;
}

/**
 * A post from a friend's Facebook archive, on their posts page. `back`: where ✕ on one of its photos comes back to
 * (this page and the post on it, unless said otherwise).
 */
export function remoteCard(ctx, c, p, { back = `${ctx.url.pathname}${ctx.url.search}#f${c.id}-${p.key}` } = {}) {
  const n = p.photos.length;
  const stay = `?${new URLSearchParams({ in: "post", back })}`;
  const what = p.title ? summary(p.title, c.name) : "";
  return html`<article class="card social from-friend" id="f${c.id}-${p.key}" data-who="${c.origin}" data-name="${c.name}">
  <header>
    ${friendFace(ctx, c)}
    <span class="what"><a href="${friendBase(c)}/posts"><strong>${c.name}</strong></a>
      ${what && html`<span class="meta">${what}</span>`}</span>
    <time title="${fmtDatetime(p.created_at)}">${fmtAgo(p.created_at)}</time>
  </header>
  ${p.text && html`<div class="text">${linkify(p.text)}</div>`}
  ${n > 0 && html`<div class="collage collage-${Math.min(n, 4)}">
    ${p.photos.slice(0, 4).map((m, i) => html`
      <a href="${friendBase(c)}/photos/${m.hash}${stay}" class="tile" ${n === 1 && m.kind === "photo" && html`style="--bg-img: url('${m.thumbSrc}')"`}>
        ${remoteMedia(m)}
        ${i === 3 && n > 4 && html`<span class="more">+${n - 4}</span>`}
      </a>`)}
  </div>`}
  ${safeUrl(p.link_url) && !(p.text || "").includes(p.link_url) &&
    html`<p class="link"><a href="${p.link_url}" target="_blank" rel="noopener noreferrer">${p.link_url}</a></p>`}
  ${p.place && html`<p class="meta">📍 ${p.place}</p>`}
  ${p.tags?.length > 0 && html`<p class="meta">With ${p.tags.join(", ")}</p>`}
</article>`;
}

/**
 * Why someone's asking to be friends: a group they're both in, a friend in common (they asked through them), a
 * friend's introduction, or a link the owner made.
 */
export function askedBecause(r) {
  if (r.via_kind === "group") return html`They're in <strong>${r.via_name}</strong> with you.`;
  if (r.via_kind === "friend") return html`You're both friends with <strong>${r.via_name}</strong>.`;
  if (r.via_kind === "introduction") return html`Introduced by <strong>${r.via_name}</strong>.`;
  return r.invited_as ? html`Used the invite you made for <strong>${r.invited_as}</strong>.` : "Used a friend link you made.";
}

/** A friend introducing the owner to someone, with a way to ask them (or not), landing back on `back`. */
export function introductionCard(i, back, tag = "li") {
  return html`<${raw(tag === "li" ? "li" : "div")} class="${tag === "li" ? "card" : "notice introduction"}">
    <span><strong>${i.by_name}</strong> introduced you to <strong>${host(i.origin)}</strong>, who they call ${i.name}${i.note && html`:
      “${i.note}”`}</span>
    <form method="post" class="row actions-row">
      <input type="hidden" name="origin" value="${i.origin}"><input type="hidden" name="introduction" value="1">
      <input type="hidden" name="back" value="${back}">
      <button class="chip primary" formaction="/_admin/connections/ask">Ask to be friends</button>
      <button class="chip" formaction="/_admin/connections/introductions/${i.id}/dismiss${back === "/" ? "?back=home" : ""}">Not now</button>
    </form>
  </${raw(tag === "li" ? "li" : "div")}>`;
}

/** The owner's Friends: friends on afterwrd first, then everyone from the Facebook download, in one list. */
export function friendsIndexPage(ctx, { friends, facebook, requests = [], introductions = [], blocked = [], muted = [] }) {
  const people = has(ctx, "friends"); // Facebook people have pages only if the friends list is published
  const fbLink = (p) => (people && p.id ? html`<a href="/people/${p.id}">${p.name}</a>` : p.name);
  const linkForm = (c, body) => html`<form method="post" action="/_admin/connections/${c.id}/facebook" class="fb-link">${body}</form>`;
  return page(ctx, "Friends", html`
<div class="feed-head">
  <h1>Friends</h1>
  <span class="actions-row"><a class="chip" href="/friend/lists">Lists</a>
  <a class="chip primary" href="/_admin/connections">${icon("connections")}<span>Add a friend</span></a></span>
</div>
<p class="meta">Only you see this page.${friends.filter((f) => f.reached_at).length >= 3
  ? html` <a href="/_admin/connections/together">Introduce friends to each other</a>.` : ""}</p>

${requests.length > 0 && html`
<h2>Asking to be friends</h2>
<p class="meta">Nothing is shared until you approve. Links can be passed on, and anyone can call their site anything,
so check the address is one you expect; if not, decline.</p>
<ul class="friend-list requests">
  ${requests.map((r) => html`<li class="card">
    <span class="friend-link"><span class="who who-${r.id % 6}" aria-hidden="true">${initial(r.name)}</span>
      <span><strong>${host(r.origin)}</strong><span class="meta">says they're ${r.name}</span></span></span>
    <p class="meta">${askedBecause(r)}
      ${r.invited_as && r.invited_as.toLowerCase() !== r.name.toLowerCase() && html`<strong class="warn">That's not the name you invited.</strong>`}</p>
    <form method="post" class="fb-link">
      <button class="chip primary" formaction="/_admin/connections/${r.id}/approve">Approve</button>
      <button class="chip danger" formaction="/_admin/connections/${r.id}/decline" data-confirm="Decline? Their site will be told no." data-confirm-ok="Decline">Decline</button>
    </form>
    ${r.identity && blockButton({ person: r.identity, name: r.name, back: "/friend", look: "link" })}
  </li>`)}
</ul>`}

${muted.length > 0 && html`<section id="muted">
<h2>Muted</h2>
<p class="meta">Their posts don't show on Home, and in groups they're folded away. You can still see everything on their page, and their comments. They haven't been told.</p>
<ul class="friend-list">
  ${muted.map((m) => html`<li class="card"><span class="what"><strong>${m.name}</strong><span class="meta">since ${fmtDate(m.created_at)}</span></span>
    <form method="post" action="/_admin/mutes/${m.person}/unmute" data-stay><input type="hidden" name="back" value="/friend#muted"><button class="chip">Unmute</button></form></li>`)}
</ul></section>`}

${blocked.length > 0 && html`<section id="blocked">
<h2>Blocked</h2>
<p class="meta">You don't see what they write, or hear from them, and they can't ask to be friends. They haven't been told.</p>
<ul class="friend-list">
  ${blocked.map((b) => html`<li class="card"><span class="what"><strong>${b.name}</strong><span class="meta">since ${fmtDate(b.created_at)}</span></span>
    <form method="post" action="/_admin/blocks/${b.person}/unblock" data-stay><input type="hidden" name="back" value="/friend#blocked"><button class="chip">Unblock</button></form></li>`)}
</ul></section>`}

${introductions.length > 0 && html`<section id="introductions">
<h2>Introductions</h2>
<p class="meta">Friends who think you'd like to know someone. Only you see these, and the other person can't ask
you to be friends unless you ask them first or they were introduced to you too.</p>
<ul class="friend-list">${introductions.map((i) => introductionCard(i, "/friend"))}</ul>
</section>`}

<h2>On afterwrd</h2>
${friends.length ? html`<ul class="friend-list">
  ${friends.map((c) => html`<li class="card">
    <a class="friend-link" href="${friendBase(c)}/posts">
      ${friendFace(ctx, c)}
      <span><strong>${c.name}</strong><span class="meta">Friends since ${fmtDate(c.connected_at)}</span></span>
    </a>
    <nav class="friend-tabs"><a href="${friendBase(c)}/posts">Posts</a><a href="${friendBase(c)}/photos">Photos</a>${friends.length > 1
      && html`<a href="/_admin/connections/${c.id}/introduce">Introduce</a>`}</nav>
    ${friendSilence(c) && html`<div class="meta silent">${friendSilence(c)} ${!c.unmoved_since && removeFriend(c, "chip danger")}</div>`}
    ${c.person ? linkForm(c, html`<span class="meta">On Facebook as ${fbLink(c.person)}</span>
        <input type="hidden" name="unlink" value="1"><button class="link">Unlink</button>`)
      : c.suggestion ? linkForm(c, html`<span>Is this <strong>${c.suggestion.name}</strong> from your Facebook download?</span>
        <input type="hidden" name="name" value="${c.suggestion.name}"><button class="chip">Yes</button>
        <button class="chip" name="none" value="1">No</button>`)
      : facebook.length > 0 && html`<details class="fb-pick"><summary class="meta">Link to someone from your Facebook download</summary>
        ${linkForm(c, html`<input name="name" list="fb-names" required placeholder="Their name on Facebook" aria-label="Their name on Facebook">
          <button class="chip">Link</button>`)}</details>`}
  </li>`)}
</ul>` : html`<div class="empty">
  <p>No friends on afterwrd yet. When a friend has their own afterwrd site, connect with them to see each other's posts and photos.</p>
  <a class="chip primary" href="/_admin/connections">${icon("connections")}<span>Add a friend</span></a>
</div>`}

${facebook.length > 0 && html`
<h2>From your Facebook download</h2>
<form class="filters" id="fb-filter-form">
  <input type="search" id="fb-filter" placeholder="Search names" aria-label="Search names">
</form>
<table class="numbers people" id="fb-people">
  <thead><tr><th>Name</th><th>Friends since</th><th>afterwrd</th></tr></thead>
  <tbody>
    ${facebook.map((p) => html`<tr>
      <th>${fbLink(p)}</th>
      <td>${fmtDate(p.friend_since)}</td>
      <td>${p.friend ? html`<a class="badge as-written" href="${friendBase(p.friend)}/posts">On afterwrd</a>`
        : p.asking ? html`<span class="badge badge-new as-written">Asking to be friends</span>`
          : p.invited ? html`<span class="meta">Invited ${fmtDate(p.invited)}</span> <button class="link" data-invite="${p.name}">New link</button>`
            : html`<button class="chip" data-invite="${p.name}">Invite</button>`}</td>
    </tr>`)}
  </tbody>
</table>
<section class="card invite-panel" id="invite" hidden>
  <h2>Invite <span id="invite-name"></span> to afterwrd</h2>
  <p class="meta">Send this however you like. Their link works once, for 30 days; when they use it you'll be asked to
  approve, and they'll be linked to this name here.</p>
  <textarea id="invite-message" readonly rows="5" aria-label="Invitation message"></textarea>
  <p class="row"><button class="chip primary" id="invite-copy">Copy message</button>
    <button class="chip" id="invite-share" hidden>Share…</button>
    <button class="chip" id="invite-done">Done</button></p>
  <p class="error" id="invite-error" role="alert"></p>
</section>
<datalist id="fb-names">${facebook.map((p) => html`<option value="${p.name}">`)}</datalist>
<script nonce="${nonce()}">
  document.getElementById("fb-filter-form").addEventListener("submit", (e) => e.preventDefault()); // narrows as you type
  document.getElementById("fb-filter").addEventListener("input", (e) => {
    const q = e.target.value.trim().toLowerCase();
    for (const row of document.querySelectorAll("#fb-people tbody tr")) row.hidden = q && !row.cells[0].textContent.toLowerCase().includes(q);
  });
  // Invite: make a friend link for that person and show a message to send them.
  const panel = document.getElementById("invite");
  const message = document.getElementById("invite-message");
  document.getElementById("fb-people").addEventListener("click", async (e) => {
    const button = e.target.closest("button[data-invite]");
    if (!button) return;
    button.disabled = true;
    document.getElementById("invite-error").textContent = "";
    try {
      const res = await fetch("/_admin/connections/invite", { method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: button.dataset.invite }) });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Something went wrong.");
      document.getElementById("invite-name").textContent = data.name;
      message.value = data.message;
      panel.hidden = false;
      panel.scrollIntoView({ block: "center" });
      message.select();
    } catch (err) {
      document.getElementById("invite-error").textContent = err.message;
      panel.hidden = false;
    }
    button.disabled = false;
  });
  document.getElementById("invite-copy").addEventListener("click", async (e) => {
    await navigator.clipboard.writeText(message.value);
    e.target.textContent = "Copied";
    setTimeout(() => { e.target.textContent = "Copy message"; }, 1500);
  });
  const share = document.getElementById("invite-share");
  if (navigator.share) {
    share.hidden = false;
    share.addEventListener("click", () => navigator.share({ text: message.value }).catch(() => {}));
  }
  document.getElementById("invite-done").addEventListener("click", () => location.reload());
</script>`}`);
}

/** Remove a friend: both sites forget each other (connect.js). `look` is the button's class. */
function removeFriend(c, look) {
  return html`<form method="post" action="/_admin/connections/${c.id}/disconnect" class="inline" data-stay
    data-confirm="Remove ${c.name} as a friend? You'll stop seeing each other's posts and photos. Comments already made stay where they are."
    data-confirm-ok="Remove"><button class="${look}">Remove friend</button></form>`;
}

/** Why a friend's site isn't being heard from, once it's gone quiet (friendcopies.js), or null. */
function friendSilence(c) {
  if (c.frozen) {
    return html`Two different versions of ${c.name}'s identity have been seen, so someone else may have one of their keys. Nothing signed
      as them is trusted until that's sorted out: check with them some other way.`;
  }
  if (c.said_no) return html`Their site says you're no longer connected, so ${c.name} may have removed you as a friend.`;
  if (c.unmoved_since) return html`Their site isn't set up yet. You'll see ${c.name}'s posts once it is.`;
  if (!gone(c)) return null;
  return html`Their site hasn't answered since ${fmtDate(c.reached_at ?? c.connected_at)}. It may be offline, or gone for good.`;
}

function friendHead(ctx, c, tab) {
  return html`
<p class="crumbs"><a href="/friend">Friends</a> /</p>
${c.cover && html`<section class="profile"><div class="cover"><img src="${c.cover.src}" alt=""></div></section>`}
<div class="feed-head">
  <h1 class="friend-name">${c.avatar && html`<img class="avatar-small" src="${c.avatar.thumbSrc}" alt="">`}${c.name}</h1>
  <span class="head-tools">${c.facebook && has(ctx, "friends") && html`<a class="chip" href="/people/${c.facebook.id}">${icon("friends")}<span>Your Facebook history together</span></a>`}
  ${moreMenu([
    // Where their site is, out of the way (it was a line under their name): first in the menu, not something to press.
    html`<p class="menu-info">Their site: ${host(c.origin)}${c.selfHosted && html` <span class="self-hosted" title="It runs on their own server, so friends' sites can't check it">(self-hosted, can't be checked)</span>`}</p>`,
    c.identity && muteButton({ person: c.identity, name: c.name, back: ctx.url.pathname, muted: c.muted }), removeFriend(c, "delete")], "More")}</span>
</div>
${c.muted && html`<p class="notice muted">You've muted ${c.name}: their posts don't show on Home, only here. They haven't been told.</p>`}
${c.renamed && html`<form class="notice" method="post" action="/_admin/connections/${c.id}/rename">
  <input type="hidden" name="name" value="${c.renamed}">
  ${c.name} now calls themselves ${c.renamed}. You'll go on seeing ${c.name} everywhere until you choose otherwise.
  <button class="link">Call them ${c.renamed}</button></form>`}
<nav class="tabs">
  ${[["posts", "Posts"], ["photos", "Photos"]].map(([key, label]) =>
    html`<a href="${friendBase(c)}/${key}" ${key === tab && raw('aria-current="page"')}>${label}</a>`)}
</nav>`;
}

/** One of a friend's Facebook posts, on its own. */
export function friendPostPage(ctx, { friend: c, post: p }) {
  return page(ctx, c.name, html`
${friendHead(ctx, c, "posts")}
<div class="feed">${remoteCard(ctx, c, p)}</div>`);
}

export function friendPostsPage(ctx, { friend: c, posts, paging, items = [], older = { next: null, said: null }, label = "" }) {
  // Their signed posts (views/items.js) among their Facebook posts, if they share those, newest first.
  const cards = [...posts.map((p) => ({ at: p.created_at, card: remoteCard(ctx, c, p) })), ...items.map((i) => ({ at: i.created_at, card: friendItemCard(ctx, i) }))]
    .sort((a, b) => b.at - a.at);
  const before = ctx.url.searchParams.has("before");
  // Writing to them (compose.js `to`): a post on the owner's own site, for them alone. Friends with an identity only, as
  // a signed post names whoever it's for by theirs.
  const writeTo = !before && !label && (!paging || paging.page === 1) && c.identity && { id: c.id, person: c.identity, name: c.name };
  return page(ctx, c.name, html`
${friendHead(ctx, c, "posts")}
${writeTo && composer({ to: writeTo, placeholder: `Write to ${String(c.name ?? "").replace(/\s+/g, " ").trim()}` })}
${labelShown(label, `${friendBase(c)}/posts`)}
${feed(cards, (x) => x.card, before ? "Nothing older." : "Nothing posted yet.")}
${older.said && html`<p class="notice">${older.said}</p>`}
${olderLink(ctx, older.next, before)}
${paging && (paging.page > 1 || paging.hasNext) && pager(ctx, paging)}`);
}

/** "Older posts", carrying on from `next` (a time), and back to the newest once further back than the first page. */
export function olderLink(ctx, next, back) {
  if (!next && !back) return "";
  const url = new URL(ctx.url);
  url.searchParams.delete("page");
  url.searchParams.set("before", String(next));
  return html`<nav class="pager older">
  ${back ? html`<a href="${ctx.url.pathname}">← Newest</a>` : raw("<span></span>")}
  ${next ? html`<a href="${url.pathname}${url.search}" rel="next">Older posts →</a>` : html`<span class="meta">That's everything.</span>`}
</nav>`;
}

export function friendPhotosPage(ctx, { friend: c, albums }) {
  return page(ctx, `${c.name}: photos`, html`
${friendHead(ctx, c, "photos")}
${albums.length ? html`<div class="albums">
  ${albums.map((a) => html`
  <a class="album" href="${friendBase(c)}/photos/album/${a.key}">
    <div class="cover">${a.cover && (a.cover.kind === "video"
      ? html`<video src="${a.cover.src}#t=0.5" preload="metadata" muted playsinline></video>`
      : html`<img src="${a.cover.thumbSrc}" loading="lazy" alt="">`)}</div>
    <div class="label">
      <strong>${a.name}</strong>
      <span>${number(a.count)} · ${dateRange(a.first_ts, a.last_ts)}</span>
    </div>
  </a>`)}
</div>` : html`<p class="empty">No photos yet.</p>`}`, "wide");
}

export function friendAlbumPage(ctx, { friend: c, album }) {
  return page(ctx, album.name, html`
<p class="crumbs"><a href="${friendBase(c)}/photos">${c.name}'s photos</a> /</p>
<header class="album-head">
  <h1>${album.name}</h1>
  <p class="meta">${number(album.total)} · ${dateRange(album.first_ts, album.last_ts)}</p>
  ${album.description && html`<p>${album.description}</p>`}
</header>
<div class="justified">
  ${album.media.map((m) => html`<a href="${friendBase(c)}/photos/${m.hash}" class="tile" style="--r: ${aspect(m)}" title="${fmtDate(m.created_at)}">${remoteMedia(m)}</a>`)}
</div>
${(album.paging.page > 1 || album.paging.hasNext) && pager(ctx, album.paging)}`, "wide");
}

/** A friend's photo: among its album, or (m.inPost, opened from their post) among that post's photos. */
export function friendPhotoPage(ctx, { friend: c, photo: m }) {
  const album = m.album ? `${friendBase(c)}/photos/album/${m.album.key}` : `${friendBase(c)}/photos`;
  const set = m.inPost ?? { ...m.album, prev: m.prev, next: m.next, back: album, stay: "" };
  const main = html`
<main class="theatre">
  <section class="stage">
    ${remoteMedia(m, { full: true })}
    <a class="close" id="close" href="${set.back}" title="Back (Esc)" aria-label="${m.inPost ? "Back to the post" : "Back to album"}">✕</a>
    ${set.total > 1 && html`<span class="counter">${set.index} / ${set.total}</span>`}
    ${set.prev && html`<a class="nav prev" id="prev" href="${friendBase(c)}/photos/${set.prev}${set.stay}" title="Previous (←)" aria-label="Previous"></a>`}
    ${set.next && html`<a class="nav next" id="next" href="${friendBase(c)}/photos/${set.next}${set.stay}" title="Next (→)" aria-label="Next"></a>`}
  </section>
  <aside class="info">
    <a class="album-link" href="${album}">${m.album?.name ?? `${c.name}'s photos`}</a>
    <time class="when">${fmtDatetime(m.created_at)}</time>
    <p class="meta"><a href="${friendBase(c)}/posts">${c.name}</a></p>
    ${m.description && !(m.post && m.post.text === m.description) && html`<div class="caption">${linkify(m.description)}</div>`}
    ${m.post && html`<h2>Posted with</h2>${remoteCard(ctx, c, m.post, { back: m.inPost?.back ?? `${friendBase(c)}/posts#f${c.id}-${m.post.key}` })}`}
  </aside>
</main>
<script nonce="${nonce()}">
  document.addEventListener('keydown', e => {
    if (e.target.matches('input, textarea, select') || e.metaKey || e.ctrlKey) return;
    const link = document.getElementById({ ArrowLeft: 'prev', ArrowRight: 'next', Escape: 'close' }[e.key]);
    if (link) link.click();
  });
</script>`;
  return layout(ctx, { title: m.album?.name ?? c.name, bodyClass: "viewer", main });
}

export function friendProblem(ctx, { friend: c, message }) {
  return page(ctx, c.name, html`
${friendHead(ctx, c, "")}
<p class="notice">${friendSilence(c) ?? html`Couldn't load this from ${c.name}'s site: ${message}`}</p>`);
}

// --- friend lists (friendlists.js) -------------------------------------------------------------------------------------

const PRIVATE_LISTS = "Only you see your lists. Nobody is told they're on one, or what it's called.";

/** Who's on a list, by name. */
const onList = (list, friends) => friends.filter((f) => list.members.includes(f.id)).map((f) => f.name);

/** Lists: the owner's own lists of friends, for choosing who sees a post, and making a new one. */
export function friendListsPage(ctx, { lists, friends, waiting }) {
  return page(ctx, "Lists", html`
<p class="crumbs"><a href="/friend">Friends</a> /</p>
<h1>Lists</h1>
<p class="meta">Lists let you share a post with some friends, not all: choose one under "Who can see this" when you post.
${PRIVATE_LISTS}</p>
${lists.length ? html`<ul class="friend-list friend-lists">${lists.map((l) => html`<li class="card">
  <span class="what"><strong>${l.name}</strong><span class="meta">${onList(l, friends).join(", ") || "Nobody on it"}</span></span>
  <a class="chip" href="/friend/lists/${l.id}">Change</a>
</li>`)}</ul>` : html`<p class="empty">No lists yet.</p>`}
<h2>New list</h2>
${friends.length ? html`<form method="post" action="/_admin/lists" class="stack list-form">
  <label><span>Its name</span><input name="name" required maxlength="60" placeholder="Family" autocomplete="off"></label>
  ${guestPicker(friends, { legend: "Who's on it", note: "", waiting })}
  <div class="actions-row"><button class="chip primary">Make the list</button></div>
</form>` : html`<p class="meta">When you have friends on afterwrd, you can put them on lists here.</p>`}`);
}

/**
 * One list: its name and who's on it, changed. Anyone taken off can be taken off the earlier posts it was used for too
 * (ticked to start with); anyone added sees only posts from now on.
 */
export function friendListPage(ctx, { list, friends, waiting }) {
  return page(ctx, list.name, html`
<p class="crumbs"><a href="/friend">Friends</a> / <a href="/friend/lists">Lists</a> /</p>
<h1>${list.name}</h1>
<form method="post" action="/_admin/lists/${list.id}" class="stack list-form">
  <input type="hidden" name="back" value="/friend/lists/${list.id}">
  <label><span>Its name</span><input name="name" required maxlength="60" value="${list.name}" autocomplete="off"></label>
  ${guestPicker(friends, { legend: "Who's on it", checked: list.members, waiting,
    note: "Anyone you add sees posts shared with this list from now on, not earlier ones." })}
  <label class="tick"><input type="checkbox" name="earlier" value="1" checked> Also hide earlier ${list.name} posts from anyone you take off</label>
  <div class="actions-row"><button class="chip primary">Save</button><a class="chip" href="/friend/lists">Not now</a></div>
</form>
<form method="post" action="/_admin/lists/${list.id}/delete" data-confirm="Delete ${list.name}? Posts already shared with it stay with the same people." data-confirm-ok="Delete">
  <button class="chip danger">Delete this list</button>
</form>
<p class="meta">${PRIVATE_LISTS}</p>`);
}
