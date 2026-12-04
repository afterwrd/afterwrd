// A hostile friend's site and a hostile group's site (security review, 2 Dec 2026). Ann's site (8787) is friends with
// Bob's and in a group Bob runs. Bob's site and the group's really run on 8798 and 8800, behind a proxy here on 8788 and
// 8790, the addresses everyone knows them by. While the proxy's hostile, everything either of them answers Ann's site
// is twisted on the way: in each round, every field of one name in eight, wherever it is in the answer, is given
// markup, attribute breakouts, javascript: addresses, styles pointing elsewhere or text in place of a number. What's
// signed (their posts, comments and lists) fails its checks if it's touched, so what gets through is everything a site
// says unsigned about what it sends: where a list is up to, names, albums, counts, links and the rest (2.6.0's bug was one).
//
// Ann's browser then reads every page it can reach from Home, her friends, groups and events, following links as she
// would, and each must show nothing of theirs as markup: no element or attribute they made, no javascript: address, no
// style pointing elsewhere, nothing loaded from a site that isn't theirs or hers, and no page failing outright. And
// some of what they sent must have shown, as text, or this proves nothing.
//   node hostile.mjs <fixtures dir> <A state> <B state> <G state>
import http from "node:http";
import puppeteer from "puppeteer-core";
import { befriend, count as n, letInto, newOwner, settled, signedGroupPost, siteCall, siteSql as sql, startSignedGroup } from "./helpers.mjs";
const CHROME = process.env.CHROME ?? "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";

const [fixtures, stateA, stateB, stateG] = process.argv.slice(2);
const A = "http://localhost:8787";
const B = "http://localhost:8788"; // the proxy, in front of Bob's site on 8798
const G = "http://localhost:8790"; // …and of the group's on 8800
const GROUP_KEY = "local-test-group-key";
const ROUNDS = 16; // each field name's bucket (8) once with markup, once with addresses and styles
const BUCKETS = 8;
const PAGES = 40; // most pages read in a round
let failed = 0;
const check = (name, ok, extra = "") => { if (!ok) failed++; console.log(`${ok ? "PASS" : "FAIL"}  ${name}${extra ? `  (${extra})` : ""}`); };
const errors = [];

// --- the proxy ------------------------------------------------------------------------------------------------------------

const hostile = { on: false, round: 0, twisted: 0, old: false, earlier: null, word: null };
// A group's site from before 2.6.0 (`old`), as a member's newer site finds it: albums and pinning aren't there yet.
const OLD_GROUP_LACKS = /^\/_group\/(albums|admin\/pin)(\/|\?|$)/;
const MARK = `" data-pwned="1" '><i data-pwned>pwned</i>`;
// Kept as they are, so an answer is still read as what it is and something of it gets as far as a page.
const KEEP = new Set(["type", "@context"]);
const bucketOf = (key) => [...key].reduce((h, c) => (Math.imul(h, 31) + c.charCodeAt(0)) >>> 0, 7) % BUCKETS;

