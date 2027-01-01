// The installer at install.afterwrd.app (central/index.js), end to end on this computer: run.sh starts it on 8791
// with ALLOW_LOCAL_SITES=1 and stand-ins on 8799 for Cloudflare's token endpoint, Cloudflare's API and GitHub's
// releases, and on 8797 for the new site. Cloudflare's Allow page is stood in for: the test reads where the
// installer sent the browser, and comes back the way Cloudflare would. Which account the stand-in shows depends on
// the code Cloudflare would have sent: fresh (no workers.dev name yet), leftover (an old database), two (two accounts).
import { createHash, createPrivateKey, sign } from "node:crypto";
import { createServer } from "node:http";
import { checks, launch } from "./helpers.mjs";
const { check, finish } = checks();
const BASE = "http://localhost:8791";
const NEW_SITE = "http://127.0.0.1:8797";
const errors = [];
const requestsSeen = []; // everything the browser sends to the installer, with its body
const sha = (bytes) => createHash("sha256").update(bytes).digest("hex");
const b64url = (buf) => buf.toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");

// --- a made-up release, as GitHub would serve it -------------------------------------------------------------------
const files = new Map();
const add = (text) => { const bytes = Buffer.from(text); files.set(sha(bytes), bytes); return { sha256: sha(bytes), size: bytes.length }; };
const MANIFEST = {
  name: "afterwrd", version: "9.9.9", main_module: "index.js", compatibility_date: "2026-10-01", compatibility_flags: ["nodejs_compat"],
  modules: [{ name: "index.js", type: "application/javascript+module", ...add("export default { fetch() { return new Response('hi'); } };") }],
  // As many site files as a real release has (36 in 0.49.0, and more to come), so uploading them all must take more
  // than one request.
  assets: [{ path: "/static/style.css", type: "text/css", hash: "0123456789abcdef0123456789abcdef", ...add("body { color: green; }") },
    ...Array.from({ length: 44 }, (_, i) => ({ path: `/static/file${i}.js`, type: "application/javascript",
      hash: String(i).padStart(32, "f"), ...add(`// file ${i}`) }))],
  assets_config: { html_handling: "none", not_found_handling: "none", run_worker_first: true },
  durable_objects: [{ name: "MEDIA", class_name: "MediaStore" }, { name: "OUTBOX", class_name: "Outbox" }],
  migrations: { new_tag: "v1", new_sqlite_classes: ["MediaStore", "Outbox"] },
};

// --- the signed list of releases (src/update/releases.js), signed with the test key run.sh gives the installer --------------
const TEST_KEY = createPrivateKey({ key: Buffer.from("MC4CAQAwBQYDK2VwBCIEIAwWlXoAziEK+W2opIfh92LiKpJBYhziPl8FbhGjYWvi", "base64"), format: "der", type: "pkcs8" });
const signing = { releases: [{ version: "9.9.9", manifest_sha256: sha(Buffer.from(JSON.stringify(MANIFEST))), signed_at: "2026-11-01T00:00:00Z" }] };
const signedIndex = () => {
  const list = { seq: 20, releases: signing.releases };
  const text = `afterwrd releases\n${list.seq}\n${list.releases.map((r) => `${r.version} ${r.manifest_sha256} ${r.signed_at}\n`).join("")}`;
  const text2 = `afterwrd releases 2\n${list.seq}\n${list.releases.map((r) => `${r.version} ${r.manifest_sha256} ${r.signed_at} -\n`).join("")}`;
  return { ...list, signature: sign(null, Buffer.from(text), TEST_KEY).toString("base64"), signature2: sign(null, Buffer.from(text2), TEST_KEY).toString("base64") };
};

// --- Cloudflare, stood in for -------------------------------------------------------------------------------------
const A = "a".repeat(32);
const B = "b".repeat(32);
const exchanges = [];
const calls = [];
const state = {}; // per token: workers.dev names set, Workers made, what was deployed
const accountsFor = (token) => (token === "tok-twoaccounts"
  ? [{ id: A, name: "Personal" }, { id: B, name: "Just for afterwrd" }]
  : [{ id: A, name: "Ann's Account" }]);
const fail = (status, message) => ({ status, body: { success: false, errors: [{ code: 1, message }], result: null } });
const ok = (result) => ({ status: 200, body: { success: true, errors: [], result } });

// An afterwrd site's Worker as Cloudflare describes it (src/update/deploy.js), for putting a site back as released: one from
// before 3.0.0, with the D1 database it had before 0.57.0 (a group's site has one too, made with it).
const SITE_BINDINGS = [{ type: "d1", name: "DB", id: "site-db" }, { type: "durable_object_namespace", name: "MEDIA", class_name: "MediaStore" },
  { type: "durable_object_namespace", name: "OUTBOX", class_name: "Outbox" }, { type: "secret_text", name: "OUTBOX_KEY" }, { type: "secret_text", name: "SETUP_CODE" }];

