// Who sees a post (PROTOCOL.md 7.7, src/friends/friendlists.js): three people's sites (Ann on 8787, Bob on 8788, Cat on 8789).
// Ann is friends with Bob and with Cat. She makes a list, "Family", with Bob on it, and posts: for herself only, for
// Family, for Cat picked by hand (saved as a list), and for everyone. Each post reaches exactly those it's for, by any
// route a friend's site can ask (its feed, the post by its id, its photos, comments, notes, mentions), and nobody else
// learns it exists. Taking Bob off Family, with "Also hide earlier posts" ticked, takes him off the Family post too;
// putting him back on doesn't put him back on it.
//   node audiences.mjs <zip> <fixtures dir> <A state> <B state> <C state>
import puppeteer from "puppeteer-core";
import { fileURLToPath } from "node:url";
import { befriend, chooseAudience, count as n, newOwner, settled, setUpDiary, setUpSigning, siteSql as sql } from "./helpers.mjs";
import { signCall } from "../../src/signed/signedcalls.js";
const OUT = process.env.OUT ?? fileURLToPath(new URL("./out/", import.meta.url));
const CHROME = process.env.CHROME ?? "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";

const [, fixtures, stateA, stateB, stateC] = process.argv.slice(2);
const A = "http://localhost:8787";
const B = "http://localhost:8788";
const C = "http://localhost:8789";
const CODE = "local-test-setup-code";
const results = [];
const check = (name, ok, extra = "") => { results.push(ok); console.log(`${ok ? "PASS" : "FAIL"}  ${name}${extra ? `  (${extra})` : ""}`); };
const errors = [];
const waitFor = async (test, ms = 15_000) => {
  for (const end = Date.now() + ms; Date.now() < end; await new Promise((r) => setTimeout(r, 300))) if (await test()) return true;
  return false;
};

const browser = await puppeteer.launch({ executablePath: CHROME, headless: true, args: ["--force-prefers-reduced-motion"] });
const owner = (site, name, options = {}) => newOwner(browser, errors, site, name, options);
const text = (page, selector = "main") => page.$eval(selector, (m) => m.innerText).catch(() => "");
/** Everything in it, as written: a closed <details> too. */
const words = (page, selector) => page.$eval(selector, (m) => m.textContent.replace(/\s+/g, " ")).catch(() => "");


/** Ticks the friends named in the picker inside `scope`. */
async function tick(page, scope, names, on = true) {
  for (const name of names) {
    await page.$$eval(`${scope} .guest-options label`, (labels, who, want) => {
      const box = labels.find((l) => l.textContent.trim() === who)?.querySelector("input");
      if (box && box.checked !== want) box.click();
    }, name, on);
  }
}

/**
 * Posts from Ann's Home: `words`, for `audience` (the composer's choice: friends, me, list:<id> or pick), ticking
 * `pick` and saving them as `save` if given, with `photo` if given. Returns the new post's id.
 */
const clearDraft = (page) => page.$eval("#composer textarea", (t) => { t.value = ""; localStorage.clear(); });
async function postAs(page, words, { audience = "friends", pick = [], save = "", photo = null } = {}) {
  await page.goto(`${A}/`);
  await clearDraft(page);
  await page.type("#composer textarea", words);
  if (photo) await (await page.$("#composer input[type=file]")).uploadFile(photo);
  if (audience !== "friends") await chooseAudience(page, audience);
  if (audience === "pick") {
    await tick(page, "#composer", pick);
    if (save) await page.type("#composer input[name=save]", save);
  }
  const before = new Set(sql(stateA, "SELECT id FROM items WHERE type = 'post'").map((r) => r.id));
  await Promise.all([page.waitForNavigation({ timeout: 60_000 }), page.click("#composer button.post")]);
  return sql(stateA, "SELECT id FROM items WHERE type = 'post'").map((r) => r.id).find((id) => !before.has(id)) ?? null;
}

// Signed calls as a friend's own site would make them (its hosting key), to see what Ann's site gives each.
const personOf = (state) => sql(state, "SELECT person FROM own_identity")[0].person;
const hostingOf = async (state) => crypto.subtle.importKey("pkcs8", Buffer.from(sql(state, "SELECT value FROM settings WHERE key = 'hosting_key'")[0].value, "base64url"),
  { name: "Ed25519" }, false, ["sign"]);
