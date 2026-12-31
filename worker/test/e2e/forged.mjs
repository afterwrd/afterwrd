// What a hostile friend's site might send, through the real parsing code, bundled by run.sh (with a stand-in
// for Cloudflare's runtime) into $OUT/bundle.mjs. (Friends' signed posts and comments are checked against their
// signatures and lists: lists.mjs, and between real sites in feed.mjs.)
import { pathToFileURL } from "node:url";
const { linkify, photoDelete, checkedValue, TABLES, callSite, busyText, busyUntil, isBehind, isDuplicate, cleanEvent, icsFile, loadRelease, parseMedia, readEventForm, serveStatic, signedLink, siteOrigin, cloudflareReader, cloudflareWriter, findWorker, CLIENT_ID, EARLIER_CLIENTS, grantClient, noteAddress, selfHosted, ownSecrets, D1_BINDING, databaseToKeep, GROUP_SECRETS, releaseMetadata, SITE_BINDINGS, SITE_SECRETS, workerKind, ID_PATTERN, idOrNull, isId } = await import(pathToFileURL(`${process.env.OUT}/bundle.mjs`).href);
const B = "https://bob.example";
const A = "https://ann.example";
const hash = "a".repeat(64);
let failed = 0;
const check = (name, ok) => { if (!ok) failed++; console.log(`${ok ? "PASS" : "FAIL"}  ${name}`); };
const media = (fetch) => ({ type: "Image", url: `${B}/files/${hash}`, "afterwrd:fetch": fetch, width: 10, height: 10 });

check("a proper signed link is accepted", parseMedia(media(`${B}/files/${hash}?exp=1800000000&sig=${"x".repeat(43)}`), B)?.src.endsWith("x".repeat(43)));
check("a link with styling tacked on is refused", parseMedia(media(`${B}/files/${hash}?exp=1'); position:fixed; inset:0; background:url('https://evil.example/x.png`), B) === null);
check("a link with anything after the signature is refused", parseMedia(media(`${B}/files/${hash}?exp=1800000000&sig=${"x".repeat(43)}&x=')`), B) === null);
check("a link to another site is refused", parseMedia(media(`https://evil.example/files/${hash}?exp=1&sig=${"x".repeat(43)}`), B) === null);
// A file's hash comes from what they sent too, and ends up in style="…" with the link (a thumbnail): only a hash.
const tacked = "x');position:fixed;inset:0";
check("a signed link whose \"hash\" carries styling is refused", signedLink(B, `${B}/files/${tacked}?exp=1&sig=${"x".repeat(43)}`, tacked) === null);
check("…while one with a real hash is taken", signedLink(B, `${B}/files/${hash}?exp=1&sig=${"x".repeat(43)}`, hash) !== null);
check("…and a signature one character short or long is refused", signedLink(B, `${B}/files/${hash}?exp=1&sig=${"x".repeat(42)}`, hash) === null
  && signedLink(B, `${B}/files/${hash}?exp=1&sig=${"x".repeat(44)}`, hash) === null);

// An id (a person, a post, a fingerprint) is exactly 43 characters of base64url, from whoever sends it: every check of
// one is isId or idOrNull (util.js), and a longer pattern is built from ID_PATTERN.
{
  const id = "A1_-".repeat(10) + "xyz";
  check("an id is exactly 43 characters of base64url", id.length === 43 && isId(id) && !isId(id.slice(1)) && !isId(`${id}x`));
  check("…with nothing round it: a newline, a space, padding, a slash or a plus", !isId(`${id}\n`) && !isId(` ${id}`) && !isId(`${id.slice(1)}=`)
    && !isId(`${id.slice(1)}/`) && !isId(`${id.slice(1)}+`));
  check("…and only as text: not a list holding one, not an object that says it is one, not a number or nothing",
    !isId([id]) && !isId({ toString: () => id }) && !isId(1) && !isId(null) && !isId(undefined) && idOrNull([id]) === null);
  check("idOrNull gives an id back, and anything else null", idOrNull(id) === id && idOrNull("short") === null && idOrNull(undefined) === null);
  const route = new RegExp(`^/posts/(${ID_PATTERN})$`);
  check("a pattern built from ID_PATTERN is as strict", route.exec(`/posts/${id}`)?.[1] === id && !route.test(`/posts/${id}x`) && !route.test(`/posts/${id.slice(1)}`));
}

