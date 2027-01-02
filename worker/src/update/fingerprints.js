// Fingerprints of signed releases that this site has seen Cloudflare give in its own account.
//
// Friends' checks compare a site's code with the fingerprint ("etag") Cloudflare gives it, against the one in the
// signed list (releases.js), made on signing day. Cloudflare changes how it works fingerprints out now and then (twice
// in December 2026), and every site that updated afterwards then looked tampered with. So this site also keeps the
// fingerprints it has seen Cloudflare give a signed release's code *in its own account*:
//
//   - its own uploads of a release, when it updates itself or a group (noteOwnUpload): no extra calls but one read;
//   - ones it works out when a friend's check doesn't match (workOut, the "fc-fingerprint" step): the release's code,
//     checked against the signed manifest, uploaded as a version of a placeholder Worker in its own account that's
//     never made live, its etag read back, and the placeholder deleted straight away.
//
// Never from anything a friend's site says. Only releases still in the signed list count (withKept), so a fingerprint
// kept for a release that's since been pulled is never believed.
//
// Kept as one setting: {"<version>": {"etags": {"<etag>": {"at": …, "how": "own update" | "worked out"}}, "tried": …,
// "failed": how many times running it couldn't be worked out}}.
import { loadRelease, workerAt } from "./deploy.js";
import { getSetting, removeSetting, SETTING, setSetting } from "../base/settings.js";
import { now, randomHex } from "../base/util.js";

const KEY = SETTING.fingerprints;
const SHA_RE = /^[0-9a-f]{64}$/;
const ETAGS_A_RELEASE = 4; // kept for one release, newest first (Cloudflare's changes are months apart, if that)
const RELEASES_KEPT = 10; // releases kept at all, newest first
export const PLACEHOLDER = "afterwrd-fingerprint";
const PLACEHOLDER_RE = /^afterwrd-fingerprint-[0-9a-f]{16}$/;

/** What's kept. @param {D1Database} db */
async function kept(db) {
  try {
    const value = JSON.parse((await getSetting(db, KEY)) ?? "{}");
    return value && typeof value === "object" && !Array.isArray(value) ? value : {};
  } catch {
    return {};
  }
}

/** Keeps `etag` for `version` (and when it was tried, if `tried`), pruned. */
async function keep(db, version, etag, how, { tried = false, failed = undefined } = {}) {
  const all = await kept(db);
  const entry = all[version] ?? { etags: {} };
  if (etag) entry.etags = Object.fromEntries(Object.entries({ ...entry.etags, [etag]: { at: now(), how } })
    .sort(([, a], [, b]) => b.at - a.at).slice(0, ETAGS_A_RELEASE));
  if (tried) entry.tried = now();
  if (failed !== undefined) entry.failed = failed;
  all[version] = entry;
  const newest = Object.entries(all).sort(([, a], [, b]) => latest(b) - latest(a)).slice(0, RELEASES_KEPT);
  await setSetting(db, KEY, JSON.stringify(Object.fromEntries(newest))).run();
}
const latest = (entry) => Math.max(entry.tried ?? 0, ...Object.values(entry.etags ?? {}).map((e) => e.at ?? 0));

/**
 * The signed list with each release's fingerprints: the signed one and those kept here (`etags`, a Set; empty for a
 * release signed before fingerprints, as before). Only releases in the list: one pulled since is never believed.
 */
export async function withKept(db, list) {
  const all = await kept(db);
  const releases = new Map();
  for (const [version, r] of list.releases) {
    const etags = new Set([r.etag, ...Object.keys(all[version]?.etags ?? {})].filter((e) => e && SHA_RE.test(e)));
    releases.set(version, { ...r, etags });
  }
  return { ...list, releases };
}

/**
 * Whether `version`'s fingerprint is to be worked out here now (`due`: at most once a day, or an hour after it failed), and
 * how many times running it has failed (`failed`).
 */
export async function lastTried(db, version) {
  const { tried = 0, failed = 0 } = (await kept(db))[version] ?? {};
  return { due: tried <= now() - (failed ? 3600 : 86400), failed };
}

