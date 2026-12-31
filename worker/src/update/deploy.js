// Installing or updating afterwrd in someone's own Cloudflare account, through Cloudflare's API with a token they
// give us. Used by the site's Update page (src/update/update.js) and the installer at install.afterwrd.app
// (central/index.js). Nothing here stores the token.
//
// A release is a folder of files published at `base` (a GitHub release): manifest.json lists every code module
// and site file with its SHA-256, and each file is published under its hash. Every file is checked against
// its hash before it's used, so a release can't be swapped piecemeal; the manifest itself is checked against the hash
// signed with afterwrd's own key (releases.js), by every caller: updates, groups and install.afterwrd.app.
import { decode } from "../../public/static/signed.js";
import { randomToken, sha256Hex, toBase64 } from "../base/util.js";
import { standIn } from "../base/testing.js";
import pkg from "../../package.json";

/**
 * One Worker in an account, and the token's client it's reached with (cloudflareapi.js): what everything here that
 * looks at or changes a Worker is given. `at`: its address in Cloudflare's API.
 * @param {import("./cloudflareapi.js").CloudflareWriter} cf @param {string} account @param {string} script
 */
export const workerAt = (cf, account, script) => ({ cf, account, script, at: `/accounts/${account}/workers/scripts/${script}` });
/** @typedef {ReturnType<typeof workerAt>} WorkerAt */

/** A Worker's settings, or null only when Cloudflare says there's no such Worker (any other failure is thrown). */
export async function workerSettings(/** @type {WorkerAt} */ { cf, at }) {
  try {
    return await cf.get(`${at}/settings`);
  } catch (error) {
    if (error.status === 404) return null;
    throw error;
  }
}

/**
 * The Worker that serves `hostname` (<script>.<name>.workers.dev): the one called <script>, in the account (of those the
 * token can see) whose workers.dev name is <name>. The name of the Worker alone isn't enough: every install's is called
 * afterwrd, so someone who allows two accounts (a test one, say) can have one in each, and updating the wrong one would
 * leave their own site as it was.
 * @param {import("./cloudflareapi.js").CloudflareWriter} cf @param {string} hostname
 */
export async function findWorker(cf, hostname) {
  const [script, name, ...rest] = String(hostname).split(".");
  if (!script || !name || rest.join(".") !== "workers.dev") throw new Error("This works from your site's workers.dev address.");
  for (const account of (await cf.get("/accounts")).slice(0, 20)) {
    const own = await cf.get(`/accounts/${account.id}/workers/subdomain`).catch(() => null);
    if (own?.subdomain !== name) continue;
    const worker = workerAt(cf, account.id, script);
    if (await workerSettings(worker).catch(() => null)) return worker;
  }
  throw new Error(`Couldn't find this site's Worker (${script} at ${name}.workers.dev) in the Cloudflare account you allowed. `
    + "When Cloudflare asks, allow the account this site is in.");
}

// GitHub sometimes answers a download with a 5xx (a 504 once stopped an update) or drops the connection, so
// each download is tried up to 3 times, a second and then 3 seconds apart. Every try is one of the 50 calls the free
// plan allows a request (two with GitHub's redirect to where the file is), so a release gets at most 6 extra tries.
const TRY_AGAIN_MS = [1000, 3000];
const SPARE_TRIES = 6;
const DOWNLOAD_TIMEOUT_MS = 60_000;

export async function loadRelease(base, manifestSha256 = null) {
  const tries = { spare: SPARE_TRIES };
  const download = (url) => downloadWithRetries(url, tries);
  const bytes = await download(`${base}/manifest.json`);
  if (manifestSha256 && (await sha256Hex(bytes)) !== manifestSha256) {
    throw new Error("The release doesn't match the fingerprint it should have, so nothing was installed.");
  }
  const manifest = decode(bytes);
  if (!manifest) throw new Error("The release's manifest isn't readable, so nothing was installed.");
  return {
    manifest,
    async file(hash) {
      const contents = await download(`${base}/${hash}`);
      if ((await sha256Hex(contents)) !== hash) throw new Error("A release file doesn't match its fingerprint, so nothing was installed.");
      return contents;
    },
  };
}

/** How many site files one request uploads at most (each a download from GitHub: two or three calls of the 50). */
export const FILES_AT_ONCE = 8;