const asSite = async (state, from, to, path, body = null) => {
  const url = to + path;
  const sent = body === null ? null : JSON.stringify(body);
  const headers = await signCall({ method: sent === null ? "GET" : "POST", url, body: sent, person: personOf(state), from, privateKey: await hostingOf(state) });
  const res = await fetch(url, { method: sent === null ? "GET" : "POST", headers: { ...headers, ...(sent !== null && { "Content-Type": "application/json" }) }, body: sent });
  return { status: res.status, data: await res.json().catch(() => ({})) };
};
const asBob = (path, body) => asSite(stateB, B, A, path, body);
const asCat = (path, body) => asSite(stateC, C, A, path, body);
/** Whether a friend's site (`as`) can see post `id` on Ann's: in her feed for them, and by its id. */
const sees = async (as, id) => {
  const feed = await as("/_p/items?since=1"); // (not 0: a first ask is sent no deletions, friendhost.js)
  const one = await as(`/_p/items/${id}`);
  return { inFeed: JSON.stringify(feed.data.items ?? []).includes(id), byId: one.status, gone: (feed.data.gone ?? []).includes(id) };
};

const ann = await owner(A, "Ann Example");
const bob = await owner(B, "Bob Example");
const cat = await owner(C, "Cat Example");
await befriend(ann, A, bob, B);
await befriend(ann, A, cat, C);
check("Ann is friends with Bob and Cat", n(stateA, "connections WHERE approved_at IS NOT NULL") === 2);
const bobId = sql(stateA, `SELECT id FROM connections WHERE origin = '${B}'`)[0].id;
const catId = sql(stateA, `SELECT id FROM connections WHERE origin = '${C}'`)[0].id;

// --- lists -------------------------------------------------------------------------------------------------------------

await ann.goto(`${A}/friend`);
check("Friends has a way to Lists", Boolean(await ann.$('main a[href="/friend/lists"]')));
await ann.goto(`${A}/friend/lists`);
check("Lists says they're private, with none yet", (await text(ann)).includes("Only you see your lists") && (await text(ann)).includes("No lists yet"));
await ann.type("form.list-form input[name=name]", "Family");
await tick(ann, "form.list-form", ["Bob Example"]);
await Promise.all([ann.waitForNavigation(), ann.click("form.list-form button.primary")]);
const familyId = sql(stateA, "SELECT id FROM friend_lists WHERE name = 'Family'")[0]?.id;
check("Ann makes a list, Family, with Bob on it", Boolean(familyId)
  && sql(stateA, `SELECT connection_id FROM friend_list_members WHERE list_id = ${familyId}`).map((r) => r.connection_id).join() === String(bobId));
await ann.screenshot({ path: `${OUT}/audience-lists.png`, fullPage: true });
check("…shown on Lists with who's on it", (await text(ann, ".friend-lists")).includes("Family") && (await text(ann, ".friend-lists")).includes("Bob Example"));
await ann.goto(`${A}/friend/lists`);
await ann.type("form.list-form input[name=name]", "Nobody");
await Promise.all([ann.waitForNavigation(), ann.click("form.list-form button.primary")]);
check("a list needs someone on it", (await text(ann, "body")).includes("Tick at least one friend") && n(stateA, "friend_lists") === 1);

// --- the composer --------------------------------------------------------------------------------------------------------

await ann.goto(`${A}/`);
const offered = await ann.$$eval("#composer .audience-menu button[data-value]", (o) => o.map((x) => [x.dataset.value, x.querySelector(".name").textContent.trim(), x.getAttribute("aria-checked") === "true"]));
check("the composer offers Friends (chosen to start with), Diary, Family and Choose friends",
  JSON.stringify(offered) === JSON.stringify([["friends", "Friends", true], ["me", "Diary", false], [`list:${familyId}`, "Family", false], ["pick", "Choose friends…", false]]),
  JSON.stringify(offered));
check("…in the site's own menu, not the browser's", !(await ann.$("#composer select")) && (await ann.$eval("#composer input[name=audience]", (i) => i.value)) === "friends");
await chooseAudience(ann, "me");
const shown = await ann.$eval("#composer .audience-menu", (d) => [d.querySelector("summary").textContent.trim(), d.open]);
check("…and choosing Diary says so on its button", shown[0] === "Diary" && !shown[1]
  && (await ann.$eval("#composer input[name=audience]", (i) => i.value)) === "me", JSON.stringify(shown));
