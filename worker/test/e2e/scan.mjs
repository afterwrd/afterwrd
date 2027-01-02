// The findings of an outside scan of the whole project (January 2027), each tried again on the real code bundled by run.sh,
// over a new site's database in memory. No browser, no network. The rest of them are in identities.mjs (a move whose old
// site has gone), friendchecks.mjs (the placeholder Worker) and labels.mjs (locking the diary in every tab).
import { DatabaseSync } from "node:sqlite";
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { crc32 as zcrc32 } from "node:zlib";
import { freshDatabase } from "../../scripts/schema.mjs";
const m = await import(pathToFileURL(`${process.env.OUT}/bundle.mjs`).href);
const { b64url, encode, fingerprintOf, fromB64url, newKeyPair, publicKeyText, sha256, statementsChallenge, concat, utf8 } = m.signed;

let failed = 0;
const check = (name, ok, detail = "") => { if (!ok) failed++; console.log(`${ok ? "PASS" : "FAIL"}  ${name}${ok || !detail ? "" : `  (${detail})`}`); };
const now = () => Math.floor(Date.now() / 1000);
const DAY = 86400;
const id = (c) => c.repeat(43);
globalThis.fetch = async () => { throw new Error("no network in this test"); };
console.error = () => {}; // (what these expect to go wrong is logged)

async function site(extra = {}) {
  const raw = freshDatabase();
  const total = () => raw.prepare("SELECT total_changes() AS t").get().t;
  const storage = {
    sql: { exec(text, ...params) {
      const before = total();
      const rows = raw.prepare(text).all(...params.map((p) => (p instanceof ArrayBuffer ? new Uint8Array(p) : p)));
      return { toArray: () => rows, one: () => rows[0], rowsRead: rows.length, rowsWritten: total() - before, columnNames: rows[0] ? Object.keys(rows[0]) : [] };
    } },
    transactionSync(fn) { raw.exec("BEGIN"); try { const r = fn(); raw.exec("COMMIT"); return r; } catch (e) { raw.exec("ROLLBACK"); throw e; } },
  };
  const env = { DB: m.local(storage), OUTBOX_KEY: "k", ...extra };
  const put = (table, row) => raw.prepare(`INSERT INTO ${table} (${Object.keys(row)}) VALUES (${Object.keys(row).map(() => "?")})`).run(...Object.values(row));
  const get = (sql, ...p) => raw.prepare(sql).get(...p);
  return { raw, env, put, get, storage };
}
const friend = (n, person, more = {}) => ({ id: n, origin: `https://friend${n}.example`, name: `Friend ${n}`, identity: person, created_at: 1, connected_at: 1, approved_at: 1, reached_at: 1, ...more });
const refusal = async (job) => { try { await job(); return null; } catch (e) { return e; } };

// --- people who sign --------------------------------------------------------------------------------------------------

function der(rawSig) {
  const int = (b) => { let i = 0; while (i < b.length - 1 && b[i] === 0) i++; b = b.subarray(i); return b[0] & 0x80 ? concat(new Uint8Array([0]), b) : b; };
  const r = int(rawSig.subarray(0, 32)), s = int(rawSig.subarray(32));
  return concat(new Uint8Array([0x30, r.length + s.length + 4, 2, r.length]), r, new Uint8Array([2, s.length]), s);
}
async function person(origin, owner = null) {
  const kp = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"]);
  const jwk = await crypto.subtle.exportKey("jwk", kp.publicKey);
  const cose = concat(new Uint8Array([0xa5, 1, 2, 3, 0x26, 0x20, 1, 0x21, 0x58, 0x20]), fromB64url(jwk.x), new Uint8Array([0x22, 0x58, 0x20]), fromB64url(jwk.y));
  const passkey = { id: b64url(crypto.getRandomValues(new Uint8Array(16))), key: b64url(cose), origin };
  const sign = async (statements) => {
    const nonce = b64url(crypto.getRandomValues(new Uint8Array(24)));
    const client = utf8(JSON.stringify({ type: "webauthn.get", challenge: await statementsChallenge(nonce, statements), origin, crossOrigin: false }));
    const auth = concat(await sha256(utf8(new URL(origin).hostname)), new Uint8Array([5, 0, 0, 0, 0]));
    const sig = new Uint8Array(await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, kp.privateKey, concat(auth, await sha256(client))));
    return { credential: passkey.id, nonce, statements, response: { authenticatorData: b64url(auth), clientDataJSON: b64url(client), signature: b64url(der(sig)) } };
  };
  const hosting = await newKeyPair(true);
  const doc = encode({ v: 2, kind: "identity", seq: 0, prev: null, origin, passkeys: [passkey], recovery: await publicKeyText((await newKeyPair(true)).publicKey), hosting: await publicKeyText(hosting.publicKey) });
  const pid = await fingerprintOf("identity", doc);
  const browser = await newKeyPair();
  const key = await publicKeyText(browser.publicKey);
  const delegation = encode({ v: 2, kind: "delegation", person: pid, key, origin, expires: now() + 30 * DAY });
  return { id: pid, origin, hosting, owner, signs: { publicKey: key, privateKey: browser.privateKey }, key, sign,
    chain: [{ bytes: b64url(doc), sig: { passkey: await sign([await fingerprintOf("identity", doc)]) } }],
    delegation: { bytes: b64url(delegation), proof: await sign([pid, await fingerprintOf("delegation", delegation)]) } };
}
const knows = ({ put }, p, more = {}) => put("identities", { person: p.id, origin: p.origin, chain: JSON.stringify(p.chain), updated_at: 1, origin_checked_at: 1, ...more });
const record = async (by, fields, content) => {
  const made = await m.makeRecord({ author: by.id, ...fields }, content, by.signs);
  return { ...made, sent: { ...made.sent, stamp: await m.makeStamp(by.hosting.privateKey, made.fp, now()) } };
};
const ann = await person("https://ann.example");
const bob = await person("https://bob.example");

// --- a photo's id in an address -------------------------------------------------------------------------------------------
{
  const s = await site();
  knows(s, ann);
  const hash = "a".repeat(64);
  const files = { hash, thumb_hash: hash };
  const src = { kind: "friend", id: 1, person: ann.id, host: ann.id, origin: ann.origin, column: "connection_id" };
  const link = `${ann.origin}/files/${hash}?exp=9999999999&sig=${id("b")}`;
  const post = async (item) => {
    const photo = { item, ...files, width: 3, height: 3, size: 3, type: "image/jpeg" };
    const r = await record(ann, { kind: "item", host: ann.id, item: undefined, seen: null, prev: null }, { type: "post", text: "Hello", photos: [photo] });
    return m.keepFrom(s.env, src, { id: r.fp, sent: r.sent, taken: now(), content: { photos: [{ ...photo, src: link, thumbSrc: link }] }, changed_at: now(), comments: 0 }, { [ann.key]: ann.delegation });
  };
  const good = await post(id("g"));
  check("a friend's photo is kept with their post", good?.content.photos.length === 1, JSON.stringify(good?.content));
  const bad = await post("../../../connections/5/disconnect#");
  check("a friend's photo whose id isn't one isn't kept", bad && bad.content.photos.length === 0, JSON.stringify(bad?.content));
  check("…(and their post is)", bad?.content.text === "Hello");
  const view = readFileSync(new URL("../../src/views/items.js", import.meta.url), "utf8");
  check("…and no page puts a photo's id into an address as it came", !/\/items\/\$\{m\.item\}/.test(view));
}