/**
 * Uploads the release's site files (unchanged ones are skipped by Cloudflare); returns the token deploying needs.
 * With `most`, it stops after the first whole bucket (Cloudflare's grouping) that takes it to that many files and
 * returns null: call it again for the rest, which Cloudflare then leaves out, as it keeps what's been uploaded. Each
 * file is a download from GitHub, two or three of a request's 50 calls with the redirects, and a new site has every
 * file to upload.
 */
export async function uploadAssets(/** @type {WorkerAt} */ worker, release, { most = Infinity } = {}) {
  const session = await assetsSession(worker, release);
  let jwt = session.jwt;
  let done = 0;
  for (const bucket of session.buckets) {
    if (done >= most) return null;
    done += bucket.length;
    jwt = (await uploadBucket(worker, release, session.jwt, bucket)) ?? jwt;
  }
  return jwt;
}

/**
 * Tells Cloudflare which site files the release has. `buckets`: those it hasn't got (their hashes), in the groups it
 * wants them uploaded in; `jwt`: what uploading them needs, or, with none to upload, what deploying does.
 * @returns {Promise<{ jwt: string, buckets: string[][] }>}
 */
export async function assetsSession(/** @type {WorkerAt} */ { cf, at }, { manifest }) {
  const session = await cf.send("POST", `${at}/assets-upload-session`,
    { manifest: Object.fromEntries(manifest.assets.map((a) => [a.path, { hash: a.hash, size: a.size }])) });
  return { jwt: session.jwt, buckets: session.buckets ?? [] };
}

/**
 * Uploads one of a session's buckets, its files downloaded side by side (a Worker makes at most six calls at once: the
 * rest wait their turn). Returns the token deploying needs if that was the last of them, or null.
 */
export async function uploadBucket(/** @type {WorkerAt} */ { cf, account }, release, sessionJwt, /** @type {string[]} */ bucket) {
  const files = await Promise.all(bucket.map(async (hash) => {
    const asset = release.manifest.assets.find((a) => a.hash === hash);
    if (!asset) throw new Error("That file isn't part of this release.");
    return new File([toBase64(await release.file(asset.sha256))], hash, { type: asset.type });
  }));
  const form = new FormData();
  for (const file of files) form.append(file.name, file);
  const uploaded = await cf.send("POST", `/accounts/${account}/workers/assets/upload?base64=true`, form, { as: sessionJwt });
  return uploaded?.jwt || null;
}

/**
 * The D1 database bound to a Worker, or null. A group's site has one, made with it (groupsites.js), and it's how this
 * site knows the Worker is still that group's (isGroupWorker). TRANSITION(every site on 3.0.0): a person's site may
 * still have one, which its next update or repair leaves behind (unbound, not deleted).
 */
export function existingDatabase(settings) {
  const binding = settings.bindings?.find((b) => b.type === "d1" && b.name === "DB");
  return binding ? binding.id ?? binding.database_id : null;
}

/**
 * The database a deploy over a group's Worker must keep: its id, or null if it has none. A deploy sends the bindings afresh
 * and Cloudflare keeps only secrets, so one that left out a database it has would drop it: if there's a database
 * binding whose id can't be read, that's refused rather than taken for "no database".
 */
export function databaseToKeep(settings) {
  const id = existingDatabase(settings);
  if (!id && settings.bindings?.some((b) => b.type === "d1" && b.name === "DB")) {
    throw new Error("This Worker has a database that couldn't be read from Cloudflare's answer, so it wasn't changed.");
  }
  return id;
}

// --- what an afterwrd Worker looks like ----------------------------------------------------------------------------------
// Written once, here: what a site is given when it is made or updated (releaseMetadata), what a friend's check expects
// to find (checks.js), and what the installer, an update and a group's deletion take for "this Worker is afterwrd's".

/**
 * The bindings a site's Worker has, as a friend's check writes them: "type NAME", or with the class for a store. (The
 * D1 database, `D1_BINDING`, is apart: none is given a person's site; TRANSITION(every site on 3.0.0): one may still have one.)
 */
export const SITE_BINDINGS = ["assets ASSETS", "durable_object_namespace MEDIA MediaStore", "durable_object_namespace OUTBOX Outbox", "version_metadata VERSION"];
export const D1_BINDING = "d1 DB";

/** The secrets a site's Worker may have: the setup code and the key calls to its objects carry (objects.js). A group's site has its own key besides. */
export const SITE_SECRETS = new Set(["SETUP_CODE", "OUTBOX_KEY"]);
export const GROUP_SECRETS = new Set([...SITE_SECRETS, "GROUP_KEY"]);

