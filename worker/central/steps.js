// The installer's steps (central/index.js POST /step/<name>), one request each, given Cloudflare's API with the person's
// hour of token (`cf`: src/update/cloudflareapi.js). For installing: accounts, name (a workers.dev name, for a new
// account), check, assets, files, deploy, ready; for putting a site back as released (/repair), sites, repaircheck, assets, files, repair, ready; and finish, which index.js
// answers itself (it drops the token). What either installs is the newest release signed with afterwrd's own key.
import pkg from "../package.json";
import published from "../../signatures/index.json";
import { assetsSession, databaseToKeep, deployVersion, FILES_AT_ONCE, GROUP_SECRETS, loadRelease, SITE_SECRETS,
  turnOnAddress, uploadBucket, workerAt, workerKind, workerSettings } from "../src/update/deploy.js";
import { signedList } from "../src/update/releases.js";
import { randomHex } from "../src/base/util.js";
import { isLaterVersion, VERSION_RE } from "../src/base/version.js";

const REPO = pkg.afterwrd.releases;
const NAME_RE = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;
// Workers looked at for afterwrd sites in one request (repair's sites step): with an account's own two calls, never
// near the 50 calls Cloudflare's free plan allows a request.
const SITES_LOOKED = 25;
// Planted secrets a repair removes in one request (each is a call to Cloudflare; a request may make 50).
const SECRETS_AT_ONCE = 20;

const accountId = (id) => {
  if (!/^[0-9a-f]{32}$/.test(String(id ?? ""))) throw new Error("That isn't a Cloudflare account.");
  return id;
};
const siteName = (name) => {
  const clean = String(name ?? "").trim().toLowerCase();
  if (!NAME_RE.test(clean)) throw new Error("Your site's name can use lowercase letters, numbers and hyphens (not at the start or end).");
  return clean;
};
const releases = ({ testing, env }) => (testing && env.RELEASES_ROOT) || `https://github.com/${REPO}/releases`;

/** The account's workers.dev name (the part between a site's name and workers.dev), or null if it hasn't one yet. */
async function workersDev(cf, account) {
  try {
    const name = (await cf.get(`/accounts/${account}/workers/subdomain`))?.subdomain;
    if (typeof name !== "string" || !name) throw new Error("Cloudflare gave an unexpected answer about this account's workers.dev name.");
    return name;
  } catch (error) {
    // Only Cloudflare saying there isn't one counts as none: anything else (busy, down, unexpected) stops here, so a
    // hiccup can never lead to renaming a name that exists, which would move every site in the account.
    if (error.status === 404) return null;
    throw new Error(`Couldn't read this account's workers.dev name: ${error.message.replace(/^Cloudflare said: /, "")} Try again.`);
  }
}

async function ownAccount(cf, id) {
  accountId(id);
  if (!(await cf.get("/accounts")).some((a) => a.id === id)) throw new Error("That account isn't one you allowed.");
  return id;
}

