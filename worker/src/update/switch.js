// Making a new version live, carefully: the switch both an automatic update and one by hand go through (auto.js,
// update.js), and the health checks it waits on. It runs in the version that's live now, so a new version that breaks
// can't be the thing that's meant to undo it: note the live version, make the new one live, ask the site's own
// /_version?health=1 (which runs the database migrations and a few typical reads) until it answers, and put the old
// one back if it doesn't, unless the new one has already changed the database (migrate.js), which the old one couldn't
// run on.
import { liveVersion, switchTo } from "./deploy.js";
import { databaseTooOld } from "../base/migrate.js";
import { now } from "../base/util.js";
import { standIn, testingHere, testNumber } from "../base/testing.js";

const HEALTH_MS = 180_000; // how long a switch waits for the new version to answer healthily
const HEALTH_EVERY_MS = 6000;

/**
 * Makes `versionId` live, waits for `check` to find it healthy, and puts the old version back if it doesn't, unless
 * `migrated()` says the new version has already changed the database, which the old one couldn't run on (migrate.js).
 * Run by the version that's live now (`runningAs`, its id, when it's the site's own switch). {result: "done" | "unhealthy" | "no-answer" | "kept", previous, at}.
 */
export async function switchCarefully(env, origin, /** @type {import("./deploy.js").WorkerAt} */ worker, versionId, { check, runningAs = null, migrated = null }) {
  // On this computer a test may wait less (and only there: a setting alone can't change a real site's patience).
  const testWait = testNumber(env, origin, "TEST_HEALTH_MS");
  const waitMs = testWait ?? HEALTH_MS;
  const everyMs = testWait ? 200 : HEALTH_EVERY_MS;
  const previous = await liveVersion(worker);
  if (!previous) throw new Error("More than one version is serving visitors, so nothing was changed.");
  // Run by the live version itself (the site's own switch): Cloudflare's idea of what's live must agree, or putting
  // "the old version" back could put something else back.
  if (runningAs && previous !== runningAs && !testingHere(env, origin)) throw new Error("Cloudflare's live version isn't this one, so nothing was changed.");
  if (previous === versionId) return { result: "done", previous, at: now() };
  const at = now();
  await switchTo(worker, versionId);
  let errors = 0;
  for (const end = Date.now() + waitMs; Date.now() < end;) {
    await new Promise((resolve) => setTimeout(resolve, everyMs));
    const answer = await check(versionId).catch(() => ({ answered: 0 }));
    if (answer.healthy) return { result: "done", previous, at };
    if (answer.answered >= 500) errors++;
  }
  if (migrated && await migrated()) return { result: "kept", previous, at };
  await switchTo(worker, previous);
  return { result: errors ? "unhealthy" : "no-answer", previous, at };
}

/**
 * How a switch of a group's Worker finds out whether the new version is healthy (`check`), and whether it has already
 * changed the group's database (`migrated`). Healthy: the group's Worker answers as the new version (its /_version,
 * answered by the Worker itself), and the group still answers its members (/_group/ping). Not the ping's
 * version: that's answered by the group's object, which may keep running the old code for minutes after a switch while
 * it's kept busy (the checks themselves keep it busy), as the scale tests found.
 */
export function groupHealthCheck(group) {
  const ask = (path) => fetch(`${group.origin}${path}`, { redirect: "manual", cache: "no-store", signal: AbortSignal.timeout(10_000) });
  // Once the new version has answered at all, it has run its migrations (every request runs them first), so the group's
  // database may be one the old version can't run on: it's kept rather than put back (a breaking release).
  let answered = false;
  const check = async (versionId) => {
    const v = await ask(`/_version?t=${Date.now()}`);
    const live = v.ok ? (await v.json().catch(() => null))?.id : (await v.body?.cancel(), null);
    if (live !== versionId) return { answered: v.status, healthy: false };
    answered = true;
    const r = await ask("/_group/ping");
    const ping = r.ok ? await r.json().catch(() => null) : (await r.body?.cancel(), null);
    return { answered: r.status, healthy: ping?.afterwrd === "group" };
  };
  return { check, migrated: async () => answered };
}

/** The site's own health, as a switch sees it: is `versionId` answering, migrations done, typical reads working? */
export function healthCheck(env, origin) {
  const address = standIn(env, origin, "TEST_HEALTH_URL", `${origin}/_version?health=1`);
  return async (versionId) => {
    const r = await fetch(`${address}${address.includes("?") ? "&" : "?"}t=${Date.now()}`, { redirect: "manual", cache: "no-store", signal: AbortSignal.timeout(10_000) });
    const answer = r.ok ? await r.json().catch(() => null) : null;
    return { answered: r.status, healthy: answer?.ok === true && answer.id === versionId };
  };
}

/**
 * GET /_version?health=1 (asked by index.js version, answered in app.js): the migrations have run (every request runs
 * them first) and typical reads work. Not on a database too old for this version to update (migrate.js TooOld), asked afresh each time:
 * this version can't bring it up to date.
 */
export async function health(env) {
  if (await databaseTooOld(env)) return { id: env.VERSION?.id ?? null, ok: false };
  for (const table of ["users", "connections", "posts", "items", "groups", "settings"]) {
    await env.DB.prepare(`SELECT 1 FROM ${table} LIMIT 1`).all();
  }
  return { id: env.VERSION?.id ?? null, ok: true };
}
