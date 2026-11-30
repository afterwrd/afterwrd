// Older posts and groups on Home: three people's sites (Ann on 8787, Bob on 8788, Cat on 8789) and a group's Worker
// (G, 8790). Ann, friends with Bob and Cat, writes one post for herself and then 33 for her friends. Bob's page for Ann
// shows her newest 30 and goes back from there, asking her site for the rest (GET /_p/items?before), which never sends
// what isn't for him. Ann's Home is 30 posts across hers, friends' and her groups', then older ones; her Posts page goes
// back too. Bob posts in Ann's group: it's on Ann's Home, saying which group, until she keeps that group off Home.
//   node older.mjs <zip> <fixtures dir> <A state> <B state> <C state> <G state>
import puppeteer from "puppeteer-core";
import { count as n, letInto, siteSql as sql, setUpSigning, signedGroupPost, startSignedGroup } from "./helpers.mjs";
import { signCall } from "../../src/signedcalls.js";
const CHROME = process.env.CHROME ?? "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";

const [, , stateA, stateB, stateC] = process.argv.slice(2);
const A = "http://localhost:8787";
const B = "http://localhost:8788";
const C = "http://localhost:8789";
const G = "http://localhost:8790";
const CODE = "local-test-setup-code";
const GROUP_KEY = "local-test-group-key";
const results = [];
const check = (name, ok, extra = "") => { results.push(ok); console.log(`${ok ? "PASS" : "FAIL"}  ${name}${extra ? `  (${extra})` : ""}`); };
const errors = [];
const waitFor = async (test, ms = 15_000) => {
  for (const end = Date.now() + ms; Date.now() < end; await new Promise((r) => setTimeout(r, 300))) if (await test()) return true;
  return false;
};

const browser = await puppeteer.launch({ executablePath: CHROME, headless: true, args: ["--force-prefers-reduced-motion"] });
async function owner(site, name) {
  const context = await browser.createBrowserContext();
  const page = await context.newPage();
  page.on("pageerror", (e) => errors.push(`${site}: ${e.message}`));
  page.on("console", (m) => { if (/Content Security Policy|'integrity'/.test(m.text())) errors.push(`${site}: ${m.text()}`); });
  page.on("dialog", (d) => { errors.push(`a browser dialog: ${d.message()}`); d.dismiss(); });
  const cdp = await page.createCDPSession();
  await cdp.send("WebAuthn.enable");
  await cdp.send("WebAuthn.addVirtualAuthenticator", { options: { protocol: "ctap2", transport: "internal",
    hasResidentKey: true, hasUserVerification: true, isUserVerified: true, automaticPresenceSimulation: true } });
  await page.goto(`${site}/_auth/setup?code=${CODE}`);
  await page.type("#name", name);
  await Promise.all([page.waitForNavigation(), page.click("#go")]);
  await Promise.all([page.waitForNavigation(), page.click("#go")]);
  await setUpSigning(page);
  return page;
}
async function befriend(inviter, site, friend, friendSite) {
  await inviter.goto(`${site}/_admin/connections`);
  await inviter.click("#make");
  await inviter.waitForSelector("#link:not([hidden])");
  const link = await inviter.$eval("#link-url", (i) => i.value);
  await friend.goto(`${friendSite}/_admin/connections`);
  await friend.type("#paste input[name=link]", link);
  await Promise.all([friend.waitForNavigation(), friend.click("#paste button:not([type=button])")]);
  await Promise.all([friend.waitForNavigation({ timeout: 30_000 }), friend.click("#go")]);
  await inviter.goto(`${site}/`);
  await Promise.all([inviter.waitForNavigation(), inviter.click('.notice.asking button[formaction*="/approve"]')]);
}
/** A post signed in `page`'s browser and sent to its own site, as the composer does: its id. `only`: for the owner alone. */
const post = (page, text, { only = false } = {}) => page.evaluate(async (words, alone) => {
  const [{ audienceOf, makeRecord }, { savedKey }, { b64url }] = await Promise.all([import("/static/records.js"), import("/static/browserkey.js"), import("/static/signed.js")]);
  const key = await savedKey();
  const salt = b64url(crypto.getRandomValues(new Uint8Array(16)));
  const made = await makeRecord({ kind: "item", author: key.person, host: key.person, ...(alone && { audience: { kind: "invited", fp: await audienceOf(salt, []) } }) },
    { type: "post", text: words, photos: [] }, key);
  const res = await fetch("/_admin/items", { method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ sent: made.sent, photos: [], ...(alone && { guests: [], salt }) }) });
  return (await res.json()).id;
}, text, only);
const cards = (page) => page.$$eval("main .stream > article, main .feed > article", (a) => a.map((x) => x.querySelector(".text")?.textContent.trim() ?? ""));
const olderHref = (page) => page.$eval('nav.older a[rel="next"]', (a) => a.getAttribute("href")).catch(() => null);

