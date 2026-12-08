// Likes (PROTOCOL.md 7.10, src/likes.js): three people's sites (Ann on 8787, Bob on 8788, Cat on 8789) and a group's
// Worker (G, 8790). Ann is friends with Bob and Cat. Bob likes Ann's post and its photo, signed in his browser: the
// heart fills in for him, Ann sees how many and who, and Cat sees no count, by any route. Taking it back works, an
// older like sent again can't undo that, nobody can like as someone else, and a like never goes on a post's list. In
// Ann's group, Cat likes Bob's post: Bob alone hears, not Ann, who runs the group.
//   node likes.mjs <zip> <fixtures dir> <A state> <B state> <C state> <G state>
import puppeteer from "puppeteer-core";
import { fileURLToPath } from "node:url";
import { readFileSync } from "node:fs";
import { befriend, count as n, letInto, newOwner, settled, setUpSigning, signedGroupPost, siteSql as sql, startSignedGroup } from "./helpers.mjs";
import { signCall } from "../../src/signedcalls.js";
const OUT = process.env.OUT ?? fileURLToPath(new URL("./out/", import.meta.url));
const CHROME = process.env.CHROME ?? "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";

const [, fixtures, stateA, stateB, stateC] = process.argv.slice(2);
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
const owner = (site, name, options = {}) => newOwner(browser, errors, site, name, options);
const text = (page, selector = "main") => page.$eval(selector, (m) => m.innerText).catch(() => "");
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
/** A site's owner's live delegation, as their site passes it on with what they sign. */
const delegationOf = (state) => { const d = sql(state, "SELECT bytes, proof FROM delegations ORDER BY created_at DESC LIMIT 1")[0]; return { bytes: d.bytes, proof: JSON.parse(d.proof) }; };
/** A like (or unlike) signed in `page`'s browser, as the heart does, without sending it. */
const signLike = (page, kind, host, item) => page.evaluate(async (k, h, i) => {
  const [{ makeRecord }, { savedKey }] = await Promise.all([import("/static/records.js"), import("/static/browserkey.js")]);
  const key = await savedKey();
  return (await makeRecord({ kind: k, author: key.person, host: h, item: i }, undefined, key)).sent;
}, kind, host, item);
const press = async (page, selector) => {
  await page.waitForSelector(selector, { timeout: 15_000 });
  await Promise.all([settled(page), page.click(selector)]);
};

const ann = await owner(A, "Ann Example");
const bob = await owner(B, "Bob Example");
const cat = await owner(C, "Cat Example");
await befriend(ann, A, bob, B);
await befriend(ann, A, cat, C);
const annOnBob = sql(stateB, "SELECT id FROM connections")[0].id;
const annOnCat = sql(stateC, "SELECT id FROM connections")[0].id;
const [annP, bobP] = [personOf(stateA), personOf(stateB)];

// Ann posts, with a photo.
await ann.goto(`${A}/`);
await ann.type("#composer textarea", "Look at this.");
await (await ann.$("#composer input[type=file]")).uploadFile(`${fixtures}/photo1.jpg`);
await Promise.all([ann.waitForNavigation({ timeout: 60_000 }), ann.click("#composer button.post")]);
const post = sql(stateA, "SELECT id FROM items WHERE type = 'post'")[0].id;
const photo = sql(stateA, `SELECT photo FROM item_photos WHERE post = '${post}'`)[0].photo;
check("Bob's and Cat's sites have Ann's post", await waitFor(() => n(stateB, `copies WHERE id = '${post}'`) === 1 && n(stateC, `copies WHERE id = '${post}'`) === 1));

// --- Bob likes it --------------------------------------------------------------------------------------------------------

await bob.goto(`${B}/`);
const card = `#fi${annOnBob}-${post}`;
check("Bob's Home shows a heart on it, not pressed, with no count", await bob.$eval(`${card} .like-form button`, (b) => b.getAttribute("aria-pressed") === "false"
  && !/\d/.test(b.textContent)).catch(() => false));
await press(bob, `${card} .like-form button`);
check("Bob likes it: signed in his browser, kept on Ann's site apart from its list", await waitFor(() => n(stateA, `likes WHERE item = '${post}' AND person = '${bobP}' AND liked = 1`) === 1)
  && !sql(stateA, `SELECT entries FROM list_pages WHERE list = '${post}'`).some((p) => p.entries.includes('"like"')));
const kept = JSON.parse(sql(stateA, `SELECT sent FROM likes WHERE item = '${post}'`)[0].sent);
check("…as a record of kind like, signed by his browser key", JSON.parse(Buffer.from(kept.record, "base64url").toString()).kind === "like" && typeof kept.sig === "string");
check("…his site remembers it, and his heart is filled in", n(stateB, `liked WHERE item = '${post}'`) === 1
  && (await bob.$eval(`${card} .like-form button`, (b) => b.getAttribute("aria-pressed")).catch(() => "")) === "true");
