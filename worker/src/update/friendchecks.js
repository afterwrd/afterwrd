// Friends' automatic checks (docs/security-and-install-plan.md, section 7): the network checking itself, with no one
// present. A site whose owner allows it keeps a lasting, read-only grant from Cloudflare (Background Access to read
// its Workers' code, and nothing else: no database, no account settings, no audit log) and hands any friend's site
// that asks a one-hour access token from it. That friend's site checks the code and setup against the signed list of
// releases (releases.js), and every version uploaded since its last check against the signed releases' etags, so
// "upload something else, then switch back before the check" shows. Friends' sites choose when (a few checks a week
// each, the friend checked least recently first, and soon after an update when asked), so a tampered site can't pick
// friendly checkers or stop being checked: refusing, again and again, shows too.
//
// The site checked (its owner, signed in):
//   GET  /_cloudflare/checks-start    a PKCE secret in a short cookie, and the page before Cloudflare's (or, ?straight=1,
//                                     just after automatic updates' Allow, straight there), which asks for
//                                     `offline_access workers-scripts.content_read` only (cloudflare.js allowLink)
//   GET  /_cloudflare/checks-done     back through the relay: posts the code to…
//   POST /_cloudflare/checks-finish   swaps it for a refresh token, kept in the outbox's vault (never in the site's database)
//   POST /_admin/checks/let-off       forgets it (and says to Revoke in Cloudflare too)
//   POST /_admin/checks/let-later     "Not now" on Home's offer
// Friends' sites, in signed calls (friendcalls.js):
//   POST /_p/check-token    {type: "CheckToken"}: an access token for a check (a few a day; the same token, while it
//                           has long enough left, so friends checking at once don't end each other's)
//   POST /_p/check-soon     {type: "CheckSoon"}: their site was just updated; please check it soon
//   POST /_p/check-failed   {type: "CheckFailed", site, version, found}: their check of this site found something
//   POST /_p/checked        {type: "Checked", site, version}: it passed
// The checking site: runFriendChecks(), after the daily automatic-update run, has each part of a check done by a
// request to its own address (auto.js step(), so each gets the free plan's 50 outside calls): "fc-site" (the code and
// setup: checks.js checkSite), "fc-versions" (every upload since the last check), "fc-files" (the site files). It
// needs automatic updates on (their schedule and the steps' key). The owner can stop it:
//   POST /_admin/checks/checking-off, /checking-on
//   POST /_admin/checks/found/<id>/seen   puts a finding away on Home
import { vault } from "../base/objects.js";
import pkg from "../../package.json";
import { allowLink, allowPage, CLIENT_ID, CODE_RE, donePage, exchangeCode, grantClient, oneRefresh, testingHere } from "./cloudflare.js";
import { autoState, backgroundToken, listForward, releasesBase, SETUP_DONE, step, whichWorker } from "./auto.js";
import { triedToday, withKept, workOut } from "./fingerprints.js";
import { checkSite, filesThroughCode, cloudflareReader, siteFiles, siteIn, storageElsewhere } from "./checks.js";
import { callFriend } from "../signed/calls.js";
import { signedList } from "./releases.js";
import { onCloudflare } from "../base/hosting.js";
import { knownLatest } from "./update.js";
import { DAY, htmlResponse, json, now, readCookie, sha256Hex, withCookie, readJson } from "../base/util.js";
import { getSetting, getSettingStatement, removeSetting, SETTING, setSetting, setSettingIfNone } from "../base/settings.js";
import { friendSql } from "../copies/predicates.js";
import { logError } from "../base/errors.js";
import { takeLog } from "../base/counted.js";

export const CHECK_SCOPES = "offline_access workers-scripts.content_read";
const TOKEN_ENDPOINT = "https://dash.cloudflare.com/oauth2/token";
const GRANT_KEY = SETTING.checkGrant; // settings: {on, since, problem}
const CHECKING_KEY = SETTING.friendChecking; // settings: {off}
const START_COOKIE = "cf_checks";
const START_SECONDS = 600;
const TOKEN_LEFT = 2400; // a token handed out still has at least this long to run (a check takes a few minutes)
const PER_FRIEND_DAY = 2; // tokens handed to one friend's site a day…
const ALL_DAY = 12; // …and to all of them
const CHECKS_PER_WEEK = 3; // regular checks this site makes of its friends' sites (so each site gets about as many)
const SOON = 2; // friends' "please check soon" taken on one run
const SOON_DAYS = 3;
const VERSIONS_MAX = 30; // uploads looked at in one check
const REFUSALS = 3; // checks in a row a friend's site wouldn't allow before Home says so
const BUSY_REFUSALS = 5; // …or said it was busy, every time (all of those KEEP keeps)
const KEEP = 5; // results kept for each friend
// What friends' checks found (of this site, or of a friend's) is on Home as well as the Update page only when this is
// on. Off since 3.0.0 (Ste, 19 Dec 2026): Cloudflare changed how it fingerprints code twice in December, and every
// site that updated afterwards looked tampered with on its friends' Home pages. Back on once fingerprints worked out
// by each site (fingerprints.js) have proved themselves through a real change.
export const CHECK_WARNINGS_ON_HOME = false;
const VERSION_RE = /^\d{1,4}\.\d{1,4}\.\d{1,4}$/; // a release's version, as a friend's site may send one
const REPORT_WITHIN = 7200; // a friend's site's report counts only this long after this site handed it a token

const setting = async (db, key) => {
  const raw = await getSetting(db, key).catch(() => null);
  return raw ? JSON.parse(raw) : {};
};
// Merged in one statement (JSON merge patch: null removes a field), as auto.js does.
const saveSetting = (db, key, change) => db.prepare(`INSERT INTO settings (key, value) VALUES (?1, json_patch('{}', ?2))
  ON CONFLICT(key) DO UPDATE SET value = json_patch(settings.value, ?2)`).bind(key, JSON.stringify(change)).run();

// --- the site checked: allowing it, and handing out tokens ---------------------------------------------------------