const personOf = (state) => sql(state, "SELECT person FROM own_identity")[0].person;
const hostingOf = async (state) => crypto.subtle.importKey("pkcs8", Buffer.from(sql(state, "SELECT value FROM settings WHERE key = 'hosting_key'")[0].value, "base64url"),
  { name: "Ed25519" }, false, ["sign"]);
const asCat = async (path) => {
  const headers = await signCall({ method: "GET", url: A + path, body: null, person: personOf(stateC), from: C, privateKey: await hostingOf(stateC) });
  const res = await fetch(A + path, { headers });
  return { status: res.status, data: await res.json().catch(() => ({})) };
};

const ann = await owner(A, "Ann Example");
const bob = await owner(B, "Bob Example");
const cat = await owner(C, "Cat Example");
await befriend(ann, A, bob, B);
await befriend(ann, A, cat, C);
const annOnBob = sql(stateB, "SELECT id FROM connections")[0].id;

// One for herself, then 33 for her friends, a second or so apart (pages are cut by time, to the second).
await ann.goto(`${A}/`);
const mine = await post(ann, "A note to self.", { only: true });
for (let i = 1; i <= 33; i++) {
  await post(ann, `Post ${i}`);
  await new Promise((r) => setTimeout(r, 1100));
}
check("Ann has 34 posts, one for herself", n(stateA, "items WHERE type = 'post'") === 34 && n(stateA, "items WHERE audience = 'invited'") === 1);

// --- a friend's page --------------------------------------------------------------------------------------------------

await bob.goto(`${B}/friend/${annOnBob}/posts`);
let shown = await cards(bob);
check("Bob's page for Ann shows her newest 30", shown.length === 30 && shown[0] === "Post 33" && shown[29] === "Post 4", shown.join("|"));
const next = await olderHref(bob);
check("…with a way to older posts", Boolean(next) && next.includes("before="), String(next));
await bob.goto(`${B}${next}`);
shown = await cards(bob);
check("older ones come from Ann's site: the three left for Bob, not the one for herself", shown.join("|") === "Post 3|Post 2|Post 1", shown.join("|"));
check("…and that's the end", (await bob.$eval("nav.older", (x) => x.textContent)).includes("That's everything") && !(await olderHref(bob)));
check("…kept for a day, so each opens", n(stateB, "copies WHERE kept_until IS NOT NULL") === 3);
const oldId = sql(stateB, "SELECT id FROM copies WHERE kept_until IS NOT NULL LIMIT 1")[0]?.id;
await bob.goto(`${B}/friend/${annOnBob}/posts/${oldId}`);
check("…and one of them opens on its own page", (await bob.$eval("main", (m) => m.innerText)).match(/Post [123]\b/) !== null);

