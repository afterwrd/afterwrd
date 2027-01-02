// Checking a friend's site: the code and setup it runs, read from Cloudflare with a token the friend's site handed over
// (friendchecks.js, friends' automatic checks). A site can't vouch for itself, since tampered code could answer from a
// copy of the real code, so the evidence comes from Cloudflare, and the check runs on the checker's site.
//
// What's checked, all read-only:
//   - the Worker named like the site, in the account allowed, with its workers.dev address switched on;
//   - its code, file by file, against the release it says it is (and whether that release is out of date);
//   - what it's connected to: exactly afterwrd's bindings (database, photo store, outbox, site files, its secrets),
//     no settings (plain text variables), no tail Workers or Logpush sending its requests elsewhere, the release's
//     compatibility settings, and one version serving all of its traffic;
//   - that it doesn't hand out its site files without its code checking them (each private file, asked for without signing
//     in, must get the sign-in redirect the code gives, not the file from Cloudflare directly).
// The code carries the hash of every static file (src/base/static.js), so with the above it covers the whole site. Nothing
// else in the friend's account is read: not its log of changes, which says more about them than a check needs.
// (Check links, a friend's check by hand that read that log too, were removed in 2.4: being sent a link to Cloudflare's
// Allow page was something to be wary of, never something to do; security review 2026-11 M10.)
//
// Imports neither side of friends' checks: the site checked (checkgrant.js: tokens handed out, what it's told) and the
// checking site (friendchecks.js) both use it. The owner's buttons are checkadmin.js's.
import { decode } from "../../public/static/signed.js";
import pkg from "../../package.json";
import { FIX_SETTLED_SECONDS } from "./autostate.js";
import { cloudflareReader } from "./cloudflareapi.js";
import { D1_BINDING, SITE_BINDINGS, SITE_SECRETS } from "./deploy.js";
import { readLimited, siteOrigin } from "../signed/sites.js";
import { isLaterVersion } from "../base/version.js";
import { isPublicStatic } from "../base/static.js";
import { now, sha256Hex } from "../base/util.js";
import { standIn, testingHere } from "../base/testing.js";

const REPO = pkg.afterwrd.releases;
const WORKERS_DEV = /^[a-z0-9-]+\.[a-z0-9-]+\.workers\.dev$/;
// The release the bundled code says it is (its package.json, as esbuild writes it in). Not version.js's VERSION_RE.
const BUNDLED_VERSION_RE = /name: "afterwrd-worker",\s*version: "(\d+\.\d+\.\d+)"/;
// How long the site checked has to answer: what it says it is, and all of its files together. A site that never finishes
// answering mustn't hold up the check, and so the friends after it (security review 2027-01 R2).
const SITE_MS = 8000;
const FILES_MS = 30_000;
const OTHER_WORKERS = 8; // other Workers looked at (two calls each, within the free plan's 50 a request)
// The bindings afterwrd gives a personal site, and the secrets it may have (src/update/deploy.js: what a site is made with).
const BINDINGS = [...SITE_BINDINGS, D1_BINDING];
// TRANSITION(every site on 3.0.0): a person's site may still have a D1 database bound, from before its own object held
// everything. Allowed, but not needed: a site without it isn't missing anything, none is given now, and the site's
// next update leaves it behind.
const NO_LONGER_NEEDED = new Set([D1_BINDING]);
const SECRETS = SITE_SECRETS;

/**
 * The afterwrd site an address, link or whole message names: the first something.their-name.workers.dev in it (or,
 * when testing on this computer, an http://localhost address). Null if there isn't one.
 */
export function siteIn(text, env, here) {
  const words = String(text ?? "").trim().slice(0, 2000);
  const found = /(?<![\w.-])([a-z0-9-]+\.[a-z0-9-]+\.workers\.dev)(?![\w-]|\.[\w-])/i.exec(words)?.[1];
  if (found && WORKERS_DEV.test(found.toLowerCase())) return `https://${found.toLowerCase()}`;
  if (testingHere(env, here)) {
    const local = siteOrigin(words, env);
    if (local?.startsWith("http://")) return local;
  }
  return null;
}