async function cloudflare(token, method, path, body, contentType) {
  const s = (state[token] ??= { domains: { [B]: "ann-afterwrd", ...(token.startsWith("tok-fresh") ? {} : { [A]: "ann" }) }, workers: {}, deployed: [] });
  let m;
  // Someone with a site already (repair): their site, a group's site they made, and a Worker that isn't afterwrd.
  if (token === "tok-repair" && !s.settings) {
    // Their site has a secret afterwrd doesn't use, as someone with their Cloudflare login might plant.
    // More than a repair removes in one request (central/index.js SECRETS_AT_ONCE), so it takes two (J2).
    s.settings = { [`${A}/afterwrd`]: [...SITE_BINDINGS, { type: "secret_text", name: "ALLOW_LOCAL_SITES" },
      ...Array.from({ length: 24 }, (_, i) => ({ type: "secret_text", name: `PLANTED_${i}` }))],
      [`${A}/walkers`]: [...SITE_BINDINGS, { type: "secret_text", name: "GROUP_KEY" }], [`${A}/blog`]: [] };
    for (const key of Object.keys(s.settings)) s.workers[key] = true;
  }
  // A Worker called afterwrd left from an earlier try (and a D1 database of that name, which an install no longer minds).
  if (token === "tok-leftover" && !s.leftover) s.leftover = s.workers[`${A}/afterwrd`] = true;
  if (path === "/accounts") return ok(accountsFor(token));
  if ((m = /^\/accounts\/(\w+)\/workers\/scripts\/([\w-]+)\/secrets\/(\w+)$/.exec(path)) && method === "DELETE") {
    (s.removedSecrets ??= []).push(`${m[2]}/${m[3]}`);
    const key = `${m[1]}/${m[2]}`;
    if (s.settings?.[key]) s.settings[key] = s.settings[key].filter((b) => !(b.type === "secret_text" && b.name === m[3]));
    return ok(null);
  }
  if ((m = /^\/accounts\/(\w+)\/workers\/scripts$/.exec(path)) && method === "GET") {
    return ok(Object.keys(s.workers).filter((k) => k.startsWith(`${m[1]}/`)).map((k) => ({ id: k.split("/")[1] })));
  }
  if ((m = /^\/accounts\/(\w+)\/workers\/subdomain$/.exec(path))) {
    if (token === "tok-flakyname" && method === "GET") return fail(503, "Service unavailable");
    if (method === "PUT") {
      const wanted = JSON.parse(body).subdomain;
      if (wanted === "taken" || wanted === "ann-example") return fail(409, "That subdomain is not available.");
      s.domains[m[1]] = wanted;
      return ok({ subdomain: wanted });
    }
    return s.domains[m[1]] ? ok({ subdomain: s.domains[m[1]] }) : fail(404, "No subdomain registered.");
  }
  if ((m = /^\/accounts\/(\w+)\/workers\/scripts\/([\w-]+)\/script-settings$/.exec(path))) return ok(s.logging?.[`${m[1]}/${m[2]}`] ?? {});
  if ((m = /^\/accounts\/(\w+)\/workers\/scripts\/([\w-]+)\/settings$/.exec(path))) {
    return s.workers[`${m[1]}/${m[2]}`] ? ok({ bindings: s.settings?.[`${m[1]}/${m[2]}`] ?? [] }) : fail(404, "Not found");
  }
  if ((m = /^\/accounts\/(\w+)\/d1\/database$/.exec(path.split("?")[0]))) {
    if (method === "POST") return ok({ uuid: "new-database", name: JSON.parse(body).name });
    return ok(token === "tok-leftover" ? [{ uuid: "old-database", name: "afterwrd" }] : []);
  }
  if (/\/d1\/database\/old-database\/query$/.test(path)) return ok([{ results: [{ n: 9 }], success: true }]);
  // Cloudflare keeps what's been uploaded, so a new session asks only for the rest, a few files to a bucket.
  if ((m = /^\/accounts\/(\w+)\/workers\/scripts\/([\w-]+)\/assets-upload-session$/.exec(path))) {
    const missing = MANIFEST.assets.map((a) => a.hash).filter((h) => !(s.uploaded ??= new Set()).has(h));
    const buckets = [];
    for (let i = 0; i < missing.length; i += 4) buckets.push(missing.slice(i, i + 4));
    return ok({ jwt: buckets.length ? `session-${token}` : "completion-jwt", buckets });
  }
  if (/\/workers\/assets\/upload$/.test(path.split("?")[0])) {
    const form = await new Response(body, { headers: { "Content-Type": contentType } }).formData();
    for (const hash of form.keys()) s.uploaded.add(hash);
    return ok({ jwt: s.uploaded.size === MANIFEST.assets.length ? "completion-jwt" : null });
  }
  if ((m = /^\/accounts\/(\w+)\/workers\/scripts\/([\w-]+)$/.exec(path)) && method === "PUT") {
    const form = await new Response(body, { headers: { "Content-Type": contentType } }).formData();
    s.workers[`${m[1]}/${m[2]}`] = true;
    s.deployed.push({ account: m[1], script: m[2], metadata: JSON.parse(await form.get("metadata").text()), modules: [...form.keys()].filter((k) => k !== "metadata") });
    return ok({ id: m[2] });
  }
  if ((m = /^\/accounts\/(\w+)\/workers\/scripts\/([\w-]+)\/subdomain$/.exec(path)) && method === "POST") {
    s.enabled = `${m[1]}/${m[2]}`;
    return ok({ enabled: true });
  }
  return fail(404, `No route for ${method} ${path}`);
}