/** Whether friends' sites can check this one by themselves, for the Update page: {on, since, problem}. */
export const checkGrant = (db) => setting(db, GRANT_KEY);

/** The owner allowing the read-only grant: GET /_cloudflare/checks-start, /checks-done, POST /checks-finish. Null otherwise. */
export async function handleChecksConnect(request, env, url) {
  const path = url.pathname.slice("/_cloudflare".length);
  if (request.method === "GET" && path === "/checks-start") {
    const from = request.headers.get("Sec-Fetch-Site");
    if (from && from !== "same-origin" && from !== "none") return json({ error: "Start from your own site." }, 403);
    const { verifier, state, link } = await allowLink(`${url.origin}/_cloudflare/checks-done`, CHECK_SCOPES);
    // Straight after automatic updates (auto.js), whose page said what both are: on to Cloudflare. During a new site's
    // setup it ends at SETUP_DONE, allowed or not.
    const setup = url.searchParams.get("setup") === "1";
    const cookie = `${START_COOKIE}=${state}.${verifier}${setup ? ".setup" : ""}; Path=/_cloudflare; Max-Age=${START_SECONDS}; HttpOnly; Secure; SameSite=Lax`;
    if (url.searchParams.get("straight") === "1") return withCookie(Response.redirect(link.toString(), 302), cookie);
    return withCookie(htmlResponse(allowPage("checks", link, url.host)), cookie);
  }
  if (request.method === "GET" && path === "/checks-done") {
    const setup = (readCookie(request, START_COOKIE) ?? "").endsWith(".setup");
    return htmlResponse(donePage("/_cloudflare/checks-finish", { carryOn: setup ? SETUP_DONE : null }));
  }
  if (request.method === "POST" && path === "/checks-finish") {
    const clear = `${START_COOKIE}=; Path=/_cloudflare; Max-Age=0; HttpOnly; Secure; SameSite=Lax`;
    const [state, verifier, setup] = (readCookie(request, START_COOKIE) ?? "").split(".");
    const body = await readJson(request);
    if (!state || !verifier) return withCookie(json({ error: "This has expired. Start again from your Update page." }, 400), clear);
    if (body.state !== state) return withCookie(json({ error: "That isn't what this site started. Start again." }, 400), clear);
    if (typeof body.code !== "string" || !CODE_RE.test(body.code)) return withCookie(json({ error: "Cloudflare didn't send a code." }, 400), clear);
    try {
      await letOn(env, await exchangeCode(env, body.code, verifier, url.origin));
    } catch (error) {
      return withCookie(json({ error: error.message }, 400), clear);
    }
    return withCookie(json({ back: setup === "setup" ? SETUP_DONE : "/_admin/update#check" }), clear);
  }
  return null;
}

async function letOn(env, data) {
  if (typeof data.refresh_token !== "string" || !CODE_RE.test(data.refresh_token)) {
    throw new Error("Cloudflare didn't give background access, so friends' sites still can't check yours by themselves. Try again, and leave Background Access ticked.");
  }
  // Only ever the read-only grant: anything broader isn't kept, as it would be handed to friends' sites.
  // Cloudflare always says what it gave; an answer that doesn't isn't trusted.
  const granted = typeof data.scope === "string" ? data.scope.split(/\s+/).filter(Boolean) : null;
  if (!granted || granted.some((scope) => !CHECK_SCOPES.split(" ").includes(scope))) {
    throw new Error("Cloudflare gave more access than a check needs, so it wasn't kept. Nothing has changed.");
  }
  const box = vault(env);
  await box.keepSecret("check_refresh", data.refresh_token);
  await box.keepSecret("check_client", CLIENT_ID); // renewed with the app it was given to (cloudflare.js grantClient)
  await box.keepSecret("check_access", null);
  await saveSetting(env.DB, GRANT_KEY, { on: true, since: now(), problem: null });
  await removeSetting(env.DB, ATTEMPTS_KEY).run();
}

// Friends' sites that asked to check this one while it didn't let them: settings check_attempts, {<connection id>: when},
// kept so the owner can see their friends are trying (the Update page, and Home's one reminder). At most one write a
// day for each friend, so a site asking over and over can't wear out this one's database.
const ATTEMPTS_KEY = SETTING.checkAttempts;
const ATTEMPTS_DAYS = 14;

async function noteTurnedDown(db, connectionId) {
  const at = now();
  const path = `$."${Number(connectionId)}"`;
  await db.batch([
    setSettingIfNone(db, ATTEMPTS_KEY, "{}"),
    db.prepare("UPDATE settings SET value = json_set(value, ?1, ?2) WHERE key = ?4 AND COALESCE(json_extract(value, ?1), 0) < ?3")
      .bind(path, at, at - DAY, ATTEMPTS_KEY),
  ]);
}

/** Friends whose sites tried to check this one lately, while it didn't let them: [{name, at}], newest first. */
export async function checkAttempts(db) {
  const tried = await setting(db, ATTEMPTS_KEY);
  const since = now() - ATTEMPTS_DAYS * DAY;
  const ids = Object.entries(tried).filter(([, at]) => Number(at) > since).map(([id]) => Number(id)).filter(Number.isSafeInteger);
  if (!ids.length) return [];
  const { results } = await db.prepare(`SELECT id, name FROM connections WHERE id IN (SELECT value FROM json_each(?))
    AND ${friendSql()}`).bind(JSON.stringify(ids)).all();
  return results.map((r) => ({ name: String(r.name), at: Number(tried[r.id]) })).sort((a, b) => b.at - a.at);
}

// Home's one reminder (views/home.js) that the site can look after itself, for an owner who didn't allow both lasting
// permissions: shown once the site is a few days old, and never again after "Not now" (settings look_after_reminded).
const REMIND_AFTER_DAYS = 3;