// --- the check ---------------------------------------------------------------------------------------------------

const text = (value, max = 120) => (typeof value === "string" ? value.slice(0, max) : "");
/** A check's words for what's serving not having its release's fingerprint. */
export const servingMismatchSaid = (/** @type {string} */ version) =>
  `The code serving visitors isn't afterwrd ${version} as signed (its fingerprint is different), whatever the code handed over says.`;

/**
 * What a token allowed for someone's account shows about their site. `here` is this site's own origin; `fetcher` is for
 * tests. Friends' automatic checks (friendchecks.js) give `signed` (the signed list: the release must be in it, its manifest exactly as signed), `tie` (the
 * account's workers.dev name must be the address's, so a token for some other account can't stand in), and
 * `files: false` (the site files are looked at in a step of their own, siteFiles()).
 *
 * In steps, in this order (each adds to the result and to `problems`, the things that need a look, in words, so they're
 * listed in the order they're found): the Worker (findWorker: none, or several, and nothing else is looked at), the
 * account (tieAccount) and its address (addressOn), its code (readCode: unreadable, and nothing else is looked at), that
 * code against the release (compare), what it's connected to and where its requests go (readLogging, readServing), and
 * its site files.
 * @param {string} token
 * @param {string} site
 * @param {any} env
 * @param {string} here
 * @param {{ latest?: ReleaseInfo, signed?: any, tie?: boolean, files?: boolean }} [options]
 * @param {typeof fetch} [fetcher] what calls Cloudflare (a stand-in, in the tests)
 * @returns {Promise<CheckResult>}
 */
export async function checkSite(token, site, env, here, { latest = {}, signed = null, tie = false, files: lookAtFiles = true } = {}, fetcher = fetch) {
  const script = new URL(site).hostname.split(".")[0];
  /** @type {CheckResult} */
  const result = { site, script, checkedAt: now() };
  /** @type {Look} */
  const look = { ...cloudflareReader(token, env, here, fetcher), env, here, fetcher, site, script, signed, result, problems: [] };

  const found = await findWorker(look);
  if (typeof found === "string") return { ...result, problem: found };
  look.at = `/accounts/${found.account}/workers/scripts/${script}`;
  result.account = found.account.slice(-6);
  if (tie) await tieAccount(look, found.account);
  result.created = Math.floor(Date.parse(found.worker.created_on) / 1000) || null;
  result.modified = Math.floor(Date.parse(found.worker.modified_on) / 1000) || null;
  await addressOn(look);

  const files = await readCode(look);
  if (!files) return { ...result, problem: "unreadable" };
  const manifest = await compare(look, files, latest);

  await readLogging(look);
  try {
    await readServing(look, found, manifest);
  } catch {
    look.problems.push("Couldn't read what it's connected to.");
  }

  if (manifest && lookAtFiles) look.problems.push(...await siteFiles(site, manifest, fetcher));
  result.problems = look.problems;
  return result;
}

/**
 * What a check's steps share: Cloudflare's reader (call, get), the site, the signed list, the result so far, and
 * the problems found so far, in words. `at` is the Worker's address in Cloudflare's API, once it's found.
 * @typedef {{ call: (path: string) => Promise<Response>, get: (path: string) => Promise<any>, env: any, here: string,
 *   fetcher: typeof fetch, site: string, script: string, signed: any, result: CheckResult, problems: string[], at?: string }} Look
 */

/**
 * The Worker: named like the site, in the account(s) the person allowed. It, its account and the account's other
 * Workers, or why there's nothing to check ("missing", "several").
 * @param {Look} look @returns {Promise<{ account: string, worker: any, others: any[] } | "missing" | "several">}
 */
async function findWorker({ get, script }) {
  const found = [];
  for (const account of (await get("/accounts") ?? []).slice(0, 5)) {
    if (typeof account?.id !== "string" || !/^[0-9a-f]{32}$/.test(account.id)) continue;
    const workers = await get(`/accounts/${account.id}/workers/scripts`) ?? [];
    const worker = workers.find((w) => w?.id === script);
    if (worker) found.push({ account: account.id, worker, others: workers.filter((w) => typeof w?.id === "string" && w.id !== script) });
  }
  return found.length === 1 ? found[0] : found.length ? "several" : "missing";
}

