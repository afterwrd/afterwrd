// Pieces several signed-in pages share: post and comment cards, comment threads, the V menus and edit boxes, polls,
// pictures and pagers. Views only draw: they read nothing and change nothing.
import { aspect, EMOJI, fmtDate, fmtDatetime, linkify, mediaUrl, number, safeUrl, summary, thumbUrl } from "./format.js";

import { MAX_OPTION } from "../polls.js";
import { asset, integrity } from "./assets.js";
import { icon } from "./icons.js";
import { initial } from "./nav.js";
import { nonce } from "../nonce.js";
import { dataScript, html, raw } from "./html.js";
import { layout } from "./layout.js";
import { signPlain } from "./sign.js";

// --- pieces (_macros.html) ---------------------------------------------------

export const published = (ctx, section) => ctx.sections.includes(section);

export function personLink(ctx, id, name) {
  if (id === ctx.me.id) return "you";
  if (id && published(ctx, "friends")) return html`<a href="/people/${id}">${name}</a>`;
  return name;
}

export function ownerPhrase(ctx, ownerId, ownerName, authorId = null) {
  if (ownerId && (ownerId === ctx.me.id || ownerId === authorId)) return "your own";
  if (ownerId && published(ctx, "friends")) return html`<a href="/people/${ownerId}">${ownerName}</a>'s`;
  if (ownerId) return `${ownerName}'s`;
  return "a";
}

function mediaImg(m) {
  if (m.kind === "video") {
    return html`<video src="${mediaUrl(m)}#t=0.5" preload="metadata" muted playsinline></video><span class="play" aria-hidden="true"></span>`;
  }
  return html`<img src="${thumbUrl(m)}" loading="lazy" alt="${m.description || ""}" ${m.width && html`width="${Number(m.width)}" height="${Number(m.height)}"`}>`;
}

/**
 * Rows of photos at a shared height, each keeping its own shape (like Google Photos), every one drawn by `aspect`. Given
 * the owner's own photos; another site's pass how to link and draw theirs: `href(m, i)`, `image(m)`, and `title(m)` (the
 * date shown on hover, or nothing).
 */
export function justified(items, { href = (m, _i) => `/photos/${m.id}`, image = mediaImg, title = (m) => fmtDate(m.created_at) } = {}) {
  return html`<div class="justified">
  ${items.map((m, i) => html`<a href="${href(m, i)}" class="tile" style="--r: ${aspect(m)}"${title(m) && html` title="${title(m)}"`}>${image(m)}</a>`)}
</div>`;
}

/**
 * Facebook-style layout for the first four photos of a post or comment. Given the owner's own (`back`: where a post is
 * shown: a post's open among that post's photos, and ✕ comes back here; a comment's open in their album); another
 * site's pass how to link and draw theirs: `href(m, i, stay)` (`stay`: the query that brings ✕ back, "" with no `back`),
 * `image(m)`, and `backdrop(m)` (the picture behind a lone photo, or nothing).
 */
export function collage(items, { back = null, href = (m, i, stay) => `/photos/${m.id}${stay}`, image = mediaImg,
  backdrop = (m) => (m.kind === "photo" ? thumbUrl(m) : null) } = {}) {
  if (!items?.length) return "";
  const n = items.length;
  const stay = back ? `?${new URLSearchParams({ in: "post", back })}` : "";
  return html`<div class="collage collage-${Math.min(n, 4)}">
    ${items.slice(0, 4).map((m, i) => html`
      <a href="${href(m, i, stay)}" class="tile"${n === 1 && backdrop(m) && html` style="--bg-img: url('${backdrop(m)}')"`}>
        ${image(m)}
        ${i === 3 && n > 4 && html`<span class="more">+${n - 4}</span>`}
      </a>`)}
  </div>`;
}

/**
 * "Edited", opening onto what a post or comment said before (oldest first), each with when it was replaced
 * (lists.js). `item` has edited_at and earlier: [{text, replaced_at}]. Nothing if it was never edited.
 */
