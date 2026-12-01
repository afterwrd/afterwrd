// A group's Photos and shared albums (PROTOCOL.md 10.16): Ann's site (8787), Bob's (8788), Cat's (8789) and a group's
// Worker (G, 8790). Ann starts a group and lets Bob and Cat in. Bob starts an album and adds 22 photos at once: they
// go as two signed posts (20, then 2), each naming the album, shown in the group as added to it. Cat sees the album,
// its cover and count, and every photo under Photos; she can't rename Bob's album, but Ann (the owner) can. Posts
// naming an album that isn't there, or with no photos, are refused. Deleting the album leaves its photos in their posts.
//   node groupphotos.mjs <zip> <fixtures dir> <A state> <B state> <C state> <G state>
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import puppeteer from "puppeteer-core";
import { letInto, newOwner, siteSql as sql, signedGroupPost, startSignedGroup } from "./helpers.mjs";
const CHROME = process.env.CHROME ?? "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";

const [, , stateA, stateB, stateC, stateG] = process.argv.slice(2);
const A = "http://localhost:8787";
const B = "http://localhost:8788";
const C = "http://localhost:8789";
const G = "http://localhost:8790";
const GROUP_KEY = "local-test-group-key";
const OUT = join(import.meta.dirname, "out", "groupphotos");
const results = [];
const check = (name, ok, extra = "") => { results.push(ok); console.log(`${ok ? "PASS" : "FAIL"}  ${name}${extra ? `  (${extra})` : ""}`); };
const errors = [];
const waitFor = async (test, ms = 15_000) => {
  for (const end = Date.now() + ms; Date.now() < end; await new Promise((r) => setTimeout(r, 300))) if (await test()) return true;
  return false;
};
const text = (page, selector = "main") => page.$eval(selector, (m) => m.innerText).catch(() => "");
const browser = await puppeteer.launch({ executablePath: CHROME, headless: true, args: ["--force-prefers-reduced-motion"] });
const ann = await newOwner(browser, errors, A, "Ann Example");
const bob = await newOwner(browser, errors, B, "Bob Example");
const cat = await newOwner(browser, errors, C, "Cat Example");

const annGroup = await startSignedGroup(ann, { origin: G, setup: GROUP_KEY, name: "Walkers" });
const bobGroup = await letInto(ann, A, annGroup, bob, B, stateB);
const catGroup = await letInto(ann, A, annGroup, cat, C, stateC);
const host = sql(stateB, `SELECT identity FROM groups WHERE id = ${bobGroup}`)[0].identity;
const groupPosts = () => sql(stateG, "SELECT id, content FROM items WHERE type = 'post' ORDER BY created_at").map((r) => ({ id: r.id, ...JSON.parse(r.content) }));

// 22 photos, each different (the composer makes its own copy of each, so the same file twice would be the same photo).
mkdirSync(OUT, { recursive: true });
const shots = await bob.evaluate(async (n) => {
  const made = [];
  for (let i = 0; i < n; i++) {
    const canvas = new OffscreenCanvas(320, 240);
    const c = canvas.getContext("2d");
    c.fillStyle = `hsl(${(i * 360) / n}, 70%, 55%)`;
    c.fillRect(0, 0, 320, 240);
    c.fillStyle = "#fff";
    c.font = "bold 80px sans-serif";
    c.fillText(String(i + 1), 100, 150);
    const bytes = new Uint8Array(await (await canvas.convertToBlob({ type: "image/jpeg", quality: 0.9 })).arrayBuffer());
    made.push(btoa(String.fromCharCode(...bytes)));
  }
  return made;
}, 22);
const files = shots.map((b64, i) => { const f = join(OUT, `shot${i + 1}.jpg`); writeFileSync(f, Buffer.from(b64, "base64")); return f; });

// --- starting an album ---------------------------------------------------------------------------------------------------
await bob.goto(`${B}/groups/${bobGroup}/photos`);
check("the group has a Photos tab, with no albums yet", (await text(bob, "nav.tabs")).includes("Photos") && (await text(bob)).includes("No albums yet"));
await bob.click(".new-album summary");
await bob.type(".new-album input[name=title]", "  Summer   barbecue ");
await Promise.all([bob.waitForNavigation(), bob.click(".new-album button")]);
const album = sql(stateG, "SELECT id, title, author FROM group_albums")[0];
check("Bob starts an album, its name tidied, and lands on it", album?.title === "Summer barbecue" && bob.url().endsWith(`/groups/${bobGroup}/albums/${album.id}`), bob.url());

// --- adding 22 photos: two posts --------------------------------------------------------------------------------------
await (await bob.$("#composer input[type=file]")).uploadFile(...files);
await bob.type("#composer textarea", "What a day.");
await Promise.all([bob.waitForNavigation({ timeout: 120_000 }), bob.click("#composer button.post")]);
const inAlbum = groupPosts().filter((p) => p.album === album.id);
check("22 photos go as two signed posts naming the album: 20, then 2", inAlbum.map((p) => p.photos.length).join() === "20,2", inAlbum.map((p) => p.photos.length).join());
check("…the words with the first", inAlbum[0]?.text === "What a day." && inAlbum[1]?.text === "");
check("…each photo copied to the group", sql(stateG, "SELECT COUNT(*) AS n FROM item_photos")[0].n === 22);
await bob.goto(`${B}/groups/${bobGroup}/albums/${album.id}`);
check("the album shows all 22", (await bob.$$("main .justified .tile")).length === 22 && (await text(bob, ".album-head")).includes("22 photos"));

