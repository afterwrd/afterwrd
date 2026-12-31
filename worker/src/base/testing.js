// Test hooks, in one place: what lets the tests (test/e2e/run.sh) run sites on this computer with stand-ins for
// Cloudflare, GitHub and the clock, and nothing else. Every hook needs ALLOW_LOCAL_SITES=1, which no real site has;
// the ones that send something somewhere also need the site to be running on this computer (testingHere), so a setting
// added to a real site, say by someone with access to its account, can't point it at an address of their choosing.
//
// Stand-ins (standIn, testingHere): each replaces one real thing, only on this computer.
//   CLOUDFLARE_API_URL     Cloudflare's API            (update/cloudflare.js, deploy.js through useApiBase, recover.js)
//   OAUTH_TOKEN_URL        Cloudflare's sign-in tokens (update/cloudflare.js, lastinggrant.js)
//   RELEASES_URL           GitHub's release downloads  (update/deploy.js releasesBase, checks.js, friendchecks.js, update.js)
//   SIGNATURES_URL         the signed list of releases (update/releases.js; without it, a test reads no list)
//   TEST_RELEASE_KEY       the key that list is signed with (update/releases.js)
//   TEST_SIGNATURE2_FROM   from which list the second signature is needed (update/releases.js)
//   TEST_SUBDOMAIN         the account's workers.dev name (owner/recover.js, update/checks.js)
//   TEST_VERSION_ID        the version running, which Cloudflare would say (owner/recover.js)
//   TEST_WORKER            "account:script" of the Worker an update changes (update/deploy.js whichWorker)
//   TEST_HEALTH_URL        where an update checks the new version answers (update/auto.js)
//   TEST_HEALTH_MS         how long it waits for that (update/auto.js)
//   TEST_SITE_URL          the installer's new site (central/)
// Shorter times and smaller limits (applyTestSettings, at the start of every request; or read where they're used):
//   TEST_SLOW_SECONDS      a slow identity change's wait (signed/identitychain.js)
//   TEST_CLOSE_SECONDS     how long a closed group goes on answering (copies/predicates.js)
//   TEST_LIMITS            daily limits, as "calls=40,records=3"; TEST_DAY_SECONDS, their day (base/limits.js)
//   TEST_SENT_SECONDS      how often what the owner sent is checked again (friends/sentchecks.js)
//   TEST_CHECK_EVERYONE    friends' checks look at every friend each round (app.js)
//   TEST_SELF_HOSTED       local sites that act self-hosted (base/hosting.js)
//   /_test/fail            a request that fails on purpose (app.js)
// The scale test (test/scale) has its own two-setting gate, TEST_SCALE on a self-hosted site: base/timing.js scaleTest.
import { testSlowSeconds } from "../signed/identitychain.js";
import { testCloseSeconds } from "../copies/predicates.js";
import { testLimits } from "./limits.js";

/** Whether this is a local test site (ALLOW_LOCAL_SITES=1). Alone, enough only for hooks that send nothing anywhere. */
export function localTestSite(env) {
  return env?.ALLOW_LOCAL_SITES === "1";
}

/**
 * Whether test stand-ins may be used: a local test site AND this site running on this computer (`origin`, its
 * address, on localhost).
 */
export function testingHere(env, origin) {
  try {
    return localTestSite(env) && ["localhost", "127.0.0.1"].includes(new URL(origin).hostname);
  } catch {
    return false;
  }
}

/** `env[name]` when testing here and it's set; otherwise `real`. */
export function standIn(env, origin, name, real) {
  return testingHere(env, origin) && env[name] ? env[name] : real;
}

/** `env[name]` as a positive number when testing here; otherwise null. */
export function testNumber(env, origin, name) {
  const n = Number(env?.[name]);
  return testingHere(env, origin) && n > 0 ? n : null;
}

/** The shorter times and smaller limits a local test site asks for, set for this request (app.js handle). */
export function applyTestSettings(env) {
  if (!localTestSite(env)) return;
  if (env.TEST_SLOW_SECONDS) testSlowSeconds(Number(env.TEST_SLOW_SECONDS));
  if (env.TEST_CLOSE_SECONDS) testCloseSeconds(Number(env.TEST_CLOSE_SECONDS));
  testLimits(env);
}