/**
 * Whether a Worker's settings are afterwrd's: its site object (the `Outbox` class) and the key afterwrd gives every
 * Worker it makes (every one has it). "group" for a group's site (it has a GROUP_KEY), "site" for a
 * person's, or null.
 * @param {any} settings
 * @returns {"site" | "group" | null}
 */
export function workerKind(settings) {
  const bindings = Array.isArray(settings?.bindings) ? settings.bindings : [];
  const secret = (name) => bindings.some((b) => b?.type === "secret_text" && b?.name === name);
  if (!bindings.some((b) => b?.type === "durable_object_namespace" && b?.class_name === "Outbox")) return null;
  if (!secret("OUTBOX_KEY")) return null;
  return secret("GROUP_KEY") ? "group" : "site";
}

/** This site's Worker name and workers.dev subdomain, from its address; throws if it isn't on workers.dev. */
export function whereAmI(url) {
  if (!url.hostname.endsWith(".workers.dev")) throw new Error("This works from your site's workers.dev address.");
  const [script, ...rest] = url.hostname.split(".");
  return { script, domain: rest.join(".") };
}

/** Whether the Worker these are the settings of is still this group's: bound to the database made for it. */
export const isGroupWorker = (settings, group) => Boolean(settings && group.database && existingDatabase(settings) === group.database);

/**
 * Uploads the release's code as the Worker's new version, live at once. A fresh install gets `secrets` (the setup code); an
 * update keeps the Worker's existing secrets. The photo store's class is only created if the Worker hasn't got
 * it yet, so photos already stored are untouched.
 */
export async function deployVersion(/** @type {WorkerAt} */ { cf, at }, release, options) {
  const { metadata } = releaseMetadata(release, options);
  await cf.send("PUT", at, await releaseForm(release, metadata));
}

/**
 * Uploads the release's code as a new version of the Worker WITHOUT making it live (Cloudflare's Worker versions), and
 * returns its id: nothing runs it, and the database isn't touched, until switchTo() makes it live. Refuses a release
 * that adds a Durable Object class (a new store), which Cloudflare only accepts as a direct deploy (`needsHand`).
 */
export async function stageVersion(/** @type {WorkerAt} */ { cf, at }, release, options) {
  const { metadata, newClasses } = releaseMetadata(release, options);
  if (newClasses.length) throw Object.assign(new Error("This release adds a new kind of store, so it has to be installed by hand."), { needsHand: true });
  const result = await cf.send("POST", `${at}/versions`, await releaseForm(release, metadata));
  if (typeof result?.id !== "string") throw new Error("Cloudflare didn't say which version it made.");
  return result.id;
}

/** The one version serving all of the Worker's visitors, or null if it's more than one (or none). */
export async function liveVersion(/** @type {WorkerAt} */ { cf, at }) {
  const serving = (await cf.get(`${at}/deployments`))?.deployments?.[0]?.versions ?? [];
  return serving.length === 1 && serving[0].percentage === 100 && typeof serving[0].version_id === "string" ? serving[0].version_id : null;
}

/** Makes the Worker's version `id` serve everyone. */
export async function switchTo(/** @type {WorkerAt} */ { cf, at }, id) {
  await cf.send("POST", `${at}/deployments`, { strategy: "percentage", versions: [{ version_id: id, percentage: 100 }] });
}

/** Puts a Worker just made on its workers.dev address: one made through the API isn't until it's switched on. */
export async function turnOnAddress(/** @type {WorkerAt} */ { cf, at }) {
  await cf.send("POST", `${at}/subdomain`, { enabled: true, previews_enabled: false });
}

/**
 * The secrets a person's site updating itself carries into the new version, by value, from its own env: the ones
 * afterwrd sets (the setup code, the key its objects' calls carry). With them, an update keeps no other secret, so one
 * planted while someone had brief write access to the account (HOSTING=self, say) goes at the next update, as with a
 * repair (security review 2026-12 I2).
 * @param {Record<string, any>} env @returns {Record<string, string>}
 */
export function ownSecrets(env) {
  return Object.fromEntries(["SETUP_CODE", "OUTBOX_KEY"].filter((name) => typeof env[name] === "string" && env[name]).map((name) => [name, env[name]]));
}

/**
 * What Cloudflare is sent with the release's code (and the store classes it would add), for deploying or staging.
 * `own`: the site's own secrets (ownSecrets), when it updates itself: every other secret is dropped. Without it (the
 * installer, groups), the Worker's secrets are all kept.
 */