/** Notes that `version`'s is about to be worked out (workOut): counted as failed until it has been, whatever stops it. */
export const noteTry = (db, version, failed) => keep(db, version, null, null, { tried: true, failed: failed + 1 });

/** The etag Cloudflare gave a version of a Worker (it can take a moment to find one just made: asked a few times). */
async function versionEtag(/** @type {import("./deploy.js").WorkerAt} */ { cf, at }, id, tries = 4) {
  for (let attempt = 1; ; attempt++) {
    try {
      const etag = (await cf.get(`${at}/versions/${encodeURIComponent(id)}`))?.resources?.script?.etag;
      return SHA_RE.test(etag ?? "") ? etag : null;
    } catch (error) {
      if (error.status !== 404 || attempt >= tries) throw error;
      await new Promise((resolve) => setTimeout(resolve, 1500));
    }
  }
}

/**
 * After this site uploads a signed release's code (its own update, or a group's): the etag Cloudflare gave it, kept.
 * Best effort: one read, and never in the way of the update.
 */
export async function noteOwnUpload(db, worker, versionId, version) {
  try {
    const etag = await versionEtag(worker, versionId, 1);
    if (etag) await keep(db, version, etag, "own update");
  } catch {
    // (Not kept: a check that needs it works it out.)
  }
}

/**
 * Works out `version`'s fingerprint as Cloudflare gives it today, in this site's own account (the "fc-fingerprint"
 * step): {etag, differs} (differs: from the signed one). `cf` has this site's own automatic-updates grant.
 */
export async function workOut(db, cf, account, releasesBase, version, signed) {
  const release = await loadRelease(`${releasesBase}/v${version}`, signed.manifestSha256);
  // A name of its own each time, noted before it's made, so this never writes over or deletes a Worker it didn't make. One
  // left by a run that died partway goes first.
  const left = await getSetting(db, SETTING.fingerprintWorker);
  // (If it can't be deleted just now, nothing more is made: its name is the only way to find it again.)
  if (left && PLACEHOLDER_RE.test(left)) {
    await cf.send("DELETE", `${workerAt(cf, account, left).at}?force=true`).catch((error) => { if (error.status !== 404) throw error; });
  }
  const name = `${PLACEHOLDER}-${randomHex(8)}`;
  await setSetting(db, SETTING.fingerprintWorker, name).run();
  const placeholder = workerAt(cf, account, name);
  const { at } = placeholder;
  const { manifest } = release;
  try {
    // The placeholder: answers nothing, not on workers.dev.
    const form = new FormData();
    form.append("metadata", new Blob([JSON.stringify({ main_module: "index.js", compatibility_date: manifest.compatibility_date })], { type: "application/json" }));
    form.append("index.js", new File(["export default { fetch() { return new Response(null, { status: 404 }); } };\n"], "index.js",
      { type: "application/javascript+module" }));
    await cf.send("PUT", at, form);
    await cf.send("POST", `${at}/subdomain`, { enabled: false, previews_enabled: false }).catch(() => {});
    // The release's code (checked against the signed manifest as it's downloaded), as a version never made live: the
    // same metadata signing uses (scripts/sign.mjs etagOf), as bindings and the like don't change the fingerprint.
    const code = new FormData();
    code.append("metadata", new Blob([JSON.stringify({ main_module: manifest.main_module, compatibility_date: manifest.compatibility_date,
      compatibility_flags: manifest.compatibility_flags })], { type: "application/json" }));
    for (const m of manifest.modules) code.append(m.name, new File([await release.file(m.sha256)], m.name, { type: m.type }));
    const made = await cf.send("POST", `${at}/versions`, code);
    if (typeof made?.id !== "string") throw new Error("Cloudflare didn't say which version it made.");
    const etag = await versionEtag(placeholder, made.id);
    if (!etag) throw new Error(`Cloudflare didn't give afterwrd ${version} a fingerprint.`);
    await keep(db, version, etag, "worked out", { failed: 0 });
    return { etag, differs: etag !== signed.etag };
  } finally {
    await cf.send("DELETE", `${at}?force=true`).then(() => removeSetting(db, SETTING.fingerprintWorker).run()).catch(() => {});
  }
}
