// The archive's pages (routes in archive/routes.js): the Facebook download (Overview, Timeline, Comments, Likes,
// Photos, albums, Facebook friends and people) and Posts. The other signed-in pages are by area beside this: home.js,
// friends.js, groups.js, events.js, notifications.js; layout.js and parts.js are what they share. Each view is given `ctx`,
// the page's frame (routes.js frame(): who's signed in, the request URL, their picture, the published sections and the
// menu's counts), and the data its loader gathered. Views only draw: they read nothing and change nothing.
import { fromPost, itemCard, OWN, photoComments, photoDelete, postWords } from "./items.js";
import {
  dateRange, EMOJI, fmtDate, fmtDatetime, linkify, mediaUrl, number, safeUrl, summary, thumbUrl } from "./format.js";

import { icon } from "./icons.js";
import { tabLink } from "./nav.js";
import { html, raw } from "./html.js";
import { page } from "./layout.js";
import { commentCard, composer, feed, published, justified, labelShown, likesFor, olderLink, options, ownerPhrase, pager, personLink, postCard, reactionRow, viewer, yearSelect } from "./parts.js";

// --- pages -------------------------------------------------------------------

export function overviewPage(ctx, { counts, byYear, topPeople }) {
  const link = (section, href, content) => (published(ctx, section) ? html`<a href="${href}">${content}</a>` : content);
  const me = ctx.me;
  return page(ctx, "Overview", html`
<section class="profile">
  ${me.cover_hash ? html`<a class="cover" href="/photos/${me.cover_media_id}"><img src="/files/${me.cover_hash}" alt="Cover photo"></a>`
    : raw('<div class="cover"></div>')}
  <div class="identity">
    ${me.profile_hash && html`<a class="avatar" href="/photos/${me.profile_media_id}"><img src="/files/${me.profile_hash}" alt="Profile picture"></a>`}
    <h1>${me.name}</h1>
  </div>
</section>

<ul class="counts">
  ${[["friends", "/friends", counts.friends, "friends"], ["posts", "/posts", counts.posts, "posts"],
    ["photos", "/photos", counts.media, raw("photos &amp; videos")], ["comments", "/comments", counts.comments, "comments"],
    ["likes", "/likes", counts.reactions, raw("likes &amp; reactions")],
    ["photos", "/photos/tagged", counts.tagged_photos, raw("photos you're tagged in")]]
    .map(([section, href, n, label]) => html`<li>${link(section, href, html`<strong>${number(n)}</strong> ${label}`)}</li>`)}
</ul>

<div class="columns">
  <section>
    <h2>By year</h2>
    <table class="numbers">
      <thead><tr><th>Year</th><th>Posts</th><th>Comments</th><th>Likes</th><th>Photos</th></tr></thead>
      <tbody>
        ${byYear.map((y) => html`<tr>
          <th>${link("timeline", `/timeline?year=${y.year}`, y.year)}</th>
          <td>${link("posts", `/posts?year=${y.year}`, y.posts || "")}</td>
          <td>${link("comments", `/comments?year=${y.year}`, y.comments || "")}</td>
          <td>${link("likes", `/likes?year=${y.year}`, y.reactions || "")}</td>
          <td>${y.photos || ""}</td>
        </tr>`)}
      </tbody>
    </table>
  </section>

  <section>
    <h2>Who you interact with most</h2>
    <p class="meta">Comments and likes on their posts, photos and comments.</p>
    <table class="numbers">
      <thead><tr><th>Person</th><th>Comments</th><th>Likes</th></tr></thead>
      <tbody>
        ${topPeople.map((p) => html`<tr>
          <th>${personLink(ctx, p.id, p.name)}${!p.friend_since && published(ctx, "friends") && raw(' <span class="meta">not a friend</span>')}</th>
          <td>${p.comments}</td>
          <td>${p.reactions}</td>
        </tr>`)}
      </tbody>
    </table>
  </section>
</div>`);
}

export function timelinePage(ctx, { items, paging, years, year }) {
  return page(ctx, "Timeline", html`
<h1>Timeline</h1>
<form class="filters">${yearSelect(years, year)}</form>
<div class="feed">
  ${items.length ? items.map(([type, item]) =>
    type === "post" ? postCard(ctx, item)
      : type === "comment" ? commentCard(ctx, item)
        : html`<ul class="reactions">${reactionRow(ctx, item)}</ul>`) : raw('<p class="empty">Nothing here.</p>')}
</div>
${pager(ctx, paging)}`);
}

