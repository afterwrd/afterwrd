// The owner's Update page: installs a newer afterwrd release over this one, keeping the database, photos and
// secrets. It works with a one-hour token from Cloudflare's own sign-in (cloudflare.js: Connect, press Allow).
// Nothing is kept afterwards.
//   GET  /_admin/update            the page: this version, and the latest release (with its notes) if it's newer
//   GET  /_admin/update/version    this version, for the page to see when the update has taken over
//   POST /_admin/update/check      {tag} -> which account this Worker is in
//   POST /_admin/update/assets     {account, tag} -> upload the release's site files
//   POST /_admin/update/deploy     {account, tag, jwt} -> the new version
//   POST /_admin/update/auto-off   turn automatic updates off (auto.js; turning them on is a Connect of its own)
//   POST /_admin/update/install-now  while they're on: "Install it now", the automatic run straight away, not waiting
//                                    out the days (only a signed release; groups follow in the same run), started by
//                                    the vault's alarm so it doesn't depend on the page staying open
//   GET  /_admin/update/progress   what that run has done so far, for the page to show while the owner waits
// While automatic updates are on, the steps below use their access instead of a Connect, and then only install a
// release (or bring a group up to one) that's in the signed list, exactly as signed.
// An update is staged and then switched by this version, which puts itself back if the new one doesn't answer
// healthily within a few minutes (switch.js switchCarefully), as automatic updates are.
//   POST /_admin/update/group-assets  {group} -> upload this version's site files for a group this site made
//   POST /_admin/update/group-deploy  {group, jwt} -> bring that group's Worker up to this site's version
// The connected token is used (or, while automatic updates are on, theirs). Groups (groupsites.js) follow their
// owner's site: once it's updated, this page offers to bring its groups up to the same version.
// Releases come from the GitHub repository in package.json (afterwrd.releases). Every file is checked against
// the release's manifest; as with installing, trust rests on that repository.
import pkg from "../../package.json";
import { connectedToken, tokenFor } from "./cloudflare.js";
import { noteOwnUpload } from "./fingerprints.js";
import { api, deployVersion, FILES_AT_ONCE, findWorker, isGroupWorker, loadRelease, ownSecrets, stageVersion, uploadAssets, workerKind } from "./deploy.js";
import { recovering } from "../owner/recover.js";
import { chooseRelease, startRunNow } from "./auto.js";
import { backgroundToken, turnOff } from "./autoconnect.js";
import { releasesBase } from "./deploy.js";
import { autoState, FIX_SETTLED_SECONDS, laterAuto, listForward, runningSince, setEarly } from "./autostate.js";
import { groupHealthCheck, healthCheck, switchCarefully } from "./switch.js";
import { checkNewer, PROBLEM_KEY } from "../base/migrate.js";
import { releaseKey, signedList } from "./releases.js";
import { htmlResponse, json, now, pageData, sha256Hex, readJson } from "../base/util.js";
import { isLaterVersion, TAG_RE } from "../base/version.js";
import { headerMe } from "../owner/ownerheader.js";
import { selfHostedUpdatePage, updatePage } from "../views/update.js";
import { selfHosted } from "../base/hosting.js";
import { checkAttempts, checkGrant, lastChecked, lastFailure } from "./checkgrant.js";
import { checkingFriends, friendCheckResults } from "./friendchecks.js";
import { friendVersions } from "./friendversions.js";
import { getSetting, SETTING, setSetting } from "../base/settings.js";
import { groupJoinedSql } from "../copies/predicates.js";
import { standIn } from "../base/testing.js";

const VERSION = pkg.version;
const REPO = pkg.afterwrd.releases;
/** Where this release is published: the code a group this site made is updated to (groupsites.js makes them with it). */
export const GROUP_RELEASE = `https://github.com/${pkg.afterwrd.releases}/releases/download/v${pkg.version}`;
const CHECK_SECONDS = 900; // how often the dot on the picture (and "Update available") looks for a new release
const REFRESH_WAIT_MS = 1500; // how long a page waits for GitHub's answer when it's the one asking
const FRESH_SECONDS = 300; // how long the Update page trusts its last answer from GitHub