await ann.goto(`${A}/`);
check("…with the friends to pick hidden until asked for", await ann.$eval("#composer .guest-picker", (f) => f.hidden));
await chooseAudience(ann, "pick");
check("…and shown when they are", await ann.$eval("#composer .guest-picker", (f) => !f.hidden));
await ann.screenshot({ path: `${OUT}/audience-composer.png` });
await ann.setViewport({ width: 390, height: 844 });
check("…fitting a phone, with no sideways scroll", await ann.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth));
await ann.screenshot({ path: `${OUT}/audience-composer-phone.png` });
await ann.setViewport({ width: 1280, height: 800 });

// Mentions offer only those it's for.
const mentionable = async (audience) => {
  await ann.goto(`${A}/`);
  if (audience !== "friends") await chooseAudience(ann, audience);
  await clearDraft(ann);
  await ann.type("#composer textarea", "@");
  await ann.waitForSelector("#mention-list:not([hidden])", { timeout: 3000 }).catch(() => null);
  return ann.$$eval("#mention-list li", (l) => l.map((x) => x.textContent.trim())).catch(() => []);
};
const forFamily = await mentionable(`list:${familyId}`);
check("on a Family post, @ offers only Bob", forFamily.some((t) => t.includes("Bob Example")) && !forFamily.some((t) => t.includes("Cat Example")), forFamily.join());
check("…and on an Only me post, nobody", (await mentionable("me")).length === 0);
const forAll = await mentionable("friends");
check("…and to everyone, both", forAll.some((t) => t.includes("Bob Example")) && forAll.some((t) => t.includes("Cat Example")), forAll.join());

// --- only me -------------------------------------------------------------------------------------------------------------

// (What's for her alone goes in her diary, locked: so it's set up first.)
await setUpDiary(ann, A);
const mine = await postAs(ann, "A note to self.", { audience: "me" });
check("Ann posts something for herself only: signed for an empty list", Boolean(mine)
  && sql(stateA, `SELECT audience, audience_label FROM items WHERE id = '${mine}'`)[0]?.audience === "invited"
  && n(stateA, `item_guests WHERE item = '${mine}'`) === 0);
check("…marked as in her diary on her Home, locked before it was signed", (await text(ann, `#i-${mine} header`)).includes("Diary")
  && !sql(stateA, `SELECT content FROM items WHERE id = '${mine}'`)[0].content.includes("note to self"));
check("…and on the composer, Friends is chosen again", await ann.$eval("#composer input[name=audience]", (s) => s.value === "friends"));
let seen = await sees(asBob, mine);
check("Bob's site can't see it, by the feed or its id", !seen.inFeed && seen.byId === 404, JSON.stringify(seen));
seen = await sees(asCat, mine);
check("…and neither can Cat's", !seen.inFeed && seen.byId === 404, JSON.stringify(seen));

// --- for Family --------------------------------------------------------------------------------------------------------

const family = await postAs(ann, "Family news.", { audience: `list:${familyId}`, photo: `${fixtures}/photo1.jpg` });
const familyPhoto = sql(stateA, `SELECT photo FROM item_photos WHERE post = '${family}'`)[0]?.photo;
check("Ann posts to Family, with a photo: Bob is its one guest", Boolean(family) && Boolean(familyPhoto)
  && sql(stateA, `SELECT connection_id FROM item_guests WHERE item = '${family}'`).map((r) => r.connection_id).join() === String(bobId)
  && sql(stateA, `SELECT audience_label, audience_list FROM items WHERE id = '${family}'`)[0]?.audience_label === "Family");
check("…shown to her as Family · 1 friend", (await text(ann, `#i-${family} header`)).includes("Family · 1 friend"));
check("Bob's site is sent it", await waitFor(() => n(stateB, `copies WHERE id = '${family}'`) === 1));
check("…marked as for some of Ann's friends", JSON.parse(sql(stateB, `SELECT content FROM copies WHERE id = '${family}'`)[0].content).limited === true);
await bob.goto(`${B}/`);
const bobOnAnn = sql(stateB, "SELECT id FROM connections")[0].id;
const bobSays = (await text(bob, `#fi${bobOnAnn}-${family} header`)).replace(/\s+/g, " ");
check("Bob's Home says it's shared with some of Ann's friends, not who", bobSays.includes("Shared with some of Ann Example's friends")
  && !bobSays.includes("Family"), bobSays);
