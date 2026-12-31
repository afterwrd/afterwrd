// Starting a group: this site makes the group its own Worker in the owner's Cloudflare account, with its own database,
// running this same afterwrd release in group mode (groups.js), at <name>.<their subdomain>.workers.dev. It needs the
// owner's Cloudflare connection (cloudflare.js: an hour's token from Connect).
// Each step is its own request (the free plan allows 50 calls out per request), driven by the page (views/groups.js):
//   POST /_groups/create/check    {name} -> {account, script}: the account, and a free name for the Worker
//   POST /_groups/create/assets   {account, script} -> {jwt}: the release's site files
//   POST /_groups/create/deploy   {account, script, jwt, name, about} -> {id}: the database, the code with a new
//                                 GROUP_KEY secret, and its workers.dev address; and a row here, waiting to claim it
//   POST /_groups/create/wait     {id} -> {ready}: whether it's answering yet
//   POST /_groups/create/claim    {id} -> {id}: this site becomes the group's owner (claimGroup)
//   POST /_groups/create/local    {origin, setup, name, about} -> {id}: a group's site already running, instead of the
//                                 steps before claiming: on a self-hosted server (hosting.js), one made there by a
//                                 command, from the address and setup code it gave; or, testing, one on this computer
// And for a group this site made (its owner only):
//   POST /_groups/<id>/delete     once it's closed and its 30 days are up (groups.js), or it never got going: the group
//                                 is asked to empty itself, then its Worker and database go
// Updating groups to this site's version is on the Update page (update.js), with the same connection.
import pkg from "../../package.json";
import { tokenFor } from "../update/cloudflare.js";
import { api, deployVersion, FILES_AT_ONCE, findWorker, isGroupWorker, loadRelease, uploadAssets, whereAmI, workerSettings } from "../update/deploy.js";
import { forgetGroup, groupGoneHere } from "./membership.js";
import { callFriend } from "../signed/calls.js";
import { MAX_GROUP_ABOUT, MAX_GROUP_NAME } from "../base/limits.js";
import { siteOrigin } from "../signed/sites.js";
import { cleanName, cleanText, json, now, randomToken, readJson, Refusal } from "../base/util.js";
import { selfHosted } from "../base/hosting.js";
import { GROUP_RELEASE, signedManifest } from "../update/latest.js";
import { ownerName } from "../owner/owner.js";
import { text, unexpected } from "./groupparse.js";
import { GROUP_TIMEOUT } from "../copies/sources.js";
import { localTestSite } from "../base/testing.js";

const SCRIPT_RE = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;
const ACCOUNT_RE = /^[0-9a-f]{32}$/;

/** A Worker name for the group: this site's, then the group's, as letters, numbers and dashes. */
function scriptName(own, name, n) {
  const slug = name.toLowerCase().normalize("NFKD").replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "") || "group";
  const suffix = n > 1 ? `-${n}` : "";
  return `${own}-${slug}`.slice(0, 63 - suffix.length).replace(/-+$/, "") + suffix;
}

async function databaseNamed(token, account, name) {
  return (await api(token, `/accounts/${account}/d1/database?name=${encodeURIComponent(name)}`)).find((d) => d.name === name) ?? null;
}

/** Whether nothing in the account has this name yet: no Worker, and no database (which would hold someone's data). */
async function isFree(token, account, script) {
  return !(await workerSettings(token, account, script)) && !(await databaseNamed(token, account, script));
}

/**
 * Whether a group's site already running at `origin` may be noted here to claim (/local): on a self-hosted server, one
 * made there with a command (selfhost/), which gave the owner its address and setup code; or, when testing, one on
 * this computer. Nowhere else: on Cloudflare, this site makes the group's Worker itself (the steps below).
 */
const mayAddLocalGroup = (env, origin) => (localTestSite(env) && origin?.startsWith("http://"))
  || (selfHosted(env) && origin?.startsWith("https://"));

