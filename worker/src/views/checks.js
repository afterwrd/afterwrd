// How a friend's check of a site is shown (checks.js does the checking): the result, everything from Cloudflare
// escaped, and when the site was last checked.
import { when } from "../checks.js";
import { html } from "./html.js";

/** What a check found, as HTML (everything from Cloudflare escaped). `whose`: "yours" for the person checked, else "theirs". */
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
  lines.push(html`<p class="meta">Checked by itself ${when(r.checkedAt)}, read-only, with a one-hour pass ${your} site handed over.</p>`);
  return html`${lines.map((line, i) => html`${i > 0 && "\n"}${line}`)}`;
}

/** "Last checked by Sam Taylor's site on 9 Nov 2026 (afterwrd 0.34.0)." or "You last checked it yourself on …". */
export function checkedWords(last) {
  const day = new Date(last.checked_at * 1000).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "Europe/London" });
  return last.name === null
    ? `You last checked it yourself, on ${day}.`
    : `Last checked by ${last.name}'s site on ${day}${last.version ? ` (afterwrd ${last.version})` : ""}.`;
}