export function edited(item) {
  if (!item?.edited_at) return "";
  const earlier = item.earlier ?? [];
  if (!earlier.length) return html`<span class="edited" title="${fmtDatetime(item.edited_at)}">Edited</span>`;
  return html`<details class="edited"><summary title="${fmtDatetime(item.edited_at)}">Edited</summary>
  <ol class="versions">${earlier.map((v) => html`<li><span class="meta">Until ${fmtDatetime(v.replaced_at)}</span>
    <span class="was">${v.text ? linkify(v.text) : html`<em>(no words)</em>`}</span></li>`)}</ol>
</details>`;
}

/**
 * The small V on something you wrote: Edit (while it can still be changed) and Delete, folded away until wanted, so a
 * page of posts isn't a page of Delete buttons. It's a <details>, and Edit is a link to the edit box (views/items.js
 * editBox), which shows while it's the page's #target, so both work without scripts; ui/menus.js closes the menu on a
 * tap elsewhere. `items` are menuEdit entries and small forms (false ones left out); nothing at all if there are none.
 */
export function moreMenu(items, label = "Edit or delete") {
  const shown = items.filter(Boolean);
  if (!shown.length) return "";
  return html`<details class="more"><summary aria-label="${label}" title="${label}">${icon("more")}</summary>
  <div class="menu">${shown}</div></details>`;
}
export const menuEdit = (id) => html`<a href="#${id}">Edit</a>`;

