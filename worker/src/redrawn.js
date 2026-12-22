// A form ui/inplace.js sends in place says which page its part is redrawn from (the Afterwrd-Redraw header: a path on
// this site). When it worked (the site sends you on), that page comes back in the same answer instead, marked
// Afterwrd-Redrawn: one trip over a slow phone network, not two. Anything else is answered as it was. Only after the
// owner's own action has passed app.js's checks (signed in, sent from this site's own page).
import { safeNext } from "./owner/redirects.js";
import { renderArchive } from "./pages/routes.js";

/**
 * `answer` (what the owner's action came to), or, if it sends them on and the form asked for a page to be redrawn,
 * that page, drawn for the same reader.
 * @param {Request} request @param {any} env @param {URL} url @param {any} user @param {any} work @param {Response} answer
 */
export async function redrawn(request, env, url, user, work, answer) {
  const asked = request.headers.get("Afterwrd-Redraw");
  if (request.method !== "POST" || !asked || ![302, 303].includes(answer.status)) return answer;
  const location = answer.headers.get("Location");
  if (!location || new URL(location, url).origin !== url.origin) return answer;
  if (!asked.startsWith("/") || safeNext(asked, url) !== asked) return answer;
  const page = new URL(asked, url.origin);
  if (page.pathname.startsWith("/_")) return answer; // pages only, never another action
  // The same reader (their session, and where they are: the page's times are in their time zone), asking for a page.
  const reading = new Request(page, { headers: { Cookie: request.headers.get("Cookie") ?? "", Accept: "text/html" }, cf: request.cf });
  const fresh = await renderArchive(reading, env, page, user, work);
  if (fresh.status !== 200) return answer;
  const headers = new Headers(fresh.headers);
  headers.set("Afterwrd-Redrawn", "1");
  headers.set("Cache-Control", "private, no-store");
  for (const cookie of answer.headers.getSetCookie()) headers.append("Set-Cookie", cookie);
  return new Response(fresh.body, { status: 200, headers });
}