export async function handleUpdate(request, env, url, owner) {
  const path = url.pathname.slice("/_admin/update".length);
  // Self-hosted (hosting.js), the server updates by pulling a newer image: the page says what's out and how.
  if (selfHosted(env)) {
    if (request.method === "GET" && path === "") {
      return htmlResponse(selfHostedUpdatePage(pageData(env, { ...(await selfHostedData(env, url.origin)), me: await headerMe(env.DB, owner) })));
    }
    if (request.method === "GET" && path === "/version") return json({ version: VERSION });
    return new Response("Not found", { status: 404 });
  }
  if (request.method === "GET" && path === "") {
    return htmlResponse(updatePage(pageData(env, { ...(await updateData(request, env, url, owner)), me: await headerMe(env.DB, owner) })));
  }
  if (request.method === "GET" && path === "/version") return json({ version: VERSION });
  if (request.method === "GET" && path === "/progress") {
    const state = await autoState(env.DB);
    return json({ version: VERSION, running: Boolean(await runningSince(env.DB)), lines: state.progress ?? [], words: state.lastCheck?.words ?? null,
      lastRun: state.lastRun ?? 0, problem: state.problem ?? null });
  }
  if (request.method !== "POST") return new Response("Not found", { status: 404 });

  if (path === "/auto-later") { // "Not now" on Home's offer of automatic updates: the Update page still has it
    await laterAuto(env);
    return Response.redirect(`${url.origin}/`, 303);
  }
  if (path === "/install-now") { // "Install it now": the automatic run, straight away (the page waits for it)
    if (!(await autoState(env.DB)).on) return json({ error: "Automatic updates are off." }, 400);
    if (await runningSince(env.DB)) return json({ busy: true });
    // Started by the vault, so it carries on whatever happens to this page (auto.js startRunNow).
    await startRunNow(env, url.origin);
    return json({ asked: Date.now() });
  }
  if (path === "/auto-off") {
    await turnOff(env, url);
    return Response.redirect(`${url.origin}/_admin/update?auto=off#auto`, 303);
  }
  if (path === "/early-on" || path === "/early-off") { // "Get updates first", for people helping to test afterwrd
    // Not turned on while a recovery through Cloudflare waits (recover.js), which turned it off.
    if (path === "/early-on" && await recovering(env.DB)) return new Response("Finish getting back into your site first.", { status: 409 });
    await setEarly(env, path === "/early-on");
    return Response.redirect(`${url.origin}/_admin/update#early`, 303);
  }
  const body = await readJson(request);
  if (path === "/group-assets" || path === "/group-deploy") return updateGroup(request, env, path, body);
  try {
    if (!TAG_RE.test(body.tag ?? "")) throw new Error("Unknown release.");
    // Only ever forward: an older release could bring back problems since fixed.
    if (!isLaterVersion(body.tag.slice(1), VERSION)) throw new Error("That isn't newer than this site's version.");
    // Only a release signed with afterwrd's own key, exactly as signed, however the site is updated: GitHub alone
    // can't put code on a site (releases.js).
    const pinned = await signedManifest(env, url.origin, body.tag.slice(1));
    if (!url.hostname.endsWith(".workers.dev")) throw new Error("Updating works from the site's workers.dev address.");
    const script = url.hostname.split(".")[0];
    const { token } = await updateToken(request, env, url);
    if (path !== "/check" && !/^[0-9a-f]{32}$/.test(body.account ?? "")) throw new Error("Unknown Cloudflare account.");
    const release = () => loadRelease(`https://github.com/${REPO}/releases/download/${body.tag}`, pinned);
    if (path === "/check") return json({ account: (await findWorker(token, url.hostname)).account });
    if (path === "/assets") return json({ jwt: await uploadAssets(token, body.account, script, await release(), { most: FILES_AT_ONCE }) });
    if (path === "/deploy") {
      const settings = await api(token, `/accounts/${body.account}/workers/scripts/${script}/settings`);
      if (!workerKind(settings)) throw new Error("This Worker doesn't look like afterwrd, so it wasn't updated.");
      const loaded = await release();
      // Staged, then switched by this (the old) version, which puts itself back if the new one doesn't answer
      // healthily (switch.js switchCarefully). A release that adds a new kind of store can't be staged: deployed directly.
      let versionId;
      try {
        versionId = await stageVersion(token, body.account, script, loaded, { jwt: body.jwt, settings, own: ownSecrets(env) });
        await noteOwnUpload(env.DB, token, body.account, script, versionId, body.tag.slice(1)); // for friends' checks (fingerprints.js)
      } catch (error) {
        if (!error.needsHand) throw error;
        await deployVersion(token, body.account, script, loaded, { jwt: body.jwt, settings, own: ownSecrets(env) });
        return json({ ok: true });
      }
      const switched = await switchCarefully(env, url.origin, token, body.account, script, versionId, healthCheck(env, url.origin), env.VERSION?.id,
        { migrated: () => checkNewer(env) });
      if (switched.result === "kept") {
        throw new Error(`afterwrd ${body.tag.slice(1)} had already updated this site's database when it failed its checks, so it was kept:`
          + " the older version can't run on it. Please tell whoever looks after afterwrd.");
      }
      if (switched.result !== "done") {
        throw new Error(`afterwrd ${body.tag.slice(1)} didn't ${switched.result === "unhealthy" ? "work" : "start"} on this site, so it was put back as it was.`
          + " Nothing in it has changed. Please tell whoever looks after afterwrd.");
      }
      return json({ ok: true });
    }
  } catch (error) {
    return json({ error: error.message }, 400);
  }
  return new Response("Not found", { status: 404 });
}

