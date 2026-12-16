// The installer's steps (central/index.js POST /step/<name>), one request each, with the person's hour of Cloudflare
// token: for installing, accounts, name (a workers.dev name, for a new account), check, assets, deploy, ready; for
// putting a site back as released (/repair), sites, repaircheck, assets, repair, ready; and finish, which index.js
// answers itself (it drops the token). What either installs is the newest release signed with afterwrd's own key.
import pkg from "../package.json";
import { api, databaseToKeep, deployVersion, FILES_AT_ONCE, GROUP_SECRETS, loadRelease, SITE_SECRETS,
  uploadAssets, workerKind, workerSettings } from "../src/update/deploy.js";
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
async function workersDev(token, account) {
  try {
    const name = (await api(token, `/accounts/${account}/workers/subdomain`))?.subdomain;
    if (typeof name !== "string" || !name) throw new Error("Cloudflare gave an unexpected answer about this account's workers.dev name.");
    return name;
  } catch (error) {
    // Only Cloudflare saying there isn't one counts as none: anything else (busy, down, unexpected) stops here, so a
    // hiccup can never lead to renaming a name that exists, which would move every site in the account.
    if (error.status === 404) return null;
    throw new Error(`Couldn't read this account's workers.dev name: ${error.message.replace(/^Cloudflare said: /, "")} Try again.`);
  }
}

async function ownAccount(token, id) {
  accountId(id);
  if (!(await api(token, "/accounts")).some((a) => a.id === id)) throw new Error("That account isn't one you allowed.");
  return id;
}