/** The owner's picture, or their initial: for posts written here. */
export function ownerFace(ctx) {
  const picture = ctx.profile?.profile;
  return picture ? html`<img class="who" src="/files/${picture.thumb_hash ?? picture.hash}" alt="" aria-hidden="true">`
    : html`<span class="who" aria-hidden="true">${initial(ctx.ownerName)}</span>`;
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

/** Someone from another site: the picture their site gave (just now, or remembered), or their initial. */
export function faceFor(ctx, origin, name, n, fresh = null) {
  const picture = fresh ?? ctx.friendFaces?.[origin];
  return picture ? html`<img class="who" src="${picture}" alt="" aria-hidden="true">`
    : html`<span class="who who-${n % 6}" aria-hidden="true">${initial(name)}</span>`;
}

/**
 * How someone is known to the owner here, beside their name (names.js): "friend of Ann" or "your friend", "not your
 * friend Bob" (a look-alike), and a friend's new name.
 */
export const whoTags = (p) => html`${p.label && html`<span class="from">${p.label}</span>`}${p.warn && html`<span class="from warn">${p.warn}</span>`}${p.renamed
  && html`<span class="from">now calling themselves ${p.renamed}</span>`}`;

/**
 * The photo viewer's page (body.viewer; ui/viewer.js does the paging, the swipe and the arrow keys): the `picture` on a
 * dark stage with ✕ (`close`: {href, label, title}), where it is among the set (`position`: {index, total}) and links to
 * the `prev` and `next` ones (the ids `prev`, `next` and `close` are what the script finds); beside it, the `aside`: when,
 * the caption, the comments. `after`: more for the page's end.
 */
export function viewer(ctx, { title, picture, close, position = null, prev = null, next = null, aside, after = /** @type {import("./html.js").Attrs} */ ("") }) {
  const main = html`
<main class="theatre">
  <section class="stage">
    ${picture}
    <a class="close" id="close" href="${close.href}" title="${close.title ?? "Back (Esc)"}" aria-label="${close.label}">✕</a>
    ${position && position.total > 1 && html`<span class="counter">${position.index} / ${position.total}</span>`}
    ${prev && html`<a class="nav prev" id="prev" href="${prev}" title="Previous (←)" aria-label="Previous"></a>`}
    ${next && html`<a class="nav next" id="next" href="${next}" title="Next (→)" aria-label="Next"></a>`}
  </section>
  <aside class="info">
    ${aside}
  </aside>
</main>${after}`;
  return layout(ctx, { title, bodyClass: "viewer", main });
}

/**
 * A poll (polls.js): each option with how many chose it. While it's open, choosing is one tap (or, when it takes
 * several, ticks and Save). `action` takes the answer, with `hidden` fields; `closeAction`, for whoever asked, closes
 * it. Who chose what shows only where the poll says (to whoever asked), folded away.
 */
export function pollBlock(ctx, poll, { id, action = null, hidden = {}, closeAction = null, whoNote = "Only you can see this.", whoLink = null,
  sign = /** @type {import("./html.js").Attrs} */ (""), closeSign = /** @type {import("./html.js").Attrs} */ ("") }) {
  // No `action`: read-only, shown as it is.
  // `sign` and `closeSign` (afterwrd 2: views/items.js): a signed poll's forms' data-sign-* attributes (ui/sign.js).
  const back = ctx.url.pathname + ctx.url.search;
  const share = (o) => (poll.voters ? Math.round((o.count / poll.voters) * 100) : 0);
  const facts = [
    !poll.voters ? "Nobody's answered yet" : (poll.voters === 1 ? "1 person answered" : `${poll.voters} people answered`)
      // Split by who the owner here knows (names.js), when some of them aren't.
      + (poll.knownVoters !== null && poll.knownVoters !== undefined && poll.knownVoters < poll.voters ? `, ${poll.knownVoters} you know` : ""),
    poll.open && poll.multiple && "Pick as many as you like",
    !poll.open ? "Closed" : poll.closes_at && `Closes ${fmtDate(poll.closes_at)}`,
  ].filter(Boolean).join(" · ");
  const inside = (o) => html`<span class="fill" aria-hidden="true"></span>
    <span class="name">${o.name}</span><span class="tally">${o.count}<span class="hidden"> (${share(o)}%)</span></span>`;
  const fields = html`<input type="hidden" name="back" value="${back}">
    ${Object.entries(hidden).map(([k, v]) => html`<input type="hidden" name="${k}" value="${v}">`)}`;
  let options;
  if (!poll.open || !action) {
    options = poll.options.map((o) => html`<div class="poll-option${o.chosen ? " chosen" : ""}" style="--share: ${share(o)}%">${inside(o)}</div>`);
  } else if (poll.multiple) {
    options = html`<form method="post" action="${action}" class="poll-form" data-inplace${sign}>${fields}
      ${poll.options.map((o, i) => html`<label class="poll-option${o.chosen ? " chosen" : ""}" style="--share: ${share(o)}%">
        <input type="checkbox" name="choice" value="${i}" ${o.chosen && "checked"}>${inside(o)}</label>`)}
      <button class="chip">${poll.answered ? "Change my answer" : "Answer"}</button>
    </form>`;
  } else {
    options = html`<form method="post" action="${action}" class="poll-form" data-inplace${sign}>${fields}
      ${poll.options.map((o, i) => html`<button class="poll-option${o.chosen ? " chosen" : ""}" style="--share: ${share(o)}%"
        name="choice" value="${i}" aria-pressed="${o.chosen ? "true" : "false"}">${inside(o)}</button>`)}
    </form>`;
  }
  const named = poll.options.some((o) => o.voters?.length);
  const who = (v) => (v.me !== undefined ? v.name : !v.from || v.from === ctx.url.origin ? "You" : v.name);
  return html`<div class="poll" id="${id}">
  ${options}
  <p class="meta">${facts}</p>
  ${named ? html`<details class="poll-who"><summary>Who chose what</summary>
    <p class="meta">${whoNote}</p>
    <dl>${poll.options.filter((o) => o.voters?.length).map((o) => html`<dt>${o.name}</dt><dd>${o.voters.map(who).join(", ")}</dd>`)}</dl>
  </details>` : whoLink && poll.voters > 0 && html`<p class="meta"><a href="${whoLink}">See who chose what</a></p>`}
  ${closeAction && poll.open && html`<form method="post" action="${closeAction}" data-inplace data-confirm="Close this poll? Nobody will be able to answer any more." data-confirm-ok="Close it"${closeSign}>
    <input type="hidden" name="back" value="${back}"><button class="chip">Close poll</button></form>`}
</div>`;
}

/** A post from the owner's Facebook archive. `linked`: it leads to its own page (not where it's shown for context). */
export function postCard(ctx, p) {
  let what;
  if (p.kind === "wall") what = html`Wrote on ${personLink(ctx, p.target_id, p.target_name)}'s profile`;
  else if (p.kind === "group") what = html`Posted in <em>${p.group_name}</em>`;
  else what = summary(p.title, ctx.me.name);
  return html`<article class="card">
  <header>
    <span class="badge badge-${p.kind}">${p.kind}</span>
    <span class="what">${what}</span>
    ${p.linked ? html`<a class="when" href="/posts/${p.key}" title="Link to this post"><time>${fmtDatetime(p.created_at)}</time></a>`
      : html`<time>${fmtDatetime(p.created_at)}</time>`}
  </header>
  ${p.text && html`<div class="text">${linkify(p.text)}</div>`}
  ${collage(p.media, { back: ctx.url.pathname + ctx.url.search })}
  ${safeUrl(p.link_url) && !(p.text || "").includes(p.link_url) &&
    html`<p class="link"><a href="${p.link_url}" target="_blank" rel="noopener noreferrer">${p.link_url}</a></p>`}
  ${p.place_name && html`<p class="meta">📍 ${p.place_name}${p.place_address && `, ${p.place_address}`}</p>`}
  ${p.tags?.length > 0 && html`<p class="meta">With ${p.tags.map((t, i) => html`${personLink(ctx, t.id, t.name)}${i < p.tags.length - 1 && ", "}`)}</p>`}
</article>`;
}

export function commentCard(ctx, c) {
  const what = c.target_kind
    ? html`${c.action === "replied" ? "Replied to" : "Commented on"} ${ownerPhrase(ctx, c.target_owner_id, c.owner_name, c.author_id)} ${c.target_kind}${c.group_name && html` in <em>${c.group_name}</em>`}`
    : summary(c.title, ctx.me.name);
  return html`<article class="card">
  <header>
    <span class="badge badge-comment">${c.action === "replied" ? "reply" : "comment"}</span>
    <span class="what">${what}</span>
    <time>${fmtDatetime(c.created_at)}</time>
  </header>
  ${!c.author_is_me && c.author_name && html`<p class="meta">Posted anonymously as ${c.author_name}</p>`}
  ${c.text ? html`<div class="text">${linkify(c.text)}</div>`
    : html`<p class="meta">Facebook didn't include the text of this comment in the export.</p>`}
  ${collage(c.media)}
  ${safeUrl(c.link_url) && !(c.text || "").includes(c.link_url) &&
    html`<p class="link"><a href="${c.link_url}" target="_blank" rel="noopener noreferrer">${c.link_url}</a></p>`}
</article>`;
}

export function reactionRow(ctx, r) {
  const verb = { Like: "Liked", Love: "Loved" }[r.reaction] ?? `Reacted ${r.reaction} to`;
  return html`<li class="reaction">
  <span class="emoji" title="${r.reaction}">${EMOJI[r.reaction] ?? "👍"}</span>
  <span class="what">${verb} ${ownerPhrase(ctx, r.target_owner_id, r.owner_name)} ${r.target_kind || "post"}${r.group_name && html` in <em>${r.group_name}</em>`}</span>
  <time>${fmtDatetime(r.created_at)}</time>
  ${safeUrl(r.url) && html`<a class="out" href="${r.url}" target="_blank" rel="noopener noreferrer" title="Open on Facebook">↗</a>`}
</li>`;
}

function pageUrl(ctx, n) {
  const url = new URL(ctx.url);
  url.searchParams.set("page", n);
  return url.pathname + url.search;
}

export function pager(ctx, { page, hasNext, total }) {
  return html`<nav class="pager">
  ${page > 1 ? html`<a href="${pageUrl(ctx, page - 1)}">← Previous</a>` : raw("<span></span>")}
  <span class="meta">${number(total)} total · page ${page}</span>
  ${hasNext ? html`<a href="${pageUrl(ctx, page + 1)}">Next →</a>` : raw("<span></span>")}
</nav>`;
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

/**
 * Friends to tick, to invite to an event (or, with `legend` and `note`, for a post or a list), with a box to find one by
 * name when there are many. `none`: what to say if there's nobody to pick. `checked`: ids ticked already. `extra`: more
 * inside the box, after the note. `waiting`: friends who can't be picked yet (their sites aren't set up), shown greyed.
 * @param {{ id: number, name: string }[]} friends
 * @param {{ none?: string, legend?: string, checked?: number[], extra?: any, hidden?: boolean, note?: string, waiting?: { id: number, name: string }[] }} [options]
 */
export function friendPicker(friends, { none = "", legend = "Who's invited", checked = [], extra = "", hidden = false, waiting = [],
  note = "Only the friends you invite see the event. Everyone invited sees who's going and who might." } = {}) {
  if (!friends.length && !waiting.length) return none && html`<p class="meta">${none}</p>`;
  return html`<fieldset class="guest-picker"${hidden && raw(" hidden")}>
  <legend>${legend}</legend>
  ${friends.length > 8 && html`<input type="search" class="guest-filter" placeholder="Find a friend" aria-label="Find a friend">`}
  <div class="guest-options">${friends.map((f) => html`<label><input type="checkbox" name="guest" value="${f.id}"${checked.includes(f.id) && raw(" checked")}><span>${f.name}</span></label>`)}
  ${waiting.map((f) => html`<label class="waiting" title="Their site isn't set up yet"><input type="checkbox" disabled><span>${f.name} <span class="meta">(not set up yet)</span></span></label>`)}</div>
  ${waiting.length > 0 && html`<p class="meta">Greyed out: their sites aren't set up yet, so they can't be chosen. They can once they are.</p>`}
  ${note && html`<p class="meta">${note}</p>`}
  ${extra}
</fieldset>
<script nonce="${nonce()}">
  for (const box of document.querySelectorAll(".guest-filter")) {
    box.addEventListener("input", () => {
      const want = box.value.trim().toLowerCase();
      for (const label of box.parentElement.querySelectorAll(".guest-options label")) label.hidden = !label.textContent.toLowerCase().includes(want);
    });
  }
</script>`;
}

// Like the original templates: a value attribute only when the label differs from it.
export function options(values, selected, label = null) {
  return values.map((v) => (label
    ? html`<option value="${v}" ${v === selected && raw("selected")}>${label(v)}</option>`
    : html`<option ${v === selected && raw("selected")}>${v}</option>`));
}

export function yearSelect(years, year, label = "All years") {
  return html`<select name="year" data-autosubmit data-search="Type a year" aria-label="Year">
  <option value="">${label}</option>
  ${options(years, year)}
</select>`;
}

export const feed = (items, render, empty) =>
  html`<div class="feed">${items.length ? items.map(render) : html`<p class="empty">${empty}</p>`}</div>`;

/**
 * The box for a new post, with photos (compose.js does the work; without it, it does nothing). Every composer signs its
 * posts, so its @ list is of people with an identity. `kind` says whose it is and where the post goes:
 *   "own"     the owner's own, on their own site, top of Posts and Home: for every friend, the owner alone, one of their lists,
 *             or friends picked (`audience`: friendlists.js audienceChoices), always every friend to start with, so a choice
 *             made once is never left on by mistake. `knownLabels`: labels to suggest.
 *   "group"   in a group (`action`: where it goes; `host`: the group's identity; `max`: how many photos it takes; `groupLabels`:
 *             its labels, ticked); `album`: photos for one of its albums (PROTOCOL.md 10.16), as many posts as it takes.
 *   "friend"  to one friend, from their page (`to`: {id, person, name}): a post on the owner's own site for them alone, which
 *             says who it's to (PROTOCOL.md 7.7).
 *   "diary"   in the diary: for nobody but the owner, locked before it's signed (static/diary.js). `knownLabels`: as "own".
 * @param {"own" | "group" | "friend" | "diary"} kind
 * @param {{ placeholder?: string, audience?: any, knownLabels?: string[] | null, action?: string, max?: number | null, host?: string | null,
 *   groupLabels?: string[], album?: string | null, to?: { id: number, person: string, name: string } }} [options]
 */
export function composer(kind, { placeholder = "Write something, or add photos", audience = null, knownLabels = null, action = "", max = null, host = null,
  groupLabels = [], album = null, to = undefined } = {}) {
  const own = kind === "own", group = kind === "group", friend = kind === "friend", diary = kind === "diary";
  // What each kind's form says to compose.js, besides the signing every one does.
  const aims = group ? html` data-host="${host}" data-action="${action}" data-max="${max}"${album && html` data-album="${album}"`}`
    : friend && to ? html` data-to-id="${to.id}" data-to-person="${to.person}" data-mention-only="${JSON.stringify([to.person])}"`
    : diary ? raw(" data-diary data-mention-only=\"[]\"") : "";
  // What's kept, on this device, of a post not yet sent: one draft for each place a post can go.
  const draft = diary ? "" : html` data-draft="post:${group ? action : "here"}${album ? `:${album}` : ""}"`;
  return html`<form class="card composer${friend ? " to-friend" : ""}${diary ? " diary" : ""}" id="composer" data-signs${aims}>
  <textarea name="text"${draft} rows="2" maxlength="5000" placeholder="${placeholder}" aria-label="New post"></textarea>
  ${labelsBox(knownLabels, groupLabels)}
  ${own && friendPicker(audience.friends, { legend: "Who can see this", hidden: true, waiting: audience.waiting ?? [], note: "Only the friends you tick, and you, see this post.",
    extra: html`<label class="save-list"><span>Save them as a list called <span class="meta">(if you like)</span></span>
      <input name="save" maxlength="60" placeholder="Close friends" autocomplete="off"></label>` })}
  ${own && dataScript("audience-choices", audience)}
  <ul class="picked" hidden></ul>
  ${pollMaker()}
  <p class="error" role="alert"></p>
  <div class="actions">
    <label class="chip"${diary && raw(" hidden")}>${icon("photos")}<span>Add photos</span><input type="file" accept="image/*" multiple class="hidden"></label>
    <button type="button" class="chip add-poll"${(diary || album) && raw(" hidden")}>${icon("poll")}<span>Poll</span></button>
    ${(knownLabels || groupLabels.length > 0) && html`<button type="button" class="chip add-labels">${icon("label")}<span>Label</span></button>`}
    ${own && audienceMenu(audience)}
    ${friend && html`<span class="meta to-note">Only ${to?.name} and you will see it</span>`}
    ${diary && html`<span class="meta to-note">🔒 Locked before it leaves this device</span>`}
    <span class="status meta" role="status"></span>
    <button class="post">${friend ? "Send" : diary ? "Save" : "Post"}</button>
  </div>
</form>
<script type="module" src="${asset("/static/compose.js")}" integrity="${integrity("/static/compose.js")}"></script>`;
}

/** The labels part of a composer: out of the way until "Label" is pressed (compose.js). The owner's own are typed, with suggestions; a group's are ticked. */
const labelsBox = (knownLabels, groupLabels) => (knownLabels || groupLabels.length > 0) && html`<div class="labels-box" hidden>
  ${knownLabels && html`<input name="labels" class="labels-input" list="known-labels" maxlength="100" autocomplete="off"
    placeholder="Garden, Recipes" aria-label="Labels">
  <datalist id="known-labels">${knownLabels.map((l) => html`<option value="${l}">`)}</datalist>`}
  ${groupLabels.length > 0 && html`<fieldset class="label-ticks"><legend class="meta">Label it</legend>
    ${groupLabels.map((l) => html`<label class="chip"><input type="checkbox" name="label" value="${l}"> ${l}</label>`)}</fieldset>`}
  </div>`;

/** The poll part of a composer: hidden until "Poll" is pressed (compose.js). */
const pollMaker = () => html`<fieldset class="poll-maker" hidden>
    <legend class="hidden">Poll</legend>
    <ol class="poll-options">
      ${[1, 2].map((n) => html`<li><input name="option" maxlength="${MAX_OPTION}" placeholder="Option ${n}" aria-label="Option ${n}"></li>`)}
    </ol>
    <button type="button" class="chip add-option">Add an option</button>
    <label class="tick"><input type="checkbox" name="multiple"> Let people pick more than one</label>
    <label class="closes"><span>Closes on <span class="meta">(if you like)</span></span><input type="date" name="closes"></label>
    <button type="button" class="chip remove-poll">Remove the poll</button>
  </fieldset>`;

/**
 * Who a post is for, in the owner's own composer: a menu of the site's own (not the browser's, which on a phone is a
 * box of the system's), setting the hidden `audience` (compose.js): every friend, the diary (the owner alone, locked),
 * one of their lists, or friends picked. Friends to start with.
 */
function audienceMenu(audience) {
  const item = (value, name, mark, note = "") => html`<button type="button" role="menuitemradio" data-value="${value}" aria-checked="${value === "friends" ? "true" : "false"}">
    ${icon(mark)}<span class="name">${name}</span>${note && html`<span class="meta">${note}</span>`}</button>`;
  return html`<details class="more audience-menu">
  <summary class="chip" aria-label="Who can see this" title="Who can see this"><span class="mark">${icon("friends")}</span><span class="chosen">Friends</span>${icon("more")}</summary>
  <div class="menu" role="menu" aria-label="Who can see this">
    ${item("friends", "Friends", "friends", "All your friends")}
    ${item("me", "Diary", "diary", "Just for you, locked")}
    ${audience.lists.filter((l) => l.members.length).map((l) => item(`list:${l.id}`, l.name, "connected"))}
    ${audience.friends.length > 0 && item("pick", "Choose friends…", "connected")}
  </div>
</details>
<input type="hidden" name="audience" value="friends" autocomplete="off">`;
}

/**
 * Mute (or, `muted`, Unmute) for `person` (mutes.js), going back to `back`. No asking first: it's undone as easily, and
 * nobody's told.
 */
export const muteButton = ({ person, name, back, muted = false }) => muted
  ? html`<form method="post" action="/_admin/mutes/${person}/unmute" data-stay><input type="hidden" name="back" value="${back}"><button>Unmute ${name}</button></form>`
  : html`<form method="post" action="/_admin/mutes" data-stay><input type="hidden" name="person" value="${person}"><input type="hidden" name="name" value="${name}">
    <input type="hidden" name="back" value="${back}"><button>Mute ${name}</button></form>`;

/**
 * A Block button for `person` (blocks.js) (asks first: ui/confirm.js), going back to `back`. `look`: the button's class. A friend's ends
 * the friendship too.
 */
export const blockButton = ({ person, name, back, friend = false, look = "block" }) => html`<form method="post" action="/_admin/blocks" data-stay
    data-confirm="Block ${name}? ${friend ? "You'll stop being friends. " : ""}You won't see what they write, or hear from them. They won't be told you've blocked them."
    data-confirm-ok="Block"><input type="hidden" name="person" value="${person}"><input type="hidden" name="name" value="${name}">
    <input type="hidden" name="back" value="${back}"><button class="${look}">Block</button></form>`;

// --- likes (likes.js) ------------------------------------------------------------------------------------------------

/**
 * The heart under a friend's or a group's post or photo: filled once the owner here has liked it, and pressed again to
 * take it back. No count: nobody but its writer sees how many. Signed in the browser (ui/sign.js) and sent in place.
 * `action`: where this site passes it on; `host`: the item's host's identity.
 */
export const likeButton = ({ action, item, host, liked, back }) => html`<form method="post" action="${action}" class="like-form" data-inplace
  ${signPlain(liked ? "unlike" : "like", { item, host })}><input type="hidden" name="back" value="${back}">
  <button class="like${liked ? " liked" : ""}" aria-pressed="${liked ? "true" : "false"}" title="${liked ? "You like this. Press again to take it back." : "Like"}">${icon("heart")}<span class="hidden">Like</span></button></form>`;

/** On the owner's own post or photo: how many like it, and who, for them alone (likes.js). Nothing until someone does. */
export const likesFor = (likes) => likes?.count > 0 && html`<details class="likes-count">
  <summary title="Only you see this">${icon("heart")}<span class="n">${likes.count}</span><span class="hidden"> ${likes.count === 1 ? "like" : "likes"}</span></summary>
  <p>${likes.names.join(", ")}</p><p class="meta">Only you see who likes what you post, or how many.</p>
</details>`;

/** A post's labels (public/static/labels.js), each leading to the posts with it there: `base` is that page. */
export const labelChips = (labels, base) => labels?.length > 0 && html`<p class="labels">${labels.map((l) => html`<a class="label" href="${base}?${new URLSearchParams({ label: l })}">${l}</a>`)}</p>`;

/** Above a list filtered by a label: which, and the way back to everything. `all`: the page without the filter. */
export const labelShown = (label, all) => label && html`<p class="label-shown">Labelled <span class="label">${label}</span> <a href="${all}">Show everything</a></p>`;