/** What Home's reminder offers: {auto, checks, attempts} for the ones not allowed yet, or null for no reminder. */
export async function lookAfterReminder(db, auto, grant, facts = null) {
  if ((auto.on || auto.problem) && (grant.on || grant.problem)) return null;
  const { seen, since } = facts ?? await lookAfterFacts(db);
  if (seen || !since || since > now() - REMIND_AFTER_DAYS * DAY) return null;
  return { auto: !auto.on && !auto.problem, checks: !grant.on && !grant.problem, attempts: grant.on ? [] : await checkAttempts(db) };
}

/**
 * What the reminder goes on, besides auto and grant: whether it's been put off, and when the first passkey was made.
 * Home looks it up alongside everything else rather than after.
 * @returns {Promise<{ seen: boolean, since: number | null }>}
 */
export async function lookAfterFacts(db) {
  const [seen, first] = await db.batch([
    getSettingStatement(db, SETTING.lookAfterReminded),
    db.prepare("SELECT MIN(created_at) AS at FROM credentials"),
  ]);
  const since = /** @type {{ at: number | null } | undefined} */ (first.results?.[0])?.at ?? null;
  return { seen: Boolean(seen.results?.length), since };
}

/** "Not now" on Home's reminder: it isn't shown again. */
export async function lookAfterLater(db) {
  await setSettingIfNone(db, SETTING.lookAfterReminded, String(now())).run();
}

/** "Not now" on Home's offer (the Update page still has it). */
export const laterChecks = (db) => saveSetting(db, GRANT_KEY, { later: now() });

/** POST /_admin/checks/let-off: forgets the grant (the owner should Revoke it in Cloudflare too). */
export async function letOff(env) {
  await vault(env).keepSecret("check_refresh", null);
  await vault(env).keepSecret("check_access", null);
  await saveSetting(env.DB, GRANT_KEY, { on: false, problem: null });
}

/**
 * A friend's site asking for a token to check this one (POST /_p/check-token). Returns [body, status].
 * @returns {Promise<import("../base/util.js").Answer>}
 */
export async function giveCheckToken(env, url, peer, body) {
  if (body?.type !== "CheckToken") return [{ error: "That isn't a request for a check." }, 400];
  if (!(await checkGrant(env.DB)).on) {
    await noteTurnedDown(env.DB, peer.id);
    return [{ error: "This site doesn't let friends' sites check it by themselves.", off: true }, 409];
  }
  const at = now();
  // Counted in the same statement as the insert, so requests sent all at once can't slip past.
  const row = await takeLog(env.DB, { table: "check_tokens", value: Number(peer.id), at, keep: 2 * DAY,
    perKey: [PER_FRIEND_DAY, DAY], overall: [ALL_DAY, DAY] });
  if (!row) return [{ error: "That's enough checks for today. Try again tomorrow." }, 429];
  const access = await checkAccess(env, url.origin);
  if (!access) return [{ error: "This site's owner needs to let friends' sites check it again.", off: true }, 409];
  return [{ token: access.token, until: access.until }, 200];
}

/**
 * An access token from the read-only grant with long enough left to run, the one already handed out if it has (a
 * refresh ends the previous token, which would cut short a check under way), else a new one. Null if there's no grant
 * or Cloudflare refuses it (then it's forgotten, and the Update page says so).
 */
async function checkAccess(env, origin) {
  const box = vault(env);
  const kept = async () => {
    let access = null;
    try { access = JSON.parse((await box.secret("check_access")) ?? "null"); } catch {}
    return typeof access?.token === "string" && access.until - now() > TOKEN_LEFT ? access : null;
  };
  // One refresh at a time (cloudflare.js oneRefresh): a second ask meanwhile waits, then takes what the first kept.
  return (await kept()) ?? oneRefresh(env.DB, "check", async () => (await kept()) ?? refreshCheck(env, origin, box));
}

/** A new access token from the read-only grant's refresh token (checkAccess, one at a time), kept; or null. */
async function refreshCheck(env, origin, box) {
  const refresh = await box.secret("check_refresh");
  if (!refresh) return null;
  const endpoint = testingHere(env, origin) && env.OAUTH_TOKEN_URL ? env.OAUTH_TOKEN_URL : TOKEN_ENDPOINT;
  const response = await fetch(endpoint, {
    method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ grant_type: "refresh_token", refresh_token: refresh, client_id: grantClient(await box.secret("check_client")) }),
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok || typeof data.access_token !== "string" || !CODE_RE.test(data.access_token)) {
    if (response.status === 400 || response.status === 401) {
      await letOff(env);
      await saveSetting(env.DB, GRANT_KEY, { problem: "Cloudflare no longer allows it (it may have been removed under Connected Applications)." });
    }
    return null;
  }
  // The new refresh token first: the old one may not work again.
  if (typeof data.refresh_token === "string" && CODE_RE.test(data.refresh_token)) await box.keepSecret("check_refresh", data.refresh_token);
  // Only read access is ever handed to a friend's site: a refreshed token whose stated scope is any wider isn't
  // (security review 2026-11 L19), as when the grant was first kept.
  const granted = typeof data.scope === "string" ? data.scope.split(/\s+/).filter(Boolean) : null;
  if (granted && granted.some((scope) => !CHECK_SCOPES.split(" ").includes(scope))) return null;
  const access = { token: data.access_token, until: now() + (Number(data.expires_in) > 0 ? Math.min(Number(data.expires_in), 3600) : 3600) };
  await box.keepSecret("check_access", JSON.stringify(access));
  return access;
}

/** After an update: two friends, picked at random, are asked to check soon. Best effort. */
export async function askFriendsToCheckSoon(env, origin) {
  if (!(await checkGrant(env.DB)).on) return;
  const { results } = await env.DB.prepare(`SELECT origin FROM connections WHERE ${friendSql()} ORDER BY RANDOM() LIMIT 20`).all();
  for (const friend of results.filter((f) => onCloudflare(f.origin, env)).slice(0, 2)) { // self-hosted ones can't check
    await callFriend(env, origin, friend.origin, "/_p/check-soon", { timeout: 5000, body: { type: "CheckSoon" } }).catch(() => {});
  }
}