/** The account allowed must be the one at the site's address: its workers.dev name is the address's. @param {Look} look @param {string} account */
async function tieAccount({ get, env, here, site, result, problems }, account) {
  result.accountId = account; // for the automatic check's next step; not kept
  const name = (await get(`/accounts/${account}/workers/subdomain`).catch(() => null))?.subdomain;
  // (On this computer a test says what the stand-in account's name is.)
  const expected = standIn(env, here, "TEST_SUBDOMAIN", new URL(site).hostname.split(".")[1]);
  if (typeof name !== "string") {
    result.tieFailed = true;
    problems.push("Couldn't confirm the Cloudflare account that was allowed is the one at the site's address: Cloudflare wouldn't say its workers.dev name.");
  } else if (name !== expected) {
    result.tieFailed = true;
    problems.push("The Cloudflare account that was allowed isn't the one at the site's address (its workers.dev name is different).");
  }
}

/** Its workers.dev address must be switched on, or this Worker isn't the one answering there. @param {Look} look */
async function addressOn({ get, at, problems }) {
  try {
    if (!(await get(`${at}/subdomain`))?.enabled) problems.push("Its workers.dev address is switched off, so this Worker isn't the one answering there.");
  } catch {
    problems.push("Couldn't see whether its workers.dev address is switched on.");
  }
}

/**
 * Its code, as Cloudflare hands it over: each file's hash, by name, and (result.version) the release it says it is.
 * Null if Cloudflare wouldn't hand it over.
 * @param {Look} look @returns {Promise<Map<string, string> | null>}
 */
async function readCode({ call, at, result }) {
  const code = await call(at);
  if (!code.ok || !(code.headers.get("content-type") ?? "").startsWith("multipart/form-data")) return null;
  const files = new Map();
  let version = null;
  for (const [name, value] of (await code.formData()).entries()) {
    const bytes = typeof value === "string" ? new TextEncoder().encode(value) : new Uint8Array(await value.arrayBuffer());
    files.set(name, await sha256Hex(bytes));
    if (name === "index.js") version = BUNDLED_VERSION_RE.exec(new TextDecoder().decode(bytes))?.[1] ?? null;
  }
  result.version = version;
  return files;
}

/**
 * Its code, file by file, against the release it says it is (with a signed list, that release as signed), and whether
 * that release is out of date. The release's manifest, to compare its setup with, or null if there's none to go by.
 * @param {Look} look @param {Map<string, string>} files @param {ReleaseInfo} latest @returns {Promise<any>}
 */
async function compare({ env, here, fetcher, signed, result, problems }, files, latest) {
  const version = result.version;
  if (!version) {
    result.code = "unknown";
    return null;
  }
  const releases = standIn(env, here, "RELEASES_URL", `https://github.com/${REPO}/releases/download`);
  const response = await fetcher(`${releases}/v${version}/manifest.json`, { headers: { "User-Agent": "afterwrd" } });
  const bytes = response.ok ? new Uint8Array(await response.arrayBuffer()) : null;
  let manifest = bytes ? decode(bytes) : null;
  if (manifest && signed) {
    const entry = signed.releases.get(version);
    if (!entry) {
      result.unsigned = true;
      problems.push(`afterwrd ${version} isn't a release signed with afterwrd's own key.`);
    }
    else if (entry.manifestSha256 !== await sha256Hex(bytes)) {
      problems.push(`afterwrd ${version} on GitHub isn't the release that was signed, so it was compared with nothing.`);
      manifest = null;
    }
  }
  if (!manifest || !Array.isArray(manifest.modules)) {
    result.code = response.status === 404 ? "no-release" : "release-unavailable";
    manifest = null;
  } else {
    const expected = new Map(manifest.modules.map((m) => [m.name, m.sha256]));
    const odd = [];
    for (const [name, hash] of files) if (expected.get(name) !== hash) odd.push({ name: text(name, 100), why: expected.has(name) ? "different" : "extra" });
    for (const name of expected.keys()) if (!files.has(name)) odd.push({ name: text(name, 100), why: "missing" });
    result.code = odd.length ? "different" : "matches";
    result.files = odd.slice(0, 20);
  }
  // Older than a security fix only counts once automatic updates have had their chance to install it; till then
  // it's just a newer release (a fix whose signing time isn't known has had it).
  const fixedAt = latest.securityFix ? Number(signed?.releases?.get(latest.securityFix)?.signedAt ?? 0) : 0;
  if (latest.securityFix && isLaterVersion(latest.securityFix, version) && fixedAt <= now() - FIX_SETTLED_SECONDS) {
    problems.push(`It's older than afterwrd ${latest.securityFix}, which fixed a security problem: it needs updating.`);
  } else if (latest.version && isLaterVersion(latest.version, version)) {
    result.newer = latest.version;
  }
  return manifest;
}

