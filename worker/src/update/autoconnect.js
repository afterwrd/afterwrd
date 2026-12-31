// Turning automatic updates on and off (the owner, signed in), and the background grant they run on:
//   GET  /_cloudflare/auto-start      (?then=checks: straight on to letting friends' sites check it, friendchecks.js)
//                                     a PKCE secret in a short cookie, and the page before Cloudflare's, which asks for
//                                     `offline_access workers-scripts.edit` only (cloudflare.js allowLink; views/cloudflare.js allowPage)
//   GET  /_cloudflare/auto-done       back through the relay: posts the code to…
//   POST /_cloudflare/auto-finish     swaps it for a refresh token (kept in the outbox's vault, never in the site's
//                                     database), sets the Worker's daily schedule, and turns automatic updates on
//   POST /_admin/update/auto-off      clears the schedule and forgets the refresh token (Revoke in Cloudflare too)
// accessToken is the grant's short-lived token, for the run (auto.js) and for updating by hand (backgroundToken).
import { vault } from "../base/objects.js";
import { allowLink, CLIENT_ID, OAUTH_VALUE_RE, exchangeCode, oneRefresh, refreshGrant } from "./cloudflare.js";
import { allowPage, donePage } from "../views/cloudflare.js";
import { api, testApi, whichWorker } from "./deploy.js";
import { checkGrant } from "./checkgrant.js";
import { htmlResponse, json, now, randomHex, readCookie, readJson, withCookie } from "../base/util.js";
import { logError } from "../base/errors.js";
import { autoState, runningSince, saveState } from "./autostate.js";

export const AUTO_SCOPES = "offline_access workers-scripts.edit";
const START_COOKIE = "cf_auto";
const START_SECONDS = 600;

/** Where a new site's setup ends, after its permissions, allowed or not (views/pages.js setupDonePage). */
export const SETUP_DONE = "/_admin/setup/done";

/** The owner's Connect for background access: GET /_cloudflare/auto-start, /auto-done, POST /auto-finish. Null otherwise. */
export async function handleAutoConnect(request, env, url) {
  const path = url.pathname.slice("/_cloudflare".length);
  if (request.method === "GET" && path === "/auto-start") {
    // Only from this site's own pages (or typed in), as with Connect.
    const from = request.headers.get("Sec-Fetch-Site");
    if (from && from !== "same-origin" && from !== "none") return json({ error: "Start from your own site." }, 403);
    const { verifier, state, link } = await allowLink(`${url.origin}/_cloudflare/auto-done`, AUTO_SCOPES);
    // With friends' checks next, the page says what both are before the first Allow; during a new site's setup
    // (views/pages.js afterPasskey) it also offers to leave them for now.
    const checks = url.searchParams.get("then") === "checks";
    const setup = checks && url.searchParams.get("setup") === "1";
    return withCookie(htmlResponse(allowPage(checks ? "both" : "auto", link, url.host, { skip: setup ? SETUP_DONE : null })),
      `${START_COOKIE}=${state}.${verifier}${checks ? ".checks" : ""}${setup ? ".setup" : ""}; Path=/_cloudflare; Max-Age=${START_SECONDS}; HttpOnly; Secure; SameSite=Lax`);
  }
  if (request.method === "GET" && path === "/auto-done") {
    const setup = (readCookie(request, START_COOKIE) ?? "").endsWith(".setup");
    return htmlResponse(donePage("/_cloudflare/auto-finish", { carryOn: setup ? SETUP_DONE : null }));
  }
  if (request.method === "POST" && path === "/auto-finish") {
    const clear = `${START_COOKIE}=; Path=/_cloudflare; Max-Age=0; HttpOnly; Secure; SameSite=Lax`;
    const [state, verifier, then, setup] = (readCookie(request, START_COOKIE) ?? "").split(".");
    const body = await readJson(request);
    if (!state || !verifier) return withCookie(json({ error: "This has expired. Start again from your Update page." }, 400), clear);
    if (body.state !== state) return withCookie(json({ error: "That isn't what this site started. Start again." }, 400), clear);
    if (typeof body.code !== "string" || !OAUTH_VALUE_RE.test(body.code)) return withCookie(json({ error: "Cloudflare didn't send a code." }, 400), clear);
    try {
      const data = await exchangeCode(env, body.code, verifier, url.origin);
      await turnOn(env, url, data);
    } catch (error) {
      return withCookie(json({ error: error.message }, 400), clear);
    }
    // Asked for both at once (a new site's setup, or the Update page): on to friends' checks, one more Allow, unless
    // they're already allowed. Setup then ends at SETUP_DONE.
    const checksNext = then === "checks" && !(await checkGrant(env.DB)).on;
    // Straight on to Cloudflare (the page before the first Allow said what both are).
    const next = checksNext ? `/_cloudflare/checks-start?straight=1${setup === "setup" ? "&setup=1" : ""}`
      : setup === "setup" ? SETUP_DONE : "/_admin/update#auto";
    return withCookie(json({ back: next }), clear);
  }
  return null;
}

