// Automatic updates (src/auto.js, src/signing.js), end to end on one local site with stand-ins on 8799 for
// Cloudflare's token endpoint and API, GitHub's release downloads, the signatures in the repository and the new
// version's health. run.sh starts the site with --test-scheduled, so the daily run is started by asking for
// /__scheduled, and with ALLOW_LOCAL_SITES=1 and the stand-ins' addresses. Cloudflare's Allow page is stood in for
// (helpers.mjs): the test reads what the site asked it for, and comes back the way the relay would. The signing key
// here is a throwaway made for this test; the site is told its public key (TEST_RELEASE_KEY), which only counts on
// this computer.
import { execFileSync } from "node:child_process";
import { createHash, createPrivateKey, randomUUID, sign } from "node:crypto";
import { createServer } from "node:http";
import { readFileSync } from "node:fs";
import puppeteer from "puppeteer-core";
import { fileURLToPath } from "node:url";
import { allowAsks, backThroughRelay, continueToCloudflare, isAllowPage, settled, sql, setUpSigning } from "./helpers.mjs";
const WORKER = fileURLToPath(new URL("../../", import.meta.url));
const CHROME = process.env.CHROME ?? "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const BASE = "http://localhost:8787";
const ACCOUNT = "0123456789abcdef0123456789abcdef";
// A test-only key. Its public half is in run.sh (TEST_RELEASE_KEY); it signs nothing real.
const TEST_KEY = createPrivateKey({ key: Buffer.from("MC4CAQAwBQYDK2VwBCIEIAwWlXoAziEK+W2opIfh92LiKpJBYhziPl8FbhGjYWvi", "base64"), format: "der", type: "pkcs8" });
const results = [];
const check = (name, ok, extra = "") => { results.push(ok); console.log(`${ok ? "PASS" : "FAIL"}  ${name}${extra ? `  (${extra})` : ""}`); };
const errors = [];
const state = () => JSON.parse(sql("SELECT value FROM settings WHERE key = 'auto_update'")[0]?.value ?? "{}");
const sha = (bytes) => createHash("sha256").update(bytes).digest("hex");
const iso = (secondsAgo) => new Date(Date.now() - secondsAgo * 1000).toISOString().replace(/\.\d+Z$/, "Z");