/** The top of Posts, which is the owner's profile: cover, picture and name (with ways to change them, for the owner). */
function profileHeader(ctx) {
  const { profile, cover } = ctx.profile;
  if (!profile && !cover) {
    return html`<p class="card profile-prompt">Make this page yours:
  <a class="chip" href="/_admin/photos/add?for=profile">Add a profile picture</a>
  <a class="chip" href="/_admin/photos/add?for=cover">Add a cover photo</a>
  <a class="chip" href="/_admin/birthday">Your birthday</a></p>`;
  }
  return html`<section class="profile">
  <div class="cover-wrap">
    ${cover ? html`<a class="cover" href="/photos/${cover.id}"><img src="/files/${cover.hash}" alt="Cover photo"></a>` : raw('<div class="cover"></div>')}
    <a class="chip change-cover" href="/_admin/photos/add?for=cover">${cover ? "Change cover" : "Add a cover"}</a>
  </div>
  <div class="identity">
    ${profile ? html`<a class="avatar" href="/photos/${profile.id}"><img src="/files/${profile.thumb_hash ?? profile.hash}" alt="Profile picture"></a>`
      : html`<a class="avatar empty" href="/_admin/photos/add?for=profile" title="Add a profile picture" aria-label="Add a profile picture">+</a>`}
    <div><p class="name">${ctx.me.name}</p>
      ${profile && html`<a class="chip" href="/_admin/photos/add?for=profile">Change picture</a>`}
      <a class="chip" href="/_admin/birthday">Your birthday</a></div>
  </div>
</section>`;
}

export function postsPage(ctx, { posts, items = [], paging, next = null, q, year, kind, years, kinds, audience = null, knownLabels = [], label = "" }) {
  // The owner's signed posts (views/items.js) among the archive's, newest first.
  const cards = [...posts.map((p) => ({ at: p.created_at, card: postCard(ctx, p) })), ...items.map((i) => ({ at: i.created_at, card: itemCard(ctx, i) }))]
    .sort((a, b) => b.at - a.at);
  const older = !paging; // further back than the archive's pages (?before)
  const fresh = !older && paging.page === 1 && !q && !year && !kind;
  return page(ctx, "Posts", html`
${fresh && profileHeader(ctx)}
<h1>Posts</h1>
${fresh && composer("own", { audience, knownLabels })}
${labelShown(label, "/posts")}
${!older && html`<form class="filters">
  <input type="search" name="q" value="${q}" placeholder="Search posts">
  <select name="kind" data-autosubmit>
    <option value="">All kinds</option>
    ${options(kinds, kind, (k) => (k === "afterwrd" ? "Written on afterwrd" : k))}
  </select>
  ${yearSelect(years, year)}
  <button>Search</button>
</form>`}
${feed(cards, (c) => c.card, fresh ? "No posts yet." : older ? "Nothing older." : "No posts match.")}
${olderLink(ctx, next, older)}
${!older && pager(ctx, paging)}`);
}

export function commentsPage(ctx, { comments, paging, q, year, kind, years, kinds }) {
  return page(ctx, "Comments", html`
<h1>Comments</h1>
<p class="meta">Everything you've commented, including on other people's posts and photos that aren't in this export.</p>
<form class="filters">
  <input type="search" name="q" value="${q}" placeholder="Search text, people or groups">
  <select name="kind" data-autosubmit>
    <option value="">On anything</option>
    ${options(kinds, kind, (k) => `On a ${k}`)}
  </select>
  ${yearSelect(years, year)}
  <button>Search</button>
</form>
${feed(comments, (c) => commentCard(ctx, c), "No comments match.")}
${pager(ctx, paging)}`);
}

export function likesPage(ctx, { reactions, paging, q, year, reaction, years, reactionTypes }) {
  return page(ctx, "Likes", html`
<h1>Likes &amp; reactions</h1>
<form class="filters">
  <input type="search" name="q" value="${q}" placeholder="Search people or groups">
  <select name="reaction" data-autosubmit>
    <option value="">All reactions</option>
    ${options(reactionTypes, reaction, (r) => `${EMOJI[r] ?? ""} ${r}`)}
  </select>
  ${yearSelect(years, year)}
  <button>Search</button>
</form>
<ul class="reactions">
  ${reactions.length ? reactions.map((r) => reactionRow(ctx, r)) : raw('<li class="empty">No reactions match.</li>')}
</ul>
${pager(ctx, paging)}`);
}