/** Where its requests and logs go: nowhere but Cloudflare, as afterwrd sets it. @param {Look} look */
async function readLogging({ get, at, problems }) {
  try {
    const settings = (await get(`${at}/script-settings`)) ?? {};
    if ((settings.tail_consumers ?? []).length) problems.push("Its requests are copied to another Worker (a tail Worker). afterwrd never sets one.");
    if (settings.logpush) problems.push("Its requests are sent out with Logpush. afterwrd never turns that on.");
    if ((settings.observability?.logs?.destinations ?? []).length) problems.push("Its logs are sent to another destination. afterwrd never sets one.");
  } catch {
    problems.push("Couldn't read its logging settings.");
  }
}

/**
 * The version serving its visitors: one, all of the traffic, the one answering at the site's address, the release as
 * signed, connected to exactly afterwrd's bindings, with no other Worker in the account reaching its storage, every
 * request through its code, and the release's compatibility settings. Throws if Cloudflare won't say (the caller notes it).
 * @param {Look} look @param {{ account: string, others: any[] }} found @param {any} manifest
 */
async function readServing({ get, fetcher, site, script, signed, at, result, problems }, { account, others }, manifest) {
  const version = result.version;
  const deployments = (await get(`${at}/deployments`))?.deployments ?? [];
  const serving = deployments[0]?.versions ?? [];
  if (serving.length !== 1 || serving[0].percentage !== 100) {
    problems.push("More than one version of it is serving visitors, so the code checked may not be the code everyone gets.");
    return;
  }
  // Is this the Worker answering at the site's address? The site says which uploaded version it is (/_version);
  // Cloudflare says which version of this Worker is serving. A Worker of the same name in another account, or one
  // in an account that isn't the one at that address, won't match.
  const said = await fetcher(`${site}/_version`, { redirect: "manual", signal: AbortSignal.timeout(SITE_MS) })
    .then(async (r) => (r.ok ? JSON.parse(await readLimited(r, 1000)) : null)).catch(() => null);
  const detail = (await get(`${at}/versions/${encodeURIComponent(serving[0].version_id)}`)) ?? {};
  result.liveVersion = text(serving[0].version_id, 64);
  // Cloudflare hands over the newest upload's code, which needn't be what's serving (an upload can sit there unused
  // over something else that's live). So what's serving is told by its fingerprint: it must be the signed etag of
  // the release it says it is (releases.js; releases signed before etags have none, so can't be confirmed).
  const etag = detail.resources?.script?.etag;
  const signedEtag = signed && version ? signed.releases.get(version)?.etag : null;
  // A friend's automatic check also takes the fingerprints its own site has seen Cloudflare give the release
  // (fingerprints.js withKept): Cloudflare changes how it works them out now and then.
  const known = (version && signed?.releases.get(version)?.etags) || new Set(signedEtag ? [signedEtag] : []);
  if (signed && version && signed.releases.has(version)) {
    if (!known.size) {
      result.servingUnconfirmed = true;
      problems.push(`The code serving visitors couldn't be confirmed: the signed list has no fingerprint for afterwrd ${version}.`);
    } else if (!known.has(etag)) {
      result.servingMismatch = true;
      problems.push(servingMismatchSaid(version));
    }
  }
  const own = detail.resources?.bindings ?? [];
  const have = own.map((b) => b?.type === "durable_object_namespace"
    ? `${b.type} ${b.name} ${b.class_name}` : `${text(b?.type, 40)} ${text(b?.name, 60)}`);
  const extra = have.filter((b) => !BINDINGS.includes(b) && !(b.startsWith("secret_text ") && SECRETS.has(b.slice(12))));
  const missing = BINDINGS.filter((b) => !have.includes(b) && !NO_LONGER_NEEDED.has(b));
  // Without its version piece a site can't say which upload it is, so the comparison can't be made: one plain
  // problem, rather than that and a mismatch that only follows from it.
  const noVersion = missing.includes("version_metadata VERSION") && !said?.id;
  if (noVersion) {
    missing.splice(missing.indexOf("version_metadata VERSION"), 1);
    problems.push("It's missing the piece Cloudflare uses to tell a site which upload it is (afterwrd's installs and updates "
      + "have added it since 0.29), so this check can't be sure the Worker it read is the one answering at the address. "
      + "Updating the site from its Update page puts it back; then ask for another check an hour later.");
  } else if (said?.id !== serving[0].version_id) {
    problems.push(`The site at ${new URL(site).host} isn't the Worker that was checked: they're different uploads. Was the right Cloudflare account allowed?`);
  }
  if (extra.length) problems.push(`It's connected to things afterwrd doesn't use: ${extra.slice(0, 8).join(", ")}.`);
  const wired = storageElsewhere(own, script);
  if (wired.length) problems.push(`Its storage is wired to another Worker, which would see and could change everything it keeps: ${wired.slice(0, 4).join(", ")}. afterwrd never does that.`);
  if (missing.length) problems.push(`It's missing parts afterwrd needs: ${missing.join(", ")}.`);
  await neighbours({ get, script, result, problems }, account, others, own);
  const runtime = detail.resources?.script_runtime ?? {};
  // Every request goes through its code first (run_worker_first), which checks each file it sends against the
  // release (static.js). Otherwise Cloudflare could hand out changed files, its sign-in page's scripts included,
  // whatever the code is, and Cloudflare's fingerprint of the code wouldn't show it.
  if (!filesThroughCode(runtime)) {
    problems.push(runtime.assets ? "Cloudflare sends some of its files without its code checking them first. afterwrd always has every request go through its code."
      : "Couldn't confirm Cloudflare sends every request through its code first.");
  }
  if (manifest && (runtime.compatibility_date !== manifest.compatibility_date
    || [...(runtime.compatibility_flags ?? [])].sort().join() !== [...(manifest.compatibility_flags ?? [])].sort().join())) {
    problems.push("Its compatibility settings aren't the release's.");
  }
}