seen = await sees(asBob, family);
check("Bob's site sees it by the feed and its id", seen.inFeed && seen.byId === 200, JSON.stringify(seen));
seen = await sees(asCat, family);
check("Cat's site doesn't, either way", !seen.inFeed && seen.byId === 404, JSON.stringify(seen));
check("…nor its photo", (await asCat(`/_p/items/${familyPhoto}`)).status === 404 && (await asBob(`/_p/items/${familyPhoto}`)).status === 200);
check("…nor can Cat's site check a record on it", (await asCat("/_p/records/check", { points: [{ fp: family, list: family }] })).status !== 200
  || !JSON.stringify((await asCat("/_p/records/check", { points: [{ fp: family, list: family }] })).data).includes("Family news"));
await new Promise((r) => setTimeout(r, 2000));
check("Cat's site was sent nothing about it", n(stateC, `copies WHERE id = '${family}'`) === 0 && n(stateC, "notices") === 0,
  JSON.stringify(sql(stateC, "SELECT kind FROM notices")));

// Its photo is seen only through the post: never in an album a friend's site is shown, nor by its fingerprint
// (security review 2026-11-30 H1).
const photoHash = sql(stateA, `SELECT hash FROM media WHERE item_id = '${familyPhoto}'`)[0]?.hash;
const albums = await asCat("/_p/albums");
const pages = await Promise.all((albums.data.items ?? []).map((a) => asCat(`/_p/albums/${a["afterwrd:key"]}`)));
check("the Family photo isn't in any album Cat's site is shown", Boolean(photoHash) && albums.status === 200
  && !JSON.stringify([albums.data, ...pages.map((p) => p.data)]).includes(photoHash), `${albums.status} ${(albums.data.items ?? []).length} albums`);
check("…nor can Cat's site have it by its fingerprint", (await asCat(`/_p/photos/${photoHash}`)).status !== 200);