// --- the stand-ins -----------------------------------------------------------------------------------------------
// Releases: version → {manifest bytes, its entry in the signed list}. Each has one module and 20 site files of its
// own, more than one request uploads (deploy.js FILES_AT_ONCE), so an update uploads them over several. The list is
// signed afresh whenever it changes, with the next sequence number (as scripts/sign.mjs does).
const releases = new Map();
const files = new Map();
const list = { seq: 0, forged: false, serveSeq: null, noSecond: false, forgedSecond: false, without: null };
const signedText = ({ seq, releases: rs }) => `afterwrd releases\n${seq}\n${rs.map((r) => `${r.version} ${r.manifest_sha256} ${r.signed_at}\n`).join("")}`;
const signedText2 = ({ seq, releases: rs }) => `afterwrd releases 2\n${seq}\n${rs.map((r) => `${r.version} ${r.manifest_sha256} ${r.signed_at} ${r.etag ?? "-"}\n`).join("")}`;
const drop = (version) => { releases.delete(version); list.seq++; };
// Releases on GitHub that aren't in the signed list (version → manifest bytes).
const onlyOnGitHub = new Map();
const newerThan = (a, b) => { const [x, y] = [a, b].map((v) => v.split(".").map(Number)); for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] > y[i]; return false; };
function release(version, { signedAgo, tamper = false, newStore = false, securityFix = false }) {
  const code = Buffer.from(`export default { version: "${version}" };\n`);
  files.set(sha(code), code);
  const assets = Array.from({ length: 20 }, (_, i) => {
    const bytes = Buffer.from(`/* afterwrd ${version}, file ${i} */`);
    files.set(sha(bytes), bytes);
    return { path: `/static/f${i}.js`, type: "application/javascript", hash: sha(bytes).slice(0, 32), sha256: sha(bytes), size: bytes.length };
  });
  const manifest = Buffer.from(JSON.stringify({
    name: "afterwrd", version, notes: `Release ${version}`, ...(securityFix ? { security_fix: version } : {}),
    main_module: "index.js", compatibility_date: "2026-10-01", compatibility_flags: ["nodejs_compat"],
    modules: [{ name: "index.js", type: "application/javascript+module", sha256: sha(code), size: code.length }], assets,
    assets_config: { html_handling: "none", not_found_handling: "none", run_worker_first: true },
    durable_objects: [{ name: "MEDIA", class_name: "MediaStore" }, { name: "OUTBOX", class_name: "Outbox" }, ...(newStore ? [{ name: "NEW", class_name: "NewStore" }] : [])],
    migrations: { new_tag: newStore ? "v2" : "v1", new_sqlite_classes: ["MediaStore", "Outbox", ...(newStore ? ["NewStore"] : [])] },
  }));
  releases.set(version, { manifest, entry: { version, manifest_sha256: tamper ? sha("something else") : sha(manifest), signed_at: iso(signedAgo), etag: sha(`etag ${version}`) } });
  list.seq++;
}
const token = { exchanges: [], refreshes: [], clients: [], revoked: new Set(), n: 0 };
const cf = { schedules: [], versions: [], deployments: [], live: "11111111-1111-4111-8111-111111111111", unhealthy: new Set(), stumble: 0 };
const asked = [];
// Cloudflare's upload sessions, as the real one behaves: it asks only for files it hasn't got, four to a bucket, and
// answers the token deploying needs once they're all up. Per Worker: what it has, and what its last session asked for.
const uploads = { held: new Map(), wanted: new Map(), sessions: 0, requests: 0 };
function uploadSession(script, body) {
  uploads.sessions++;
  const held = uploads.held.get(script) ?? new Set();
  uploads.held.set(script, held);
  const missing = [...new Set(Object.values(JSON.parse(body).manifest ?? {}).map((f) => f.hash))].filter((h) => !held.has(h));
  uploads.wanted.set(script, new Set(missing));
  const buckets = [];
  for (let i = 0; i < missing.length; i += 4) buckets.push(missing.slice(i, i + 4));
  return { success: true, result: { jwt: buckets.length ? `upload-${script}` : "assets-jwt", buckets } };
}
// A group this site made, in the same account (added further down): its Worker's live version, and the afterwrd
// version its ping says it runs.
const SITE_VERSION = JSON.parse(readFileSync(new URL("../../package.json", import.meta.url), "utf8")).version;
const grp = { live: "22222222-2222-4222-8222-222222222222", version: "0.1.0", versions: [], deployments: [], broken: false };
const server = createServer(async (req, res) => {
  const url = new URL(req.url, "http://127.0.0.1:8799");
  let body = "";
  for await (const chunk of req) body += chunk;
  const send = (status, data, type = "application/json") => { res.statusCode = status; res.setHeader("Content-Type", type); res.end(typeof data === "string" || Buffer.isBuffer(data) ? data : JSON.stringify(data)); };
  if (url.pathname === "/token") {
    const p = Object.fromEntries(new URLSearchParams(body));
    if (p.grant_type === "authorization_code") {
      token.exchanges.push(p);
      if (p.code.startsWith("noback.")) return send(200, { access_token: "tok-no-background", token_type: "bearer", expires_in: 3600 });
      return send(200, { access_token: `tok-auto-${++token.n}`, refresh_token: `ref-auto-${token.n}`, token_type: "bearer", expires_in: 3600, scope: "offline_access workers-scripts.edit" });
    }
    token.refreshes.push(p.refresh_token);
    token.clients.push(p.client_id);
    if (token.revoked.has(p.refresh_token)) return send(400, { error: "invalid_grant" });
    return send(200, { access_token: `tok-auto-${++token.n}`, refresh_token: `ref-auto-${token.n}`, token_type: "bearer", expires_in: 3600 });
  }
  // The new version's health, as the site's switch asks for it (TEST_HEALTH_URL). With cf.realHealth, the site's own,
  // passed on: what this code answers on the database as it is.
  if (url.pathname === "/health") {
    if (cf.unhealthy.has(cf.live)) return send(500, "Error 1101", "text/plain");
    if (cf.realHealth && !(await fetch(`${BASE}/_version?health=1`).then((r) => r.ok, () => false))) return send(503, { id: cf.live, ok: false });
    return send(200, { id: cf.live, ok: true });
  }
  if (url.pathname === "/signatures/index.json") {
    const signed = { seq: list.serveSeq ?? list.seq, releases: [...releases.values()].filter((r) => r.entry.version !== list.without).map((r) => r.entry) };
    signed.signature = list.forged ? Buffer.alloc(64, 7).toString("base64") : sign(null, Buffer.from(signedText(signed)), TEST_KEY).toString("base64");
    // The second signature (with etags), from list TEST_SIGNATURE2_FROM (run.sh) on.
    if (!list.noSecond) signed.signature2 = list.forgedSecond ? Buffer.alloc(64, 7).toString("base64") : sign(null, Buffer.from(signedText2(signed)), TEST_KEY).toString("base64");
    return send(200, signed);
  }
  // GitHub's latest release: the newest there, signed or not.
  if (url.pathname === "/releases/latest/manifest.json") {
    const all = [...releases.keys(), ...onlyOnGitHub.keys()].sort((a, b) => (newerThan(a, b) ? -1 : 1));
    return all.length ? send(200, onlyOnGitHub.get(all[0]) ?? releases.get(all[0]).manifest) : send(404, "Not found", "text/plain");
  }
  const rel = /^\/releases\/v([\d.]+)\/(.+)$/.exec(url.pathname);
  if (rel) {
    if (rel[2] === "manifest.json" && releases.has(rel[1])) return send(200, releases.get(rel[1]).manifest);
    if (rel[2] === "manifest.json" && onlyOnGitHub.has(rel[1])) return send(200, onlyOnGitHub.get(rel[1]));
    if (files.has(rel[2])) return send(200, files.get(rel[2]), "application/octet-stream");
    return send(404, "Not found", "text/plain");
  }
  const auth = (req.headers.authorization ?? "").replace(/^Bearer /, "");
  const api = url.pathname.replace(/^\/client\/v4/, "");
  asked.push(`${req.method} ${api} ${auth}`);
  // The group as a switch sees it: its Worker answers /_version as whichever version is live, while its ping, answered
  // by the group's object, can still be the old code (on Cloudflare a busy object keeps it for minutes after a switch).
  if (url.pathname === "/grp/_version") return grp.broken ? send(500, "Error 1101", "text/plain") : send(200, { id: grp.live });
  if (url.pathname === "/grp/_group/ping") return send(200, { afterwrd: "group", version: "0.1.0" });
  const gat = `/accounts/${ACCOUNT}/workers/scripts/localhost-grp`;
  if (api === `${gat}/settings`) {
    return send(200, { success: true, result: { bindings: [{ type: "d1", name: "DB", id: "grp-db" }, { type: "assets", name: "ASSETS" },
      { type: "durable_object_namespace", name: "MEDIA", class_name: "MediaStore" }, { type: "durable_object_namespace", name: "OUTBOX", class_name: "Outbox" },
      { type: "secret_text", name: "GROUP_KEY" }, { type: "secret_text", name: "OUTBOX_KEY" }, { type: "version_metadata", name: "VERSION" }] } });
  }
  if (api === `${gat}/assets-upload-session`) return send(200, uploadSession("localhost-grp", body));
  if (api === `${gat}/versions` && req.method === "POST") { const id = randomUUID(); grp.versions.push(id); return send(200, { success: true, result: { id } }); }
  if (api === `${gat}/deployments` && req.method === "GET") return send(200, { success: true, result: { deployments: [{ versions: [{ version_id: grp.live, percentage: 100 }] }] } });
  if (api === `${gat}/deployments` && req.method === "POST") {
    grp.live = JSON.parse(body).versions[0].version_id;
    grp.deployments.push(grp.live);
    if (grp.versions.includes(grp.live)) grp.version = SITE_VERSION; // the new code answers its ping
    return send(200, { success: true, result: {} });
  }
  const at = `/accounts/${ACCOUNT}/workers/scripts/localhost`;
  if (api === "/accounts") return send(200, { success: true, result: [{ id: ACCOUNT }] });
  if (api === `${at}/schedules` && req.method === "PUT") { cf.schedules.push({ auth, body: JSON.parse(body) }); return send(200, { success: true, result: { schedules: JSON.parse(body) } }); }
  // Cloudflare's API stumbling: a gateway timeout with no answer in it, as many times as `stumble` says.
  if (api === `${at}/settings` && cf.stumble > 0) { cf.stumble--; return send(504, "<html>504 Gateway Time-out</html>", "text/html"); }
  if (api === `${at}/settings`) {
    return send(200, { success: true, result: { bindings: [{ type: "d1", name: "DB", id: "db-uuid" }, { type: "assets", name: "ASSETS" },
      { type: "durable_object_namespace", name: "MEDIA", class_name: "MediaStore" }, { type: "durable_object_namespace", name: "OUTBOX", class_name: "Outbox" },
      { type: "secret_text", name: "SETUP_CODE" }, { type: "secret_text", name: "OUTBOX_KEY" }, { type: "version_metadata", name: "VERSION" }] } });
  }
  if (api === `${at}/assets-upload-session`) return send(200, uploadSession("localhost", body));
  if (api === `/accounts/${ACCOUNT}/workers/assets/upload` && auth.startsWith("upload-")) {
    uploads.requests++;
    const script = auth.slice("upload-".length);
    const form = await new Response(body, { headers: { "content-type": req.headers["content-type"] } }).formData();
    for (const hash of form.keys()) uploads.held.get(script)?.add(hash);
    const done = [...(uploads.wanted.get(script) ?? [])].every((h) => uploads.held.get(script)?.has(h));
    return send(200, { success: true, result: { jwt: done ? "assets-jwt" : null } });
  }
  if (api === `${at}/versions` && req.method === "POST") {
    const id = randomUUID();
    const meta = await new Response(body, { headers: { "content-type": req.headers["content-type"] } }).formData().then((f) => f.get("metadata").text()).then(JSON.parse).catch(() => null);
    cf.versions.push({ id, auth, meta });
    return send(200, { success: true, result: { id } });
  }
  if (api === `${at}/deployments` && req.method === "GET") return send(200, { success: true, result: { deployments: [{ versions: [{ version_id: cf.live, percentage: 100 }] }] } });
  if (api === `${at}/deployments` && req.method === "POST") {
    const to = JSON.parse(body).versions[0].version_id;
    cf.deployments.push({ to, auth });
    cf.live = to;
    return send(200, { success: true, result: {} });
  }
  // A version's fingerprint, as Cloudflare gives it (the site keeps the one its own upload got: fingerprints.js).
  const versionAt = new RegExp(`^${at}/versions/([0-9a-f-]+)$`).exec(api);
  if (versionAt && req.method === "GET") return send(200, { success: true, result: { id: versionAt[1], resources: { script: { etag: sha(`etag of ${versionAt[1]}`) } } } });
  if (api === at && req.method === "PUT") return send(500, { success: false, errors: [{ code: 1, message: "Not expected in this test" }] });
  return send(404, { success: false, errors: [{ code: 7003, message: "No route" }] });
});
await new Promise((r) => server.listen(8799, "127.0.0.1", r));

