// Pinned posts in groups (groups.js POST /_group/admin/pin; PROTOCOL.md 10.8): Ann's site (8787), Bob's (8788),
// Cat's (8789) and a group's Worker (G, 8790). Ann starts a group and lets Bob and Cat in; Bob is made an admin. Admins
// pin posts to the top of the group's page from a post's menu, up to three; members can't. A pinned post shows once,
// at the top, marked, on everyone's page, comes back from the group when a member's site no longer keeps it, and drops
// out by itself once it's deleted.
//   node pinned.mjs <zip> <fixtures dir> <A state> <B state> <C state> <G state>
import puppeteer from "puppeteer-core";
import { letInto, newOwner, siteSql as sql, signedGroupPost, startSignedGroup } from "./helpers.mjs";
const CHROME = process.env.CHROME ?? "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";

const [, , stateA, stateB, stateC, stateG] = process.argv.slice(2);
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
const ann = await newOwner(browser, errors, A, "Ann Example");
const bob = await newOwner(browser, errors, B, "Bob Example");
const cat = await newOwner(browser, errors, C, "Cat Example");

const annGroup = await startSignedGroup(ann, { origin: G, setup: GROUP_KEY, name: "Walkers" });
const bobGroup = await letInto(ann, A, annGroup, bob, B, stateB);
const catGroup = await letInto(ann, A, annGroup, cat, C, stateC);
const bobJoin = sql(stateG, `SELECT join_fp FROM group_members WHERE origin = '${B}'`)[0].join_fp;
await ann.goto(`${A}/groups/${annGroup}/members`);
await Promise.all([ann.waitForNavigation(), ann.click(`button[data-group-record="role"][data-role="admin"][data-about="${bobJoin}"]`)]);
check("Bob is made an admin", sql(stateG, `SELECT role FROM group_members WHERE origin = '${B}'`)[0]?.role === "admin");
const host = sql(stateB, `SELECT identity FROM groups WHERE id = ${bobGroup}`)[0].identity;

/** A post in the group from `page`'s site: its id. */
async function post(page, groupId, words) {
  const made = await signedGroupPost(page, groupId, host, { type: "post", text: words });
  if (!made.id) throw new Error(`Posting "${words}": ${JSON.stringify(made)}`);
  return made.id;
}
const route = await post(cat, catGroup, "Sunday's route: up the hill and back by the river.");
const kit = await post(bob, bobGroup, "Kit list for the winter walks.");
const lifts = await post(cat, catGroup, "Anyone need a lift?");
const rules = await post(ann, annGroup, "Be kind, and wait for the slowest.");
const chat = await post(cat, catGroup, "Lovely day for it.");

/** The ids of the pinned posts on a group's page, and of those below them. */
const shown = async (page, site, groupId) => {
  await page.goto(`${site}/groups/${groupId}`);
  const pinned = await page.$$eval("main .pinned-posts article", (a) => a.map((x) => x.id.slice(3)));
  const feed = await page.$$eval("main .feed article", (a) => a.map((x) => x.id.slice(3)));
  return { pinned, feed };
};
/**
 * Presses a post's Pin to the top (or Unpin) in its menu, as a person would: the page is drawn again, or a refusal is
 * said under the menu (ui/inplace.js data-stay). Returns what the button said.
 */
async function pinFromMenu(page, site, groupId, id, label) {
  await page.goto(`${site}/groups/${groupId}`);
  await page.click(`#gi-${id} details.more summary`);
  const button = await page.$(`#gi-${id} form[action$="/pin"] button`);
  const said = button ? await button.evaluate((b) => b.textContent.trim()) : null;
  if (said !== label) return said;
  await Promise.all([Promise.race([page.waitForNavigation(), page.waitForSelector(`#gi-${id} .form-error`)]), button.click()]);
  return said;
}

// --- who may pin -----------------------------------------------------------------------------------------------------
await cat.goto(`${C}/groups/${catGroup}`);
check("a member has no Pin in a post's menu", !(await cat.$(`#gi-${lifts} form[action$="/pin"]`)));
const refused = await cat.evaluate(async (g, item) => {
  const body = new FormData();
  body.set("item", item);
  body.set("on", "1");
  const res = await fetch(`/_groups/${g}/pin`, { method: "POST", body, redirect: "manual" });
  return { status: res.status, text: await res.text() };
}, catGroup, lifts);
check("…and the group refuses one from her", refused.status >= 400 && refused.text.includes("admins can do that") && sql(stateG, "SELECT pinned FROM groups")[0].pinned === null,
  `${refused.status}`);