export function photosPage(ctx, { byYear, collections, tagged }) {
  const cover = (m) => m.kind === "video"
    ? html`<video src="${mediaUrl(m)}#t=0.5" preload="metadata" muted playsinline></video>`
    : html`<img src="${thumbUrl(m)}" loading="lazy" alt="">`;
  return page(ctx, "Photos", html`
<div class="feed-head">
  <h1>Photos &amp; videos</h1>
  <a class="chip primary" href="/_admin/photos/add">${icon("photos")}<span>Add photos</span></a>
</div>

<div class="albums">
  ${collections.map((c) => html`
  <a class="album" href="/photos/album/${c.key}">
    <div class="cover">${cover(c.cover)}</div>
    <div class="label">
      <strong>${c.title}</strong>
      <span>${number(c.count)} · ${dateRange(c.first_ts, c.last_ts)}</span>
    </div>
  </a>`)}
  ${tagged > 0 && html`
  <a class="album album-tagged" href="/photos/tagged">
    <div class="cover"><span>🏷️</span></div>
    <div class="label">
      <strong>Photos you're tagged in</strong>
      <span>${tagged} · links to Facebook</span>
    </div>
  </a>`}
</div>

${byYear.map(([year, albums]) => html`
<h2 class="year">${year}</h2>
<div class="albums">
  ${albums.map((a) => html`
  <a class="album" href="/photos/album/${a.id}">
    <div class="cover">${a.hash && html`<img src="${thumbUrl(a)}" loading="lazy" alt="">`}</div>
    <div class="label">
      <strong>${a.name}</strong>
      <span>${a.count} · ${dateRange(a.first_ts, a.last_ts)}</span>
    </div>
  </a>`)}
</div>`)}`, "wide");
}

export function albumPage(ctx, { key, title, info, stats, groups, paging }) {
  const mine = info?.source === "afterwrd" && info.role !== "posts"; // an album made here, not imported or "Posted on afterwrd"
  return page(ctx, title, html`
<p class="crumbs"><a href="/photos">Photos</a> /</p>
<header class="album-head">
  <h1>${title}</h1>
  <p class="meta">${number(stats.count)} ${key === "videos" ? "videos" : "photos"} · ${dateRange(stats.first_ts, stats.last_ts)}</p>
  ${info?.description && html`<p>${info.description}</p>`}
  ${mine && html`<div class="album-tools">
    <a class="chip primary" href="/_admin/photos/add?album=${key}">${icon("photos")}<span>Add photos</span></a>
    <details class="edit-album"><summary class="chip">Edit</summary>
      <form class="card" method="post" action="/_admin/albums/${key}/edit">
        <input name="name" value="${title}" maxlength="200" required aria-label="Album name">
        <textarea name="description" rows="2" maxlength="2000" placeholder="What's it about? (optional)" aria-label="Album description">${info?.description ?? ""}</textarea>
        <button class="chip primary">Save</button>
      </form>
    </details>
    <form method="post" action="/_admin/albums/${key}/delete"
      data-confirm="Delete this album and its photos? Photos that are also in a post stay, under Posted on afterwrd." data-confirm-ok="Delete">
      <button class="chip danger">Delete album</button>
    </form>
  </div>`}
</header>
${groups.map(([month, items]) => html`${month && html`<h2 class="month">${month}</h2>`}${justified(items)}`)}
${(paging.page > 1 || paging.hasNext) && pager(ctx, paging)}`, "wide");
}

export function taggedPage(ctx, { tagged, paging }) {
  return page(ctx, "Photos you're tagged in", html`
<p class="crumbs"><a href="/photos">Photos</a> /</p>
<h1>Photos you're tagged in</h1>
<p class="meta">Facebook exports links to these rather than the images themselves; they'll open on Facebook if you can still see them.</p>
<ul class="reactions">
  ${tagged.map((t) => html`<li class="reaction">
    <span class="emoji">🏷️</span>
    <span class="what">Tagged in ${ownerPhrase(ctx, t.owner_id, t.owner_name)} photo</span>
    <time>${fmtDatetime(t.created_at)}</time>
    ${safeUrl(t.url) && html`<a class="out" href="${t.url}" target="_blank" rel="noopener noreferrer" title="Open on Facebook">↗</a>`}
  </li>`)}
</ul>
${pager(ctx, paging)}`);
}