/**
 * The token an update step uses: one from Connect, or, while automatic updates are on, one from their background
 * access, so the owner needn't connect at all.
 */
async function updateToken(request, env, url) {
  try {
    return { token: tokenFor(request), background: false };
  } catch (error) {
    const background = await backgroundToken(env, url.origin);
    if (background) return { token: background, background: true };
    throw error;
  }
}

/**
 * The signed manifest hash for `version` (releases.js), or an error saying it isn't signed (yet). Every install this
 * site makes (itself by hand, its groups, new groups) installs only that. Also for groupsites.js.
 */
export async function signedManifest(env, origin, version) {
  const list = await currentList(env, origin);
  const signed = list?.releases.get(version);
  if (!signed) throw new Error(`afterwrd ${version} isn't signed with afterwrd's own key yet, so it can't be installed. Releases are usually signed within a day of coming out: try again then.`);
  return signed.manifestSha256;
}

/**
 * The signed list of releases, if it's genuine and no older than one this site has already seen; a newer one is noted
 * (as automatic updates do: auto.js), so an older genuine list put back later, with a release since pulled, isn't taken.
 */
async function currentList(env, origin) {
  const list = await signedList(env, origin);
  return list && (await listForward(env.DB, list, await autoState(env.DB))) ? list : null;
}

/** What a self-hosted site's Update page shows: this version, the latest release, and this site's updates. */
async function selfHostedData(env, origin) {
  const latest = await latestRelease(env, origin);
  return {
    version: VERSION, latest,
    available: Boolean(latest.version && isLaterVersion(latest.version, VERSION)),
    securityFix: latest.securityFix && isLaterVersion(latest.securityFix, VERSION) ? latest.securityFix : null,
    history: (await env.DB.prepare("SELECT version, from_version, at FROM updates ORDER BY id DESC LIMIT 5").all()).results,
    problem: await updateProblem(env.DB),
  };
}

/** What the Update page shows: this version, the latest release, groups behind, and asking a friend for a check. */
async function updateData(request, env, url, owner) {
  const latest = await latestRelease(env, url.origin);
  return {
    owner: owner.name, version: VERSION, latest,
    available: Boolean(latest.version && isLaterVersion(latest.version, VERSION)),
    // The newest release that fixed a security problem, if this site is older than it.
    securityFix: latest.securityFix && isLaterVersion(latest.securityFix, VERSION) ? latest.securityFix : null,
    connected: Boolean(connectedToken(request)), groups: await groupsBehind(env.DB),
    go: url.searchParams.get("go"), checked: await lastChecked(env.DB),
    auto: await autoData(env, url, latest),
    // Just turned off (POST /_admin/update/auto-off): the clean-up in Cloudflare is said then, not beside the button.
    turnedOff: url.searchParams.get("auto") === "off",
    madeGroups: (await env.DB.prepare(`SELECT COUNT(*) AS n FROM groups WHERE ${groupJoinedSql()} AND role = 'owner'
      AND script IS NOT NULL AND script != ''`).first())?.n ?? 0,
    // The versions this site has run (migrate.js), newest first, and a newer one's database update that failed.
    history: (await env.DB.prepare("SELECT version, from_version, at FROM updates ORDER BY id DESC LIMIT 5").all()).results,
    problem: await updateProblem(env.DB),
    // Friends' automatic checks (friendchecks.js): whether friends' sites may check this one, what the last that found
    // something said, and this site's checks of theirs.
    checkGrant: await checkGrant(env.DB), checkFailure: await lastFailure(env.DB), checkAttempts: await checkAttempts(env.DB),
    checking: await checkingFriends(env.DB), friendChecks: await friendCheckResults(env.DB),
    // Which release each friend's site last said it runs (friendversions.js), when the owner last asked.
    versions: await friendVersions(env.DB),
  };
}