// What a friend's check can say it found, as codes: the words are this site's own (a friend's site can't put text
// of its choosing on Home).
const FOUND = {
  missing: "The Cloudflare account it was given has no Worker for your site.",
  several: "More than one Cloudflare account it was given has a Worker for your site.",
  unreadable: "Cloudflare wouldn't hand over your site's code.",
  code: "Your site's code isn't the published afterwrd release it says it is.",
  serving: "The code serving your site's visitors isn't the signed afterwrd release.",
  unsigned: "Your site says it's a release that isn't signed with afterwrd's own key.",
  upload: "Since the last check, something other than a signed afterwrd release was uploaded or made live as your site's code.",
  "too-many": "There were too many uploads to your site's code since the last check to look at them all.",
  account: "The Cloudflare account it was given isn't the one at your site's address.",
  setup: "Your site isn't set up the way afterwrd sets it up (what it's connected to, or where its requests and logs go).",
  files: "Cloudflare hands out some of your site's files without its code checking them first.",
  unread: "Twice running, Cloudflare didn't hand over another Worker in your Cloudflare account, so it couldn't make sure that Worker isn't connected to your site's database.",
};

/**
 * A friend's site saying it checked this one and found it genuine (POST /_p/checked). Returns [body, status].
 * It's their word, as a friend: it only changes what this site suggests to its owner, and says who it came from.
 * @returns {Promise<import("../base/util.js").Answer>}
 */
export async function receiveChecked(env, url, peer, body) {
  if (body?.type !== "Checked" || body.site !== url.origin) return [{ error: "That isn't a check of this site." }, 400];
  return takeCheckReport(env, peer, body, null);
}

/**
 * A friend's check of this site that found something (POST /_p/check-failed). Returns [body, status].
 * @returns {Promise<import("../base/util.js").Answer>}
 */
export async function receiveCheckFailed(env, url, peer, body) {
  if (body?.type !== "CheckFailed" || body.site !== url.origin) return [{ error: "That isn't a check of this site." }, 400];
  const problems = [...new Set((Array.isArray(body.found) ? body.found : []).filter((code) => Object.hasOwn(FOUND, code)))]
    .slice(0, 6).map((code) => FOUND[code]);
  if (!problems.length) return [{ error: "It doesn't say what was found." }, 400];
  return takeCheckReport(env, peer, body, problems);
}

/**
 * What a friend's site said its check of this one found, kept (`problems`: null for a pass). Only from a friend's site
 * this one handed a token to lately: one that hasn't checked can't say it found the site genuine, or found anything
 * (security review 2026-12 J1).
 * @returns {Promise<import("../base/util.js").Answer>}
 */
async function takeCheckReport(env, peer, body, problems) {
  const handed = await env.DB.prepare("SELECT 1 FROM check_tokens WHERE connection_id = ? AND at > ?").bind(peer.id, now() - REPORT_WITHIN).first();
  if (!handed) return [{ error: "This site didn't hand your site a token to check it with." }, 403];
  const version = typeof body.version === "string" && VERSION_RE.test(body.version) ? body.version : null;
  await keepChecked(env.DB, peer.id, peer.name, version, problems);
  return [{ ok: true }, 200];
}

/**
 * A check of this site, kept: a friend's (`connectionId`, `name`), or the owner's own (both null). At most once an hour
 * from one friend (a real check takes a while, and each is told once), so a site saying it over and over can't wear
 * out this one's database; the newest ten kept (pruneChecked).
 * @param {D1Database} db @param {number | null} connectionId @param {string | null} name @param {string | null} version
 * @param {string[] | null} [problems] what it found, or null for a pass
 */
export async function keepChecked(db, connectionId, name, version, problems = null) {
  const at = now();
  await db.batch([
    db.prepare(`INSERT INTO checked (connection_id, name, version, checked_at, problems) SELECT ?1, ?2, ?3, ?4, ?5
      WHERE ?1 IS NULL OR NOT EXISTS (SELECT 1 FROM checked WHERE connection_id = ?1 AND checked_at > ?4 - 3600)`)
      .bind(connectionId, name, version, at, problems && JSON.stringify(problems)),
    pruneChecked(db),
  ]);
}

/** This site's newest check that passed, as { name (null: the owner's own), version, checked_at }, or null if there's none. */
export const lastChecked = (db) => db.prepare("SELECT name, version, checked_at FROM checked WHERE problems IS NULL ORDER BY id DESC LIMIT 1").first();

// A check that found something other than a signed release uploaded or made live: something that happened, not how the
// site is now, so the next check (which starts after it) passes. It stays until the owner puts it away, or a brief swap
// of the site's code, put back before the next check, would show for only a day or so.
const LASTING = (c) => `EXISTS (SELECT 1 FROM json_each(${c}problems) WHERE value = '${FOUND.upload.replaceAll("'", "''")}')`;
const PASSED_SINCE = `EXISTS (SELECT 1 FROM checked p WHERE p.problems IS NULL AND p.checked_at > c.checked_at
  AND (p.connection_id = c.connection_id OR p.connection_id IS NULL))`;
const AWAY = (key) => `COALESCE((SELECT CAST(value AS INTEGER) FROM settings WHERE key = '${key}'), 0)`;

/**
 * Keeps the newest ten checks of this site (passes and findings); always the newest that found an upload; and each
 * friend's newest finding that no check of theirs (or the owner's) has passed since: so other friends' passes can't
 * push a finding out before the owner's seen it, or its own friend has found the site well again (2026-12 J1).
 */
export const pruneChecked = (db) => db.prepare(`DELETE FROM checked WHERE id NOT IN (SELECT id FROM checked ORDER BY id DESC LIMIT 10)
  AND id != COALESCE((SELECT MAX(id) FROM checked c WHERE problems IS NOT NULL AND ${LASTING("c.")}), 0)
  AND NOT (problems IS NOT NULL AND connection_id IS NOT NULL
    AND id = (SELECT MAX(x.id) FROM checked x WHERE x.problems IS NOT NULL AND x.connection_id = checked.connection_id)
    AND NOT EXISTS (SELECT 1 FROM checked p WHERE p.problems IS NULL AND p.checked_at > checked.checked_at
      AND (p.connection_id = checked.connection_id OR p.connection_id IS NULL)))`);