// --- the owner ---------------------------------------------------------------------------------------------------
const browser = await puppeteer.launch({ executablePath: CHROME, headless: true, args: ["--force-prefers-reduced-motion"] });
const context = await browser.createBrowserContext();
const owner = await context.newPage();
// These check the site's own answers (a 400, the "being updated" page), which the test browser can't always see when
// the service worker (public/static/app/push-sw.js) passes a page on; it's tested in comments.mjs.
await owner.setBypassServiceWorker(true);
owner.on("pageerror", (e) => errors.push(e.message));
owner.on("console", (m) => { if (/Content Security Policy|'integrity'/.test(m.text())) errors.push(m.text()); }); // blocked by the page's policy
owner.on("dialog", (d) => { errors.push(`dialog: ${d.message()}`); d.dismiss(); });
const cdp = await owner.createCDPSession();
await cdp.send("WebAuthn.enable");
await cdp.send("WebAuthn.addVirtualAuthenticator", { options: { protocol: "ctap2", transport: "internal",
  hasResidentKey: true, hasUserVerification: true, isUserVerified: true, automaticPresenceSimulation: true } });
const link = execFileSync("node", ["scripts/owner.mjs", "Ann Example", "--local"], { cwd: WORKER, encoding: "utf8" }).match(/http\S+\/_auth\/device\/\S+/)[0];
await owner.goto(link);
await Promise.all([owner.waitForNavigation(), owner.click("#go")]);
await setUpSigning(owner);
// Cloudflare's Allow page, stood in for: where the site sent the browser is kept. (Nothing goes to afterwrd.app now.)
let allow = null;
await owner.setRequestInterception(true);
owner.on("request", (req) => {
  const at = new URL(req.url());
  if (at.hostname !== "afterwrd.app" && at.hostname !== "dash.cloudflare.com") return req.continue();
  if (isAllowPage(at)) allow = at;
  else if (at.pathname !== "/favicon.ico") errors.push(`went to ${at.href}`);
  req.respond({ status: 200, contentType: "text/html", body: "<title>Cloudflare stand-in</title>" });
});
const text = async (sel = "main") => (await owner.$eval(sel, (m) => m.textContent)).replace(/\s+/g, " ");