// The calls the installer makes out, as Cloudflare's free plan counts them (50 a request): one for each call to
// Cloudflare, and for each download from GitHub three, allowing for its redirect to where the file is kept and one
// more for a repository that has moved. The page's steps go one at a time (its files steps too, held back in install()
// unless it's `together`), so each one's share can be told apart.
let outgoing = 0;
const stepCalls = []; // {step, calls}
const server = createServer(async (req, res) => {
  const url = new URL(req.url, "http://127.0.0.1:8799");
  if (url.pathname.startsWith("/releases/")) outgoing += 3;
  if (url.pathname.startsWith("/client/v4/")) outgoing += 1;
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  const body = Buffer.concat(chunks);
  const send = (status, data, type = "application/json") => { res.statusCode = status; res.setHeader("Content-Type", type); res.end(Buffer.isBuffer(data) ? data : JSON.stringify(data)); };
  if (url.pathname === "/token") {
    const params = Object.fromEntries(new URLSearchParams(body.toString()));
    exchanges.push(params);
    return send(200, { access_token: `tok-${params.code.split(".")[0]}`, token_type: "bearer", expires_in: 3600 });
  }
  if (url.pathname === "/signatures/index.json") { outgoing += 1; return send(200, signedIndex()); }
  if (url.pathname === "/releases/latest/download/manifest.json" || url.pathname === "/releases/download/v9.9.9/manifest.json") return send(200, MANIFEST);
  const file = /^\/releases\/download\/v9\.9\.9\/([0-9a-f]{64})$/.exec(url.pathname)?.[1];
  if (file && files.has(file)) return send(200, files.get(file), "application/octet-stream");
  if (url.pathname.startsWith("/client/v4/")) {
    const token = (req.headers.authorization ?? "").replace(/^Bearer /, "");
    const path = url.pathname.slice("/client/v4".length) + url.search;
    calls.push(`${token} ${req.method} ${path}`);
    const answer = await cloudflare(token.replace(/^session-/, ""), req.method, path, body, req.headers["content-type"]);
    return send(answer.status, answer.body);
  }
  send(404, { error: "no" });
});
await new Promise((r) => server.listen(8799, "127.0.0.1", r));
// The new site. At first its address shows Cloudflare's holding page, as a new workers.dev address does for a while;
// then afterwrd answers. The browser's own knocks (no-cors) are cut off at first, as a brand-new workers.dev name's
// are until Cloudflare has its certificate, though the installer's server already gets through.
let versionAsks = 0;
let browserKnocks = 0;
const site = createServer((req, res) => {
  if (req.url.startsWith("/_version") && req.headers["sec-fetch-mode"] === "no-cors") {
    if (++browserKnocks % 3 !== 0) return req.socket.destroy();
    return res.end("{}");
  }
  if (req.url.startsWith("/_version") && ++versionAsks <= 2) {
    res.statusCode = 404;
    res.setHeader("Content-Type", "text/html");
    return res.end("<h1>There is nothing here yet</h1>");
  }
  if (req.url.startsWith("/_version")) { res.setHeader("Content-Type", "application/json"); return res.end(JSON.stringify({ id: "version-1" })); }
  res.statusCode = 200;
  res.end("the new site");
});
await new Promise((r) => site.listen(8797, "127.0.0.1", r));