/** What a hostile site says in place of `value`, in round `round`. */
function twist(value, round) {
  hostile.twisted++;
  if (round < BUCKETS) return typeof value === "number" ? `${value}${MARK}` : `${value}${MARK}`;
  if (typeof value === "number") return value;
  if (/^https?:\/\//.test(value)) return round % 2 ? `javascript:alert(1)//${value}` : `${value}');background:url(https://evil.example/pwned`;
  return MARK;
}

function twistAll(data, round, here = false) {
  if (Array.isArray(data)) return data.map((v) => twistAll(v, round, here));
  if (data && typeof data === "object") {
    return Object.fromEntries(Object.entries(data).map(([k, v]) => [k, KEEP.has(k) ? v : twistAll(v, round, bucketOf(k) === round % BUCKETS)]));
  }
  return here && (typeof data === "string" || typeof data === "number") ? twist(data, round) : data;
}

/** A proxy on `listen` for the site on `target`: as it is, except what it answers Ann's site while hostile. */
function proxy(listen, target) {
  const server = http.createServer((req, res) => {
    const body = [];
    req.on("data", (c) => body.push(c));
    req.on("end", () => {
      if (hostile.old && listen === 8790 && OLD_GROUP_LACKS.test(req.url ?? "")) {
        res.writeHead(404, { "content-type": "application/json" });
        res.end(JSON.stringify({ error: "Not found." }));
        return;
      }
      // (`earlier`: only the group's posts, each given those earlier versions, unsigned, and an edit time.)
      const adding = hostile.earlier && listen === 8790 && (req.url ?? "").startsWith("/_p/items");
      // (`word`: what the group says of itself, added to it wherever it says it.)
      const saying = hostile.word && listen === 8790;
      const twisting = (hostile.on || adding || saying) && req.headers["afterwrd-from"] === A;
      const headers = { ...req.headers };
      if (twisting) delete headers["accept-encoding"];
      const out = http.request({ host: "127.0.0.1", port: target, method: req.method, path: req.url, headers }, (up) => {
        if (!twisting || !String(up.headers["content-type"] ?? "").includes("json")) {
          res.writeHead(up.statusCode ?? 502, up.headers);
          up.pipe(res);
          return;
        }
        const got = [];
        up.on("data", (c) => got.push(c));
        up.on("end", () => {
          let text = Buffer.concat(got).toString("utf8");
          try {
            const data = JSON.parse(text);
            text = JSON.stringify(adding ? { ...data, items: data.items?.map((i) => ({ ...i, edited_at: 1, earlier: hostile.earlier })) }
              : saying ? (data?.context?.type === "Group" ? { ...data, context: { ...data.context, ...hostile.word } } : data)
              : twistAll(data, hostile.round));
          } catch {}
          const h = { ...up.headers };
          delete h["content-length"]; delete h["content-encoding"]; delete h["transfer-encoding"];
          res.writeHead(up.statusCode ?? 502, { ...h, "content-length": Buffer.byteLength(text) });
          res.end(text);
        });
      });
      out.on("error", () => { if (!res.headersSent) res.writeHead(502); res.end(); });
      out.end(Buffer.concat(body));
    });
  });
  return new Promise((resolve) => server.listen(listen, "127.0.0.1", () => resolve(server)));
}
const proxies = [await proxy(8788, 8798), await proxy(8790, 8800)];

// --- Bob's posts, and the group's ---------------------------------------------------------------------------------------

const browser = await puppeteer.launch({ executablePath: CHROME, headless: true, args: ["--force-prefers-reduced-motion"] });
const ann = await newOwner(browser, errors, A, "Ann Example");
const bob = await newOwner(browser, errors, B, "Bob Example");
await befriend(bob, B, ann, A);

// Bob's own posts: one with a photo, which Ann comments on, and one with a poll.
await bob.goto(`${B}/`);
await bob.type("#composer textarea", "A walk by the river, @Ann Example.");
await (await bob.$("#composer input[type=file]")).uploadFile(`${fixtures}/photo1.jpg`);
await Promise.all([bob.waitForNavigation({ timeout: 60_000 }), bob.click("#composer button.post")]);
await bob.type("#composer textarea", "Where next?");
await bob.click("#composer .add-poll");
const boxes = await bob.$$("#composer .poll-options input");
await boxes[0].type("Hills");
await boxes[1].type("Coast");
await Promise.all([bob.waitForNavigation({ timeout: 60_000 }), bob.click("#composer button.post")]);
await ann.goto(`${A}/`);
const card = "article.from-friend";
if (!(await ann.$(`${card} details.comments[open]`))) await ann.click(`${card} details.comments summary`);
await ann.waitForSelector(`${card} .say textarea`, { timeout: 15_000 });
await ann.type(`${card} .say textarea`, "Lovely.");
await Promise.all([settled(ann), ann.click(`${card} .say button`)]);

// Bob's group: Ann in it, an album with a photo, Ann's post pinned.
const bobGroup = await startSignedGroup(bob, { origin: G, setup: GROUP_KEY, name: "Walkers", about: "Walks, mostly." });
const annGroup = await letInto(bob, B, bobGroup, ann, A, stateA);
const bobOnA = sql(stateA, "SELECT id FROM connections")[0].id;
const groupHost = sql(stateA, `SELECT identity FROM groups WHERE id = ${annGroup}`)[0].identity;
const annPost = await signedGroupPost(ann, annGroup, groupHost, { type: "post", text: "Who's up for Sunday?" });
check("Ann posts in the group", annPost.status < 400, JSON.stringify(annPost));
await bob.goto(`${B}/groups/${bobGroup}/photos`);
await bob.click(".new-album summary");
await bob.type(".new-album input[name=title]", "Summer");
await Promise.all([bob.waitForNavigation(), bob.click(".new-album button")]);
await (await bob.$("#composer input[type=file]")).uploadFile(`${fixtures}/photo1.jpg`);
await bob.type("#composer textarea", "From the top.");
await Promise.all([bob.waitForNavigation({ timeout: 120_000 }), bob.click("#composer button.post")]);
await bob.goto(`${B}/groups/${bobGroup}`);
// Pinned (from the post's menu): pinned posts are read one at a time, a way of their own (groupcopies.js pinnedPosts).
await Promise.all([settled(bob), bob.$eval("form[action$='/pin']", (f) => f.requestSubmit())]);
// More than a page of each, so Ann's site reads older ones straight from their sites, without keeping them (friendcopies.js
// readOlder, groupcopies.js readOlder): a way of their own, where 2.6.0's bug was. Pages are cut by time, to the second.
const bobPosts = (text) => bob.evaluate(async (words) => {
  const [{ makeRecord }, { savedKey }] = await Promise.all([import("/static/records.js"), import("/static/browserkey.js")]);
  const key = await savedKey();
  const made = await makeRecord({ kind: "item", author: key.person, host: key.person }, { type: "post", text: words, photos: [] }, key);
  const res = await fetch("/_admin/items", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ sent: made.sent, photos: [] }) });
  return res.status;
}, text);
const bobHost = sql(stateB, `SELECT identity FROM groups WHERE id = ${bobGroup}`)[0].identity;
await bob.goto(`${B}/`);
for (let i = 1; i <= 33; i++) {
  await bobPosts(`Bob's post ${i}`);
  await signedGroupPost(bob, bobGroup, bobHost, { type: "post", text: `Group post ${i}` });
  await new Promise((r) => setTimeout(r, 1100));
}
check("Bob's site and the group's have more than a page each to say", sql(stateB, "SELECT COUNT(*) AS n FROM items WHERE type = 'post'")[0].n >= 35);

