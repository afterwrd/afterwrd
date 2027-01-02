// Friends' automatic checks, the checking site (docs/security-and-install-plan.md, section 7; the site checked is
// checkgrant.js): the network checking itself, with no one present. A friend's site that allows it hands this one a
// one-hour, read-only token, and this site checks the code and setup against the signed list of releases
// (releases.js), and every version uploaded since its last check against the signed releases' etags, so "upload
// something else, then switch back before the check" shows. This site chooses when (a few checks a week, the friend
// checked least recently first, and soon after an update when asked), so a tampered site can't pick friendly checkers
// or stop being checked: refusing, again and again, shows too.
//
// runFriendChecks(), after the daily automatic-update run, has each part of a check done by a request to its own
// address (selfcall.js step(), so each gets the free plan's 50 outside calls): "fc-site" (the code and setup: checks.js
// checkSite), "fc-versions" (every upload since the last check), "fc-files" (the site files). It needs automatic
// updates on (their schedule and the steps' key). What it found is kept (friend_checks) and their site is told, as
// codes (findings.js). Friends' sites, in signed calls (friendcalls.js):
//   POST /_p/check-soon     {type: "CheckSoon"}: their site was just updated; please check it soon
// The owner's buttons (stop checking, put a finding away) are checkadmin.js's.
import { decode } from "../../public/static/signed.js";
import pkg from "../../package.json";
import { OAUTH_VALUE_RE } from "./cloudflare.js";
import { cloudflareReader, cloudflareWriter } from "./cloudflareapi.js";
import { backgroundToken } from "./autoconnect.js";
import { releasesBase, whichWorker } from "./deploy.js";
import { step as ownStep } from "./selfcall.js";
import { autoState, listForward } from "./autostate.js";
import { lastTried, noteTry, withKept, workOut } from "./fingerprints.js";
import { findingCodes, verdictOf } from "./findings.js";
import { checkSite, filesThroughCode, servingMismatchSaid, siteFiles, siteIn, storageElsewhere } from "./checks.js";
import { callFriend } from "../signed/calls.js";
import { signedList } from "./releases.js";
import { onCloudflare } from "../base/hosting.js";
import { knownLatest } from "./latest.js";
import { DAY, now, sha256Hex } from "../base/util.js";
import { friendSql } from "../copies/predicates.js";
import { logError } from "../base/errors.js";
import { standIn } from "../base/testing.js";

const CHECKS_PER_WEEK = 3; // regular checks this site makes of its friends' sites (so each site gets about as many)
const SOON = 2; // friends' "please check soon" taken on one run
const SOON_DAYS = 3;
const VERSIONS_MAX = 30; // uploads looked at in one check
const REFUSALS = 3; // checks in a row a friend's site wouldn't allow before Home says so
const BUSY_REFUSALS = 5; // …or said it was busy, every time (all of those KEEP keeps)
const UNSURE_TIMES = 3; // times running a fingerprint can't be worked out here before what didn't match it is a finding all the same
const KEEP = 5; // results kept for each friend
const STEP_MS = 120_000; // for one part of a check, far longer than any takes
const VERSION_RE = /^\d{1,4}\.\d{1,4}\.\d{1,4}$/; // a release's version, as the steps are given one

/** One part of a check, which never waits for ever (selfcall.js step). */
const step = (env, origin, body) => ownStep(env, origin, body, { timeout: STEP_MS });

/**
 * A friend's site saying it was just updated (POST /_p/check-soon). Returns [body, status].
 * @returns {Promise<import("../base/util.js").Answer>}
 */
export async function receiveCheckSoon(env, peer, body) {
  if (body?.type !== "CheckSoon") return [{ error: "That isn't a request for a check." }, 400];
  await env.DB.prepare(`INSERT INTO check_soon (connection_id, at) VALUES (?1, ?2)
    ON CONFLICT (connection_id) DO UPDATE SET at = excluded.at`).bind(peer.id, now()).run();
  return [{ ok: true }, 200];
}