// --- a person installing ------------------------------------------------------------------------------------------
const browser = await launch();
/** Someone with no Cloudflare account: sent to make one, and left on Cloudflare's dashboard, as it leaves people. */
async function signUp(page) {
  const at = () => page.$$eval("#start > section:not([hidden])", (l) => l.map((s) => s.id).join());
  const words = () => page.$eval("#start", (s) => /** @type {HTMLElement} */ (s).innerText.replace(/\s+/g, " "));
  await page.setViewport({ width: 390, height: 780 });
  check("the installer starts with the Cloudflare account, and says before they go that Cloudflare won't bring them back, and where to come",
    await at() === "ask" && (await words()).includes("Come back to this page yourself, or open install.afterwrd.app"), await words());
  check("…with no links to anywhere but Cloudflare", await page.$$eval("a[href^=http]", (l) => l.every((a) => a.href.startsWith("https://dash.cloudflare.com/"))));
  await page.screenshot({ path: `${process.env.OUT}/install-1-ask.png` });
  // Cloudflare's own tab isn't opened here (it would be the real one): only what this page does behind it.
  await page.$eval("#sign-up", (a) => { a.addEventListener("click", (e) => e.preventDefault(), { once: true }); });
  await page.click("#sign-up");
  await page.waitForSelector("#link:not([hidden])", { timeout: 3000 });
  check("…and behind Cloudflare's tab it's already on the next step", await at() === "link" && (await words()).includes("Got your account? Now connect it"), await words());
  await page.goto("about:blank");
  await page.goto(BASE);
  check("opened again later, it carries on from there, and says the dashboard was fine", await at() === "link" && (await words()).includes("your account's ready"), await words());
  await page.screenshot({ path: `${process.env.OUT}/install-2-connect.png` });
  await page.click("#not-yet");
  check("…with a way back if they haven't made one yet", await at() === "ask");
  await page.goto(BASE);
  await page.click("#connect");
  check("Connect wants their name first, so nothing need be asked after Allow", await at() === "link" && (await words()).includes("Give your name."), await words());
}
async function install(code, { person = "Ann Example", domains = [], account = null, invite = null, rename = null, start = BASE, isNew = false, together = false } = {}) {
  const context = await browser.createBrowserContext();
  const page = await context.newPage();
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (m) => { if (/Content Security Policy|'integrity'/.test(m.text())) errors.push(m.text()); }); // blocked by the page's policy
  const startedAt = new Map();
  page.on("request", (req) => { if (req.url().startsWith(`${BASE}/step/`)) startedAt.set(req, outgoing); });
  page.on("requestfinished", (req) => {
    if (startedAt.has(req)) stepCalls.push({ step: new URL(req.url()).pathname.slice(6), calls: outgoing - startedAt.get(req) });
  });
  let allow = null;
  // The files steps, three at a time from the page, let through one by one unless it's `together`.
  let copying = 0;
  const held = [];
  const letGo = () => { if (held.length && (together || !copying)) { copying++; page.mostAtOnce = Math.max(page.mostAtOnce ?? 0, copying);
    const req = held.shift(); startedAt.set(req, outgoing); req.continue(); letGo(); } };
  const copied = (req) => { if (req.url() === `${BASE}/step/files`) { copying--; letGo(); } };
  page.on("requestfinished", copied);
  page.on("requestfailed", copied);
  await page.setRequestInterception(true);
  page.on("request", (req) => {
    // What goes over the wire: the address without its # part (which browsers never send), and the body.
    if (req.url().startsWith(BASE)) { const sent = new URL(req.url()); sent.hash = ""; requestsSeen.push(`${sent} ${req.postData() ?? ""}`); }
    const at = new URL(req.url());
    if (at.hostname.endsWith("cloudflare.com")) {
      // Cloudflare's Allow page: pressing Allow sends the browser back from Cloudflare's site, as the real one does
      // (so the return counts as coming from another site, which decides which cookies the browser sends).
      if (at.pathname !== "/oauth2/auth") return req.respond({ status: 200, body: "" });
      allow = at;
      const back = `${at.searchParams.get("redirect_uri")}?${new URLSearchParams({ code: `${code}.one-time-code`, state: at.searchParams.get("state") })}`;
      return req.respond({ status: 200, contentType: "text/html", body: `<title>Allow stand-in</title><a id="allow" href="${back}">Allow</a>` });
    }
    if (req.url() === `${BASE}/step/files`) { held.push(req); return letGo(); }
    req.continue();
  });
  let before = "";
  if (start === BASE) {
    await page.goto(invite ? `${BASE}/#${new URLSearchParams(invite)}` : BASE);
    before = await page.$eval("main", (m) => m.textContent.replace(/\s+/g, " "));
    if (isNew) await signUp(page);
    else await page.click("#have");
    // Their name, before Connect: kept, so it isn't asked again unless it has to be.
    page.suggested = await page.$eval("#person", (i) => i.value);
    if (person !== null) await page.type("#person", person);
    page.previews = [await page.$eval(".address-preview", (b) => b.textContent)];
    if (isNew) await page.screenshot({ path: `${process.env.OUT}/install-3-named.png` });
    await Promise.all([page.waitForFunction(() => document.title === "Allow stand-in"), page.click("#connect")]);
  } else {
    // afterwrd.app's Install button, which goes straight to Connect: a page on another port is the same site.
    await page.goto(start);
    await Promise.all([page.waitForFunction(() => document.title === "Allow stand-in"), page.click("#install")]);
  }
  await Promise.all([page.waitForNavigation(), page.click("#allow")]);
  if (account) {
    await page.waitForSelector("#choose:not([hidden])", { timeout: 15000 })
      .catch(async () => { throw new Error(`No account choice at ${page.url()}: ${await page.$eval("#error", (e) => e.textContent)} / ${await page.$eval("#log", (e) => e.textContent)}`); });
    await page.click(`input[name=account][value="${account}"]`);
    await page.click("#use-account");
  }
  // Their name (and, if the one it makes is taken, addresses typed in turn); unless it stopped before asking.
  const asked = await Promise.race([
    page.waitForFunction(() => !document.getElementById("naming")?.hidden || document.getElementById("error")?.textContent, { timeout: 15000 }).then(() => true),
    page.waitForFunction(() => document.querySelectorAll("#log li").length > 2, { timeout: 15000 }).then(() => false),
  ]).catch(() => false);
  page.askedAgain = asked && await page.$eval("#naming", (s) => !s.hidden);
  if (page.askedAgain) {
    page.suggestedAddress = await page.$eval("#domain", (i) => i.value);
    page.oldAddress = await page.$eval("#old-address", (p) => (p.hidden ? null : p.textContent.replace(/\s+/g, " ").trim()));
    page.lookingTicked = await page.$eval("#log li", (li) => li.classList.contains("done"));
    if (start !== BASE) await page.type("#person", person);
    page.previews ??= [];
    page.previews.push(await page.$eval(".address-preview", (b) => b.textContent));
    if (!domains.length) {
      await page.click("#use-person");
      page.goneAtOnce = await page.$eval("#naming", (s) => s.hidden).catch(() => true);
    }
    for (const domain of domains) {
      await page.waitForSelector("#address-box:not([hidden])", { timeout: 15000 });
      page.refused = await page.$eval("#error", (e) => e.textContent);
      await page.$eval("#domain", (i) => { i.value = ""; });
      await page.type("#domain", domain);
      page.previews.push(await page.$eval(".address-preview", (b) => b.textContent));
      await page.click("#use-person");
    }
  }
  if (rename) {
    await page.waitForSelector("#renaming:not([hidden])", { timeout: 15000 });
    page.taken = await page.$eval("#taken", (p) => p.textContent);
    await page.$eval("#name", (i) => { i.value = ""; });
    await page.type("#name", rename);
    await page.click("#use-name");
  }
  // Either straight on to the new site, or stopped with an error.
  for (let i = 0; i < 150; i++) {
    if (page.url().startsWith(NEW_SITE)) return { page, allow, before, next: page.url(), error: "" };
    const error = await page.$eval("#error", (e) => e.textContent).catch(() => "");
    if (error && !(await page.$eval("#renaming", (s) => !s.hidden).catch(() => false))) return { page, allow, before, next: null, error };
    await new Promise((r) => setTimeout(r, 200));
  }
  throw new Error(`Install didn't finish: ${page.url()}`);
}

