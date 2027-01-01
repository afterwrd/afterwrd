// Random input at the code that reads what strangers, friends and groups send. Each part starts from something real and
// spoils it, then holds the answer to one rule: nothing forged is believed, nothing unexpected is thrown, nothing takes
// long, and what comes out for a page is safe there. See README.md.
import { code, finish, fuzz, must, NASTY, NASTY_TEXT, person, spoil, spoilText } from "./lib.mjs";
const { b64url, decode, encode, fromB64url, utf8 } = code.signed;
const NOW = Math.floor(Date.now() / 1000);
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const ann = await person("https://ann.example", NOW), bob = await person("https://bob.example", NOW), eve = await person("https://eve.example", NOW);
const states = new Map([ann, bob, eve].map((p) => [p.id, p.state]));
const delegations = { ...ann.delegations, ...bob.delegations, ...eve.delegations };
const lookups = { identityOf: async (p) => states.get(p) ?? null, delegationOf: async (k) => delegations[k] ?? null };

// A record: only the very bytes, words and stamp its writer's side made may check.
const post = await ann.write({ kind: "item", host: ann.id }, { text: "Walk on Saturday?" }, NOW);
const entries = [{ n: 1, fp: post.fp, taken: NOW, sent: post.sent }];
entries[0].head = await code.headOf({ host: ann.id, list: post.fp, prev: "", n: 1, fp: post.fp, taken: NOW });
for (const [who, words] of [[bob, "Yes!"], [eve, "Me too"]]) {
  const last = entries.at(-1);
  const c = await who.write({ kind: "comment", host: ann.id, item: post.fp, seen: { n: last.n, h: last.head }, prev: null }, { text: words }, NOW);
  entries.push({ n: last.n + 1, fp: c.fp, taken: NOW, sent: c.sent, head: await code.headOf({ host: ann.id, list: post.fp, prev: last.head, n: last.n + 1, fp: c.fp, taken: NOW }) });
}
const real = new Map(entries.map((e) => [e.fp, JSON.stringify(decode(fromB64url(e.sent.content)))]));
const honest = (fp, content) => real.get(fp) === JSON.stringify(content);

await fuzz("record", async (r) => {
  const e = r.pick(entries);
  const got = await code.checkRecord(spoil(r, e.sent), { ...lookups, at: NOW });
  if (got) must(honest(got.fp, got.content), "a record nobody wrote was believed");
});
await fuzz("record-contents", async (r) => { // spoilt inside, with the old signature, or signed by someone else
  const e = r.pick(entries);
  const bytes = encode(spoil(r, decode(fromB64url(e.sent.record))));
  const sent = { ...e.sent, record: b64url(bytes), ...(r.chance(0.5) && { sig: await code.signed.signAs("record", eve.browser.privateKey, bytes) }) };
  const fp = await code.signed.fingerprintOf("record", bytes);
  if (r.chance(0.5)) sent.stamp = await code.makeStamp(eve.hosting, fp, NOW);
  const got = await code.checkRecord(sent, { ...lookups, at: NOW });
  if (got) must(honest(got.fp, got.content) || got.record.author === eve.id, "a record was believed to be someone else's");
});

// A conversation: a host that changes anything may hide or break it, never put words in someone's mouth.
const head = await code.signHead(ann.hosting, { host: ann.id, list: post.fp, n: entries.length, head: entries.at(-1).head });
await fuzz("conversation", async (r) => {
  const bad = r.chance(0.8) ? spoil(r, entries) : entries;
  const signedHead = bad === entries ? spoil(r, head) : head;
  if (!Array.isArray(bad)) return;
  const answer = await code.checkList({ host: ann.id, hostingKey: ann.hostingText, list: post.fp, entries: bad, signedHead, lookups, rules: code.makeRules({ host: ann.id, list: post.fp, owner: ann.id }) });
  for (const e of answer.entries) if (e.state === "ok") must(honest(e.fp, e.content), "a comment nobody wrote was shown");
  // ("failed": its stamp or its writer's identity left out. Said on the page, so nothing's hidden quietly.)
  if (!answer.problem) must(answer.entries.length === entries.length && answer.entries.every((e, i) => e.fp === entries[i].fp && ["ok", "failed"].includes(e.state)), "a changed conversation passed as whole");
});