/**
 * Any other Worker connected to this site's database could read and change everything in it, whatever it's called (a
 * name like a group's included), so each one's bindings are looked at too: a D1 binding to its database, or a binding
 * to one of its objects (Durable Objects), which hold its database and its secrets. Another Worker can bind those by
 * naming this one (`script_name`); Cloudflare lists the binding with the objects' namespace either way. (Groups bind
 * only their own objects, by class alone.) `own` is the site's own bindings.
 * @param {Pick<Look, "get" | "script" | "result" | "problems">} look @param {string} account @param {any[]} others @param {any[]} own
 */
async function neighbours({ get, script, result, problems }, account, others, own) {
  const database = own.find((b) => b?.type === "d1" && b?.name === "DB");
  const databaseId = database?.id ?? database?.database_id;
  const namespaces = new Set(own.filter((b) => b?.type === "durable_object_namespace" && typeof b.namespace_id === "string").map((b) => b.namespace_id));
  const reaches = (b) => (b?.type === "d1" && databaseId && (b.id ?? b.database_id) === databaseId)
    || (b?.type === "durable_object_namespace" && (b.script_name === script || namespaces.has(b.namespace_id)));
  // One that couldn't be read (Cloudflare didn't answer, even when asked again) isn't said to be connected: it's
  // noted as not looked at (`unread`), which the page says plainly, and a friend's automatic check looks again
  // soon, counting it as a finding only if the next check can't read it either (findings.js verdictOf).
  const sharing = [];
  const unread = [];
  for (const other of others.slice(0, OTHER_WORKERS)) {
    try {
      const live = ((await get(`/accounts/${account}/workers/scripts/${encodeURIComponent(other.id)}/deployments`))?.deployments ?? [])[0]?.versions ?? [];
      for (const v of live) {
        const bindings = (await get(`/accounts/${account}/workers/scripts/${encodeURIComponent(other.id)}/versions/${encodeURIComponent(v.version_id)}`))?.resources?.bindings ?? [];
        if (bindings.some(reaches)) { sharing.push(text(other.id, 60)); break; }
      }
    } catch {
      unread.push(text(other.id, 60));
    }
  }
  if (sharing.length) problems.push(`Another Worker in the account is connected to its database, so it could read and change everything in it: ${sharing.join(", ")}. afterwrd never does that.`);
  if (unread.length) result.unread = unread;
  if (others.length > OTHER_WORKERS) problems.push(`The account has more Workers than this check looks at (${others.length}), so it couldn't make sure none of them is connected to its database.`);
}

