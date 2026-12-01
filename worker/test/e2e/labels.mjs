// Labels and the diary (public/static/labels.js; PROTOCOL.md 7.2 `labels`): three people's sites (Ann on 8787, Bob on
// 8788, Cat on 8789) and a group's Worker (G, 8790). Ann labels her posts as she likes; Bob sees the labels and shows
// Ann's posts by one; Ann shows her own by one. In Ann's group, its labels are the group's own: Bob picks one, and a
// label the group doesn't have is refused.
//   node labels.mjs <zip> <fixtures dir> <A state> <B state> <C state> <G state>
import puppeteer from "puppeteer-core";
import { befriend, count as n, letInto, newOwner, siteSql as sql, signedGroupPost, startSignedGroup } from "./helpers.mjs";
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
  if (labels) await page.type("#composer input[name=labels]", labels);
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
await bob.click('#composer .label-ticks input[value="Lifts"]');
await bob.click("#composer button.post");
check("Bob posts with one", await waitFor(() => sql(stateB, `SELECT content FROM copies WHERE group_id = ${bobGroup}`).some((r) => JSON.parse(r.content).labels?.join() === "Lifts")));
const groupHost = sql(stateB, `SELECT identity FROM groups WHERE id = ${bobGroup}`)[0].identity;
const other = await signedGroupPost(bob, bobGroup, groupHost, { type: "post", text: "Off topic", labels: ["Gossip"] });
check("…but a label the group doesn't have is refused", other.status >= 400 && /group's own labels/.test(other.error ?? ""), JSON.stringify(other));
await bob.goto(`${B}/groups/${bobGroup}?label=Lifts`);
check("Bob shows the group's posts labelled Lifts", (await text(bob, "main .feed")).includes("Anyone need a lift") && (await text(bob)).includes("Labelled"));

check("no script errors", errors.length === 0, errors.join("; "));
await browser.close();
process.exit(results.every(Boolean) ? 0 : 1);