/**
 * Automatic updates, for the Update page: their state, and, when a newer release is out, what they'll do with it:
 * next = {version, after} (signed: installs itself after `after`, or now), {version, unsigned: true}, or null.
 */
async function autoData(env, url, latest) {
  const state = await autoState(env.DB);
  const github = latest.unsigned ?? latest.version; // GitHub's newest, signed or not
  const data = { ...state, signed: Boolean(releaseKey(env, url.origin)), running: await runningSince(env.DB), next: null };
  if (!state.on || !github || !isLaterVersion(github, VERSION) || !data.signed) return data;
  const list = await signedList(env, url.origin);
  if (!list || !(await listForward(env.DB, list, state))) return { ...data, next: { version: github, unsigned: true } };
  // The newest signed release (what "Install it now" installs), and when it'd install itself.
  const pick = (await chooseRelease(env, url.origin, list, [], fetch, { noWait: true, early: Boolean(state.early) })).ready;
  if (!pick) return { ...data, next: { version: github, unsigned: true } };
  data.next = { version: pick.version, after: pick.after, failed: (state.failed ?? []).includes(pick.version),
    // GitHub's newest isn't signed (yet), but an older one, still newer than this site, is.
    unsigned: pick.version !== github ? github : null };
  return data;
}

/** A newer version's failed database update, kept by migrate.js: {version, migration, error, at}, or null. */
async function updateProblem(db) {
  const raw = await getSetting(db, PROBLEM_KEY);
  const problem = raw ? JSON.parse(raw) : null;
  return problem && TAG_RE.test(`v${problem.version}`) && isLaterVersion(problem.version, VERSION) ? problem : null;
}

/** The groups this site made, with the version each is running (null if it couldn't be reached). */
async function madeGroups(db) {
  const { results } = await db.prepare(`SELECT id, name, origin, script, account, database FROM groups
    WHERE ${groupJoinedSql()} AND role = 'owner' AND script IS NOT NULL AND script != '' ORDER BY name COLLATE NOCASE`).all();
  return Promise.all(results.map(async (g) => {
    const ping = await fetch(`${g.origin}/_group/ping`, { redirect: "manual", signal: AbortSignal.timeout(5000) })
      .then((r) => (r.ok ? r.json() : null)).catch(() => null);
    return { ...g, version: typeof ping?.version === "string" && /^\d+\.\d+\.\d+$/.test(ping.version) ? ping.version : null };
  }));
}

/** Those of them running an older version than this site. */
export const groupsBehind = async (db) => (await madeGroups(db)).filter((g) => g.version && isLaterVersion(VERSION, g.version));

/**
 * Brings a group this site made up to this site's version: its files, then its code (keeping its database and secrets),
 * put back as it was if the new version doesn't come up healthy.
 */
