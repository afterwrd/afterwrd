// The head every page of a group has: its name, what it's about, whose it is, whether it has closed, and the tabs
// (Posts, Photos, Calendar, Members). Its own file because a group's pages (groups.js) and its calendar (events.js) both
// draw it. Views only draw: they read nothing and change nothing.
import { closedGroup } from "../predicates.js";
import { fmtDate } from "./format.js";
import { dataScript, html } from "./html.js";
import { tabLink } from "./nav.js";

/** Where a group's pages are. */
export const groupBase = (g) => `/groups/${g.id}`;

/** Whether the owner here runs the group: its owner, or an admin. */
export const runs = (g) => g.role === "owner" || g.role === "admin";

/**
 * Whose group it is, in a few words; and whether it's closed, or not on afterwrd 2 yet. Not its site's address: Help
 * says each group is a site of its own, and joining one shows where it is.
 */
export function groupWhere(g) {
  const shut = closedGroup(g);
  const where = g.role === "owner" ? "Your group" : html`${g.host_name}'s group`;
  return html`${where}${!g.identity ? " · not on afterwrd 2 yet" : shut ? ` · closed${shut.goes > Date.now() / 1000 ? `, goes ${fmtDate(shut.goes)}` : ""}` : ""}`;
}

export function groupHead(ctx, g, info, tab) {
  const waiting = runs(g) ? info?.waiting ?? 0 : 0;
  return html`
<p class="crumbs"><a href="/groups">Groups</a> /</p>
<div class="feed-head">
  <h1>${info?.name ?? g.name}</h1>
</div>
${(info?.about ?? g.about) && html`<p>${info?.about ?? g.about}</p>`}
${info?.rules && html`<details class="rules"><summary>The group's rules</summary><p>${info.rules}</p></details>`}
<p class="meta">${groupWhere(g)}${info && ` · ${info.members} ${info.members === 1 ? "member" : "members"}`}. Only its members see it.</p>
${closedNotice(g)}
${info && dataScript("mention-group", { people: info.people ?? [], here: Boolean(info.mayHere) })}
<nav class="tabs">
  ${tabLink(groupBase(g), tab === "posts", "Posts")}
  ${tabLink(`${groupBase(g)}/photos`, tab === "photos", "Photos")}
  ${tabLink(`${groupBase(g)}/calendar`, tab === "calendar", "Calendar")}
  ${tabLink(`${groupBase(g)}/members`, tab === "members", html`${g.role === "owner" ? "Members & settings" : "Members"}${waiting > 0 && html` <span class="count">${waiting}<span class="hidden"> asking to join</span></span>`}`)}
</nav>`;
}

/**
 * A group its owner has closed (step 6e: groups.js): read-only, and when it goes. Nothing new can be posted or said;
 * members can still delete what they wrote.
 */
function closedNotice(g) {
  const shut = closedGroup(g);
  if (!shut) return "";
  const gone = shut.goes <= Date.now() / 1000;
  return html`<p class="notice">${gone ? "This group has closed, and gone." : html`This group is closed. You can read it, and delete what you wrote,
    until ${fmtDate(shut.goes)}, when it goes.`}</p>`;
}
