// How a friend's check of a site is shown (checks.js does the checking): the result, everything from Cloudflare
// escaped, when the site was last checked, and the Update page's card for friends' checks.
import { when } from "../update/checks.js";
import { shortDay as day } from "./format.js";
import { html } from "./html.js";

/**
 * What a check found, as HTML (everything from Cloudflare escaped). `whose`: "yours" for the person checked, else "theirs".
 * @param {CheckResult} r @param {"yours" | "theirs"} [whose] @param {{ name: string, host: string } | null} [by]
 */
export function resultHtml(r, whose = "theirs", by = null) {
  const site = r.site ? new URL(r.site).host : "";
  const your = whose === "yours" ? "your" : "their";
  const Your = whose === "yours" ? "Your" : "Their";
  // Which site was checked, and by whom, first: with one person playing both parts it's easy to lose track.
  const lines = [html`<p class="check-who">Site checked: <b>${site}</b>${r.account && html` <span class="meta">(Worker ${r.script ?? ""}, Cloudflare account ending ${r.account})</span>`}${
    by && html`<br>Checked by: <b>${by.name}'s site</b> <span class="meta">(${by.host})</span>`}</p>`];
  const say = (good, words) => lines.push(html`<p class="check-${good ? "good" : "bad"}">${good ? "✓" : "✗"} ${words}</p>`);
  if (r.problem === "missing") say(false, html`No Worker called <b>${r.script}</b> in the Cloudflare account that was allowed. Was it the account ${site} is in?`);
  else if (r.problem === "several") say(false, html`More than one account that was allowed has a Worker called <b>${r.script}</b>. Check again, allowing only the account ${site} is in.`);
  else if (r.problem === "unreadable") say(false, html`Cloudflare wouldn't hand over the code of <b>${r.script}</b>.`);
  else {
    if (r.code === "matches") say(true, html`${Your} site is running exactly <b>afterwrd ${r.version}</b>, every file the same as the published release.`);
    else if (r.code === "different") {
      say(false, html`${Your} site's code is <b>not</b> the published afterwrd ${r.version}. Don't use it yet: see <a href="/help#checks">what to do</a>.`);
      lines.push(html`<ul class="check-files">${(r.files ?? []).map((f) => html`<li>${f.name}: ${f.why}</li>`)}</ul>`);
    } else if (r.code === "no-release") say(false, `It says it's afterwrd ${r.version}, but there's no such release.`);
    else if (r.code === "release-unavailable") say(false, `Couldn't download afterwrd ${r.version} from GitHub to compare with. Check again later.`);
    else say(false, "This Worker doesn't look like afterwrd: its version couldn't be read.");
    for (const p of r.problems ?? []) say(false, p);
    // Another Worker in the account that Cloudflare didn't hand over: not a finding the first time (it looks again
    // soon), only when the check before couldn't read one either (friendchecks.js verdictOf).
    if (r.unread?.length) {
      say(false, r.unreadAgain ? `Twice running, Cloudflare didn't hand over another Worker in ${your} account (${r.unread.join(", ")}), so it couldn't make sure that Worker isn't connected to ${your} site's database.`
        : `Cloudflare didn't hand over another Worker in ${your} account (${r.unread.join(", ")}), so it couldn't make sure that Worker isn't connected to ${your} site's database. It'll look again soon.`);
    }
    if (!(r.problems ?? []).length && !r.unread?.length && r.code === "matches") say(true, "It's connected to exactly what afterwrd uses, and hands out its files only through its code.");
    const v = r.versions;
    if (v && !v.none) {
      const since = v.from ? ` since ${when(v.from)}` : "";
      const which = (list) => list.map((u) => `version ${String(u.number ?? "?")}, ${when(u.at)}`).join("; ");
      const code = (v.unknown ?? []).filter((u) => !u.files && !u.wired);
      const files = (v.unknown ?? []).filter((u) => u.files);
      const wired = (v.unknown ?? []).filter((u) => u.wired);
      // Plain words (escaped as they're drawn), with what came from Cloudflare (the versions' numbers and dates) in them.
      if (code.length) {
        say(false, `${code.length === 1 ? "One version" : `${code.length} versions`} of ${your} site's code uploaded or made live${since} ${code.length === 1 ? "wasn't" : "weren't"}
          a signed afterwrd release (${which(code)}). Something other than afterwrd changed ${your} site's code, even if only for a while.`);
      }
      if (files.length) {
        say(false, `${files.length === 1 ? "One version" : `${files.length} versions`} of ${your} site uploaded or made live${since} let Cloudflare send
          ${your} site's files without its code checking them first (${which(files)}). afterwrd never sets it up that way: something
          other than afterwrd changed it, even if only for a while.`);
      }
      if (wired.length) {
        say(false, `${wired.length === 1 ? "One version" : `${wired.length} versions`} of ${your} site uploaded or made live${since} wired the
          site's storage to another Worker, which would see everything it keeps (${which(wired)}). afterwrd never does that: something
          other than afterwrd changed it, even if only for a while.`);
      }
      if (code.length || files.length || wired.length) { /* said */ } else if (v.more) say(false, `There were more uploads to ${your} site's code${since} than one check looks at.`);
      else say(true, `Every version of ${your} site's code uploaded or made live${since} was a signed afterwrd release (${v.checked} ${v.checked === 1 ? "version" : "versions"}).`);
    }
    if (r.newer) lines.push(html`<p class="meta">afterwrd ${r.newer} is out: worth updating.</p>`);
  }
  const changed = fingerprintsChanged(r);
  if (changed) lines.push(html`<p class="meta fingerprints-changed">${changed}</p>`);
  lines.push(html`<p class="meta">Checked by itself ${when(r.checkedAt)}, read-only, with a one-hour pass ${your} site handed over.</p>`);
  return html`${lines.map((line, i) => html`${i > 0 && "\n"}${line}`)}`;
}

/** "Last checked by Sam Taylor's site on 9 Nov 2026 (afterwrd <version>)." or "You last checked it yourself on …". */
export function checkedWords(last) {
  const day = new Date(last.checked_at * 1000).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "Europe/London" });
  return last.name === null
    ? `You last checked it yourself, on ${day}.`
    : `Last checked by ${last.name}'s site on ${day}${last.version ? ` (afterwrd ${last.version})` : ""}.`;
}