/**
 * The newest friend's check of this site that found something, if no friend's check since has passed (or, for an
 * upload, whether or not one has), and the owner hasn't put it away: {id, name, version, checked_at, problems: [words],
 * stale, lasting, passed}, or null. For Home and the Update page. It may be put away when `stale` (it checked an older
 * afterwrd than this site runs now: it'll be checked again), or when `lasting` (it found an upload) and `passed` (a
 * check since has found the site as released).
 */
export async function lastFailure(db) {
  const row = await db.prepare(`SELECT id, name, version, checked_at, problems, ${LASTING("c.")} AS lasting, ${PASSED_SINCE} AS passed
    FROM checked c WHERE problems IS NOT NULL
    AND (CASE WHEN ${LASTING("c.")} THEN c.id > ${AWAY("check_upload_away")}
      ELSE NOT ${PASSED_SINCE} AND c.id > ${AWAY("check_failure_away")} END)
    ORDER BY id DESC LIMIT 1`).first();
  return row ? { ...row, problems: JSON.parse(row.problems), stale: Boolean(row.version) && row.version !== pkg.version,
    lasting: Boolean(row.lasting), passed: Boolean(row.passed) } : null;
}

/**
 * "Put it away" on Home's note of a friend's check: of an older afterwrd, or one that found an upload, once a check since
 * has passed. A current finding stays until a check passes. An upload's note has its own setting, so putting away
 * another note never hides one.
 */
export async function failureAway(db, id) {
  const last = await lastFailure(db);
  if (!last || last.id !== id || !(last.stale || (last.lasting && last.passed))) return false;
  await setSetting(db, last.lasting ? SETTING.checkUploadAway : SETTING.checkFailureAway, String(id)).run();
  return true;
}

// --- the checking site --------------------------------------------------------------------------------------------

/**
 * A friend's site saying it was just updated (POST /_p/check-soon). Returns [body, status].
 * @returns {Promise<import("../base/util.js").Answer>}
 */
export async function receiveCheckSoon(env, peer, body) {
  if (body?.type !== "CheckSoon") return [{ error: "That isn't a request for a check." }, 400];
  if ((await setting(env.DB, CHECKING_KEY)).off) return [{ ok: true }, 200];
  await env.DB.prepare(`INSERT INTO check_soon (connection_id, at) VALUES (?1, ?2)
    ON CONFLICT (connection_id) DO UPDATE SET at = excluded.at`).bind(peer.id, now()).run();
  return [{ ok: true }, 200];
}

/** Whether this site checks its friends' sites by itself (it does, with automatic updates on, unless turned off). */
export const checkingFriends = async (db) => !(await setting(db, CHECKING_KEY)).off;
export const setCheckingFriends = (db, on) => saveSetting(db, CHECKING_KEY, { off: !on });

/**
 * After the daily automatic-update run: checks the friends' sites that are due. `everyone` (tests only): every
 * friend not checked in the last day, rather than about three a week.
 */
export async function runFriendChecks(env, origin, { everyone = false } = {}) {
  const state = await autoState(env.DB);
  if (!(await checkingFriends(env.DB)) || !state.on) return;
  // Without this site's own signed list (or with one older than it's seen), there's nothing to compare with: no
  // friend is asked, so none is wrongly said to have refused.
  const list = await signedList(env, origin);
  if (!list || !(await listForward(env.DB, list, state))) return;
  for (const friend of await whoToCheck(env, everyone)) {
    try {
      await checkFriend(env, origin, friend, list);
    } catch (error) {
      logError(`Checking ${friend.origin}`, error);
    }
  }
}

async function whoToCheck(env, everyone) {
  const db = env.DB;
  const at = now();
  // Only friends' sites on Cloudflare: a self-hosted one can't be checked (hosting.js), so it's never asked, and never
  // counted as refusing.
  const { results: found } = await db.prepare(`SELECT c.id, c.name, c.origin,
      (SELECT MAX(checked_at) FROM friend_checks f WHERE f.connection_id = c.id) AS last,
      (SELECT at FROM check_soon s WHERE s.connection_id = c.id) AS soon
    FROM connections c WHERE ${friendSql("c")}`).all();
  const friends = found.filter((f) => onCloudflare(f.origin, env));
  const rested = (f) => !f.last || f.last < at - DAY; // never the same friend twice in a day
  const picked = friends.filter((f) => f.soon && f.soon > at - SOON_DAYS * DAY && f.soon > (f.last ?? 0) && rested(f))
    .sort((a, b) => a.soon - b.soon).slice(0, SOON);
  if (everyone) picked.push(...friends.filter((f) => rested(f) && !picked.includes(f)));
  else if (Math.random() < CHECKS_PER_WEEK / 7) {
    // The friend this site checked least recently (or never), a random one of those if several.
    const due = friends.filter((f) => rested(f) && !picked.includes(f))
      .map((f) => ({ f, r: Math.random() })).sort((a, b) => (a.f.last ?? 0) - (b.f.last ?? 0) || a.r - b.r);
    if (due[0]) picked.push(due[0].f);
  }
  await db.prepare("DELETE FROM check_soon WHERE at < ?").bind(at - SOON_DAYS * DAY).run();
  for (const f of picked) await db.prepare("DELETE FROM check_soon WHERE connection_id = ?").bind(f.id).run();
  return picked;
}