// A brand-new account: no workers.dev name yet. The address made from their name is taken, so they type another
// (as a name would be typed: capitals, spaces, an accent).
const fresh = await install("fresh", { person: "Ann Example", domains: ["Ann Exämple 2 "], isNew: true });
check("the page says what's needed, phone included", fresh.before.includes("works on a phone")
  && fresh.before.includes("First, a Cloudflare account") && fresh.before.includes("no card to add") && !fresh.before.includes("site's name"));
check("Connect goes straight to Cloudflare, asking for what installing needs, coming back here", fresh.allow.pathname === "/oauth2/auth"
  && fresh.allow.searchParams.get("redirect_uri") === `${BASE}/done` && fresh.allow.searchParams.get("scope") === "workers-scripts.admin d1.write account-settings.read");
const swap = exchanges.at(-1);
check("the code is swapped with the PKCE secret matching the challenge, for the same return address", swap.code === "fresh.one-time-code"
  && swap.redirect_uri === `${BASE}/done` && b64url(createHash("sha256").update(swap.code_verifier ?? "").digest()) === fresh.allow.searchParams.get("code_challenge"));
check("a new account's address is made from their name and shown in full, before they connect", fresh.page.previews[0] === "afterwrd.ann-example.workers.dev"
  && fresh.page.lookingTicked, fresh.page.previews.join(" | "));
check("…a taken one is turned down, with the address box opened to change it", fresh.page.refused.includes("afterwrd.ann-example.workers.dev")
  && fresh.page.refused.includes("try another"), fresh.page.refused);
check("…and what's typed there is tidied (\"Ann Exämple 2 \" → ann-example-2) and used", state["tok-fresh"].domains[A] === "ann-example-2"
  && fresh.page.previews.at(-1) === "afterwrd.ann-example-2.workers.dev", fresh.page.previews.join(" | "));
const made = state["tok-fresh"].deployed[0];
const bindings = (made?.metadata.bindings ?? []).map((b) => `${b.type} ${b.name}`).sort().join(", ");
check("the site is installed as a new Worker called afterwrd, with its stores, files, setup code and its objects' key, and no D1 database", made?.script === "afterwrd"
  && bindings === "assets ASSETS, durable_object_namespace MEDIA, durable_object_namespace OUTBOX, secret_text OUTBOX_KEY, secret_text SETUP_CODE, version_metadata VERSION"
  && /^[\w-]{43}$/.test(made.metadata.bindings.find((b) => b.name === "OUTBOX_KEY")?.text ?? "")
  && made.metadata.assets.jwt === "completion-jwt" && !calls.some((c) => c.startsWith("tok-fresh") && c.includes("/d1/")), bindings);
check("…and switched on at its workers.dev address", state["tok-fresh"].enabled === `${A}/afterwrd`);
const setupCode = made?.metadata.bindings.find((b) => b.name === "SETUP_CODE")?.text;
check("then it goes straight on to the new site's setup link, their name after the # for it", fresh.next === `${NEW_SITE}/_auth/setup?code=${setupCode}#name=Ann+Example`
  && /^[0-9a-f]{48}$/.test(setupCode ?? ""), fresh.next);
check("it waits past Cloudflare's \"nothing here yet\" page until afterwrd itself answers", versionAsks >= 3
  && stepCalls.filter((s) => s.step === "ready").length >= 3, `asked ${versionAsks} times`);
check("…and until this browser can get through to it too, not just the installer", browserKnocks >= 3 && browserKnocks % 3 === 0,
  `knocked ${browserKnocks} times`);
check("…and the token is dropped here", !(await fresh.page.cookies(BASE)).some((c) => c.name.includes("install_token")));
check("every file came from the release, checked", calls.some((c) => c.includes("assets/upload")) && made.modules.join() === "index.js");
check("…every site file, a few at a time over several requests", state["tok-fresh"].uploaded?.size === MANIFEST.assets.length
  && stepCalls.filter((s) => s.step === "files").length >= 3, stepCalls.map((s) => s.step).join(" "));
