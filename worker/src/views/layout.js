// The frame every signed-in page is drawn in (routes in pages/routes.js): the header, the main column and, for
// the Facebook download's pages, the Memories tabs. Views only draw: they read nothing and change nothing.


import { asset } from "./assets.js";
import { headParts, initial, ownerHeader, ownerMain, ownerMenu, siteHeader, tabLink } from "./nav.js";
import { html, dataScript } from "./html.js";

// Memories: everything from the Facebook download, each shown if the owner published that section.
export const MEMORIES = [
  ["timeline", "Timeline", "Everything, in date order"],
  ["comments", "Comments", "What you said on Facebook"],
  ["likes", "Likes", "What you liked and reacted to"],
  ["friends", "Facebook friends", "Everyone you were friends with"],
  ["overview", "Overview", "Your Facebook years in numbers"],
];
const hasMemories = (ctx) => MEMORIES.some(([s]) => ctx.chosen.includes(s));

// --- layout ------------------------------------------------------------------

/** Which menu item the page belongs under. */
function currentKey(ctx) {
  const top = ctx.url.pathname.split("/")[1];
  if (top === "") return "home";
  if (top === "posts") return "profile";
  if (top === "friend" || top === "people") return "connected";
  if (top === "app") return "app";
  if (["memories", ...MEMORIES.map(([s]) => s)].includes(top)) return "memories";
  return top;
}

function header(ctx) {
  const picture = ctx.profile?.profile;
  return siteHeader({
    main: ownerMain(ctx.newComments, ctx.requests),
    menu: ownerMenu({ memories: hasMemories(ctx), updateWaiting: ctx.updateWaiting }),
    current: currentKey(ctx),
    face: { initial: initial(ctx.user.name), picture: picture && `/files/${picture.thumb_hash ?? picture.hash}` } });
}

export function pageDocument(ctx, { title, bodyClass = "", main }) {
  return html`<!doctype html>
<html lang="en-GB">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <meta name="theme-color" content="#16201b">
  <title>${title} · afterwrd</title>
  <link rel="stylesheet" href="${asset("/static/style.css")}">
  ${headParts()}
</head>
<body class="${bodyClass}">
  ${header(ctx)}
  ${main}
  ${dataScript("mention-people", ctx.people ?? [])}
</body>
</html>`;
}

/**
 * A page behind the owner's picture that the route table doesn't draw (a handler gives it its data; there's no `ctx`):
 * the document around `content`, which goes inside `<main>`. `current` is the header's tab, `me` the owner as the header
 * shows them (owner/ownerheader.js headerMe), `mainClass` the `<main>`'s class, `head` anything more for the `<head>` (the page's own
 * `<style>`) and `after` what follows `</main>` (its scripts). The words, styles and scripts are the page's own.
 */
export function ownerPage({ title, current, me = null, mainClass = null, head = null }, content, after = null) {
  return html`<!doctype html>
<html lang="en-GB">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${title} · afterwrd</title>
<link rel="stylesheet" href="${asset("/static/style.css")}">
${headParts()}
${head && html`${head}\n`}</head>
<body>
${ownerHeader(current, me)}
${mainClass ? html`<main class="${mainClass}">` : html`<main>`}
${content}
</main>
${after && html`${after}\n`}</body>
</html>`;
}

/** On the Facebook sections' pages, tabs between them and back to Memories. */
function memoriesTabs(ctx) {
  const top = ctx.url.pathname.split("/")[1];
  if (!MEMORIES.some(([s]) => s === top)) return "";
  return html`<nav class="tabs" aria-label="Memories">
  <a href="/memories">All memories</a>
  ${MEMORIES.filter(([s]) => ctx.chosen.includes(s)).map(([s, label]) =>
    tabLink(`/${s}`, s === top, label))}
</nav>`;
}

export const page = (ctx, title, content, bodyClass = "") =>
  pageDocument(ctx, { title, bodyClass, main: html`<main>${memoriesTabs(ctx)}${content}</main>` });