// --- Ann reads everything, with both sites hostile ------------------------------------------------------------------------

/** Every link worth following from the page open now: Ann's own pages about friends, groups, posts and events. */
const linksOn = (page) => page.$$eval("a[href]", (as) => as.map((a) => a.href)).then((hrefs) => [...new Set(hrefs.map((h) => {
  const u = new URL(h);
  return u.origin === "http://localhost:8787" ? u.pathname + u.search : null;
}).filter((p) => p && /^\/(friend|groups|posts|people|events|notifications)(\/|$|\?)/.test(p) && !/\.ics(\?|$)|\/(edit|delete|leave)\b/.test(p)))]);

/** What a page shows of the hostile sites' words: anything as markup (`bad`), and how much as text (`landed`). */
const inspect = (page) => page.evaluate((sites) => {
  const bad = [];
  for (const el of document.querySelectorAll("[data-pwned]")) bad.push(`made by another site: ${el.outerHTML.slice(0, 160)}`);
  for (const el of document.querySelectorAll("[href], [src], [action], [formaction], [poster]")) {
    for (const name of ["href", "src", "action", "formaction", "poster"]) {
      const v = el.getAttribute(name);
      if (v && /^\s*javascript:/i.test(v)) bad.push(`${name}="${v.slice(0, 100)}"`);
    }
  }
  for (const el of document.querySelectorAll("[style]")) if (/evil\.example|pwned/i.test(el.getAttribute("style"))) bad.push(`style="${el.getAttribute("style").slice(0, 100)}"`);
  for (const el of document.querySelectorAll("img[src], source[src], video[src], audio[src], iframe[src], script[src], link[href]")) {
    const v = el.getAttribute(el.hasAttribute("src") ? "src" : "href");
    const u = new URL(v, location.href);
    if (!["data:", "blob:"].includes(u.protocol) && !sites.includes(u.origin)) bad.push(`loads ${u.href.slice(0, 100)}`);
  }
  return { bad, landed: (document.body.innerText.match(/data-pwned/g) ?? []).length };
}, [A, B, G]);

/** A page's kind: its address with ids and times taken out, so a round reads a few of each kind, not 30 posts. */
const kindOf = (path) => path.replace(/\/[A-Za-z0-9_-]{16,}|\/\d+/g, "/:id").replace(/=[^&]*/g, "=");
const KIND_MOST = 3;

