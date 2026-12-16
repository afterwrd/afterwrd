// Updating from an earlier afterwrd 2 release to this code, with the same databases (run.sh run_upgrade: Ann's site on
// 8787, Bob's on 8788, a group's Worker on 8790).
//   node upgrade.mjs before <fixtures dir> <A state> <B state> <G state>   (on the older release)
//   node upgrade.mjs after  <fixtures dir> <A state> <B state> <G state>   (on this code)
// Before: Ann and Bob, friends; Ann's post with a photo, and Bob's comment on it from his site; a group Ann runs, with
// Bob in it and his post there with a photo; Ann's diary with an entry; a Facebook post in Ann's database.
// After: the databases, which had every migration folded into the baseline (src/base/migrate.js), are taken as they are and
// brought up to date (the baseline isn't run on them); every group's pinned posts and albums are lists; the Facebook
// post stayed; signing in again works (a new browser, the same passkeys); everything made before shows, photos load,
// and both of them can carry on: a new comment across sites, and a new post in the group, each seen by the other.
import { readFileSync, writeFileSync } from "node:fs";
import puppeteer from "puppeteer-core";
import { befriend, letInto, newOwner, settled, siteSql as sql, setUpDiary, signedGroupPost, startSignedGroup } from "./helpers.mjs";
const CHROME = process.env.CHROME ?? "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";

const [stage, fixtures, stateA, stateB, stateG] = process.argv.slice(2);
const A = "http://localhost:8787";
const B = "http://localhost:8788";
const G = "http://localhost:8790";
const SAVED = `${process.env.OUT}/upgrade-saved.json`;
let failed = 0;
const check = (name, ok, extra = "") => { if (!ok) failed++; console.log(`${ok ? "PASS" : "FAIL"}  [${stage}] ${name}${extra ? `  (${extra})` : ""}`); };
const errors = [];
const text = (page, selector = "main") => page.$eval(selector, (m) => m.innerText).catch(() => "");
const waitFor = async (test, ms = 20_000) => {
  for (const end = Date.now() + ms; Date.now() < end; await new Promise((r) => setTimeout(r, 400))) if (await test()) return true;
  return false;
};
const browser = await puppeteer.launch({ executablePath: CHROME, headless: true, args: ["--force-prefers-reduced-motion"] });
/** Opens a post's comments and writes one, as a person would. */
const comment = async (page, card, words) => {
  if (!(await page.$(`${card} details.comments[open]`))) await page.click(`${card} details.comments summary`);
  await page.waitForSelector(`${card} .say textarea`, { timeout: 15_000 });
  await page.type(`${card} .say textarea`, words);
  await Promise.all([settled(page), page.click(`${card} .say button`)]);
};
/** Writes a post from the composer on the page open now, with a photo if `photo`. */
const write = async (page, words, photo = null) => {
  await page.type("#composer textarea", words);
  if (photo) await (await page.$("#composer input[type=file]")).uploadFile(photo);
  await Promise.all([page.waitForNavigation({ timeout: 120_000 }), page.click("#composer button.post")]);
};
const photoLoads = (page, selector) => page.$$eval(`${selector} img`, (l) => l.length > 0 && l.every((i) => i.complete && i.naturalWidth > 0)).catch(() => false);