// --- seen by Cat --------------------------------------------------------------------------------------------------------
await cat.goto(`${C}/groups/${catGroup}`);
const captions = await cat.$$eval("main .feed .in-album", (s) => s.map((x) => x.textContent.trim()));
check("Cat's group page says each was added to the album", captions.includes("added 20 photos to Summer barbecue") && captions.includes("added 2 photos to Summer barbecue"),
  captions.join(" | "));
await cat.goto(`${C}/groups/${catGroup}/photos`);
check("Cat's Photos shows the album, with its count and cover", (await text(cat, ".group-albums")).includes("Summer barbecue")
  && (await text(cat, ".group-albums")).includes("22 photos") && Boolean(await cat.$(".group-albums .album .cover img")));
check("…and All photos, a page of posts at a time", (await text(cat)).includes("All photos") && (await cat.$$("main .justified .tile")).length === 22);
check("…but not how much room photos take (admins only)", !(await text(cat)).includes("Only admins see this"));
const tile = await cat.$eval("main .justified .tile", (a) => a.getAttribute("href"));
await cat.goto(`${C}${tile}`);
check("a photo opens on its post's photo page", (await cat.$("main img")) !== null && cat.url().includes("/photos/"));

// --- who may change it ------------------------------------------------------------------------------------------------
await cat.goto(`${C}/groups/${catGroup}/albums/${album.id}`);
check("Cat has no Rename or Delete on Bob's album", !(await cat.$(".album-tools")));
const refused = await cat.evaluate(async (g, a) => {
  const body = new FormData();
  body.set("title", "Mine now");
  const res = await fetch(`/_groups/${g}/albums/${a}`, { method: "POST", body, redirect: "manual" });
  return { status: res.status, text: await res.text() };
}, catGroup, album.id);
check("…and the group refuses her renaming it", refused.status >= 400 && refused.text.includes("Only whoever started the album")
  && sql(stateG, "SELECT title FROM group_albums")[0].title === "Summer barbecue", `${refused.status}`);
await ann.goto(`${A}/groups/${annGroup}/photos`);
check("Ann, the owner, sees how much room the photos take", (await text(ann)).includes("Only admins see this"));
await ann.goto(`${A}/groups/${annGroup}/albums/${album.id}`);
await ann.click(".edit-album summary");
await ann.$eval(".edit-album input[name=title]", (i) => { i.value = "Barbecue 2026"; });
await Promise.all([ann.waitForNavigation(), ann.click(".edit-album button")]);
check("Ann renames it", sql(stateG, "SELECT title FROM group_albums")[0].title === "Barbecue 2026" && (await text(ann, ".album-head h2")) === "Barbecue 2026");
await cat.goto(`${C}/groups/${catGroup}`);
check("…and Cat's page names it so", (await text(cat, "main .feed")).includes("to Barbecue 2026"));

// --- what's refused -----------------------------------------------------------------------------------------------------
const nowhere = await signedGroupPost(cat, catGroup, host, { type: "post", text: "Lost", album: "AAAAAAAAAAAAAAAA" });
check("a post naming an album that isn't there is refused", nowhere.status >= 400 && /isn't there any more/.test(nowhere.error ?? ""), JSON.stringify(nowhere));
const wordsOnly = await signedGroupPost(cat, catGroup, host, { type: "post", text: "Just words", album: album.id });
check("…and one with no photos", wordsOnly.status >= 400 && /takes photos/.test(wordsOnly.error ?? ""), JSON.stringify(wordsOnly));
await cat.goto(`${C}/groups/${catGroup}`);
check("the group says it takes 20 photos a post, and Cat's composer offers that", (await cat.$eval("#composer", (f) => f.dataset.max)) === "20");

// --- deleting it --------------------------------------------------------------------------------------------------------
await bob.goto(`${B}/groups/${bobGroup}/albums/${album.id}`);
await Promise.all([bob.waitForNavigation(), bob.click(".album-tools form[action$=delete] button")]);
check("Bob deletes his album, and is back on Photos", n(stateG) === 0 && bob.url().endsWith(`/groups/${bobGroup}/photos`), bob.url());
check("…its photos stay in their posts, and in All photos", sql(stateG, "SELECT COUNT(*) AS n FROM item_photos")[0].n === 22 && (await bob.$$("main .justified .tile")).length === 22);
await cat.goto(`${C}/groups/${catGroup}`);
check("…and its posts no longer name it", (await cat.$$("main .feed .in-album")).length === 0 && (await cat.$$("main .feed article .collage")).length === 2);

check("no script errors", errors.length === 0, errors.join("; "));
await browser.close();
process.exit(results.every(Boolean) ? 0 : 1);

function n(state) { return sql(state, "SELECT COUNT(*) AS n FROM group_albums")[0].n; }