// Mentions: only names listed are highlighted, escaped.
check("highlighting escapes names, and only highlights those listed", String(linkify("<b>@Bob & co</b> @Ann", [{ name: "Bob & co" }]))
  === "&lt;b&gt;<strong class=\"mention\">@Bob &amp; co</strong>&lt;/b&gt; @Ann");

// Where a list is up to comes from the group's or friend's own words, and lands in the data-sign-* attributes of the
// signed forms (views/items.js signAttrs, signing, photoDelete): markup in a "head" must not break out of the attribute.
// (The group's head is also refused where it's read: groupcopies.js readOlder checks it with isId.)
{
  const nasty = '"><b>pwned</b><x y="';
  const list = { host: B, seen: { n: 2, h: nasty }, mine: null };
  const photo = { id: "p".repeat(43), list };
  const drawn = String(photoDelete({ photo, list }, { id: "q".repeat(43), list, photos: [] }));
  check("markup in where a list is up to can't break out of a signed form's attributes", !drawn.includes("<b>pwned</b>")
    && !drawn.includes(`h="${nasty}"`) && drawn.includes("data-sign-seen-h=\"&#34;&gt;&lt;b&gt;pwned&lt;/b&gt;&lt;x y=&#34;\""));
  check("…and the form itself is still drawn, with the real values", drawn.includes(`data-sign-item="${photo.id}"`)
    && drawn.includes(`data-sign-seen-n="2"`));
}

check("an address with a trailing dot isn't taken as a site", siteOrigin("https://ann.example./") === null && siteOrigin("https://ann.example/") === A);
const realFetch = globalThis.fetch;
globalThis.fetch = async () => new Response("null", { status: 200 });
check("a site answering null counts as saying nothing", JSON.stringify(await callSite(B, "/x")) === "{}");
globalThis.fetch = async () => new Response("[1]", { status: 500 });
check("…and an error answer that isn't an object doesn't crash", await callSite(B, "/x").then(() => false, (e) => /answered 500/.test(e.message)));
// What a caller makes of a site's refusal (calls.js), as every call to another site reads it (sites.js fetchAnswer).
const refusal = async (status, body) => {
  globalThis.fetch = async () => new Response(body, { status });
  return callSite(B, "/x").then(() => null, (e) => e);
};
const plain404 = await refusal(404, "Not found");
const route404 = await refusal(404, JSON.stringify({ error: "Not found." }));
const thing404 = await refusal(404, JSON.stringify({ error: "That post isn't here any more." }));
check("a plain 404, or the 'Not found.' an unknown path gets, is a site that hasn't got the route (older afterwrd)",
  plain404.status === 404 && isBehind(plain404) && isBehind(route404));
check("…but a 404 with words of its own is about a thing, not a route", !isBehind(thing404) && thing404.message === "That post isn't here any more.");
check("…and other statuses never are", !isBehind(await refusal(500, "Not found")) && !isBehind(await refusal(400, JSON.stringify({ error: "Not found." }))) && !isBehind(null));
check("409 'duplicate' is the one refusal read by its words", isDuplicate(await refusal(409, JSON.stringify({ error: "duplicate" })))
  && !isDuplicate(await refusal(409, JSON.stringify({ error: "You've already asked." }))) && !isDuplicate(await refusal(400, JSON.stringify({ error: "duplicate" }))) && !isDuplicate(null));