// --- a post's photos that aren't a list ------------------------------------------------------------------------------------
{
  const P = (n) => ({ item: id(n), hash: n });
  const made = async (content) => m.itemFromList(id("i"), { author: ann.id, content: "{}" }, [{ n: 1, fp: id("i"), taken: 1, sent: (await record(ann, { kind: "item", host: ann.id, seen: null, prev: null }, content)).sent }], null);
  check("photos that aren't a list are none", JSON.stringify(JSON.parse((await made({ type: "post", text: "x", photos: {} })).content).photos) === "[]");
  const first = (await record(ann, { kind: "item", host: ann.id, seen: null, prev: null }, { type: "post", text: "x", photos: [P("a"), P("b")] }));
  const change = async (photos) => record(ann, { kind: "change", host: ann.id, item: first.fp, seen: { n: 1, h: id("h") }, prev: first.fp }, { photos });
  const after = async (photos) => JSON.parse(m.itemFromList(first.fp, { author: ann.id, content: "{}" }, [{ n: 1, fp: first.fp, taken: 1, sent: first.sent }, { n: 2, fp: id("c"), taken: 2, sent: (await change(photos)).sent }], null).content).photos;
  check("a change to them can take one out", JSON.stringify(await after([P("b")])) === JSON.stringify([P("b")]));
  check("…but not put in something that isn't one of them", JSON.stringify(await after([null, P("z"), { ...P("a"), hash: "other" }])) === JSON.stringify([P("a")]));
}

// --- blocking someone with two connections -----------------------------------------------------------------------------------
{
  const s = await site();
  const me = id("m"), them = id("t");
  s.put("connections", friend(1, them)); s.put("connections", friend(2, them)); s.put("connections", friend(3, id("o")));
  await m.handleBlocks(new Request("https://me.example/_admin/blocks", { method: "POST", body: new URLSearchParams({ person: them, name: "T" }) }), s.env, new URL("https://me.example/_admin/blocks"));
  check("blocking someone ends every connection they have, and nobody else's", JSON.stringify(s.raw.prepare("SELECT id FROM connections").all().map((r) => r.id)) === "[3]");
  check("…and they're blocked", s.get("SELECT COUNT(*) AS n FROM blocks WHERE person = ?", them).n === 1, me);
}
{
  const s = await site();
  knows(s, bob);
  s.put("connections", friend(1, bob.id, { origin: bob.origin }));
  const url = "https://me.example/_p/items?since=0";
  const call = async () => m.friendCalling(new Request(url, { headers: await m.signCall({ method: "GET", url, body: null, person: bob.id, from: bob.origin, privateKey: bob.hosting.privateKey }) }), s.env, new URL(url), { waitUntil() {} });
  const before = await call();
  s.put("blocks", { person: bob.id, name: "Bob", created_at: 1 });
  const after = await call();
  check("a connection left to someone blocked gets nothing", before.connection?.id === 1 && after.status === 401, `${before.status} ${after.status}`);
}

// --- a session signed out while its request was still coming ------------------------------------------------------------------
{
  const s = await site();
  s.put("users", { id: 1, name: "Me", created_at: 1 });
  s.put("sessions", { token_hash: "s1", user_id: 1, expires_at: now() + DAY, credential_id: "c" });
  const url = new URL("https://me.example/");
  const link = () => refusal(() => m.createDeviceLink(s.env, url, 1, 3600, { session: "s1" }));
  const sub = { endpoint: "https://fcm.googleapis.com/fcm/send/x", keys: { p256dh: b64url(new Uint8Array(65).fill(4)), auth: b64url(new Uint8Array(16)) } };
  const push = () => refusal(() => m.addDevice(s.env, sub, { id: 1, session_credential: "c", session_hash: "s1" }, "https://me.example"));
  const [a, b] = [await link(), await push()];
  check("a device that's signed in can add another, and turn notifications on", !a && !b, `${a?.message} ${b?.message}`);
  s.raw.exec("DELETE FROM sessions; DELETE FROM device_links; DELETE FROM push_devices");
  check("…one signed out since can't", (await link())?.status === 401 && (await push())?.status === 401
    && s.get("SELECT (SELECT COUNT(*) FROM device_links) + (SELECT COUNT(*) FROM push_devices) AS n").n === 0);
  check("…and setting up, with no session, still gets its link", !(await refusal(() => m.createDeviceLink(s.env, url, 1))));
}

// --- a new device can't become the first one -----------------------------------------------------------------------------------
{
  const s = await site();
  const t = now() - 400 * DAY;
  s.put("users", { id: 1, name: "Me", created_at: t });
  const key = (k, at) => s.put("credentials", { id: k, user_id: 1, public_key: "k", counter: 0, transports: "[]", created_at: at });
  key("first", t + 60); key("new1", now() - 50); key("new2", now() - 40);
  const can = async (c) => (await m.newDevices(s.env.DB, { id: 1, session_credential: c })).canConfirm;
  check("the first device can say a new one was them; the new one can't", (await can("first")) && !(await can("new1")));
  s.raw.exec("DELETE FROM credentials WHERE id = 'first'");
  const left = await m.newDevices(s.env.DB, { id: 1, session_credential: "new1" });
  check("…not even once the older ones are deleted", !left.canConfirm && left.devices.length === 1, JSON.stringify(left));
  const fresh = await site();
  fresh.put("users", { id: 1, name: "Me", created_at: now() - 30 });
  fresh.put("credentials", { id: "first", user_id: 1, public_key: "k", counter: 0, transports: "[]", created_at: now() - 10 });
  check("…and on a site just set up, its first device isn't new", (await m.newDevices(fresh.env.DB, { id: 1, session_credential: "first" })).canConfirm);
}

{
  // Self-hosted: the first link ran out, and `owner` gave another.
  const s = await site();
  s.put("users", { id: 1, name: "Me", created_at: now() - 7200 });
  await m.SERVER_TOOLS.owner(s.env, "https://me.example", {});
  s.put("credentials", { id: "first", user_id: 1, public_key: "k", counter: 0, transports: "[]", created_at: now() });
  check("…nor on a self-hosted one whose first link ran out", (await m.newDevices(s.env.DB, { id: 1, session_credential: "first" })).canConfirm);
  const at = s.get("SELECT created_at FROM users").created_at;
  s.raw.exec("UPDATE users SET created_at = 5");
  await m.SERVER_TOOLS.owner(s.env, "https://me.example", {});
  check("…but a link for another device, once it has one, changes nothing", at > now() - 60 && s.get("SELECT created_at FROM users").created_at === 5);
}

// --- what the owner sent, as other hosts tell it --------------------------------------------------------------------------------
{
  const s = await site();
  const item = id("p"), fp = id("f");
  s.put("sent", { fp, host: bob.id, item, kind: "comment", record: "{}", created_at: 1, state: null, next_at: 5 });
  const entries = [{ n: 1, fp: item, state: "ok" }, { n: 2, fp, state: "removed", removedBy: ann.id }];
  const as = (host) => m.compareThread(s.env, { where: { connection: { id: 1 } }, host, list: item, entries, me: id("m"), askedAt: now() });
  await as(ann.id);
  check("one host's thread changes nothing about what another was sent", s.get("SELECT state, next_at FROM sent").state === null && s.get("SELECT next_at FROM sent").next_at === 5);
  await as(bob.id);
  check("…the host itself still does", s.get("SELECT state FROM sent").state === "removed", s.get("SELECT state FROM sent").state);
}
{
  const s = await site();
  knows(s, ann);
  s.put("own_identity", { id: 1, person: ann.id, chain: JSON.stringify(ann.chain), created_at: 1 });
  const post = await record(ann, { kind: "item", host: ann.id, seen: null, prev: null }, { type: "post", text: "Mine" });
  const there = await record(ann, { kind: "comment", host: bob.id, item: id("p"), seen: { n: 1, h: id("h") }, prev: null }, { text: "Not sent" });
  const claim = (r, list) => m.compareMine(s.env, { connection: { id: 1 } }, bob.id, { records: [{ fp: r.fp, list, taken: now() - 2 * DAY, sent: r.sent }], delegations: { [ann.key]: ann.delegation } });
  const forged = () => s.get("SELECT COUNT(*) AS n FROM notices WHERE kind = 'forged'").n;
  await claim(post, post.fp);
  check("a friend handing back the owner's own post raises no alarm", forged() === 0);
  await claim(there, id("q"));
  check("…nor a comment said to be on another list", forged() === 0);
  await claim(there, id("p"));
  check("…one really signed for that friend's site, never sent, still does", forged() === 1, String(forged()));
}