// What Ann's site sends for ?before: never what isn't for the friend asking.
const far = Math.floor(Date.now() / 1000) + 3600;
const first = await asCat(`/_p/items?before=${far}`);
const second = first.data.more ? await asCat(`/_p/items?before=${Math.min(...first.data.items.map((i) => Number(i.taken)))}`) : { data: { items: [] } };
check("Ann's site answers ?before with 20 at a time, saying it understood", first.status === 200 && first.data.before === far && first.data.items.length === 20 && first.data.more === true);
check("…and over both pages, everything for Cat and nothing else", first.data.items.length + second.data.items.length === 33
  && !JSON.stringify([first.data, second.data]).includes(mine), `${first.data.items.length} + ${second.data.items.length}`);

// --- Home and Posts ----------------------------------------------------------------------------------------------------

await ann.goto(`${A}/`);
shown = await cards(ann);
check("Ann's Home shows 30", shown.length === 30 && shown[0] === "Post 33", `${shown.length}: ${shown[0]}`);
const homeNext = await olderHref(ann);
await ann.goto(`${A}${homeNext}`);
shown = await cards(ann);
check("…then the rest, her own note too", shown.join("|") === "Post 3|Post 2|Post 1|A note to self.", shown.join("|"));
check("…with no composer or notices on the older page", !(await ann.$("#composer")) && !(await ann.$(".notice")));
await ann.goto(`${A}/posts?before=${far}`);
check("her Posts page goes back by time too", (await cards(ann)).length === 34);

// --- a group on Home ---------------------------------------------------------------------------------------------------

const annGroup = await startSignedGroup(ann, { origin: G, setup: GROUP_KEY, name: "Walkers" });
const bobGroup = await letInto(ann, A, annGroup, bob, B, stateB);
const made = await signedGroupPost(bob, bobGroup, sql(stateB, `SELECT identity FROM groups WHERE id = ${bobGroup}`)[0].identity, { type: "post", text: "Walk on Sunday?" });
check("Bob posts in Ann's group", made.status === 200 || Boolean(made.id), JSON.stringify(made));
await ann.goto(`${A}/groups/${annGroup}`);
check("Ann's site has it", await waitFor(() => n(stateA, `copies WHERE group_id = ${annGroup}`) >= 1));
// Bob is Ann's friend, so his picture (as his site gave Ann's) shows on what he writes in the group; nobody else's would.
sql(stateA, `UPDATE connections SET avatar_url = '${B}/files/bob-face.jpg', avatar_exp = 4102444800 WHERE origin = '${B}'`);
await ann.goto(`${A}/`);
const groupCard = await ann.$eval(`#gi-${made.id}`, (a) => a.innerText).catch(() => "");
check("it's on Ann's Home, saying which group", groupCard.includes("Walk on Sunday?") && groupCard.includes("in Walkers"), groupCard);
check("…with Bob's picture, since he's Ann's friend", (await ann.$eval(`#gi-${made.id} header img.who`, (i) => i.getAttribute("src")).catch(() => "")) === `${B}/files/bob-face.jpg`);
await ann.goto(`${A}/groups/${annGroup}/members`);
await Promise.all([ann.waitForNavigation(), ann.click("#on-home button")]);
check("Ann keeps the group off Home", sql(stateA, `SELECT off_home FROM groups WHERE id = ${annGroup}`)[0].off_home === 1);
await ann.goto(`${A}/`);
check("…and it's gone from Home", !(await ann.$(`#gi-${made.id}`)));
await ann.goto(`${A}/groups/${annGroup}`);
check("…but not from the group's page", Boolean(await ann.$(`#gi-${made.id}`)));
await ann.goto(`${A}/groups/${annGroup}/members`);
await Promise.all([ann.waitForNavigation(), ann.click("#on-home button")]);
await ann.goto(`${A}/`);
check("…and back on Home when she says", Boolean(await ann.$(`#gi-${made.id}`)));

check("no script errors", errors.length === 0, errors.join("; "));
await browser.close();
process.exit(results.every(Boolean) ? 0 : 1);