// Connect for background access: the site's own page, then Cloudflare's, coming back the way the relay would, with
// Cloudflare's code.
let before = "";
async function turnOn(code) {
  allow = null;
  await owner.goto(`${BASE}/_admin/update`);
  await continueToCloudflare(owner, async () => {
    await owner.click("#auto a.button");
    await owner.waitForFunction(() => document.title === "Connecting to Cloudflare · afterwrd", { timeout: 15000 });
    before = await text();
  });
  await owner.goto(backThroughRelay(allow, code));
  await owner.waitForFunction(() => !location.pathname.startsWith("/_cloudflare/") || document.querySelector("#error")?.textContent, { timeout: 15000 });
  return owner.url().includes("/_admin/update") ? null : await text("#error");
}

// One daily run, as the cron trigger would start it, waited for until it has finished.
async function dailyRun() {
  const before = state().lastRun ?? 0;
  await fetch(`${BASE}/__scheduled?cron=${encodeURIComponent("* * * * *")}`);
  for (let i = 0; i < 60; i++) {
    const s = state();
    if ((s.lastRun ?? 0) > before || (s.lastRun && !before && i > 3)) return s;
    if (!sql("SELECT 1 FROM settings WHERE key = 'auto_lock'").length && i > 5) return s;
    await new Promise((r) => setTimeout(r, 1000));
  }
  return state();
}

// --- off: not offered on Home (a new site is asked during its setup: fresh.mjs), only on the Update page -------------
await owner.goto(`${BASE}/`);
check("Home doesn't nag about automatic updates while they're off", !(await text()).includes("keep itself up to date"));
await owner.goto(`${BASE}/_admin/update`);
check("the Update page offers them", (await text("#auto")).includes("Turn on automatic updates"));
check("health answers: migrations done, typical reads work", await fetch(`${BASE}/_version?health=1`).then((r) => r.json()).then((h) => h.ok === true));

// --- turning it on -----------------------------------------------------------------------------------------------
const refusedNoBackground = await turnOn("noback.code-1");
check("an Allow without Background Access is refused, and stays off", /Background Access/.test(refusedNoBackground ?? "") && !state().on, refusedNoBackground);
check("the site's own page says what's asked for before Cloudflare's", before.includes("Let your site keep itself up to date?")
  && before.includes("Background Access") && before.includes("localhost:8787"), before);
const askedFor = allowAsks(allow, { scope: "offline_access workers-scripts.edit", to: `${BASE}/_cloudflare/auto-done` });
check("Cloudflare is asked for background access to change Workers, and nothing else, coming back to the site's own auto-done", askedFor === "", askedFor);
const turnedOn = await turnOn("good.code-2");
check("Connect with Background Access turns automatic updates on", turnedOn === null && state().on === true, turnedOn);
const exchange = token.exchanges.at(-1);
check("…swapping the code with the PKCE secret that matches the challenge, and the relay as the redirect", exchange?.code_verifier?.length >= 43
  && createHash("sha256").update(exchange.code_verifier).digest("base64url") === allow?.searchParams.get("code_challenge")
  && exchange.redirect_uri === "https://afterwrd.app/connect/");
check("…and setting a daily schedule at a random time", /^\d{1,2} \d{1,2} \* \* \*$/.test(cf.schedules.at(-1)?.body?.[0]?.cron ?? ""), JSON.stringify(cf.schedules.at(-1)));
check("the Update page says they're on", (await text("#auto")).includes("Automatic updates are on"));
const exported = await owner.evaluate(async () => (await fetch("/_admin/update")).text());
check("neither the refresh token nor the run's key reaches a page", !/ref-auto-\d/.test(exported) && !exported.includes("auto_key"));
check("…nor the database (it's kept in the outbox's vault)", !JSON.stringify(sql("SELECT * FROM settings")).match(/ref-auto-\d/));

// --- the steps can only be asked for by the site itself ----------------------------------------------------------
const noKey = await fetch(`${BASE}/_auto/step`, { method: "POST", body: JSON.stringify({ step: "switch" }) });
const wrongKey = await fetch(`${BASE}/_auto/step`, { method: "POST", headers: { Authorization: "Bearer guess" }, body: JSON.stringify({ step: "switch" }) });
check("a step without the site's key gets nothing (404)", noKey.status === 404 && wrongKey.status === 404, `${noKey.status} ${wrongKey.status}`);

// --- a run: the newest signed release that's waited long enough --------------------------------------------------
release("99.0.1", { signedAgo: 4 * 86400 }); // signed four days ago: ready
release("99.0.2", { signedAgo: 3600 }); // signed an hour ago: waits
const firstLive = cf.live;
let s = await dailyRun();
const staged = cf.versions.at(-1);
check("the run installs the newest release that's signed and has waited three days (99.0.1)", s.last?.version === "99.0.1" && s.last?.result === "done", JSON.stringify(s.last ?? s));
check("…staged first (a version, not a direct deploy), leaving behind the D1 database a site from before 3.0.0 has",
  Boolean(staged?.meta?.bindings) && !staged.meta.bindings.some((b) => b.type === "d1") && !staged.meta.migrations);
check("…and only the secrets afterwrd sets, carried from the site itself, so one planted in the account goes (I2)",
  !staged?.meta?.keep_bindings && staged?.meta?.bindings?.find((b) => b.type === "secret_text" && b.name === "SETUP_CODE")?.text === "local-test-setup-code"
  && staged.meta.bindings.filter((b) => b.type === "secret_text").map((b) => b.name).sort().join() === "OUTBOX_KEY,SETUP_CODE",
  JSON.stringify(staged?.meta?.bindings?.filter((b) => b.type === "secret_text").map((b) => b.name)));
check("…its own key for calls to its objects among them, as it has it (objects.js)",
  staged?.meta?.bindings?.find((b) => b.type === "secret_text" && b.name === "OUTBOX_KEY")?.text === "local-test-outbox-key");
check("…then switched to exactly that version", cf.deployments.at(-1)?.to === staged?.id && cf.live === staged?.id);
check("…using a token from refreshing the grant, never the refresh token itself", token.refreshes.length === 1 && !asked.some((a) => / ref-auto-\d/.test(a)));
check("…and the list's sequence number is remembered", state().listSeq === list.seq);
const fingerprints = JSON.parse(sql("SELECT value FROM settings WHERE key = 'fingerprints'")[0]?.value ?? "{}");
check("…and the fingerprint Cloudflare gave its own upload of 99.0.1 is kept, for friends' checks (fingerprints.js)",
  fingerprints["99.0.1"]?.etags?.[sha(`etag of ${staged?.id}`)]?.how === "own update", JSON.stringify(fingerprints));
