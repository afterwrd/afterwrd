// Labels and the diary (public/static/labels.js; PROTOCOL.md 7.2 `labels`): three people's sites (Ann on 8787, Bob on
// 8788, Cat on 8789) and a group's Worker (G, 8790). Ann labels her posts as she likes; Bob sees the labels and shows
// Ann's posts by one; Ann shows her own by one. In Ann's group, its labels are the group's own: Bob picks one, and a
// label the group doesn't have is refused.
//   node labels.mjs <zip> <fixtures dir> <A state> <B state> <C state> <G state>
import {
  A, B, befriend, C, checks, chooseAudience, count as n, G, GROUP_KEY, launch, letInto, newOwner, openLabels, signedGroupPost, siteSql, startSignedGroup, text, waitFor,
} from "./helpers.mjs";
const { check, finish } = checks();

const [, , stateA, stateB, stateC] = process.argv.slice(2);
const errors = [];
const browser = await launch();
const owner = (site, name) => newOwner(browser, errors, site, name);
const ann = await owner(A, "Ann Example");
const bob = await owner(B, "Bob Example");
const cat = await owner(C, "Cat Example");
await befriend(ann, A, bob, B);
await befriend(ann, A, cat, C);
const annOnBob = siteSql(stateB, "SELECT id FROM connections")[0].id;

/** Posts from Ann's Home with `labels` typed: the new post's id. */
async function post(page, words, labels = "") {
  await page.goto(`${A}/`);
  await page.$eval("#composer textarea", (t) => { t.value = ""; localStorage.clear(); });
  await page.type("#composer textarea", words);
  if (labels) {
    await openLabels(page);
    await page.type("#composer input[name=labels]", labels);
  }
  const before = new Set(siteSql(stateA, "SELECT id FROM items WHERE type = 'post'").map((r) => r.id));
  await Promise.all([page.waitForNavigation({ timeout: 60_000 }), page.click("#composer button.post")]);
  return siteSql(stateA, "SELECT id FROM items WHERE type = 'post'").map((r) => r.id).find((id) => !before.has(id));
}