// --- who's in a group, when the group doesn't answer ------------------------------------------------------------------------------
{
  const s = await site();
  s.put("groups", { id: 1, origin: "https://group.example", remote_id: 1, name: "G", joined_at: 1, created_at: 1, role: "member" });
  s.put("group_member_cache", { group_id: 1, name: "G", origins: JSON.stringify([bob.origin]), checked_at: now() - 2 * 3600 });
  const ask = () => m.reasonFor(s.env, bob.origin, { group: "https://group.example", id: 1 });
  const first = await ask();
  await new Promise((r) => setTimeout(r, 50));
  check("an old list of members isn't made fresh by asking for a new one", first === null && (await ask()) === null);
  check("…though it's noted as asked, so it isn't asked for again at once", s.get("SELECT asked_at, checked_at FROM group_member_cache").asked_at > now() - 60 && s.get("SELECT checked_at FROM group_member_cache").checked_at < now() - 3600);
  s.raw.prepare("UPDATE group_member_cache SET checked_at = ?").run(now() - 10);
  check("…and a fresh one counts", (await ask())?.kind === "group");
}

// --- naming the address a friend is moving to ---------------------------------------------------------------------------------------
{
  const s = await site();
  const TO = "https://bob-new.example";
  const newKey = await newKeyPair(true);
  const doc = m.signed.decode(fromB64url(bob.chain[0].bytes));
  const next = encode({ ...doc, seq: 1, prev: bob.id, origin: TO, hosting: await publicKeyText(newKey.publicKey) });
  s.put("identities", { person: bob.id, origin: bob.origin, chain: JSON.stringify([...bob.chain, { bytes: b64url(next), sig: {} }]), updated_at: 1, origin_checked_at: 1, moving_to: TO, moving_at: now() + DAY });
  s.put("connections", friend(1, bob.id, { origin: bob.origin }));
  const url = "https://me.example/_p/items?since=0";
  const as = async (headers) => (await m.friendCalling(new Request(url, { headers }), s.env, new URL(url))).status;
  const stranger = await as({ "Afterwrd-From": "https://nobody.example" });
  check("naming the address a friend is moving to gets what any stranger gets", (await as({ "Afterwrd-From": TO })) === stranger && stranger === 401);
  check("…their own new site is told it's early", (await as(await m.signCall({ method: "GET", url, body: null, person: bob.id, from: TO, privateKey: newKey.privateKey }))) === 409);
}

// --- sent, taken back and sent again ---------------------------------------------------------------------------------------------------
{
  const s = await site();
  s.put("connections", friend(1, ann.id));
  const src = { id: 1, column: "connection_id" };
  const tell = () => m.keepNotice(s.env.DB, { kind: "mention", fp: id("f"), connection: 1, item: id("i"), target: id("i"), actor: "Ann", text: "Hi", author: ann.id });
  const shown = () => s.get("SELECT COUNT(*) AS n FROM notices WHERE dismissed_at IS NULL").n;
  const first = await tell();
  await s.env.DB.batch(m.forgetCopy(s.env.DB, src, id("i"), { notice: "delete" }));
  const gone = shown();
  const again = await tell();
  check("something sent, taken back and sent again is told of once", first === true && gone === 0 && again === false && shown() === 1, `${first} ${gone} ${again} ${shown()}`);
  check("…and its words went while it was gone, and are back", s.get("SELECT text FROM notices").text === "Hi");
}

// --- events ----------------------------------------------------------------------------------------------------------------------------
{
  const s = await site();
  const event = (title, more = {}) => ({ title, starts_at: now() + 5 * DAY, ends_at: null, all_day: 0, time_zone: "Europe/London", place: null, ...more });
  const src = { kind: "friend", id: 1, column: "connection_id", tag: "f1", page: "/friend/1", name: "Ann", host: ann.id };
  const apply = async (kind, title, n, more) => {
    const row = s.get("SELECT content, tally FROM copies");
    const got = { record: { kind, item: id("e"), seen: { n, h: id("h") } }, content: { event: event(title, more), text: title } };
    await m.applyEventChange({ env: s.env, url: new URL("https://me.example/"), work: { waitUntil() {} }, me: { person: id("m") } }, src, { copy: row, got, entry: { taken: now(), fp: id(String(n)) }, actor: "Ann" });
    return JSON.parse(s.get("SELECT content FROM copies").content);
  };
  s.put("connections", friend(1, ann.id));
  s.put("copies", { id: id("e"), connection_id: 1, author: ann.id, record: "{}", content: JSON.stringify({ text: "", event: event("One") }), created_at: 1, changed_at: 1 });
  const two = await apply("change", "Two", 4);
  const old = await apply("change", "One", 1);
  check("…with the version answers to it name", two.version === id("4") && old.version === id("4"), `${two.version} ${old.version}`);
  check("a change to an event is taken, and an older one sent again isn't", two.event.title === "Two" && old.event.title === "Two", `${two.event.title} ${old.event.title}`);
  await apply("calloff", "", 6);
  check("…nor does any change bring back one that's off", (await apply("change", "Three", 9)).event.cancelled === true);
}
{
  // In a group: an admin calls off what the group's owner added, which the group itself would never take.
  const s = await site();
  const group = await person("https://group.example");
  const admin = bob;
  for (const p of [group, ann, admin]) knows(s, p);
  const details = { title: "Picnic", starts_at: now() + 5 * DAY, ends_at: null, all_day: 0, time_zone: "Europe/London", place: null };
  const keep = async (writer, owner) => {
    const first = await record(writer, { kind: "item", host: group.id, seen: null, prev: null }, { type: "event", text: "", event: details });
    const off = await record(admin, { kind: "calloff", host: group.id, item: first.fp, seen: { n: 1, h: id("h") }, prev: null, about: first.fp, role_at: { n: 1, h: id("h") } });
    return m.keepFrom(s.env, { kind: "group", id: 1, host: group.id, origin: group.origin, column: "group_id" }, { id: first.fp, sent: first.sent, taken: now(), content: { type: "event", text: "", event: details },
      records: [{ n: 2, fp: off.fp, taken: now(), sent: off.sent }], changed_at: now(), comments: 0 }, { [ann.key]: ann.delegation, [admin.key]: admin.delegation }, { owner, admins: new Set([admin.id]) });
  };
  const first = await record(ann, { kind: "item", host: group.id, seen: null, prev: null }, { type: "event", text: "", event: details });
  s.put("copies", { id: first.fp, group_id: 1, author: ann.id, record: "{}", content: JSON.stringify({ text: "Newer", event: { ...details, title: "Newer" }, event_seen: 9, version: id("n") }), created_at: 1, changed_at: 1 });
  const stale = await m.keepFrom(s.env, { kind: "group", id: 1, host: group.id, origin: group.origin, column: "group_id" }, { id: first.fp, sent: first.sent, taken: now(), content: { type: "event", text: "", event: details },
    version: first.fp, records: [], changed_at: now(), comments: 0 }, { [ann.key]: ann.delegation }, { owner: ann.id, admins: new Set() });
  check("an older copy of an event leaves the newer one, its version with it", stale?.content.event.title === "Newer" && stale.content.version === id("n"), JSON.stringify(stale?.content));
  const members = await keep(ann, id("o"));
  check("an admin can call off a member's event", members?.content.event?.cancelled === true, JSON.stringify(members?.content));
  const owners = await keep(ann, ann.id);
  check("…but not one the group's owner added", owners?.content.event && !owners.content.event.cancelled, JSON.stringify(owners?.content));
}