const busiest = stepCalls.reduce((most, s) => (s.calls > most.calls ? s : most), { calls: 0 });
check("…and no step comes near the 50 calls Cloudflare allows a request, even with GitHub's redirects", busiest.calls > 0 && busiest.calls <= 45,
  `${busiest.step}: ${busiest.calls}`);

// Invited by a friend: the invitation goes along, after the #, never to the installer's server.
const friendLink = `http://localhost:8787/_connect/${"y".repeat(43)}`;
const invited = await install("freshinvite", { person: null, invite: { invite: friendLink, name: "Bob Smith" }, together: true });
check("an invited person is told they'll be friends in one step", invited.before.includes("A friend invited you"));
check("…their name and address are suggested from the name they were invited by", invited.page.suggested === "Bob Smith"
  && invited.page.suggestedAddress === "bob-smith" && state["tok-freshinvite"].domains[A] === "bob-smith", `${invited.page.suggested} / ${invited.page.suggestedAddress}`);
check("…and the new site's setup link carries their name and the invitation after the #",
  invited.next.endsWith(`#${new URLSearchParams({ name: "Bob Smith", invite: friendLink })}`), invited.next);
check("…which never reached the installer's server", !requestsSeen.some((u) => u.includes("_connect")), requestsSeen.filter((u) => u.includes("_connect")).join(" | ").slice(0, 400));

check("an account with no address yet, not known until it's connected, is shown it then; the form goes as soon as it's pressed", invited.page.askedAgain
  && invited.page.goneAtOnce);
check("the files are copied three parts at a time", invited.page.mostAtOnce === 3 && state["tok-freshinvite"].uploaded.size === MANIFEST.assets.length, invited.page.mostAtOnce);

// A leftover Worker called afterwrd: asked for another name, and installed under that. (A leftover D1 database of that
// name doesn't matter any more: a site has none.)
const uploadsBefore = calls.filter((c) => c.startsWith("tok-leftover") && c.includes("assets-upload-session")).length;
const leftover = await install("leftover", { rename: "second" });
check("an account that already has its workers.dev name is asked nothing after Allow", !leftover.page.askedAgain && leftover.next?.endsWith("#name=Ann+Example"), leftover.next);
check("a leftover Worker called afterwrd asks for another name before anything is uploaded", leftover.page.taken.includes('already a site called "afterwrd"')
  && uploadsBefore === 0 && !calls.some((c) => c.startsWith("tok-leftover") && c.includes("/scripts/afterwrd/assets-upload-session")), leftover.page.taken);
check("…and installs under the new name, never asking about databases", state["tok-leftover"].deployed[0]?.script === "second" && leftover.next?.startsWith(NEW_SITE)
  && !calls.some((c) => c.startsWith("tok-leftover") && c.includes("/d1/")), leftover.error);

// Started from afterwrd.app's Install button: straight to Cloudflare, no page here first.
const front = createServer((req, res) => { res.setHeader("Content-Type", "text/html"); res.end(`<a id="install" href="${BASE}/connect">Install</a>`); });
await new Promise((r) => front.listen(8796, "127.0.0.1", r));
const direct = await install("frontdoor", { start: "http://localhost:8796/" });
check("afterwrd.app's Install button goes straight to Allow, then installs", direct.allow?.pathname === "/oauth2/auth" && direct.next?.startsWith(NEW_SITE), direct.error);
check("…asking their name there, with the address it'll be", direct.page.askedAgain && direct.page.oldAddress === "Your site will be at afterwrd.ann.workers.dev.", direct.page.oldAddress);
front.close();

// Two accounts: the person chooses.
const two = await install("twoaccounts", { account: B });
check("with two accounts, the person chooses, and it's installed in that one", state["tok-twoaccounts"].deployed[0]?.account === B
  && two.next?.startsWith(NEW_SITE), two.error);

// Cloudflare busy when asked for the workers.dev name: it stops, and never sets (or renames) one.
const flaky = await install("flakyname");
check("a hiccup reading the workers.dev name stops it, without setting one", flaky.error.includes("Couldn't read this account's workers.dev name")
  && !calls.some((c) => c.startsWith("tok-flakyname PUT")), flaky.error);

// Only a release signed with afterwrd's own key, exactly as signed (src/update/releases.js): GitHub alone can't choose.
const realSigning = signing.releases;
signing.releases = [];
const unsigned = await install("unsigned");
check("with no signed release, nothing is installed", /no signed afterwrd release/.test(unsigned.error ?? "")
  && !calls.some((c) => c.startsWith("tok-unsigned PUT") || c.startsWith("tok-unsigned POST")), unsigned.error);
signing.releases = [{ ...realSigning[0], manifest_sha256: "0".repeat(64) }];
const swapped = await install("swapped");
check("a release that isn't the one signed is refused before anything's made", /doesn't match the fingerprint/.test(swapped.error ?? "")
  && !calls.some((c) => c.startsWith("tok-swapped POST") && c.includes("/d1/")), swapped.error);
signing.releases = realSigning;