// An identity: whatever's added or changed, the keys that count stay the person's own.
await fuzz("identity", async (r) => {
  const wire = ann.chain.map((d) => ({ bytes: b64url(d.bytes), sig: d.sig }));
  const was = decode(ann.chain[0].bytes);
  const next = encode(spoil(r, { ...was, seq: 1, prev: ann.id, ...(r.chance(0.5) && { hosting: eve.hostingText }), ...(r.chance(0.5) && { passkeys: [...was.passkeys, eve.pk.passkey] }) }));
  if (r.chance(0.7)) wire.push({ bytes: b64url(next), sig: { passkey: r.chance(0.5) ? ann.chain[0].sig.passkey : await eve.pk.sign([await code.signed.fingerprintOf("identity", next)]), recovery: r.pick(NASTY_TEXT) } });
  const chain = code.parseChain(r.chance(0.7) ? spoil(r, wire) : wire);
  const state = chain && (await code.chains.readIdentity(chain, () => 0, NOW));
  if (state?.id === ann.id) must(state.current.hosting === ann.hostingText && same(state.current.passkeys, was.passkeys) && !state.pending, "someone else's key was let into an identity");
});
await fuzz("delegation", async (r) => {
  const [key, d] = Object.entries(ann.delegations)[0];
  const contents = decode(fromB64url(d.bytes));
  const bytes = r.chance(0.5) ? encode(spoil(r, { ...contents, ...(r.chance(0.5) && { key: eve.browser.publicKey }) })) : fromB64url(d.bytes);
  const allowed = await code.chains.checkDelegation(bytes, r.chance(0.5) ? spoil(r, d.proof) : d.proof, ann.state, NOW);
  if (allowed) must(allowed === key, "a browser key nobody allowed was believed");
});

// A name.
const nameBytes = encode({ v: 2, kind: "profile", person: ann.id, name: "Ann Example", at: NOW });
const profile = { bytes: b64url(nameBytes), key: ann.browser.publicKey, signature: await code.signed.signAs("profile", ann.browser.privateKey, nameBytes), delegation: Object.values(ann.delegations)[0], stamp: await code.stampKept(ann.hosting, "profile", nameBytes, NOW) };
must(await code.checkProfile(profile, ann.state, NOW), "the real profile should check");
await fuzz("name", async (r) => {
  const got = await code.checkProfile(spoil(r, profile), ann.state, NOW);
  if (got) must(got.name === "Ann Example", "a name nobody signed was believed");
});

// A signed call: change the address, the method, the body or a header, and it isn't from her any more.
await fuzz("call", async (r) => {
  const method = r.pick(["GET", "POST"]), url = "https://bob.example/_p/items?since=5", body = method === "POST" ? utf8('{"a":1}') : null;
  const headers = await code.signCall({ method, url, body, person: ann.id, from: ann.origin, privateKey: ann.hosting, at: NOW });
  const call = { method, url, body, headers: new Headers(headers) };
  const what = r.below(5);
  if (what === 0) call.url = spoilText(r, url);
  if (what === 1) call.method = r.pick(["PUT", "DELETE", "post ", "", method === "GET" ? "POST" : "GET"]);
  if (what === 2) call.body = utf8(spoilText(r, '{"a":1}'));
  if (what === 3) { const k = r.pick(Object.keys(headers)); try { call.headers.set(k, spoilText(r, headers[k])); } catch { return; } }
  if (what === 4) call.headers.delete(r.pick(Object.keys(headers)));
  const who = await code.checkCall(call, { ownOrigin: "https://bob.example", hostingKeyOf: async (p) => states.get(p)?.current.hosting ?? null, at: NOW });
  if (!who) return;
  const target = (u) => { const x = new URL(u); return x.origin + x.pathname + x.search; };
  must(who.person === ann.id && who.from === ann.origin && target(call.url) === target(url) && call.method === method && same([...(call.body ?? [])], [...(body ?? [])])
    && Object.entries(headers).every(([k, v]) => call.headers.get(k) === new Headers({ x: v }).get("x")), "a changed call passed as signed");
});