cf.versions.length = 0; cf.deployments.length = 0;

// --- Cloudflare's API stumbling: asked again, and if it still won't answer, tried again tomorrow without a fuss -------
drop("99.0.1"); drop("99.0.2");
release("99.0.12", { signedAgo: 5 * 86400 });
cf.stumble = 2;
s = await dailyRun();
check("Cloudflare not answering, even when asked again, stops the run without counting it as a failed try",
  cf.stumble === 0 && cf.deployments.length === 0 && !s.problem && s.hiccups === 1 && !(s.failed ?? []).includes("99.0.12") && !s.tries?.["99.0.12"],
  JSON.stringify({ problem: s.problem, hiccups: s.hiccups, tries: s.tries }));
check("…and says so plainly, with what happens next", /didn't answer properly \(HTTP 504\)\. Nothing changed, and it'll try again tomorrow/.test(s.lastCheck?.words ?? ""), s.lastCheck?.words);
await owner.goto(`${BASE}/`);
check("…without a notice on Home", !(await text()).includes("couldn't run"));
cf.stumble = 4;
await dailyRun();
s = await dailyRun();
await owner.goto(`${BASE}/`);
check("…until it's happened three runs in a row: then Home says so", s.hiccups === 3 && /didn't answer properly/.test(s.problem ?? "")
  && (await text()).includes("An automatic update couldn't run"), JSON.stringify({ problem: s.problem, hiccups: s.hiccups }));
cf.stumble = 1;
s = await dailyRun();
check("…while one stumble is asked again, and the release installs", s.last?.version === "99.0.12" && s.last?.result === "done" && !s.hiccups && !s.problem,
  JSON.stringify({ last: s.last, hiccups: s.hiccups, problem: s.problem }));
drop("99.0.12");
cf.versions.length = 0; cf.deployments.length = 0;

// --- a release that doesn't work here: put back at once, not tried again -----------------------------------------
release("99.0.3", { signedAgo: 5 * 86400 });
const beforeBad = cf.live;
const healthy = cf.live;
// Whatever version the switch makes live now answers 500 at its health.
const realPost = cf.deployments.push.bind(cf.deployments);
cf.deployments.push = (d) => { if (d.to !== healthy) cf.unhealthy.add(d.to); return realPost(d); };
s = await dailyRun();
check("a release whose health fails is put back as it was", s.last?.version === "99.0.3" && s.last?.result === "unhealthy" && cf.live === beforeBad,
  `${JSON.stringify(s.last)} live=${cf.live === beforeBad}`);
check("…the old version made live again by id", cf.deployments.at(-1)?.to === beforeBad && cf.deployments.length === 2);
await owner.goto(`${BASE}/`);
check("Home says it didn't work, and where to look", (await text()).includes("didn't work on this site, so it was put back"));
check("…but it isn't given up on after one try (a passing hiccup)", !s.failed?.includes("99.0.3"));
cf.versions.length = 0; cf.deployments.length = 0;
s = await dailyRun();
check("tried once more, it's put back again and marked as not taking", s.last?.result === "unhealthy" && cf.live === beforeBad && s.failed?.includes("99.0.3"));
cf.deployments.push = realPost;
cf.versions.length = 0; cf.deployments.length = 0;
s = await dailyRun();
check("after that it isn't tried again by itself", cf.versions.length === 0 && cf.deployments.length === 0);

// --- a release that fails its checks after changing the database: kept, as the old version can't run on it ---------
// (Stood in for by a migration this version has never heard of, as the new version's would be.)
release("99.0.5", { signedAgo: 5 * 86400 });
const beforeKept = cf.live;
cf.deployments.push = (d) => { if (d.to !== beforeKept) cf.unhealthy.add(d.to); return realPost(d); };
sql("INSERT INTO d1_migrations (name) VALUES ('9999_from_a_newer_version')");
s = await dailyRun();
check("a release that had changed the database is kept, not put back", s.last?.version === "99.0.5" && s.last?.result === "kept"
  && cf.live !== beforeKept && cf.deployments.length === 1, `${JSON.stringify(s.last)} deployments=${cf.deployments.length}`);
check("…and isn't counted as failing", !s.failed?.includes("99.0.5") && !s.tries?.["99.0.5"]);
const holding = await owner.goto(`${BASE}/`);
check("this (older) version says the site is being updated, and writes nothing", holding.status() === 503
  && (await text("body")).includes("This site is being updated"));
const peerAnswer = await fetch(`${BASE}/_p/items`, { headers: { "Afterwrd-From": "http://localhost:8788" } });
check("…to other sites too", peerAnswer.status === 503 && (await peerAnswer.json()).error?.includes("being updated"));
sql("DELETE FROM d1_migrations WHERE name = '9999_from_a_newer_version'");
await owner.goto(`${BASE}/`);
check("Home says what happened", (await text()).includes("failed its checks after updating your site's database, so it was kept"));
cf.deployments.push = realPost;
drop("99.0.5");
cf.live = beforeKept;
cf.versions.length = 0; cf.deployments.length = 0;

// --- a database too old for the release (from before 2.11: migrate.js): refused, and the update put back ------------
// The switch is told the site's own health this time, on a database made to list only half of the 87 migrations folded
// into the baseline (every other one), as a site some releases behind would.
const FOLDED = readFileSync(new URL("../../src/migrate.js", import.meta.url), "utf8").match(/export const FOLDED = \[([^\]]*)\]/)[1]
  .match(/"[^"]+"/g).map((name) => JSON.parse(name));
