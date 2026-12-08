// Notifications (routes in archive/routes.js): comments and mentions on posts, friends' invitations and changes to events,
// reports and what became of them, and a mention or record another site doesn't bear out. Every notice is one `notice()`
// (the article, its New badge and its time) around the sentence; a kind says only what it says. Views only draw: they
// read nothing and change nothing.
import { fmtAgo, fmtDatetime } from "./format.js";
import { html, raw } from "./html.js";
import { page } from "./layout.js";
import { feed, pager } from "./parts.js";

/**
 * One notice: `what` is its sentence (who did what, and to which), `alert` a worrying one, and `text` whether the
 * comment or note it carries goes below it.
 */
function notice(c, what, { alert = false, text = true } = {}) {
  return html`<article class="card activity${alert ? " alert" : ""}${c.isNew ? " new" : ""}">
  <div class="body">
    <header>
      <span class="what">${what}</span>
      ${c.isNew && raw('<span class="badge badge-new">New</span>')}
      <time title="${fmtDatetime(c.created_at)}">${fmtAgo(c.created_at)}</time>
    </header>${text && html`
    ${c.text && html`<div class="text">${c.text}</div>`}`}
  </div>
</article>`;
}

export function activityPage(ctx, { items, paging }) {
  return page(ctx, "Notifications", html`
<h1>Notifications</h1>
<p class="meta">Comments on your posts and photos, on friends' posts and photos you've commented on too, and on
posts in groups that you wrote or commented on; when someone mentions you; friends' invitations; and changes to events
you're invited or going to.</p>
${feed(items, (c) => (c.source === "group" ? groupActivityItem(c) : noticeItem(c)), "Nothing yet. Comments on your posts and photos will show here.")}
${(paging.page > 1 || paging.hasNext) && pager(ctx, paging)}`);
}

/**
 * Something raised with whoever runs a space (reports.js): "report", to them (a group's admins); "reported", to whoever
 * raised it, saying what became of it, or, if nobody's looked, where else to turn.
 */
function reportItem(c, href, label) {
  // (Notices from before Help said "Getting help".)
  const late = c.kind === "reported" && /Staying safe|Getting help/.test(String(c.text ?? ""));
  return notice(c, html`<strong>${c.friend}</strong>: ${c.text} <a href="${late ? "/help#safe" : href}">${late ? "Staying safe" : label}</a>`, { text: false });
}

/**
 * A comment or mention on a signed post (afterwrd 2: notes.js notices): on a friend's post the owner's in, or on their
 * own ("own"). `target` is the post, or <post>/photos/<n> for one of its photos.
 */
function noticeItem(c) {
  if (c.kind === "reported") return reportItem(c, `/friend/${c.connection_id}/posts/${c.target}`, "The post");
  // A friend's invitation to their event, or a change to it.
  if (["invite", "changed", "cancelled"].includes(c.kind)) return friendEventItem(c);
  if (c.kind === "wrote") return friendWroteItem(c);
  if (c.kind === "removed" || c.kind === "missing") return sentItem(c, `/friend/${c.connection_id}/posts/${c.target}`);
  if (c.kind === "hidden") return hiddenItem(c);
  const own = c.source === "own";
  const isPhoto = c.target.includes("/photos/");
  const href = own ? `/posts/${c.target.split("/")[0]}` : `/friend/${c.connection_id}/posts/${c.target}`;
  const thing = isPhoto ? "photo" : "post";
  const where = own ? html`your <a href="${href}">${thing}</a>` : c.name === c.friend ? html`their <a href="${href}">${thing}</a>`
    : html`${c.friend}'s <a href="${href}">${thing}</a>`;
  const what = c.kind === "mention" ? html`mentioned you on ${where}` : own ? html`commented on ${where}`
    : c.name === c.friend ? html`replied on ${where}` : html`also commented on ${where}`;
  return notice(c, html`<strong>${c.name}</strong> ${what}`);
}

/**
 * A comment that mentions the owner, which its writer's site says the friend's site took (a mention receipt:
 * receipts.js), but which that site doesn't show the owner where it said: it may be showing them a different
 * conversation from the one the writer saw.
 */
function hiddenItem(c) {
  const href = `/friend/${c.connection_id}/posts/${c.target}`;
  return notice(c, html`<strong>${c.friend}'s site</strong> isn't showing you a comment by ${c.name} that mentions you, on
        <a href="${href}">${c.friend}'s post</a>. ${c.name}'s site says ${c.friend}'s took it, so you may be shown a different
        conversation from the one ${c.name} saw. It's worth asking ${c.friend}.`, { alert: true, text: false });
}

