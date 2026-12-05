// Installing or updating afterwrd in someone's own Cloudflare account, through Cloudflare's API with a token they
// give us. Used by the site's Update page (src/update.js) and the installer at install.afterwrd.app
// (central/index.js). Nothing here stores the token.
//
// A release is a folder of files published at `base` (a GitHub release): manifest.json lists every code module
// and site file with its SHA-256, and each file is published under its hash. Every file is checked against
// its hash before it's used, so a release can't be swapped piecemeal; the manifest itself is checked against the hash
// signed with afterwrd's own key (signing.js), by every caller: updates, groups and install.afterwrd.app.
import { randomToken, sha256Hex, toBase64 } from "./util.js";

export const API = "https://api.cloudflare.com/client/v4";

// Where the API calls below go: Cloudflare's, except when the installer at install.afterwrd.app is being tested on
// this computer against a stand-in (central/index.js sets it per request, and only for a localhost address).
let apiBase = API;
export const useApiBase = (base) => { apiBase = base || API; };

// Cloudflare's API stumbles now and then for a minute or so (a 5xx, often a 504 with no answer in it): a read is asked
// once more after a moment. Changes aren't, as one that timed out may still have happened.
const RETRY_MS = 1000;

export async function api(token, path, init = {}) {
  const headers = { Authorization: `Bearer ${token}` };
  if (typeof init.body === "string") headers["Content-Type"] = "application/json";
  const once = async () => {
    const response = await fetch(`${apiBase}${path}`, { ...init, headers });
    const data = await response.json().catch(() => ({}));
    if (!response.ok || data.success === false) {
      const said = data.errors?.map((e) => e.message).join("; ");
      throw Object.assign(new Error(said ? `Cloudflare said: ${said}`
        : response.status >= 500 ? `Cloudflare didn't answer properly (HTTP ${response.status}).` : `Cloudflare said: HTTP ${response.status}`),
      { status: response.status });
    }
    return data.result;
  };
  if (init.method && init.method !== "GET") return once();
  try {
    return await once();
  } catch (error) {
    if (error.status && error.status < 500) throw error;
    await new Promise((resolve) => setTimeout(resolve, RETRY_MS));
    return once();
  }
}

/** A Worker's settings, or null only when Cloudflare says there's no such Worker (any other failure is thrown). */
export async function workerSettings(token, account, script) {
  try {
    return await api(token, `/accounts/${account}/workers/scripts/${script}/settings`);
  } catch (error) {
    if (error.status === 404) return null;
    throw error;
  }
}

/**
 * The account (of those the token can see) whose Worker serves `hostname` (<script>.<name>.workers.dev), and that
 * Worker's settings: the account whose workers.dev name is <name>, with a Worker called <script>. The name of the
 * Worker alone isn't enough: every install's is called afterwrd, so someone who allows two accounts (a test one,
 * say) can have one in each, and updating the wrong one would leave their own site as it was (0.34.1).
 */
