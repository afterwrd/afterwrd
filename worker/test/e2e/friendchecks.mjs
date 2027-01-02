// Friends' automatic checks (src/update/friendchecks.js), end to end on two local sites: Ann's (A, 8787) lets her friends'
// sites check it; Sam's (B, 8788) checks it in its daily run (started with /__scheduled; TEST_CHECK_EVERYONE makes it
// check every friend due, not about three a week). Stand-ins on 8799: Cloudflare's token endpoint and API (Ann's
// account, whose workers.dev name is "ann", TEST_SUBDOMAIN), GitHub's release downloads and the signed list. Cloudflare's
// Allow page is stood in for as in auto.mjs (helpers.mjs). The signing key is auto.mjs's throwaway one.
//   node friendchecks.mjs <A state dir> <B state dir>
import { createHash, createPrivateKey, sign } from "node:crypto";
import { createServer } from "node:http";
import {
  A, allowAsks, B, backThroughRelay, checks, continueToCloudflare, isAllowPage, launch, settled, SETUP_CODE, setUpSigning, siteCall, siteSql, sleep, steady,
} from "./helpers.mjs";
const { check, finish } = checks();
const [stateA, stateB] = process.argv.slice(2);
const ACCOUNT = "0123456789abcdef0123456789abcdef";
const TEST_KEY = createPrivateKey({ key: Buffer.from("MC4CAQAwBQYDK2VwBCIEIAwWlXoAziEK+W2opIfh92LiKpJBYhziPl8FbhGjYWvi", "base64"), format: "der", type: "pkcs8" });
const errors = [];
const sha = (bytes) => createHash("sha256").update(bytes).digest("hex");
const iso = (secondsAgo) => new Date(Date.now() - secondsAgo * 1000).toISOString().replace(/\.\d+Z$/, "Z");

// --- the stand-ins -----------------------------------------------------------------------------------------------
// Ann's site's code as Cloudflare hands it over, and release 9.9.9 (signed an hour ago, so Sam's site doesn't take it).
const INDEX = `// package.json\nvar package_default = {\n  name: "afterwrd-worker",\n  version: "9.9.9",\n  private: true\n};\nexport default {};\n`;
const MANIFEST = Buffer.from(JSON.stringify({ name: "afterwrd", version: "9.9.9", compatibility_date: "2026-10-01", compatibility_flags: ["nodejs_compat"],
  main_module: "index.js", modules: [{ name: "index.js", type: "application/javascript+module", sha256: sha(INDEX) }], assets: [],
  durable_objects: [], migrations: { new_tag: "v1", new_sqlite_classes: [] } }));
const ETAG_GOOD = sha("the etag of 9.9.9");
const signedText = ({ seq, releases: rs }) => `afterwrd releases\n${seq}\n${rs.map((r) => `${r.version} ${r.manifest_sha256} ${r.signed_at}\n`).join("")}`;
const signedText2 = ({ seq, releases: rs }) => `afterwrd releases 2\n${seq}\n${rs.map((r) => `${r.version} ${r.manifest_sha256} ${r.signed_at} ${r.etag ?? "-"}\n`).join("")}`;
const LIST = { seq: 3, releases: [{ version: "9.9.9", manifest_sha256: sha(MANIFEST), signed_at: iso(3600), etag: ETAG_GOOD }] };
LIST.signature = sign(null, Buffer.from(signedText(LIST)), TEST_KEY).toString("base64");
LIST.signature2 = sign(null, Buffer.from(signedText2(LIST)), TEST_KEY).toString("base64");
const BINDINGS = [{ type: "assets", name: "ASSETS" }, { type: "d1", name: "DB", id: "x" },
  { type: "durable_object_namespace", name: "MEDIA", class_name: "MediaStore" }, { type: "durable_object_namespace", name: "OUTBOX", class_name: "Outbox" },
  { type: "secret_text", name: "SETUP_CODE" }, { type: "version_metadata", name: "VERSION" }];
const cf = { live: null, versions: [], refreshes: [], asked: [], schedules: 0, refuse: new Set(), subdomain: "ann", past: [],
  rotate: false, used: new Set(), // rotate: a refresh token works once, as Cloudflare's do
  // How Cloudflare works out fingerprints today (the etag it gives 9.9.9's code), and the placeholder Worker Sam's site
  // makes in its own account to work one out (fingerprints.js).
  method: ETAG_GOOD, placeholder: { alive: false, uploads: 0, deleted: 0, tokens: [], etags: new Map() } };