// --- Ann's own labels ----------------------------------------------------------------------------------------------
const tomatoes = await post(ann, "First tomatoes.", "Garden,  garden , Recipes");
check("Ann labels a post: tidied, each once", JSON.stringify(JSON.parse(siteSql(stateA, `SELECT content FROM items WHERE id = '${tomatoes}'`)[0].content).labels)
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
check("Bob's site keeps her labels", await waitFor(() => JSON.parse(siteSql(stateB, `SELECT content FROM copies WHERE id = '${tomatoes}'`)[0]?.content ?? "{}").labels?.includes("Recipes")));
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
check("Bob posts with one", await waitFor(() => siteSql(stateB, `SELECT content FROM copies WHERE group_id = ${bobGroup}`).some((r) => JSON.parse(r.content).labels?.join() === "Lifts")));
const groupHost = siteSql(stateB, `SELECT identity FROM groups WHERE id = ${bobGroup}`)[0].identity;
const other = await signedGroupPost(bob, bobGroup, groupHost, { type: "post", text: "Off topic", labels: ["Gossip"] });
check("…but a label the group doesn't have is refused", other.status >= 400 && /group's own labels/.test(other.error ?? ""), JSON.stringify(other));
await bob.goto(`${B}/groups/${bobGroup}?label=Lifts`);
check("Bob shows the group's posts labelled Lifts", (await text(bob, "main .feed")).includes("Anyone need a lift") && (await text(bob)).includes("Labelled"));

// --- the diary ------------------------------------------------------------------------------------------------------
await ann.goto(`${A}/diary`);
check("Ann's Diary is behind her picture, set up and open since her site was: locked with her recovery code, and never asking for it",
  Boolean(await ann.$('details.me .menu a[href="/diary"]')) && await ann.waitForSelector("#lock-go:not([hidden])", { timeout: 15_000 }).then(() => true, () => false)
  && await ann.$eval("#diary-setup", (d) => d.hidden) && n(stateA, "diary_keys WHERE kind = 'recovery'") === 1 && n(stateA, "diary_keys WHERE kind = 'passkey'") === 0);
// A site from before that, whose owner never used the diary: it asks for the code, once.
siteSql(stateA, "DELETE FROM diary_keys");
await ann.goto(`${A}/diary`);
check("on a site without one, her Diary asks her to set it up", Boolean(await ann.$('details.me .menu a[href="/diary"]'))
  && await ann.$eval("#diary-setup", (d) => !d.hidden));
await ann.type("#setup-code", "AAAAA-AAAAA-AAAAA-AAAAA-AAAAA");
await ann.click("#setup-go");
await ann.waitForFunction(() => document.getElementById("diary-error")?.textContent, { timeout: 10_000 }).catch(() => null);
check("a recovery code that isn't hers is refused, and nothing's locked with it", (await text(ann, "#diary-error")).includes("isn't your recovery code")
  && n(stateA, "diary_keys") === 0);
await ann.$eval("#setup-code", (i) => { i.value = ""; });
await ann.type("#setup-code", ann.recoveryCode);
await Promise.all([ann.waitForNavigation(), ann.click("#setup-go")]);
await ann.waitForSelector("#lock-go:not([hidden])", { timeout: 15_000 });
check("with hers, the diary's set up: a copy of its key locked with her code, and one with her passkey's own secret",
  n(stateA, "diary_keys WHERE kind = 'recovery'") === 1 && n(stateA, "diary_keys WHERE kind = 'passkey'") === 1);
check("…and its key kept on this device where not even the page can copy it out (L2)",
  (await ann.evaluate(async () => (await (await import("/static/diary.js")).diaryKey())?.extractable)) === false);
/** Waits for `words`, in locked entries, to be showing on `page`. */
const opened = (page, ...words) => page.waitForFunction((w) => w.every((x) => document.querySelector("main")?.textContent.includes(x)), { timeout: 10_000 }, words).catch(() => null);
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
  const before = new Set(siteSql(stateA, "SELECT id FROM items WHERE type = 'post'").map((r) => r.id));
  const went = ann.waitForNavigation({ timeout: 30_000 }).then(() => null, () => "no navigation");
  await ann.click("#composer button.post");
  const trouble = await Promise.race([went, ann.waitForFunction(() => document.querySelector("#composer .error")?.textContent, { timeout: 30_000 })
    .then((h) => h.evaluate(() => document.querySelector("#composer .error").textContent)).catch(() => null)]);
  if (trouble) console.log(`(writing "${words}": ${trouble})`);
  await went;
  return siteSql(stateA, "SELECT id FROM items WHERE type = 'post'").map((r) => r.id).find((id) => !before.has(id));
}
const ran = await write("Ran five miles today.", "Health");
const met = await write("Met the new manager.", "Work");
const stored = siteSql(stateA, `SELECT content FROM items WHERE id = '${ran}'`)[0]?.content ?? "";
check("an entry is kept locked: her site has no words or labels of it", JSON.parse(stored).sealed?.v === 1 && !stored.includes("five miles") && !stored.includes("Health"));
check("…for her alone", n(stateA, `item_guests WHERE item = '${ran}'`) === 0 && (await (async () => {
  const { signCall } = await import("../../src/signed/signedcalls.js");
  const person = siteSql(stateB, "SELECT person FROM own_identity")[0].person;
  const privateKey = await crypto.subtle.importKey("pkcs8", Buffer.from(siteSql(stateB, "SELECT value FROM settings WHERE key = 'hosting_key'")[0].value, "base64url"), { name: "Ed25519" }, false, ["sign"]);
  const url = `${A}/_p/items/${ran}`;
  return (await fetch(url, { headers: await signCall({ method: "GET", url, body: null, person, from: B, privateKey }) })).status;
})()) === 404);
await ann.goto(`${A}/diary`);
await opened(ann, "Ran five miles today.", "Met the new manager.");
check("her Diary opens her entries in place, on this device", (await text(ann, "main .feed")).includes("Ran five miles today.")
  && (await text(ann, "main .feed")).includes("Met the new manager."));
await ann.$$eval("#diary-labels button", (b) => b.find((x) => x.textContent === "Health")?.click());
const shown = await ann.$$eval("main .feed > article", (a) => a.filter((x) => !x.hidden).map((x) => x.querySelector(".text")?.textContent.trim()));
check("…and shows them by label", shown.length === 1 && shown[0] === "Ran five miles today.", shown.join("|"));
await ann.goto(`${A}/`);
await opened(ann, "Met the new manager.");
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
check("…and a comment signed for one anyway is refused", commented === 400 && siteSql(stateA, `SELECT comments FROM items WHERE id = '${ran}'`)[0]?.comments === 0, String(commented));

// Locked again, a passkey opens it; on a device whose passkey has no copy, her recovery code does, and adds one.
await ann.goto(`${A}/diary`);
// (Home, open in another tab with her entries showing.)
const homeTab = await ann.browserContext().newPage();
await homeTab.goto(`${A}/`);
const showing = () => homeTab.evaluate((id) => document.querySelector(`#i-${id}`)?.textContent.includes("Met the new manager.") ?? null, met);
const shownThere = await waitFor(async () => (await showing().catch(() => null)) === true, 10_000);
await ann.bringToFront();
await Promise.all([ann.waitForNavigation(), ann.click("#lock-go")]);
check("locking the diary locks it in her other tabs too", shownThere === true && await waitFor(async () => (await showing().catch(() => null)) === false, 10_000), `${shownThere} ${await showing().catch((e) => e.message)}`);
await homeTab.close();
check("locked on this device, her entries are locked again", (await text(ann, "main .feed")).toLowerCase().includes("unlock your diary") && await ann.$eval("#unlock-go", (d) => !d.hidden));
await Promise.all([ann.waitForNavigation(), ann.click("#unlock-go")]);
await ann.waitForSelector("#lock-go:not([hidden])", { timeout: 15_000 });
check("…and her passkey unlocks it", (await text(ann, "main .feed")).includes("Ran five miles today."));
// With no copy for her passkey (as on a new site, where setup makes none), unlocking with the site's half adds one, and keeps
// the key where no page can copy it.
siteSql(stateA, "DELETE FROM diary_keys WHERE kind = 'passkey'");
await Promise.all([ann.waitForNavigation(), ann.click("#lock-go")]);
await Promise.all([ann.waitForNavigation({ timeout: 15_000 }), ann.click("#unlock-go")]);
await ann.waitForSelector("#lock-go:not([hidden])", { timeout: 15_000 });
check("unlocked that way, a passkey that can give a secret gets a copy, and the key can't be copied out", n(stateA, "diary_keys WHERE kind = 'passkey'") === 1
  && (await ann.evaluate(async () => (await (await import("/static/diary.js")).diaryKey())?.extractable)) === false);

siteSql(stateA, "DELETE FROM diary_keys WHERE kind != 'recovery'");
await ann.goto(`${A}/diary`);
await Promise.all([ann.waitForNavigation(), ann.click("#lock-go")]);
await ann.click("#unlock-go");
await ann.waitForSelector("#unlock-code:not([hidden])", { timeout: 15_000 });
check("with no copy for this passkey, it asks for her recovery code", true);
await ann.type("#code", ann.recoveryCode);
await Promise.all([ann.waitForNavigation(), ann.click("#code-go")]);
await ann.waitForSelector("#lock-go:not([hidden])", { timeout: 15_000 });
check("…which unlocks it, and adds a copy for this passkey, for next time", (await text(ann, "main .feed")).includes("Met the new manager.")
  && n(stateA, "diary_keys WHERE kind = 'passkey'") === 1);
// A passkey that can't give a secret of its own (some phones' and password managers' can't): only the site's half, for the
// passkey's answer, opens what this browser kept locked.
const { cdp, authenticatorId } = ann.authenticator;
const { credentials } = await cdp.send("WebAuthn.getCredentials", { authenticatorId });
await cdp.send("WebAuthn.removeVirtualAuthenticator", { authenticatorId });
const plainOne = await cdp.send("WebAuthn.addVirtualAuthenticator", { options: { protocol: "ctap2", transport: "internal",
  hasResidentKey: true, hasUserVerification: true, isUserVerified: true, automaticPresenceSimulation: true, hasPrf: false } });
for (const credential of credentials) await cdp.send("WebAuthn.addCredential", { authenticatorId: plainOne.authenticatorId, credential });
siteSql(stateA, "DELETE FROM diary_keys WHERE kind != 'recovery'");
await ann.goto(`${A}/diary`);
await Promise.all([ann.waitForNavigation(), ann.click("#lock-go")]);
await ann.click("#unlock-go");
await ann.waitForSelector("#unlock-code:not([hidden])", { timeout: 15_000 });
await ann.type("#code", ann.recoveryCode);
await Promise.all([ann.waitForNavigation(), ann.click("#code-go")]);
await ann.waitForSelector("#lock-go:not([hidden])", { timeout: 15_000 });
check("with a passkey that has no secret of its own, her code opens the diary, with no copy for the passkey", n(stateA, "diary_keys WHERE kind = 'passkey'") === 0
  && n(stateA, "diary_keys WHERE kind = 'device'") === 1, JSON.stringify(siteSql(stateA, "SELECT kind FROM diary_keys")));
for (const time of ["first", "second"]) {
  await Promise.all([ann.waitForNavigation(), ann.click("#lock-go")]);
  const gone = await ann.evaluate(async () => (await import("/static/diary.js")).diaryKey());
  await Promise.all([ann.waitForNavigation({ timeout: 15_000 }).catch(() => null), ann.click("#unlock-go")]);
  await ann.waitForSelector("#lock-go:not([hidden])", { timeout: 15_000 }).catch(() => null);
  check(`…and locked for the ${time} time, that passkey alone unlocks it, without the code`, gone === null && await ann.$eval("#unlock-code", (d) => d.hidden)
    && (await text(ann, "main .feed")).includes("Ran five miles today."));
}
const halves = siteSql(stateA, "SELECT credential, wrapped FROM diary_keys WHERE kind = 'device'");
const asked = await ann.evaluate(async (id) => {
  const post = (path, body) => fetch(`/_admin/diary/device${path}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  const keys = await (await fetch("/_admin/diary/keys")).text();
  const unstarted = await post("/open", { id });
  await post("/start", {});
  const unanswered = await post("/open", { id, response: { id: "made-up", response: {} } });
  return { keys, statuses: [unstarted.status, unanswered.status], said: await unstarted.text() + await unanswered.text() };
}, halves[0].credential);
check("the site's half is never given for her session alone", halves.length === 1 && asked.statuses.join() === "400,400"
  && !(asked.keys + asked.said).includes(halves[0].wrapped), JSON.stringify(asked.statuses));
// Locked, and then written in from Home: the passkey opens it there, as part of posting.
await ann.evaluate(async () => (await import("/static/diary.js")).lock());
await ann.goto(`${A}/`);
await ann.type("#composer textarea", "Written while it was locked.");
await chooseAudience(ann, "me");
await Promise.all([ann.waitForNavigation({ timeout: 20_000 }).catch(() => null), ann.click("#composer button.post")]);
check("choosing Diary on Home while it's locked unlocks it with her passkey, and posts", await waitFor(async () => {
  await ann.goto(`${A}/diary`);
  await opened(ann, "Written while it was locked.");
  return (await text(ann, "main .feed")).includes("Written while it was locked.");
}));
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
// (Locked in another tab just as the change is made: this page still has the diary to lock with the new code. And another
// button pressed meanwhile does nothing: it would show a different code.)
await ann.evaluate(() => {
  const real = window.fetch;
  window.fetch = async (...asked) => {
    const answer = await real(...asked);
    if (String(asked[0]).includes("/keys/change/finish")) {
      new BroadcastChannel("afterwrd-diary").postMessage("locked");
      document.querySelector("button[data-sign=new-code]").click();
      await new Promise((done) => setTimeout(done, 1000));
    }
    return answer;
  };
});
await Promise.all([ann.waitForNavigation({ timeout: 30_000 }), ann.click("button[data-sign=new-code-kept]")]);
const relocked = siteSql(stateA, "SELECT credential FROM diary_keys WHERE kind = 'recovery'")[0]?.credential;
const newPublic = await ann.evaluate(async (c) => (await (await import("/static/signed.js")).recoveryKey(c)).publicKey, newCode);
check("a new recovery code locks the diary too", relocked === newPublic, `${relocked} ${newPublic}`);
// An empty diary's new key, just being kept here as another tab locks the diary: it isn't kept. (With the
// site's answers made up; Ann's own diary is unlocked again after.)
const apart = await ann.browserContext().newPage();
await apart.goto(`${A}/`);
const left = await apart.evaluate(async (code, lockMeanwhile) => {
  document.documentElement.dataset.diary = "locked"; // (so the page isn't asked for again under the test)
  let shelved = 0;
  window.fetch = async (url) => {
    if (String(url).includes("/diary/device")) shelved++;
    return Response.json(String(url).includes("/diary/keys") ? { keys: [{ kind: "recovery" }], entries: 0 } : { ok: true, id: "x" });
  };
  const here = await import("/static/diary.js");
  const other = await import("/static/diary.js?another-tab");
  await here.readyToRelock();
  const real = crypto.subtle.importKey.bind(crypto.subtle);
  let locked = false;
  crypto.subtle.importKey = async (...a) => {
    if (a[3] === true && !locked && lockMeanwhile) { locked = true; await other.lock(); shelved = 0; }
    return real(...a);
  };
  await here.relock(code, "r");
  const lockedCopy = shelved;
  crypto.subtle.importKey = real;
  return { locked, key: Boolean(await here.diaryKey()), lockedCopy };
}, newCode, true);
check("an empty diary locked in another tab as its new key's being kept stays locked", left.locked && !left.key && left.lockedCopy > 0, JSON.stringify(left));
await apart.close();
await ann.goto(`${A}/_admin`);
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
await opened(ann, "Ran five miles today.");
check("…and her entries open as before", (await text(ann, "main .feed")).includes("Ran five miles today."));

const exported = await ann.evaluate(() => fetch("/_admin/export/rows?table=items").then((r) => r.text()));
check("Download everything has the entries locked, as the site does", exported.includes("sealed") && !exported.includes("five miles") && !exported.includes("new manager"));

check("no script errors", errors.length === 0, errors.join("; "));
await finish(browser);