export async function findWorker(token, hostname) {
  const [script, name, ...rest] = String(hostname).split(".");
  if (!script || !name || rest.join(".") !== "workers.dev") throw new Error("This works from your site's workers.dev address.");
  const get = (path) => fetch(`${apiBase}${path}`, { headers: { Authorization: `Bearer ${token}` } });
  for (const account of (await api(token, "/accounts")).slice(0, 20)) {
    const own = await get(`/accounts/${account.id}/workers/subdomain`).then((r) => (r.ok ? r.json() : null)).catch(() => null);
    if (own?.result?.subdomain !== name) continue;
    const response = await get(`/accounts/${account.id}/workers/scripts/${script}/settings`);
    if (response.ok) return { account: account.id, settings: (await response.json()).result };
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
  const manifest = JSON.parse(new TextDecoder().decode(bytes));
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
export async function uploadAssets(token, account, script, release, { most = Infinity } = {}) {
  const { manifest } = release;
  const byHash = new Map(manifest.assets.map((a) => [a.hash, a]));
  const session = await api(token, `/accounts/${account}/workers/scripts/${script}/assets-upload-session`, {
    method: "POST",
    body: JSON.stringify({ manifest: Object.fromEntries(manifest.assets.map((a) => [a.path, { hash: a.hash, size: a.size }])) }),
  });
  let jwt = session.jwt;
  let done = 0;
  for (const bucket of session.buckets ?? []) {
    if (done >= most) return null;
    done += bucket.length;
    const form = new FormData();
    for (const hash of bucket) {
      const asset = byHash.get(hash);
      form.append(hash, new File([toBase64(await release.file(asset.sha256))], hash, { type: asset.type }));
    }
    const uploaded = await api(session.jwt, `/accounts/${account}/workers/assets/upload?base64=true`, { method: "POST", body: form });
    jwt = uploaded?.jwt ?? jwt;
  }
  return jwt;
}

/**
 * The database a new site would use: an empty one of that name (left by an install that stopped partway) or a new
 * one. One with tables in it is someone's data, perhaps an earlier afterwrd's, so it's never taken over: that would
 * hand the new site the old one's owner, or break it if the old one was a different version. It's never deleted
 * here either; the person decides.
 */
export async function findOrCreateDatabase(token, account, name, call = api) {
  const found = await databaseInUse(token, account, name, call);
  if (found?.tables) throw new Error(databaseTakenMessage(name));
  return found ?? call(token, `/accounts/${account}/d1/database`, { method: "POST", body: JSON.stringify({ name }) });
}

/** The database called `name`, with how many tables it holds (Cloudflare's own aside), or null if there's none. */
export async function databaseInUse(token, account, name, call = api) {
  const found = (await call(token, `/accounts/${account}/d1/database?name=${encodeURIComponent(name)}`)).find((d) => d.name === name);
  if (!found) return null;
  const answer = await call(token, `/accounts/${account}/d1/database/${found.uuid}/query`, { method: "POST",
    body: JSON.stringify({ sql: "SELECT COUNT(*) AS n FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite\\_%' ESCAPE '\\' AND name NOT LIKE '\\_cf\\_%' ESCAPE '\\'" }) });
  const tables = Number(answer?.[0]?.results?.[0]?.n);
  // An answer in a shape not expected is taken as "has things in it": never take over a database by mistake.
  return { ...found, tables: Number.isFinite(tables) ? tables : 1 };
}

export const databaseTakenMessage = (name) => `There's already a database called "${name}" in this Cloudflare account with `
  + "things in it, probably from an earlier afterwrd. Choose another address. Or, if you don't need what's in it, "
  + "delete it in Cloudflare (Storage & databases → D1) and press Install again.";

/** The D1 database an existing afterwrd uses, or null for a Worker that isn't afterwrd yet. */
export function existingDatabase(settings) {
  const binding = settings.bindings?.find((b) => b.type === "d1" && b.name === "DB");
  return binding ? binding.id ?? binding.database_id : null;
}

/**
 * The database a deploy over this Worker must keep: its id, or null if it has none. A deploy sends the bindings afresh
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
 * D1 database, `D1_BINDING`, is apart: a site from before 0.57.0 still has one, and new ones are made without.)
 */
export const SITE_BINDINGS = ["assets ASSETS", "durable_object_namespace MEDIA MediaStore", "durable_object_namespace OUTBOX Outbox", "version_metadata VERSION"];
export const D1_BINDING = "d1 DB";

/**
 * The secrets a site's Worker may have: the setup code; the key calls to its objects carry (sqlite.js); and a token
 * sites before 0.20 kept (harmless if one is left). A group's site has its own key besides.
 */
export const SITE_SECRETS = new Set(["SETUP_CODE", "UPDATE_TOKEN", "OUTBOX_KEY"]);
export const GROUP_SECRETS = new Set([...SITE_SECRETS, "GROUP_KEY"]);

/**
 * Whether a Worker's settings are afterwrd's: its site object (the `Outbox` class), and either the database sites had
 * before they moved into it or the key afterwrd gives every Worker it makes. "group" for a group's site (it has a
 * GROUP_KEY), "site" for a person's, or null.
 * @param {any} settings
 * @returns {"site" | "group" | null}
 */
export function workerKind(settings) {
  const bindings = Array.isArray(settings?.bindings) ? settings.bindings : [];
  const secret = (name) => bindings.some((b) => b?.type === "secret_text" && b?.name === name);
  if (!bindings.some((b) => b?.type === "durable_object_namespace" && b?.class_name === "Outbox")) return null;
  if (!existingDatabase({ bindings }) && !secret("OUTBOX_KEY")) return null;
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
 * Uploads the release's code as a new version of `script`. A fresh install gets `secrets` (the setup code); an
 * update keeps the Worker's existing secrets. The photo store's class is only created if the Worker hasn't got
 * it yet, so photos already stored are untouched.
 */
export async function deployVersion(token, account, script, release, options) {
  const { metadata } = releaseMetadata(release, options);
  await api(token, `/accounts/${account}/workers/scripts/${script}`, { method: "PUT", body: await releaseForm(release, metadata) });
}

/**
 * Uploads the release's code as a new version of `script` WITHOUT making it live (Cloudflare's Worker versions), and
 * returns its id: nothing runs it, and the database isn't touched, until switchTo() makes it live. Refuses a release
 * that adds a Durable Object class (a new store), which Cloudflare only accepts as a direct deploy (`needsHand`).
 */
export async function stageVersion(token, account, script, release, options) {
  const { metadata, newClasses } = releaseMetadata(release, options);
  if (newClasses.length) throw Object.assign(new Error("This release adds a new kind of store, so it has to be installed by hand."), { needsHand: true });
  const result = await api(token, `/accounts/${account}/workers/scripts/${script}/versions`, { method: "POST", body: await releaseForm(release, metadata) });
  if (typeof result?.id !== "string") throw new Error("Cloudflare didn't say which version it made.");
  return result.id;
}

/** The one version serving all of `script`'s visitors, or null if it's more than one (or none). */
export async function liveVersion(token, account, script) {
  const serving = (await api(token, `/accounts/${account}/workers/scripts/${script}/deployments`))?.deployments?.[0]?.versions ?? [];
  return serving.length === 1 && serving[0].percentage === 100 && typeof serving[0].version_id === "string" ? serving[0].version_id : null;
}

/** Makes version `id` of `script` serve everyone. */
export async function switchTo(token, account, script, id) {
  await api(token, `/accounts/${account}/workers/scripts/${script}/deployments`, {
    method: "POST", body: JSON.stringify({ strategy: "percentage", versions: [{ version_id: id, percentage: 100 }] }),
  });
}

/**
 * The secrets a person's site updating itself carries into the new version, by value, from its own env: the ones
 * afterwrd sets (the setup code, the key its objects' calls carry). With them, an update keeps no other secret, so one
 * planted while someone had brief write access to the account (HOSTING=self, say) goes at the next update, as with a
 * repair (security review 2026-12 I2). (UPDATE_TOKEN, a Cloudflare token sites before 0.20 kept, goes too.)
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
      // looking at the Worker that answers at the site's address (src/checks.js).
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