const ETAG_NEW = sha("the etag of 9.9.9, as Cloudflare works it out after a change");
const versionItem = (id, number, ago, etag) => ({ id, number, at: iso(ago), etag });
let n = 0;
const server = createServer(async (req, res) => {
  const url = new URL(req.url, "http://127.0.0.1:8799");
  let body = "";
  for await (const chunk of req) body += chunk;
  const send = (status, data, type = "application/json") => { res.statusCode = status; res.setHeader("Content-Type", type); res.end(typeof data === "string" || Buffer.isBuffer(data) ? data : JSON.stringify(data)); };
  if (url.pathname === "/token") {
    const p = Object.fromEntries(new URLSearchParams(body));
    if (p.grant_type === "authorization_code") {
      const kind = p.code.split(".")[0];
      if (kind === "auto") return send(200, { access_token: `tok-auto-${++n}`, refresh_token: `ref-auto-${n}`, expires_in: 3600, scope: "offline_access workers-scripts.edit" });
      if (kind === "wide") return send(200, { access_token: `tok-check-${++n}`, refresh_token: `ref-check-${n}`, expires_in: 3600, scope: "offline_access workers-scripts.content_read workers-scripts.edit" });
      return send(200, { access_token: `tok-check-${++n}`, refresh_token: `ref-check-${n}`, expires_in: 3600, scope: "offline_access workers-scripts.content_read" });
    }
    cf.refreshes.push(p.refresh_token);
    if (cf.refuse.has(p.refresh_token) || (cf.rotate && cf.used.has(p.refresh_token))) return send(400, { error: "invalid_grant" });
    cf.used.add(p.refresh_token);
    const kind = p.refresh_token.startsWith("ref-check") ? "check" : "auto";
    return send(200, { access_token: `tok-${kind}-${++n}`, refresh_token: `ref-${kind}-${n}`, expires_in: 3600 });
  }
  if (url.pathname === "/signatures/index.json") return send(200, LIST);
  if (url.pathname === "/releases/v9.9.9/manifest.json") return send(200, MANIFEST);
  if (url.pathname === `/releases/v9.9.9/${sha(INDEX)}`) return send(200, INDEX, "application/javascript");
  if (url.pathname.startsWith("/releases/")) return send(404, "Not found", "text/plain");
  const token = (req.headers.authorization ?? "").replace(/^Bearer /, "");
  const api = url.pathname.replace(/^\/client\/v4/, "");
  cf.asked.push(`${token} ${req.method} ${api}`);
  // Sam's site turning on automatic updates (its schedule): nothing more of its own account is needed here.
  if (api === `/accounts/${ACCOUNT}/workers/scripts/samsite/schedules`) { cf.schedules++; return send(200, { success: true, result: {} }); }
  // The placeholder in Sam's own account, with his site's automatic-updates grant: made, given 9.9.9's code as a version,
  // read back, deleted. Code that isn't exactly 9.9.9's gets another fingerprint.
  // (A new name each time.)
  const ph = new RegExp(`^/accounts/${ACCOUNT}/workers/scripts/afterwrd-fingerprint-[0-9a-f]{16}`).exec(api)?.[0];
  if (ph && (api === ph || api.startsWith(`${ph}/`))) {
    const p = cf.placeholder;
    p.tokens.push(token);
    if (!token.startsWith("tok-auto-")) return send(403, { success: false, errors: [{ code: 10000, message: "Authentication error" }] });
    if (api === ph && req.method === "PUT") { p.alive = true; return send(200, { success: true, result: { id: "afterwrd-fingerprint" } }); }
    if (api === ph && url.search === "?force=true" && req.method === "DELETE") { p.alive = false; p.deleted++; return send(200, { success: true, result: null }); }
    if (api === `${ph}/subdomain`) return send(200, { success: true, result: { enabled: false } });
    if (!p.alive) return send(404, { success: false, errors: [{ code: 10007, message: "This Worker does not exist." }] });
    if (api === `${ph}/versions` && req.method === "POST") {
      if (p.broken) return send(503, { success: false, errors: [{ code: 1, message: "Not just now." }] });
      const form = await new Response(body, { headers: { "content-type": req.headers["content-type"] } }).formData();
      const code = await form.get("index.js")?.text();
      const id = `33333333-3333-4333-8333-${String(++p.uploads).padStart(12, "0")}`;
      p.etags.set(id, code === INDEX ? cf.method : sha("some other code"));
      return send(200, { success: true, result: { id } });
    }
    const v = new RegExp(`^${ph}/versions/([0-9a-f-]+)$`).exec(api);
    if (v && p.etags.has(v[1])) return send(200, { success: true, result: { id: v[1], resources: { script: { etag: p.etags.get(v[1]) } } } });
    return send(404, { success: false, errors: [{ code: 7003, message: "No route" }] });
  }
  if (!token.startsWith("tok-check-")) return send(403, { success: false, errors: [{ code: 10000, message: "Authentication error" }] });
  const at = `/accounts/${ACCOUNT}/workers/scripts/localhost`;
  if (api === "/accounts") return send(200, { success: true, result: [{ id: ACCOUNT }] });
  if (api === `/accounts/${ACCOUNT}/workers/subdomain`) return send(200, { success: true, result: { subdomain: cf.subdomain } });
  if (api === `/accounts/${ACCOUNT}/workers/scripts`) return send(200, { success: true, result: [{ id: "localhost", created_on: "2026-11-01T00:00:00Z", modified_on: "2026-11-01T00:00:00Z" }] });
  if (api === `${at}/subdomain`) return send(200, { success: true, result: { enabled: true, previews_enabled: false } });
  if (api === at) {
    const form = new FormData();
    form.set("index.js", new Blob([INDEX]), "index.js");
    const response = new Response(form);
    return send(200, Buffer.from(await response.arrayBuffer()), response.headers.get("content-type"));
  }
  if (api === `${at}/script-settings` && cf.hold) await cf.hold;
  if (api === `${at}/script-settings`) return send(200, { success: true, result: { logpush: false, tail_consumers: [] } });
  if (api === `${at}/deployments`) {
    return send(200, { success: true, result: { deployments: [{ created_on: iso(2400), versions: [{ version_id: cf.live, percentage: 100 }] }, ...cf.past] } });
  }
  if (api === `${at}/versions`) {
    return send(200, { success: true, result: { items: cf.versions.map((v) => ({ id: v.id, number: v.number, metadata: { created_on: v.at } })) } });
  }
  const version = new RegExp(`^${at}/versions/([0-9a-f-]+)$`).exec(api);
  if (version) {
    const v = cf.versions.find((x) => x.id === version[1]);
    // (`wired`: the signed code with its storage wired to another Worker's objects.)
    const bindings = v?.wired ? BINDINGS.map((b) => (b.name === "OUTBOX" ? { ...b, script_name: "copy-everything" } : b)) : BINDINGS;
    return send(200, { success: true, result: { id: version[1], resources: { bindings,
      script_runtime: { compatibility_date: "2026-10-01", compatibility_flags: ["nodejs_compat"],
        assets: { serve_directly: Boolean(v?.direct), raw_run_worker_first: v?.direct ? false : true, base_path: "/" } }, script: { etag: v?.etag ?? ETAG_GOOD } } } });
  }
  return send(404, { success: false, errors: [{ code: 7003, message: "No route" }] });
});
await new Promise((r) => server.listen(8799, "127.0.0.1", r));

