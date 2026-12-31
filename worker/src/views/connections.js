// Adding and introducing friends (connect.js): Add a friend, an invite opened, and introductions.
import { asset, integrity } from "./assets.js";
import { host } from "../signed/sites.js";
import { html, raw } from "./html.js";
import { ownerPage } from "./layout.js";

/** The page around each of these: `body` is html, and `script` the page's own script, if it has one (public/static/pages/). */
const shell = (me, title, body, script = null) => ownerPage({ title, current: "connections", me, mainClass: "connections" }, body,
  html`${script && html`<script type="module" src="${asset(script)}" integrity="${integrity(script)}"></script>`}`);
const ADD_FRIEND = "/static/pages/addfriend.js";

/**
 * Why someone's asking to be friends: a group they're both in, a friend in common (they asked through them), a
 * friend's introduction, or an invite the owner made.
 */
export function askedBecause(r) {
  if (r.via_kind === "group") return html`They're in <strong>${r.via_name}</strong> with you.`;
  if (r.via_kind === "friend") return html`You're both friends with <strong>${r.via_name}</strong>.`;
  if (r.via_kind === "introduction") return html`Introduced by <strong>${r.via_name}</strong>.`;
  return r.invited_as ? html`Used the invite you made for <strong>${r.invited_as}</strong>.` : "Used a friend link you made.";
}

/** Where someone's site is, under their name: small, but always there, as anyone can call themselves anything. */
export const siteLine = (origin) => html`<span class="meta site-line">${host(origin)}</span>`;

/** A friend introducing the owner to someone, with a way to ask them (or not), landing back on `back`. */
export function introductionCard(i, back, tag = "li") {
  return html`<${raw(tag === "li" ? "li" : "div")} class="${tag === "li" ? "card" : "notice introduction"}">
    <span><strong>${i.by_name}</strong> thinks you'd like to know <strong>${i.name}</strong>${i.note ? html`: “${i.note}”` : "."}</span>
    ${siteLine(i.origin)}
    <form method="post" class="row actions-row">
      <input type="hidden" name="origin" value="${i.origin}"><input type="hidden" name="introduction" value="1">
      <input type="hidden" name="name" value="${i.name}"><input type="hidden" name="back" value="${back}">
      <button class="chip primary" formaction="/_admin/connections/ask">Be friends</button>
      <button class="chip" formaction="/_admin/connections/introductions/${i.id}/dismiss${back === "/" ? "?back=home" : ""}">Not now</button>
    </form>
  </${raw(tag === "li" ? "li" : "div")}>`;
}

/** An invite to send, once one's been made (public/static/invite/send.js fills it in). `more`: what else its row of buttons has. */
export const invitePanel = ({ heading, words, more = null }) => html`<section class="card invite-panel" id="invite" hidden>
  <h2>${heading}</h2>
  <p class="meta">${words}</p>
  <textarea id="invite-message" readonly rows="2" aria-label="The invite, to send"></textarea>
  <div class="row"><button type="button" class="chip primary" id="invite-share" hidden>Share…</button>
    <button type="button" class="chip" id="invite-copy">Copy</button>${more}</div>
  <div class="in-person"><div id="invite-qr"></div>
    <p class="meta"><strong>With them now?</strong> They can point their phone's camera at this. Or, on their own site, they
    can type this into <strong>Add a friend</strong>: <strong id="invite-code"></strong></p></div>
</section>`;

export function connectionsPage({ me = null }) {
  return shell(me, "Add a friend", html`
<p class="crumbs"><a href="/friend">Friends</a> /</p>
<h1>Add a friend</h1>
<p>Send someone an invite. If they're new to afterwrd, it shows them how to get their own site first.</p>
<div class="actions-row"><button class="chip primary" id="make">Invite a friend</button></div>
<p id="error" role="alert"></p>
${invitePanel({ heading: "Your invite", words: "It's for one person: it works once, and lasts a week. You're friends as soon as they use it." })}

<h2>Got an invite?</h2>
<form class="filters" id="paste" action="/_admin/connections/new" method="get">
  <input type="search" name="link" placeholder="Paste it here, or type the code" required autocomplete="off" autocapitalize="none" spellcheck="false" aria-label="An invite from a friend">
  <button type="button" class="chip" id="paste-clip" hidden>Paste</button>
  <button>Next</button>
</form>
<p class="meta">Or ask a friend to introduce you to someone.</p>`, ADD_FRIEND);
}

