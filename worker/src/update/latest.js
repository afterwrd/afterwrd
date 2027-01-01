// Which release is newest, and who's behind: the newest the signed list names (releases.js), checked against its
// manifest on GitHub; whether this site is behind it (the dot on the owner's picture, "Update available"), whether a
// security fix is waiting (Home), and which of the owner's groups run an older version than the site. Read by the
// Update page (update.js), automatic updates (auto.js), friends' checks and every owner page's header.
import { decode } from "../../public/static/signed.js";
import pkg from "../../package.json";
import { autoState, FIX_SETTLED_SECONDS, listForward } from "./autostate.js";
import { signedList } from "./releases.js";
import { now, sha256Hex } from "../base/util.js";
import { isLaterVersion, TAG_RE } from "../base/version.js";
import { getSetting, setSetting, SETTING } from "../base/settings.js";
import { groupJoinedSql } from "../copies/predicates.js";
import { onCloudflare } from "../base/hosting.js";
import { standIn } from "../base/testing.js";

const VERSION = pkg.version;
const REPO = pkg.afterwrd.releases;

/** Where this release is published: the code a group this site made is updated to (groupsites.js makes them with it). */
export const GROUP_RELEASE = `https://github.com/${pkg.afterwrd.releases}/releases/download/v${pkg.version}`;

const CHECK_SECONDS = 900; // how often the dot on the picture (and "Update available") looks for a new release
const REFRESH_WAIT_MS = 1500; // how long a page waits for GitHub's answer when it's the one asking
const FRESH_SECONDS = 300; // how long the Update page trusts its last answer from GitHub

/**
 * The signed list of releases, if it's genuine and no older than one this site has already seen; a newer one is noted
 * (as automatic updates do: auto.js), so an older genuine list put back later, with a release since pulled, isn't taken.
 */
async function currentList(env, origin) {
  const list = await signedList(env, origin);
  return list && (await listForward(env.DB, list, await autoState(env.DB))) ? list : null;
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

/** A release's manifest from GitHub: {manifest, sha256}. */
async function manifestAt(address) {
  const response = await fetch(address, { headers: { "User-Agent": "afterwrd" } });
  if (!response.ok) throw new Error(`GitHub said ${response.status}`);
  const bytes = new Uint8Array(await response.arrayBuffer());
  const sha256 = await sha256Hex(bytes);
  const manifest = decode(bytes);
  if (!manifest) throw new Error("a release's manifest isn't readable");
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

// The newest release this site may install: GitHub's latest if it's signed with afterwrd's own key (releases.js),
// exactly as signed; otherwise the newest that is, and GitHub's newer one only named, as waiting for its signature
// (`unsigned`). So its notes and its "fixes a security problem" are only ever a signed release's. Manifests are
// fetched from GitHub's download links rather than its API: the API allows 60 anonymous requests an hour per address,
// and Workers share their addresses with many others. The answer is kept in settings ('latest_release') and reused
// for a few minutes, or for longer if GitHub can't be reached.
export async function latestRelease(env, origin) {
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

/**
 * Whether the owner started a group from a site they've since moved from: theirs, and on Cloudflare, but a download never
 * says where a group's site is there (move/export.js), so this site can't update or delete it.
 * @param {Record<string, any>} group @param {any} env
 */
export const startedElsewhere = (group, env) => group.role === "owner" && !group.script && onCloudflare(String(group.origin), env);

/** Which afterwrd a group's site is running, or null if it couldn't be reached. */
async function groupVersion(origin) {
  const ping = await fetch(`${origin}/_group/ping`, { redirect: "manual", signal: AbortSignal.timeout(5000) })
    .then((r) => (r.ok ? r.json() : null)).catch(() => null);
  return typeof ping?.version === "string" && /^\d+\.\d+\.\d+$/.test(ping.version) ? ping.version : null;
}

const behind = (groups) => groups.filter((g) => g.version && isLaterVersion(VERSION, g.version));

/** The groups started elsewhere (startedElsewhere) that run an older version than this site, for the Update page to say so. */
export async function movedGroupsBehind(env) {
  const { results } = await env.DB.prepare(`SELECT id, name, origin, role, script FROM groups
    WHERE ${groupJoinedSql()} AND role = 'owner' AND (script IS NULL OR script = '') ORDER BY name COLLATE NOCASE`).all();
  return behind(await Promise.all(results.filter((g) => startedElsewhere(g, env))
    .map(async (g) => ({ id: Number(g.id), name: String(g.name), version: await groupVersion(g.origin) }))));
}

/** The groups this site made, with the version each is running (null if it couldn't be reached). */
export async function madeGroups(db) {
  const { results } = await db.prepare(`SELECT id, name, origin, script, account, database FROM groups
    WHERE ${groupJoinedSql()} AND role = 'owner' AND script IS NOT NULL AND script != '' ORDER BY name COLLATE NOCASE`).all();
  return Promise.all(results.map(async (g) => ({ ...g, version: await groupVersion(g.origin) })));
}

/** Those of them running an older version than this site. */
export const groupsBehind = async (db) => behind(await madeGroups(db));