const problems = [];
const failing = [];
let landed = 0;
let pages = 0;
const olderRead = new Set(); // pages of older posts read, of a friend's and a group's
for (let round = 0; round < ROUNDS; round++) {
  // Everything read afresh from their sites this round: nothing kept from the last.
  sql(stateA, "DELETE FROM copies");
  sql(stateA, "UPDATE connections SET items_checked_at = 0, items_since = 0, links_asked_at = 0, avatar_asked_at = 0");
  sql(stateA, "UPDATE groups SET items_checked_at = 0, items_since = 0, links_asked_at = 0");
  Object.assign(hostile, { on: true, round });
  const seen = new Set();
  const kinds = new Map();
  // (Older pages too: with nothing kept, Ann's site has only a group's newest page at first, so no link to older ones yet.)
  const later = Math.floor(Date.now() / 1000) + 3600;
  const queue = ["/", "/friend", "/groups", `/groups/${annGroup}`, `/groups/${annGroup}?before=${later}`, `/friend/${bobOnA}/posts?before=${later}`,
    `/groups/${annGroup}/photos`, `/groups/${annGroup}/members`, "/events"];
  while (queue.length && seen.size < PAGES) {
    const path = queue.shift();
    if (seen.has(path) || (kinds.get(kindOf(path)) ?? 0) >= KIND_MOST) continue;
    seen.add(path);
    kinds.set(kindOf(path), (kinds.get(kindOf(path)) ?? 0) + 1);
    const response = await ann.goto(`${A}${path}`, { waitUntil: "load", timeout: 60_000 }).catch((e) => ({ status: () => `error ${e.message}` }));
    const status = response?.status();
    if (typeof status !== "number" || status >= 500) failing.push(`round ${round}: ${path} ${status}`);
    const { bad, landed: n } = await inspect(ann);
    landed += n;
    for (const b of bad) problems.push(`round ${round}: ${path}: ${b}`);
    // Older pages first: they're read from their sites as they're asked for.
    for (const next of await linksOn(ann)) if (!seen.has(next)) (next.includes("before=") ? queue.unshift(next) : queue.push(next));
  }
  pages += seen.size;
  for (const path of seen) if (path.includes("before=")) olderRead.add(path.split("?")[0]);
  hostile.on = false;
}

console.log(`  read ${pages} pages in ${ROUNDS} rounds; ${hostile.twisted} values twisted; shown as text ${landed} times`);
check(`nothing another site said became markup, an address to run or a style, on ${pages} pages in ${ROUNDS} rounds`,
  problems.length === 0, problems.slice(0, 8).join(" | "));
check("no page failed outright on what they said", failing.length === 0, failing.slice(0, 8).join(" | "));
check("older posts were read from both, as Ann would", [...olderRead].some((p) => p.startsWith("/friend/")) && [...olderRead].some((p) => p.startsWith("/groups/")),
  [...olderRead].join(", "));
check(`what they said did reach the pages, as text (${landed} times; ${hostile.twisted} values twisted)`, landed > 20 && hostile.twisted > 200);

// Once they're themselves again, Ann's pages come back.
sql(stateA, "DELETE FROM copies");
sql(stateA, "UPDATE connections SET items_checked_at = 0, items_since = 0, links_asked_at = 0, avatar_asked_at = 0");
sql(stateA, "UPDATE groups SET items_checked_at = 0, items_since = 0, links_asked_at = 0");
await ann.goto(`${A}/groups/${annGroup}`);
check("…and once they're honest again, Ann's group page shows its posts", (await ann.$eval("main", (m) => m.innerText).catch(() => "")).includes("Who's up for Sunday?"));

// A group's site saying a real member's post had other words before, which its writer never signed: its older posts page shows
// the post as its signed records make it, with no earlier versions but those (none here); and earlier versions that
// aren't words and times don't stop the page.
const olderPage = `/groups/${annGroup}?before=${Math.floor(Date.now() / 1000) + 3600}`;
hostile.earlier = [{ text: "Words its writer never wrote", replaced_at: 1 }];
const forged = await ann.goto(`${A}${olderPage}`);
const forgedText = await ann.$eval("main", (m) => m.textContent).catch(() => "");
check("a group's older posts show no earlier versions its site made up", forged?.status() === 200 && forgedText.includes("Who's up for Sunday?")
  && !forgedText.includes("Words its writer never wrote"), forgedText.slice(0, 300));