/** POST /_groups/create/local {origin, setup, name, about} -> {id}: a group's site already running, waiting to be claimed. */
async function localGroup(request, env, url, body) {
  const origin = siteOrigin(body.origin, env);
  if (!mayAddLocalGroup(env, origin)) return json({ error: "Not found." }, 404);
  // A plain address (letters, numbers, dots and dashes): it's shown in a command to run on the server.
  if (!/^[a-z0-9.-]+$/.test(new URL(origin).hostname)) throw new Refusal("That doesn't look like a group's address.");
  if (origin === url.origin) throw new Refusal("That's your own site's address. Use the group's.");
  // One waiting at a time for an address, and none left for long (a page closed part-way through).
  await env.DB.prepare("DELETE FROM groups WHERE joined_at IS NULL AND script = '' AND (origin = ? OR created_at < ?)")
    .bind(origin, now() - 86400).run();
  return json({ id: await waitingRow(env.DB, { origin, setup: body.setup, name: body.name, about: body.about }) });
}

/** POST /_groups/create/wait {id} -> {ready}: whether the group's site is answering yet. */
async function waitForGroup(request, env, url, body) {
  const group = await env.DB.prepare("SELECT origin FROM groups WHERE id = ? AND joined_at IS NULL AND script IS NOT NULL").bind(Number(body.id)).first();
  if (!group) return json({ error: "That group isn't waiting to be set up." }, 404);
  const ready = await fetch(`${group.origin}/_group/ping`, { redirect: "manual", signal: AbortSignal.timeout(5000) })
    .then((r) => r.ok).catch(() => false);
  return json({ ready });
}

/** POST /_groups/create/claim {id} -> {id}: this site becomes the group's owner (claimGroup). */
async function claimStartedGroup(request, env, url, body) {
  try {
    return json({ id: await claimGroup(env, url, body.id) });
  } catch (error) {
    // A group's site made elsewhere (/local: no Worker of this site's to finish) that said no (a mistyped setup
    // code, say): what was noted goes, so it can simply be typed again. Not when there was no clear answer: the
    // group may have taken the claim.
    if (!(error instanceof Refusal) && [400, 401, 403].includes(error.status)) { // (a Refusal is this site's own, not the group's)
      await env.DB.prepare("DELETE FROM groups WHERE id = ? AND joined_at IS NULL AND script = ''").bind(Number(body.id)).run();
    }
    throw error;
  }
}

/** Where this site's Worker is (its name and workers.dev subdomain), and the owner's Cloudflare connection. */
function onCloudflare(request, url) {
  const { script: own, domain } = whereAmI(url);
  return { own, domain, token: tokenFor(request) };
}

/** The account and Worker name `/check` gave, as the later steps are sent them back: only ever a name of this site's. */
function checkedTarget(body, own) {
  if (!ACCOUNT_RE.test(body.account ?? "") || !SCRIPT_RE.test(body.script ?? "") || !body.script.startsWith(`${own}-`)) {
    throw new Refusal("Unexpected details.");
  }
  return { account: body.account, script: body.script };
}

/** This site's own release, only as signed with afterwrd's own key (latest.js signedManifest). */
const release = async (env, url) => loadRelease(GROUP_RELEASE, await signedManifest(env, url.origin, pkg.version));

/** POST /_groups/create/check {name} -> {account, script, address}: the account, and a free name for the Worker. */
async function checkGroupName(request, env, url, body) {
  const { own, domain, token } = onCloudflare(request, url);
  const name = typeof body.name === "string" ? body.name.trim() : "";
  if (!name) throw new Refusal("Give the group a name.");
  await signedManifest(env, url.origin, pkg.version); // said before anything's made, if it isn't signed
  const { account } = await findWorker(token, url.hostname);
  // Before anything's made: the token must be able to manage databases too.
  try {
    await api(token, `/accounts/${account}/d1/database?per_page=1`);
  } catch {
    throw new Refusal("That Cloudflare connection can't make databases, which a group needs. Connect Cloudflare again, and Allow everything it asks.");
  }
  for (let n = 1; n <= 9; n++) {
    const script = scriptName(own, name, n);
    if (await isFree(token, account, script)) return json({ account, script, address: `${script}.${domain}` });
  }
  throw new Refusal("Couldn't find a free name for the group's Worker. Try a different group name.");
}