// The owner's site refuses a Family post mentioning Cat, signed as the composer would sign it.
const refused = await ann.evaluate(async (bobPerson, catPerson, bobConnection) => {
  const [{ audienceOf, makeRecord }, { savedKey }, { b64url }] = await Promise.all([import("/static/records.js"), import("/static/browserkey.js"), import("/static/signed.js")]);
  const key = await savedKey();
  const salt = b64url(crypto.getRandomValues(new Uint8Array(16)));
  const made = await makeRecord({ kind: "item", author: key.person, host: key.person, mentions: [catPerson], audience: { kind: "invited", fp: await audienceOf(salt, [bobPerson]) } },
    { type: "post", text: "Hello @Cat Example", photos: [], mentions: [{ name: "Cat Example", person: catPerson }] }, key);
  const res = await fetch("/_admin/items", { method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ sent: made.sent, photos: [], guests: [bobConnection], salt }) });
  return { status: res.status, ...(await res.json().catch(() => ({}))) };
}, personOf(stateB), personOf(stateC), bobId);
check("a Family post can't mention Cat", refused.status === 400 && /only mention people who can see/.test(refused.error ?? ""), JSON.stringify(refused));
// …nor be for someone its fingerprint doesn't name.
const wrongList = await ann.evaluate(async (bobPerson, bobConnection, catConnection) => {
  const [{ audienceOf, makeRecord }, { savedKey }, { b64url }] = await Promise.all([import("/static/records.js"), import("/static/browserkey.js"), import("/static/signed.js")]);
  const key = await savedKey();
  const salt = b64url(crypto.getRandomValues(new Uint8Array(16)));
  const made = await makeRecord({ kind: "item", author: key.person, host: key.person, audience: { kind: "invited", fp: await audienceOf(salt, [bobPerson]) } },
    { type: "post", text: "Just Bob", photos: [] }, key);
  const res = await fetch("/_admin/items", { method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ sent: made.sent, photos: [], guests: [bobConnection, catConnection], salt }) });
  return { status: res.status, ...(await res.json().catch(() => ({}))) };
}, personOf(stateB), bobId, catId);
check("…nor go to more people than it was signed for", wrongList.status === 400 && /isn't the one signed/.test(wrongList.error ?? ""), JSON.stringify(wrongList));

// Bob comments; Cat's site still learns nothing.
await bob.goto(`${B}/friend/${bobOnAnn}/posts/${family}`);
await bob.type(".say textarea", "Lovely.");
await Promise.all([settled(bob), bob.click(".say button.primary, .say button:not([type=button])")]);
check("Bob comments on it", await waitFor(() => sql(stateA, `SELECT comments FROM items WHERE id = '${family}'`)[0]?.comments === 1));
check("…and still nothing reaches Cat's site", n(stateC, `copies WHERE id = '${family}'`) === 0 && n(stateC, "notices") === 0);

// The post's page says exactly who.
await ann.goto(`${A}/posts/${family}`);
await ann.$eval("#who", (d) => { d.open = true; });
await ann.screenshot({ path: `${OUT}/audience-post.png` });
check("Ann's page for it says who can see it", (await words(ann, "#who")).includes("You, and Bob Example."));

// --- picked by hand, and saved as a list --------------------------------------------------------------------------------

const club = await postAs(ann, "Book club on Thursday.", { audience: "pick", pick: ["Cat Example"], save: "Book club" });
const clubList = sql(stateA, "SELECT id FROM friend_lists WHERE name = 'Book club'")[0]?.id;
check("Ann picks Cat by hand and saves her as a list, Book club", Boolean(club) && Boolean(clubList)
  && sql(stateA, `SELECT connection_id FROM friend_list_members WHERE list_id = ${clubList}`).map((r) => r.connection_id).join() === String(catId)
  && sql(stateA, `SELECT audience_label, audience_list FROM items WHERE id = '${club}'`)[0]?.audience_list === clubList);
check("Cat's site is sent it, and Bob's isn't", await waitFor(() => n(stateC, `copies WHERE id = '${club}'`) === 1)
  && n(stateB, `copies WHERE id = '${club}'`) === 0 && (await asBob(`/_p/items/${club}`)).status === 404);
await ann.goto(`${A}/`);
await clearDraft(ann);
await ann.type("#composer textarea", "For nobody picked.");
await chooseAudience(ann, "pick");
await ann.click("#composer button.post");
await ann.waitForFunction(() => document.querySelector("#composer .error")?.textContent, { timeout: 5000 }).catch(() => null);
check("Choose friends needs someone ticked", (await text(ann, "#composer .error")).includes("Tick at least one friend"));

// With posts for some friends, Ann can still make an event (security review 2026-11-30: counting events took posts too).
await ann.goto(`${A}/events`);
await ann.$eval("#make", (d) => { d.open = true; });
await ann.$eval("#make input[name=title]", (i) => { i.value = "Picnic"; });
await ann.$eval("#make input[name=start_date]", (i, v) => { i.value = v; }, new Date(Date.now() + 5 * 86400_000).toISOString().slice(0, 10));
await Promise.all([ann.waitForNavigation({ timeout: 30_000 }), ann.click("#make button.primary")]);
check("Ann can still make an event", n(stateA, "items WHERE json_extract(content, '$.type') = 'event'") === 1, ann.url());

// --- written to one friend, from their page ---------------------------------------------------------------------------

await ann.goto(`${A}/friend/${bobId}/posts`);
check("Bob's page has a box for writing to him, saying only he will see it", (await text(ann, "#composer")).includes("Only Bob Example and you will see it")
  && (await ann.$eval("#composer textarea", (t) => t.placeholder)) === "Write to Bob Example");
// On a phone: who'll see it on a line of its own, above Add photos and Poll, which stay in one row (Send under them, on
// the right, as in every composer on a phone).
await ann.setViewport({ width: 360, height: 800 });
const laid = await ann.evaluate(() => {
  const box = (s) => document.querySelector(`#composer ${s}`).getBoundingClientRect();
  const note = box(".to-note"), photos = box(".actions label.chip"), poll = box(".add-poll"), send = box("button.post");
  const middle = (r) => r.top + r.height / 2;
  return { noteAbove: note.bottom <= Math.min(photos.top, poll.top, send.top) + 1,
    oneRow: Math.abs(middle(photos) - middle(poll)) < 4, noteHeight: note.height, fontSize: parseFloat(getComputedStyle(document.querySelector("#composer .to-note")).fontSize) };
});
// (No more than two lines of it: not a word to a line, as it was.)
check("…on a phone, the note on its own line above the buttons, and those in one row", laid.noteAbove && laid.oneRow && laid.noteHeight <= laid.fontSize * 3.5, JSON.stringify(laid));
await ann.screenshot({ path: `${OUT}/write-to-phone.png` });
await ann.setViewport({ width: 1280, height: 800 });
await ann.$eval("#composer textarea", (t) => { t.value = ""; localStorage.clear(); });
await ann.type("#composer textarea", "Happy birthday, Bob!");
await Promise.all([ann.waitForNavigation({ timeout: 60_000 }), ann.click("#composer button.post")]);
const toBob = new URL(ann.url()).pathname.split("/").pop();
check("sending it posts it on Ann's own site, for Bob alone, and opens it", /^[A-Za-z0-9_-]{43}$/.test(toBob)
  && sql(stateA, `SELECT connection_id FROM item_guests WHERE item = '${toBob}'`).map((r) => r.connection_id).join() === String(bobId)
  && sql(stateA, `SELECT audience_label FROM items WHERE id = '${toBob}'`)[0]?.audience_label === "To Bob Example");
check("…labelled for Ann as to Bob", (await text(ann, `#i-${toBob} header`)).includes("To Bob Example"));
check("Bob's site keeps it as written to him", await waitFor(() => JSON.parse(sql(stateB, `SELECT content FROM copies WHERE id = '${toBob}'`)[0]?.content ?? "{}").to === personOf(stateB)));
await bob.goto(`${B}/`);
check("…his Home says Ann wrote to him", (await text(bob, `#fi${sql(stateB, "SELECT id FROM connections")[0].id}-${toBob} header`)).includes("Wrote to you"));
check("…and so do his Notifications, with no phone buzz", n(stateB, "notices WHERE kind = 'wrote'") === 1 && (await bob.goto(`${B}/activity`), (await text(bob)).includes("wrote to you")));
check("Cat's site gets nothing of it", (await asCat(`/_p/items/${toBob}`)).status === 404 && n(stateC, `copies WHERE id = '${toBob}'`) === 0);
const toTwo = await ann.evaluate(async (bobPerson, catPerson, bobConnection, catConnection) => {
  const [{ audienceOf, makeRecord }, { savedKey }, { b64url }] = await Promise.all([import("/static/records.js"), import("/static/browserkey.js"), import("/static/signed.js")]);
  const key = await savedKey();
  const salt = b64url(crypto.getRandomValues(new Uint8Array(16)));
  const made = await makeRecord({ kind: "item", author: key.person, host: key.person, audience: { kind: "invited", fp: await audienceOf(salt, [bobPerson, catPerson]) } },
    { type: "post", text: "To Bob, honest", photos: [], to: bobPerson }, key);
  const res = await fetch("/_admin/items", { method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ sent: made.sent, photos: [], guests: [bobConnection, catConnection], salt }) });
  return { status: res.status, ...(await res.json().catch(() => ({}))) };
}, personOf(stateB), personOf(stateC), bobId, catId);
check("a post said to be to Bob but for others too is refused", toTwo.status === 400 && /for them alone/.test(toTwo.error ?? ""), JSON.stringify(toTwo));