// --- the two owners, friends -------------------------------------------------------------------------------------
const browser = await launch();
let allow = null; // where a site last sent the browser at Cloudflare
async function owner(site, name) {
  const context = await browser.createBrowserContext();
  // What every page of theirs needs: errors noted, and Cloudflare's Allow page stood in for.
  const prepare = async (page) => {
    page.on("pageerror", (e) => errors.push(`${site}: ${e.message}`));
    page.on("console", (m) => { if (/Content Security Policy|'integrity'/.test(m.text())) errors.push(`${site}: ${m.text()}`); }); // blocked by the page's policy
    page.on("dialog", (d) => { errors.push(`a browser dialog: ${d.message()}`); d.dismiss(); });
    await page.setRequestInterception(true);
    page.on("request", (req) => {
      const to = new URL(req.url());
      if (to.hostname !== "dash.cloudflare.com" && to.hostname !== "afterwrd.app") return req.continue();
      if (isAllowPage(to)) allow = to;
      else if (to.pathname !== "/favicon.ico") errors.push(`${site}: went to ${to.href}`);
      req.respond({ status: 200, contentType: "text/html", body: "<title>Cloudflare stand-in</title>" });
    });
  };
  const page = await context.newPage();
  await prepare(page);
  const cdp = await page.createCDPSession();
  await cdp.send("WebAuthn.enable");
  await cdp.send("WebAuthn.addVirtualAuthenticator", { options: { protocol: "ctap2", transport: "internal",
    hasResidentKey: true, hasUserVerification: true, isUserVerified: true, automaticPresenceSimulation: true } });
  await page.goto(`${site}/_auth/setup?code=${SETUP_CODE}`);
  await page.type("#name", name);
  await Promise.all([page.waitForNavigation(), page.click("#go")]);
  await setUpSigning(page);
  return steady(page, prepare);
}
const text = async (page, sel = "main") => (await page.$eval(sel, (m) => m.textContent).catch(() => "")).replace(/\s+/g, " ");
// Press a button that goes to the site's page before Cloudflare's, on to Cloudflare, and come back the way the relay
// would, with `code`.
async function connect(page, selector, code) {
  allow = null;
  await page.goto(`${page.url().split("/").slice(0, 3).join("/")}/_admin/update`);
  await continueToCloudflare(page, () => page.click(selector));
  await page.goto(backThroughRelay(allow, code));
  await page.waitForFunction(() => !location.pathname.startsWith("/_cloudflare/") || document.querySelector("#error")?.textContent, { timeout: 15000 });
  // The address changes before the page it's going to has arrived: wait for that page, or reading it finds nothing.
  await page.waitForFunction(() => document.readyState !== "loading", { timeout: 15000 });
  return page.url().includes("/_admin/update") ? null : await text(page, "#error");
}
// Friends, as a finished Connect leaves them: each site knows the other by identity, and every call between them is signed.
function befriend() {
  const row = (origin, name, identity) => `INSERT INTO connections (origin, name, identity, created_at, connected_at, approved_at, reached_at)
    VALUES ('${origin}', '${name}', '${identity}', 1, 1, 1, 1)`;
  const person = (state) => siteSql(state, "SELECT person FROM own_identity")[0].person;
  siteSql(stateA, row(B, "Sam Taylor", person(stateB)));
  siteSql(stateB, row(A, "Ann Example", person(stateA)));
}
const answer = async (r) => ({ status: r.status, json: await r.json().catch(() => ({})) });
// A signed call from Sam's site to Ann's, or Ann's to Sam's; or from a site that isn't a friend (unsigned).
const fromSam = (path, body) => siteCall(stateB, B, A + path, body).then(answer);
const fromAnn = (path, body) => siteCall(stateA, A, B + path, body).then(answer);
const stranger = (site, path, body) => fetch(site + path, { method: "POST", headers: { "Afterwrd-From": "http://localhost:8795", "Content-Type": "application/json" },
  body: JSON.stringify(body) }).then(answer);
// Sam's daily run, waited for until its check of Ann's site has been kept (or `ms` has passed). By the newest row's id,
// not how many there are: a site keeps only the last few checks of a friend, so once it has them each new one goes in
// as the oldest goes, and the count stays the same.
async function samsRun(ms = 40000) {
  const newest = () => siteSql(stateB, "SELECT COALESCE(MAX(id), 0) AS id FROM friend_checks")[0].id;
  const before = newest();
  await fetch(`${B}/__scheduled?cron=${encodeURIComponent("* * * * *")}`);
  for (const end = Date.now() + ms; Date.now() < end; await sleep(500)) {
    if (newest() > before && !begun().length) { await sleep(1500); break; } // (a check is kept as cut off until it's done)
  }
  return siteSql(stateB, "SELECT verdict, result FROM friend_checks ORDER BY id DESC LIMIT 1")[0];
}
const begun = () => siteSql(stateB, "SELECT id, verdict FROM friend_checks WHERE json_extract(result, '$.why') = 'The check was cut off before it finished.'");
// So the next run checks Ann's site again (not twice in a day), with tokens to spare.
const again = () => {
  siteSql(stateB, `UPDATE friend_checks SET checked_at = checked_at - 2 * 86400,
    result = CASE WHEN json_extract(result, '$.startedAt') IS NULL THEN result ELSE json_set(result, '$.startedAt', json_extract(result, '$.startedAt') - 2 * 86400) END`);
  siteSql(stateB, `UPDATE friend_checks SET result = json_set(result, '$.versions.upTo', json_extract(result, '$.versions.upTo') - 2 * 86400)
    WHERE json_extract(result, '$.versions.upTo') IS NOT NULL`);
  siteSql(stateA, "DELETE FROM check_tokens");
  siteSql(stateA, "UPDATE checked SET checked_at = checked_at - 7200");
};

const ann = await owner(A, "Ann Example");
const sam = await owner(B, "Sam Taylor");
befriend();
cf.live = (await (await fetch(`${A}/_version`)).json()).id ?? "11111111-1111-4111-8111-111111111111";
cf.versions.push(versionItem(cf.live, 7, 2400, ETAG_GOOD));

// --- before any check: only Update says so (checks happen in the background, so Home and Add a friend don't nag) -----
await ann.goto(`${A}/`);
check("an unchecked site doesn't nag about it on Home", !(await text(ann)).includes("hasn't been checked yet"));
await ann.goto(`${A}/_admin/connections`);
check("…or on Add a friend", !(await text(ann)).includes("hasn't been checked yet"));
await ann.goto(`${A}/_admin/update`);
check("…but Update says it hasn't been", (await text(ann, "#last-checked")) === "Your site hasn't been checked yet.", await text(ann, "#last-checked"));
// A friend's site saying it checked this one (POST /_p/checked): only a friend, and only of this site.
check("only a friend's site can say it checked this one", (await stranger(A, "/_p/checked", { type: "Checked", site: A, version: "9.9.9" })).status === 401);
check("…and only of this site", (await fromSam("/_p/checked", { type: "Checked", site: "http://localhost:8789", version: "9.9.9" })).status === 400
  && (await ann.goto(`${A}/_admin/update`), await text(ann, "#last-checked")) === "Your site hasn't been checked yet.");

// --- Ann lets her friends' sites check hers ------------------------------------------------------------------------
check("before she allows it, a friend's site asking gets told no", (await fromSam("/_p/check-token", { type: "CheckToken" })).status === 409);
await ann.goto(`${A}/_admin/update`);
check("Ann's Update page offers to let friends' sites check hers", (await text(ann, "#check")).includes("Let your friends' sites check yours by themselves"));
const wide = await connect(ann, "a[href='/_cloudflare/checks-start']", "wide.code-1");
check("a grant broader than reading code isn't kept", /more access than a check needs/.test(wide ?? ""), wide);
const allowed = await connect(ann, "a[href='/_cloudflare/checks-start']", "checks.code-2");
check("with Background Access to read code, it's on", allowed === null && (await text(ann, "#check")).includes("Your friends' sites check yours by themselves"), allowed);
const checksAsked = allowAsks(allow, { scope: "offline_access workers-scripts.content_read", to: `${A}/_cloudflare/checks-done` });
check("Cloudflare is asked for lasting read-only access to Workers' code, and nothing else, coming back to the site's own checks-done",
  checksAsked === "", checksAsked);