async function checkFriend(env, origin, friend, list) {
  // Counted from before asking, so an upload made once their site knows a check is coming is looked at next time.
  const startedAt = now();
  // Whatever happens is kept: a site that keeps refusing (or keeps failing to be checked) shows on Home after a few.
  const refused = (why, more = {}) => keep(env.DB, friend, "couldn't check", { site: friend.origin, why: String(why).slice(0, 300), startedAt, ...more });
  let token;
  try {
    token = (await callFriend(env, origin, friend.origin, "/_p/check-token", { body: { type: "CheckToken" } })).token;
  } catch (error) {
    // Busy (429: its checks for today are used up, perhaps by other friends' sites, or it's past its day's allowance):
    // kept as busy, which Home says only after more of them in a row than refusals (BUSY_REFUSALS), as a site that's
    // only ever "busy" is one that can't be checked.
    return refused(error.message, { off: error.status === 409 || error.status === 404, ...(error.status === 429 && { busy: true }) });
  }
  if (typeof token !== "string" || !CODE_RE.test(token)) return refused("It didn't hand over a token.");
  const since = await lastComplete(env.DB, friend.id);
  let result;
  // Releases whose fingerprint this check worked out again and found Cloudflare now gives differently.
  const changed = [];
  try {
    ({ result } = await step(env, origin, { step: "fc-site", token, site: friend.origin }));
    // What's serving doesn't match the release's fingerprint: Cloudflare may have changed how it works them out since
    // it was signed. Worked out again in this site's own account, and if that's new, looked at again with it.
    if (result.servingMismatch && result.version && (await workOutAgain(env, origin, list, [result.version], changed))) {
      ({ result } = await step(env, origin, { step: "fc-site", token, site: friend.origin }));
    }
    if (!result.problem && !result.tieFailed) {
      const versions = () => step(env, origin, { step: "fc-versions", token, site: friend.origin, account: result.accountId, script: result.script, since });
      result.versions = await versions();
      // The same for uploads since the last check whose code isn't a signed release's as far as is known here: the
      // release it runs now and the newest are worked out again (whichever weren't today), and the uploads looked at again.
      if (result.versions.unknown?.some((u) => !u.files && !u.wired)
        && (await workOutAgain(env, origin, list, [result.version, [...list.releases.keys()][0]], changed))) {
        result.versions = await versions();
      }
      if (result.version && result.code === "matches") {
        result.files = (await step(env, origin, { step: "fc-files", site: friend.origin, version: result.version })).problems;
        result.problems.push(...result.files);
      }
    }
  } catch (error) {
    // Their token stopped working partway, say: not a finding, but it counts towards refusing.
    return refused(`The check couldn't finish: ${error.message}`);
  }
  delete result.accountId;
  delete result.audit; // an automatic check doesn't read the audit log
  if (changed.length) result.fingerprintsChanged = changed;
  // Another Worker in their account that couldn't be read: looked at again soon (verdictOf), and a finding only if the
  // last check that got through couldn't read one either, so a Worker can't stay out of sight by being unreadable.
  if (result.unread?.length) {
    const before = await env.DB.prepare(`SELECT json_extract(result, '$.unread') IS NOT NULL AS unread FROM friend_checks
      WHERE connection_id = ? AND verdict != 'couldn''t check' ORDER BY id DESC LIMIT 1`).bind(friend.id).first();
    if (before?.unread) result.unreadAgain = true;
  }
  result.automatic = true;
  result.startedAt = startedAt;
  // Only a check that looked at every upload in the right account moves "since the last check" on (and one that
  // couldn't look at them all, as far as it got: versions.upTo).
  result.complete = !result.problem && !result.tieFailed && Boolean(result.versions) && !result.versions.more && !result.versions.none;
  const found = verdictOf(result);
  await keep(env.DB, friend, found, result);
  // Not finished, with nothing wrong in what it looked at: their site isn't told (there's nothing to say yet), and
  // theirs is checked again soon, from where this one got to (after this check: whoToCheck takes a "soon" newer than
  // the last check, and never the same friend twice in a day).
  if (found === "not finished") {
    await env.DB.prepare(`INSERT INTO check_soon (connection_id, at) VALUES (?1, ?2)
      ON CONFLICT (connection_id) DO UPDATE SET at = excluded.at`).bind(friend.id, now() + 1).run();
    return;
  }
  // Their site is told either way: a pass (as for a check by link), or what was found, as codes.
  const tell = found === "all good"
    ? { path: "/_p/checked", body: { type: "Checked", site: friend.origin, version: result.version } }
    : { path: "/_p/check-failed", body: { type: "CheckFailed", site: friend.origin, version: result.version ?? null, found: findingCodes(result) } };
  await callFriend(env, origin, friend.origin, tell.path, { timeout: 5000, body: tell.body }).catch(() => {});
}

/**
 * Works out again (the fc-fingerprint step, at most once a day a release) the fingerprints of `versions` that are in the
 * signed list, noting in `changed` those Cloudflare now gives differently from the signed one. Whether any did: only
 * then is there anything new to look again with. Never in the way of the check: trouble is logged, not reported.
 */
async function workOutAgain(env, origin, list, versions, changed) {
  let any = false;
  for (const version of new Set(versions.filter((v) => v && list.releases.has(v)))) {
    if (changed.includes(version) || (await triedToday(env.DB, version))) continue;
    try {
      const { differs } = await step(env, origin, { step: "fc-fingerprint", version });
      if (differs) {
        changed.push(version);
        any = true;
      }
    } catch (error) {
      logError(`Working out afterwrd ${version}'s fingerprint`, error);
    }
  }
  return any;
}

/**
 * Where this site's next check of friend `connectionId` starts looking at uploads: when its last check all the way
 * through started, or how far one that couldn't look at them all got, whichever is later; or 0.
 */
async function lastComplete(db, connectionId) {
  const row = await db.prepare(`SELECT MAX(CASE WHEN json_extract(result, '$.complete') = 1 THEN json_extract(result, '$.startedAt')
      ELSE json_extract(result, '$.versions.upTo') END) AS at FROM friend_checks
    WHERE connection_id = ? AND (json_extract(result, '$.complete') = 1 OR json_extract(result, '$.versions.upTo') IS NOT NULL)`)
    .bind(connectionId).first();
  return Number(row?.at) || 0;
}