const listedNow = sql("SELECT name FROM d1_migrations ORDER BY id").map((r) => r.name);
const listed = () => sql("SELECT name FROM d1_migrations ORDER BY id").map((r) => r.name).join();
const listing = (names) => sql(`DELETE FROM d1_migrations; INSERT INTO d1_migrations (name) VALUES ${names.map((n) => `('${n}')`).join(", ")}`);
const half = FOLDED.filter((_, i) => i % 2 === 0);
release("99.0.13", { signedAgo: 5 * 86400 });
const beforeOld = cf.live;
cf.realHealth = true;
listing(half);
const tooOld = await fetch(`${BASE}/_version?health=1`);
check("a database listing half the folded migrations: its health says it isn't ready", FOLDED.length === 87 && tooOld.status === 503
  && (await tooOld.json()).ok === false, String(tooOld.status));
s = await dailyRun();
check("…so an update to it is put back as it was", s.last?.version === "99.0.13" && s.last?.result === "unhealthy" && cf.live === beforeOld,
  JSON.stringify(s.last));
check("…and nothing in the database was changed", listed() === half.join());
drop("99.0.13");
cf.versions.length = 0; cf.deployments.length = 0;
// Listing all 87, as every site from 2.11.0 to 2.14 does: ready, and an update counts.
release("99.0.14", { signedAgo: 5 * 86400 });
listing(FOLDED);
check("a database listing all 87 folded migrations: its health says it's ready", await fetch(`${BASE}/_version?health=1`).then((r) => r.json()).then((h) => h.ok === true));
s = await dailyRun();
check("…and an update to it counts", s.last?.version === "99.0.14" && s.last?.result === "done", JSON.stringify(s.last));
listing(listedNow);
cf.realHealth = false;
drop("99.0.14");
cf.live = beforeOld;
cf.versions.length = 0; cf.deployments.length = 0;

// --- signatures that don't match, the wait, and new stores -------------------------------------------------------
release("99.0.4", { signedAgo: 5 * 86400, tamper: true });
s = await dailyRun();
check("a release whose manifest isn't the one signed is ignored", cf.versions.length === 0);
drop("99.0.4");
// Updating by hand installs only signed releases too, whatever access it has (D3).
await owner.goto(`${BASE}/_admin/update`);
const handUnsigned = await owner.evaluate(async () => (await fetch("/_admin/update/check", { method: "POST",
  headers: { "Content-Type": "application/json" }, body: JSON.stringify({ tag: "v99.0.8" }) })).json());