export const STEPS = {
  // The accounts the person allowed, and whether each has a workers.dev name yet.
  async accounts(cf) {
    const list = (await cf.get("/accounts")).slice(0, 10);
    return { accounts: await Promise.all(list.map(async (a) => ({ id: a.id, name: String(a.name ?? "").slice(0, 100), domain: await workersDev(cf, a.id) }))) };
  },

  // A brand-new account's workers.dev name, which every site in it lives under.
  async name(cf, { account, domain }) {
    await ownAccount(cf, account);
    const clean = String(domain ?? "").trim().toLowerCase();
    if (!NAME_RE.test(clean)) throw new Error("That name can use lowercase letters, numbers and hyphens (not at the start or end).");
    if (await workersDev(cf, account)) throw new Error("This account already has a workers.dev name.");
    await cf.send("PUT", `/accounts/${account}/workers/subdomain`, { subdomain: clean })
      .catch((error) => { throw new Error(`Cloudflare wouldn't give you afterwrd.${clean}.workers.dev `
        + `(${error.message.replace(/^Cloudflare said: /, "").replace(/\.$/, "")}). Someone may have it already: try another, perhaps with a number on the end.`); });
    return { domain: clean };
  },

  // Everything that would stop the install, before anything is uploaded; and which release it'll be. The site is
  // called afterwrd unless that's taken in this account, when the page asks for another name (`taken` says why).
  async check(cf, { account, name }, here) {
    await ownAccount(cf, account);
    const site = siteName(name);
    const domain = await workersDev(cf, account);
    if (!domain) throw new Error("This account needs a workers.dev name first.");
    if (await workerSettings(workerAt(cf, account, site))) {
      return { taken: `There's already a site called "${site}" in this Cloudflare account. Choose another name for this one. `
        + "(If it's left over from an earlier try and you don't need it, you could instead delete it in Cloudflare, under "
        + "Workers & Pages, and keep this name.)" };
    }
    return { version: await latestVersion(here), site: siteAddress(here, site, domain) };
  },

  // Which site files Cloudflare hasn't got yet, shared out into `parts` for the page to have copied (files), a few files
  // each, so no request goes over the 50 calls Cloudflare allows: each file is a download from GitHub, two or three calls
  // with its redirects. With none left to copy, `jwt` is what deploying needs.
  async assets(cf, { account, name, version }, here) {
    const [, files] = await Promise.all([ownAccount(cf, account), release(here, version)]);
    const { jwt, buckets } = await assetsSession(workerAt(cf, account, siteName(name)), files);
    if (!buckets.length) return { jwt };
    /** @type {string[][][]} */
    const parts = [];
    let count = Infinity;
    for (const bucket of buckets) {
      if (count >= FILES_AT_ONCE) { parts.push([]); count = 0; }
      parts[parts.length - 1].push(bucket);
      count += bucket.length;
    }
    return { jwt: null, session: jwt, parts };
  },

  // One of those parts: its files copied from the release, each checked, to Cloudflare. The page asks for a few parts at
  // once. `jwt`: what deploying needs, from whichever turns out to be the last, or null.
  async files(cf, { account, name, version, session, part }, here) {
    if (typeof session !== "string" || !session || !Array.isArray(part) || !part.every(Array.isArray)) throw new Error("There's nothing to copy. Try again.");
    const [, files] = await Promise.all([ownAccount(cf, account), release(here, version)]);
    const worker = workerAt(cf, account, siteName(name));
    let jwt = null;
    for (const bucket of part) jwt = (await uploadBucket(worker, files, session, bucket)) ?? jwt;
    return { jwt };
  },

  async deploy(cf, { account, name, version, jwt }, here) {
    await ownAccount(cf, account);
    const site = siteName(name);
    const domain = await workersDev(cf, account);
    if (!domain) throw new Error("This account needs a workers.dev name first.");
    const worker = workerAt(cf, account, site);
    if (await workerSettings(worker)) throw new Error(`There's already a Worker called "${site}" in this Cloudflare account.`);
    if (typeof jwt !== "string" || !jwt) throw new Error("The site files weren't uploaded. Try again.");
    const setupCode = randomHex(24);
    await deployVersion(worker, await release(here, version), { jwt, settings: {}, secrets: { SETUP_CODE: setupCode } });
    await turnOnAddress(worker);
    const address = siteAddress(here, site, domain);
    return { site: address, next: `${address}/_auth/setup?code=${setupCode}` };
  },

  // Whether the new site is answering yet. A new workers.dev address shows Cloudflare's "There is nothing here yet"
  // for a while, so any answer won't do: only afterwrd's own, its version at /_version. Asked from here, where the
  // answer can be read (the page can't read another site's), at the address worked out here, not one the page sends.
  async ready(cf, { account, name }, here) {
    await ownAccount(cf, account);
    const domain = await workersDev(cf, account);
    if (!domain) return { ready: false };
    const response = await fetch(`${siteAddress(here, siteName(name), domain)}/_version`, { redirect: "manual", cache: "no-store" }).catch(() => null);
    const answer = response?.ok ? await response.json().catch(() => null) : null;
    return { ready: typeof answer?.id === "string" && answer.id.length > 0 };
  },

  // --- putting a site back as released (repairPage) ---

  // The afterwrd sites (and groups' sites) in the accounts allowed, each with its address, to choose from.
  async sites(cf, _body, here) {
    const found = [];
    let looked = 0;
    for (const a of (await cf.get("/accounts")).slice(0, 10)) {
      const domain = await workersDev(cf, a.id);
      if (!domain) continue;
      const scripts = await cf.get(`/accounts/${a.id}/workers/scripts`).catch(() => []);
      for (const script of (Array.isArray(scripts) ? scripts : []).map((x) => String(x?.id ?? "")).filter((x) => NAME_RE.test(x))) {
        if (++looked > SITES_LOOKED) break;
        const kind = workerKind(await workerSettings(workerAt(cf, a.id, script)).catch(() => null));
        if (kind) found.push({ account: a.id, script, group: kind === "group", site: siteAddress(here, script, domain), accountName: String(a.name ?? "").slice(0, 100) });
      }
    }
    return { sites: found };
  },

  // That it's an afterwrd site, and which release it'll get: the newest signed one.
  async repaircheck(cf, { account, name }, here) {
    await ownAccount(cf, account);
    const script = siteName(name);
    if (!workerKind(await workerSettings(workerAt(cf, account, script)))) throw new Error("That Worker doesn't look like an afterwrd site, so it can't be put back.");
    const domain = await workersDev(cf, account);
    return { version: await latestVersion(here), site: siteAddress(here, script, domain) };
  },

  // The newest signed release over the site's code, as an update puts it: its database, stores and secrets kept, so
  // nothing in it changes but the code (and the site files with it).
  // Secrets afterwrd didn't put there (one planted to switch on test settings, say) are removed first, as many requests
  // as it takes (`more`: the page asks again), and the key that calls to the site's own objects carry is made afresh,
  // so nothing someone else chose survives a repair. A group's key is kept only if the owner says on the page that it
  // is a group's site (`group`): planted on a person's site, it would make it a group's Worker, so the Worker's own
  // secrets can't be what says so (security review 2026-12 J2). Logs sent elsewhere stop it: afterwrd never sets that,
  // and a repair can't be sure of undoing it, so the owner is told what to remove.
  async repair(cf, { account, name, version, jwt, group = false }, here) {
    await ownAccount(cf, account);
    const script = siteName(name);
    const worker = workerAt(cf, account, script);
    const settings = await workerSettings(worker);
    const kind = workerKind(settings);
    if (!kind) throw new Error("That Worker doesn't look like an afterwrd site, so it wasn't changed.");
    if (typeof jwt !== "string" || !jwt) throw new Error("The site files weren't uploaded. Try again.");
    const logging = (await cf.get(`${worker.at}/script-settings`)) ?? {};
    const elsewhere = [(logging.tail_consumers ?? []).length && "a tail Worker", logging.logpush && "Logpush",
      (logging.observability?.logs?.destinations ?? []).length && "a log destination"].filter(Boolean);
    if (elsewhere.length) {
      throw new Error(`Its requests or logs are sent somewhere else (${elsewhere.join(", ")}), which afterwrd never sets up. In Cloudflare, open Workers, then this site's Worker, then Settings, remove it, then try again here. If you didn't set it up, someone else did: look at Cloudflare's Audit Log.`);
    }
    const keep = group === true ? GROUP_SECRETS : SITE_SECRETS;
    const planted = settings.bindings.filter((b) => b.type === "secret_text" && !keep.has(b.name)).map((b) => String(b.name));
    const now_ = planted.slice(0, SECRETS_AT_ONCE);
    for (const secret of now_) {
      await cf.send("DELETE", `${worker.at}/secrets/${encodeURIComponent(secret)}`);
    }
    if (planted.length > now_.length) return { ok: false, more: true, removed: now_ };
    const fresh = randomHex();
    // A group's site keeps its D1 database: it's how its owner's site knows the Worker is still the group's (deploy.js
    // isGroupWorker). A person's site has no use for one (TRANSITION(every site on 3.0.0): if it has one, it's left behind).
    const databaseId = group === true || kind === "group" ? databaseToKeep(settings) : null;
    await deployVersion(worker, await release(here, version), { jwt, databaseId,
      settings: { ...settings, bindings: settings.bindings.filter((b) => !planted.includes(b.name)) }, secrets: { OUTBOX_KEY: fresh } });
    return { ok: true, removed: now_ };
  },

  finish() {}, // handled in route: drops the token
};

