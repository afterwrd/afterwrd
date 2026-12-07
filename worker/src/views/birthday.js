// The owner's birthday choices (birthdays.js): whether friends may know it, and a birthday post on the day.
import { html } from "./html.js";
import { asset, integrity } from "./assets.js";
import { headParts, ownerHeader } from "./nav.js";

const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
/** "14 March". */
const birthdayWords = (b) => `${b.day} ${MONTHS[b.month - 1]}`;


/** /_admin/birthday: the choices, and what's said now. `me`: the owner as the header shows them (photos.js headerMe). */
export function birthdayPage({ choice, signed, me = null }) {
  return html`<!doctype html>
<html lang="en-GB">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Your birthday · afterwrd</title>
<link rel="stylesheet" href="${asset("/static/style.css")}">
${headParts()}
</head>
<body>
${ownerHeader("profile", me)}
<main class="connections">
<p class="crumbs"><a href="/posts">Your profile</a> /</p>
<h1>Your birthday</h1>
${choice?.share ? html`<p>Your friends know your birthday is <b>${birthdayWords(choice)}</b>${choice.post ? html`, and a birthday post goes up on your page on the day` : ""}.
  ${!signed && html`<span class="meta">(It reaches their sites once you save it here on a device that signs for you.)</span>`}</p>`
    : html`<p class="meta">Your friends aren't told your birthday.</p>`}
${birthdayForm(choice)}
</main>
<script type="module" src="${asset("/static/birthdaypage.js")}" integrity="${integrity("/static/birthdaypage.js")}"></script>
</body>
</html>`;
}

/** The page's form: day, month, whether friends may know, whether to put up a post. */
function birthdayForm(choice) {
  const c = choice ?? { month: null, day: null, share: false, post: false };
  return html`<form method="post" action="/_admin/birthday" class="stack birthday-form">
  <label class="tick"><input type="checkbox" name="share" value="1"${c.share && html` checked`}> Let my friends know my birthday</label>
  <div class="row birthday-when"><label><span>Day</span><select name="day">${Array.from({ length: 31 }, (_, i) => html`<option${c.day === i + 1 && html` selected`}>${i + 1}</option>`)}</select></label>
    <label><span>Month</span><select name="month">${MONTHS.map((m, i) => html`<option value="${i + 1}"${c.month === i + 1 && html` selected`}>${m}</option>`)}</select></label></div>
  <label class="tick"><input type="checkbox" name="post" value="1"${c.post && html` checked`}> Put up a birthday post on my page on the day, for friends to write on</label>
  <p class="meta">Only your friends are told, and never the year. Nobody is reminded or notified: friends see the post on the day,
    and their wishes go on it as comments, all in one place. You won't be notified of each one either.</p>
  <div class="actions-row"><button class="chip primary">Save</button></div>
</form>`;
}