async function updateGroup(request, env, path, body) {
  try {
    const url = new URL(request.url);
    const { token } = await updateToken(request, env, url);
    const group = (await groupsBehind(env.DB)).find((g) => g.id === Number(body.group));
    if (!group || !/^[0-9a-f]{32}$/.test(group.account)) throw new Error("That group is already up to date, or couldn't be reached.");
    const release = await loadRelease(`${releasesBase(env, url.origin)}/v${VERSION}`, await signedManifest(env, url.origin, VERSION));
    if (path === "/group-assets") return json({ jwt: await uploadAssets(token, group.account, group.script, release, { most: FILES_AT_ONCE }) });
    const settings = await api(token, `/accounts/${group.account}/workers/scripts/${group.script}/settings`);
    if (!isGroupWorker(settings, group)) throw new Error("That Worker isn't the group's any more, so it wasn't updated.");
    // Staged, then switched, and put back if the group doesn't answer healthily, as the automatic update does it (auto.js
    // groupStep). A release that adds a new kind of store can't be staged: deployed directly.
    let versionId;
    try {
      versionId = await stageVersion(token, group.account, group.script, release, { jwt: body.jwt, databaseId: group.database, settings });
      await noteOwnUpload(env.DB, token, group.account, group.script, versionId, VERSION);
    } catch (error) {
      if (!error.needsHand) throw error;
      await deployVersion(token, group.account, group.script, release, { jwt: body.jwt, databaseId: group.database, settings });
      return json({ ok: true });
    }
    const { check, migrated } = groupHealthCheck(group);
    const switched = await switchCarefully(env, url.origin, token, group.account, group.script, versionId, check, null, { migrated });
    if (switched.result === "kept") {
      throw new Error(`afterwrd ${VERSION} had already updated ${group.name}'s database when it failed its checks, so it was kept:`
        + " the older version can't run on it. Please tell whoever looks after afterwrd.");
    }
    if (switched.result !== "done") {
      throw new Error(`afterwrd ${VERSION} didn't ${switched.result === "unhealthy" ? "work" : "start"} on ${group.name}, so it was put back as it was.`
        + " Nothing in it has changed. Please tell whoever looks after afterwrd.");
    }
    return json({ ok: true });
  } catch (error) {
    return json({ error: error.message }, 400);
  }
}

// The newest release this site may install: GitHub's latest if it's signed with afterwrd's own key (releases.js),
// exactly as signed; otherwise the newest that is, and GitHub's newer one only named, as waiting for its signature
// (`unsigned`). So its notes and its "fixes a security problem" are only ever a signed release's. Manifests are
// fetched from GitHub's download links rather than its API: the API allows 60 anonymous requests an hour per address,
// and Workers share their addresses with many others. The answer is kept in settings ('latest_release') and reused
// for a few minutes, or for longer if GitHub can't be reached.
async function latestRelease(env, origin) {
  const db = env.DB;
  const known = await knownRelease(db);
  if (known.latest && now() - known.checked < FRESH_SECONDS) return known.latest;
  let latest;
  try {
    const list = await currentList(env, origin);
    if (!list) throw new Error("couldn't read the list of signed releases");
    // (On this computer, a test's stand-in for GitHub's releases.)
    const testReleases = standIn(env, origin, "RELEASES_URL", null);
    const base = testReleases || `https://github.com/${REPO}/releases/download`;
    // The newest release the signed list names, whatever GitHub calls its latest: GitHub alone can't hold a site back
    // from a fix by pointing "latest" at an older release (security review 2026-11 L18). Its latest is asked for only to
    // say that something newer is out and waiting for its signature.
    const best = [...list.releases.keys()].reduce((a, b) => (!a || isLaterVersion(b, a) ? b : a), null);
    if (!best) throw new Error("no signed release yet");
    const found = await signedRelease(list, best, base);
    if (!found) throw new Error("the newest signed release isn't on GitHub as signed");
    const newest = (await manifestAt(testReleases ? `${testReleases}/latest/manifest.json` : `https://github.com/${REPO}/releases/latest/download/manifest.json`)
      .catch(() => null))?.manifest;
    const unsigned = newest && TAG_RE.test(`v${newest.version}`) && isLaterVersion(newest.version, best) && !list.releases.has(newest.version) ? newest.version : null;
    const { version, notes, security_fix: fix } = found;
    const tag = `v${version}`;
    latest = { tag, version, notes: typeof notes === "string" ? notes.slice(0, 3000) : "", page: `https://github.com/${REPO}/releases/tag/${tag}` };
    if (unsigned) latest.unsigned = unsigned;
    // The newest release that fixed a security problem (package.json afterwrd.securityFix), so a site older than it
    // can say so on Home, even if later releases fixed nothing of the kind.
    if (typeof fix === "string" && TAG_RE.test(`v${fix}`) && !isLaterVersion(fix, version)) {
      latest.securityFix = fix;
      // When it was signed: automatic updates take it a while after (auto.js FIX_SETTLED_SECONDS), so till then a
      // site with them on isn't behind.
      const signedAt = list.releases.get(fix)?.signedAt;
      if (Number.isSafeInteger(signedAt)) latest.securityFixAt = signedAt;
    }
  } catch (error) {
    // Noted as checked, so a GitHub that's down or slow is asked again later, not on every page and poll.
    await setSetting(db, SETTING.latestRelease, JSON.stringify({ ...known, checked: now() })).run().catch(() => {});
    return known.latest ?? { error: error.message };
  }
  await setSetting(db, SETTING.latestRelease, JSON.stringify({ version: latest.version, checked: now(), latest })).run();
  return latest;
}