/**
 * After the daily automatic-update run: checks the friends' sites that are due. `everyone` (tests only): every
 * friend not checked in the last day, rather than about three a week.
 */
export async function runFriendChecks(env, origin, { everyone = false } = {}) {
  const state = await autoState(env.DB);
  if (!state.on) return;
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
  // Kept before anything's asked, and replaced by what the check finds: if the run is cut off part-way, it still counts as
  // a check that couldn't be made, and the next run goes on to other friends (security review 2027-01 R2).
  const begun = await begin(env.DB, friend, startedAt);
  // Whatever happens is kept: a site that keeps refusing (or keeps failing to be checked) shows on Home after a few.
  const refused = (why, more = {}) => keep(env.DB, friend, "couldn't check", { site: friend.origin, why: String(why).slice(0, 300), startedAt, ...more }, begun);
  const again = async () => {
    await env.DB.prepare(`INSERT INTO check_soon (connection_id, at) VALUES (?1, ?2)
      ON CONFLICT (connection_id) DO UPDATE SET at = excluded.at`).bind(friend.id, now() + 1).run();
  };
  let token;
  try {
    token = (await callFriend(env, origin, friend.origin, "/_p/check-token", { body: { type: "CheckToken" } })).token;
  } catch (error) {
    // Busy (429: its checks for today are used up, perhaps by other friends' sites, or it's past its day's allowance):
    // kept as busy, which Home says only after more of them in a row than refusals (BUSY_REFUSALS), as a site that's
    // only ever "busy" is one that can't be checked.
    return refused(error.message, { off: error.status === 409 || error.status === 404, ...(error.status === 429 && { busy: true }) });
  }
  if (typeof token !== "string" || !OAUTH_VALUE_RE.test(token)) return refused("It didn't hand over a token.");
  const since = await lastComplete(env.DB, friend.id);
  let result;
  // Releases whose fingerprint this check worked out again and found Cloudflare now gives differently.
  const changed = [];
  // …and those this site couldn't work out just now, so can't say that what didn't match isn't the release's.
  const unsure = [];
  try {
    ({ result } = await step(env, origin, { step: "fc-site", token, site: friend.origin }));
    // What's serving doesn't match the release's fingerprint: Cloudflare may have changed how it works them out since
    // it was signed. Worked out again in this site's own account, and if that's new, looked at again with it.
    if (result.servingMismatch && result.version && (await workOutAgain(env, origin, list, [result.version], changed, unsure))) {
      ({ result } = await step(env, origin, { step: "fc-site", token, site: friend.origin }));
    }
    if (!result.problem && !result.tieFailed) {
      const versions = () => step(env, origin, { step: "fc-versions", token, site: friend.origin, account: result.accountId, script: result.script, since });
      result.versions = await versions();
      // The same for uploads since the last check whose code isn't a signed release's as far as is known here: the
      // release it runs now and the newest are worked out again (whichever weren't today), and the uploads looked at again.
      if (result.versions.unknown?.some((u) => !u.files && !u.wired)
        && (await workOutAgain(env, origin, list, [result.version, [...list.releases.keys()][0]], changed, unsure))) {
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
  // Another Worker in their account that couldn't be read: looked at again soon (findings.js verdictOf), and a finding only if the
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
  let found = verdictOf(result);
  // What may only be trouble here (or at Cloudflare) in working a fingerprint out again isn't said yet. If nothing else is
  // wrong, nobody's told anything, and it's looked at again soon.
  if (found === "needs a look" && unsure.length) {
    const sure = whatsSure(result, unsure);
    found = verdictOf(sure);
    if (found !== "needs a look") {
      await refused(`Cloudflare couldn't work out the fingerprint of afterwrd ${unsure.join(" or ")} just now, so it'll look again soon.`, { ours: true });
      return again();
    }
    // (The uploads left out are looked at again by the next check: this one doesn't move "since the last check" on.)
    if (sure.versions && sure.versions !== result.versions) delete sure.versions.upTo;
    result = sure;
  }
  await keep(env.DB, friend, found, result, begun);
  // Not finished, with nothing wrong in what it looked at: their site isn't told (there's nothing to say yet), and
  // theirs is checked again soon, from where this one got to (after this check: whoToCheck takes a "soon" newer than
  // the last check, and never the same friend twice in a day).
  if (found === "not finished") return again();
  // Their site is told either way: a pass (as for a check by link), or what was found, as codes.
  const tell = found === "all good"
    ? { path: "/_p/checked", body: { type: "Checked", site: friend.origin, version: result.version } }
    : { path: "/_p/check-failed", body: { type: "CheckFailed", site: friend.origin, version: result.version ?? null, found: findingCodes(result) } };
  await callFriend(env, origin, friend.origin, tell.path, { timeout: 5000, body: tell.body }).catch(() => {});
}

/**
 * Works out again (the fc-fingerprint step, at most once a day a release) the fingerprints of `versions` that are in the
 * signed list, noting in `changed` those Cloudflare now gives differently from the signed one. Whether any did: only
 * then is there anything new to look again with. Trouble working one out is logged, and it's noted in `unsure`, unless it's
 * been so UNSURE_TIMES running.
 */
async function workOutAgain(env, origin, list, versions, changed, unsure) {
  let any = false;
  for (const version of new Set(versions.filter((v) => v && list.releases.has(v)))) {
    if (changed.includes(version) || unsure.includes(version)) continue;
    const last = await lastTried(env.DB, version);
    if (!last.due) {
      if (last.failed && last.failed < UNSURE_TIMES) unsure.push(version);
      continue;
    }
    await noteTry(env.DB, version, last.failed);
    try {
      const { differs } = await step(env, origin, { step: "fc-fingerprint", version });
      if (differs) {
        changed.push(version);
        any = true;
      }
    } catch (error) {
      logError(`Working out afterwrd ${version}'s fingerprint`, error);
      if (last.failed + 1 < UNSURE_TIMES) unsure.push(version);
    }
  }
  return any;
}

/**
 * What a check found, without what depends on the releases in `unsure`, whose fingerprints couldn't be worked out: what's
 * serving not matching one of them, and uploads whose code isn't known (which any of them might be).
 * @param {CheckResult} r @param {string[]} unsure @returns {CheckResult}
 */
export function whatsSure(r, unsure) {
  const sure = { ...r };
  if (r.servingMismatch && r.version && unsure.includes(r.version)) {
    const said = servingMismatchSaid(r.version);
    delete sure.servingMismatch;
    sure.problems = r.problems.filter((p) => p !== said);
  }
  if (r.versions?.unknown?.some((u) => !u.files && !u.wired)) {
    sure.versions = { ...r.versions, unknown: r.versions.unknown.filter((u) => u.files || u.wired) };
    sure.complete = false;
  }
  return sure;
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

/** Keeps that a check of `friend` has begun, as one that couldn't be made until keep() replaces it. Returns its row's id. */
async function begin(db, friend, startedAt) {
  const row = await db.prepare("INSERT INTO friend_checks (connection_id, checked_at, verdict, result) VALUES (?, ?, ?, ?) RETURNING id")
    .bind(friend.id, startedAt, "couldn't check", JSON.stringify({ site: friend.origin, why: "The check was cut off before it finished.", startedAt })).first();
  return Number(row?.id);
}

/**
 * Keeps what a check found, in place of the row kept when it began (`begun`).
 * @param {D1Database} db @param {{ id: number }} friend @param {string} verdict @param {CheckResult | CheckRefusal} result @param {number} begun
 */
async function keep(db, friend, verdict, result, begun) {
  await db.batch([
    db.prepare("DELETE FROM friend_checks WHERE id = ?").bind(begun),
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
      const { results: all } = await db.prepare("SELECT verdict, result FROM friend_checks WHERE connection_id = ? ORDER BY id DESC").bind(r.connection_id).all();
      // (Not those this site couldn't finish itself: `ours`.)
      const recent = all.filter((x) => { try { return JSON.parse(String(x.result)).ours !== true; } catch { return true; } });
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
    const cf = cloudflareWriter(own, env, origin);
    const { account } = await whichWorker(cf, env, origin);
    return workOut(env.DB, cf, account, releasesBase(env, origin), body.version, release);
  }
  // With the fingerprints this site has seen Cloudflare give each release in its own account (fingerprints.js).
  const list = await withKept(env.DB, signed);
  const site = siteIn(body.site, env, origin);
  if (!site) throw new Error("That isn't an afterwrd site's address.");
  if (body.step === "fc-site") {
    if (typeof body.token !== "string" || !OAUTH_VALUE_RE.test(body.token)) throw new Error("No token.");
    return { result: await checkSite(body.token, site, env, origin, { latest: await knownLatest(env.DB), signed: list, tie: true, files: false }) };
  }
  if (body.step === "fc-versions") {
    if (typeof body.token !== "string" || !OAUTH_VALUE_RE.test(body.token) || !/^[0-9a-f]{32}$/.test(body.account ?? "")
      || !/^[a-z0-9-]{1,63}$/.test(body.script ?? "")) throw new Error("Unknown Worker.");
    return uploadsSince(body.token, env, origin, list, body.account, body.script, Number(body.since) || 0);
  }
  if (body.step === "fc-files") {
    if (!VERSION_RE.test(body.version ?? "")) throw new Error("Unknown release.");
    const signed = list.releases.get(body.version);
    if (!signed) return { problems: [] }; // the site step has already said it isn't signed
    const releases = standIn(env, origin, "RELEASES_URL", `https://github.com/${pkg.afterwrd.releases}/releases/download`);
    const response = await fetch(`${releases}/v${body.version}/manifest.json`, { headers: { "User-Agent": "afterwrd" } });
    const bytes = response.ok ? new Uint8Array(await response.arrayBuffer()) : null;
    if (!bytes || bytes.length > 2_000_000 || (await sha256Hex(bytes)) !== signed.manifestSha256) return { problems: ["Couldn't download the release to check its site files against."] };
    // Every one: this step's own request has room (the manifest's download, and one call a file, of the 50).
    return { problems: await siteFiles(site, decode(bytes), fetch, FILES_AT_MOST) };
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
  const { get } = cloudflareReader(token, env, origin);
  const at = `/accounts/${account}/workers/scripts/${script}`;
  const when = (t) => Math.floor(Date.parse(t ?? "") / 1000) || 0;
  const listed = await get(`${at}/versions?per_page=100`);
  const all = (Array.isArray(listed) ? listed : listed?.items ?? [])
    .map((v) => ({ id: v?.id, number: v?.number, at: when(v?.metadata?.created_on) }))
    .filter((v) => typeof v.id === "string" && /^[0-9a-f-]{36}$/.test(v.id));
  const uploads = all.filter((v) => !v.at || v.at > from); // a time that can't be read counts as recent
  // A full page whose oldest is still recent: there may be older ones than this one listing shows.
  const hidden = all.length >= 100 && all.every((v) => !v.at || v.at > from);
  let more = hidden;
  const deployed = new Map();
  for (const d of (await get(`${at}/deployments`))?.deployments ?? []) {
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
    const resources = (await get(`${at}/versions/${encodeURIComponent(id)}`))?.resources;
    // Its code must be a signed release's, and every request must go through it first: Cloudflare's fingerprint of
    // the code doesn't cover the site's files, or whether they're sent without the code checking them.
    if (!known.has(resources?.script?.etag)) unknown.push({ number: Number(v.number) || null, at: v.at, live: v.live });
    else if (!filesThroughCode(resources?.script_runtime)) unknown.push({ number: Number(v.number) || null, at: v.at, live: v.live, files: true });
    else if (storageElsewhere(resources?.bindings, script).length) unknown.push({ number: Number(v.number) || null, at: v.at, live: v.live, wired: true });
  }
  return { checked: Math.min(look.size, VERSIONS_MAX), unknown, more, from, ...(upTo && { upTo }) };
}
