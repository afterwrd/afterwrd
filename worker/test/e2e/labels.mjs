// Labels and the diary (public/static/labels.js; PROTOCOL.md 7.2 `labels`): three people's sites (Ann on 8787, Bob on
// 8788, Cat on 8789) and a group's Worker (G, 8790). Ann labels her posts as she likes; Bob sees the labels and shows
// Ann's posts by one; Ann shows her own by one. In Ann's group, its labels are the group's own: Bob picks one, and a
// label the group doesn't have is refused.
//   node labels.mjs <zip> <fixtures dir> <A state> <B state> <C state> <G state>
import puppeteer from "puppeteer-core";
import { befriend, count as n, letInto, newOwner, openLabels, siteSql as sql, signedGroupPost, startSignedGroup } from "./helpers.mjs";
const CHROME = process.env.CHROME ?? "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";

const [, , stateA, stateB, stateC] = process.argv.slice(2);
const A = "http://localhost:8787";
const B = "http://localhost:8788";
const C = "http://localhost:8789";
const G = "http://localhost:8790";
const GROUP_KEY = "local-test-group-key";
const results = [];
const check = (name, ok, extra = "") => { results.push(ok); console.log(`${ok ? "PASS" : "FAIL"}  ${name}${extra ? `  (${extra})` : ""}`); };
const errors = [];
const waitFor = async (test, ms = 15_000) => {
  for (const end = Date.now() + ms; Date.now() < end; await new Promise((r) => setTimeout(r, 300))) if (await test()) return true;
  return false;
};
const text = (page, selector = "main") => page.$eval(selector, (m) => m.innerText).catch(() => "");
const browser = await puppeteer.launch({ executablePath: CHROME, headless: true, args: ["--force-prefers-reduced-motion"] });
const owner = (site, name) => newOwner(browser, errors, site, name);
const ann = await owner(A, "Ann Example");
const bob = await owner(B, "Bob Example");
const cat = await owner(C, "Cat Example");
await befriend(ann, A, bob, B);
await befriend(ann, A, cat, C);
const annOnBob = sql(stateB, "SELECT id FROM connections")[0].id;

/** Posts from Ann's Home with `labels` typed: the new post's id. */
async function post(page, words, labels = "") {
  await page.goto(`${A}/`);
  await page.$eval("#composer textarea", (t) => { t.value = ""; localStorage.clear(); });
  await page.type("#composer textarea", words);
  if (labels) {
    await openLabels(page);
    await page.type("#composer input[name=labels]", labels);
  }
  const before = new Set(sql(stateA, "SELECT id FROM items WHERE type = 'post'").map((r) => r.id));
  await Promise.all([page.waitForNavigation({ timeout: 60_000 }), page.click("#composer button.post")]);
  return sql(stateA, "SELECT id FROM items WHERE type = 'post'").map((r) => r.id).find((id) => !before.has(id));
}

// --- Ann's own labels ----------------------------------------------------------------------------------------------
const tomatoes = await post(ann, "First tomatoes.", "Garden,  garden , Recipes");
check("Ann labels a post: tidied, each once", JSON.stringify(JSON.parse(sql(stateA, `SELECT content FROM items WHERE id = '${tomatoes}'`)[0].content).labels)
  === '["Garden","Recipes"]');
await post(ann, "Nothing to do with gardens.");
await post(ann, "Pruned the roses.", "Garden");
await ann.goto(`${A}/`);
check("…her Home suggests her labels as she writes", (await ann.$$eval("#known-labels option", (o) => o.map((x) => x.value))).includes("Garden"));
check("…and shows them on her post", (await text(ann, `#i-${tomatoes} .labels`)).includes("Garden"));
await ann.goto(`${A}/posts?label=Garden`);
const own = await ann.$$eval("main .feed article .text", (a) => a.map((x) => x.textContent.trim()));
check("Ann shows her posts labelled Garden", own.length === 2 && own.includes("First tomatoes.") && own.includes("Pruned the roses."), own.join("|"));
check("…saying so, with the way back", (await text(ann)).includes("Labelled") && Boolean(await ann.$('main .label-shown a[href="/posts"]')));
const tooMany = await ann.evaluate(async () => {
  const [{ makeRecord }, { savedKey }] = await Promise.all([import("/static/records.js"), import("/static/browserkey.js")]);
  const key = await savedKey();
  const made = await makeRecord({ kind: "item", author: key.person, host: key.person }, { type: "post", text: "x", photos: [], labels: ["a", "b", "c", "d"] }, key);
  const res = await fetch("/_admin/items", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ sent: made.sent, photos: [] }) });
  return res.status;
});
check("four labels on one post are refused", tooMany === 400);