/** A friend writing to the owner, from the owner's page on their site (a post for the owner alone). */
function friendWroteItem(c) {
  return notice(c, html`<strong>${c.name}</strong> <a href="/friend/${c.connection_id}/posts/${c.target}">wrote to you</a>`);
}

/** A friend's invitation to their event, or a change to it. */
function friendEventItem(c) {
  const href = `/friend/${c.connection_id}/posts/${c.target}`;
  const what = c.kind === "invite" ? html`invited you to <a href="${href}">an event</a>`
    : c.kind === "changed" ? html`changed <a href="${href}">an event you're invited to</a>`
    : html`called off <a href="${href}">an event you were invited to</a>`;
  return notice(c, html`<strong>${c.friend}</strong> ${what}`);
}

/** A comment in a group on a post the owner wrote or commented on, or a change to an event they're going to. */
function groupActivityItem(c) {
  if (c.kind === "report") return reportItem(c, `/groups/${c.connection_id}/reports`, "Have a look");
  if (c.kind === "reported") return reportItem(c, `/groups/${c.connection_id}/posts/${c.target}`, "The post");
  const href = c.kind === "closed" ? `/groups/${c.connection_id}` : `/groups/${c.connection_id}/posts/${c.target}${c.date ? `?date=${encodeURIComponent(c.date)}` : ""}`;
  if (c.kind === "removed" || c.kind === "missing") return sentItem(c, href);
  // A mention receipt the group's site doesn't bear out (receipts.js, step 6c).
  if (c.kind === "hidden") {
    return notice(c, html`<strong>${c.friend}'s site</strong> isn't showing you a comment by ${c.name} that mentions you, on
        <a href="${href}">a post</a>. ${c.name}'s site says the group's took it, so you may be shown a different conversation from
        the one ${c.name} saw. It's worth asking whoever runs the group.`, { alert: true, text: false });
  }
  // Its owner closed the group (step 6e): it goes 30 days after.
  if (c.kind === "closed") {
    return notice(c, html`<strong>${c.name}</strong> closed <a href="${href}">${c.friend}</a>. You can read it, and delete what you
        wrote there, for 30 days.`, { text: false });
  }
  const what = c.kind === "changed" ? html`changed <a href="${href}">an event you're going to</a>`
    : c.kind === "cancelled" && c.date ? html`called off <a href="${href}">one date of an event you're going to</a>`
    : c.kind === "cancelled" ? html`called off <a href="${href}">an event you were going to</a>`
    : c.kind === "mention" ? html`mentioned you in <a href="${href}">a post</a>`
    : c.kind === "here" ? html`wrote to everyone (@here) in <a href="${href}">a post</a>`
    : c.own_post ? html`commented on <a href="${href}">your post</a>` : html`also commented on <a href="${href}">a post</a>`;
  return notice(c, html`<strong>${c.name}</strong> ${what} in <a href="/groups/${c.connection_id}">${c.friend}</a>`);
}

/** What a record of the owner's is called in a notice about it (sentchecks.js `about`). */
const SENT_WORDS = { comment: "comment", item: "post", post: "post", vote: "vote", answer: "answer", edit: "change to a comment", change: "change" };

/**
 * One of the owner's own records on a friend's post or in a group, removed by its host or an admin, or gone with
 * nothing signed saying why (sentchecks.js: a check, or a thread opened). `c.name`: who removed it.
 */
function sentItem(c, href) {
  const thing = c.target.includes("/photos/") && c.about === "post" ? "photo" : SENT_WORDS[c.about] ?? "comment";
  const where = c.source === "group" ? html`in <a href="${href}">${c.friend}</a>` : html`on <a href="${href}">${c.friend}'s post</a>`;
  const what = c.kind === "removed"
    ? html`<strong>${c.name ?? "Someone"}</strong> removed your ${thing} ${where}.`
    : html`Your ${thing} ${where} is missing: ${c.source === "group" ? "the group's" : html`${c.friend}'s`} site left it out, with nothing
      signed saying why. It's worth asking ${c.source === "group" ? "whoever runs the group" : c.friend}.`;
  return notice(c, html`${what}`, { alert: c.kind === "missing" });
}