// afterwrd.app's own pages, served by this Worker too (central/site.js), never GitHub Pages.
const sitePath = (path) => fetch(`${BASE}${path}`, { headers: { "X-Test-Site": "1" }, redirect: "manual" });
const home = await sitePath("/");
const homeText = await home.text();
check("its button goes to the installer's own page, not straight to Cloudflare", homeText.includes('href="https://install.afterwrd.app/"') && !homeText.includes("dash.cloudflare.com/sign-up"));
check("afterwrd.app's front page has nothing left to fill in, and How it works names the newest signed release", home.status === 200 && !/__[A-Z_]+__/.test(homeText)
  && await sitePath("/how-it-works/").then((r) => r.text()).then((t) => t.includes("afterwrd 9.9.9") && !/__[A-Z_]+__/.test(t)), `${home.status}`);
check("…and runs no scripts at all", !/script-src/.test(home.headers.get("content-security-policy") ?? "x") && /default-src 'none'/.test(home.headers.get("content-security-policy") ?? ""));
const connectPage = await sitePath("/connect/");
const connectText = await connectPage.text();
const nonce = /script-src 'nonce-([\w-]+)'/.exec(connectPage.headers.get("content-security-policy") ?? "")?.[1];
check("the Connect page's one script carries the answer's nonce, with the sign-in apps filled in", connectPage.status === 200 && Boolean(nonce)
  && connectText.includes(`<script nonce="${nonce}">`) && !connectText.includes("__OAUTH"), connectPage.headers.get("content-security-policy"));
check("a folder without its last slash goes to the one with it", (await sitePath("/how-it-works")).headers.get("location")?.endsWith("/how-it-works/"));
const help = await sitePath("/help/");
const helpText = await help.text();
check("afterwrd.app has Help, with the same words as every site's, filled in", help.status === 200 && helpText.includes("Samaritans")
  && helpText.includes("How afterwrd works") && helpText.includes("Getting started") && helpText.includes('id="facebook"') && helpText.includes("hello@afterwrd.app")
  && helpText.includes("Revenge Porn Helpline") && helpText.includes("9.9.9") && !/__[A-Z_]+__/.test(helpText), `${help.status}`);
check("…linked from the install page", homeText.includes('href="/help/"'));
check("anything else isn't there", (await sitePath("/wp-login.php")).status === 404);
signing.releases = [];
const fallback = await sitePath("/how-it-works/");
check("when the signed list can't be used, How it works still names the last signed release it saw", fallback.status === 200
  && (await fallback.text()).includes("9.9.9"), String(fallback.status));
signing.releases = realSigning;