/** A release's manifest from GitHub: {manifest, sha256}. */
async function manifestAt(address) {
  const response = await fetch(address, { headers: { "User-Agent": "afterwrd" } });
  if (!response.ok) throw new Error(`GitHub said ${response.status}`);
  const bytes = new Uint8Array(await response.arrayBuffer());
  const sha256 = await sha256Hex(bytes);
  let manifest;
  try { manifest = JSON.parse(new TextDecoder().decode(bytes)); } catch { throw new Error("a release's manifest isn't readable"); }
  if (!TAG_RE.test(`v${manifest?.version}`)) throw new Error("a release has an unexpected version");
  return { manifest, sha256 };
}

/** `version`'s manifest, if the signed list has it and GitHub's copy is exactly what was signed; else null. */
async function signedRelease(list, version, base) {
  const entry = list.releases.get(version);
  if (!entry || !TAG_RE.test(`v${version}`)) return null;
  const { manifest, sha256 } = await manifestAt(`${base}/v${version}/manifest.json`);
  return sha256 === entry.manifestSha256 && manifest.version === version ? manifest : null;
}

const knownRelease = async (db) => {
  const raw = await getSetting(db, SETTING.latestRelease);
  return raw ? JSON.parse(raw) : {};
};

/**
 * The newer release that's out, if there is one (else null), for the dot on the owner's picture and "Update
 * available" behind it. Uses the copy of the latest version kept in settings, refreshed every 15 minutes or so. The
 * request that refreshes it waits a moment for GitHub's answer, so that page shows it too; if GitHub is slow, it finishes after the page is sent. An open page gets the news within 30
 * seconds from live.js asking /_live. With automatic updates on, null: they install it themselves, so there's nothing
 * for the owner to do (the copy is still kept fresh, for Home's notice if a security fix isn't installed in time).
 */
export async function waitingRelease(env, work, origin) {
  const [known, auto] = await Promise.all([knownRelease(env.DB), autoState(env.DB)]);
  let { version } = known;
  if (!known.checked || now() - known.checked > CHECK_SECONDS) {
    const refresh = latestRelease(env, origin).catch(() => null);
    if (work?.waitUntil) work.waitUntil(refresh);
    if (auto.on) return null;
    const answer = await Promise.race([refresh, new Promise((resolve) => setTimeout(resolve, REFRESH_WAIT_MS))]);
    if (typeof answer?.version === "string") version = answer.version;
  }
  return !auto.on && version && TAG_RE.test(`v${version}`) && isLaterVersion(version, VERSION) ? version : null;
}

/** The latest release this site knows of, and the newest one that fixed a security problem (for checks.js). */
export async function knownLatest(db) {
  const latest = (await knownRelease(db)).latest;
  return { version: latest?.version ?? null, securityFix: latest?.securityFix ?? null };
}

/**
 * The release that fixed a security problem, if this site is older than it, for a notice on Home; else null. With
 * automatic updates on, only once they've had their chance to install it (auto.js FIX_SETTLED_SECONDS) and haven't:
 * before then there's nothing for the owner to do.
 * @param {D1Database} db @param {{ on?: boolean }} [auto] automatic updates' state (autostate.js autoState)
 */
export async function securityFixWaiting(db, auto = {}) {
  const latest = (await knownRelease(db)).latest;
  const fix = latest?.securityFix;
  if (!(typeof fix === "string" && TAG_RE.test(`v${fix}`) && isLaterVersion(fix, VERSION))) return null;
  if (!auto.on) return fix;
  const at = Number(latest.securityFixAt);
  return Number.isSafeInteger(at) && at <= now() - FIX_SETTLED_SECONDS ? fix : null;
}
