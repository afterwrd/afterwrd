// The site's own pages around Cloudflare's sign-in: the one before Cloudflare's Allow page (allowPage: what's about to be
// asked for, and the button that goes there), and the one people land on coming back (donePage). Whichever way of
// connecting it is (update/cloudflare.js, autoconnect.js, checkgrant.js, owner/recover.js), these are the pages. They stand
// alone, on a card of their own: the site's frame and stylesheet aren't theirs, as recover's are seen signed out.
import { nonce } from "../base/nonce.js";
import { html, scriptJson } from "./html.js";

// The card both pages below are drawn on (Cloudflare's page comes between them, so going there and back reads as one).
// Only the page before Cloudflare's hides where it came from: the page after it mustn't, as the Update page starts the
// update by itself only when it's arrived at from Connect (views/update.js fromConnect).
const CARD = html`<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex, nofollow">
<link rel="icon" href="data:,">
<style>
  body { margin: 0; padding: 16px; background: #16201b; color: #ede6da; font: 16px/1.55 system-ui, -apple-system, "Segoe UI", Roboto, sans-serif; }
  main { max-width: 480px; margin: 48px auto; background: #1f2b25; border-radius: 24px; padding: 28px; }
  .brand { display: flex; align-items: center; font: 900 1.35rem/1 ui-rounded, "SF Pro Rounded", "Nunito", system-ui, sans-serif; margin: 0 0 18px; letter-spacing: -0.02em; }
  .brand .o { width: 0.82em; height: 0.82em; color: #ff8a3d; margin: 0 0.02em; }
  p { margin: 8px 0; }
  a { color: #ffab73; }
  .meta { color: #a9a092; font-size: 0.9rem; }
  details summary { cursor: pointer; }
  ul { padding-left: 1.1rem; }
  li { margin: 0.4rem 0; }
  .grants { width: 100%; border-collapse: collapse; margin: 12px 0; font-size: 0.92rem; }
  .grants th, .grants td { text-align: left; vertical-align: top; padding: 8px 6px; border-top: 1px solid #2e3d35; }
  .grants thead th { color: #a9a092; font-weight: 600; border-top: 0; }
  .button { display: inline-block; padding: 10px 18px; border-radius: 999px; background: #ede6da; color: #16201b; font-weight: 700;
    text-decoration: none; margin-top: 8px; }
  #error:empty { display: none; }
  /* Passing through: nothing but the background unless it takes a moment, so it doesn't flash. A problem shows at once. */
  body.passing main { animation: appear 0s 0.5s both; }
  @keyframes appear { from { visibility: hidden; } }
</style>`;
const BRAND = html`<p class="brand" aria-label="afterwrd">afterw<svg class="o" viewBox="0 0 24 24" aria-hidden="true"><path d="M12 4a8 8 0 1 1-4.7 14.5L3.8 20l1.2-3.6A8 8 0 0 1 12 4z" fill="none" stroke="currentColor" stroke-width="3" stroke-linejoin="round"/></svg>rd</p>`;

// What each way of connecting asks Cloudflare for, in words, on the site's own page before Cloudflare's (allowPage).
const ASKING = {
  connect: html`<p><b>Connect your site to Cloudflare?</b></p>
    <p class="meta">This lets your site update itself (or your groups) for <b>one hour</b>. On Cloudflare's next page,
    press <b>Allow</b>.</p>
    <details class="meta"><summary>What exactly does it allow?</summary>
    <p>For that hour, the site can make and change Workers (the small programs websites run on) and databases in your
    Cloudflare account. Nothing is kept afterwards.</p></details>`,
  auto: html`<p><b>Let your site keep itself up to date?</b></p>
    <p class="meta">New afterwrd releases will install by themselves, a few days after they come out. This stays on
    until you turn it off, on your site's Update page. On Cloudflare's next page, leave <b>Background Access</b> ticked
    and press <b>Allow</b>.</p>
    <details class="meta"><summary>What exactly does it allow?</summary>
    <p>Lasting access to change your Workers (Cloudflare calls it Workers Editor), and nothing else: it can't make or
    read databases, read your account's settings or make tokens. You can also remove it in Cloudflare: My Profile →
    Access Management → Connected Applications.</p></details>`,
  both: html`<p><b>Let your site look after itself?</b></p>
    <ul class="meta">
      <li><b>Keep itself up to date.</b> New afterwrd releases install by themselves, so you get fixes without doing
        anything.</li>
      <li><b>Let friends' sites check it.</b> Now and then, a friend's afterwrd site checks yours is the genuine afterwrd,
        and tells you if anything's wrong. It can only look, never change anything. Without it, nobody can check your
        site.</li>
    </ul>
    <p class="meta">Both stay on until you turn them off, on your site's Update page. On each of the next two Cloudflare
    pages, leave <b>Background Access</b> ticked and press <b>Allow</b>.</p>
    <details class="meta"><summary>What exactly do they allow?</summary>
    <p>Unlike the one-hour access that installed afterwrd, these last until you turn them off.</p>
    <table class="grants">
      <thead><tr><th></th><th>What it can do</th><th>How long</th></tr></thead>
      <tbody>
        <tr><th>Automatic updates</th><td>Install each new afterwrd release, once it's signed and has been out a few days.
          It can change your Workers, but can't read your databases or your account's settings.</td><td>Until you turn it off</td></tr>
        <tr><th>Friends' checks</th><td>Let your friends' afterwrd sites read your site's code, to confirm it's the real
          afterwrd. Read-only: it can't change anything. Each friend's site gets a one-hour pass at a time.</td><td>Until you turn it off</td></tr>
      </tbody>
    </table>
    <p>Turn either off any time on your site's Update page, or in Cloudflare under My Profile → Access Management →
    Connected Applications.</p></details>`,
  checks: html`<p><b>Let your friends' afterwrd sites check yours?</b></p>
    <p class="meta">Now and then, a friend's afterwrd site checks yours is the genuine afterwrd, and tells you if
    anything's wrong. It can only look, never change anything. This stays on until you turn it off, on your site's
    Update page. On Cloudflare's next page, leave <b>Background Access</b> ticked and press <b>Allow</b>.</p>
    <details class="meta"><summary>What exactly does it allow?</summary>
    <p>Lasting access to <b>read</b> the code of every Worker in your Cloudflare account (not only afterwrd's), and
    nothing else: it can't change anything, or read your databases or your account's settings. Your site gives a
    friend's site that asks a one-hour, read-only pass from it. You can also remove it in Cloudflare: My Profile →
    Access Management → Connected Applications.</p></details>`,
  recover: html`<p><b>Get back into your afterwrd site?</b></p>
    <p class="meta">Cloudflare will ask to let afterwrd change your Workers for an hour. Your site uses that once, to
    prove you're its owner, without changing anything, and keeps nothing. Then you can add the device you're on.
    Sign in to Cloudflare as the account your site is in, and press <b>Allow</b>.</p>`,
};