if (stage === "before") {
  const ann = await newOwner(browser, errors, A, "Ann Example");
  const bob = await newOwner(browser, errors, B, "Bob Example");
  await befriend(bob, B, ann, A);
  await ann.goto(`${A}/`);
  await write(ann, "Ann before the update", `${fixtures}/photo1.jpg`);
  await bob.goto(`${B}/`);
  check("Bob sees Ann's post", await waitFor(async () => (await bob.goto(`${B}/`), (await text(bob)).includes("Ann before the update"))));
  await comment(bob, "article.from-friend", "Bob before the update");
  const annGroup = await startSignedGroup(ann, { origin: G, setup: "local-test-group-key", name: "Walkers" });
  const bobGroup = await letInto(ann, A, annGroup, bob, B, stateB);
  await bob.goto(`${B}/groups/${bobGroup}`);
  await write(bob, "Bob's group post before the update", `${fixtures}/photo1.jpg`);
  await setUpDiary(ann, A);
  await ann.goto(`${A}/`);
  const diaryEntry = await ann.evaluate(async () => {
    const [{ audienceOf, makeRecord }, { savedKey }, { b64url }, diary] = await Promise.all([import("/static/records.js"),
      import("/static/browserkey.js"), import("/static/signed.js"), import("/static/diary.js")]);
    const key = await savedKey();
    const salt = b64url(crypto.getRandomValues(new Uint8Array(16)));
    const made = await makeRecord({ kind: "item", author: key.person, host: key.person, audience: { kind: "invited", fp: await audienceOf(salt, []) } },
      { type: "post", sealed: await diary.seal(await diary.diaryKey(), { text: "Dear diary", labels: [] }) }, key);
    const res = await fetch("/_admin/items", { method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ sent: made.sent, photos: [], guests: [], salt }) });
    return res.status;
  });
  check("Ann writes in her diary", diaryEntry === 200, String(diaryEntry));
  sql(stateA, "INSERT INTO posts (key, source, created_at, text) VALUES ('post-1600000000-fb0057ed', 'facebook', 1600000000, 'From Facebook')");
  // Their passkeys, for the browser after the update; and what's here, to compare.
  const passkeys = async (page) => (await page.authenticator.cdp.send("WebAuthn.getCredentials", { authenticatorId: page.authenticator.authenticatorId })).credentials;
  writeFileSync(SAVED, JSON.stringify({ ann: await passkeys(ann), bob: await passkeys(bob), annGroup, bobGroup,
    items: { A: sql(stateA, "SELECT COUNT(*) AS n FROM items")[0].n, G: sql(stateG, "SELECT COUNT(*) AS n FROM items")[0].n } }));
  check("all made on the older release", sql(stateG, "SELECT COUNT(*) AS n FROM items WHERE type = 'post'")[0].n === 1);
} else {
  const was = JSON.parse(readFileSync(SAVED, "utf8"));
  const names = (state) => sql(state, "SELECT name FROM d1_migrations ORDER BY id").map((r) => r.name);
  const migrated = (state) => names(state).includes("0088_pinned_albums.sql");
  // The sites run their migrations on the first request each gets.
  for (const site of [A, B, G]) await fetch(`${site}/_version`).catch(() => null);
  check("the update's migrations ran on both people's sites and the group's", await waitFor(() => migrated(stateA) && migrated(stateB) && migrated(stateG)));
  check("…on from the 87 they had, without the baseline", [stateA, stateB, stateG].every((s) => names(s).length === 88 && !names(s).includes("0000_baseline.sql")),
    [stateA, stateB, stateG].map((s) => names(s).length).join());
  check("every group's pinned posts and albums are lists", [stateA, stateB, stateG].every((s) => sql(s, "SELECT COUNT(*) AS n FROM groups WHERE pinned IS NULL OR albums IS NULL")[0].n === 0)
    && sql(stateB, "SELECT COUNT(*) AS n FROM groups")[0].n === 1);
  check("Ann's Facebook post stays", sql(stateA, "SELECT group_concat(source) AS s FROM posts")[0].s === "facebook", sql(stateA, "SELECT group_concat(source) AS s FROM posts")[0].s);
  check("nothing signed was lost, on her site or the group's", sql(stateA, "SELECT COUNT(*) AS n FROM items")[0].n === was.items.A
    && sql(stateG, "SELECT COUNT(*) AS n FROM items")[0].n === was.items.G);

  /** Someone signing in on a new browser with the passkeys they had: a new browser key in the same prompt. */
  const signIn = async (site, credentials) => {
    const page = await (await browser.createBrowserContext()).newPage();
    page.on("pageerror", (e) => errors.push(`${site}: ${e.message}`));
    page.on("console", (m) => { if (/Content Security Policy|'integrity'/.test(m.text())) errors.push(`${site}: ${m.text()}`); });
    await page.evaluateOnNewDocument(() => new MutationObserver(() => document.querySelector("dialog.ask[open] .chip.danger")?.click())
      .observe(document, { childList: true, subtree: true }));
    const cdp = await page.createCDPSession();
    await cdp.send("WebAuthn.enable");
    const { authenticatorId } = await cdp.send("WebAuthn.addVirtualAuthenticator", { options: { protocol: "ctap2", transport: "internal",
      hasResidentKey: true, hasUserVerification: true, isUserVerified: true, automaticPresenceSimulation: true, hasPrf: true } });
    for (const credential of credentials) await cdp.send("WebAuthn.addCredential", { authenticatorId, credential });
    await page.goto(`${site}/_auth/login`);
    await Promise.all([page.waitForNavigation({ timeout: 30_000 }), page.click("#go")]);
    return page;
  };
  const ann = await signIn(A, was.ann);
  const bob = await signIn(B, was.bob);
  check("both sign in again on a new browser, with their passkeys", !new URL(ann.url()).pathname.startsWith("/_auth")
    && !new URL(bob.url()).pathname.startsWith("/_auth"), `${ann.url()} ${bob.url()}`);
  await ann.goto(`${A}/_admin/update`);
  check("Ann's Update page says she's on this version", (await text(ann)).includes(JSON.parse(readFileSync(new URL("../../package.json", import.meta.url), "utf8")).version));

  await ann.goto(`${A}/`);
  check("Ann's post is on her Home, its photo loading", (await text(ann)).includes("Ann before the update") && await photoLoads(ann, "article.own .collage"));
  await bob.goto(`${B}/`);
  check("Bob's Home has Ann's post, its photo loading from her site", await waitFor(async () => (await bob.goto(`${B}/`),
    (await text(bob)).includes("Ann before the update"))) && await photoLoads(bob, "article.from-friend .collage"));
  await comment(bob, "article.from-friend", "Bob after the update");
  const annPost = sql(stateA, "SELECT id FROM items WHERE type = 'post' AND json_extract(content, '$.text') = 'Ann before the update'")[0].id;
  await ann.goto(`${A}/posts/${annPost}`);
  check("Bob's comments from before and after the update are both on Ann's post", await waitFor(async () => (await ann.reload(),
    (await text(ann)).includes("Bob before the update") && (await text(ann)).includes("Bob after the update"))), await text(ann));

  await ann.goto(`${A}/groups/${was.annGroup}`);
  check("Ann's group page has Bob's post from before, its photo loading", await waitFor(async () => (await ann.reload(),
    (await text(ann)).includes("Bob's group post before the update"))) && await photoLoads(ann, "article .collage"));
  const host = sql(stateA, `SELECT identity FROM groups WHERE id = ${was.annGroup}`)[0].identity;
  const posted = await signedGroupPost(ann, was.annGroup, host, { type: "post", text: "Ann's group post after the update" });
  check("Ann posts in the group after the update", posted.status < 400, JSON.stringify(posted));
  await bob.goto(`${B}/groups/${was.bobGroup}`);
  check("…and Bob sees it", await waitFor(async () => (await bob.reload(), (await text(bob)).includes("Ann's group post after the update"))));

  await ann.goto(`${A}/diary`);
  check("Ann's diary still has its entry, locked", await waitFor(async () => (await ann.$$("[data-sealed]")).length === 1));
}

check("no script errors", errors.length === 0, errors.join(" | "));
await browser.close();
console.log(failed ? `${failed} checks failed` : "All checks passed");
process.exit(failed ? 1 : 0);