// --- for everyone --------------------------------------------------------------------------------------------------------

const open = await postAs(ann, "Hello, everyone.");
check("a post for Friends has no audience, as before", sql(stateA, `SELECT audience FROM items WHERE id = '${open}'`)[0]?.audience === "friends"
  && !(await text(ann, `#i-${open} header`)).includes("friend"));
check("…and reaches both", await waitFor(() => n(stateB, `copies WHERE id = '${open}'`) === 1 && n(stateC, `copies WHERE id = '${open}'`) === 1));
check("…unmarked for them", JSON.parse(sql(stateC, `SELECT content FROM copies WHERE id = '${open}'`)[0].content).limited !== true);

// --- taking Bob off Family ------------------------------------------------------------------------------------------------

await ann.goto(`${A}/friend/lists/${familyId}`);
await ann.screenshot({ path: `${OUT}/audience-list-edit.png`, fullPage: true });
check("changing Family offers to hide earlier posts too, ticked", await ann.$eval("input[name=earlier]", (b) => b.checked));
await tick(ann, "form.list-form", ["Bob Example"], false);
await tick(ann, "form.list-form", ["Cat Example"]);
await Promise.all([ann.waitForNavigation(), ann.click("form.list-form button.primary")]);
check("Ann takes Bob off Family (and puts Cat on)", sql(stateA, `SELECT connection_id FROM friend_list_members WHERE list_id = ${familyId}`).map((r) => r.connection_id).join() === String(catId));
check("…which takes him off the Family post, too", n(stateA, `item_guests WHERE item = '${family}'`) === 0
  && n(stateA, `item_uninvited WHERE item = '${family}' AND connection_id = ${bobId}`) === 1);