/** What the owner can do with a photo, beside it: open the original, make it their profile picture or cover, and delete it (as the kind of photo it is). */
function photoTools(ctx, m, signed) {
  return html`<div class="photo-tools">
      <a class="chip" href="${mediaUrl(m)}" target="_blank">Open original ↗</a>
      ${m.hash && m.kind === "photo" && ["profile", "cover"].map((role) => html`<form method="post" action="/_admin/profile">
        <input type="hidden" name="role" value="${role}"><input type="hidden" name="hash" value="${m.hash}">
        <input type="hidden" name="back" value="${ctx.url.pathname}">
        <button class="chip">${role === "profile" ? "Make profile picture" : "Make cover"}</button>
      </form>`)}
      ${m.source === "afterwrd" && !signed && html`<form method="post" action="/_admin/photos/${m.id}/delete"
        data-confirm="Delete this photo? This can’t be undone." data-confirm-ok="Delete"><button class="chip danger">Delete photo</button></form>`}
      ${m.source === "facebook" && html`<form method="post" action="/_admin/photos/${m.id}/delete"
        data-confirm="${`Delete this ${m.kind === "video" ? "video" : "photo"} from your Facebook download, wherever it’s shown here? Importing the download again won’t bring it back. This can’t be undone.`}"
        data-confirm-ok="Delete"><button class="chip danger">Delete ${m.kind === "video" ? "video" : "photo"}</button></form>`}
      ${signed && photoDelete(signed.item, signed.post)}
</div>`;
}

/**
 * A photo's page (the photo loader in archive/facebook.js): `photo` among its `set` ({key, title, prev, next, index, total,
 * albumPage, back, stay}: an album, or the photos of the post it was opened from, `back` being where ✕ goes then); the
 * Facebook `post` or `comment` it came with, if it did; and, for a photo in a signed post, `signed` ({post, item}: that
 * post, and the photo's own item with its comments).
 */
export function photoPage(ctx, { photo: m, set, post, comment, signed = null }) {
  const { title: setTitle, prev, next, index, total, stay } = set;
  const from = set.back ?? null;
  const back = from ?? `/photos/album/${set.key}${set.albumPage > 1 ? `?page=${set.albumPage}` : ""}`;
  const itemPost = signed?.post ?? null, photoItem = signed?.item ?? null;
  return viewer(ctx, { title: setTitle, close: { href: back, title: `Back to ${setTitle} (Esc)`, label: `Back to ${from ? "the post" : "album"}` },
    position: { index, total }, prev: prev && `/photos/${prev.id}${stay}`, next: next && `/photos/${next.id}${stay}`,
    picture: m.kind === "video" ? html`<video src="${mediaUrl(m)}" controls autoplay playsinline preload="metadata"></video>`
      : html`<img src="${mediaUrl(m)}" alt="${m.description || ""}" ${m.width && html`width="${Number(m.width)}" height="${Number(m.height)}"`}
           style="background-image: url('${thumbUrl(m)}')">`,
    after: html`
${[next, prev].filter((n) => n && n.kind === "photo").map((n) => html`<link rel="prefetch" href="${mediaUrl(n)}">`)}`,
    aside: html`
    <a class="album-link" href="${back}">${setTitle}</a>
    <time class="when">${fmtDatetime(m.taken_at || m.created_at)}</time>

    ${m.description && !(post && post.text === m.description) && html`<div class="caption">${linkify(m.description)}</div>`}
    ${postWords(itemPost, photoItem?.postThread)}

    <dl class="details">
      ${m.taken_at && m.taken_at !== m.created_at && html`<dt>Taken</dt><dd>${fmtDatetime(m.taken_at)}</dd>`}
      <dt>Uploaded</dt><dd>${fmtDatetime(m.created_at)}</dd>
      ${m.width && html`<dt>Size</dt><dd>${m.width} × ${m.height}</dd>`}
      ${m.latitude && m.longitude && html`
        <dt>Where</dt>
        <dd><a href="https://www.openstreetmap.org/?mlat=${m.latitude}&amp;mlon=${m.longitude}#map=15/${m.latitude}/${m.longitude}" target="_blank" rel="noopener noreferrer">View on map ↗</a></dd>`}
    </dl>

    ${photoTools(ctx, m, signed)}
    ${photoItem && likesFor(photoItem.photo.likes)}
    ${photoItem && photoComments(ctx, { post: itemPost, photo: photoItem.photo, thread: photoItem.thread, list: photoItem.list, postThread: photoItem.postThread,
      opts: { moderate: OWN } })}
    ${post && html`<h2>Posted with</h2>${postCard(ctx, post)}`}
    ${itemPost && !photoItem?.postThread && fromPost(`/posts/${itemPost.id}`, "your", itemPost.text)}
    ${comment && html`<h2>Attached to your comment</h2>${commentCard(ctx, comment)}`}` });
}