async function turnOn(env, url, data) {
  if (typeof data.refresh_token !== "string" || !OAUTH_VALUE_RE.test(data.refresh_token)) {
    throw new Error("Cloudflare didn't give background access, so automatic updates are still off. Try again, and leave Background Access ticked.");
  }
  // Only ever the narrow grant (Workers Editor and Background Access): anything broader isn't kept, so a tampered relay
  // page can't leave a wider lasting grant here.
  // Cloudflare always says what it gave; an answer that doesn't isn't trusted.
  const granted = typeof data.scope === "string" ? data.scope.split(/\s+/).filter(Boolean) : null;
  if (!granted || granted.some((scope) => !AUTO_SCOPES.split(" ").includes(scope))) {
    throw new Error("Cloudflare gave more access than automatic updates need, so it wasn't kept. Nothing has changed.");
  }
  testApi(env, url.origin);
  const { account, script } = await whichWorker(env, data.access_token, url.origin);
  // A random time each day, so sites don't all ask GitHub and Cloudflare at once.
  const cron = `${Math.floor(Math.random() * 60)} ${Math.floor(Math.random() * 24)} * * *`;
  await api(data.access_token, `/accounts/${account}/workers/scripts/${script}/schedules`, { method: "PUT", body: JSON.stringify([{ cron }]) });
  const box = vault(env);
  await box.keepSecret("auto_refresh", data.refresh_token);
  await box.keepSecret("auto_client", CLIENT_ID); // renewed with the app it was given to (cloudflare.js grantClient)
  await box.keepSecret("auto_key", randomHex()); // a new key each time they're turned on
  await saveState(env.DB, { on: true, origin: url.origin, account, script, cron, since: now(), refreshedAt: now(), problem: null, offPending: null });
}

/** POST /_admin/update/auto-off: clears the schedule (if the grant still works) and forgets the grant. */
export async function turnOff(env, url) {
  // A run under way may be switching versions with a token from the grant: forgetting the grant now would end that
  // token, and with it the chance to put the old version back. So it's off at once, and the run tidies up as it ends.
  if (await runningSince(env.DB)) {
    await saveState(env.DB, { on: false, offPending: true, waiting: null, problem: null });
    return;
  }
  await finishTurningOff(env, url.origin);
}

export async function finishTurningOff(env, origin) {
  const url = { origin };
  const state = await autoState(env.DB);
  testApi(env, url.origin);
  try {
    const token = await accessToken(env, url.origin);
    if (token && state.account && state.script) {
      await api(token, `/accounts/${state.account}/workers/scripts/${state.script}/schedules`, { method: "PUT", body: "[]" });
    }
  } catch (error) {
    logError("Turning off automatic updates: couldn't clear the schedule", error);
  }
  await vault(env).keepSecret("auto_refresh", null);
  await vault(env).keepSecret("auto_key", null);
  await saveState(env.DB, { on: false, waiting: null, problem: null, offPending: null });
}

/**
 * For the owner's own Update page (update.js): a token from automatic updates' background grant, so updating by hand
 * needs no Connect while they're on. Null if they're off. (Workers Editor: enough to update this site and its groups.)
 */
export async function backgroundToken(env, origin) {
  if (!(await autoState(env.DB)).on) return null;
  testApi(env, origin);
  return accessToken(env, origin);
}

/**
 * A fresh access token from the background grant, keeping the new refresh token first; null if there's no grant. One
 * at a time (cloudflare.js oneRefresh): one asked for meanwhile waits, then uses the refresh token that one kept.
 */
export const accessToken = (env, origin) => oneRefresh(env.DB, "auto", () => refreshAuto(env, origin));

async function refreshAuto(env, origin) {
  const box = vault(env);
  const refresh = await box.secret("auto_refresh");
  if (!refresh) return null;
  const got = await refreshGrant(env, origin, refresh, await box.secret("auto_client"));
  if (!got.access) {
    // Refused (revoked in Cloudflare, say): the grant is no use any more, so automatic updates are off until it's
    // allowed again (the run says why).
    if (got.refused) {
      await box.keepSecret("auto_refresh", null);
      // Noted, and kept after they're turned on again, so it can be seen that it happened (and when). Home says so.
      await saveState(env.DB, { on: false, refusedAt: now(),
        problem: "Cloudflare no longer allows background access, so automatic updates turned themselves off. Turn them on again from the Update page." });
    }
    return null;
  }
  if (got.refresh) await box.keepSecret("auto_refresh", got.refresh);
  await saveState(env.DB, { refreshedAt: now() });
  return got.access;
}