// --- a friend's birthday post, once a year ------------------------------------------------------------------------------------------------
{
  const s = await site();
  const today = new Date();
  knows(s, ann);
  s.put("connections", friend(1, ann.id, { birthday: JSON.stringify({ on: true, post: true, month: today.getUTCMonth() + 1, day: today.getUTCDate() }) }));
  const post = async () => {
    const r = await m.makeRecord({ kind: "item", author: ann.id, host: ann.id }, { type: "birthday", year: today.getUTCFullYear(), month: today.getUTCMonth() + 1, day: today.getUTCDate() },
      { publicKey: await publicKeyText(ann.hosting.publicKey), privateKey: ann.hosting.privateKey });
    const kept = await m.keepFrom(s.env, { kind: "friend", id: 1, person: ann.id, host: ann.id, origin: ann.origin, column: "connection_id" }, { id: r.fp, sent: r.sent, taken: now(), content: {}, changed_at: now(), comments: 0 }, {});
    await kept?.statement.run();
    return Boolean(kept);
  };
  const [one, two] = [await post(), await post()];
  check("a friend's site can put up one birthday post a year, not two", one && !two, `${one} ${two}`);
}

// --- members who've moved, and admins who aren't any more ------------------------------------------------------------------------------------
{
  const s = await site();
  const moved = await person("https://moved.example");
  knows(s, moved, { moving_to: moved.origin }); // (the identity already names the new address: it's in effect)
  const member = { id: 9, identity: moved.id, origin: "https://old.example" };
  check("a member who's moved isn't called at their old address when the new one can't be confirmed", (await m.followMove(s.env, member)) === false && member.origin === "https://old.example");
  const served = encode({ v: 2, kind: "x", chain: moved.chain, owner: null, settled: 1 });
  const was = globalThis.fetch;
  globalThis.fetch = async () => new Response(served);
  check("…and someone just removed, with no row left, is told at their new one", (await m.followMove(s.env, member)) === true && member.origin === moved.origin, member.origin);
  globalThis.fetch = was;
  s.put("reports", { id: "r".repeat(20), item: id("i"), about: id("a"), author: ann.id, reason: "illegal", reporter: bob.id, copy: "{}", created_at: 1 });
  const note = (role) => m.groupNoteFor(s.env, { kind: "report", fp: "r".repeat(20), item: id("i") }, { id: 1, role });
  check("a report goes to an admin, not to someone who was one when it was queued", (await note("admin"))?.kind === "report" && (await note("member")) === null);
}

// --- the signed list of releases, checked by two runs at once -----------------------------------------------------------------------------------
{
  const s = await site();
  const stale = await m.autoState(s.env.DB);
  const take = (seq, hash) => m.listForward(s.env.DB, { seq, hash }, stale);
  const answers = [await take(7, "seven"), await take(6, "six"), await take(7, "other"), await take(7, "seven"), await take(8, "eight")];
  check("an older list, or another of the same number, is refused whatever the caller last read", JSON.stringify(answers) === "[true,false,false,true,true]", JSON.stringify(answers));
  check("…and the newest stays noted", (await m.autoState(s.env.DB)).listSeq === 8);
}

// --- putting away one friend's finding ----------------------------------------------------------------------------------------------------------------
{
  const s = await site();
  const found = (n, by, version) => s.put("checked", { id: n, connection_id: by, name: `F${by}`, version, checked_at: n, problems: '["code"]' });
  found(1, 1, "0.0.1"); found(2, 2, "9.9.9"); found(3, 1, "0.0.1");
  const away = await m.failureAway(s.env.DB, 3);
  const left = await m.lastFailure(s.env.DB);
  check("putting away one friend's old finding leaves another friend's", away && left?.id === 2, JSON.stringify(left));
  s.raw.exec("UPDATE settings SET value = '2' WHERE key = 'check_failure_away'; DELETE FROM checked WHERE id = 3");
  check("…and what an earlier version put away stays away", (await m.lastFailure(s.env.DB)) === null);
}

// --- the recovery copy of the diary's key, while a new code waits to take effect ----------------------------------------------------
{
  const s = await site();
  const doc = m.signed.decode(fromB64url(ann.chain[0].bytes));
  const code = doc.recovery, later = await publicKeyText((await newKeyPair(true)).publicKey);
  const next = encode({ ...doc, seq: 1, prev: ann.id, recovery: later });
  const chain = [...ann.chain, { bytes: b64url(next), sig: { passkey: await ann.sign([await fingerprintOf("identity", next)]) } }];
  s.put("own_identity", { id: 1, person: ann.id, chain: JSON.stringify(chain), created_at: 1 });
  s.put("identity_seen", { fp: await fingerprintOf("identity", next), first_seen: now() });
  s.put("identity_seen", { fp: ann.id, first_seen: 1 });
  const lock = async (credential) => (await m.handleDiaryKeys(new Request("https://me.example/_admin/diary/keys", { method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ kind: "recovery", credential, wrapped: b64url(new Uint8Array(60)), check: id("c") }) }), s.env)).status;
  const [one, two, back] = [await lock(code), await lock(later), await lock(code)];
  check("the diary's key is locked with the code, then with the new one that's waiting", one === 200 && two === 200, `${one} ${two}`);
  check("…and can't be swapped back to the old one", back === 400, String(back));
}

