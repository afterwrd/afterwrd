// Going from one header tab to another, away from Home (ui/tabs.js): the page goes back in its history to the page
// after Home, and that page's place is taken by the tab, so back from the tab is Home. That page is asked for again on
// the way (unless the browser kept it), with a short cookie saying which page and where to: instead of drawing it, a
// page with nothing to show takes the browser straight on, in its place, and the cookie goes. Only to one of the tabs,
// and only for the page named, opened as a page (not a prefetch). Asked by app.js ownerRoute, for the signed-in owner.
import { nonce } from "./base/nonce.js";
import { ONWARD_COOKIE, TABS } from "../public/static/onward.js";
import { htmlResponse, readCookie } from "./base/util.js";

/** Where a tab switch is going, if this request is for the page it's passing through, or null. */
export function onwardTab(request, url) {
  if (request.headers.get("Sec-Fetch-Dest") !== "document" || request.headers.get("Sec-Purpose")) return null;
  let asked = null;
  try { asked = JSON.parse(decodeURIComponent(readCookie(request, ONWARD_COOKIE) ?? "")); } catch {}
  return asked?.from === url.pathname + url.search && TABS.includes(asked.to) ? asked.to : null;
}

/** The page that takes the browser straight on to `path` (one of the tabs), and takes the cookie away. */
export function onwardPage(path) {
  const answer = htmlResponse(`<!doctype html><html lang="en-GB"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>afterwrd</title><script nonce="${nonce()}">location.replace(${JSON.stringify(path)});</script></head><body></body></html>`);
  answer.headers.append("Set-Cookie", `${ONWARD_COOKIE}=; Path=/; Max-Age=0; SameSite=Strict`);
  return answer;
}