// --- pinning ---------------------------------------------------------------------------------------------------------
check("Ann (the owner) pins Cat's route from its menu", (await pinFromMenu(ann, A, annGroup, route, "Pin to the top")) === "Pin to the top"
  && JSON.parse(sql(stateG, "SELECT pinned FROM groups")[0].pinned).join() === route);
let bobSees = await shown(bob, B, bobGroup);
check("Bob sees it at the top", bobSees.pinned.join() === route, JSON.stringify(bobSees));
check("…once, not again below", !bobSees.feed.includes(route) && bobSees.feed.includes(kit));
check("…marked as pinned", (await text(bob, `#gi-${route} .pin-mark`)) === "Pinned");
check("Bob (an admin) pins Ann's rules too: newest pin first", (await pinFromMenu(bob, B, bobGroup, rules, "Pin to the top")) === "Pin to the top"
  && (await shown(bob, B, bobGroup)).pinned.join() === [rules, route].join());
check("…and so does Cat's page", (await shown(cat, C, catGroup)).pinned.join() === [rules, route].join());
check("Bob pins his kit list: three", (await pinFromMenu(bob, B, bobGroup, kit, "Pin to the top")) === "Pin to the top");
await pinFromMenu(ann, A, annGroup, lifts, "Pin to the top");
check("a fourth is refused, saying why", (await text(ann, `#gi-${lifts} .form-error`)).includes("3 pinned posts. Unpin one first")
  && JSON.parse(sql(stateG, "SELECT pinned FROM groups")[0].pinned).join() === [kit, rules, route].join());
check("…Ann's page shows the three", (await shown(ann, A, annGroup)).pinned.join() === [kit, rules, route].join());
await ann.click(`#gi-${kit} details.more summary`);
check("…a pinned post's menu says Unpin", (await ann.$eval(`#gi-${kit} form[action$="/pin"] button`, (b) => b.textContent.trim())) === "Unpin");

// --- a pinned post a member's site doesn't keep ----------------------------------------------------------------------
sql(stateC, `DELETE FROM copies WHERE id = '${route}' AND group_id = ${catGroup}`);
const catSees = await shown(cat, C, catGroup);
check("a pinned post Cat's site no longer kept comes back from the group", catSees.pinned.includes(route)
  && sql(stateC, `SELECT COUNT(*) AS n FROM copies WHERE id = '${route}'`)[0].n === 1, JSON.stringify(catSees));
check("…with its words", (await text(cat, `#gi-${route}`)).includes("up the hill"));

// --- unpinning, and deleting ------------------------------------------------------------------------------------------
check("Ann unpins the rules", (await pinFromMenu(ann, A, annGroup, rules, "Unpin")) === "Unpin");
bobSees = await shown(bob, B, bobGroup);
check("…and they're back in their place for Bob", bobSees.pinned.join() === [kit, route].join() && bobSees.feed.includes(rules), JSON.stringify(bobSees));
await bob.goto(`${B}/groups/${bobGroup}`);
await bob.click(`#gi-${kit} details.more summary`);
await bob.click(`#gi-${kit} details.more form[data-inplace] button`);
check("Bob deletes his pinned kit list", await waitFor(() => sql(stateG, `SELECT COUNT(*) AS n FROM items WHERE id = '${kit}'`)[0].n === 0));
check("…and it's no longer pinned, for anyone", (await shown(cat, C, catGroup)).pinned.join() === route && (await shown(bob, B, bobGroup)).pinned.join() === route);
check("…so there's room for another", (await pinFromMenu(ann, A, annGroup, chat, "Pin to the top")) === "Pin to the top"
  && (await shown(ann, A, annGroup)).pinned.join() === [chat, route].join());

check("no script errors", errors.length === 0, errors.join("; "));
await browser.close();
process.exit(results.every(Boolean) ? 0 : 1);