/** @param {any} release @param {{ jwt: any, databaseId?: any, settings: any, secrets?: Record<string, string>, own?: Record<string, string> | null }} options */
export function releaseMetadata(release, { jwt, databaseId, settings, secrets = {}, own = null }) {
  const { manifest } = release;
  if (own) secrets = { ...own, ...secrets };
  // The key every call to the site's objects carries (objects.js): made at install, or
  // at the first update that finds the Worker without one, then kept with its other secrets.
  if (!secrets.OUTBOX_KEY && !settings.bindings?.some((b) => b.type === "secret_text" && b.name === "OUTBOX_KEY")) {
    secrets = { ...secrets, OUTBOX_KEY: randomToken() };
  }
  const hasStore = (name) => settings.bindings?.some((b) => b.type === "durable_object_namespace" && b.class_name === name);
  const newClasses = manifest.migrations.new_sqlite_classes.filter((name) => !hasStore(name));
  /** @type {Record<string, any>} */
  const metadata = {
    main_module: manifest.main_module,
    compatibility_date: manifest.compatibility_date,
    compatibility_flags: manifest.compatibility_flags,
    bindings: [
      ...(databaseId ? [{ type: "d1", name: "DB", id: databaseId }] : []),
      ...manifest.durable_objects.map((d) => ({ type: "durable_object_namespace", name: d.name, class_name: d.class_name })),
      { type: "assets", name: "ASSETS" },
      // The ID Cloudflare gives this upload, which the site says at /_version so a friend's check can tell it's
      // looking at the Worker that answers at the site's address (src/update/checks.js).
      { type: "version_metadata", name: "VERSION" },
      ...Object.entries(secrets).map(([name, text]) => ({ type: "secret_text", name, text })),
    ],
    ...(!own && { keep_bindings: ["secret_text"] }),
    assets: { jwt, config: manifest.assets_config },
  };
  if (newClasses.length) metadata.migrations = { new_tag: manifest.migrations.new_tag, new_sqlite_classes: newClasses };
  return { metadata, newClasses };
}

async function releaseForm(release, metadata) {
  const form = new FormData();
  form.append("metadata", new Blob([JSON.stringify(metadata)], { type: "application/json" }));
  for (const module of release.manifest.modules) {
    form.append(module.name, new File([await release.file(module.sha256)], module.name, { type: module.type }));
  }
  return form;
}

async function downloadWithRetries(url, tries) {
  for (let attempt = 0; ; attempt++) {
    let status = null; // what GitHub answered, if it answered and it wasn't OK
    let broke = null; // why there was no answer, if there wasn't one
    try {
      const response = await fetch(url, { headers: { "User-Agent": "afterwrd" }, signal: AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS) });
      if (response.ok) return new Uint8Array(await response.arrayBuffer());
      status = response.status;
    } catch (error) { // no answer, it broke off part way, or Cloudflare refused the call (too many in one request)
      broke = error;
    }
    if (broke && /subrequest/i.test(broke.message)) {
      // Asking again can't help: it would only be refused too. Say what happened, so it can be put right.
      throw new Error("Couldn't download the release: this went over the number of calls Cloudflare allows at once. "
        + "Please tell whoever looks after afterwrd.");
    }
    if (broke) console.error(`Download of ${url} failed:`, broke.message);
    const problem = new Error(status ? `Couldn't download the release (${status}).` : "Couldn't download the release: GitHub didn't answer.");
    // A 404 and the like won't change by asking again; a 5xx, 429 or no answer might.
    if (status && status < 500 && status !== 429) throw problem;
    if (attempt >= TRY_AGAIN_MS.length || tries.spare <= 0) throw problem;
    tries.spare--;
    await new Promise((resolve) => setTimeout(resolve, TRY_AGAIN_MS[attempt]));
  }
}

/** Where releases are downloaded from: GitHub (or a stand-in when testing on this computer). */
export function releasesBase(env, origin) {
  return standIn(env, origin, "RELEASES_URL", `https://github.com/${pkg.afterwrd.releases}/releases/download`);
}

/** This site's Worker, found the way the Update page finds it. @param {import("./cloudflareapi.js").CloudflareWriter} cf */
export async function whichWorker(cf, env, origin) {
  // On this computer there's no workers.dev address to go by: the test says which Worker the stand-in has.
  const testWorker = standIn(env, origin, "TEST_WORKER", null);
  if (testWorker) {
    const [account, script] = testWorker.split(":");
    return workerAt(cf, account, script);
  }
  return findWorker(cf, new URL(origin).hostname);
}