// The newest signed release only: the version comes back from the page, so it's checked against the signed list again.
async function latestVersion(here) {
  return (await newestSigned(here)).version;
}

// The newest list of releases this installer has seen, so an older one (still genuinely signed) can't bring back a release
// since withdrawn: at least the one it was deployed with, as it keeps nothing of its own.
let seenSeq = published.seq;

/** The newest release in the signed list: {version, manifestSha256}. */
export async function newestSigned(here) {
  const list = await signedList(here.env, here.url.origin);
  if (!list) throw new Error("Couldn't read the list of afterwrd's signed releases. Try again in a minute.");
  if (!here.testing) {
    if (list.seq < seenSeq) throw new Error("The list of afterwrd's signed releases is an old one, so nothing was installed. Try again in a few minutes.");
    seenSeq = list.seq;
  }
  let best = null;
  for (const [version, entry] of list.releases) if (VERSION_RE.test(version) && (!best || isLaterVersion(version, best.version))) best = { version, ...entry };
  if (!best) throw new Error("There's no signed afterwrd release to install yet.");
  return best;
}

async function release(here, version) {
  const newest = await newestSigned(here);
  if (!VERSION_RE.test(String(version ?? "")) || version !== newest.version) throw new Error("A newer afterwrd has just come out. Start again.");
  return loadRelease(`${releases(here)}/download/v${version}`, newest.manifestSha256);
}

// The new site's address; when testing, a stand-in on this computer.
const siteAddress = ({ testing, env }, name, domain) => (testing && env.TEST_SITE_URL) || `https://${name}.${domain}.workers.dev`;