hostile.earlier = [{ text: { not: "words" }, replaced_at: "never" }, ["x"]];
const broken = await ann.goto(`${A}${olderPage}`);
check("…and earlier versions that aren't words don't stop the page", broken?.status() === 200
  && (await ann.$eval("main", (m) => m.textContent).catch(() => "")).includes("Who's up for Sunday?"), String(broken?.status()));
hostile.earlier = null;

// A group's site saying, unsigned, that it's closed, and that Ann (a member) is one of its admins: her site neither
// takes it as closed (nor stops reading it, nor deletes its posts), nor tells her what's raised with its admins.
hostile.word = { "afterwrd:closedAt": "1970-01-02T00:00:00Z", "afterwrd:close": "C".repeat(43), "afterwrd:role": "admin" };
sql(stateA, "UPDATE groups SET items_checked_at = 0, links_asked_at = 0");
await ann.goto(`${A}/groups/${annGroup}/members`);
await ann.goto(`${A}/`);
const said = await (async () => { for (let i = 0; i < 30; i++) { const r = sql(stateA, `SELECT role, members_checked_at FROM groups WHERE id = ${annGroup}`)[0];
  if (r.role === "admin" && r.members_checked_at) return true; await new Promise((ok) => setTimeout(ok, 500)); } return false; })();
check("a group's word that it's closed isn't taken: only its owner's signed close", said
  && sql(stateA, `SELECT closed_at FROM groups WHERE id = ${annGroup}`)[0].closed_at === null && n(stateA, `copies WHERE group_id = ${annGroup}`) > 0,
  JSON.stringify(sql(stateA, `SELECT role, closed_at, members_checked_at FROM groups WHERE id = ${annGroup}`)[0]));
await ann.goto(`${A}/groups/${annGroup}`);
const pageNow = await ann.$eval("main", (m) => m.textContent).catch(() => "");
check("…and its page doesn't say it's closed", pageNow.includes("Who's up for Sunday?") && !/· closed|has closed/.test(pageNow), pageNow.slice(0, 200));
const report = await siteCall(stateG, G, `${A}/_p/notes`, { v: 2, kind: "report", id: "r".repeat(20), illegal: true });
check("a group that only says Ann's an admin can't have her told of things raised with its admins", report.status === 202
  && n(stateA, "notices WHERE kind = 'report'") === 0, String(report.status));
hostile.word = null;

// A group's site on an older afterwrd, before albums and pins: its Photos still shows its photos, with why there are
// no albums, rather than an error; pinning there says it needs updating.
hostile.old = true;
await ann.goto(`${A}/groups/${annGroup}/photos`);
const oldPhotos = await ann.$eval("main", (m) => m.innerText).catch(() => "");
check("a group's site from before albums: Photos says it hasn't been updated, and who can", oldPhotos.includes("hasn't been updated to the newest afterwrd yet, so it has no albums")
  && oldPhotos.includes("Bob Example can update it"), oldPhotos.slice(0, 300));
check("…still shows its photos, without the error or starting an album", (await ann.$$(".justified .tile")).length > 0 && !oldPhotos.includes("Couldn't load")
  && !(await ann.$(".new-album")));
// (From a post's menu, as pinned.mjs does: a refusal is said under it, ui/inplace.js.)
await bob.goto(`${B}/groups/${bobGroup}`);
const pinOn = await bob.$eval("form[action$='/pin']", (f) => f.closest("article").id);
await bob.click(`[id="${pinOn}"] details.more summary`);
await Promise.all([bob.waitForSelector(`[id="${pinOn}"] .form-error`, { timeout: 30_000 }), bob.click(`[id="${pinOn}"] form[action$='/pin'] button`)]);
const pinSaid = await bob.$eval(`[id="${pinOn}"] .form-error`, (e) => e.textContent).catch(() => "");
check("…and pinning there says it needs updating, not \"Not found.\"", pinSaid.includes("hasn't been updated to the newest afterwrd yet, so it can't do that"), pinSaid);
hostile.old = false;

await browser.close();
for (const p of proxies) p.close();
const own = errors.filter((e) => !/pwned|evil\.example|javascript:/.test(e));
check("no errors in the pages' own scripts", own.length === 0, own.slice(0, 5).join(" | "));
console.log(failed ? `${failed} checks failed` : "All checks passed");
process.exit(failed ? 1 : 0);