// --- photo files ------------------------------------------------------------------------------------------------------------------------------------------------
{
  const objects = new Map();
  const s = await site();
  const raw = s.raw;
  s.env.MEDIA = { idFromName: (n) => n, get: (n) => {
    if (!objects.has(n)) {
      const db = new DatabaseSync(":memory:");
      objects.set(n, new m.MediaStore({ id: { name: n }, storage: { sql: { exec(text, ...p) {
        if (/CREATE TABLE/.test(text)) { db.exec(text); return { toArray: () => [], rowsWritten: 0 }; }
        const st = db.prepare(text);
        if (/^\s*SELECT/.test(text)) { const rows = st.all(...p); return { toArray: () => rows }; }
        return { toArray: () => [], rowsWritten: Number(st.run(...p.map((x) => (x instanceof ArrayBuffer ? new Uint8Array(x) : x))).changes) };
      } } } }, { OUTBOX_KEY: "k" }));
    }
    return objects.get(n);
  } };
  crypto.DigestStream ??= class { constructor() { const parts = []; let done; this.digest = new Promise((r) => { done = r; }); this.getWriter = () => ({ write: async (c) => { parts.push(c.slice()); }, close: async () => done(await crypto.subtle.digest("SHA-256", concat(...parts))) }); } };
  const bytes = utf8("a photo");
  const hash = [...await sha256(bytes)].map((b) => b.toString(16).padStart(2, "0")).join("");
  const shard = s.env.MEDIA.get(`shard-${hash[0]}`);
  const upload = () => shard.fetch(new Request(`https://media/${hash}`, { method: "PUT", body: bytes, headers: { "Afterwrd-Key": "k", "Content-Type": "image/jpeg" } }));
  const there = () => shard.has("k", [hash]).length === 1;
  check("a photo's file is stored", (await upload()).status === 200 && there());
  check("…and can't be read, replaced or wiped but with the site's key", ["store", "receive", "serve"].every((name) => shard[name] === undefined)
    && (await shard.fetch(new Request(`https://media/${hash}`))).status === 403);
  // Someone else's post takes the same photo just as the last one using it goes.
  const remove = shard.remove.bind(shard);
  let first = true;
  shard.remove = (...a) => {
    if (first) { first = false; raw.prepare("INSERT INTO media (source, path, kind, hash, thumb_hash) VALUES ('afterwrd', 'p', 'photo', ?, ?)").run(hash, hash); return upload().then(() => remove(...a)); }
    return remove(...a);
  };
  await m.removeUnusedFiles(s.env, [hash]);
  check("a file that's used again while it's being cleared away stays", there());
  raw.exec("DELETE FROM media");
  // Uploads that never stop: what couldn't be deleted is noted, and goes the next time.
  const real = shard.remove;
  shard.remove = () => null;
  await m.removeUnusedFiles(s.env, [hash]);
  const noted = s.get("SELECT COUNT(*) AS n FROM unused_files").n;
  shard.remove = real;
  check("…one that couldn't be cleared away for other uploads is noted", there() && noted === 1);
  await m.removeUnusedFiles(s.env, []);
  check("…and goes the next time, its note with it", !there() && s.get("SELECT COUNT(*) AS n FROM unused_files").n === 0);
  await upload();
  await m.removeUnusedFiles(s.env, [hash]);
  check("…and goes once nothing uses it", !there());
  const notes = () => s.get("SELECT COUNT(*) AS n FROM unused_files").n;
  const photo = { hash, thumb_hash: hash, width: 10, height: 10, size: 7 };
  // Storage failing as it's deleted: noted already, so it goes the next time.
  await upload();
  shard.remove = () => { throw new Error("No."); };
  await m.removeUnusedFiles(s.env, [hash]);
  check("one whose storage fails is noted all the same", there() && notes() === 1);
  // Noted from before, and being added again: kept, whatever's deleted meanwhile, until it's in its album.
  shard.remove = real;
  check("…and when it's added again", (await m.checkPhotos(s.env, [photo])) === null);
  await m.removeUnusedFiles(s.env, []);
  await m.removeUnusedFiles(s.env, [hash]);
  check("…it isn't deleted before it's in its album", there() && notes() === 1);
  await s.env.DB.batch(m.addPhotos(s.env.DB, [photo], {}));
  check("…when its note goes", there() && notes() === 0);
  raw.exec("DELETE FROM media");
  // Added again just as it's about to be deleted: whether it's stored is asked after it was looked up.
  let asked = false;
  shard.remove = async (...a) => { if (!asked) { asked = true; await m.checkPhotos(s.env, [photo]); } return real(...a); };
  await m.removeUnusedFiles(s.env, [hash]);
  check("…nor if it's added just as it's being deleted", there() && notes() === 1);
  raw.exec("DELETE FROM unused_files");
  // Found to be used, then noted again by someone else as the last thing using it goes: their note stays.
  raw.prepare("INSERT INTO media (source, path, kind, hash, thumb_hash) VALUES ('afterwrd', 'p', 'photo', ?, ?)").run(hash, hash);
  shard.remove = () => null;
  const db = s.env.DB;
  const prepare = db.prepare.bind(db);
  let second = null;
  db.prepare = (sql) => {
    if (sql.startsWith("DELETE FROM unused_files WHERE (hash, mark)") && !second) { raw.exec("DELETE FROM media"); raw.exec("UPDATE unused_files SET mark = 'theirs'"); second = true; }
    return prepare(sql);
  };
  await m.removeUnusedFiles(s.env, [hash]);
  db.prepare = prepare;
  check("…and a note made again meanwhile stays", second && notes() === 1);
  // One storage object failing: the others' files still go.
  shard.remove = real;
  const other = s.env.MEDIA.get(`shard-${hash[0] === "0" ? "1" : "0"}`);
  other.mark = () => { throw new Error("No."); };
  const theirs = (hash[0] === "0" ? "1" : "0").repeat(64);
  await m.removeUnusedFiles(s.env, [hash, theirs]);
  check("storage that fails doesn't hold up the rest", !there() && notes() === 1 && Boolean(s.get(`SELECT 1 AS n FROM unused_files WHERE hash = '${theirs}'`)));
  delete other.mark;
  await upload();
  raw.prepare("INSERT OR REPLACE INTO unused_files (hash, mark) VALUES (?, 'zz')").run(hash);
  for (let i = 0; i < 250; i++) raw.prepare("INSERT OR REPLACE INTO unused_files (hash, mark) VALUES (?, 'a')").run(i.toString(16).padStart(64, "0"));
  // A group emptied with files still to be deleted, more than are looked at in one go.
  shard.remove = real;
  await m.emptyGroup(s.env);
  check("a group that's emptied deletes those too", !there() && notes() === 0);
}

// --- a download changed before it's brought over ----------------------------------------------------------------------------------------------------------------------
{
  const s = await site();
  const [good, other, post, photo] = [id("g"), id("o"), id("p"), id("f")];
  s.put("connections", friend(1, good)); s.put("connections", friend(2, other));
  s.put("items", { id: post, type: "post", author: ann.id, author_last: id("z"), content: JSON.stringify({ type: "post", text: "", photos: [{ item: photo, hash: "h1" }] }), audience: "invited", created_at: 1, changed_at: 1 });
  s.put("items", { id: photo, type: "photo", author: ann.id, author_last: id("z"), content: JSON.stringify({ type: "photo", hash: "h1" }), audience: "friends", created_at: 1, changed_at: 1 });
  s.put("item_guests", { item: post, connection_id: 2, person: good, added_at: 1 });
  s.put("media", { id: 1, source: "afterwrd", path: "p", kind: "photo", hash: "h1" }); // its link to the photo taken out
  const from = { person: ann.id, chain: [], state: { current: { origin: "https://me.example" }, pending: null, history: [] } };
  const all = m.identityStatements(new URL("https://me.example/"), from).map(([sql, ...params]) => ({ sql, params }))
    .filter(({ sql }) => /^\s*(DELETE FROM item_photos|INSERT OR IGNORE INTO item_photos|UPDATE media|DELETE FROM item_guests)/.test(sql) && !sql.includes("move_people"));
  for (const { sql, params } of all) s.raw.prepare(sql).run(...params);
  check("an invitation that opens the post to someone else is dropped", s.get("SELECT COUNT(*) AS n FROM item_guests").n === 0);
  check("which post a photo is in comes from the post itself", s.get("SELECT post, position FROM item_photos WHERE photo = ?", photo)?.post === post);
  check("…and so does which file is its", s.get("SELECT item_id FROM media").item_id === photo);
}

// --- bringing in a Facebook download --------------------------------------------------------------------------------------------------------------------------------------
{
  const said = (t) => { const a = m.actionIn(t); return a && [a.actor, a.verb, a.own ?? a.owner, a.kind, a.group].join("|"); };
  const cases = [["Sam Taylor commented on Ann Example's photo.", "Sam Taylor|commented on|Ann Example|photo|"], ["Sam Taylor replied to his own comment.", "Sam Taylor|replied to|his|comment|"],
    ["Sam Taylor liked a post.", "Sam Taylor|liked||post|"], ["Sam commented on St Mary's School's link in Some Group.", "Sam|commented on|St Mary's School|link|Some Group"],
    ["Sam likes things.", null], ["Sam reacted to James' life event.", "Sam|reacted to|James|life event|"]];
  for (const [title, want] of cases) check(`read from a title: ${title}`, said(title) === want, String(said(title)));
  const t0 = performance.now();
  for (const n of [39, 2000]) m.actionIn("a liked b's photo in ".repeat(n));
  m.actionIn(`${" liked".repeat(80)}${"'s ".repeat(150)}`);
  check("…and one made to keep the page busy doesn't", performance.now() - t0 < 200, `${(performance.now() - t0).toFixed(0)} ms`);

  const entry = (size, says = size) => ({ filename: "f", uncompressedSize: says, sent: 0, async getData(stream) {
    const w = stream.getWriter();
    for (let left = size; left > 0; left -= 1000) { this.sent += 1000; await w.write(new Uint8Array(Math.min(1000, left)).fill(65)); }
    await w.close();
  } });
  check("a file in a zip is unpacked", (await m.unzipped(entry(2500), 3000)).size === 2500);
  const lying = entry(1_000_000, 10);
  check("…one that says it's small and isn't, only so far", (await refusal(() => m.unzipped(lying, 3000))) && lying.sent < 10_000, String(lying.sent));
  const big = entry(1_000_000);
  check("…and its first bytes without the rest", (await m.unzippedStart(big, 12)).length === 12 && big.sent < 10_000, String(big.sent));
}

