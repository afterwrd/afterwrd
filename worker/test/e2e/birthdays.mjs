// Birthdays (birthdays.js, PROTOCOL.md 7.11): three people's sites (Ann on 8787, Bob on 8788, Cat on 8789). Ann, friends
// with Bob and Cat, lets her friends know her birthday, which is today, with a birthday post. Her browser signs her say-so
// by itself; her site puts up the post the first time anyone looks today, signed by her site, words-free, once; Bob's and
// Cat's sites take it because her say-so agrees. Their wishes are comments on it, all in one place, and nobody is notified
// of each one: not Ann, and not each other. Turning it off reaches her friends' sites too.
//   node birthdays.mjs <zip> <fixtures dir> <A state> <B state> <C state>
import puppeteer from "puppeteer-core";
import { fileURLToPath } from "node:url";
import { befriend, count as n, newOwner, settled, siteSql as sql } from "./helpers.mjs";
const OUT = process.env.OUT ?? fileURLToPath(new URL("./out/", import.meta.url));
const CHROME = process.env.CHROME ?? "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";

const [, , stateA, stateB, stateC] = process.argv.slice(2);
const A = "http://localhost:8787";
const B = "http://localhost:8788";
const C = "http://localhost:8789";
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
const annOnCat = sql(stateC, "SELECT id FROM connections")[0].id;
// Today, where Ann is (her site goes by Europe/London when it isn't told where she is).
const [day, month] = new Intl.DateTimeFormat("en-GB", { timeZone: "Europe/London", day: "numeric", month: "numeric" }).format(new Date()).split("/").map(Number);

// --- Ann lets her friends know ---------------------------------------------------------------------------------------
await ann.goto(`${A}/posts`);
check("Your profile has a way to Your birthday", Boolean(await ann.$('main a[href="/_admin/birthday"]')));
await ann.goto(`${A}/_admin/birthday`);
check("…which says friends aren't told, to start with", (await text(ann)).includes("Your friends aren't told your birthday"));
await ann.$eval("input[name=share]", (b) => { b.checked = true; });
await ann.select("select[name=day]", String(day));
await ann.select("select[name=month]", String(month));
await ann.$eval("input[name=post]", (b) => { b.checked = true; });
await Promise.all([ann.waitForNavigation(), ann.click(".birthday-form button.primary")]);
check("Ann says her friends may know her birthday, with a post", (await text(ann)).includes("Your friends know your birthday is")
  && (await text(ann)).includes("a birthday post goes up on your page on the day"));
await ann.screenshot({ path: `${OUT}/birthday-page.png` });
check("…and her browser signs her say-so by itself", await waitFor(() => n(stateA, "settings WHERE key = 'birthday_signed'") === 1));

// --- the day -----------------------------------------------------------------------------------------------------------
await bob.goto(`${B}/friend/${annOnBob}/posts`);
check("Bob's site learns Ann's birthday, checked against her signature", await waitFor(() => {
  const b = JSON.parse(sql(stateB, "SELECT birthday FROM connections")[0]?.birthday ?? "null");
  return b?.on === true && b.month === month && b.day === day && b.post === true;
}));
const card = sql(stateA, "SELECT id, content FROM items WHERE json_extract(content, '$.type') = 'birthday'");
check("Ann's site puts up her birthday post when someone first looks today: words-free, signed by her site",
  card.length === 1 && JSON.stringify(Object.keys(JSON.parse(card[0].content)).sort()) === '["day","month","type","year"]', JSON.stringify(card));