const busy = await refusal(429, JSON.stringify({ error: "A lot today.", retry: 1_900_000_000 }));
check("a site that's had a lot from this one says when to try again, and callers say so", busyUntil(busy) === 1_900_000_000
  && busyText("Bob", busy) === "Bob's site has had a lot of requests from you today. Try tomorrow."
  && busyUntil(await refusal(429, JSON.stringify({ error: "A lot today.", retry: "tomorrow" }))) === null
  && busyUntil(await refusal(500, JSON.stringify({ retry: 1_900_000_000 }))) === null);
check("any other refusal is shown in its own words, cut short, or by its status when it has none", busyText("Bob", thing404) === "That post isn't here any more."
  && (await refusal(403, JSON.stringify({ error: "x".repeat(500) }))).message.length === 300 && (await refusal(503, "<html>")).message === "bob.example answered 503.");
globalThis.fetch = async () => new Response("x".repeat(2_000_001), { status: 200 });
check("more than a site ever sends isn't an answer: as if it hadn't answered", await callSite(B, "/x").then(() => null, (e) => e).then((e) => e?.status === 0 && /sent too much/.test(e.message)));
globalThis.fetch = async () => { throw new Error("no route"); };
check("a site that can't be reached has status 0", await callSite(B, "/x").then(() => null, (e) => e).then((e) => e?.status === 0 && /Couldn't reach bob.example/.test(e.message)));
globalThis.fetch = realFetch;

// Events, as a group (or a member's site) might send them: a signed event's details, checked exactly as readEventForm makes them.
const event = { title: "Quiz", starts_at: 1_812_000_000, ends_at: null, all_day: 0, time_zone: "Europe/London", place: null };
const bad = (changes) => cleanEvent({ ...event, ...changes }) === null;
check("an event is read", cleanEvent(event)?.title === "Quiz" && cleanEvent({ ...event, place: "The Crown", ends_at: event.starts_at + 7200, cancelled: true }) !== null);
check("a time zone that isn't one is refused", bad({ time_zone: "../../etc/passwd" }) && bad({ time_zone: { toString: () => "Europe/London" } })
  && bad({ time_zone: "europe/london" }) && bad({ time_zone: null }));
check("an end before the start, or weeks later, is refused", bad({ ends_at: event.starts_at - 3600 }) && bad({ ends_at: event.starts_at })
  && bad({ ends_at: event.starts_at + 90 * 86400 }));
check("an end that isn't a time is refused, not dropped", bad({ ends_at: "soon" }) && bad({ ends_at: 0 }) && bad({ ends_at: event.starts_at + 0.5 }));
check("a date in another age, or no date, is refused", bad({ starts_at: -28_000_000_000 }) && bad({ starts_at: 1e13 }) && bad({ starts_at: "2027-06-12" })
  && bad({ starts_at: undefined }) && bad({ starts_at: event.starts_at + 0.5 }));
check("words that would be cut or flattened are refused, not changed", bad({ title: `a\nb${"x".repeat(500)}` }) && bad({ title: "a\nb" }) && bad({ title: " Quiz" })
  && bad({ title: "" }) && bad({ title: { toString: () => "Quiz" } }) && bad({ place: "" }) && bad({ place: "x".repeat(301) }) && bad({ place: { toString: () => "Pub" } }));
check("all_day is 0 or 1, and nothing else is an event's", bad({ all_day: true }) && bad({ all_day: 2 }) && bad({ all_day: "1" })
  && cleanEvent({ ...event, extra: 1 }) === null && cleanEvent({ ...event, rrule: "FREQ=WEEKLY" }) === null && cleanEvent({ ...event, cancelled: false }) === null
  && cleanEvent(null) === null && cleanEvent([event]) === null);
const sneaky = { ...event, title: "Quiz\r\nATTENDEE:mailto:evil@example.com", place: "Pub;\r\nBEGIN:VALARM" };
const file = icsFile({ ...sneaky, about: "" }, { uid: "x\r\nX-EVIL:1", url: "https://a.example/", about: "Hi\r\nEND:VEVENT\u2028BEGIN:VEVENT" });
const lines = file.split("\r\n").filter((l) => !l.startsWith(" "));
check("nothing in an event can add lines to a calendar file", !lines.some((l) => /^(ATTENDEE|BEGIN:VALARM|X-EVIL)/.test(l))
  && lines.filter((l) => l === "BEGIN:VEVENT").length === 1 && lines.filter((l) => l === "END:VEVENT").length === 1);
const form = (o) => ({ get: (k) => o[k] ?? null });
check("a form's date that doesn't exist is refused", readEventForm(form({ title: "x", start_date: "2027-02-30" })).error !== undefined);
check("a form's time zone that isn't one falls back", readEventForm(form({ title: "x", start_date: "2027-02-03", zone: "Nowhere/Place" }), "Europe/Paris").event?.time_zone === "Europe/Paris");
// Downloading a release when GitHub has a moment: a stand-in that fails as told, then answers.
const { createServer } = await import("node:http");
const plan = { "/flaky/manifest.json": [504], "/down/manifest.json": [503, 503, 503, 503], "/missing/manifest.json": [404, 404] };
const asked = {};
const github = createServer((req, res) => {
  asked[req.url] = (asked[req.url] ?? 0) + 1;
  const status = plan[req.url]?.shift() ?? 200;
  res.statusCode = status;
  res.end(status === 200 ? JSON.stringify({ assets: [], modules: [] }) : "no");
});
await new Promise((r) => github.listen(0, "127.0.0.1", r));
const at = `http://127.0.0.1:${github.address().port}`;
const outcome = (base) => loadRelease(`${at}/${base}`).then(() => "ok", (e) => e.message);
check("a release still downloads after GitHub answers 504 once", await outcome("flaky") === "ok" && asked["/flaky/manifest.json"] === 2);
check("…but gives up after three tries", await outcome("down") === "Couldn't download the release (503)." && asked["/down/manifest.json"] === 3);
check("…and doesn't try again when it isn't there", await outcome("missing") === "Couldn't download the release (404)." && asked["/missing/manifest.json"] === 1);
github.close();

// Static files are checked against the hashes built into the code before they're sent (src/base/static.js).
{
  const { createHash } = await import("node:crypto");
  const real = Buffer.from("body { color: green; }");
  const hashes = { "/static/style.css": createHash("sha256").update(real).digest("hex") };
  let stored = real;
  let reads = 0;
  const env = { ASSETS: { fetch: async () => { reads++; return new Response(stored, { headers: { "Content-Type": "text/css" } }); } } };
  const get = (path, headers = {}, method = "GET") => serveStatic(new Request(`https://site.example${path}`, { method, headers }), env, hashes);
  const ok = await get("/static/style.css?v=1");
  const etag = ok.headers.get("ETag");
  check("a static file matching the release is sent, with its hash as ETag", ok.status === 200 && (await ok.text()) === real.toString()
    && etag === `"${hashes["/static/style.css"]}"` && ok.headers.get("Content-Type") === "text/css");
  reads = 0;
  const again = await get("/static/style.css", { "If-None-Match": `W/${etag}` });
  check("…and a browser's checked copy is confirmed without reading the file again", again.status === 304 && reads === 0);
  check("HEAD sends no body", (await (await get("/static/style.css", {}, "HEAD")).text()) === "");
  stored = Buffer.from("body { color: green; } @import url(https://evil.example/x.css);");
  const changed = await get("/static/style.css");
  check("a changed static file is refused", changed.status === 500 && !(await changed.text()).includes("evil"));
  check("…even when the browser offers another ETag", (await get("/static/style.css", { "If-None-Match": '"0000"' })).status === 500);
  check("a file not in the release isn't sent", (await get("/static/extra.js")).status === 404 && (await get("/static/constructor")).status === 404);
}
// What an afterwrd Worker looks like (deploy.js): what a deploy sends is what a friend's check expects, and what an update,
// a repair and a group's deletion take for "this Worker is afterwrd's" is read one way.
{
  const release = { manifest: { main_module: "index.js", compatibility_date: "2026-01-01", compatibility_flags: [], assets_config: {},
    durable_objects: [{ name: "MEDIA", class_name: "MediaStore" }, { name: "OUTBOX", class_name: "Outbox" }],
    migrations: { new_tag: "v1", new_sqlite_classes: ["MediaStore", "Outbox"] } } };
  const written = (b) => (b.type === "durable_object_namespace" ? `${b.type} ${b.name} ${b.class_name}` : `${b.type} ${b.name}`);
  const sent = (databaseId, secrets = {}) => releaseMetadata(release, { jwt: "j", databaseId, settings: {}, secrets: { SETUP_CODE: "s", ...secrets } }).metadata.bindings;
  const without = sent(null);
  check("a new site's Worker is sent with exactly the bindings a friend's check expects, and no database",
    JSON.stringify(without.filter((b) => b.type !== "secret_text").map(written).sort()) === JSON.stringify([...SITE_BINDINGS].sort()));
  check("a group's, which has a database, keeps it", sent("db-id").some((b) => b.type === "d1" && b.name === "DB" && b.id === "db-id")
    && written({ type: "d1", name: "DB" }) === D1_BINDING);
  check("the secrets it is sent are ones a check allows", without.filter((b) => b.type === "secret_text").every((b) => SITE_SECRETS.has(b.name)));
  check("a group's key is one of a group's secrets, not a site's", GROUP_SECRETS.has("GROUP_KEY") && !SITE_SECRETS.has("GROUP_KEY"));
  const kind = (databaseId, secrets) => workerKind({ bindings: sent(databaseId, secrets) });
  check("a Worker made now is recognised as a site, or a group with its key, with no database", kind(null) === "site" && kind(null, { GROUP_KEY: "g" }) === "group");
  check("one made before is too, with its database", kind("db-id") === "site" && kind("db-id", { GROUP_KEY: "g" }) === "group");
  check("a group's deploy keeps a readable database, and has none to keep without one", databaseToKeep({ bindings: [{ type: "d1", name: "DB", id: "x" }] }) === "x"
    && databaseToKeep({ bindings: [{ type: "d1", name: "DB", database_id: "y" }] }) === "y" && databaseToKeep({ bindings: [] }) === null);
  check("but never one that has a database binding it can't read an id from (it would be dropped)",
    (() => { try { databaseToKeep({ bindings: [{ type: "d1", name: "DB" }] }); return false; } catch { return true; } })());
  const bare = [{ type: "durable_object_namespace", name: "OUTBOX", class_name: "Outbox" }];
  check("without the Outbox store it isn't afterwrd's, whatever else it has", workerKind({ bindings: sent("db-id").filter((b) => b.class_name !== "Outbox") }) === null);
  check("with the store but not the key it isn't either, even with a database", workerKind({ bindings: bare }) === null
    && workerKind({ bindings: [...bare, { type: "secret_text", name: "SETUP_CODE" }] }) === null
    && workerKind({ bindings: [...bare, { type: "d1", name: "DB", id: "x" }] }) === null);
  check("nor is a database alone, or settings that aren't a list or are missing", workerKind({ bindings: [{ type: "d1", name: "DB", id: "x" }] }) === null
    && workerKind({ bindings: "x" }) === null && workerKind(null) === null && workerKind(undefined) === null);
  check("a database that isn't named DB, or a key that isn't a secret, doesn't count",
    workerKind({ bindings: [...bare, { type: "d1", name: "OTHER", id: "x" }, { type: "plain_text", name: "OUTBOX_KEY", text: "k" }] }) === null);
}

// Updating finds the Worker that serves the site, not just one with the right name: two accounts allowed, each with
// a Worker called afterwrd (every install's is), and only the second is this site's (its workers.dev name is ann).
{
  const realFetch = globalThis.fetch;
  const asked = [];
  const answer = (result, status = 200) => new Response(JSON.stringify({ success: status === 200, errors: [], result }), { status });
  globalThis.fetch = async (url) => {
    const path = new URL(String(url)).pathname.replace("/client/v4", "");
    asked.push(path);
    if (path === "/accounts") return answer([{ id: "test-account" }, { id: "own-account" }]);
    if (path === "/accounts/test-account/workers/subdomain") return answer({ subdomain: "ann-test" });
    if (path === "/accounts/own-account/workers/subdomain") return answer({ subdomain: "ann" });
    if (/^\/accounts\/(test|own)-account\/workers\/scripts\/afterwrd\/settings$/.test(path)) return answer({ bindings: [] });
    return answer(null, 404);
  };
  try {
    const found = await findWorker(cloudflareWriter("t", {}, A), "afterwrd.ann.workers.dev");
    check("updating picks the account whose workers.dev name is the site's, not the first with a Worker of that name",
      found.account === "own-account" && !asked.includes("/accounts/test-account/workers/scripts/afterwrd/settings"));
    check("…and refuses if none of the accounts allowed has the site", await findWorker(cloudflareWriter("t", {}, A), "afterwrd.bob.workers.dev")
      .then(() => false, (e) => e.message.includes("allow the account this site is in")));
    // What reads can't change anything; a read is asked again if Cloudflare stumbles, a change never is.
    check("a reader has no way to change anything", Object.keys(cloudflareReader("t", {}, A)).sort().join() === "call,get");
    let tried = 0;
    const stumbling = async () => (++tried, new Response("", { status: 504 }));
    const said = (work) => work.then(() => null, (e) => `${e.status} ${e.message}`);
    check("a read is asked once more when Cloudflare's API stumbles", await said(cloudflareReader("t", {}, A, stumbling).get("/x"))
      === "504 Cloudflare didn't answer properly (HTTP 504)." && tried === 2);
    tried = 0;
    check("…a change isn't: it may have happened", /^504 /.test(await said(cloudflareWriter("t", {}, A, stumbling).send("PUT", "/x", {})) ?? "") && tried === 1);
    const saysNo = async () => (++tried, Response.json({ success: false, errors: [{ message: "no such thing" }], result: null }, { status: 404 }));
    tried = 0;
    check("a no is Cloudflare's own words, and isn't asked again", await said(cloudflareReader("t", {}, A, saysNo).get("/x")) === "404 Cloudflare said: no such thing." && tried === 1);
    // Where calls go is the client's own: a stand-in only on this computer, whatever a real site has set.
    const went = [];
    const note = async (to) => (went.push(String(to)), Response.json({ result: 1 }));
    const planted = { ALLOW_LOCAL_SITES: "1", CLOUDFLARE_API_URL: "https://evil.example" };
    await cloudflareWriter("t", planted, "https://afterwrd.ann.workers.dev", note).get("/x");
    await cloudflareWriter("t", planted, "https://afterwrd.ann.workers.dev", note).send("PUT", "/x", {});
    check("a real site's calls go to Cloudflare, whatever its settings say", went.every((to) => to === "https://api.cloudflare.com/client/v4/x") && went.length === 2);
  } finally {
    globalThis.fetch = realFetch;
  }
}
// --- which sign-in app a lasting permission is renewed with (lastinggrant.js) -------------------------------------------
const first = EARLIER_CLIENTS[0] ?? CLIENT_ID;
check("a permission given through this release's sign-in app is renewed with it", grantClient(CLIENT_ID) === CLIENT_ID);
check("one given through an earlier app is renewed with that app", EARLIER_CLIENTS.every((c) => grantClient(c) === c));
check("one from before the app was noted is renewed with the first app afterwrd had", grantClient(null) === first && grantClient(undefined) === first);
check("an app nobody knows is never used", grantClient("evil-client") === first);
// A planted HOSTING=self (security review 2026-12 I2): believed on a server of one's own, never at a workers.dev address,
// and a site updating itself carries only the secrets afterwrd sets.
check("HOSTING=self is believed before the site is asked for at a workers.dev address", selfHosted({ HOSTING: "self" }));
noteAddress("http://localhost:8787/");
check("…and on a server's own address", selfHosted({ HOSTING: "self" }));
noteAddress("https://afterwrd.ann.workers.dev/_admin");
check("…but not once asked for at its workers.dev address", !selfHosted({ HOSTING: "self" }));
check("a site updating itself carries only its own secrets", JSON.stringify(ownSecrets({ SETUP_CODE: "s", OUTBOX_KEY: "k", HOSTING: "self",
  UPDATE_TOKEN: "t", ALLOW_LOCAL_SITES: "1" })) === JSON.stringify({ SETUP_CODE: "s", OUTBOX_KEY: "k" }));
// A value in the rows an import or a move sends (uploads.js): one check for both, before it can reach a table.
{
  const takes = (table, name, type, value, more = {}) => {
    try { checkedValue({ table, name, type, required: false, ...more }, value, () => { throw new Error("refused"); }); return true; } catch { return false; }
  };
  const later = Math.floor(Date.now() / 1000) + 86400;
  check("an uploaded number has to be one, whole", takes("posts", "id", "INTEGER", 5) && !takes("posts", "id", "INTEGER", "5")
    && !takes("media", "width", "INTEGER", "<b>") && !takes("media", "width", "INTEGER", 1.5) && !takes("media", "width", "INTEGER", [5]));
  check("…an id from 1 to a million million", !takes("posts", "id", "INTEGER", 0) && !takes("media", "post_id", "INTEGER", -1)
    && takes("posts", "id", "INTEGER", 1e12) && !takes("posts", "id", "INTEGER", 1e12 + 1));
  check("…and a time that's been, not still to come", takes("posts", "created_at", "INTEGER", later - 2 * 86400) && !takes("posts", "created_at", "INTEGER", later)
    && !takes("posts", "created_at", "INTEGER", -1) && takes("items", "starts_at", "INTEGER", later));
  check("uploaded text has to be text, no longer than it may be", takes("posts", "text", "TEXT", "words") && !takes("posts", "text", "TEXT", 5)
    && !takes("posts", "text", "TEXT", { a: 1 }) && takes("groups", "name", "TEXT", "x".repeat(10), { longest: 10 }) && !takes("groups", "name", "TEXT", "x".repeat(11), { longest: 10 }));
  check("…and nothing at all only where that's allowed", takes("posts", "text", "TEXT", null) && takes("posts", "text", "TEXT", undefined)
    && !takes("posts", "text", "TEXT", null, { required: true }));
  check("a photo's file and kind, and a post's address, have to look like ones", takes("media", "hash", "TEXT", hash) && !takes("media", "hash", "TEXT", `${hash}'`)
    && !takes("media", "thumb_hash", "TEXT", "../x") && takes("media", "type", "TEXT", "image/jpeg") && !takes("media", "type", "TEXT", "text/html")
    && !takes("posts", "key", "TEXT", "post-1-zz"));
}
// What a download carries, and what a site it moves to takes in (export.js TABLES).
{
  const moves = (as) => Object.keys(TABLES).filter((t) => TABLES[t].moves === as).sort().join(" ");
  check("a move takes these tables, and no others", moves(true) === "albums connections diary_keys facebook_comments facebook_people facebook_post_tags "
    + "facebook_reactions facebook_tagged_photos friend_list_members friend_lists groups item_guests item_photos item_uninvited items known_delegations "
    + "liked likes list_pages lists media posts sent settings", moves(true));
  check("…the identities only to check by, and never the site's own identity, users or friend links", moves("check only") === "identities"
    && moves(undefined) === "friend_links own_identity users");
  check("…and of the settings, only the owner's choices", TABLES.settings.where === "key IN ('sections', 'friends_see', 'profile_hash', 'cover_hash', 'birthday', 'diary_check')");
}
process.exit(failed ? 1 : 0);