// --- where a photo was taken, inside its file ------------------------------------------------------------------------------------------------------------------------------
{
  const text = (s) => Uint8Array.from(s, (c) => c.charCodeAt(0));
  /** Whether a PNG's `kind` part has the right checksum (zlib's own). */
  const pngSound = (bytes, kind) => {
    const at = Buffer.from(bytes).indexOf(kind), view = new DataView(bytes.buffer), size = view.getUint32(at - 4);
    return view.getUint32(at + 4 + size) === zcrc32(bytes.subarray(at, at + 4 + size));
  };
  const be16 = (n) => new Uint8Array([n >> 8, n & 255]), be32 = (n) => new Uint8Array([n >>> 24, (n >> 16) & 255, (n >> 8) & 255, n & 255]);
  // EXIF: which way up (6), then a pointer to a GPS directory holding a latitude kept further on.
  const tiff = concat(text("MM"), be16(42), be32(8), be16(2), be16(0x0112), be16(3), be32(1), be16(6), be16(0), be16(0x8825), be16(4), be32(1), be32(38), be32(0),
    be16(1), be16(2), be16(5), be32(3), be32(56), be32(0), text("SECRETLATITUDE0123456789"));
  const seg = (marker, data) => concat(new Uint8Array([0xff, marker]), be16(data.length + 2), data);
  const scan = concat(new Uint8Array([0xff, 0xda, 0, 2]), text("picture itself"), new Uint8Array([0xff, 0xd9]));
  const jpeg = (...segs) => new Blob([concat(new Uint8Array([0xff, 0xd8]), ...segs, scan)], { type: "image/jpeg" });
  const clean = async (blob, type) => { const r = await m.withoutPlace(blob, type); return { ...r, same: r.blob === blob, text: new TextDecoder("latin1").decode(await r.blob.arrayBuffer()) }; };
  const exif = seg(0xe1, concat(text("Exif\0\0"), tiff));
  const one = await clean(jpeg(exif, seg(0xe1, text("http://ns.adobe.com/xap/1.0/\0<x exif:GPSLatitude='51,30N'/>"))), "image/jpeg");
  check("a JPEG loses where it was taken", !one.text.includes("SECRET") && !one.text.includes("51,30N"));
  check("…and keeps which way up it goes, and its picture", one.text.includes(String.fromCharCode(1, 0x12, 0, 3, 0, 0, 0, 1, 0, 6)) && one.text.includes("picture itself"));
  const two = await clean(jpeg(seg(0xe0, text("JFIF\0")), seg(0xfe, text("A nice comment"))), "image/jpeg");
  check("…one that doesn't say is left exactly as it is", two.same && two.looked);
  const chunk = (kind, data) => concat(be32(data.length), text(kind), data, be32(0));
  const png = await clean(new Blob([concat(text("\x89PNG\r\n\x1a\n"), chunk("IHDR", new Uint8Array(13)), chunk("eXIf", tiff), chunk("IDAT", text("pixels")), chunk("IEND", new Uint8Array(0)))]), "image/png");
  check("a PNG loses it too", !png.text.includes("SECRET") && png.text.includes("pixels"));
  const box = (kind, ...data) => { const d = concat(...data); return concat(be32(d.length + 8), text(kind), d); };
  const after = (...rest) => new Blob([concat(text("\x89PNG\r\n\x1a\n"), chunk("IHDR", new Uint8Array(13)), chunk("IDAT", text("pixels")), chunk("IEND", new Uint8Array(0)), ...rest)]);
  check("…so does one with a place after the picture's end", !(await clean(after(chunk("tEXt", text("Location\0London"))), "image/png")).text.includes("London"));
  check("…or in another picture after it", !(await clean(after(text("\x89PNG\r\n\x1a\n"), chunk("tEXt", text("Location\0London"))), "image/png")).text.includes("London"));
  const filmed = (words) => concat(box("ftyp", text("isom\0\0\0\0isommp41")), box("free", new Uint8Array(4)), box("moov", box("udta", words)), box("mdat", text("frames of the film")));
  check("…or in a film after it", !(await clean(after(filmed(box("\xa9xyz", text("\0\x12\x15\xc7+51.5007-000.1246/")))), "image/png")).text.includes("51.5007"));
  check("…whose film stays if it doesn't say where", (await clean(after(filmed(box("name", text("A day out")))), "image/png")).same);
  check("…nor words after it that are packed", !(await clean(after(chunk("gAMA", be32(1)), chunk("iTXt", concat(text("XML:com.adobe.xmp\0"), new Uint8Array([1, 0, 0, 0]), text("PACKED")))), "image/png")).text.includes("PACKED"));
  const extra = await clean(after(chunk("tEXt", text("Title\0A nice day")), text("and something else")), "image/png");
  check("…and what's there that doesn't say where stays", extra.same && extra.looked);
  const film = concat(box("ftyp", text("isom")), box("moov", box("mvhd", new Uint8Array(4)), box("udta", box("\xa9xyz", text("\0\x12\x15\xc7+51.5007-000.1246/")))), box("mdat", text("frames")));
  const mp4 = await clean(new Blob([film]), "video/mp4");
  check("a video loses it, with nothing in it moved", !mp4.text.includes("51.5007") && mp4.text.length === film.length && mp4.text.includes("frames"));
  const fill = await clean(jpeg(concat(new Uint8Array([0xff, 0xff]), exif)), "image/jpeg");
  check("a JPEG with filling before its notes loses it too", !fill.text.includes("SECRET") && fill.looked);
  const iptc = (field) => seg(0xed, concat(text("Photoshop 3.0\0" + "8BIM"), new Uint8Array([4, 4, 0, 0, 0, 0, 0, 14, 0x1c, 2, field, 0, 9]), text("10 Ann St")));
  check("…so does one that says so in IPTC's numbered fields", !(await clean(jpeg(iptc(92)), "image/jpeg")).text.includes("Ann St"));
  check("…whose other fields stay, as Facebook's own do", (await clean(jpeg(iptc(40)), "image/jpeg")).same);
  check("…and one with another picture, or a film, after it", !(await clean(new Blob([await jpeg(seg(0xe0, text("JFIF\0"))).arrayBuffer(), await jpeg(exif).arrayBuffer()]), "image/jpeg")).text.includes("SECRET"));
  const bad = await clean(jpeg(seg(0xe1, text("Exif\0\0badheader")), exif), "image/jpeg");
  check("one whose first notes can't be read loses it from the rest, and is said so", !bad.text.includes("SECRET") && !bad.looked && bad.text.includes("picture itself"));
  const cut = await clean(new Blob([concat(new Uint8Array([0xff, 0xd8, 0xff, 0xe1, 0xff, 0xff]), tiff)]), "image/jpeg");
  check("one that can't be read through is said so", cut.same && !cut.looked);
  const words = (kind, data) => new Blob([concat(text("\x89PNG\r\n\x1a\n"), chunk("IHDR", new Uint8Array(13)), chunk(kind, data), chunk("IDAT", text("pixels")), chunk("IEND", new Uint8Array(0)))]);
  check("a PNG's packed notes go, as they can't be read", !(await clean(words("iTXt", concat(text("XML:com.adobe.xmp\0"), new Uint8Array([1, 0, 0, 0]), text("PACKED"))), "image/png")).text.includes("PACKED"));
  check("…its plain ones that don't say where stay", (await clean(words("iTXt", concat(text("Title\0"), new Uint8Array([0, 0, 0, 0]), text("A nice day"))), "image/png")).same);
  check("…and its camera's notes keep which way up it goes, their checksum put right", png.text.includes(String.fromCharCode(1, 0x12, 0, 3, 0, 0, 0, 1, 0, 6)) && pngSound(new Uint8Array(await (await m.withoutPlace(words("eXIf", tiff), "image/png")).blob.arrayBuffer()), "eXIf"));
  // XMP kept in the notes as far into the file as the GPS part is into the notes (the file's 8 + 25 + 8 bytes before them).
  const ahead = 41;
  const apart = 8 + 2 + 2 * 12 + 4 + 4;
  const both = concat(text("MM"), be16(42), be32(8), be16(2), be16(0x02bc), be16(1), be32(8), be32(apart), be16(0x8825), be16(4), be32(1), be32(apart + ahead), be32(0),
    new Uint8Array(4), text("A title!"), new Uint8Array(ahead - 8), be16(1), be16(2), be16(5), be32(3), be32(apart + ahead + 18), be32(0), text("SECRETLATITUDE0123456789"));
  check("one whose GPS part is as far in as its XMP is in the file loses both", !(await clean(words("eXIf", both), "image/png")).text.includes("SECRET"));
  // Thousands of long values, each starting just after the last.
  const lots = 30_000;
  const long = new Uint8Array(14 + lots * 12 + 1_000_000).fill(0x61);
  const lv = new DataView(long.buffer);
  long.set(text("MM")); lv.setUint16(2, 42); lv.setUint32(4, 8); lv.setUint16(8, lots);
  for (let i = 0; i < lots; i++) { const e = 10 + i * 12; lv.setUint16(e, 0x02bc); lv.setUint16(e + 2, 1); lv.setUint32(e + 4, 900_000); lv.setUint32(e + 8, 14 + lots * 12 + i); }
  const t1 = performance.now();
  await m.withoutPlace(words("eXIf", long), "image/png");
  check("one with thousands of long notes over each other doesn't keep the page busy", performance.now() - t1 < 2000, `${(performance.now() - t1).toFixed(0)} ms`);
  // Thousands of pointers at the same GPS part, and values said to be as long as the file.
  const many = 20_000;
  const busy = new Uint8Array(8 + 2 + many * 12 + 4 + 2 + many * 12 + 4);
  const bv = new DataView(busy.buffer);
  busy.set(text("MM")); bv.setUint16(2, 42); bv.setUint32(4, 8); bv.setUint16(8, many);
  const gpsAt = 8 + 2 + many * 12 + 4;
  for (let i = 0; i < many; i++) { bv.setUint16(10 + i * 12, 0x8825); bv.setUint16(12 + i * 12, 4); bv.setUint32(14 + i * 12, 1); bv.setUint32(18 + i * 12, gpsAt); }
  bv.setUint16(gpsAt, many);
  for (let i = 0; i < many; i++) { const e = gpsAt + 2 + i * 12; bv.setUint16(e, 2); bv.setUint16(e + 2, 1); bv.setUint32(e + 4, 0xffffff); bv.setUint32(e + 8, 8); }
  const t0 = performance.now();
  await m.withoutPlace(words("eXIf", busy), "image/png");
  check("one made to keep the page busy doesn't", performance.now() - t0 < 1000, `${(performance.now() - t0).toFixed(0)} ms`);
  check("a kind it can't look inside is said so", !(await clean(new Blob([text("GIF89a")]), "image/gif")).looked);
}