/** What a check found, as FOUND codes, for the site checked. @param {CheckResult} r @returns {string[]} */
function findingCodes(r) {
  const codes = new Set();
  if (["missing", "several", "unreadable"].includes(r.problem)) codes.add(r.problem);
  if (r.code === "different") codes.add("code");
  if (r.servingMismatch || r.servingUnconfirmed) codes.add("serving");
  if (r.unsigned) codes.add("unsigned");
  if (r.tieFailed) codes.add("account");
  if ((r.versions?.unknown ?? []).length) codes.add("upload");
  if (r.versions?.more) codes.add("too-many");
  if (r.unreadAgain) codes.add("unread");
  if ((r.files ?? []).length) codes.add("files");
  const accounted = (r.files ?? []).length + [r.servingMismatch || r.servingUnconfirmed, r.unsigned, r.tieFailed].filter(Boolean).length;
  if ((r.problems ?? []).length > accounted) codes.add("setup");
  if (!codes.size) codes.add("code");
  return [...codes];
}

/**
 * "all good", "needs a look" (a token for an account without the site's Worker counts: it's not what was asked), or
 * "not finished": nothing wrong, but more uploads since the last check than one looks at, and the next carries on; or
 * another Worker in the account couldn't be read, and the next looks again (twice running is a finding: unreadAgain).
 * @param {CheckResult} r
 */
export function verdictOf(r) {
  const versions = r.versions ?? {};
  const fine = !r.problem && r.code === "matches" && !(r.problems ?? []).length && r.versions && !(versions.unknown ?? []).length
    && !r.unreadAgain;
  return !fine ? "needs a look" : versions.more && !versions.upTo ? "needs a look"
    : versions.more || r.unread?.length ? "not finished" : "all good";
}

/** @param {D1Database} db @param {{ id: number }} friend @param {string} verdict @param {CheckResult | CheckRefusal} result */
async function keep(db, friend, verdict, result) {
  await db.batch([
    db.prepare("INSERT INTO friend_checks (connection_id, checked_at, verdict, result) VALUES (?, ?, ?, ?)")
      .bind(friend.id, now(), verdict, JSON.stringify(result)),
    // The newest few, and always the newest check that got through and the newest that moved "since the last check"
    // on (complete, or as far as it got): neither that nor "has let this site check it before" may be lost to a run
    // of refusals.
    db.prepare(`DELETE FROM friend_checks WHERE connection_id = ?1 AND id NOT IN
      (SELECT id FROM friend_checks WHERE connection_id = ?1 ORDER BY id DESC LIMIT ?2)
      AND id != COALESCE((SELECT MAX(id) FROM friend_checks WHERE connection_id = ?1 AND verdict != 'couldn''t check'), 0)
      AND id != COALESCE((SELECT MAX(id) FROM friend_checks WHERE connection_id = ?1 AND (json_extract(result, '$.complete') = 1
        OR json_extract(result, '$.versions.upTo') IS NOT NULL)), 0)`)
      .bind(friend.id, KEEP),
  ]);
}

/**
 * What this site's checks of its friends' sites found, for Home and the Update page: for each friend checked, the
 * newest result ({id, connection_id, name, checked_at, verdict, result, seen_at, refusals}), newest first. `result` is
 * a CheckRefusal when the verdict is "couldn't check", else a CheckResult.
 * @returns {Promise<FriendCheck[]>}
 */
export async function friendCheckResults(db) {
  const { results } = await db.prepare(`SELECT f.id, f.connection_id, c.name, f.checked_at, f.verdict, f.result, f.seen_at
    FROM friend_checks f JOIN connections c ON c.id = f.connection_id
    WHERE f.id IN (SELECT MAX(id) FROM friend_checks GROUP BY connection_id) ORDER BY f.checked_at DESC LIMIT 50`).all();
  const out = [];
  for (const r of results) {
    // How many checks in a row, newest back, their site wouldn't allow (after it had once).
    let refusals = 0;
    let busy = false; // every one of them only busy (429)
    if (r.verdict === "couldn't check") {
      const { results: recent } = await db.prepare("SELECT verdict, result FROM friend_checks WHERE connection_id = ? ORDER BY id DESC").bind(r.connection_id).all();
      const allowedOnce = recent.some((x) => x.verdict !== "couldn't check");
      refusals = allowedOnce ? recent.findIndex((x) => x.verdict !== "couldn't check") : 0; // (the newest that got through is always kept)
      busy = recent.slice(0, refusals).every((x) => { try { return JSON.parse(String(x.result)).busy === true; } catch { return false; } });
    }
    out.push({ ...r, result: JSON.parse(String(r.result)), refusals: busy && refusals < BUSY_REFUSALS ? 0 : refusals });
  }
  return out;
}

/** What Home shows: findings not put away, and friends whose sites have refused checks REFUSALS times in a row. */
export async function friendCheckAlerts(db) {
  return (await friendCheckResults(db)).filter((r) => !r.seen_at && (r.verdict === "needs a look" || r.refusals >= REFUSALS));
}

export const putAway = (db, id) => db.prepare("UPDATE friend_checks SET seen_at = ? WHERE id = ?").bind(now(), id).run();

// --- the steps, each a request of its own (auto.js handleAutoStep) --------------------------------------------------

// Site files a friend's check looks at, in a request of their own (a release has about 35 that aren't public).
const FILES_AT_MOST = 44;