/**
 * Friends' sites checking this one by themselves (friendchecks.js): that they do, or the offer to let them, and what a
 * check found. Everything else, done by hand or rarely, is folded away below it (the Update page's card, friendChecksCard).
 */
function checksPart(grant, failure, attempts = []) {
  const found = failure && html`<div class="notice alert" id="check-failure"><p><b>${failure.name}'s site checked yours</b> on
    ${day(failure.checked_at)}${failure.version && ` (afterwrd ${failure.version})`} and found something that needs a look:</p>
    <ul>${failure.problems.map((p) => html`<li>${p}</li>`)}</ul>
    ${failure.lasting && failure.passed && html`<p id="check-failure-since">Checks since have found your site's code as released
    again, so it was put back, but whatever was uploaded may have run until then: it may have read or changed what your site
    keeps. This stays until you put it away.</p>`}
    ${failure.stale && !(failure.lasting && failure.passed) && html`<p id="check-failure-stale">That was afterwrd ${failure.version}, and your
    site has been updated since: their site checks it again within a day or so.</p>`}
    ${(failure.stale || (failure.lasting && failure.passed)) && html`<form method="post" action="/_admin/checks/failure/${failure.id}/away?back=update">
    <button class="link">Put it away</button></form>`}
    <p class="meta">If you didn't change anything in Cloudflare yourself, ask ${failure.name} about it, and see
    <a href="/help#checks">what to do</a>.</p>
    <p><a class="chip" href="https://install.afterwrd.app/repair">Put your site back as released</a></p>
    <p class="meta">That's done on install.afterwrd.app, not here: a site whose code has changed can't be trusted to put itself
    right. Your posts, photos, friends and settings stay as they are. Then give your site a new key, in
    <a href="/_admin#site-key">Your devices</a>: whoever changed it may have kept a copy of the one it has.</p></div>`;
  if (grant.on) return html`${found}<p id="checks-on">Your friends' sites check yours by themselves now and then, and tell you if anything's wrong.</p>`;
  const names = attempts.map((a) => `${a.name}'s`);
  const tried = attempts.length > 0 && html`<p class="notice" id="check-attempts">${names.length < 2 ? names.join("") : `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`}
    ${attempts.length === 1 ? "site has" : "sites have"} tried to check yours lately (most recently on ${day(attempts[0].at)}), but it isn't
    allowed yet.</p>`;
  return html`${found}<div id="checks-off">${grant.problem && html`<p class="notice alert">Friends' sites can't check yours by themselves any more: ${grant.problem}</p>`}${tried}
  <p><b>Let your friends' sites check yours by themselves.</b> Now and then, a friend's afterwrd site checks yours is the
  genuine afterwrd, and tells you if anything's wrong. It can only look, never change anything. Until you do, nobody can
  check your site. Cloudflare will ask you to <b>Allow</b> it: leave <b>Background Access</b> ticked.</p>
  <details class="other"><summary>What exactly does it allow?</summary>
    <p class="meta">Lasting access to read the code of every Worker in your Cloudflare account, and nothing else. Your
    site gives a friend's site that asks a one-hour, read-only pass from it.
    <a href="https://afterwrd.app/how-it-works/#checks" target="_blank" rel="noopener">More about checks</a></p></details>
  <p><a class="button" href="/_cloudflare/checks-start">Let friends check it</a></p></div>`;
}