// --- a group's side: its members list, its reports, and clearing up after someone ---------------------------------------------------
{
  const hosting = await newKeyPair(true);
  const doc = encode({ v: 2, kind: "identity", seq: 0, prev: null, origin: "https://group.example", passkeys: [], hosting: await publicKeyText(hosting.publicKey), owner: ann.id });
  const gid = await fingerprintOf("identity", doc);
  const chain = [{ bytes: b64url(doc), sig: { passkey: await ann.sign([gid]) } }];
  const delegations = { [ann.key]: ann.delegation, [bob.key]: bob.delegation };
  const group = { id: gid, origin: "https://group.example", chain };
  const g = await site(); // the group's own site
  const s = await site(); // a member's
  for (const where of [g, s]) { knows(where, ann); knows(where, bob); knows(where, group); }
  g.put("own_identity", { id: 1, person: gid, chain: JSON.stringify(chain), created_at: 1 });
  g.raw.prepare("INSERT OR REPLACE INTO settings (key, value) VALUES ('hosting_key', ?)").run(b64url(await crypto.subtle.exportKey("pkcs8", hosting.privateKey)));
  const self = { person: gid, privateKey: hosting.privateKey };
  const states = new Map();
  for (const p of [ann, bob]) states.set(p.id, await m.readIdentity(p.chain.map((c) => ({ bytes: fromB64url(c.bytes), sig: c.sig })), () => 1, now()));
  const lookups = { identityOf: async (p) => states.get(p) ?? null, delegationOf: async (key) => delegations[key] ?? null };
  const take = async (by, fields, content, group_) => {
    const r = await m.makeRecord({ author: by.id, host: gid, ...fields }, content, by.signs);
    const answer = await m.takeRecord(g.env.DB, { sent: { ...r.sent, stamp: await m.makeStamp(by.hosting.privateKey, r.fp, now()) }, host: self, lookups, taken: now(), ...(group_ && { group: group_ }) });
    if (answer.refused) throw new Error(`${fields.kind}: ${answer.refused}`);
    return r.fp;
  };
  const upTo = async (list) => { const r = g.get("SELECT n, head FROM lists WHERE id = ?", list); return Number(r.n) ? { n: Number(r.n), h: String(r.head) } : null; };

  // Bob joins and is let in; Ann removes him.
  g.put("lists", { id: gid, owner: ann.id, n: 0, head: "", created_at: 1 });
  const joined = await take(bob, { kind: "join", item: gid, seen: null, prev: null }, { name: "Bob" });
  const letIn = await take(ann, { kind: "approve", item: gid, seen: await upTo(gid), prev: null, about: joined });
  const whole = async () => ({ "afterwrd:list": { ...(await m.readList(g.env.DB, gid, { host: self, whole: true })), group: gid, owner: ann.id, delegations } });
  const before = await whole();
  await take(ann, { kind: "remove", item: gid, seen: await upTo(gid), prev: letIn, about: joined });
  const after = await whole();
  const row = { id: 1, identity: gid, origin: "https://group.example" };
  const roleOf = async (answer) => (await m.checkedMembers(s.env, row, async () => answer)).rules.roleOf(bob.id);
  check("a member's site reads who's in the group", (await roleOf(before)) === "member" && (await roleOf(after)) === null);
  check("…and a list from before someone was removed, genuinely signed, isn't taken", (await refusal(() => roleOf(before)))?.message.includes("isn't the one this site saw before"));
  check("…which leaves what it knew alone", (await roleOf(after)) === null);

  // Ann's post, and Bob's comment on it.
  const rules = { owner: ann.id, admin: () => false };
  const post = await take(ann, { kind: "item" }, { type: "post", text: "Hello" }, rules);
  const comment = await take(bob, { kind: "comment", item: post, seen: await upTo(post), prev: null }, { text: "Words" }, rules);
  g.put("items", { id: post, type: "post", author: ann.id, author_last: post, content: '{"type":"post","text":"Hello"}', audience: "group", created_at: 1, changed_at: 1 });
  for (let i = 0; i < 20; i++) g.put("reports", { id: `r${i}`, item: post, about: comment, author: bob.id, reason: "spam", copy: "null", created_at: 1 });
  const report = (reporter) => m.takeReport(g.env, { reporter, reporterName: "X", body: { item: post, about: comment, reason: "spam" }, refuse: async () => null });
  const extra = await report(id("w"));
  g.raw.exec("UPDATE reports SET handled_at = 1 WHERE id = 'r0'");
  const counted = await report(id("v"));
  check("one more report of something already reported 20 times tells nobody again", extra.again === true && extra.id === "r0" && !counted.again && !counted.error, JSON.stringify([extra, counted]));

  // Bob wrote on 2,300 other things since (nothing left on them to clear), which all sort first.
  g.raw.exec("BEGIN");
  for (let i = 0; i < 2300; i++) {
    const list = `-${String(i).padStart(42, "-")}`;
    g.put("items", { id: list, type: "post", author: ann.id, author_last: list, content: "{}", audience: "group", created_at: 1, changed_at: 1 });
    g.put("authored", { fp: `f${i}`, author: bob.id, list, n: 2, taken: 1 });
  }
  g.raw.exec("COMMIT");
  const cleared = await m.clearUp(g.env, bob.id);
  const entry = (await m.listEntries(g.env.DB, post)).find((e) => e.fp === comment);
  check("clearing up after someone removed gets to everything they wrote, however much", cleared.removed === 1 && cleared.more === false && !entry.sent, JSON.stringify(cleared));
}