await (await bob.$(card)).screenshot({ path: `${OUT}/likes-liked.png` });
await ann.goto(`${A}/`);
await ann.$eval(`#i-${post} details.likes-count`, (d) => { d.open = true; }).catch(() => {});
await (await ann.$(`#i-${post}`)).screenshot({ path: `${OUT}/likes-own.png` });
await ann.setViewport({ width: 390, height: 844 });
await (await ann.$(`#i-${post}`)).screenshot({ path: `${OUT}/likes-own-phone.png` });
await ann.setViewport({ width: 1280, height: 800 });
await ann.goto(`${A}/`);
const annSees = await ann.$eval(`#i-${post} details.likes-count`, (d) => d.textContent.replace(/\s+/g, " ")).catch(() => "");
check("Ann sees one like on her post, and who: Bob", annSees.includes("1") && annSees.includes("Bob Example"), annSees);
// A like taken before stamps (from a site on an older release) is kept as it was, and nothing looks at it again: it still counts past the cut-over.
// (These sites need a stamp on anything taken: TEST_STAMPS_FROM is 0.)
check("…his like came with his site's stamp", typeof kept.stamp?.at === "number" && typeof kept.stamp?.sig === "string");
sql(stateA, `UPDATE likes SET sent = json_remove(sent, '$.stamp') WHERE item = '${post}'`);
check("(its stamp is gone, as on a like taken before stamps)", sql(stateA, `SELECT json_extract(sent, '$.stamp') AS s FROM likes WHERE item = '${post}'`)[0].s === null);
await ann.goto(`${A}/`);
await ann.$eval(`#i-${post} details.likes-count`, (d) => { d.open = true; }).catch(() => {});
const annSeesOld = await ann.$eval(`#i-${post} details.likes-count`, (d) => d.textContent.replace(/\s+/g, " ")).catch(() => "");
check("a like kept without a stamp still counts, and names Bob", annSeesOld.includes("1") && annSeesOld.includes("Bob Example"), annSeesOld);

// Cat sees none of it, by any route.
await cat.goto(`${C}/`);
const catCard = `#fi${annOnCat}-${post}`;
check("Cat's Home shows the heart, not pressed, with no count", await cat.$eval(`${catCard} .like-form button`, (b) => b.getAttribute("aria-pressed") === "false").catch(() => false)
  && !(await cat.$(`${catCard} .likes-count`)));
const forCat = await asSite(stateC, C, A, "/_p/items?since=0");
const oneForCat = await asSite(stateC, C, A, `/_p/items/${post}`);
check("…and Ann's site tells Cat's nothing about who likes it", !JSON.stringify([forCat.data, oneForCat.data]).includes(bobP) && !JSON.stringify([forCat.data, oneForCat.data]).includes('"likes"'));

// --- the photo ----------------------------------------------------------------------------------------------------------

await bob.goto(`${B}/friend/${annOnBob}/posts/${post}/photos/1`);
await press(bob, ".like-form button");
check("Bob likes the photo too, from its page", await waitFor(() => n(stateA, `likes WHERE item = '${photo}' AND liked = 1`) === 1));
const media = sql(stateA, `SELECT id FROM media WHERE item_id = '${photo}'`)[0].id;
await ann.goto(`${A}/photos/${media}`);
check("…and Ann's photo page says so, to her", (await text(ann, "details.likes-count")).includes("1"));

// --- taking it back, and what can't be done -----------------------------------------------------------------------------

await bob.goto(`${B}/`);
await press(bob, `${card} .like-form button`);
check("Bob takes his like back: kept as taken back, and Ann's count goes", await waitFor(() => n(stateA, `likes WHERE item = '${post}' AND liked = 0`) === 1)
  && n(stateB, `liked WHERE item = '${post}'`) === 0);
await ann.goto(`${A}/`);
check("…so Ann's post shows no count", !(await ann.$(`#i-${post} details.likes-count`)));
const again = await asSite(stateB, B, A, "/_p/like", { sent: kept, delegation: delegationOf(stateB) });
check("his first like, sent again, can't undo that", again.status === 200 && again.data.liked === false && n(stateA, `likes WHERE item = '${post}' AND liked = 1`) === 0,
  JSON.stringify(again));
const asBob = await signLike(bob, "like", annP, post);
check("nobody can pass on someone else's like", (await asSite(stateC, C, A, "/_p/like", { sent: asBob, delegation: delegationOf(stateB) })).status === 403);
const unstamped = await asSite(stateB, B, A, "/_p/like", { sent: asBob, delegation: delegationOf(stateB) });
check("a new like with no stamp is refused", unstamped.status === 400 && n(stateA, `likes WHERE item = '${post}' AND liked = 1`) === 0, JSON.stringify(unstamped));
check("…or a like for another host", (await asSite(stateB, B, A, "/_p/like", { sent: await signLike(bob, "like", bobP, post), delegation: delegationOf(stateB) })).status === 400);
check("…or put a like on a post's list", (await asSite(stateB, B, A, "/_p/records", { sent: asBob, delegation: delegationOf(stateB) })).status >= 400
  && n(stateA, `likes WHERE item = '${post}' AND liked = 1`) === 0);
const own = await signLike(ann, "like", annP, post);
check("Ann has no heart on her own post", !(await ann.$(`#i-${post} .like-form`)) && Boolean(own));