/** POST /_groups/create/assets {account, script} -> {jwt}: the release's site files, uploaded for the Worker. */
async function uploadGroupAssets(request, env, url, body) {
  const { own, token } = onCloudflare(request, url);
  const { account, script } = checkedTarget(body, own);
  return json({ jwt: await uploadAssets(token, account, script, await release(env, url), { most: FILES_AT_ONCE }) });
}

/**
 * POST /_groups/create/deploy {account, script, jwt, name, about} -> {id}: the database, the code with a new
 * GROUP_KEY secret, and its workers.dev address; and a row here, waiting to claim it.
 */
async function deployGroup(request, env, url, body) {
  const { own, domain, token } = onCloudflare(request, url);
  const { account, script } = checkedTarget(body, own);
  const name = typeof body.name === "string" ? body.name.trim().slice(0, MAX_GROUP_NAME) : "";
  if (!name) throw new Refusal("Give the group a name.");
  // Checked again here, so a group never lands on someone else's Worker or database.
  if (!(await isFree(token, account, script))) throw new Refusal("That name has just been taken. Start again.");
  const database = await api(token, `/accounts/${account}/d1/database`, { method: "POST", body: JSON.stringify({ name: script }) });
  const setup = randomToken();
  // Noted here straight away, so that if anything after this fails, the group can still be deleted from Groups.
  const id = await waitingRow(env.DB, { origin: `https://${script}.${domain}`, setup, name, about: body.about,
    script, account, database: database.uuid });
  await deployVersion(token, account, script, await release(env, url),
    { jwt: body.jwt, databaseId: database.uuid, settings: {}, secrets: { GROUP_KEY: setup } });
  // A Worker made through the API isn't on its workers.dev address until it's switched on.
  await api(token, `/accounts/${account}/workers/scripts/${script}/subdomain`, {
    method: "POST", body: JSON.stringify({ enabled: true, previews_enabled: false }),
  });
  return json({ id });
}

/**
 * The steps of starting a group, by the path after /_groups/create. `selfHosted`: a self-hosted site has the step too.
 * The others make a Worker in a Cloudflare account, which a self-hosted site hasn't got (hosting.js), so there they
 * aren't found. (/local is allowed on a self-hosted site, and checks for itself where else it may be used.)
 * @type {Record<string, { step: (request: Request, env: any, url: URL, body: any) => Promise<Response>, selfHosted?: boolean }>}
 */
const STEPS = {
  "/local": { step: localGroup, selfHosted: true },
  "/wait": { step: waitForGroup, selfHosted: true },
  "/claim": { step: claimStartedGroup, selfHosted: true },
  "/check": { step: checkGroupName },
  "/assets": { step: uploadGroupAssets },
  "/deploy": { step: deployGroup },
};

/** A row for a group Worker that's waiting to be claimed: it holds the GROUP_KEY until then (claimGroup). */
async function waitingRow(db, { origin, setup, name, about, script = "", account = "", database = null }) {
  if (typeof setup !== "string" || !setup || typeof name !== "string" || !name.trim()) throw new Refusal("Unexpected details.");
  const row = await db.prepare(`INSERT INTO groups (name, about, created_at, origin, remote_id, host_name, setup, role, script, account, database)
    VALUES (?, ?, ?, ?, 1, ?, ?, 'owner', ?, ?, ?) RETURNING id`).bind(name.trim().slice(0, MAX_GROUP_NAME),
    cleanText(about).slice(0, MAX_GROUP_ABOUT) || null, now(), origin, await ownerName(db), setup, script, account, database).first();
  return row.id;
}

/**
 * Deletes a group this site made: once it's closed and its 30 days are up (its members have been told, and had their
 * time: groups.js), or if it never got going. The group is asked to empty itself (it has, if anyone's asked it since),
 * then its Worker and database are deleted: only that Worker (still bound to the database made for it) and that
 * database, never anything else that has its name. A group with no Worker here (self-hosted, or testing) is forgotten
 * here once it's emptied (a command removes it from the server).
 */
