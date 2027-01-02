// Downloads the code an afterwrd site is running, from Cloudflare, and compares it file by file with a release.
// Only reads: it needs an API token with "Workers Scripts: Read" for the account, in CF_TOKEN, and never prints it.
// The code carries the hash of every static file the site serves (src/base/static.js), so matching code covers those too.
// That code is the newest upload's, so it also makes sure that's the one serving visitors, or says it can't tell.
// It doesn't look at how the Worker is set up (bindings, logging, deployments); a friend's check (src/update/checks.js) does.
//
//   read -rs CF_TOKEN && export CF_TOKEN                     (paste the token, press Enter; nothing shows)
//   node worker/scripts/check-site.mjs <worker name>         (compared with the newest signed release)
//   node worker/scripts/check-site.mjs <worker name> --version 0.23.0
//   node worker/scripts/check-site.mjs <worker name> --manifest worker/release/0.23.0/manifest.json   (your own rebuild)
//   …add --account <id> if the token can see more than one account.
//
// A release is compared by the manifest afterwrd's signed list names (its SHA-256), checked against the release key in
// package.json, as sites do (src/update/releases.js): never by whatever GitHub serves as the release's manifest.
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { checks } from "./sign.mjs";

const pkg = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));

const args = process.argv.slice(2);
const option = (name) => { const i = args.indexOf(`--${name}`); return i >= 0 ? args.splice(i, 2)[1] : undefined; };
const version = option("version");
const manifestPath = option("manifest");
let account = option("account");
const [script] = args;
const token = process.env.CF_TOKEN?.trim();
if (!token || !script) {
  console.error("Usage: CF_TOKEN=… node check-site.mjs <worker name> [--version X.Y.Z | --manifest path] [--account id]");
  process.exit(2);
}
const API = "https://api.cloudflare.com/client/v4";
const get = (path) => fetch(API + path, { headers: { Authorization: `Bearer ${token}` } });
const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");

async function release() {
  if (manifestPath) return JSON.parse(readFileSync(manifestPath, "utf8"));
  const listed = await fetch(`https://raw.githubusercontent.com/${pkg.afterwrd.releases}/main/signatures/index.json`);
  if (!listed.ok) throw new Error(`Couldn't download afterwrd's signed list of releases (${listed.status}).`);
  const list = await listed.json();
  if (!checks(list, pkg.afterwrd.releaseKey)) throw new Error("afterwrd's list of releases isn't signed with the key in package.json, so nothing was compared.");
  const signed = version ? list.releases.find((r) => r.version === version) : list.releases[0];
  if (!signed) throw new Error(`afterwrd ${version} isn't in the signed list of releases.`);
  const response = await fetch(`https://github.com/${pkg.afterwrd.releases}/releases/download/v${signed.version}/manifest.json`);
  if (!response.ok) throw new Error(`Couldn't download the release's manifest (${response.status}).`);
  const bytes = Buffer.from(await response.arrayBuffer());
  if (sha256(bytes) !== signed.manifest_sha256) throw new Error(`The manifest GitHub serves for ${signed.version} isn't the one afterwrd signed.`);
  return JSON.parse(bytes.toString("utf8"));
}

if (!account) {
  const accounts = await (await get("/accounts")).json();
  if (!accounts.success) { console.error("Cloudflare refused the token:", JSON.stringify(accounts.errors)); process.exit(2); }
  if (accounts.result.length !== 1) {
    console.error(`The token can see ${accounts.result.length} accounts; say which with --account <id>.`);
    process.exit(2);
  }
  account = accounts.result[0].id;
}
let manifest;
try { manifest = await release(); } catch (error) { console.error(error.message); process.exit(2); }
const code = await get(`/accounts/${account}/workers/scripts/${encodeURIComponent(script)}`);
if (!code.ok || !(code.headers.get("content-type") ?? "").startsWith("multipart/form-data")) {
  console.error(`Couldn't download ${script}'s code (HTTP ${code.status}).`);
  process.exit(2);
}
const expected = new Map(manifest.modules.map((m) => [m.name, m.sha256]));
const seen = new Set();
let same = true;
console.log(`${script}, compared with ${manifestPath ?? `afterwrd ${manifest.version}`}:`);
for (const [name, value] of (await code.formData()).entries()) {
  const bytes = typeof value === "string" ? Buffer.from(value) : Buffer.from(await value.arrayBuffer());
  const verdict = !expected.has(name) ? "NOT IN THE RELEASE" : expected.get(name) === sha256(bytes) ? "matches" : "DIFFERENT";
  if (verdict !== "matches") same = false;
  seen.add(name);
  console.log(`  ${verdict.padEnd(18)} ${name}`);
}
for (const name of expected.keys()) if (!seen.has(name)) { same = false; console.log(`  ${"MISSING".padEnd(18)} ${name}`); }
if (same) {
  // Cloudflare hands over the newest upload, which needn't be the one that's live.
  const at = `/accounts/${account}/workers/scripts/${encodeURIComponent(script)}`;
  const result = async (path) => { const r = await get(path); return r.ok ? (await r.json()).result : null; };
  const [deployments, versions] = [await result(`${at}/deployments`), await result(`${at}/versions?per_page=1`)];
  const live = deployments?.deployments?.[0]?.versions ?? [];
  const newest = versions?.items?.[0]?.id;
  if (!newest || live.length !== 1 || live[0].percentage !== 100 || live[0].version_id !== newest) {
    console.log("\nThe newest upload is exactly this release's code, but it isn't certain that's what visitors get: Cloudflare says something else is live, or wouldn't say.");
    process.exit(2);
  }
}
console.log(same ? "\nThe site is running exactly this release's code." : "\nThe site's code is NOT this release's. See afterwrd.app/check/ for what to do.");
process.exit(same ? 0 : 1);