// --- in a group ----------------------------------------------------------------------------------------------------------

const annGroup = await startSignedGroup(ann, { origin: G, setup: GROUP_KEY, name: "Walkers" });
const bobGroup = await letInto(ann, A, annGroup, bob, B, stateB);
const catGroup = await letInto(ann, A, annGroup, cat, C, stateC);
const groupHost = sql(stateB, `SELECT identity FROM groups WHERE id = ${bobGroup}`)[0].identity;
const made = await signedGroupPost(bob, bobGroup, groupHost, { type: "post", text: "Walk on Sunday?" });
check("Bob posts in Ann's group", Boolean(made.id), JSON.stringify(made));
await ann.goto(`${A}/groups/${annGroup}`);
await waitFor(() => n(stateA, `copies WHERE id = '${made.id}'`) === 1);
const annSaw = sql(stateA, `SELECT changed_at FROM copies WHERE id = '${made.id}'`)[0]?.changed_at;
await cat.goto(`${C}/groups/${catGroup}`);
await press(cat, `#gi-${made.id} .like-form button`);
check("Cat likes it, and her heart fills in", await waitFor(async () => {
  await cat.goto(`${C}/groups/${catGroup}`);
  return (await cat.$eval(`#gi-${made.id} .like-form button`, (b) => b.getAttribute("aria-pressed")).catch(() => "")) === "true";
}));
check("Bob's site hears, and only his", await waitFor(async () => {
  await bob.goto(`${B}/groups/${bobGroup}`);
  return (await text(bob, `#gi-${made.id} details.likes-count`)).includes("1");
}, 30_000) && (await bob.$eval(`#gi-${made.id} details.likes-count`, (d) => d.textContent)).includes("Cat Example"));
await ann.goto(`${A}/groups/${annGroup}`);
check("Ann, who runs the group, sees no count on Bob's post", !(await ann.$(`#gi-${made.id} details.likes-count`))
  && !sql(stateA, `SELECT content FROM copies WHERE id = '${made.id}'`)[0]?.content.includes('"likes"'));
check("…and her site isn't even sent it again: a like isn't a change for her", sql(stateA, `SELECT changed_at FROM copies WHERE id = '${made.id}'`)[0]?.changed_at === annSaw);

// Which release a friend's site runs (friendversions.js): asked in a signed call, told only to a friend, and asked by the owner from Update.
{
  const mine = JSON.parse(readFileSync(new URL("../../package.json", import.meta.url), "utf8")).version;
  const asked = await asSite(stateB, B, A, "/_p/version", { type: "Version" });
  check("a friend's site asking which release this one runs is told", asked.status === 200 && asked.data.version === mine, JSON.stringify(asked));
  check("…a question that isn't that one is refused", (await asSite(stateB, B, A, "/_p/version", { type: "Other" })).status === 400);
  check("…a site that isn't a friend of this one is told nothing", (await asSite(stateC, C, B, "/_p/version", { type: "Version" })).status === 401);
  check("…and neither is a call that isn't signed", (await fetch(`${A}/_p/version`, { method: "POST", body: JSON.stringify({ type: "Version" }) })).status === 401);
  await ann.goto(`${A}/_admin/update`);
  const before = await text(ann, "#versions");
  check("Ann's Update page lists her friends before she has asked", before.includes("Bob Example: not asked yet") && before.includes("Cat Example: not asked yet"), before);
  await press(ann, "#versions button");
  const listed = await text(ann, "#versions");
  check("…and 'Ask them now' says which release each friend's site runs", listed.includes(`Bob Example: afterwrd ${mine}`) && listed.includes(`Cat Example: afterwrd ${mine}`), listed);
  const keptVersions = JSON.parse(sql(stateA, "SELECT value FROM settings WHERE key = 'friend_versions'")[0].value);
  check("…kept, so it's there next time without asking", Object.values(keptVersions).length === 2 && Object.values(keptVersions).every((v) => v.state === "ok" && v.version === mine));
  // A friend's site from before the question answers an unknown /_p/ route with a JSON "Not found." and a 404 (here, an address on Bob's site that has no such route).
  sql(stateA, `UPDATE connections SET origin = '${B}/_p/nothing' WHERE origin = '${C}'`);
  await press(ann, "#versions button");
  const older = await text(ann, "#versions");
  sql(stateA, `UPDATE connections SET origin = '${C}' WHERE origin = '${B}/_p/nothing'`);
  check("a friend's site that doesn't know the question is shown as older", older.includes("Cat Example: an older afterwrd") && older.includes(`Bob Example: afterwrd ${mine}`), older);
}

// Removing a friend forgets their likes.
await ann.goto(`${A}/friend/${sql(stateA, `SELECT id FROM connections WHERE origin = '${B}'`)[0].id}/posts`);
await ann.$eval('form[action$="/disconnect"]', (f) => f.requestSubmit());
check("removing Bob forgets his likes on Ann's posts", await waitFor(() => n(stateA, `likes WHERE person = '${bobP}'`) === 0));

check("no script errors", errors.length === 0, errors.join("; "));
await browser.close();
process.exit(results.every(Boolean) ? 0 : 1);
