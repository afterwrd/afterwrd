// Home's notices: anything that needs the owner, or that they'd want to know, drawn above what they write
// (homeNotices), and the lines about friends' sites below it (friendsNotices). Their data is pages/home.js
// homeNotices'. Views only draw: they read nothing and change nothing.
import { identityChange as identityChangeWords } from "./devices.js";
import { fmtDate } from "./format.js";
import { isId } from "../base/util.js";
import { asset, integrity } from "./assets.js";
import { host } from "../signed/sites.js";
import { html } from "./html.js";
import { askedBecause, introductionCard, siteLine } from "./connections.js";
import { blockButton } from "./parts.js";

/** "a", "a and b", "a, b and c". */
const listed = (items) => (items.length < 2 ? items.join("") : `${items.slice(0, -1).join(", ")} and ${items.at(-1)}`);

/**
 * Everything above Home's composer that needs the owner: raised comments, updates, checks, devices, identity, moves,
 * deletes not taken, friend requests and introductions, and the offers to install the app and turn on notifications.
 * @param {Record<string, any> & { auto?: AutoState, checkGrant?: CheckGrant }} notices
 */
export function homeNotices({ reportsWaiting = 0, newDevices = { devices: [], canConfirm: false }, newNotifying = [], securityFix = null, asking = [], newFriends = [], introductions = [], auto = { on: false }, checkFailure = null, friendChecks = [], checkGrant = {}, recovered = null, lookAfter = null, identityChange = null, moved = null, friendsMoving = [], sent = { waiting: [], forged: [] }, busy = null, pushKey = null }) {
  return html`    ${reportsWaiting > 0 && html`<p class="notice"><a href="/reports">${reportsWaiting === 1 ? "A comment" : `${reportsWaiting} comments`} on your posts</a>
      ${reportsWaiting === 1 ? "has" : "have"} been raised with you by a friend. Have a look when you can.</p>`}
    ${securityFix && html`<p class="notice alert">afterwrd ${securityFix} fixes a security problem, and this site is older.
      <a href="/_admin/update">Update now</a>.</p>`}
    ${(auto.problem || auto.on && (auto.last?.result && auto.last.result !== "done" || auto.waiting?.needsHand)) && html`<p class="notice alert">
      ${auto.waiting?.needsHand ? html`afterwrd ${auto.waiting.version} has to be installed by hand.`
        : auto.problem ? html`An automatic update couldn't run.`
        : auto.last.result === "kept" ? html`afterwrd ${auto.last.version} failed its checks after updating your site's database, so it was kept.`
        : html`afterwrd ${auto.last.version} didn't work on this site, so it was put back as it was.`}
      <a href="/_admin/update#auto">See what happened</a>.</p>`}
    ${checkFailure && html`<form class="notice alert" id="check-failure" method="post" action="/_admin/checks/failure/${checkFailure.id}/away"
      data-region="" data-inplace="remove"><span><strong>${checkFailure.name}'s site checked yours</strong> on
      ${fmtDate(checkFailure.checked_at)} and found something that needs a look: ${checkFailure.problems[0]}
      <a href="/_admin/update#check">See what it found</a>.</span>${checkFailure.lasting && checkFailure.passed
        ? html` <span>Checks since have found your site as released again, so it was put back, but whatever was uploaded may have
        run until then. If it wasn't you, see what it found.</span> <button class="link">Put it away</button>`
        : checkFailure.stale && html` <span>That was afterwrd ${checkFailure.version},
      and your site has been updated since: their site checks it again within a day or so.</span> <button class="link">Put it away</button>`}</form>`}
    ${friendChecks.map((f) => html`<form class="notice alert friend-check" method="post" action="/_admin/checks/found/${f.id}/seen" data-region="" data-inplace="remove">
      ${f.verdict === "needs a look"
        ? html`<span>Your site checked <strong>${f.name}'s site</strong> and found something that needs a look. It's told their
          site too, but it's worth telling ${f.name}.</span>`
        : html`<span><strong>${f.name}'s site</strong> hasn't let yours check it the last ${f.refusals} times it tried. It may just
          be switched off, but it's worth asking ${f.name}.</span>`}
      <a href="/_admin/update#checking">See what it found</a> <button class="link">Put it away</button></form>`)}
    ${checkGrant.problem && html`<p class="notice alert">Your friends' sites can't check yours by themselves any more:
      ${checkGrant.problem} <a href="/_admin/update#check">Let them again</a>.</p>`}
    ${lookAfter && html`<form class="notice" id="look-after" method="post" action="/_admin/checks/remind-later" data-region="" data-inplace="remove">
      ${lookAfter.auto && lookAfter.checks ? html`Your site can look after itself: keep itself up to date, and let friends' sites check
          it's genuine.`
        : lookAfter.auto ? html`Your site can keep itself up to date, so fixes reach it without you doing anything.`
        : html`Your site can let friends' sites check it's genuine now and then, and tell you if anything's wrong.`}
      ${lookAfter.attempts.length > 0 && html`${listed(lookAfter.attempts.map((a) => `${a.name}'s`))}
        ${lookAfter.attempts.length === 1 ? "site has" : "sites have"} already tried to check it.`}
      <a id="look-after-go" href="${lookAfter.auto ? (lookAfter.checks ? "/_cloudflare/auto-start?then=checks" : "/_cloudflare/auto-start") : "/_cloudflare/checks-start"}">Set it up</a>
      <button class="link">Not now</button></form>`}
    ${busy && html`<p class="notice" id="busy-account">Your Cloudflare account has been busy: over half of its free daily
      allowance on ${busy.days} days this week${busy.sources.length > 1 ? html` (${busy.sources.map((s) => `${s.name ?? "your own site"} ${s.share}%`).join(", ")})` : ""}.
      Nothing has stopped, but if it reaches the limit, your site and groups pause until it resets at midnight UTC.
      ${busy.sources.some((s) => s.name) ? "Closing a group you no longer need frees it up." : ""}</p>`}
    ${recovered && html`<form class="notice alert" id="recovered" method="post" action="/_admin/devices/recovered-seen" data-region="" data-inplace="remove">
      You got back into your site on ${fmtDate(recovered)}, without a passkey. Every other device was signed out and its
      passkey removed, so a lost one can't sign in. To use another of your phones or computers again, add it in
      <a href="/_admin">Your devices</a>. Your recovery code, there, lets this device sign for you again, and gives your site
      a new key in case someone else got into your Cloudflare account. <button class="link">Done</button></form>`}
    ${identityChange && html`<p class="notice alert" id="identity-change">Your identity is changing: ${identityChangeWords(identityChange)},
      on ${fmtDate(identityChange.at)}. Not you? <a href="/_admin#identity-change">Cancel it in Your devices</a>.</p>`}
    ${moved && html`<p class="notice alert" id="moved">You've moved to <a href="${moved.to}">${host(moved.to)}</a>. Friends' sites
      find you there now, and this site only says where you've gone. If you haven't yet, <a href="/_admin/export">download
      everything</a> here and bring it in there, from Import. Delete this site once you're settled.</p>`}
    ${sentNotices(sent)}
    ${friendsMoving.map((f) => html`<p class="notice moving">${f.name} ${f.waiting
      ? html`is moving to ${host(f.moving_to)} on ${fmtDate(f.moving_at)}.`
      : html`has moved to ${host(f.moving_to)}.`}</p>`)}
    ${newDevices.devices.length > 0 && html`<form class="notice alert" method="post" action="/_admin/devices/seen" data-region="" data-inplace="remove">
      ${newDevices.devices.length === 1
        ? html`A new device was added to your site on ${fmtDate(newDevices.devices[0].created_at)}.`
        : html`${newDevices.devices.length} new devices were added to your site, on ${listed([...new Set(newDevices.devices.map((d) => fmtDate(d.created_at)))])}.`}
      Not you? <a href="/_admin">Remove ${newDevices.devices.length === 1 ? "it" : "them"} in Your devices</a>.
      ${newDevices.canConfirm
        ? html`<button class="link">${newDevices.devices.length === 1 ? "That was me" : "They were all me"}</button>`
        : html`If it was you, say so from one of your older devices.`}</form>`}
    ${newNotifying.length > 0 && html`<form class="notice alert" method="post" action="/_admin/notifications/seen" data-region="" data-inplace="remove">
      Notifications about events and mentions were turned on for ${newNotifying.length === 1
        ? html`a new device (${newNotifying[0].name}) on ${fmtDate(newNotifying[0].created_at)}`
        : html`${newNotifying.length} new devices, on ${listed([...new Set(newNotifying.map((d) => fmtDate(d.created_at)))])}`}.
      Not you? <a href="/_admin">Turn ${newNotifying.length === 1 ? "it" : "them"} off in Your devices</a>.
      <button class="link">That was me</button></form>`}
    ${asking.map((r) => html`<form class="notice asking" method="post">
      <strong>${r.name}</strong> would like to be friends. ${askedBecause(r)} ${siteLine(r.origin)}
      ${r.invited_as && r.invited_as.toLowerCase() !== r.name.toLowerCase() && html`<strong class="warn">That's not the name you invited (${r.invited_as}).</strong>`}
      <span class="row"><button class="chip primary" formaction="/_admin/connections/${r.id}/approve?back=home">Approve</button>
        <button class="chip" formaction="/_admin/connections/${r.id}/decline?back=home" data-confirm="Decline? Their site will be told no." data-confirm-ok="Decline">Decline</button></span>
    </form>${r.identity && blockButton({ person: r.identity, name: r.name, back: "/", look: "link" })}`)}
    ${newFriends.map((c) => html`<div class="notice new-friend" data-region="">
      <span>You and <a href="/friend/${c.id}/posts"><strong>${c.name}</strong></a> are friends now: they used your invite.</span>
      ${siteLine(c.origin)}
      <span class="row actions-row"><form method="post" action="/_admin/connections/${c.id}/seen" data-inplace="remove"><button class="chip primary">OK</button></form>
        <form method="post" action="/_admin/connections/${c.id}/disconnect" data-confirm="Remove ${c.name}? If you invited someone else, they'll need a new invite: this one's been used."
          data-confirm-ok="Remove"><button class="chip danger">Not them? Remove</button></form></span></div>`)}
    ${introductions.map((i) => introductionCard(i, "/", "div"))}
    <div class="notice install-note" id="install-note" hidden>
      <span><strong>Put afterwrd on your home screen.</strong> It opens like an app, in one tap, and can tell you when a
        friend invites you to an event.</span>
      <span class="row actions-row"><button class="chip primary" data-install hidden>Install</button>
        <a class="chip primary" href="/app" data-install-how>Show me how</a>
        <button class="chip" data-install-later>Not now</button></span>
    </div>
    ${pushKey && html`<div class="notice notify-offer" id="notify" data-key="${pushKey}" data-offer hidden>
      <span><strong>Get a notification when a friend invites you to an event, or someone mentions you?</strong> Nothing
        else: never for other posts or comments.</span>
      <span class="row actions-row"><button class="chip primary" data-do="on">Turn on</button>
        <button class="chip" data-do="later">Not now</button></span>
      <span class="notify-said" role="status"></span>
    </div>
    <script src="${asset("/static/notifications.js")}" integrity="${integrity("/static/notifications.js")}" type="module"></script>`}
`;
}

/** Below the composer: friends' sites that haven't answered lately, and friends the owner is waiting on to approve them. */
export function friendsNotices({ unreachable, waiting, statusAway }) {
  return html`    ${friendsStatus(unreachable, statusAway)}
    ${waiting.map((c) => html`<p class="notice">Waiting for ${c.name} to approve you as a friend.</p>`)}
`;
}

/**
 * One quiet line for friends' sites that haven't answered lately, leading to Friends (where each says so on its own),
 * with "Put it away". Away stays away until who's in it changes (`away`: the list as
 * it was then, "m12,m15", kept by POST /_admin/notices/friends-away).
 */
function friendsStatus(unreachable, away) {
  const fp = unreachable.map((c) => `m${c.id}`).sort().join(",");
  if (!fp || fp === away) return "";
  const whose = (list) => (list.length > 2 ? `${list.length} friends'` : list.map((c) => `${c.name}'s`).join(" and "));
  const sites = (list) => (list.length === 1 ? "site" : "sites");
  const said = `Couldn't reach ${whose(unreachable)} ${sites(unreachable)} lately`;
  return html`<form class="notice quiet friends-status" method="post" action="/_admin/notices/friends-away" data-region="" data-inplace="remove">
    <input type="hidden" name="fp" value="${fp}">
    <span>${said.charAt(0).toUpperCase() + said.slice(1)}, so some of their posts may be missing. <a href="/friend">Friends</a></span>
    <button class="link">Put it away</button></form>`;
}

/** Where one of the owner's records went (sentchecks.js sentTrouble): a friend's post or photo, or a group. */
function sentWhere(r) {
  const item = String(r.target ?? r.item ?? "").split("/")[0].split("?")[0];
  if (r.connection_id) return html`<a href="/friend/${r.connection_id}/posts/${item}">${r.friend}'s post</a>`;
  if (r.group_id && isId(item) && r.kind !== "leave") return html`<a href="/groups/${r.group_id}/posts/${item}">a post in ${r.group_name}</a>`;
  return r.group_id ? html`<a href="/groups/${r.group_id}">${r.group_name}</a>` : html`a site you're no longer connected with`;
}

/**
 * Deletes and leaves a friend's site or group hasn't taken (sent again in the background until they are), and anything
 * signed as the owner that their site never sent (sentchecks.js).
 */
function sentNotices({ waiting = [], forged = [] } = {}) {
  return html`${waiting.map((r) => html`<form class="notice alert" method="post" action="/_admin/sent/stop" data-region="" data-inplace="remove">
      <input type="hidden" name="fp" value="${r.fp}">
      ${r.kind === "leave"
        ? html`${r.group_name ?? "A group"} hasn't taken your leaving yet, from ${fmtDate(r.created_at)}.`
        : html`${r.friend ? html`${r.friend}'s site` : r.group_name ?? "A site"} hasn't taken your delete on ${sentWhere(r)} yet, from ${fmtDate(r.created_at)}.`}
      ${r.next_at ? "Your site will keep asking." : "Your site has stopped asking: delete it again, or ask them."}
      <button class="link">Stop asking</button></form>`)}
    ${forged.map((r) => html`<form class="notice alert" method="post" action="/_admin/notices/dismiss" data-region="" data-inplace="remove">
      <input type="hidden" name="id" value="${r.id}">
      Something signed as you appeared on ${sentWhere(r)}, and your site didn't send it. Someone may have one of your keys:
      look at <a href="/_admin">Your devices</a>, and remove any you don't know. <button class="link">Got it</button></form>`)}`;
}
