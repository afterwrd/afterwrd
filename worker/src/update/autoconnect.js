// Turning automatic updates on and off (the owner, signed in), and the background grant they run on:
//   GET  /_cloudflare/auto-start      (?then=checks: straight on to letting friends' sites check it, friendchecks.js)
//                                     a PKCE secret in a short cookie, and the page before Cloudflare's, which asks for
//                                     `offline_access workers-scripts.edit` only (connectflow.js, as are the next two)
//   GET  /_cloudflare/auto-done       back through the relay: posts the code to…
//   POST /_cloudflare/auto-finish     swaps it for a refresh token (kept in the outbox's vault, never in the site's
//                                     database), sets the Worker's daily schedule, and turns automatic updates on
//   POST /_admin/update/auto-off      clears the schedule and forgets the refresh token (Revoke in Cloudflare too)
// accessToken is the grant's short-lived token, for the run (auto.js) and for updating by hand (backgroundToken).
import { vault } from "../base/objects.js";
import { connectFlow, SETUP_DONE } from "./connectflow.js";
import { lastingGrant } from "./lastinggrant.js";
import { cloudflareWriter } from "./cloudflareapi.js";
import { whichWorker, workerAt } from "./deploy.js";
import { checkGrant } from "./checkgrant.js";
import { json, now, randomHex, readJson } from "../base/util.js";
import { logError } from "../base/errors.js";
import { autoState, runningSince, saveState } from "./autostate.js";

// Only ever the narrow permission: Workers Editor and Background Access.
const SCOPES = "offline_access workers-scripts.edit";
const grant = lastingGrant({
  name: "auto", scopes: SCOPES,
  words: {
    none: "Cloudflare didn't give background access, so automatic updates are still off. Try again, and leave Background Access ticked.",
    wider: "Cloudflare gave more access than automatic updates need, so it wasn't kept. Nothing has changed.",
  },
});
const connect = connectFlow({
  at: "/_cloudflare/auto-", cookie: "cf_auto", cookiePath: "/_cloudflare", scopes: SCOPES,
  elsewhere: () => json({ error: "Start from your own site." }, 403),
  words: { expired: "This has expired. Start again from your Update page.", notThis: "That isn't what this site started. Start again." },
});

/** The owner's Connect for background access: GET /_cloudflare/auto-start, /auto-done, POST /auto-finish. Null otherwise. */
export async function handleAutoConnect(request, env, url) {
  const path = url.pathname.slice("/_cloudflare".length);
  if (request.method === "GET" && path === "/auto-start") {
    // With friends' checks next, the page says what both are before the first Allow; during a new site's setup
    // (views/pages.js afterPasskey) it also offers to leave them for now.
    const checks = url.searchParams.get("then") === "checks";
    const setup = checks && url.searchParams.get("setup") === "1";
    return connect.start(request, env, url, { kind: checks ? "both" : "auto", skip: setup ? SETUP_DONE : null,
      notes: [...(checks ? ["checks"] : []), ...(setup ? ["setup"] : [])] });
  }
  if (request.method === "GET" && path === "/auto-done") {
    return connect.done({ carryOn: connect.notes(request).includes("setup") ? SETUP_DONE : null });
  }
  if (request.method === "POST" && path === "/auto-finish") {
    const { refused, notes, exchange } = await connect.back(request, env, url, await readJson(request));
    if (refused) return refused;
    try {
      await turnOn(env, url, await exchange());
    } catch (error) {
      return connect.refuse(error.message);
    }
    // Asked for both at once (a new site's setup, or the Update page): on to friends' checks, one more Allow, unless
    // they're already allowed. Setup then ends at SETUP_DONE.
    const checksNext = notes.includes("checks") && !(await checkGrant(env.DB)).on;
    const setup = notes.includes("setup");
    // Straight on to Cloudflare (the page before the first Allow said what both are).
    const next = checksNext ? `/_cloudflare/checks-start?straight=1${setup ? "&setup=1" : ""}`
      : setup ? SETUP_DONE : "/_admin/update#auto";
    return connect.cleared(json({ back: next }));
  }
  return null;
}

async function turnOn(env, url, data) {
  grant.check(data);
  const worker = await whichWorker(cloudflareWriter(data.access_token, env, url.origin), env, url.origin);
  // A random time each day, so sites don't all ask GitHub and Cloudflare at once.
  const cron = `${Math.floor(Math.random() * 60)} ${Math.floor(Math.random() * 24)} * * *`;
  await setSchedule(worker, [{ cron }]);
  await grant.keep(env, data);
  await vault(env).keepSecret("auto_key", randomHex()); // a new key each time they're turned on
  await saveState(env.DB, { on: true, origin: url.origin, account: worker.account, script: worker.script, cron, since: now(), refreshedAt: now(), problem: null, offPending: null });
}

/** The Worker's cron triggers: the daily run's, or none. */
const setSchedule = ({ cf, at }, crons) => cf.send("PUT", `${at}/schedules`, crons);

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
  const state = await autoState(env.DB);
  try {
    const token = await accessToken(env, origin);
    if (token && state.account && state.script) {
      await setSchedule(workerAt(cloudflareWriter(token, env, origin), state.account, state.script), []);
    }
  } catch (error) {
    logError("Turning off automatic updates: couldn't clear the schedule", error);
  }
  await grant.forget(env);
  await vault(env).keepSecret("auto_key", null);
  await saveState(env.DB, { on: false, waiting: null, problem: null, offPending: null });
}

/**
 * For the owner's own Update page (update.js): a token from automatic updates' background grant, so updating by hand
 * needs no Connect while they're on. Null if they're off. (Workers Editor: enough to update this site and its groups.)
 */
export async function backgroundToken(env, origin) {
  if (!(await autoState(env.DB)).on) return null;
  return accessToken(env, origin);
}

/**
 * A fresh access token from the background grant, one at a time (lastinggrant.js); null if there's no grant, or
 * Cloudflare won't give one.
 */
export const accessToken = (env, origin) => grant.renew(env, origin, {
  async renewed({ access }) {
    await saveState(env.DB, { refreshedAt: now() });
    return access;
  },
  // Refused (revoked in Cloudflare, say): the grant is no use any more, so automatic updates are off until it's allowed
  // again (the run says why). Noted, and kept after they're turned on again, so it can be seen that it happened (and
  // when). Home says so.
  refused: () => saveState(env.DB, { on: false, refusedAt: now(),
    problem: "Cloudflare no longer allows background access, so automatic updates turned themselves off. Turn them on again from the Update page." }),
});