export const STEPS = {
  // The accounts the person allowed, and whether each has a workers.dev name yet.
  async accounts(token) {
    const list = (await api(token, "/accounts")).slice(0, 10);
    return { accounts: await Promise.all(list.map(async (a) => ({ id: a.id, name: String(a.name ?? "").slice(0, 100), domain: await workersDev(token, a.id) }))) };
  },

  // A brand-new account's workers.dev name, which every site in it lives under.
  async name(token, { account, domain }) {
    await ownAccount(token, account);
    const clean = String(domain ?? "").trim().toLowerCase();
    if (!NAME_RE.test(clean)) throw new Error("That name can use lowercase letters, numbers and hyphens (not at the start or end).");
    if (await workersDev(token, account)) throw new Error("This account already has a workers.dev name.");
    await api(token, `/accounts/${account}/workers/subdomain`, { method: "PUT", body: JSON.stringify({ subdomain: clean }) })
      .catch((error) => { throw new Error(`Cloudflare wouldn't give you afterwrd.${clean}.workers.dev `
        + `(${error.message.replace(/^Cloudflare said: /, "").replace(/\.$/, "")}). Someone may have it already: try another, perhaps with a number on the end.`); });
    return { domain: clean };
  },

  // Everything that would stop the install, before anything is uploaded; and which release it'll be. The site is
  // called afterwrd unless that's taken in this account, when the page asks for another name (`taken` says why).
  async check(token, { account, name }, here) {
    await ownAccount(token, account);
    const site = siteName(name);
    const domain = await workersDev(token, account);
    if (!domain) throw new Error("This account needs a workers.dev name first.");
    if (await workerSettings(token, account, site)) {
      return { taken: `There's already a site called "${site}" in this Cloudflare account. Choose another name for this one. `
        + "(If it's left over from an earlier try and you don't need it, you could instead delete it in Cloudflare, under "
        + "Workers & Pages, and keep this name.)" };
    }
    return { version: await latestVersion(here), site: siteAddress(here, site, domain) };
  },

  // A few files at a time (jwt null: the page asks again for the rest), so a new site's every file never takes one
  // request over the 50 calls Cloudflare allows: each is a download from GitHub, two or three calls with its redirects.
  async assets(token, { account, name, version }, here) {
    await ownAccount(token, account);
    return { jwt: await uploadAssets(token, account, siteName(name), await release(here, version), { most: FILES_AT_ONCE }) };
  },

  async deploy(token, { account, name, version, jwt }, here) {
    await ownAccount(token, account);
    const site = siteName(name);
    const domain = await workersDev(token, account);
    if (!domain) throw new Error("This account needs a workers.dev name first.");
    if (await workerSettings(token, account, site)) throw new Error(`There's already a Worker called "${site}" in this Cloudflare account.`);
    if (typeof jwt !== "string" || !jwt) throw new Error("The site files weren't uploaded. Try again.");
    const setupCode = randomHex(24);
    await deployVersion(token, account, site, await release(here, version), { jwt, settings: {}, secrets: { SETUP_CODE: setupCode } });
    // A Worker made through the API isn't on its workers.dev address until it's switched on.
    await api(token, `/accounts/${account}/workers/scripts/${site}/subdomain`, { method: "POST", body: JSON.stringify({ enabled: true, previews_enabled: false }) });
    const address = siteAddress(here, site, domain);
    return { site: address, next: `${address}/_auth/setup?code=${setupCode}` };
  },

  // Whether the new site is answering yet. A new workers.dev address shows Cloudflare's "There is nothing here yet"
  // for a while, so any answer won't do: only afterwrd's own, its version at /_version. Asked from here, where the
  // answer can be read (the page can't read another site's), at the address worked out here, not one the page sends.
  async ready(token, { account, name }, here) {
    await ownAccount(token, account);
    const domain = await workersDev(token, account);
    if (!domain) return { ready: false };
    const response = await fetch(`${siteAddress(here, siteName(name), domain)}/_version`, { redirect: "manual", cache: "no-store" }).catch(() => null);
    const answer = response?.ok ? await response.json().catch(() => null) : null;
    return { ready: typeof answer?.id === "string" && answer.id.length > 0 };
  },

  // --- putting a site back as released (repairPage) ---

  // The afterwrd sites (and groups' sites) in the accounts allowed, each with its address, to choose from.
  async sites(token, _body, here) {
    const found = [];
    let looked = 0;
    for (const a of (await api(token, "/accounts")).slice(0, 10)) {
      const domain = await workersDev(token, a.id);
      if (!domain) continue;
      const scripts = await api(token, `/accounts/${a.id}/workers/scripts`).catch(() => []);
      for (const script of (Array.isArray(scripts) ? scripts : []).map((x) => String(x?.id ?? "")).filter((x) => NAME_RE.test(x))) {
        if (++looked > SITES_LOOKED) break;
        const kind = workerKind(await workerSettings(token, a.id, script).catch(() => null));
        if (kind) found.push({ account: a.id, script, group: kind === "group", site: siteAddress(here, script, domain), accountName: String(a.name ?? "").slice(0, 100) });
      }
    }
    return { sites: found };
  },

  // That it's an afterwrd site, and which release it'll get: the newest signed one.
  async repaircheck(token, { account, name }, here) {
    await ownAccount(token, account);
    const script = siteName(name);
    if (!workerKind(await workerSettings(token, account, script))) throw new Error("That Worker doesn't look like an afterwrd site, so it can't be put back.");
    const domain = await workersDev(token, account);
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
  async repair(token, { account, name, version, jwt, group = false }, here) {
    await ownAccount(token, account);
    const script = siteName(name);
    const settings = await workerSettings(token, account, script);
    const kind = workerKind(settings);
    if (!kind) throw new Error("That Worker doesn't look like an afterwrd site, so it wasn't changed.");
    if (typeof jwt !== "string" || !jwt) throw new Error("The site files weren't uploaded. Try again.");
    const logging = (await api(token, `/accounts/${account}/workers/scripts/${script}/script-settings`)) ?? {};
    const elsewhere = [(logging.tail_consumers ?? []).length && "a tail Worker", logging.logpush && "Logpush",
      (logging.observability?.logs?.destinations ?? []).length && "a log destination"].filter(Boolean);
    if (elsewhere.length) {
      throw new Error(`Its requests or logs are sent somewhere else (${elsewhere.join(", ")}), which afterwrd never sets up. In Cloudflare, open Workers, then this site's Worker, then Settings, remove it, then try again here. If you didn't set it up, someone else did: look at Cloudflare's Audit Log.`);
    }
    const keep = group === true ? GROUP_SECRETS : SITE_SECRETS;
    const planted = settings.bindings.filter((b) => b.type === "secret_text" && !keep.has(b.name)).map((b) => String(b.name));
    const now_ = planted.slice(0, SECRETS_AT_ONCE);
    for (const secret of now_) {
      await api(token, `/accounts/${account}/workers/scripts/${script}/secrets/${encodeURIComponent(secret)}`, { method: "DELETE" });
    }
    if (planted.length > now_.length) return { ok: false, more: true, removed: now_ };
    const fresh = randomHex();
    // A group's site keeps its D1 database: it's how its owner's site knows the Worker is still the group's (deploy.js
    // isGroupWorker). A person's site has no use for one (TRANSITION(every site on 3.0.0): if it has one, it's left behind).
    const databaseId = group === true || kind === "group" ? databaseToKeep(settings) : null;
    await deployVersion(token, account, script, await release(here, version), { jwt, databaseId,
      settings: { ...settings, bindings: settings.bindings.filter((b) => !planted.includes(b.name)) }, secrets: { OUTBOX_KEY: fresh } });
    return { ok: true, removed: now_ };
  },

  finish() {}, // handled in route: drops the token
};

// The newest signed release only: the version comes back from the page, so it's checked against the signed list again.
async function latestVersion(here) {
  return (await newestSigned(here)).version;
}

/** The newest release in the signed list: {version, manifestSha256}. */
export async function newestSigned(here) {
  const list = await signedList(here.env, here.url.origin);
  if (!list) throw new Error("Couldn't read the list of afterwrd's signed releases. Try again in a minute.");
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