// --- a group's posts, when one can't be read -----------------------------------------------------------------------------------------------
{
  const s = await site();
  const item = (n, tally) => ({ id: id(n), type: "post", author: ann.id, author_last: id(n), content: '{"type":"post","text":"x"}', audience: "group", created_at: 1, changed_at: 1, tally, list_n: 1, list_head: id("h") });
  const member = { id: 1, identity: bob.id };
  for (const n of ["a", "b"]) s.put("list_pages", { list: id(n), page: 0, entries: JSON.stringify([{ n: 1, fp: id(n), taken: 1, head: id("h"), sent: { record: "x" } }]) });
  const good = await m.memberItems(s.env, "https://group.example", [item("a", null), item("b", "{not json")], member);
  check("a group's post that can't be read is left out, and the rest sent", good.length === 1 && good[0].id === id("a"), JSON.stringify(good.map((g) => g.id)));
  const away = { ...s.env, DB: { prepare() { throw new Error("The database isn't answering."); } } };
  check("…but while the database isn't answering, nothing is, so the same posts are asked for again", Boolean(await refusal(() => m.memberItems(away, "https://group.example", [item("a", null)], member))));
}

// --- a mention found not to be what its writer said, sent again --------------------------------------------------------------------------
{
  const s = await site();
  const me = await person("https://me.example");
  for (const p of [ann, bob]) knows(s, p);
  s.put("own_identity", { id: 1, person: me.id, chain: JSON.stringify(me.chain), created_at: 1 });
  s.put("connections", friend(1, ann.id, { origin: ann.origin }));
  const item = id("p");
  const url = "https://me.example/_p/mention";
  const send = async () => {
    const r = await record(bob, { kind: "comment", host: ann.id, item, seen: { n: 1, h: id("h") }, prev: null, mentions: [me.id] }, { text: "Hi @Me", mentions: [{ name: "Me", person: me.id }] });
    const receipt = await m.signHead(ann.hosting.privateKey, { host: ann.id, list: item, n: 2, head: id("z") });
    const body = JSON.stringify({ v: 2, kind: "receipt", host: ann.id, item, sent: r.sent, receipt, delegation: bob.delegation });
    const call = async () => m.receiveReceipt(new Request(url, { method: "POST", body, headers: await m.signCall({ method: "POST", url, body: utf8(body), person: bob.id, from: bob.origin, privateKey: bob.hosting.privateKey }) }), s.env, new URL(url), { waitUntil() {} });
    await call();
    return { call, fp: r.fp };
  };
  const shown = () => s.get("SELECT COUNT(*) AS n FROM notices WHERE kind = 'mention'").n;
  const { call, fp } = await send();
  const told = shown();
  s.raw.prepare("UPDATE mention_receipts SET state = 'wrong' WHERE fp = ?").run(fp);
  s.raw.exec("DELETE FROM notices");
  await call();
  check("a mention found false isn't brought back by sending it again", told === 1 && shown() === 0, `${told} ${shown()}`);
  // Found false just after the one sent again was let through.
  s.raw.exec("UPDATE mention_receipts SET state = 'unchecked'");
  const prepare = s.env.DB.prepare.bind(s.env.DB);
  let between = false;
  s.env.DB.prepare = (sql) => {
    if (/^INSERT INTO notices/.test(sql) && !between) { between = true; s.raw.exec("UPDATE mention_receipts SET state = 'wrong'"); }
    return prepare(sql);
  };
  await call();
  s.env.DB.prepare = prepare;
  check("…even while it's being found so", between && shown() === 0, `${between} ${shown()}`);
}

// --- a friend's check, when one release's fingerprint can't be worked out ------------------------------------------------------------------------
{
  const said = m.servingMismatchSaid("9.9.8");
  const found = (more) => ({ site: "https://a.example", version: "9.9.8", code: "matches", servingMismatch: true, problems: [said], complete: true,
    versions: { checked: 1, unknown: [{ number: 3, at: 1, live: false }], more: false, from: 0 }, ...more });
  const other = m.whatsSure(found(), ["9.9.9"]);
  check("what's serving is still reported if it's another release's that can't be worked out", m.verdictOf(other) === "needs a look"
    && m.findingCodes(other).join() === "serving" && !other.complete, m.findingCodes(other).join());
  check("…but not if it's its own", m.verdictOf(m.whatsSure(found(), ["9.9.8"])) === "all good");
  const wired = m.whatsSure(found({ versions: { checked: 1, unknown: [{ number: 3, at: 1, live: false, wired: true }], more: false, from: 0 } }), ["9.9.8"]);
  check("…when anything else wrong still is", m.findingCodes(wired).join() === "upload", m.findingCodes(wired).join());
}

// --- the Worker a check makes for a moment ---------------------------------------------------------------------------------------------------
{
  const s = await site();
  const left = "afterwrd-fingerprint-0123456789abcdef";
  const note = () => s.get("SELECT value FROM settings WHERE key = 'fingerprint_worker'")?.value;
  const manifest = utf8(JSON.stringify({ compatibility_date: "2026-10-01", compatibility_flags: [], main_module: "index.js", modules: [] }));
  const sha = [...await sha256(manifest)].map((b) => b.toString(16).padStart(2, "0")).join("");
  const was = globalThis.fetch;
  globalThis.fetch = async () => new Response(manifest);
  const run = async (status) => {
    s.raw.prepare("INSERT OR REPLACE INTO settings (key, value) VALUES ('fingerprint_worker', ?)").run(left);
    const made = [];
    const cf = { send: async (method, path) => {
      if (method === "DELETE" && path.includes(left) && status) throw Object.assign(new Error("No."), { status });
      if (method === "PUT") made.push(path);
      if (method === "POST" && path.endsWith("/versions")) throw new Error("far enough");
      return {};
    } };
    await refusal(() => m.workOutFingerprint(s.env.DB, cf, "a".repeat(32), "https://releases.example", "9.9.9", { manifestSha256: sha, etag: null }));
    return made.length;
  };
  check("one left behind that can't be deleted is still noted, and no other made", (await run(503)) === 0 && note() === left, String(note()));
  check("…one that's already gone is forgotten, and the check goes on", (await run(404)) === 1 && note() === undefined, String(note()));
  globalThis.fetch = was;
}

// --- the installer, sent an older list of releases ---------------------------------------------------------------------------------------
{
  const pair = await crypto.subtle.generateKey({ name: "Ed25519" }, true, ["sign", "verify"]);
  const b64 = (b) => Buffer.from(b).toString("base64");
  const env = { ALLOW_LOCAL_SITES: "1", TEST_RELEASE_KEY: b64(await crypto.subtle.exportKey("raw", pair.publicKey)), SIGNATURES_URL: "http://127.0.0.1:1" };
  const releases = [{ version: "9.9.9", manifest_sha256: "a".repeat(64), signed_at: "2027-01-01T00:00:00Z", etag: "b".repeat(64) }];
  const serve = async (seq) => {
    const r = releases[0];
    const sign = async (t) => b64(await crypto.subtle.sign("Ed25519", pair.privateKey, utf8(t)));
    return JSON.stringify({ seq, releases, signature: await sign(`afterwrd releases\n${seq}\n${r.version} ${r.manifest_sha256} ${r.signed_at}\n`),
      signature2: await sign(`afterwrd releases 2\n${seq}\n${r.version} ${r.manifest_sha256} ${r.signed_at} ${r.etag}\n`) });
  };
  const was = globalThis.fetch;
  const ask = async (seq) => { const text = await serve(seq); globalThis.fetch = async () => new Response(text); return refusal(() => m.newestSigned({ env, url: new URL("http://127.0.0.1/"), testing: false })); };
  const own = JSON.parse(readFileSync(new URL("../../../signatures/index.json", import.meta.url), "utf8")).seq;
  const [older, same, newer, back] = [await ask(own - 1), await ask(own), await ask(own + 5), await ask(own)];
  globalThis.fetch = was;
  check("the installer takes its own list of releases or a newer one, never one older than it knows", older && !same && !newer && back, [older, same, newer, back].map((e) => e?.message ?? "taken").join(" | "));
}

console.log(failed ? `\n${failed} failed` : "\nAll passed.");
process.exit(failed ? 1 : 0);