export function friendsPage(ctx, { people, q, show, sort }) {
  return page(ctx, "Friends", html`
<h1>Friends</h1>
<form class="filters">
  <input type="search" name="q" value="${q}" placeholder="Search names">
  <select name="show" data-autosubmit>
    ${[["friends", "Current friends"], ["removed", "Removed friends"], ["everyone", "Everyone you've interacted with"]]
      .map(([v, label]) => html`<option value="${v}" ${v === show && raw("selected")}>${label}</option>`)}
  </select>
  <select name="sort" data-autosubmit>
    ${[["name", "By name"], ["since", "By friends since"], ["activity", "By interactions"]]
      .map(([v, label]) => html`<option value="${v}" ${v === sort && raw("selected")}>${label}</option>`)}
  </select>
  <button>Search</button>
</form>

<p class="meta">${number(people.length)} people</p>
<table class="numbers people">
  <thead><tr><th>Name</th><th>Friends since</th><th>Comments</th><th>Likes</th><th>Wall posts</th><th>Tagged you</th></tr></thead>
  <tbody>
    ${people.map((p) => html`<tr>
      <th><a href="/people/${p.id}">${p.name}</a></th>
      <td>${p.friend_since ? fmtDate(p.friend_since) : p.unfriended_at && html`<span class="meta">removed ${fmtDate(p.unfriended_at)}</span>`}</td>
      <td>${p.comments || ""}</td>
      <td>${p.reactions || ""}</td>
      <td>${p.wall || ""}</td>
      <td>${p.tagged || ""}</td>
    </tr>`)}
  </tbody>
</table>`);
}

export function personPage(ctx, { person, tabs, counts, tab, rows, paging }) {
  let body;
  if (tab === "comments") body = feed(rows, (c) => commentCard(ctx, c), "No comments on their things.");
  else if (tab === "likes") {
    body = html`<ul class="reactions">${rows.length ? rows.map((r) => reactionRow(ctx, r)) : raw('<li class="empty">No likes.</li>')}</ul>`;
  } else if (tab === "wall" || tab === "tags") body = feed(rows, (p) => postCard(ctx, p), "No posts.");
  else {
    body = html`<ul class="reactions">
    ${rows.length ? rows.map((t) => html`<li class="reaction">
      <span class="emoji">🏷️</span>
      <span class="what">Tagged you in a photo</span>
      <time>${fmtDatetime(t.created_at)}</time>
      ${safeUrl(t.url) && html`<a class="out" href="${t.url}" target="_blank" rel="noopener noreferrer" title="Open on Facebook">↗</a>`}
    </li>`) : raw('<li class="empty">No photos.</li>')}
  </ul>`;
  }
  const status = person.is_me ? "This is you."
    : person.friend_since ? `Friends since ${fmtDate(person.friend_since)}`
      : person.unfriended_at ? `Removed as a friend ${fmtDate(person.unfriended_at)}` : "Not in your friends list";
  return page(ctx, person.name, html`
<p class="crumbs"><a href="/friends">Friends</a> /</p>
<h1>${person.name}</h1>
<p class="meta">${status}</p>

<nav class="tabs">
  ${Object.entries(tabs).map(([key, label]) =>
    tabLink(`?tab=${key}`, key === tab, html`${label} <span class="meta">${counts[key]}</span>`))}
</nav>
${body}
${pager(ctx, paging)}`);
}

export function postPage(ctx, { post: p }) {
  const things = p.media?.length ? (p.media.some((m) => m.kind === "video") ? " and its photos and videos" : " and its photos") : "";
  return page(ctx, summary(p.title, ctx.me.name) || "Post", html`
${published(ctx, "posts") && html`<p class="crumbs"><a href="/posts">Posts</a> /</p>`}
<div class="feed">${postCard(ctx, p)}</div>
${p.source === "facebook" && html`<form class="photo-tools" method="post" action="/_admin/facebook/posts/${p.key}/delete"
  data-confirm="${`Delete this post from your Facebook download${things}? Importing the download again won’t bring it back. This can’t be undone.`}"
  data-confirm-ok="Delete"><button class="chip danger">Delete post</button></form>`}`);
}