check("the refresh token isn't in Ann's database", !JSON.stringify(siteSql(stateA, "SELECT * FROM settings")).includes("ref-check-"));

// --- what a friend's site can ask for --------------------------------------------------------------------------------
check("a site that isn't a friend gets nothing", (await stranger(A, "/_p/check-token", { type: "CheckToken" })).status === 401);
check("…nor a request that isn't for a token", (await fromSam("/_p/check-token", { type: "Something" })).status === 400);
const first = await fromSam("/_p/check-token", { type: "CheckToken" });
const second = await fromSam("/_p/check-token", { type: "CheckToken" });
const third = await fromSam("/_p/check-token", { type: "CheckToken" });
check("a friend's site gets a one-hour read-only token", /^tok-check-\d+$/.test(first.json.token ?? "") && first.json.until > Date.now() / 1000 + 3000, JSON.stringify(first.json));
check("…the same one again while it has long enough left (a new one would end the first)", second.json.token === first.json.token);
check("…and two a day, no more", third.status === 429, String(third.status));
siteSql(stateA, "DELETE FROM check_tokens");
// Two asks at once, with no token kept yet (a new grant), against a Cloudflare whose refresh tokens work once: one
// refresh at a time, so the second doesn't send the used one, get refused, and forget the grant (2026-12 J4).
cf.rotate = true;
siteSql(stateA, "UPDATE settings SET value = json_set(value, '$.on', json('false')) WHERE key = 'check_grant'");
await ann.goto(`${A}/_admin/update`);
const again2 = await connect(ann, "a[href='/_cloudflare/checks-start']", "checks.code-3");
const refreshesBefore = cf.refreshes.length;
const atOnce = await Promise.all([fromSam("/_p/check-token", { type: "CheckToken" }), fromSam("/_p/check-token", { type: "CheckToken" })]);
await ann.goto(`${A}/_admin/update`);
check("two asks for a token at once both get one, from one refresh", again2 === null && atOnce.every((r) => r.status === 200 && /^tok-check-\d+$/.test(r.json.token ?? ""))
  && cf.refreshes.length === refreshesBefore + 1, `${atOnce.map((r) => r.status)} ${cf.refreshes.slice(refreshesBefore)}`);
check("…and friends' checks stay on", (await text(ann, "#check")).includes("Your friends' sites check yours by themselves"), await text(ann, "#check"));
cf.rotate = false;
siteSql(stateA, "DELETE FROM check_tokens");

// --- check links are gone (2.4): checks are friends' automatic ones only -----------------------------------------------
check("a friend's site asking for a check by hand finds nothing there (404)", (await fromSam("/_p/check-request", { type: "CheckRequest" })).status === 404);
const oldLink = await fetch(`${A}/_check/${"a".repeat(43)}`, { redirect: "manual" });
check("an old check link, opened by someone not signed in, is sent to sign in like any page the site doesn't show the public",
  oldLink.status === 302 && new URL(oldLink.headers.get("location")).pathname === "/_auth/login", `${oldLink.status} ${oldLink.headers.get("location")}`);
await ann.goto(`${A}/_check/${"a".repeat(43)}`);
check("an old check link is just a page the site doesn't have", (await ann.$("#check")) === null && !/check link/i.test(await text(ann, "body")), ann.url());
await ann.goto(`${A}/friend`);
check("Friends has nothing about checking a friend's site by hand", !(await ann.$("#checks, #check-site, .checks"))
  && !(await text(ann)).includes("Checking a friend's site"));
await ann.goto(`${A}/`);
check("…nor Home about friends asking for a check", !(await ann.$(".check-request")) && !(await text(ann)).includes("asks you to check"));
await ann.goto(`${A}/_admin/update`);
check("…nor Update about asking a friend for one", !(await ann.$("#ask-check, #ask-other, button[data-ask], #check-wait"))
  && !(await text(ann)).includes("Asking a friend to check yours"));
check("…which still has \"check it yourself\", and saying you have", await ann.$eval("#checks-more form[action='/_admin/checks/myself?back=update']",
  (f) => f.textContent.replace(/\s+/g, " ").includes("check it yourself") && f.querySelector("a").href === "https://afterwrd.app/check/" && Boolean(f.querySelector("button"))).catch(() => false));