const post = card[0]?.id;
await cat.goto(`${C}/friend/${annOnCat}/posts`);
await bob.goto(`${B}/friend/${annOnBob}/posts`);
check("…once: looking again doesn't put up another", n(stateA, "items WHERE json_extract(content, '$.type') = 'birthday'") === 1);
check("Bob's and Cat's sites take it, as her say-so agrees", await waitFor(() => n(stateB, `copies WHERE id = '${post}'`) === 1 && n(stateC, `copies WHERE id = '${post}'`) === 1));
await bob.goto(`${B}/`);
await (await bob.$(`#fi${annOnBob}-${post}`))?.screenshot({ path: `${OUT}/birthday-card.png` });
check("Bob's Home shows it", (await text(bob, `#fi${annOnBob}-${post}`)).includes("It's Ann Example's birthday!"));
await ann.goto(`${A}/`);
check("…and so does Ann's", (await text(ann, `#i-${post}`)).includes("It's your birthday!"));

// Wishes, all in one place; nobody notified of each.
const wish = async (page, site, onSite, words) => {
  await page.goto(`${site}/friend/${onSite}/posts/${post}`);
  await page.type(".say textarea", words);
  await Promise.all([settled(page), page.click(".say button.primary, .say button:not([type=button])")]);
};
await wish(bob, B, annOnBob, "Happy birthday, Ann!");
await wish(cat, C, annOnCat, "Have a lovely day.");
check("Bob's and Cat's wishes go on it as comments", await waitFor(() => sql(stateA, `SELECT comments FROM items WHERE id = '${post}'`)[0]?.comments === 2));
await new Promise((r) => setTimeout(r, 2000));
check("Ann isn't notified of each one", n(stateA, `notices WHERE item = '${post}'`) === 0, JSON.stringify(sql(stateA, "SELECT kind, item FROM notices")));
check("…and Bob isn't told about Cat's", n(stateB, "notices WHERE kind IN ('comment', 'mention')") === 0);
await ann.goto(`${A}/posts/${post}`);
check("Ann reads them together, on her post", (await text(ann)).includes("Happy birthday, Ann!") && (await text(ann)).includes("Have a lovely day."));

// --- someone with her session alone --------------------------------------------------------------------------------------
// Changing her birthday without the page (as someone with only her session could): her browser doesn't sign it as she
// goes about her pages, so friends' sites aren't told a day she didn't choose.
const signedBefore = sql(stateA, "SELECT value FROM settings WHERE key = 'birthday_signed'")[0]?.value;
await ann.evaluate(async (m, d) => {
  await fetch("/_admin/birthday", { method: "POST", body: new URLSearchParams({ share: "1", month: String(m), day: String(d), post: "1" }) });
}, month === 12 ? 1 : month + 1, day > 28 ? 28 : day);
await ann.goto(`${A}/`);
await ann.goto(`${A}/posts`);
await new Promise((r) => setTimeout(r, 2000));
check("a birthday changed without its page isn't signed by her browser in the background",
  sql(stateA, "SELECT value FROM settings WHERE key = 'birthday_signed'")[0]?.value === signedBefore);

// --- turning it off ------------------------------------------------------------------------------------------------------
await ann.goto(`${A}/_admin/birthday`);
await ann.$eval("input[name=share]", (b) => { b.checked = false; });
await Promise.all([ann.waitForNavigation(), ann.click(".birthday-form button.primary")]);
check("Ann stops telling her friends", (await text(ann)).includes("Your friends aren't told your birthday"));
await waitFor(() => JSON.parse(sql(stateA, "SELECT value FROM settings WHERE key = 'birthday_signed'")[0]?.value ?? "{}").bytes
  && JSON.parse(Buffer.from(JSON.parse(sql(stateA, "SELECT value FROM settings WHERE key = 'birthday_signed'")[0].value).bytes, "base64url").toString()).on === false);
await sql(stateB, "UPDATE connections SET items_checked_at = 0");
await bob.goto(`${B}/friend/${annOnBob}/posts`);
check("…and Bob's site hears, signed, and forgets the day", await waitFor(() => JSON.parse(sql(stateB, "SELECT birthday FROM connections")[0]?.birthday ?? "null")?.on === false));

check("no script errors", errors.length === 0, errors.join("; "));
await browser.close();
process.exit(results.every(Boolean) ? 0 : 1);