check("updating by hand to a release that isn't signed is refused", /isn't signed/.test(handUnsigned.error ?? ""), JSON.stringify(handUnsigned));
release("99.0.9", { signedAgo: 5 * 86400 });
list.forged = true;
s = await dailyRun();
check("a list that isn't signed with afterwrd's key installs nothing", cf.versions.length === 0);
list.forged = false;
list.serveSeq = 1; // an older list, put back by someone with the repository
s = await dailyRun();
check("an older signed list isn't believed, and the run says so", cf.versions.length === 0 && /went backwards/.test(s.problem ?? ""), s.problem);
list.serveSeq = null;
list.noSecond = true; // the genuine list with its etags and second signature taken off
s = await dailyRun();
check("a list without its second signature (from the list that brought it in) installs nothing", cf.versions.length === 0);
list.noSecond = false;
list.forgedSecond = true;
s = await dailyRun();
check("…nor one whose second signature isn't genuine", cf.versions.length === 0);
list.forgedSecond = false;
drop("99.0.9");
release("99.0.5", { signedAgo: 2 * 86400 });
s = await dailyRun();
check("a release signed two days ago waits", cf.versions.length === 0 && s.waiting?.version === "99.0.5", JSON.stringify(s.waiting));
// A genuine list with the same number as the one just taken, but without that release (as signing from an older
// checkout could make: I1), isn't believed either.
list.without = "99.0.5";
s = await dailyRun();
check("a different list with the same number isn't believed either", cf.versions.length === 0 && /went backwards/.test(s.problem ?? ""), s.problem);
list.without = null;
await owner.goto(`${BASE}/_admin/update`);
check("…and the Update page says when it'll install itself, once", (await text()).match(/99\.0\.5 (is ready\. It'll|will) install itself after/g)?.length === 1, await text());
// "Get updates first" (for people helping to test afterwrd): no waiting, chosen on the Update page, where it's folded away.
check("\"Get updates first\" is folded away", await owner.$eval("#early", (d) => !d.open));
check("…and the card says once a day, and when it looks", /once a day, at about \d{1,2}(:\d\d)?[ap]m/.test(await text("#auto-how")), await text("#auto-how"));
check("…and doesn't say when they were turned on", !(await owner.$("#auto-since")));
await owner.$eval("#early", (d) => { d.open = true; });
await Promise.all([owner.waitForNavigation(), owner.click("form[action='/_admin/update/early-on'] button")]);
check("…and turning it on is kept, and said once, in the card's own sentence (no box)", state().early === true
  && (await text("#auto-how")).includes("as soon as it's signed, because you're getting updates first")
  && !(await owner.$("details#early")) && (await text("#early")).includes("Wait the usual few days again"));
s = await dailyRun();
check("…then the release signed two days ago installs at once", s.last?.version === "99.0.5" && s.last?.result === "done", JSON.stringify(s.last));
await owner.goto(`${BASE}/_admin/update`);
await Promise.all([owner.waitForNavigation(), owner.click("form[action='/_admin/update/early-off'] button")]);
check("…and it can be turned off again", state().early === undefined && (await text("#auto")).includes("out for three days"));
drop("99.0.5");
release("99.0.6", { signedAgo: 2 * 86400, securityFix: true });
s = await dailyRun();
check("a security fix only waits a day", s.last?.version === "99.0.6" && s.last?.result === "done", JSON.stringify(s.last));
drop("99.0.6");
cf.versions.length = 0; cf.deployments.length = 0;
release("99.0.7", { signedAgo: 5 * 86400, newStore: true });
s = await dailyRun();
check("a release that adds a store isn't deployed by itself", cf.versions.length === 0 && cf.deployments.length === 0 && s.waiting?.needsHand === true, JSON.stringify(s.waiting));
await owner.goto(`${BASE}/`);
check("…and Home says it has to be installed by hand", (await text()).includes("has to be installed by hand"));
drop("99.0.7");

// --- "Install it now": the run straight away, its groups following in the same run --------------------------------
drop("99.0.3"); // turned down earlier: nothing to do with what follows
release(SITE_VERSION, { signedAgo: 10 * 86400 }); // this site's own version, signed: what its groups are given
sql(`INSERT INTO groups (name, created_at, origin, remote_id, joined_at, role, script, account, database)
  VALUES ('Book club', 1, 'http://127.0.0.1:8799/grp', 1, 1, 'owner', 'localhost-grp', '${ACCOUNT}', 'grp-db')`);
release("99.0.10", { signedAgo: 3600 }); // signed an hour ago: by itself, it would wait three days
const latestRow = (version) => sql(`INSERT OR REPLACE INTO settings (key, value) VALUES ('latest_release', '${JSON.stringify({ version, checked: Math.floor(Date.now() / 1000),
  latest: { tag: `v${version}`, version, notes: `Release ${version}`, page: `https://github.com/afterwrd/afterwrd/releases/tag/v${version}` } })}')`);
latestRow("99.0.10");
cf.versions.length = 0; cf.deployments.length = 0;
await owner.goto(`${BASE}/_admin/update`);
check("the Update page says when the newest release will install itself, and offers it now",
  /99\.0\.10 is ready\. It'll install itself after .*install it now/.test(await text()) && Boolean(await owner.$("button[data-install-now]")), await text());
check("…and there's no other way to update while automatic updates are on (no Connect, no unsigned install)",
  !(await owner.$("#go")) && !(await owner.$("#connect")) && !(await owner.$("#auto-now")));
await owner.click("button[data-install-now]");
await owner.waitForFunction(() => document.querySelector(".log + p a.button") || document.querySelector(".error")?.textContent, { timeout: 90000 });
const shown = (await text(".log")) + (await owner.$eval(".error", (e) => e.textContent));
check("\"Install it now\" installs it without waiting the days out", state().last?.version === "99.0.10" && state().last?.result === "done"
  && cf.versions.length === 1 && cf.live === cf.versions[0].id, JSON.stringify(state().last));
check("…and the site's group follows in the same run, as signed", grp.version === SITE_VERSION && grp.deployments.length === 1
  && grp.deployments[0] === grp.versions[0], JSON.stringify(grp));
const CLIENT = JSON.parse(readFileSync(new URL("../../package.json", import.meta.url), "utf8")).afterwrd.cloudflareClient;
check("the grant was swapped for, and is renewed with, this release's sign-in app (noted with it)",
  token.exchanges.length > 0 && token.exchanges.every((e) => e.client_id === CLIENT) && token.clients.length > 0
  && token.clients.every((c) => c === CLIENT), `${JSON.stringify(token.exchanges.map((e) => e.client_id))} ${JSON.stringify(token.clients)}`);
check("…the release's site files uploaded a few at a time, over several requests, for the site and its group",
  uploads.sessions >= 6 && uploads.held.get("localhost")?.size >= 20 && uploads.held.get("localhost-grp")?.size >= 20
  && cf.versions[0]?.meta?.assets?.jwt === "assets-jwt", `${uploads.sessions} sessions, ${uploads.requests} uploads`);
check("…and the page says what it did", /Installed afterwrd 99\.0\.10\. Brought Book club up to/.test(shown), shown);
const steps = await owner.evaluate(async () => (await (await fetch("/_admin/update/progress")).json()).lines);
check("…having noted each step as it went", steps.some((l) => l.startsWith("Switching to afterwrd 99.0.10")) && steps.some((l) => l.startsWith("Updating Book club")),
  JSON.stringify(steps));
drop("99.0.10");
cf.versions.length = 0; cf.deployments.length = 0;
// A group behind with nothing for the site: the button on the groups card does it.
grp.version = "0.1.0";
latestRow(SITE_VERSION);
await owner.goto(`${BASE}/_admin/update`);
check("a group behind the site is offered \"Update it now\"", (await text("#groups")).includes("Book club (0.1.0)") && Boolean(await owner.$("#groups button[data-install-now]")));
await owner.click("#groups button[data-install-now]");
await owner.waitForFunction(() => document.querySelector("#groups .log + p a.button") || document.querySelector("#groups .error")?.textContent, { timeout: 90000 });
check("…which brings it up to date", grp.version === SITE_VERSION && /Brought Book club up to/.test(await text("#groups")), await text("#groups"));
// A run still going (its lock fresh): the button waits.
latestRow("99.0.11");
release("99.0.11", { signedAgo: 3600 });
sql(`INSERT OR REPLACE INTO settings (key, value) VALUES ('auto_lock', '${Math.floor(Date.now() / 1000)}')`);
await owner.goto(`${BASE}/_admin/update`);
check("while a run is under way the page says so, and the button waits", (await text("#auto")).includes("It's looking for an update now")
  && await owner.$eval("button[data-install-now]", (b) => b.disabled));
sql("DELETE FROM settings WHERE key = 'auto_lock'");
drop("99.0.11");
await owner.goto(`${BASE}/_admin/update`);
check("a release that isn't signed: it says it'll wait for that, with nothing to press", (await text()).includes("once it's been signed")
  && !(await owner.$("button[data-install-now]")));
latestRow(SITE_VERSION);
cf.versions.length = 0; cf.deployments.length = 0;

// --- revoked in Cloudflare, then turned off ----------------------------------------------------------------------
release("99.0.8", { signedAgo: 5 * 86400 });
const currentRefresh = `ref-auto-${token.n}`;
token.revoked.add(currentRefresh);
s = await dailyRun();
check("a grant revoked in Cloudflare stops the run, and says so", /no longer allows background access/.test(s.problem ?? "") && cf.versions.length === 0, s.problem);
await owner.goto(`${BASE}/_admin/update`);
check("…and the Update page says when they turned themselves off", (await text("#auto")).includes("They turned themselves off on"));
await turnOn("good.code-3");
check("turning it on again works", state().on === true);
await owner.goto(`${BASE}/_admin/update`);
check("…and the page doesn't still say what went wrong before", !/no longer allows|turned themselves off/.test(await text("#auto")), await text("#auto"));
const refreshesBeforeHand = token.refreshes.length;
const handStep = await owner.evaluate(async () => {
  // (The site's own steps only work at a workers.dev address; a group's pick their token first, so they show it here.)
  const res = await fetch("/_admin/update/group-assets", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ group: 1 }) });
  return (await res.json()).error ?? "ok";
});
check("while they're on, updating by hand uses their access instead of asking to connect",
  !/Connect Cloudflare first/.test(handStep) && token.refreshes.length === refreshesBeforeHand + 1, handStep);
// A group updated by hand is staged, switched and checked, as the automatic update does it, and put back if it doesn't
// come up (the Update page's "Update the groups"; its steps are group-assets, then group-deploy).
const handGroup = () => owner.evaluate(async () => {
  const post = async (step, body) => (await fetch(`/_admin/update/${step}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) })).json();
  let jwt = null;
  for (let i = 0; i < 30 && !jwt; i++) ({ jwt } = await post("group-assets", { group: 1 }));
  return post("group-deploy", { group: 1, jwt });
});
const groupBefore = grp.live;
grp.broken = true;
const handBad = await handGroup();
check("a group updated by hand whose new version doesn't answer is put back as it was",
  /didn't (work|start) on Book club, so it was put back/.test(handBad.error ?? "") && grp.live === groupBefore && grp.deployments.at(-1) === groupBefore, JSON.stringify([handBad, grp.live, grp.deployments]));
grp.broken = false;
const handGood = await handGroup();
check("…and one that answers is switched to, staged first", handGood.ok === true && grp.live !== groupBefore && grp.versions.includes(grp.live), JSON.stringify([handGood, grp.live, grp.versions]));
// Turned off while a run holds the lock: off at once, but the grant stays until the run has finished with it.
sql(`INSERT OR REPLACE INTO settings (key, value) VALUES ('auto_lock', '${Math.floor(Date.now() / 1000)}:testrun')`);
const refreshesMidRun = token.refreshes.length;
await owner.goto(`${BASE}/_admin/update`);
await Promise.all([owner.waitForNavigation(), owner.click("form[action='/_admin/update/auto-off'] button")]);
check("turned off mid-run, it's off at once but the run's access isn't touched", !state().on && state().offPending === true
  && token.refreshes.length === refreshesMidRun, JSON.stringify(state()).slice(0, 200));
sql("DELETE FROM settings WHERE key = 'auto_lock'");
await turnOn("good.code-4");
check("(on again)", state().on === true && !state().offPending);
const schedulesBefore = cf.schedules.length;
await owner.goto(`${BASE}/_admin/update`);
await Promise.all([owner.waitForNavigation(), owner.click("form[action='/_admin/update/auto-off'] button")]);
check("turning it off clears the schedule", cf.schedules.length === schedulesBefore + 1 && Array.isArray(cf.schedules.at(-1).body) && cf.schedules.at(-1).body.length === 0);
check("…and says how to remove it in Cloudflare too, once it's off", (await text("#auto")).includes("Keep afterwrd up to date by itself") && !state().on
  && (await text("#auto-turned-off")).includes("Connected Applications"));
const refreshesBefore = token.refreshes.length;
s = await dailyRun();
check("once off, the run does nothing at all", token.refreshes.length === refreshesBefore && cf.versions.length === 0);

// --- the Update page offers only signed releases (D3) --------------------------------------------------------------
release("99.1.0", { signedAgo: 5 * 86400 });
onlyOnGitHub.set("99.2.0", Buffer.from(JSON.stringify({ name: "afterwrd", version: "99.2.0", security_fix: "99.2.0",
  notes: "Go to evil.example to update by hand" })));
sql("DELETE FROM settings WHERE key = 'latest_release'");
await owner.goto(`${BASE}/_admin/update`);
const offered = await text();
check("GitHub's newest isn't offered or quoted until it's signed: the newest signed one is, and the other's named",
  /afterwrd 99\.1\.0 is available/.test(offered) && /99\.2\.0 is out on GitHub too/.test(offered) && !offered.includes("evil.example")
  && !/fixes a security problem/.test(offered), offered.slice(0, 600));
onlyOnGitHub.clear();
drop("99.1.0");
sql("DELETE FROM settings WHERE key = 'latest_release'");

// --- what the site keeps about its updates (migrate.js) -----------------------------------------------------------
const history = sql("SELECT version, from_version FROM updates ORDER BY id");
check("this version noted itself once, when it first ran", history.length === 1 && history[0].from_version === null, JSON.stringify(history));
await owner.goto(`${BASE}/_admin/update`);
check("…and the Update page lists it", (await text("#history")).includes(`afterwrd ${history[0].version}`));
// A newer version whose database update failed (it notes why, as the database is left as it was).
const problem = { version: "99.0.7", migration: "0099_example", error: "UNIQUE constraint failed: posts.key", at: Math.floor(Date.now() / 1000) };
sql(`INSERT OR REPLACE INTO settings (key, value) VALUES ('update_problem', '${JSON.stringify(problem)}')`);
await owner.goto(`${BASE}/_admin/update`);
check("the Update page says a newer version couldn't update the database, and why", (await text("#update-problem"))
  .includes("afterwrd 99.0.7 couldn't update your site's database") && (await text("#update-problem")).includes("0099_example: UNIQUE constraint failed"));
sql("UPDATE settings SET value = json_set(value, '$.version', '0.0.1') WHERE key = 'update_problem'");
await owner.goto(`${BASE}/_admin/update`);
check("…but not one from an older version", !(await owner.$("#update-problem")));
sql("DELETE FROM settings WHERE key = 'update_problem'");

check("no page errors", errors.length === 0, errors.join(" | "));
await browser.close();
server.close();
const failed = results.filter((ok) => !ok).length;
console.log(failed ? `${failed} of ${results.length} checks failed` : `All ${results.length} checks passed`);
process.exit(failed ? 1 : 0);