// --- Bob, seeing Ann's ---------------------------------------------------------------------------------------------------
check("Bob's site keeps her labels", await waitFor(() => JSON.parse(sql(stateB, `SELECT content FROM copies WHERE id = '${tomatoes}'`)[0]?.content ?? "{}").labels?.includes("Recipes")));
await bob.goto(`${B}/friend/${annOnBob}/posts`);
check("Bob sees them on her posts", (await text(bob, `#fi${annOnBob}-${tomatoes} .labels`)).includes("Garden"));
await bob.goto(`${B}/friend/${annOnBob}/posts?label=Garden`);
const hers = await bob.$$eval("main .feed article .text", (a) => a.map((x) => x.textContent.trim()));
check("…and shows hers labelled Garden", hers.length === 2 && !hers.includes("Nothing to do with gardens."), hers.join("|"));

// --- a group's labels ----------------------------------------------------------------------------------------------
const annGroup = await startSignedGroup(ann, { origin: G, setup: GROUP_KEY, name: "Walkers" });
const bobGroup = await letInto(ann, A, annGroup, bob, B, stateB);
await ann.goto(`${A}/groups/${annGroup}/members`);
await ann.$eval("#about input[name=labels]", (i) => { i.value = "Lifts, Kit"; });
await Promise.all([ann.waitForNavigation(), ann.click("#about button")]);
await bob.goto(`${B}/groups/${bobGroup}`);
const ticks = await bob.$$eval("#composer .label-ticks input", (b) => b.map((x) => x.value));
check("Ann sets the group's labels, and Bob's composer offers them", ticks.join() === "Lifts,Kit", ticks.join());
await bob.$eval("#composer textarea", (t) => { t.value = ""; localStorage.clear(); });
await bob.type("#composer textarea", "Anyone need a lift on Sunday?");
check("…behind Label until asked for", await bob.$eval("#composer .labels-box", (b) => b.hidden));
await openLabels(bob);
await bob.click('#composer .label-ticks input[value="Lifts"]');
await bob.click("#composer button.post");
check("Bob posts with one", await waitFor(() => sql(stateB, `SELECT content FROM copies WHERE group_id = ${bobGroup}`).some((r) => JSON.parse(r.content).labels?.join() === "Lifts")));
const groupHost = sql(stateB, `SELECT identity FROM groups WHERE id = ${bobGroup}`)[0].identity;
const other = await signedGroupPost(bob, bobGroup, groupHost, { type: "post", text: "Off topic", labels: ["Gossip"] });
check("…but a label the group doesn't have is refused", other.status >= 400 && /group's own labels/.test(other.error ?? ""), JSON.stringify(other));
await bob.goto(`${B}/groups/${bobGroup}?label=Lifts`);
check("Bob shows the group's posts labelled Lifts", (await text(bob, "main .feed")).includes("Anyone need a lift") && (await text(bob)).includes("Labelled"));

// --- the diary ------------------------------------------------------------------------------------------------------
await ann.goto(`${A}/diary`);
check("Ann's Diary is behind her picture, and asks her to set it up", Boolean(await ann.$('details.me .menu a[href="/diary"]'))
  && await ann.$eval("#diary-setup", (d) => !d.hidden));
await ann.type("#setup-code", "AAAAA-AAAAA-AAAAA-AAAAA-AAAAA");
await ann.click("#setup-go");
await ann.waitForFunction(() => document.getElementById("diary-error")?.textContent, { timeout: 10_000 }).catch(() => null);
check("a recovery code that isn't hers is refused, and nothing's locked with it", (await text(ann, "#diary-error")).includes("isn't your recovery code")
  && n(stateA, "diary_keys") === 0);
await ann.$eval("#setup-code", (i) => { i.value = ""; });
await ann.type("#setup-code", ann.recoveryCode);
await Promise.all([ann.waitForNavigation(), ann.click("#setup-go")]);
await ann.waitForSelector("#diary-open:not([hidden])", { timeout: 15_000 });
check("with hers, the diary's set up: a copy of its key locked with her code, and one with her passkey's own secret",
  n(stateA, "diary_keys WHERE kind = 'recovery'") === 1 && n(stateA, "diary_keys WHERE kind = 'passkey'") === 1);
check("…and its key kept on this device where not even the page can copy it out (L2)",
  (await ann.evaluate(async () => (await (await import("/static/diary.js")).diaryKey())?.extractable)) === false);
/** Writes in the diary, with `labels`: the new entry's id. */
async function write(words, labels = "") {
  await ann.goto(`${A}/diary`);
  await ann.waitForSelector("#diary-write:not([hidden])", { timeout: 15_000 });
  await ann.$eval("#composer textarea", (t) => { t.value = ""; localStorage.clear(); });
  await ann.type("#composer textarea", words);
  if (labels) {
    await openLabels(ann);
    await ann.type("#composer input[name=labels]", labels);
  }
  const before = new Set(sql(stateA, "SELECT id FROM items WHERE type = 'post'").map((r) => r.id));
  const went = ann.waitForNavigation({ timeout: 30_000 }).then(() => null, () => "no navigation");
  await ann.click("#composer button.post");
  const trouble = await Promise.race([went, ann.waitForFunction(() => document.querySelector("#composer .error")?.textContent, { timeout: 30_000 })
    .then((h) => h.evaluate(() => document.querySelector("#composer .error").textContent)).catch(() => null)]);
  if (trouble) console.log(`(writing "${words}": ${trouble})`);
  await went;
  return sql(stateA, "SELECT id FROM items WHERE type = 'post'").map((r) => r.id).find((id) => !before.has(id));
}
const ran = await write("Ran five miles today.", "Health");
const met = await write("Met the new manager.", "Work");
const stored = sql(stateA, `SELECT content FROM items WHERE id = '${ran}'`)[0]?.content ?? "";
check("an entry is kept locked: her site has no words or labels of it", JSON.parse(stored).sealed?.v === 1 && !stored.includes("five miles") && !stored.includes("Health"));
check("…for her alone", n(stateA, `item_guests WHERE item = '${ran}'`) === 0 && (await (async () => {
  const { signCall } = await import("../../src/signed/signedcalls.js");
  const person = sql(stateB, "SELECT person FROM own_identity")[0].person;
  const privateKey = await crypto.subtle.importKey("pkcs8", Buffer.from(sql(stateB, "SELECT value FROM settings WHERE key = 'hosting_key'")[0].value, "base64url"), { name: "Ed25519" }, false, ["sign"]);
  const url = `${A}/_p/items/${ran}`;
  return (await fetch(url, { headers: await signCall({ method: "GET", url, body: null, person, from: B, privateKey }) })).status;
})()) === 404);
await ann.goto(`${A}/diary`);
await ann.waitForFunction(() => document.documentElement.dataset.diary === "open", { timeout: 10_000 });
check("her Diary opens her entries in place, on this device", (await text(ann, "main .feed")).includes("Ran five miles today.")
  && (await text(ann, "main .feed")).includes("Met the new manager."));
await ann.$$eval("#diary-labels button", (b) => b.find((x) => x.textContent === "Health")?.click());
const shown = await ann.$$eval("main .feed > article", (a) => a.filter((x) => !x.hidden).map((x) => x.querySelector(".text")?.textContent.trim()));
check("…and shows them by label", shown.length === 1 && shown[0] === "Ran five miles today.", shown.join("|"));
await ann.goto(`${A}/`);
await ann.waitForFunction(() => document.documentElement.dataset.diary === "open", { timeout: 10_000 }).catch(() => null);
check("Home opens them too", (await text(ann, `#i-${met}`)).includes("Met the new manager."));
await ann.goto(`${A}/posts/${ran}`);
check("an entry has no comments or edit", !(await ann.$("form.say")) && !(await ann.$(`#edit-i-${ran}`)));
const commented = await ann.evaluate(async (id) => {
  const [{ makeRecord }, { savedKey }] = await Promise.all([import("/static/records.js"), import("/static/browserkey.js")]);
  const d = /** @type {HTMLElement} */ (document.querySelector("[data-sign-seen-h]")).dataset;
  const key = await savedKey();
  const made = await makeRecord({ kind: "comment", author: key.person, host: d.signHost, item: id, seen: { n: Number(d.signSeenN), h: d.signSeenH },
    prev: d.signPrev || null }, { text: "Words beside it" }, key);
  const res = await fetch(`/_admin/items/${id}/records`, { method: "POST", redirect: "manual", body: new URLSearchParams({ sent: JSON.stringify(made.sent), back: "/diary" }) });
  return res.status;
}, ran);
check("…and a comment signed for one anyway is refused", commented === 400 && sql(stateA, `SELECT comments FROM items WHERE id = '${ran}'`)[0]?.comments === 0, String(commented));

// Locked again, a passkey opens it; on a device whose passkey has no copy, her recovery code does, and adds one.
await ann.goto(`${A}/diary`);
await Promise.all([ann.waitForNavigation(), ann.click("#lock-go")]);
check("locked on this device, her entries are locked again", (await text(ann, "main .feed")).includes("unlock your diary") && await ann.$eval("#diary-unlock", (d) => !d.hidden));
await Promise.all([ann.waitForNavigation(), ann.click("#unlock-go")]);
await ann.waitForSelector("#diary-open:not([hidden])", { timeout: 15_000 });
check("…and her passkey unlocks it", (await text(ann, "main .feed")).includes("Ran five miles today."));
sql(stateA, "DELETE FROM diary_keys WHERE kind = 'passkey'");
await ann.goto(`${A}/diary`);
await Promise.all([ann.waitForNavigation(), ann.click("#lock-go")]);
await ann.click("#unlock-go");
await ann.waitForSelector("#unlock-code:not([hidden])", { timeout: 15_000 });
check("with no copy for this passkey, it asks for her recovery code", true);
await ann.type("#code", ann.recoveryCode);
await Promise.all([ann.waitForNavigation(), ann.click("#code-go")]);
await ann.waitForSelector("#diary-open:not([hidden])", { timeout: 15_000 });
check("…which unlocks it, and adds a copy for this passkey, for next time", (await text(ann, "main .feed")).includes("Met the new manager.")
  && n(stateA, "diary_keys WHERE kind = 'passkey'") === 1);
// Set up again, as a stale tab or another device might: refused, now that there's something in it.
const again = await ann.evaluate(async (code) => {
  const d = await import("/static/diary.js");
  const data = await (await fetch("/_admin/diary/keys")).json();
  try { await d.setUp(code, data); return "set up"; } catch (e) { return e.message; }
}, ann.recoveryCode);
check("setting the diary up again is refused, so it never has two keys", again.includes("already set up"), again);
// A post for nobody but her, signed as a composer would but not locked: refused.
const plain = await ann.evaluate(async () => {
  const [{ audienceOf, makeRecord }, { savedKey }, { b64url }] = await Promise.all([import("/static/records.js"), import("/static/browserkey.js"), import("/static/signed.js")]);
  const key = await savedKey();
  const salt = b64url(crypto.getRandomValues(new Uint8Array(16)));
  const made = await makeRecord({ kind: "item", author: key.person, host: key.person, audience: { kind: "invited", fp: await audienceOf(salt, []) } },
    { type: "post", text: "Not locked", photos: [] }, key);
  const res = await fetch("/_admin/items", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ sent: made.sent, photos: [], guests: [], salt }) });
  return `${res.status} ${(await res.json().catch(() => ({}))).error ?? ""}`;
});
check("a post for her alone that isn't locked is refused", plain.startsWith("400") && plain.includes("goes in your diary"), plain);