/** Whether a version (its script_runtime, from Cloudflare) has every request go through its code, as afterwrd sets it. */
export const filesThroughCode = (runtime) => runtime?.assets?.raw_run_worker_first === true && runtime.assets.serve_directly !== true;

/**
 * A version's storage (its objects, OUTBOX and MEDIA) wired to another Worker's (`script_name`), or to a class afterwrd
 * doesn't use: the signed code byte for byte, with everything it keeps going through someone else's Worker, which
 * Cloudflare's fingerprint of the code doesn't show (security review 2026-11 H4). Returns what's wrong, as words, or [].
 * @param {any[] | undefined} bindings @param {string} script
 */
export function storageElsewhere(bindings, script) {
  const want = { OUTBOX: "Outbox", MEDIA: "MediaStore" };
  return (Array.isArray(bindings) ? bindings : []).filter((b) => b?.type === "durable_object_namespace")
    .filter((b) => (b.script_name && b.script_name !== script) || (Object.hasOwn(want, b.name) && b.class_name !== want[b.name]))
    .map((b) => `${text(b.name, 40)} → ${text(b.script_name || b.class_name, 60)}`);
}

/**
 * Its site files only through its code: asked for without signing in, each must get the code's sign-in redirect.
 * The ones the code hands out to anyone (static.js isPublicStatic: fonts, the home-screen app's files) are left out,
 * as they'd come back either way. At most `most` of them: friends' checks look at them in a step of their own, so at
 * every one (FILES_AT_MOST). Problems found, in words.
 */
export async function siteFiles(site, manifest, fetcher = fetch, most = 25) {
  const paths = (manifest.assets ?? []).map((a) => a?.path).filter((p) => typeof p === "string" && /^\/static\/[\w./-]+$/.test(p)
    && !p.startsWith("/static/fonts/") && !isPublicStatic(p));
  const direct = [];
  let unread = 0; // couldn't be asked (out of calls, or the site away): not a pass
  const signal = AbortSignal.timeout(FILES_MS); // once it's up, the rest count as unread
  for (const path of paths.slice(0, most)) {
    const response = await fetcher(site + path, { method: "HEAD", redirect: "manual", signal }).catch(() => null);
    if (!response) unread++;
    else if (response.status === 200) direct.push(path);
  }
  return [
    ...(direct.length ? [`Cloudflare hands out ${direct.length === 1 ? "one of its files" : `${direct.length} of its files`} without its code checking them first (${direct.slice(0, 3).join(", ")}).`] : []),
    ...(unread ? [`Couldn't look at ${unread === 1 ? "one of its files" : `${unread} of its files`}, to see they only come through its code.`] : []),
  ];
}