/** One part of checking a friend's site: "fc-site", "fc-versions" or "fc-files". */
export async function friendCheckStep(env, origin, body) {
  const signed = await signedList(env, origin);
  if (!signed) throw new Error("The signed list of releases couldn't be read, so nothing could be compared with it.");
  // Never an older list than this site has seen (it could bring back a pulled release, or have no fingerprints).
  if (!(await listForward(env.DB, signed, await autoState(env.DB)))) throw new Error("The signed list of releases went backwards.");
  // Working a release's fingerprint out again, in this site's own account, with its own automatic-updates grant.
  if (body.step === "fc-fingerprint") {
    const release = VERSION_RE.test(body.version ?? "") ? signed.releases.get(body.version) : null;
    if (!release) throw new Error("That isn't a signed release.");
    const own = await backgroundToken(env, origin);
    if (!own) throw new Error("Automatic updates are off, so there's no way to work it out.");
    const { account } = await whichWorker(env, own, origin);
    return workOut(env.DB, own, account, releasesBase(env, origin), body.version, release);
  }
  // With the fingerprints this site has seen Cloudflare give each release in its own account (fingerprints.js).
  const list = await withKept(env.DB, signed);
  const site = siteIn(body.site, env, origin);
  if (!site) throw new Error("That isn't an afterwrd site's address.");
  if (body.step === "fc-site") {
    if (typeof body.token !== "string" || !CODE_RE.test(body.token)) throw new Error("No token.");
    return { result: await checkSite(body.token, site, env, origin, { latest: await knownLatest(env.DB), signed: list, tie: true, files: false }) };
  }
  if (body.step === "fc-versions") {
    if (typeof body.token !== "string" || !CODE_RE.test(body.token) || !/^[0-9a-f]{32}$/.test(body.account ?? "")
      || !/^[a-z0-9-]{1,63}$/.test(body.script ?? "")) throw new Error("Unknown Worker.");
    return uploadsSince(body.token, env, origin, list, body.account, body.script, Number(body.since) || 0);
  }
  if (body.step === "fc-files") {
    if (!VERSION_RE.test(body.version ?? "")) throw new Error("Unknown release.");
    const signed = list.releases.get(body.version);
    if (!signed) return { problems: [] }; // the site step has already said it isn't signed
    const releases = (testingHere(env, origin) && env.RELEASES_URL) || `https://github.com/${pkg.afterwrd.releases}/releases/download`;
    const response = await fetch(`${releases}/v${body.version}/manifest.json`, { headers: { "User-Agent": "afterwrd" } });
    const bytes = response.ok ? new Uint8Array(await response.arrayBuffer()) : null;
    if (!bytes || bytes.length > 2_000_000 || (await sha256Hex(bytes)) !== signed.manifestSha256) return { problems: ["Couldn't download the release to check its site files against."] };
    // Every one: this step's own request has room (the manifest's download, and one call a file, of the 50).
    return { problems: await siteFiles(site, JSON.parse(new TextDecoder().decode(bytes)), fetch, FILES_AT_MOST) };
  }
  throw new Error("Unknown step.");
}

/**
 * Every version of the Worker uploaded, and every one made live, since `since` (and since the first release signed
 * with its etag: earlier ones can't be told apart), each of whose code must be a signed release's:
 * {checked, unknown: [{number, at, live}], more, from, upTo?}. Putting an older upload back live makes no new version, so the
 * deployments are looked at as well as the uploads.
 */
async function uploadsSince(token, env, origin, list, account, script, since) {
  const etags = [...list.releases.values()].filter((r) => r.etags?.size);
  if (!etags.length) return { checked: 0, unknown: [], none: true };
  const known = new Set(etags.flatMap((r) => [...r.etags]));
  const from = Math.max(since, Math.min(...etags.map((r) => r.signedAt)));
  const { getJSON } = cloudflareReader(token, env, origin);
  const at = `/accounts/${account}/workers/scripts/${script}`;
  const when = (t) => Math.floor(Date.parse(t ?? "") / 1000) || 0;
  const listed = (await getJSON(`${at}/versions?per_page=100`)).result;
  const all = (Array.isArray(listed) ? listed : listed?.items ?? [])
    .map((v) => ({ id: v?.id, number: v?.number, at: when(v?.metadata?.created_on) }))
    .filter((v) => typeof v.id === "string" && /^[0-9a-f-]{36}$/.test(v.id));
  const uploads = all.filter((v) => !v.at || v.at > from); // a time that can't be read counts as recent
  // A full page whose oldest is still recent: there may be older ones than this one listing shows.
  const hidden = all.length >= 100 && all.every((v) => !v.at || v.at > from);
  let more = hidden;
  const deployed = new Map();
  for (const d of (await getJSON(`${at}/deployments`)).result?.deployments ?? []) {
    if (when(d?.created_on) && when(d.created_on) <= from) continue;
    for (const v of d?.versions ?? []) if (typeof v?.version_id === "string" && /^[0-9a-f-]{36}$/.test(v.version_id)) deployed.set(v.version_id, when(d.created_on));
  }
  const look = new Map(uploads.map((v) => [v.id, { number: v.number, at: v.at, live: deployed.has(v.id) }]));
  for (const [id, at2] of deployed) if (!look.has(id)) look.set(id, { number: all.find((v) => v.id === id)?.number ?? null, at: at2, live: true });
  if (look.size > VERSIONS_MAX) more = true;
  // Oldest first (an unreadable time first of all), so a check that can't look at them all looks at the earliest, and
  // says how far it got (`upTo`: just before the first it left) for the next to carry on from. Not when older ones may
  // be hidden from the listing: carrying on from here would skip them.
  const ordered = [...look].sort(([, a], [, b]) => a.at - b.at);
  const left = ordered[VERSIONS_MAX]?.[1].at ?? 0;
  const upTo = more && !hidden && left - 1 > from ? left - 1 : null;
  const unknown = [];
  for (const [id, v] of ordered.slice(0, VERSIONS_MAX)) {
    const resources = (await getJSON(`${at}/versions/${encodeURIComponent(id)}`)).result?.resources;
    // Its code must be a signed release's, and every request must go through it first: Cloudflare's fingerprint of
    // the code doesn't cover the site's files, or whether they're sent without the code checking them.
    if (!known.has(resources?.script?.etag)) unknown.push({ number: Number(v.number) || null, at: v.at, live: v.live });
    else if (!filesThroughCode(resources?.script_runtime)) unknown.push({ number: Number(v.number) || null, at: v.at, live: v.live, files: true });
    else if (storageElsewhere(resources?.bindings, script).length) unknown.push({ number: Number(v.number) || null, at: v.at, live: v.live, wired: true });
  }
  return { checked: Math.min(look.size, VERSIONS_MAX), unknown, more, from, ...(upTo && { upTo }) };
}