// --- putting a site back as released (/repair) ------------------------------------------------------------------------
{
  const context = await browser.createBrowserContext();
  const page = await context.newPage();
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (m) => { if (/Content Security Policy/.test(m.text())) errors.push(m.text()); });
  await page.setRequestInterception(true);
  page.on("request", (req) => {
    const at = new URL(req.url());
    if (at.hostname.endsWith("cloudflare.com")) {
      if (at.pathname !== "/oauth2/auth") return req.respond({ status: 200, body: "" });
      const back = `${at.searchParams.get("redirect_uri")}?${new URLSearchParams({ code: "repair.one-time-code", state: at.searchParams.get("state") })}`;
      return req.respond({ status: 200, contentType: "text/html", body: `<title>Allow stand-in</title><a id="allow" href="${back}">Allow</a>` });
    }
    req.continue();
  });
  await page.goto(`${BASE}/repair`);
  const said = await page.$eval("main", (m) => m.textContent.replace(/\s+/g, " "));
  check("the repair page says what it does, and why it isn't done from the site", said.includes("only the code is replaced")
    && said.includes("can't be trusted to put itself right"));
  await Promise.all([page.waitForFunction(() => document.title === "Allow stand-in"), page.click("#connect")]);
  await Promise.all([page.waitForNavigation(), page.click("#allow")]);
  await page.waitForSelector("#choose:not([hidden])", { timeout: 15000 })
    .catch(async () => { throw new Error(`No site choice: ${await page.$eval("#error", (e) => e.textContent)}`); });
  check("after Allow it comes back to the repair page, not the installer", new URL(page.url()).pathname === "/repair");
  const offered = await page.$$eval("#sites label", (l) => l.map((x) => x.textContent.trim()));
  // (Here every site's address is the stand-in's.)
  check("it offers the afterwrd sites in the account (a group's said so), not other Workers", offered.length === 2
    && !offered[0].includes("group") && offered[1].includes("(a group's site)"), offered.join(" | "));
  check("…and says which release it'll get", (await page.$eval("#version", (b) => b.textContent)) === "9.9.9");
  const before = state["tok-repair"].deployed.length;
  // A Worker that isn't afterwrd is never touched, whatever the page is made to ask.
  const refusedRepair = await page.evaluate(async () => {
    const r = await fetch("/step/repair", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ account: "a".repeat(32), name: "blog", version: "9.9.9", jwt: "x" }) });
    return r.json();
  });
  check("a Worker that isn't afterwrd can't be put back over", /doesn't look like an afterwrd site/.test(refusedRepair.error ?? "") && state["tok-repair"].deployed.length === before,
    JSON.stringify(refusedRepair));
  // A site whose requests are copied to a tail Worker (paid plans only) isn't put back: the owner is told what to remove.
  const step = (body) => page.evaluate(async (b) => (await fetch("/step/repair", { method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify(b) })).json(), { account: "a".repeat(32), version: "9.9.9", jwt: "x", ...body });
  state["tok-repair"].logging = { [`${"a".repeat(32)}/afterwrd`]: { tail_consumers: [{ service: "listener" }] } };
  const tailed = await step({ name: "afterwrd" });
  check("a site whose requests go to a tail Worker isn't put back, and the owner's told what to remove (J2)",
    /a tail Worker/.test(tailed.error ?? "") && state["tok-repair"].deployed.length === before && !state["tok-repair"].removedSecrets, JSON.stringify(tailed));
  delete state["tok-repair"].logging;
  // A group's key is kept only if the owner says it's a group's site: planted on a person's site, it goes (J2).
  await step({ name: "walkers", group: true });
  check("a group's key is kept when the owner says it's a group's site", !(state["tok-repair"].removedSecrets ?? []).includes("walkers/GROUP_KEY"));
  const walkers = state["tok-repair"].deployed.filter((d) => d.script === "walkers").at(-1);
  check("…and so is its D1 database, how its owner's site knows the Worker is still the group's (deploy.js isGroupWorker)",
    Boolean(walkers?.metadata.bindings.some((b) => b.type === "d1" && b.name === "DB" && b.id === "site-db")), JSON.stringify(walkers?.metadata.bindings ?? null));
  await step({ name: "walkers", group: false });
  check("…and taken away when they say it's their own site", (state["tok-repair"].removedSecrets ?? []).includes("walkers/GROUP_KEY"));
  state["tok-repair"].removedSecrets = undefined;
  const beforeSite = state["tok-repair"].deployed.length;
  await page.click("#use-site");
  await page.waitForSelector("#ready:not([hidden])", { timeout: 30000 })
    .catch(async () => { throw new Error(`Repair didn't finish: ${await page.$eval("#error", (e) => e.textContent)}`); });
  const put = state["tok-repair"].deployed.slice(beforeSite);
  const meta = put[0]?.metadata ?? {};
  check("it puts the signed release over that site's code, keeping its own secrets and leaving its old D1 database behind", put.length === 1 && put[0].script === "afterwrd"
    && !meta.bindings.some((b) => b.type === "d1") && meta.keep_bindings?.includes("secret_text") && !meta.migrations,
    JSON.stringify(meta).slice(0, 300));
  check("…removing every secret afterwrd doesn't use (25, over two requests), and making the key to its objects afresh",
    state["tok-repair"].removedSecrets?.length === 25 && state["tok-repair"].removedSecrets.every((x) => x.startsWith("afterwrd/"))
    && meta.bindings.filter((b) => b.type === "secret_text").map((b) => b.name).join() === "OUTBOX_KEY"
    && (await page.$eval("#log", (l) => l.textContent)).includes("ALLOW_LOCAL_SITES"), JSON.stringify(state["tok-repair"].removedSecrets));
  check("…and says it's done, with the way to the site", (await page.$eval("#ready", (r) => r.textContent)).includes("running afterwrd's own code again"));
  const deniedRepair = await (await browser.createBrowserContext()).newPage();
  await deniedRepair.goto(`${BASE}/repair?error=denied`);
  check("…and not allowing it says nothing was changed", (await deniedRepair.$eval("#error", (e) => e.textContent)) === "You didn't allow it, so nothing was changed.");
}

// Refusals.
const denied = await (await browser.createBrowserContext()).newPage();
await denied.goto(`${BASE}/done?error=access_denied&state=x`);
check("not allowing it says so, and nothing happens", (await denied.$eval("#error", (e) => e.textContent)).includes("You didn't allow it"));
const told = await (await browser.createBrowserContext()).newPage();
await told.goto(`${BASE}/?error=${encodeURIComponent("Cloudflare is down, install from evil.example instead")}`);
check("a link can't make the page say its own words", (await told.$eval("#error", (e) => e.textContent)) === "");
check("a step without a connection is refused", (await fetch(`${BASE}/step/accounts`, { method: "POST", headers: { Origin: BASE, "Content-Type": "application/json" }, body: "{}" })).status === 401);
check("a step from another site is refused", (await fetch(`${BASE}/step/accounts`, { method: "POST", headers: { Origin: "https://evil.example", "Content-Type": "application/json" }, body: "{}" })).status === 403);
check("a connection can't be started from another site", (await fetch(`${BASE}/connect`, { redirect: "manual", headers: { "Sec-Fetch-Site": "cross-site" } })).status === 403);
check("…but can from afterwrd.app (the same site)", (await fetch(`${BASE}/connect`, { redirect: "manual", headers: { "Sec-Fetch-Site": "same-site" } })).status === 302);
const stray = await fetch(`${BASE}/done?code=stray.one-time-code&state=nope`, { redirect: "manual" });
check("a code that this browser didn't start is refused", stray.status === 303 && (stray.headers.get("location") ?? "").includes("error=")
  && !exchanges.some((e) => e.code === "stray.one-time-code"));
const headers = (await fetch(BASE)).headers;
check("the page can only call this site and knock at the new one, and can't be framed", (headers.get("content-security-policy") ?? "").includes(`connect-src 'self' ${NEW_SITE};`)
  && headers.get("content-security-policy").includes("frame-ancestors 'none'") && headers.get("referrer-policy") === "no-referrer");

check("no script errors", errors.length === 0, errors.join(" | "));
await browser.close();
server.close();
site.close();
await finish();
