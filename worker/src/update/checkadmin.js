// The owner's buttons for checks (signed in; owner/admin.js routes /_admin/checks/ here). All POST forms, each
// going back where it came from:
//   POST /_admin/checks/myself?back=          they checked their own site (afterwrd.app/check/): a form on Update
//   POST /_admin/checks/let-later             "Not now" on Home's offer to let friends' sites check this one
//   POST /_admin/checks/let-off               stop letting them (checkgrant.js)
//   POST /_admin/checks/failure/<id>/away     "Put it away" on the note of a friend's check of this site
//   POST /_admin/checks/remind-later          "Not now" on Home's one reminder to let the site look after itself
//   POST /_admin/checks/versions              "Ask now": which release each friend's site runs (friendversions.js)
//   POST /_admin/checks/checking-off, -on     whether this site checks its friends' sites (friendchecks.js)
//   POST /_admin/checks/found/<id>/seen       puts away what this site's check of a friend's found
import { failureAway, keepChecked, laterChecks, letOff } from "./checkgrant.js";
import { putAway, setCheckingFriends } from "./friendchecks.js";
import { askFriendVersions } from "./friendversions.js";
import { SETTING, setSettingIfNone } from "../base/settings.js";
import { now } from "../base/util.js";

/** @param {Request} request @param {any} env @param {URL} url */
export async function handleCheckAdmin(request, env, url) {
  if (request.method !== "POST") return new Response("Not found", { status: 404 });
  // The owner checked their own site (afterwrd.app/check/): a form on Update. Their word for it.
  if (url.pathname === "/_admin/checks/myself") {
    await keepChecked(env.DB, null, null, null);
    const back = url.searchParams.get("back") === "update" ? "/_admin/update#check" : "/";
    return Response.redirect(`${url.origin}${back}`, 303);
  }
  // Friends' automatic checks: letting friends' sites check this one, this one checking theirs.
  if (url.pathname === "/_admin/checks/let-later") {
    await laterChecks(env.DB);
    return Response.redirect(`${url.origin}/`, 303);
  }
  const away = /^\/_admin\/checks\/failure\/(\d+)\/away$/.exec(url.pathname);
  if (away) { // "Put it away" on the note of a friend's check (of an older afterwrd, or of an upload since put right)
    await failureAway(env.DB, Number(away[1]));
    return Response.redirect(`${url.origin}${url.searchParams.get("back") === "update" ? "/_admin/update#check" : "/"}`, 303);
  }
  if (url.pathname === "/_admin/checks/remind-later") { // "Not now" on Home's one reminder (pages/home.js lookAfterReminder): not shown again
    await setSettingIfNone(env.DB, SETTING.lookAfterReminded, String(now())).run();
    return Response.redirect(`${url.origin}/`, 303);
  }
  if (url.pathname === "/_admin/checks/let-off") {
    await letOff(env);
    return Response.redirect(`${url.origin}/_admin/update#check`, 303);
  }
  if (url.pathname === "/_admin/checks/versions") { // "Ask now" on Update: which release each friend's site runs
    await askFriendVersions(env, url.origin);
    return Response.redirect(`${url.origin}/_admin/update#versions`, 303);
  }
  if (url.pathname === "/_admin/checks/checking-off" || url.pathname === "/_admin/checks/checking-on") {
    await setCheckingFriends(env.DB, url.pathname.endsWith("-on"));
    return Response.redirect(`${url.origin}/_admin/update#checking`, 303);
  }
  const seen = /^\/_admin\/checks\/found\/(\d+)\/seen$/.exec(url.pathname);
  if (seen) {
    await putAway(env.DB, Number(seen[1]));
    return Response.redirect(`${url.origin}/${url.searchParams.get("back") === "update" ? "_admin/update#checking" : ""}`, 303);
  }
  return new Response("Not found", { status: 404 });
}