/** Stopping friends' sites checking this one, once they do (folded away). */
function letOffPart(grant) {
  return grant.on ? html`<p class="meta" id="let-off">Each check is read-only: your site hands a friend's site a pass to read its code
  for an hour.</p>
  <form method="post" action="/_admin/checks/let-off" class="meta"><button class="link">Stop letting them</button>, and then,
    to be sure, remove afterwrd in Cloudflare too: My Profile → Access Management → Connected Applications.</form>` : null;
}

/** This site's checks of its friends' sites (friendchecks.js), folded away. */
/**
 * What to say when a check worked a release's fingerprint out again and found Cloudflare now gives it differently from
 * when it was signed (friendchecks.js), or null. Not a problem: it's how a check copes with Cloudflare's changes.
 */
/** @param {CheckResult} r */
function fingerprintsChanged(r) {
  const changed = Array.isArray(r?.fingerprintsChanged) ? r.fingerprintsChanged.filter((v) => /^\d{1,4}\.\d{1,4}\.\d{1,4}$/.test(String(v))) : [];
  return changed.length ? `Cloudflare now works out the fingerprint of afterwrd ${changed.join(" and ")} differently from when it was signed,`
    + " so your site worked it out again, in your own Cloudflare account." : null;
}

/** @param {AutoState} auto @param {boolean} checking @param {FriendCheck[]} results */
function checkingPart(auto, checking, results) {
  const verdictWords = { "all good": "all good", "needs a look": "found something that needs a look", "couldn't check": "couldn't check it",
    "not finished": "all good so far, with more of its updates to look at next time" };
  const list = results.length > 0 && html`<ul class="friend-checks">${results.map((r) => html`<li id="friend-check-${r.id}">
    <b>${r.name}</b>, ${day(r.checked_at)}: ${r.verdict === "not finished" && r.result?.unread?.length
      ? "all good so far, but Cloudflare didn't hand over everything it looks at, so it'll look again soon" : verdictWords[r.verdict] ?? r.verdict}${r.verdict === "couldn't check" && r.result?.why
      && html` <span class="meta">(${r.result.why})</span>`}${r.verdict !== "needs a look" && fingerprintsChanged(r.result)
      && html` <span class="meta fingerprints-changed">${fingerprintsChanged(r.result)}</span>`}
    ${r.verdict === "needs a look" && html`<details${!r.seen_at && html` open`}><summary class="meta">What it found</summary>${resultHtml(r.result, "theirs")}
      ${!r.seen_at && html`<form method="post" action="/_admin/checks/found/${r.id}/seen?back=update"><button class="link">Put it away</button></form>`}</details>`}
  </li>`)}</ul>`;
  const how = !auto.on ? html`<p class="meta">Your site checks your friends' sites by itself while automatic updates are on (above).</p>`
    : checking ? html`<p class="meta">A few times a week, your site checks one of your friends' sites by itself, if they let it: that it's
      exactly the published afterwrd, and that nothing else has been put in its place since the last check.</p>
      <form method="post" action="/_admin/checks/checking-off" class="meta"><button class="link">Stop checking friends' sites</button></form>`
    : html`<p class="meta">Your site doesn't check your friends' sites by itself.</p>
      <form method="post" action="/_admin/checks/checking-on" class="meta"><button class="link">Check them again</button></form>`;
  return html`<div id="checking">
  <h3>Checking your friends' sites</h3>
  ${list}${how}
</div>`;
}

/**
 * The Update page's "Friends' checks" card (views/update.js): when this site was last checked, whether friends' sites may
 * check it, what a check found, and, folded away, the rest. `grant` is checkGrant, `results` the checks this site made.
 */
export function friendChecksCard({ checked, grant, failure, attempts, auto, checking, results }) {
  return html`<section class="card" id="check">
  <h2>Friends' checks</h2>
  <p id="last-checked">${checked ? checkedWords(checked) : "Your site hasn't been checked yet."}</p>
  ${checksPart(grant, failure, attempts)}
  <details class="other" id="checks-more"${results.some((r) => r.verdict === "needs a look" && !r.seen_at) && html` open`}>
  <summary>More about checks</summary>
  ${letOffPart(grant)}
  ${checkingPart(auto, checking, results)}
  <form method="post" action="/_admin/checks/myself?back=update" class="meta">You can also <a href="https://afterwrd.app/check/">check
    it yourself</a> in Cloudflare's dashboard, and then <button class="link">say you've checked it</button>.</form>
  </details>
</section>`;
}