/**
 * The site's own page before Cloudflare's Allow page: what's about to be asked for, and the button that goes there
 * (`link`, from allowLink). Then the way back is through afterwrd.app, which may show this site's address to check.
 * `skip`: where "Not now" goes, when there is one (a new site's setup).
 * @param {keyof typeof ASKING} kind @param {URL} link @param {string} host @param {{ skip?: string | null }} [options]
 */
export function allowPage(kind, link, host, { skip = null } = {}) {
  return html`<!doctype html>
<html lang="en-GB">
<head>
${CARD}
<meta name="referrer" content="no-referrer">
<title>Connecting to Cloudflare · afterwrd</title>
</head>
<body>
<main>
${BRAND}
${ASKING[kind]}
<p class="meta">Afterwards, Cloudflare sends you back here through afterwrd.app, which may ask you to check this site's
address: <b>${host}</b>.</p>
<p><a class="button" href="${link.toString()}">Continue to Cloudflare</a></p>
${skip ? html`<p class="meta"><a href="${skip}">Not now</a>: you can turn ${kind === "both" ? "them" : "it"} on later on your site's Update page.</p>` : ""}
</main>
</body>
</html>`;
}

/** OAuth's own error codes (RFC 6749, 4.1.2.1): the only words of Cloudflare's answer a page here shows, or the relay passes on. */
export const OAUTH_ERRORS = ["invalid_request", "unauthorized_client", "access_denied", "unsupported_response_type", "invalid_scope",
  "server_error", "temporarily_unavailable"];

// Back from the relay: the code and state travel in the fragment (never sent to a server or kept in a log), and this
// page posts them to /finish, which can read the cookie the fragment can't. With `carryOn` (a new site's setup), a
// problem, or not allowing it, still leaves a way on: setup carries on without it.
export function donePage(finishPath, { carryOn = null } = {}) {
  return html`<!doctype html>
<html lang="en-GB">
<head>
${CARD}
<title>One moment · afterwrd</title>
</head>
<body class="passing">
<main>
${BRAND}
<p id="status">One moment…</p>
<p id="error" role="alert"></p>
<p id="carry-on" hidden><a href="${carryOn ?? "/"}">Carry on to your site</a>. You can turn this on later on its Update page.</p>
</main>
<script nonce="${nonce()}">
  const carryOn = () => {
    document.body.classList.remove("passing");
    if (${scriptJson(Boolean(carryOn))}) document.getElementById("carry-on").hidden = false;
  };
  const OAUTH_ERRORS = ${scriptJson(OAUTH_ERRORS)};
  (async () => {
    const params = new URLSearchParams(location.hash.slice(1));
    const status = document.getElementById("status");
    const problem = document.getElementById("error");
    history.replaceState(null, "", location.pathname); // the code is single-use, and not for the history
    if (params.get("error")) {
      status.textContent = "";
      // Fixed words only (the address is anyone's to make up: a link could otherwise put words of its own here, under
      // this site's name), naming the error only if it's one of OAuth's own.
      const code = params.get("error");
      problem.textContent = code === "access_denied"
        ? "You didn't allow it, so nothing has changed. You can go back and try again."
        : "Cloudflare couldn't connect" + (OAUTH_ERRORS.includes(code) ? " (" + code + ")" : "") + ". You can go back and try again.";
      carryOn();
      return;
    }
    try {
      const res = await fetch(${scriptJson(finishPath)}, { method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ code: params.get("code"), state: params.get("state") }) });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || "Something went wrong.");
      location.replace(data.back || "/");
    } catch (err) {
      status.textContent = "";
      problem.textContent = err.message;
      carryOn();
    }
  })();
</script>
</body>
</html>`;
}