async function removeGroupSite(request, env, url, group) {
  if (group.role !== "owner") throw new Refusal("Only the group's owner can delete it.");
  if (group.joined_at && !groupGoneHere(group)) {
    throw new Refusal(group.identity ? "Close the group first: its site can be deleted 30 days after." : "This group isn't set up: finish setting it up first, then close it.");
  }
  if (group.script) {
    const token = tokenFor(request);
    if (!ACCOUNT_RE.test(group.account ?? "") || !group.database) throw new Refusal("Unexpected details.");
    // Check the token can do it before anything's emptied.
    const settings = await workerSettings(token, group.account, group.script);
    if (group.joined_at) await askToEnd(env, url, group);
    if (isGroupWorker(settings, group)) {
      // force: a Worker with stored data (its photos, its notes waiting) is only deleted with it.
      await api(token, `/accounts/${group.account}/workers/scripts/${group.script}?force=true`, { method: "DELETE" });
    }
    try {
      await api(token, `/accounts/${group.account}/d1/database/${group.database}`, { method: "DELETE" });
    } catch (error) {
      if (error.status !== 404) throw error; // already gone (a deletion that stopped halfway, tried again)
    }
  } else if (group.joined_at) {
    await askToEnd(env, url, group); // a group's site on a self-hosted server (its files go by a command there), or testing here
  }
  await forgetGroup(env.DB, group);
  return json({ ok: true });
}

/**
 * Asks a closed group's site to empty itself (groups.js POST /_group/admin/end), in a call signed by this site. One
 * that's gone already, or can't be reached, is deleted all the same.
 */
async function askToEnd(env, url, group) {
  try {
    await callFriend(env, url.origin, String(group.origin), "/_group/admin/end", { body: {}, timeout: 20_000 });
  } catch {} // already gone, or not answering: its Worker goes anyway
}

/** POST /_groups/create/<step> (the Origin check is done by the caller, membership.js). */
export async function startGroup(request, env, url) {
  const path = url.pathname.slice("/_groups/create".length);
  const found = Object.hasOwn(STEPS, path) ? STEPS[path] : null;
  if (!found || (selfHosted(env) && !found.selfHosted)) return json({ error: "Not found." }, 404);
  const body = await readJson(request);
  return shown(() => found.step(request, env, url, body));
}

/** POST /_groups/<id>/delete, by the group's owner (membership.js finds the group and checks the Origin). */
export const deleteGroupSite = (request, env, url, group) => shown(() => removeGroupSite(request, env, url, group));

/** What a step came to; what went wrong as {error}, with the Refusal's status or 400. */
async function shown(step) {
  try {
    return await step();
  } catch (error) {
    // Not rethrown if it isn't a Refusal, as it should be: what Cloudflare and the release check say (cloudflare.js,
    // update.js) are plain Errors with words for the owner, so all are shown.
    return json({ error: error.message }, error instanceof Refusal ? error.status : 400);
  }
}

/**
 * Claims a group whose Worker this site has just made (groupsites.js): its row here holds the setup code the Worker
 * was made with, sent in a call signed by this site. Returns the group's id here.
 */
export async function claimGroup(env, url, id) {
  const db = env.DB;
  const group = await db.prepare("SELECT * FROM groups WHERE id = ? AND joined_at IS NULL AND origin IS NOT NULL AND setup IS NOT NULL")
    .bind(Number(id)).first();
  if (!group) throw new Refusal("That group isn't waiting to be set up.");
  const reply = await callFriend(env, url.origin, String(group.origin), "/_group/claim", {
    body: { setup: group.setup, name: group.name, about: group.about, owner: await ownerName(db) }, timeout: GROUP_TIMEOUT,
  });
  if (Number(reply.id) !== Number(group.remote_id)) throw unexpected();
  const row = await db.prepare(`UPDATE groups SET name = ?, about = ?, host_name = ?, setup = NULL, role = 'owner', joined_at = ?
    WHERE id = ? AND joined_at IS NULL RETURNING id`)
    .bind(cleanName(reply.name, "A group"), text(reply.about, 2000), cleanName(reply.owner), now(), group.id).first();
  if (!row) throw unexpected();
  return Number(row.id);
}
