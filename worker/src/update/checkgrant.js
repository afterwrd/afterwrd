// Friends' automatic checks, the site checked (docs/security-and-install-plan.md, section 7; the checking site is
// friendchecks.js). A site whose owner allows it keeps a lasting, read-only grant from Cloudflare (Background Access to
// read its Workers' code, and nothing else: no database, no account settings, no audit log) and hands any friend's site
// that asks a one-hour access token from it. What a friend's site then says it found is kept, for Home and the Update
// page, in this site's own words (findings.js), and a finding stays until a check passes (an upload, until put away).
//
// The owner, signed in:
//   GET  /_cloudflare/checks-start    a PKCE secret in a short cookie, and the page before Cloudflare's (or, ?straight=1,
//                                     just after automatic updates' Allow, straight there), which asks for
//                                     `offline_access workers-scripts.content_read` only (cloudflare.js allowLink)
//   GET  /_cloudflare/checks-done     back through the relay: posts the code to…
//   POST /_cloudflare/checks-finish   swaps it for a refresh token, kept in the outbox's vault (never in the site's database)
//   (the owner's buttons, letting it off, and so on: checkadmin.js)
// Friends' sites, in signed calls (friendcalls.js):
//   POST /_p/check-token    {type: "CheckToken"}: an access token for a check (a few a day; the same token, while it
//                           has long enough left, so friends checking at once don't end each other's)
//   POST /_p/check-failed   {type: "CheckFailed", site, version, found}: their check of this site found something
//   POST /_p/checked        {type: "Checked", site, version}: it passed
import { vault } from "../base/objects.js";
import pkg from "../../package.json";
import { allowLink, CLIENT_ID, OAUTH_VALUE_RE, exchangeCode, oneRefresh, refreshGrant } from "./cloudflare.js";
import { allowPage, donePage } from "../views/cloudflare.js";
import { SETUP_DONE } from "./autoconnect.js";
import { TOLD } from "./findings.js";
import { callFriend } from "../signed/calls.js";
import { onCloudflare } from "../base/hosting.js";
import { DAY, htmlResponse, json, now, readCookie, withCookie, readJson } from "../base/util.js";
import { jsonSetting, patchSetting, removeSetting, SETTING, setSetting, setSettingIfNone } from "../base/settings.js";
import { friendSql } from "../copies/predicates.js";
import { takeLog } from "../base/counted.js";

export const CHECK_SCOPES = "offline_access workers-scripts.content_read";
const GRANT_KEY = SETTING.checkGrant; // settings: {on, since, problem}
const START_COOKIE = "cf_checks";
const START_SECONDS = 600;
const TOKEN_LEFT = 2400; // a token handed out still has at least this long to run (a check takes a few minutes)
const PER_FRIEND_DAY = 2; // tokens handed to one friend's site a day…
const ALL_DAY = 12; // …and to all of them
const VERSION_RE = /^\d{1,4}\.\d{1,4}\.\d{1,4}$/; // a release's version, as a friend's site may send one
const REPORT_WITHIN = 7200; // a friend's site's report counts only this long after this site handed it a token

/** Whether friends' sites can check this one by themselves, for the Update page: {on, since, problem}. */
export const checkGrant = (db) => jsonSetting(db, GRANT_KEY);

/** The owner allowing the read-only grant: GET /_cloudflare/checks-start, /checks-done, POST /checks-finish. Null otherwise. */
export async function handleChecksConnect(request, env, url) {
  const path = url.pathname.slice("/_cloudflare".length);
  if (request.method === "GET" && path === "/checks-start") {
    const from = request.headers.get("Sec-Fetch-Site");
    if (from && from !== "same-origin" && from !== "none") return json({ error: "Start from your own site." }, 403);
    const { verifier, state, link } = await allowLink(`${url.origin}/_cloudflare/checks-done`, CHECK_SCOPES);
    // Straight after automatic updates (autoconnect.js), whose page said what both are: on to Cloudflare. During a new site's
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
    if (typeof body.code !== "string" || !OAUTH_VALUE_RE.test(body.code)) return withCookie(json({ error: "Cloudflare didn't send a code." }, 400), clear);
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
  if (typeof data.refresh_token !== "string" || !OAUTH_VALUE_RE.test(data.refresh_token)) {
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
  await patchSetting(env.DB, GRANT_KEY, { on: true, since: now(), problem: null }).run();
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
  const tried = await jsonSetting(db, ATTEMPTS_KEY);
  const since = now() - ATTEMPTS_DAYS * DAY;
  const ids = Object.entries(tried).filter(([, at]) => Number(at) > since).map(([id]) => Number(id)).filter(Number.isSafeInteger);
  if (!ids.length) return [];
  const { results } = await db.prepare(`SELECT id, name FROM connections WHERE id IN (SELECT value FROM json_each(?))
    AND ${friendSql()}`).bind(JSON.stringify(ids)).all();
  return results.map((r) => ({ name: String(r.name), at: Number(tried[r.id]) })).sort((a, b) => b.at - a.at);
}

/** "Not now" on Home's offer (the Update page still has it). */
export const laterChecks = (db) => patchSetting(db, GRANT_KEY, { later: now() }).run();

/** POST /_admin/checks/let-off: forgets the grant (the owner should Revoke it in Cloudflare too). */
export async function letOff(env) {
  await vault(env).keepSecret("check_refresh", null);
  await vault(env).keepSecret("check_access", null);
  await patchSetting(env.DB, GRANT_KEY, { on: false, problem: null }).run();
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
  const got = await refreshGrant(env, origin, refresh, await box.secret("check_client"));
  if (!got.access) {
    if (got.refused) {
      await letOff(env);
      await patchSetting(env.DB, GRANT_KEY, { problem: "Cloudflare no longer allows it (it may have been removed under Connected Applications)." }).run();
    }
    return null;
  }
  // The new refresh token first: the old one may not work again.
  if (got.refresh) await box.keepSecret("check_refresh", got.refresh);
  // Only read access is ever handed to a friend's site: a refreshed token whose stated scope is any wider isn't
  // (security review 2026-11 L19), as when the grant was first kept.
  const granted = typeof got.scope === "string" ? got.scope.split(/\s+/).filter(Boolean) : null;
  if (granted && granted.some((scope) => !CHECK_SCOPES.split(" ").includes(scope))) return null;
  const access = { token: got.access, until: now() + (Number(got.expiresIn) > 0 ? Math.min(Number(got.expiresIn), 3600) : 3600) };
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
  // Kept as codes (only ones this site has words for), and worded when shown: the rules below go by code.
  const problems = [...new Set((Array.isArray(body.found) ? body.found : []).filter((code) => Object.hasOwn(TOLD, code)))].slice(0, 6);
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
 * @param {string[] | null} [problems] what it found, as codes (findings.js), or null for a pass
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
const LASTING = (c) => `EXISTS (SELECT 1 FROM json_each(${c}problems) WHERE value = 'upload')`;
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
  return row ? { ...row, problems: JSON.parse(String(row.problems)).map((code) => TOLD[code]).filter(Boolean), stale: Boolean(row.version) && row.version !== pkg.version,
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