/** An invite, opened: `name` is "" when all that's known is where it's from. */
export function confirmPage({ name, origin, me = null }) {
  return shell(me, "Be friends", html`
<p class="crumbs"><a href="/_admin/connections">Add a friend</a> /</p>
<h1>Be friends with ${name || host(origin)}?</h1>
${name && html`<p>${siteLine(origin)}</p>`}
<p>You'll see each other's posts and photos, and can comment on them. Either of you can stop at any time.</p>
<p id="error" role="alert"></p>
<div class="actions-row">
  <button class="chip primary" id="go">Be friends</button>
  <a class="chip" href="/">Not now</a>
</div>`, ADD_FRIEND);
}

export function introducePage({ friend, others, maxNote, me = null }) {
  return shell(me, "Introduce", html`
<p class="crumbs"><a href="/friend">Friends</a> /</p>
<h1>Introduce ${friend.name}</h1>
${others.length ? html`<p class="meta">Choose a friend who'd like to know ${friend.name}. Both of them are told who you
introduced them to, and that it was you, and either can then ask the other to be friends. Nobody else is told anything.</p>
<form class="stack" method="post">
  <label>Introduce them to <select name="to" required data-search="Type a friend's name" aria-label="The friend to introduce them to">${others.map((c) => html`<option value="${c.id}">${c.name}</option>`)}</select></label>
  <textarea name="note" rows="2" maxlength="${maxNote}" placeholder="Why they'd get on (optional)" aria-label="A note for both of them"></textarea>
  <div class="actions-row"><button class="chip primary" id="introduce">Introduce them</button><a class="chip" href="/friend">Not now</a></div>
</form>` : html`<p>You'll need at least one other friend on afterwrd to introduce ${friend.name} to.</p>`}`);
}

export function togetherPage({ friends, max, maxNote, me = null }) {
  return shell(me, "Introduce friends to each other", html`
<p class="crumbs"><a href="/friend">Friends</a> /</p>
<h1>Introduce friends to each other</h1>
${friends.length < 2 ? html`<p>You'll need at least two friends on afterwrd who've approved you too.</p>` : html`<p class="meta">Choose friends who'd like to know each other: a
book club, a family, old school friends. Each of them is told about all the others, and that it was you; any of them can
then ask another to be friends. Nobody else is told anything, and nothing is kept: it's like introducing each pair.</p>
<form class="stack" id="together" data-max="${max}">
  <input type="search" id="together-filter" placeholder="Type a name to find them" aria-label="Find a friend" autocomplete="off">
  <fieldset class="together-list"><legend class="hidden">Friends</legend>
    ${friends.map((c) => html`<label class="together-friend"><input type="checkbox" name="friend" value="${c.id}" data-name="${c.name}"> ${c.name}</label>`)}
  </fieldset>
  <p class="meta" id="together-count">Choose at least two, and up to ${max}.</p>
  <textarea name="note" rows="2" maxlength="${maxNote}" placeholder="Why they'd get on (optional): everyone sees this" aria-label="A note for all of them"></textarea>
  <div class="actions-row"><button class="chip primary" id="together-go" disabled>Introduce them to each other</button><a class="chip" href="/friend">Not now</a></div>
</form>
<ol class="together-log" id="together-log"></ol>
<p id="error" role="alert"></p>`}`, friends.length < 2 ? null : "/static/pages/introduce.js");
}

export function introducedPage({ friend, other, trouble, me = null }) {
  const both = `${friend.name} and ${other.name}`;
  return shell(me, "Introduce", html`
<p class="crumbs"><a href="/friend">Friends</a> /</p>
<h1>${trouble.length === 2 ? "Couldn't introduce them" : `Introduced ${both}`}</h1>
${trouble.length > 0 && html`<p>Couldn't reach ${trouble.join("; ")}.</p>`}
<p class="meta">${trouble.length === 2 ? "Try again later." : trouble.length
  ? "The other one has been told, and can ask to be friends."
  : "Each has been told about the other. It's up to them now."}</p>
<p><a class="chip" href="/friend">Back to Friends</a></p>`);
}

export function connectionsMessage({ message, me = null, title = "Couldn't connect" }) {
  return shell(me, title === "Couldn't connect" ? "Connect" : title, html`
<p class="crumbs"><a href="/_admin/connections">Add a friend</a> /</p>
<h1>${title}</h1>
<p>${message}</p>`);
}