check("…and his site forgets it", await waitFor(() => n(stateB, `copies WHERE id = '${family}'`) === 0));
seen = await sees(asBob, family);
check("…and is told it's gone, and can't read it any more", !seen.inFeed && seen.byId === 404 && seen.gone, JSON.stringify(seen));
seen = await sees(asCat, family);
check("Cat, put on Family since, doesn't see the earlier post", !seen.inFeed && seen.byId === 404 && !seen.gone, JSON.stringify(seen));
await ann.goto(`${A}/posts/${family}`);
check("its page says it's for nobody else now, and that Family has changed", (await words(ann, "#who")).includes("Only you.")
  && (await words(ann, "#who")).includes("Family has changed since you posted"), await words(ann, "#who"));

// Putting Bob back on doesn't put him back on it.
await ann.goto(`${A}/friend/lists/${familyId}`);
await tick(ann, "form.list-form", ["Bob Example"]);
await Promise.all([ann.waitForNavigation(), ann.click("form.list-form button.primary")]);
check("putting Bob back on Family doesn't show him the earlier post", n(stateA, `item_guests WHERE item = '${family}'`) === 0
  && (await asBob(`/_p/items/${family}`)).status === 404);

// Without "Also hide earlier", taking someone off leaves earlier posts as they were.
await ann.goto(`${A}/friend/lists/${clubList}`);
await tick(ann, "form.list-form", ["Bob Example"]);
await Promise.all([ann.waitForNavigation(), ann.click("form.list-form button.primary")]);
await ann.goto(`${A}/friend/lists/${clubList}`);
await tick(ann, "form.list-form", ["Cat Example"], false);
await ann.$eval("input[name=earlier]", (b) => { b.checked = false; });
await Promise.all([ann.waitForNavigation(), ann.click("form.list-form button.primary")]);
check("taking Cat off Book club without hiding earlier posts leaves her on the Book club post", (await asCat(`/_p/items/${club}`)).status === 200
  && n(stateA, `item_guests WHERE item = '${club}' AND connection_id = ${catId}`) === 1);

// --- deleting a list -------------------------------------------------------------------------------------------------------

await ann.goto(`${A}/friend/lists/${clubList}`);
await Promise.all([ann.waitForNavigation(), ann.$eval('form[action$="/delete"]', (f) => f.requestSubmit())]);
check("deleting Book club keeps who its post was for, and its name", n(stateA, "friend_lists WHERE name = 'Book club'") === 0
  && sql(stateA, `SELECT audience_label, audience_list FROM items WHERE id = '${club}'`)[0]?.audience_label === "Book club"
  && sql(stateA, `SELECT audience_list FROM items WHERE id = '${club}'`)[0]?.audience_list === null
  && (await asCat(`/_p/items/${club}`)).status === 200);

// Download everything includes the lists.
const exported = await ann.evaluate(() => Promise.all(["friend_lists", "friend_list_members"].map((t) => fetch(`/_admin/export/rows?table=${t}`).then((r) => r.json()))));
check("Download everything includes Ann's lists", exported[0].rows?.some((r) => r.name === "Family") && exported[1].rows?.length > 0, JSON.stringify(exported).slice(0, 200));

// Removing a friend takes them off every list.
await ann.goto(`${A}/friend/${catId}/posts`);
await ann.$eval('form[action$="/disconnect"]', (f) => f.requestSubmit());
await waitFor(() => n(stateA, `connections WHERE id = ${catId}`) === 0);
check("removing Cat takes her off Family", n(stateA, `friend_list_members WHERE connection_id = ${catId}`) === 0);

check("no script errors", errors.length === 0, errors.join("; "));
await browser.close();
process.exit(results.every(Boolean) ? 0 : 1);