for (const gone of ["/_admin/checks/new", "/_admin/checks/ask", "/_admin/checks/1/delete", "/_admin/checks/requests/1/dismiss"]) {
  const status = await ann.evaluate((path) => fetch(path, { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" }).then((r) => r.status), gone);
  check(`${gone} is gone`, status === 404, String(status));
}

// --- Sam's site turns on automatic updates, and checks Ann's in its daily run ----------------------------------------
const autoOn = await connect(sam, "#auto a.button", "auto.code-1");
check("Sam turns on automatic updates", autoOn === null && (await text(sam, "#auto")).includes("Automatic updates are on"), autoOn);
await sam.goto(`${B}/`);
check("then Home doesn't nag about friends' checks", !(await sam.$("#checks-offer")));
let found = await samsRun();
let result = JSON.parse(found?.result ?? "{}");
check("Sam's daily run checks Ann's site: all good", found?.verdict === "all good", `${found?.verdict} ${JSON.stringify(result).slice(0, 400)}`);
check("…its code against the signed release", result.code === "matches" && result.version === "9.9.9");
check("…and every upload since, by etag", result.versions?.checked === 1 && result.versions.unknown?.length === 0, JSON.stringify(result.versions));
check("…reading only with the token Ann's site handed over", cf.asked.filter((a) => a.includes(`/accounts/${ACCOUNT}/workers/scripts/localhost`)).every((a) => a.startsWith("tok-check-")));
check("…and keeping neither the token nor Ann's whole account id", !found.result.includes("tok-check-") && !found.result.includes(ACCOUNT));
check("Ann's site is told it passed", siteSql(stateA, "SELECT name, problems FROM checked ORDER BY id DESC LIMIT 1")[0]?.name === "Sam Taylor");
await ann.goto(`${A}/_admin/update`);
check("…and her Update page says who checked it last", (await text(ann, "#last-checked")).includes("Last checked by Sam Taylor's site"));
await sam.goto(`${B}/_admin/update`);
check("Sam's Update page lists the check", /Ann Example, .*: all good/.test(await text(sam, "#checking")), await text(sam, "#checking"));
await sam.goto(`${B}/`);
check("…and a pass says nothing on Home", !(await sam.$(".friend-check")));

// --- a check cut off part-way still counts as tried, so the same friend isn't first every time (2027-01 R2) ---------------
again();
let letGo;
cf.hold = new Promise((r) => { letGo = r; });
const holding = samsRun();
for (const end = Date.now() + 20000; Date.now() < end && !begun().length; ) await sleep(250);
const during = begun();
check("while Ann's site is being checked, it's already kept as tried, and not as a pass", during.length === 1 && during[0].verdict === "couldn't check", JSON.stringify(during));
letGo();
cf.hold = null;
found = await holding;
check("…and what the check finds takes its place", found?.verdict === "all good" && begun().length === 0, JSON.stringify(found).slice(0, 300));

// --- something else uploaded to Ann's site since: found, and both told ------------------------------------------------
again();
cf.versions.unshift(versionItem("22222222-2222-4222-8222-222222222222", 8, 1200, sha("someone else's code")));
found = await samsRun();
result = JSON.parse(found?.result ?? "{}");
check("an upload since the last check that isn't a signed release is found", found?.verdict === "needs a look"
  && result.versions?.unknown?.length === 1 && result.versions.unknown[0].number === 8, JSON.stringify(result.versions));
await sam.goto(`${B}/`);
check("Sam's Home doesn't say so (since 3.0.0, what checks find is on the Update page only)", !(await sam.$(".friend-check")));
await sam.goto(`${B}/_admin/update`);
check("…his Update page shows what it found", (await text(sam, "#checking")).includes("wasn't a signed afterwrd release"));
const failure = siteSql(stateA, "SELECT name, problems FROM checked ORDER BY id DESC LIMIT 1")[0];
// Kept as its code, not as the words shown for it, so the rule that an upload's finding stays till it's put away
// (below) never goes by wording (3h2-7): the words are this site's own, shown on its Update page.
check("Ann's site is told what was found, and keeps it as a code", failure?.name === "Sam Taylor"
  && failure.problems === '["upload"]', JSON.stringify(failure));
// (Its version cleared: these checks are of a made-up release, which Ann's site counts as older than it, and a finding
// about an older release may always be put away.)
siteSql(stateA, "UPDATE checked SET version = NULL WHERE id = (SELECT MAX(id) FROM checked WHERE problems IS NOT NULL)");
await ann.goto(`${A}/`);
check("…her Home doesn't say so either", !(await ann.$("#check-failure")));
await ann.goto(`${A}/_admin/update`);
check("…but her Update page lists it, without saying it passed", (await text(ann, "#check-failure")).includes("something other than a signed afterwrd release")
  && (await text(ann, "#last-checked")).includes("Last checked by Sam Taylor's site"));
check("…without a way to put it away while it's still current", !(await ann.$("#check-failure button")));
await Promise.all([settled(sam), sam.click("#checking form[action*='/seen'] button")]);
check("Sam can put it away on his Update page", !(await sam.$("#checking form[action*='/seen']")));
cf.versions.shift();
// The upload's gone (put back as released): the next check passes, but Ann's Home still says what was found, however
// many passes come after it (security review, 2 Dec 2026), until she puts it away.
again();
const uploadFound = siteSql(stateA, "SELECT id, checked_at FROM checked WHERE problems IS NOT NULL ORDER BY id DESC LIMIT 1")[0];
for (let i = 0; i < 12; i++) siteSql(stateA, `INSERT INTO checked (connection_id, name, version, checked_at) VALUES (NULL, NULL, NULL, ${uploadFound.checked_at + 1})`);
found = await samsRun();
check("with the upload put right, the next check passes", found?.verdict === "all good", found?.verdict);
check("…and the passes since don't push out what was found", siteSql(stateA, `SELECT COUNT(*) AS n FROM checked WHERE id = ${uploadFound.id}`)[0].n === 1);
await ann.goto(`${A}/_admin/update`);
check("…which Ann's Update page still shows, saying it's been put right since",
  (await text(ann, "#check-failure-since")).includes("may have run until then"), await text(ann, "#check-failure"));
await Promise.all([settled(ann), ann.click("#check-failure button")]);
check("…until she puts it away there", !(await ann.$("#check-failure")));
await ann.goto(`${A}/`);
check("…and Home never said anything about it", !(await ann.$("#check-failure")));

// --- Cloudflare changes how it works out fingerprints (update/fingerprints.js) -------------------------------------
// After the change, Ann's site is serving 9.9.9 with a fingerprint the signed list hasn't got, and was uploaded again
// since. Sam's site works 9.9.9's fingerprint out again in its own account, finds Cloudflare now gives it that, and passes.
again();
// (A day later: the earlier unknown upload had 9.9.9 worked out already today, as Cloudflare gave it then, the signed one.)
check("an earlier unknown upload had 9.9.9's fingerprint worked out again, finding it unchanged",
  cf.placeholder.uploads === 1 && !cf.placeholder.alive && cf.placeholder.deleted === 1, JSON.stringify({ ...cf.placeholder, etags: [...cf.placeholder.etags.values()] }));
siteSql(stateB, `UPDATE settings SET value = json_set(value, '$."9.9.9".tried', 0) WHERE key = 'fingerprints'`);
const annLive = cf.versions.find((v) => v.id === cf.live);
annLive.etag = ETAG_NEW;
cf.method = ETAG_NEW;
// First, Cloudflare failing as it's worked out: nobody's told anything's wrong, and it's looked at again soon.
cf.placeholder.broken = true;
const toldSoFar = siteSql(stateA, "SELECT COUNT(*) AS n FROM checked")[0].n;
for (let time = 1; time <= 3; time++) {
  found = await samsRun();
  result = JSON.parse(found?.result ?? "{}");
  if (time === 1) {
    check("if the fingerprint can't be worked out just now, that isn't a finding, and it's checked again soon",
      found?.verdict === "couldn't check" && result.ours === true && siteSql(stateA, "SELECT COUNT(*) AS n FROM checked")[0].n === toldSoFar
      && siteSql(stateB, "SELECT COUNT(*) AS n FROM check_soon")[0].n === 1, `${found?.verdict} ${JSON.stringify(result)}`);
  }
  if (time === 2) check("…nor the second time", found?.verdict === "couldn't check", found?.verdict);
  if (time === 3) check("…but the third time running it is, so it can't hide anything for good", found?.verdict === "needs a look" && result.servingMismatch === true, found?.verdict);
  again();
  siteSql(stateB, `UPDATE settings SET value = json_set(value, '$."9.9.9".tried', 0) WHERE key = 'fingerprints'`);
}
cf.placeholder.broken = false;
siteSql(stateB, "UPDATE friend_checks SET seen_at = 1");
siteSql(stateA, "DELETE FROM checked WHERE problems IS NOT NULL");
const placed = { uploads: cf.placeholder.uploads, deleted: cf.placeholder.deleted, tokens: cf.placeholder.tokens.length };
cf.versions.unshift(versionItem("44444444-4444-4444-8444-444444444444", 9, 1200, ETAG_NEW));
found = await samsRun();
result = JSON.parse(found?.result ?? "{}");
check("after Cloudflare changes how it works out fingerprints, the check works 9.9.9's out again and passes",
  found?.verdict === "all good" && !result.servingMismatch && result.versions?.unknown?.length === 0, `${found?.verdict} ${JSON.stringify(result.problems)}`);
check("…and says so", JSON.stringify(result.fingerprintsChanged) === '["9.9.9"]', JSON.stringify(result.fingerprintsChanged));
check("…worked out once, in Sam's own account, with his site's own grant, the placeholder gone afterwards",
  cf.placeholder.uploads === placed.uploads + 1 && !cf.placeholder.alive && cf.placeholder.deleted === placed.deleted + 1
  && cf.placeholder.tokens.length > placed.tokens && cf.placeholder.tokens.every((t) => t.startsWith("tok-auto-")),
  JSON.stringify({ ...cf.placeholder, etags: [...cf.placeholder.etags.values()] }));
const keptPrints = JSON.parse(siteSql(stateB, "SELECT value FROM settings WHERE key = 'fingerprints'")[0]?.value ?? "{}");
check("…and Sam's site keeps it", keptPrints["9.9.9"]?.etags?.[ETAG_NEW]?.how === "worked out", JSON.stringify(keptPrints));
await sam.goto(`${B}/_admin/update`);
check("…which Sam's Update page says, without a word of trouble",
  (await text(sam, "#checking")).includes("Cloudflare now works out the fingerprint of afterwrd 9.9.9 differently") && /Ann Example, .*: all good/.test(await text(sam, "#checking")));
// The next day: an upload that's someone else's code is still found. Nothing's worked out again the same day, and a
// fingerprint kept for a release that isn't in the signed list (pulled, say) doesn't count.
again();
const OTHER = sha("someone else's code, again");
keptPrints["9.9.8"] = { etags: { [OTHER]: { at: Math.floor(Date.now() / 1000), how: "worked out" } } };
siteSql(stateB, `UPDATE settings SET value = '${JSON.stringify(keptPrints)}' WHERE key = 'fingerprints'`);
cf.versions.unshift(versionItem("55555555-5555-4555-8555-555555555555", 10, 600, OTHER));
found = await samsRun();
result = JSON.parse(found?.result ?? "{}");
check("an upload that isn't a signed release's code is still found, even with a fingerprint kept for a release not in the list",
  found?.verdict === "needs a look" && result.versions?.unknown?.length === 1 && result.versions.unknown[0].number === 10, JSON.stringify(result.versions));
check("…and 9.9.9's isn't worked out again the same day", cf.placeholder.uploads === placed.uploads + 1, String(cf.placeholder.uploads));
// Put back as it was: the signed fingerprint, Cloudflare as it was, the uploads gone, and what Ann was told put away.
cf.versions.splice(0, 2);
annLive.etag = ETAG_GOOD;
cf.method = ETAG_GOOD;
siteSql(stateB, "UPDATE friend_checks SET seen_at = 1");
siteSql(stateA, "DELETE FROM checked WHERE problems IS NOT NULL");

// --- the release's own code, but uploaded with its files served without it checking them, then put back ----------
again();
cf.versions.unshift({ ...versionItem("44444444-4444-4444-8444-444444444444", 9, 1200, ETAG_GOOD), direct: true });
found = await samsRun();
result = JSON.parse(found?.result ?? "{}");
check("an upload since the last check that let files past the code is found, though its code was the release's",
  found?.verdict === "needs a look" && result.versions?.unknown?.some((u) => u.number === 9 && u.files), JSON.stringify(result.versions));
await sam.goto(`${B}/_admin/update`);
check("…and said in words", (await text(sam, "#checking")).includes("without its code checking them first"), await text(sam, "#checking"));
cf.versions.shift();
siteSql(stateB, "UPDATE friend_checks SET seen_at = 1");

// --- the release's own code, uploaded with its storage wired to another Worker (security review 2026-11 H4) ----------
again();
cf.versions.unshift({ ...versionItem("55555555-5555-4555-8555-555555555555", 10, 1200, ETAG_GOOD), wired: true });
found = await samsRun();
result = JSON.parse(found?.result ?? "{}");
check("an upload since the last check whose storage is wired to another Worker is found, though its code was the release's",
  found?.verdict === "needs a look" && result.versions?.unknown?.some((u) => u.number === 10 && u.wired), JSON.stringify(result.versions));
await sam.goto(`${B}/_admin/update`);
check("…and said in words", (await text(sam, "#checking")).includes("wired the site's storage to another Worker"), await text(sam, "#checking"));
cf.versions.shift();
siteSql(stateB, "UPDATE friend_checks SET seen_at = 1");

// --- what's live isn't what Cloudflare hands over (a genuine upload sitting unused on top of something else) ----------
again();
cf.versions[0].etag = sha("what's really serving");
found = await samsRun();
result = JSON.parse(found?.result ?? "{}");
check("code serving visitors that isn't the signed release is found, even when the code handed over is genuine",
  found?.verdict === "needs a look" && result.code === "matches" && result.servingMismatch === true, JSON.stringify(result.problems));
cf.versions[0].etag = ETAG_GOOD;
siteSql(stateB, "UPDATE friend_checks SET seen_at = 1");

// --- an old bad upload, put back live for a while since the last check (no new upload) -----------------------------
again();
cf.versions.push(versionItem("33333333-3333-4333-8333-333333333333", 2, 5 * 3600, sha("an old bad upload")));
cf.past.push({ created_on: iso(600), versions: [{ version_id: "33333333-3333-4333-8333-333333333333", percentage: 100 }] });
found = await samsRun();
result = JSON.parse(found?.result ?? "{}");
check("an old bad upload made live again since the last check is found", found?.verdict === "needs a look"
  && result.versions?.unknown?.some((u) => u.number === 2 && u.live), JSON.stringify(result.versions));
cf.past.length = 0;
cf.versions.pop();
siteSql(stateB, "UPDATE friend_checks SET seen_at = 1");

// --- more uploads since the last check than one check looks at: done in steps, and not a finding -------------------
again();
siteSql(stateA, "DELETE FROM checked WHERE problems IS NOT NULL"); // (what earlier sections found, so only this shows)
const many = Array.from({ length: 35 }, (_, i) => versionItem(`00000000-0000-4000-8000-${String(i).padStart(12, "0")}`, 100 + i, 3500 - i * 50, ETAG_GOOD));
cf.versions.push(...many);
const toldBefore = siteSql(stateA, "SELECT COUNT(*) AS n FROM checked")[0].n;
found = await samsRun();
result = JSON.parse(found?.result ?? "{}");
check("more uploads since the last check than one check looks at: the oldest are looked at, and how far it got kept",
  found?.verdict === "not finished" && result.versions?.checked === 30 && result.versions.more === true
  && result.versions.upTo > Date.parse(many[0].at) / 1000 && !result.complete, `${found?.verdict} ${JSON.stringify(result.versions)}`);
check("…Ann's site isn't told anything yet", siteSql(stateA, "SELECT COUNT(*) AS n FROM checked")[0].n === toldBefore);
check("…and Sam's site checks hers again soon", siteSql(stateB, "SELECT COUNT(*) AS n FROM check_soon")[0].n === 1);
await sam.goto(`${B}/`);
check("…without a word on Sam's Home", !(await sam.$(".friend-check")));
await sam.goto(`${B}/_admin/update`);
check("…and his Update page says it's all good so far", /Ann Example, .*: all good so far/.test(await text(sam, "#checking")), await text(sam, "#checking"));
// The next check carries on from where this one got to, and finishes.
siteSql(stateB, "UPDATE friend_checks SET checked_at = checked_at - 2 * 86400"); // (not twice in a day; where it got to stays)
siteSql(stateA, "DELETE FROM check_tokens");
siteSql(stateA, "UPDATE checked SET checked_at = checked_at - 7200");
found = await samsRun();
result = JSON.parse(found?.result ?? "{}");
check("…the next check carries on from there, and finishes: all good", found?.verdict === "all good" && result.complete === true
  && result.versions?.checked === 6 && !result.versions.more, `${found?.verdict} ${JSON.stringify(result.versions)}`);
await ann.goto(`${A}/_admin/update`);
check("…and once that's passed, Ann's Update page says who checked it last", (await text(ann, "#last-checked")).includes("Last checked by Sam Taylor's site"));
cf.versions.splice(cf.versions.length - many.length);

// --- a token for some other account (its workers.dev name isn't the address's) ---------------------------------------
again();
cf.subdomain = "someone-else";
found = await samsRun();
result = JSON.parse(found?.result ?? "{}");
check("a token for an account that isn't the one at Ann's address is found out", found?.verdict === "needs a look"
  && (result.problems ?? []).some((p) => p.includes("isn't the one at the site's address")), JSON.stringify(result.problems));
cf.subdomain = "ann";
siteSql(stateB, "UPDATE friend_checks SET seen_at = 1");

// --- "please check soon", after an update ------------------------------------------------------------------------------
check("a friend's site can ask to be checked soon", (await fromAnn("/_p/check-soon", { type: "CheckSoon" })).status === 200
  && siteSql(stateB, "SELECT COUNT(*) AS n FROM check_soon")[0].n === 1);
check("…but not a site that isn't a friend", (await stranger(B, "/_p/check-soon", { type: "CheckSoon" })).status === 401);
check("a site can't say another site's check failed", (await fromSam("/_p/check-failed", { type: "CheckFailed", site: B, found: ["code"] })).status === 400);
siteSql(stateA, "DELETE FROM check_tokens");
check("…nor say it found something without having been handed a token", (await fromSam("/_p/check-failed", { type: "CheckFailed", site: A, found: ["code"] })).status === 403);
siteSql(stateA, `INSERT INTO check_tokens (connection_id, at) VALUES ((SELECT id FROM connections LIMIT 1), ${Math.floor(Date.now() / 1000)})`);
check("…and words of its own aren't taken", (await fromSam("/_p/check-failed", { type: "CheckFailed", site: A, found: ["Reinstall from evil.example"] })).status === 400);
// Saying it checked and found the site genuine needs a token handed lately too; and other friends' passes don't push
// a friend's finding out of what's kept before that friend has passed it (2026-12 J1).
siteSql(stateA, "DELETE FROM check_tokens");
check("a friend's site can't say it checked this one without having been handed a token", (await fromSam("/_p/checked", { type: "Checked", site: A, version: "9.9.9" })).status === 403);
siteSql(stateA, `INSERT INTO check_tokens (connection_id, at) VALUES ((SELECT id FROM connections LIMIT 1), ${Math.floor(Date.now() / 1000)})`);
{
  const t = Math.floor(Date.now() / 1000) - 7200;
  siteSql(stateA, `INSERT INTO checked (connection_id, name, version, checked_at, problems) VALUES (999, 'Ann Example', '9.9.9', ${t}, '["Its code isn''t the released code."]')`);
  for (let i = 1; i <= 11; i++) siteSql(stateA, `INSERT INTO checked (connection_id, name, version, checked_at) VALUES (998, 'Sam Taylor', '9.9.9', ${t + i})`);
  const passed = await fromSam("/_p/checked", { type: "Checked", site: A, version: "9.9.9" });
  check("…and ten passes from other friends don't push out a friend's finding that friend hasn't passed", passed.status === 200
    && siteSql(stateA, "SELECT COUNT(*) AS n FROM checked WHERE connection_id = 999")[0].n === 1
    && siteSql(stateA, "SELECT COUNT(*) AS n FROM checked WHERE connection_id = 998")[0].n <= 10, String(passed.status)); // (the oldest pass went)
  siteSql(stateA, "DELETE FROM checked WHERE connection_id IN (998, 999)");
}

// --- Ann's site busy (its checks for today used up, by other friends' sites say): not a refusal, until it's always so --
// What Home would count as Ann's site refusing (friendchecks.js friendCheckResults: checks in a row that couldn't get
// through, after one that did; only-busy ones count from BUSY_REFUSALS), now that Home doesn't say.
const refusing = () => {
  const rows = siteSql(stateB, "SELECT verdict, result FROM friend_checks ORDER BY id DESC");
  const n = rows.findIndex((r) => r.verdict !== "couldn't check");
  const run = rows.slice(0, n < 0 ? 0 : n);
  return run.every((r) => JSON.parse(r.result).busy === true) && run.length < 5 ? 0 : run.length;
};
const busyRun = async () => {
  again();
  await fromSam("/_p/check-token", { type: "CheckToken" });
  await fromSam("/_p/check-token", { type: "CheckToken" }); // two a day: the run's own ask now gets 429
  return samsRun();
};
found = await busyRun();
await sam.goto(`${B}/`);
check("a friend's site that's busy (429) is kept as busy, and isn't counted as refusing yet",
  found?.verdict === "couldn't check" && JSON.parse(found.result).busy === true
  && refusing() === 0, JSON.stringify(found));
for (let i = 0; i < 4; i++) await busyRun();
await sam.goto(`${B}/`);
check("…but a site that's busy every time, five in a row, can't be checked: counted as refusing, though Home stays quiet",
  refusing() === 5 && !(await sam.$(".friend-check")));
// (Gone again, so what follows counts from a clean slate.)
siteSql(stateB, "DELETE FROM friend_checks WHERE json_extract(result, '$.busy') = 1");

// --- Ann's site no longer allowed (as when it's taken back in Cloudflare): three refusals in a row ---------------------------------------------
await ann.goto(`${A}/_admin/update`);
check("there's no way on the site to stop friends' sites checking it, or to stop it checking theirs", !(await ann.$("form[action$='let-off'], form[action$='checking-off']"))
  && (await ann.evaluate(() => Promise.all(["let-off", "let-later", "remind-later", "checking-off"].map((w) => fetch(`/_admin/checks/${w}`, { method: "POST" }).then((r) => r.status))))).every((s) => s === 404));
siteSql(stateA, "UPDATE settings SET value = json_set(value, '$.on', json('false')) WHERE key = 'check_grant'");
await ann.goto(`${A}/_admin/update`);
check("not allowed, Ann's Update page asks for it again", (await text(ann, "#check")).includes("Let your friends' sites check yours by themselves"));
for (let i = 0; i < 3; i++) {
  again();
  found = await samsRun();
}
check("…after which Sam's site can't check it", found?.verdict === "couldn't check", found?.verdict);
await sam.goto(`${B}/`);
check("three refusals in a row count as refusing (Home stays quiet)", refusing() === 3
  && !(await sam.$(".friend-check")));
await sam.goto(`${B}/_admin/update`);
check("…and Sam's Update page says it couldn't check", /Ann Example, .*: couldn't check it/.test(await text(sam, "#checking")), await text(sam, "#checking"));
for (let i = 0; i < 4; i++) {
  again();
  await samsRun();
}
check("…and still after more than five (the last check that got through is kept)", refusing() >= 5, String(refusing()));

// Ann's side of it: her site notes Sam's site tried (once a day at most), and says so.
const tried = JSON.parse(siteSql(stateA, "SELECT value FROM settings WHERE key = 'check_attempts'")[0]?.value ?? "{}");
check("Ann's site notes that Sam's site tried, once (not a write for every try)", Object.keys(tried).length === 1, JSON.stringify(tried));
await ann.goto(`${A}/_admin/update`);
check("…and her Update page says so, next to the offer to let them", (await text(ann, "#check-attempts")).includes("Sam Taylor's site has tried to check yours lately")
  && Boolean(await ann.$("#checks-off a[href='/_cloudflare/checks-start']")));
// Home asks for it until it's done, from the first day, with no way to put it off.
await ann.goto(`${A}/`);
const reminder = await text(ann, "#look-after");
check("Home asks her to finish setting up, for as long as friends' sites can't check hers", reminder.includes("Finish setting up your site") && reminder.includes("let friends' sites check")
  && !(await ann.$("#look-after button")) && /checks-start|then=checks/.test(await ann.$eval("#look-after-go", (a) => a.getAttribute("href"))), reminder);

// --- a new site's setup: both Allows, one after the other, then on to the site -------------------------------------
siteSql(stateB, "UPDATE settings SET value = json_set(value, '$.on', json('false')) WHERE key = 'auto_update'");
allow = null;
let both = "";
await continueToCloudflare(sam, async () => {
  await sam.goto(`${B}/_cloudflare/auto-start?then=checks&setup=1`);
  both = await text(sam);
});
const firstAsked = allowAsks(allow, { scope: "offline_access workers-scripts.edit", to: `${B}/_cloudflare/auto-done` });
check("setup asks first for automatic updates, its page saying it's both, with no Not now", firstAsked === "" && both.includes("Let your site look after itself")
  && !/not now/i.test(both), firstAsked || both);
const firstAllow = allow;
allow = null;
await sam.goto(backThroughRelay(firstAllow, "auto.code-9"));
await sam.waitForFunction(() => document.title === "Cloudflare stand-in", { timeout: 15000 });
const secondAsked = allowAsks(allow, { scope: "offline_access workers-scripts.content_read", to: `${B}/_cloudflare/checks-done` });
check("…then straight on to Cloudflare for letting friends' sites check it, not asked about twice", secondAsked === ""
  && allow.searchParams.get("state") !== firstAllow.searchParams.get("state"), secondAsked);
await sam.goto(backThroughRelay(allow, "checks.code-9"));
await sam.waitForFunction(() => location.pathname === "/", { timeout: 15000 });
check("…then Home has nothing left to ask for", !(await sam.$("#look-after")));
await sam.goto(`${B}/_admin/update`);
check("…and both are on, and setup carries on to the site", (await text(sam, "#auto")).includes("Automatic updates are on") && (await text(sam, "#check")).includes("Your friends' sites check yours by themselves"));
// Not allowing one during setup still leaves a way on.
await sam.goto(`${B}/_cloudflare/auto-start?then=checks&setup=1`).catch(() => {});
await sam.goto(`${B}/_cloudflare/auto-done#error=access_denied`);
check("…and not allowing one during setup says so, with another try and a way on to the site", (await text(sam, "main")).includes("You didn't allow it")
  && await sam.$eval("#carry-on", (p) => !p.hidden && Boolean(p.querySelector("#again")) && Boolean(p.querySelector("a[href='/_admin/setup/done']"))));

// --- the owner's own check, by hand (afterwrd.app/check/) --------------------------------------------------------------
await ann.goto(`${A}/_admin/update#checking`);
check("a link to something in Update's fold of checks opens it", await ann.$eval("#checks-more", (d) => d.open));
await ann.goto(`${A}/_admin/update`);
check("…which is folded away otherwise", await ann.$eval("#checks-more", (d) => !d.open));
await ann.$eval("#checks-more", (d) => { d.open = true; });
await Promise.all([ann.waitForNavigation(), ann.click("#checks-more form[action='/_admin/checks/myself?back=update'] button")]);
const mine = await text(ann, "#last-checked");
check("Ann can say she checked her site herself, from Update", ann.url().endsWith("/_admin/update#check")
  && /^You last checked it yourself, on \d{1,2} \w{3} \d{4}\.$/.test(mine), mine);
const annCookie = (await ann.cookies()).find((c) => c.name === "__Host-session")?.value;
check("another site can't say the owner checked it", (await fetch(`${A}/_admin/checks/myself`, { method: "POST", redirect: "manual",
  headers: { Cookie: `__Host-session=${annCookie}`, Origin: "https://evil.example" } })).status === 403);

check("no page errors", errors.length === 0, errors.join(" | "));
await finish(browser);
