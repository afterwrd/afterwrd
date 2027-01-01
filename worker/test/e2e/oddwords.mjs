// Words that aren't words (security review 2027-01 R4, R5): Bob's browser signs edits whose words are an object, which his
// own honest site passes on. Ann's site and the group's must refuse them; and a page that finds such words, or a date no
// calendar has, kept from before they were refused, must still open.
//   node oddwords.mjs <export> <photos> <A state> <B state> <C state> <G state>
import { A, B, G, launch, newOwner, befriend, startSignedGroup, letInto, GROUP_KEY, siteSql, checks } from "./helpers.mjs";
const [, , stateA, stateB, , stateG] = process.argv.slice(2);
const { check, finish } = checks();
const errors = [];
const browser = await launch();
const ann = await newOwner(browser, errors, A, "Ann Example");
const bob = await newOwner(browser, errors, B, "Bob Example");
await befriend(bob, B, ann, A);
const annOnB = siteSql(stateB, "SELECT id FROM connections")[0].id;
const person = (s) => siteSql(s, "SELECT person FROM own_identity")[0].person;
const status = (page, url) => page.goto(url).then((r) => r.status());
// Signs in `page`'s browser and sends through its own site: an honest site with a browser that isn't.
const record = (page, path, fields, content) => page.evaluate(async (p, f, c) => {
  const [{ makeRecord }, { savedKey }] = await Promise.all([import("/static/records.js"), import("/static/browserkey.js")]);
  const key = await savedKey();
  const made = await makeRecord({ author: key.person, ...f }, c, key);
  const body = new FormData(); body.set("sent", JSON.stringify(made.sent)); body.set("back", "/");
  const r = await fetch(p, { method: "POST", body, redirect: "manual" });
  return { status: r.status, said: r.status ? (await r.text()).slice(0, 200) : "taken", fp: made.fp };
}, path, fields, content);
const point = (state, list) => { const r = siteSql(state, `SELECT n, head FROM lists WHERE id = '${list}'`)[0]; return { n: r.n, h: r.head }; };

// 1. A friend comments on Ann's own post, then edits the comment to something that isn't text.
await ann.goto(`${A}/`);
await ann.type("#composer textarea", "Walk on Saturday?");
await Promise.all([ann.waitForNavigation({ timeout: 60_000 }), ann.click("#composer button.post")]);
const post = siteSql(stateA, "SELECT id FROM items WHERE type = 'post'")[0].id;
await bob.goto(`${B}/friend/${annOnB}/posts`);
const on = `/_admin/friend/${annOnB}/items/${post}/records`;
const c = await record(bob, on, { kind: "comment", host: person(stateA), item: post, seen: point(stateA, post), prev: null }, { text: "Yes!" });
const e = await record(bob, on, { kind: "edit", host: person(stateA), item: post, about: c.fp, seen: point(stateA, post), prev: c.fp }, { text: { a: 1 } });
check("a comment is taken, and its edit to something that isn't text is refused", c.status === 0 && e.status === 400, `${c.status} ${e.status} `);
const own = await status(ann, `${A}/posts/${post}`);
check("Ann's own post still opens after a friend's odd edit", own === 200, `answered ${own}`);

// 2. In a group, someone posts a photo, then edits its words twice, the first time to something that isn't text.
const gB = await startSignedGroup(bob, { origin: G, setup: GROUP_KEY, name: "Walkers", about: "" });
const gA = await letInto(bob, B, gB, ann, A, stateA);
const host = siteSql(stateB, `SELECT identity FROM groups WHERE id = ${gB}`)[0].identity;
await bob.goto(`${B}/groups/${gB}`);
await (await bob.$("#composer input[type=file]")).uploadFile(new URL("./fixtures/photos/photo1.jpg", import.meta.url).pathname);
await bob.type("#composer textarea", "From the top.");
await Promise.all([bob.waitForNavigation({ timeout: 120_000 }), bob.click("#composer button.post")]);
const groupPost = siteSql(stateB, `SELECT id, list_n AS n, list_head AS h FROM copies WHERE group_id = ${gB}`)[0];
const at = `/_groups/${gB}/items/${groupPost.id}/records`;
const first = await record(bob, at, { kind: "edit", host, item: groupPost.id, about: groupPost.id, seen: point(stateG, groupPost.id), prev: groupPost.id }, { text: { a: 1 } });
check("a group refuses one too", first.status >= 400, `${first.status}`);
const second = await record(bob, at, { kind: "edit", host, item: groupPost.id, about: groupPost.id, seen: point(stateG, groupPost.id), prev: groupPost.id }, { text: "From the very top." });
check("…and takes one in words", second.status === 0, `${second.status} ${second.said}`);
const g = await status(ann, `${A}/groups/${gA}`);
check("the group's page still opens for the other members", g === 200, `answered ${g}`);
const h = await status(ann, `${A}/`);
check("Ann's Home still opens", h === 200, `answered ${h}`);
check("…showing the new words", (await ann.$eval("main", (m) => m.innerText)).includes("From the very top."));
// Kept from before sites refused them.
siteSql(stateA, `UPDATE copies SET edited_at = 9007199254740991, earlier = '[{"text":{"a":1},"replaced_at":9007199254740991}]' WHERE id = '${groupPost.id}'`);
const old = await status(ann, `${A}/`);
check("odd words and dates kept from before don't stop Home opening", old === 200, `answered ${old}`);
check("…with that post there, its earlier words shown as none", await ann.$$eval("details.edited .was", (els) => els.some((x) => x.textContent === "(no words)")));
await finish(browser);