// What a group says of itself.
const group = { context: { type: "Group", id: "https://g.example/_group/1", name: "Walkers", about: "We walk", attributedTo: { id: "https://ann.example/", name: "Ann" }, "afterwrd:people": [{ id: "https://bob.example/", name: "Bob", "afterwrd:person": bob.id }],
  "afterwrd:labels": ["Walks"], "afterwrd:albums": [{ id: "a".repeat(16), name: "Hills", "afterwrd:by": bob.id }], "afterwrd:pinned": [post.fp], "afterwrd:members": 2, "afterwrd:role": "member", "afterwrd:maxPhotos": 10 },
items: [{ id: "https://bob.example/", name: "Bob", "afterwrd:role": "admin", "afterwrd:member": 2, "afterwrd:person": bob.id }], "afterwrd:removed": [{ "afterwrd:person": eve.id, name: "Eve", "afterwrd:removedAt": "2026-12-01T00:00:00Z" }] };
for (const id of ["https://g.example/_group/1", "https://g.example/groups/1", "https://g.example/_group/1/", "https://g.example/"]) {
  try { code.parseGroupMembers({ ...group, context: { ...group.context, id } }, "https://g.example", 1, {}); group.context.id = id; group.ok = true; break; } catch {}
}
await fuzz("group", async (r) => {
  let g;
  try { g = code.parseGroupMembers(spoil(r, group), "https://g.example", 1, {}); } catch (error) { if (error.status === 502) return; throw error; }
  must(typeof g.group.name === "string" && g.group.name.length <= 300 && g.group.albums.every((a) => typeof a.name === "string") && g.group.labels.every((l) => typeof l === "string"), "a group's details weren't tidied");
  must(g.members.every((m) => typeof m.name === "string" && ["owner", "admin", "member"].includes(m.role) && (m.from === null || /^https:\/\//.test(m.from))), "a member's details weren't tidied");
});

// Words on a page: only links and highlighted names as markup, and the same words out as in.
const unescape = (s) => s.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&#34;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, "&");
await fuzz("words", async (r) => {
  let text = "Hello @Ann Example, see https://ann.example/a?b=1&c=2 or http://x.example.";
  for (let i = r.below(5); i >= 0; i--) text = spoilText(r, text);
  const names = Array.from({ length: r.below(4) }, () => ({ name: r.chance(0.5) ? "Ann Example" : r.pick([...NASTY, text.slice(r.below(20), 30)]) }));
  const out = String(code.linkify(text, names));
  const plain = out.replace(/<a href="https?:\/\/[^"<>\s]*" target="_blank" rel="noopener noreferrer">|<\/a>|<strong class="mention">|<\/strong>/g, "");
  must(!/[<>"']/.test(plain), "words became markup");
  must(unescape(plain) === text, "the words weren't the same on the page");
});

await fuzz("redirect", async (r) => {
  const here = new URL("https://ann.example/");
  let next = r.pick(["/friend/3", "/_auth/login", "//evil.example", "/posts?x=1#y", "https://evil.example/"]);
  for (let i = r.below(4); i > 0; i--) next = spoilText(r, next);
  const to = new URL(code.safeNext(next, here), here);
  must(to.origin === here.origin && !to.pathname.startsWith("/_auth/"), "sent to another site, or round to sign-in");
});
await fuzz("invite", async (r) => {
  let text = r.pick(["https://afterwrd.ann-example.workers.dev/f/k7mq2xrp4t", "ann-example k7mq2-xrp4t", "Join me! https://ann.example/_connect/" + "a".repeat(43) + " see you"]);
  for (let i = r.below(3); i >= 0; i--) text = spoilText(r, text);
  const got = code.readInvite(text, new URL("https://bob.example/"), {});
  if (!got.problem) must(new URL(got.origin).origin === got.origin && got.origin.startsWith("https://") && /^[\w-]{40,100}$/.test(got.token), "an invite led somewhere odd");
});

const event = { title: "Walk", starts_at: NOW + 86400, ends_at: NOW + 90000, all_day: 0, time_zone: "Europe/London", place: "The hill" };
await fuzz("event", async (r) => {
  const day = new Date(event.starts_at * 1000);
  const until = new Date(Date.now() + 90 * 86400e3).toISOString().slice(0, 10).replace(/-/g, "");
  const e = code.cleanEvent(spoil(r, { ...event, ...(r.chance(0.5) && { rrule: r.pick([`FREQ=WEEKLY;UNTIL=${until}`, `FREQ=MONTHLY;BYMONTHDAY=${day.getUTCDate()};UNTIL=${until}`]) }) }), { repeats: true });
  if (!e) return;
  code.eventWhen({ ends_at: null, ...e });
  must(code.occurrences(e).length <= 60, "too many dates");
  const ics = code.icsFile({ ends_at: null, ...e }, { uid: "x", url: "https://ann.example/", about: r.pick(NASTY_TEXT) });
  must(ics.split("\r\n").filter((l) => /^(BEGIN|END|UID|URL):/.test(l)).length === 6, "an event added lines to a calendar file");
});
await fuzz("event-form", async (r) => {
  const fields = { title: "Walk", start_date: "2027-03-28", start_time: "01:30", end_date: "2027-03-28", end_time: "03:30", zone: r.pick(["Europe/London", "Pacific/Apia", "America/Sao_Paulo"]), place: "x", repeat: "weekly", repeat_until: "2027-06-01" };
  for (let i = r.below(3); i >= 0; i--) { const k = r.pick(Object.keys(fields)); fields[k] = spoilText(r, fields[k]); }
  const got = code.readEventForm(new Map(Object.entries(fields)), "Europe/London", { repeats: true });
  if (got.event) { const { rrule, ...e } = got.event; must(code.cleanEvent({ ...e, ...(rrule && { rrule }) }, { repeats: true }), "a form made an event other sites would refuse"); }
});
await fuzz("poll", async (r) => { code.pollTrouble(spoil(r, { options: ["Yes", "No"], multiple: 0, closes_at: NOW + 1000 }), NOW); });

// A site's answer, whatever it is.
await fuzz("answer", async (r) => {
  const status = r.pick([200, 200, 302, 400, 401, 429, 500]);
  const body = r.chance(0.5) ? JSON.stringify(spoil(r, { error: "No", retry: 5, items: [1, 2] })) : spoilText(r, '{"items":[1,2],"error":"x"}');
  globalThis.fetch = async () => new Response(body, { status });
  try { const d = await code.fetchAnswer("https://bob.example", "/_p/items"); must(d && typeof d === "object" && !Array.isArray(d), "an answer wasn't an object"); }
  catch (error) { if (typeof error.status !== "number") throw error; must(error.message.length <= 300, "a refusal's words weren't cut short"); }
});
if (!group.ok) { console.log("FAIL  the real group should be read (so the group part tests nothing)"); process.exit(1); }
finish();