// A new recovery code: the diary is locked with it too, and the old one no longer opens it.
await ann.goto(`${A}/_admin`);
await ann.click("#recovery summary");
await ann.click("button[data-sign=new-code]");
const newCode = await ann.$eval("#new-code-text", (c) => c.textContent);
await Promise.all([ann.waitForNavigation({ timeout: 30_000 }), ann.click("button[data-sign=new-code-kept]")]);
const relocked = sql(stateA, "SELECT credential FROM diary_keys WHERE kind = 'recovery'")[0]?.credential;
const newPublic = await ann.evaluate(async (c) => (await (await import("/static/signed.js")).recoveryKey(c)).publicKey, newCode);
check("a new recovery code locks the diary too", relocked === newPublic, `${relocked} ${newPublic}`);
const opens = await ann.evaluate(async (oldCode, code) => {
  const d = await import("/static/diary.js");
  await d.lock();
  const data = await (await fetch("/_admin/diary/keys")).json();
  const old = await d.unlockWithCode(oldCode, { ...data, credentials: [] }).then(() => "opened", (e) => e.message);
  const now = await d.unlockWithCode(code, { ...data, credentials: [] }).then(() => "opened", (e) => e.message);
  return { old, now };
}, ann.recoveryCode, newCode);
check("…which opens it, and the old one doesn't", opens.now === "opened" && opens.old.includes("isn't the recovery code"), JSON.stringify(opens));
ann.recoveryCode = newCode;
await ann.goto(`${A}/diary`);
await ann.waitForFunction(() => document.documentElement.dataset.diary === "open", { timeout: 10_000 }).catch(() => null);
check("…and her entries open as before", (await text(ann, "main .feed")).includes("Ran five miles today."));

const exported = await ann.evaluate(() => fetch("/_admin/export/rows?table=items").then((r) => r.text()));
check("Download everything has the entries locked, as the site does", exported.includes("sealed") && !exported.includes("five miles") && !exported.includes("new manager"));

check("no script errors", errors.length === 0, errors.join("; "));
await browser.close();
process.exit(results.every(Boolean) ? 0 : 1);
