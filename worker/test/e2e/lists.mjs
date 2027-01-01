// afterwrd 2's records and lists (docs/signed-conversations.md, section 2): src/signed/recordcheck.js, src/signed/lists.js and
// public/static/records.js, through the real code bundled by run.sh. Ann hosts a post; Bob and Cat write on it from
// their browsers (real browser keys, allowed by software passkeys). Then bad writers try their luck with the host, and a
// bad host tries its luck with readers.
import { pathToFileURL } from "node:url";
const { makeRules, signed, readIdentity, makeRecord, checkRecord: checkRecordAsIs, recordTrouble: recordTroubleAsIs, makeStamp, stampKeys, Rules, GroupRules, checkList, signHead, checkHead, PER_AUTHOR, EDIT_SECONDS, takeRecord: takeRecordAsIs, readList, local, MemberRules,
  forgetPeople, learnPeopleIn, signersIn, keepSentKeys, ensureSchema, Outbox, objectNamed, trimCopies, trimSource, actedOn, allowedFrom, countFrom, friendSource, groupSource,
  signedMember, withWork, sharePosts, shareAlbum, sharePhoto, shareAlbums, writesCheck, ARCHIVE, chargedTo, LIMITS, testLimits, measure, measured }
  = await import(pathToFileURL(`${process.env.OUT}/bundle.mjs`).href);
import { DatabaseSync } from "node:sqlite";
import { readFileSync } from "node:fs";
const { b64url, concat, decode, encode, fingerprintOf, fromB64url, newKeyPair, publicKeyText, recoveryKey, newRecoveryCode, sha256, signAs,
  statementsChallenge, utf8 } = signed;

let failed = 0;
const check = (name, ok, detail = "") => { if (!ok) failed++; console.log(`${ok ? "PASS" : "FAIL"}  ${name}${ok || !detail ? "" : `  (${detail})`}`); };
const NOW = 1_800_000_000;
const DAY = 86400;
const bytes = (a) => new Uint8Array(a);

// --- people: an identity each, a hosting key, and a browser key allowed by their passkey -----------------------------

function der(raw) {
  const int = (b) => { let i = 0; while (i < b.length - 1 && b[i] === 0) i++; b = b.subarray(i); return b[0] & 0x80 ? concat(bytes([0]), b) : b; };
  const r = int(raw.subarray(0, 32)), s = int(raw.subarray(32));
  const body = concat(bytes([0x02, r.length]), r, bytes([0x02, s.length]), s);
  return concat(bytes([0x30, body.length]), body);
}
async function softPasskey(origin) {
  const kp = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"]);
  const jwk = await crypto.subtle.exportKey("jwk", kp.publicKey);
  const cose = concat(bytes([0xa5, 0x01, 0x02, 0x03, 0x26, 0x20, 0x01, 0x21, 0x58, 0x20]), fromB64url(jwk.x), bytes([0x22, 0x58, 0x20]), fromB64url(jwk.y));
  const id = b64url(crypto.getRandomValues(new Uint8Array(16)));
  return {
    passkey: { id, key: b64url(cose), origin },
    async sign(statements) {
      const n = b64url(crypto.getRandomValues(new Uint8Array(24)));
      const challenge = await statementsChallenge(n, statements);
      const clientData = utf8(JSON.stringify({ type: "webauthn.get", challenge, origin, crossOrigin: false }));
      const authData = concat(await sha256(utf8(new URL(origin).hostname)), bytes([0x05]), bytes([0, 0, 0, 0]));
      const raw = new Uint8Array(await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, kp.privateKey, concat(authData, await sha256(clientData))));
      return { credential: id, nonce: n, statements, response: { authenticatorData: b64url(authData), clientDataJSON: b64url(clientData), signature: b64url(der(raw)) } };
    },
  };
}
const states = new Map();
const delegations = new Map();
const hostingOf = new Map(); // person -> their site's hosting key, which stamps what they send
async function person(origin) {
  const passkey = await softPasskey(origin);
  const hosting = await newKeyPair();
  const doc = encode({ v: 2, kind: "identity", seq: 0, prev: null, origin, passkeys: [passkey.passkey],
    recovery: (await recoveryKey(newRecoveryCode())).publicKey, hosting: await publicKeyText(hosting.publicKey) });
  const id = await fingerprintOf("identity", doc);
  const browser = await newKeyPair();
  const key = await publicKeyText(browser.publicKey);
  const delegation = encode({ v: 2, kind: "delegation", person: id, key, origin, expires: NOW + 30 * DAY });
  const proof = await passkey.sign([id, await fingerprintOf("delegation", delegation)]);
  const state = await readIdentity([{ bytes: doc, sig: { passkey: proof } }], () => 0, NOW);
  states.set(id, state);
  hostingOf.set(id, hosting.privateKey);
  delegations.set(key, { bytes: b64url(delegation), proof });
  return { id, origin, hosting, browser: { privateKey: browser.privateKey, publicKey: key }, state, passkey,
    chain: [{ bytes: b64url(doc), sig: { passkey: proof } }] };
}
const lookups = { identityOf: async (p) => states.get(p) ?? null, delegationOf: async (k) => delegations.get(k) ?? null };
// Every record needs its writer's site's stamp (recordcheck.js). Here a writer's site passes each record on as the host
// takes it, so one without is stamped by its writer's site at `at`, when it's taken or checked. One that says
// `stamp: undefined` is sent as it is: a host that dropped its stamp.
async function stamped(sent, at) {
  if (!sent || Object.hasOwn(sent, "stamp") || typeof sent.record !== "string") return sent;
  const bytes = fromB64url(sent.record);
  const key = hostingOf.get(decode(bytes)?.author);
  return key ? { ...sent, stamp: await makeStamp(key, await fingerprintOf("record", bytes), at) } : sent;
}
const checkRecord = async (sent, opts) => checkRecordAsIs(await stamped(sent, opts.at), opts);
const recordTrouble = async (sent, opts) => recordTroubleAsIs(await stamped(sent, opts.at), opts);
const takeRecord = async (db, opts) => takeRecordAsIs(db, { ...opts, sent: await stamped(opts.sent, opts.taken ?? NOW) });

const ann = await person("https://ann.example");
const bob = await person("https://bob.example");
const cat = await person("https://cat.example");

// --- Ann's site, hosting her post (what src/signed/lists.js's Rules let a host take) -----------------------------------------

class Host {
  constructor(owner) { this.owner = owner; this.entries = []; this.rules = null; this.list = null; }
  async take(sent, taken = NOW) {
    sent = await stamped(sent, taken);
    const got = await checkRecord(sent, { ...lookups, at: taken });
    if (!got) return { refused: "doesn't check" };
    if (!this.rules) { this.list = got.fp; this.rules = new Rules({ host: this.owner.id, list: got.fp, owner: got.record.author }); }
    const why = this.rules.refuse(got, taken);
    if (why) return { refused: why };
    const head = await this.rules.add({ fp: got.fp, taken, record: got.record, byHost: got.byHost });
    const entry = { n: this.rules.n, fp: got.fp, taken, head, sent };
    this.entries.push(entry);
    // A delete or removal: the record it names keeps only its fingerprint.
    if (got.record.kind === "delete" || got.record.kind === "remove") {
      const target = this.entries.find((e) => e.fp === got.record.about);
      if (target) delete target.sent;
    }
    return { entry, receipt: await signHead(this.owner.hosting.privateKey, { host: this.owner.id, list: this.list, n: entry.n, head }) };
  }
  point() { const e = this.entries.at(-1); return { n: e.n, h: e.head }; }
  async signed(n = this.entries.length) {
    return signHead(this.owner.hosting.privateKey, { host: this.owner.id, list: this.list, n, head: this.entries[n - 1].head });
  }
}
const writes = new Map(); // post and person -> fp of their newest record on that post
const mineOn = (host, who) => `${host.list}:${who.id}`;
async function write(who, host, fields, content, { seen = host.point(), prev = writes.get(mineOn(host, who)) ?? null, key = who.browser } = {}) {
  const made = await makeRecord({ author: who.id, host: host.owner.id, item: host.list, seen, prev, ...fields }, content, key);
  return made;
}
async function writeAndTake(who, host, fields, content, opts = {}, taken = NOW) {
  const made = await write(who, host, fields, content, opts);
  const answer = await host.take(made.sent, taken);
  if (!answer.refused) writes.set(mineOn(host, who), made.fp);
  return { ...answer, fp: made.fp };
}
const read = async (host, { entries = host.entries, signedHead, from = null, hostingKey = host.owner.state.current.hosting } = {}) =>
  checkList({ host: host.owner.id, hostingKey, list: host.list, rules: makeRules({ host: host.owner.id, list: host.list, owner: host.owner.id }), entries: structuredClone(entries),
    signedHead: signedHead ?? (await host.signed()), from, lookups });

// --- an honest conversation -----------------------------------------------------------------------------------------

const post = new Host(ann);
const item = await makeRecord({ kind: "item", author: ann.id, host: ann.id }, { text: "Walk on Saturday?" }, ann.browser);
const first = await post.take(item.sent);
check("Ann's site takes her post as the first entry, its id the record's fingerprint", first.entry?.n === 1 && post.list === item.fp);
const seenFirst = post.point();
const b1 = await writeAndTake(bob, post, { kind: "comment" }, { text: "Yes!" }, { seen: seenFirst });
const c1 = await writeAndTake(cat, post, { kind: "comment" }, { text: "Me too" }, { seen: seenFirst });
check("two people commenting at the same moment are both taken, neither asked to retry", b1.entry?.n === 2 && c1.entry?.n === 3, `${b1.refused} ${c1.refused}`);
check("…each given a receipt the host signed", (await checkHead(b1.receipt, { hostingKey: ann.state.current.hosting, host: ann.id, list: post.list }))?.n === 2);
const honest = await read(post);
check("a reader checks the whole list: every signature, every running fingerprint, the signed end",
  !honest.problem && honest.entries.length === 3 && honest.entries.every((e) => e.state === "ok") && honest.entries[1].content?.text === "Yes!",
  honest.problem);

// --- bad writers, at the host ----------------------------------------------------------------------------------------

const made = async (who, fields, content, opts) => (await post.take((await write(who, post, fields, content, opts)).sent)).refused;
check("a record saying it saw a list that never was is refused", (await made(bob, { kind: "comment" }, { text: "x" }, { seen: { n: 2, h: "x".repeat(43) } })) !== undefined);
check("…as is one claiming to have seen past the end", (await made(bob, { kind: "comment" }, { text: "x" }, { seen: { n: 9, h: post.point().h } })) !== undefined);
check("a record out of order (not following the writer's own last one) is refused", (await made(bob, { kind: "comment" }, { text: "x" }, { prev: null })) === "That's out of order.");
check("Bob can't write as Cat with his own key", (await made(cat, { kind: "comment" }, { text: "x" }, { key: bob.browser })) === "doesn't check");
const stranger = await newKeyPair();
check("…nor anyone with a key no one allowed", (await made(bob, { kind: "comment" }, { text: "x" }, { key: { privateKey: stranger.privateKey, publicKey: await publicKeyText(stranger.publicKey) } })) === "doesn't check");
const twice = await write(cat, post, { kind: "comment" }, { text: "again" });
await post.take(twice.sent); writes.set(mineOn(post, cat), twice.fp);
check("the same record sent twice is taken once", (await post.take(twice.sent)).refused === "duplicate");
const content = (await write(bob, post, { kind: "comment" }, { text: "original" })).sent;
content.content = b64url(encode({ text: "changed on the way" }));
check("content that isn't what the record signed is refused", (await post.take(content)).refused === "doesn't check");
// Bob edits his comment: fine within 15 minutes with no reply after it; not after Cat's, nor after 15 minutes.
const lone = new Host(ann);
await lone.take((await makeRecord({ kind: "item", author: ann.id, host: ann.id }, { text: "Edits" }, ann.browser)).sent);
const b2 = await writeAndTake(bob, lone, { kind: "comment" }, { text: "Teh walk" });
check("Bob can change his comment straight after", !(await writeAndTake(bob, lone, { kind: "edit", about: b2.fp }, { text: "The walk" }, {}, NOW + 60)).refused);
check("…but not after 15 minutes", (await writeAndTake(bob, lone, { kind: "edit", about: b2.fp }, { text: "The walks" }, {}, NOW + EDIT_SECONDS + 1)).refused === "It's too late to change that.");
await writeAndTake(cat, lone, { kind: "comment" }, { text: "Which walk?" }, {}, NOW + 120);
check("…nor once someone else has replied", (await writeAndTake(bob, lone, { kind: "edit", about: b2.fp }, { text: "The walk!" }, {}, NOW + 180)).refused === "Someone has replied since.");
check("nobody can change someone else's", (await writeAndTake(cat, lone, { kind: "edit", about: b2.fp }, { text: "Bob is wrong" }, {}, NOW + 200)).refused === "That isn't theirs.");
check("…or delete it", (await writeAndTake(cat, lone, { kind: "delete", about: b2.fp }, undefined, {}, NOW + 200)).refused === "That isn't theirs.");
check("…or remove it, unless it's their post or their site", (await writeAndTake(cat, lone, { kind: "remove", about: b2.fp }, undefined, {}, NOW + 200)).refused === "Only its owner or host can remove that.");
// Over the cap.
const capped = new Host(ann);
await capped.take((await makeRecord({ kind: "item", author: ann.id, host: ann.id }, { text: "Cap" }, ann.browser)).sent);
let refusedAt = null;
for (let i = 1; i <= PER_AUTHOR + 1 && !refusedAt; i++) {
  const r = await writeAndTake(bob, capped, { kind: "comment" }, { text: `${i}` });
  if (r.refused) refusedAt = i;
}
check(`one person can add ${PER_AUTHOR} entries to an item, not more`, refusedAt === PER_AUTHOR + 1, `refused at ${refusedAt}`);
const lastOfBob = writes.get(mineOn(capped, bob));
check("…but can always delete what's theirs, even then", !(await writeAndTake(bob, capped, { kind: "delete", about: lastOfBob }, undefined)).refused);
writes.set(mineOn(capped, ann), capped.list);
let ownRefused = null;
for (let i = 1; i <= PER_AUTHOR + 2 && !ownRefused; i++) ownRefused = (await writeAndTake(ann, capped, { kind: "change" }, { text: `Cap ${i}` })).refused ?? null;
check("…while the item's owner isn't held to it for changes to their own item", ownRefused === null, ownRefused);
check("…though their comments are", (await writeAndTake(ann, capped, { kind: "comment" }, { text: "One more" })).refused === "That's as many as anyone can add here.");

// --- a poll's voting ending (comments carry on) -------------------------------------------------------------------------

const poll = new Host(ann);
const asked = await makeRecord({ kind: "item", author: ann.id, host: ann.id }, { text: "Hills or canal?", poll: { options: ["Hills", "Canal"], multiple: 0 } }, ann.browser);
await poll.take(asked.sent);
writes.set(mineOn(poll, ann), asked.fp);
check("a vote is taken", !(await writeAndTake(bob, poll, { kind: "vote", version: asked.fp }, { choices: [0] })).refused);
check("only the poll's owner can end it", (await writeAndTake(bob, poll, { kind: "end" }, undefined)).refused === "Only its owner can end it.");
check("…which she does", !(await writeAndTake(ann, poll, { kind: "end" }, undefined)).refused);
check("then no more votes", (await writeAndTake(cat, poll, { kind: "vote", version: asked.fp }, { choices: [1] })).refused === "That poll has closed.");
check("…but comments carry on", !(await writeAndTake(cat, poll, { kind: "comment" }, { text: "Too late!" })).refused);
check("…and it can't end twice", (await writeAndTake(ann, poll, { kind: "end" }, undefined)).refused === "That's already ended.");
check("readers check it the same way", !(await read(poll)).problem);

// --- deleting, removing, closing --------------------------------------------------------------------------------------

const thread = new Host(ann);
const picnic = await makeRecord({ kind: "item", author: ann.id, host: ann.id }, { text: "Picnic" }, ann.browser);
await thread.take(picnic.sent);
writes.set(mineOn(thread, ann), picnic.fp); // her post is her first record on it
const t1 = await writeAndTake(bob, thread, { kind: "comment" }, { text: "Something I regret" });
const t2 = await writeAndTake(cat, thread, { kind: "comment" }, { text: "Something rude" });
const t3 = await writeAndTake(bob, thread, { kind: "delete", about: t1.fp }, undefined);
const t4 = await writeAndTake(ann, thread, { kind: "remove", about: t2.fp }, undefined);
check("Bob deletes his own; Ann removes Cat's from her post", !t3.refused && !t4.refused, `${t3.refused} ${t4.refused}`);
const after = await read(thread);
const stateOf = (fp) => after.entries.find((e) => e.fp === fp)?.state;
check("readers see one deleted and one removed by Ann, with their words gone for good, and the list still checks",
  !after.problem && stateOf(t1.fp) === "deleted" && stateOf(t2.fp) === "removed" && after.entries.find((e) => e.fp === t2.fp).removedBy === ann.id
  && !JSON.stringify(thread.entries).includes(b64url(utf8("regret"))), after.problem);
const t5 = await writeAndTake(cat, thread, { kind: "comment" }, { text: "Something else rude" });
const hostRemoves = await makeRecord({ kind: "remove", author: ann.id, host: ann.id, item: thread.list, seen: thread.point(), prev: null, about: t5.fp },
  undefined, { privateKey: ann.hosting.privateKey, publicKey: ann.state.current.hosting });
check("Ann's site can remove with its own hosting key too", !(await thread.take(hostRemoves.sent)).refused);
const closing = await writeAndTake(ann, thread, { kind: "close" }, undefined);
check("Ann closes it", !closing.refused, closing.refused);
check("…and nothing more is taken", (await writeAndTake(cat, thread, { kind: "comment" }, { text: "Late" })).refused === "This is closed.");
check("…nor can anyone but Ann close one", (await writeAndTake(bob, lone, { kind: "close" }, undefined)).refused === "Only its owner can close it.");

// --- a bad host, as readers see it ------------------------------------------------------------------------------------

const without = post.entries.filter((e) => e.n !== 2);
check("a list with an entry quietly dropped doesn't add up", (await read(post, { entries: without })).problem === "broken");
const swapped = structuredClone(post.entries);
[swapped[1], swapped[2]] = [swapped[2], swapped[1]];
check("…nor does one shown in a different order", (await read(post, { entries: swapped })).problem === "broken");
const emptied = structuredClone(post.entries);
delete emptied[1].sent;
const left = await read(post, { entries: emptied });
check("a comment's words withheld, with nothing signed saying why, is the host's doing: the list doesn't check (honest hosts only empty what a delete or removal names)",
  left.problem === "unexpected" && left.entries[1].state === "left-out", left.problem);
const reworded = structuredClone(post.entries);
reworded[1].sent.content = b64url(encode({ text: "Bob never said this" }));
const rew = await read(post, { entries: reworded });
check("a comment's words changed on the way: the host's doing, so the list doesn't check from there", rew.problem === "unexpected", rew.problem);
const stripped = structuredClone(post.entries);
delete stripped[1].sent.content;
check("…nor with its words stripped and the rest kept (a blank comment)", (await read(post, { entries: stripped })).problem === "unexpected");
const strangerSays = await makeRecord({ kind: "comment", author: "z".repeat(43), host: ann.id, item: post.list, seen: seenFirst, prev: null }, { text: "who?" }, bob.browser);
check("a comment by someone nobody here can judge is only hidden (a reader can't tell who's at fault)",
  (await recordTrouble(strangerSays.sent, { ...lookups, at: NOW })).why === "author");
const rebuilt = structuredClone(post.entries);
const forged = await makeRecord({ kind: "comment", author: bob.id, host: ann.id, item: post.list, seen: seenFirst, prev: null }, { text: "forged" }, ann.browser);
rebuilt[1].sent = forged.sent;
check("a different record put in an entry's place doesn't add up", (await read(post, { entries: rebuilt })).problem === "broken");
check("a head the host's key didn't sign doesn't add up", (await read(post, { signedHead: await signHead((await newKeyPair()).privateKey,
  { host: ann.id, list: post.list, n: post.entries.length, head: post.entries.at(-1).head }) })).problem === "broken");
check("…nor does a list cut short of its signed end", (await read(post, { entries: post.entries.slice(0, -1) })).problem === "broken");
const tail = await read(post, { entries: post.entries.slice(2), from: { n: 2, head: post.entries[1].head } });
check("a reader starting from a checkpoint checks only what's after it", !tail.problem && tail.entries.length === post.entries.length - 2, tail.problem);
check("…and one whose last point isn't in the list finds it doesn't add up",
  (await read(post, { entries: post.entries.slice(2), from: { n: 2, head: "y".repeat(43) } })).problem === "broken");
// A host taking something no honest host would: a comment after the post was closed.
const sneaked = structuredClone(thread.entries);
const late = await makeRecord({ kind: "comment", author: cat.id, host: ann.id, item: thread.list, seen: thread.point(), prev: t2.fp }, { text: "after close" }, cat.browser);
const lateFp = await fingerprintOf("record", fromB64url(late.sent.record));
const rules = new Rules({ host: ann.id, list: thread.list, owner: ann.id });
for (const e of thread.entries) await rules.add({ fp: e.fp, taken: e.taken, record: null });
const lateHead = await (await import(pathToFileURL(`${process.env.OUT}/bundle.mjs`).href)).headOf({ host: ann.id, list: thread.list,
  prev: thread.entries.at(-1).head, n: thread.entries.length + 1, fp: lateFp, taken: NOW });
sneaked.push({ n: thread.entries.length + 1, fp: lateFp, taken: NOW, head: lateHead, sent: await stamped(late.sent, NOW) });
const sneakRead = await read(thread, { entries: sneaked, signedHead: await signHead(ann.hosting.privateKey, { host: ann.id, list: thread.list, n: sneaked.length, head: lateHead }) });
check("a comment slipped in after closing is spotted, though the host signed it", sneakRead.problem === "unexpected", sneakRead.problem);

// A host sending thousands of entries with nothing in them (security review 2026-12 A2): each one emptied is looked up
// by what names it once, not by going through every entry for every one; and more than a list could ever hold is
// refused before any of it is checked.
{
  const list = "L".repeat(43);
  const build = async (count) => {
    const r = new Rules({ host: ann.id, list, owner: ann.id });
    const entries = [];
    for (let n = 1; n <= count; n++) {
      const fp = b64url(crypto.getRandomValues(new Uint8Array(32)));
      entries.push({ n, fp, taken: NOW, head: await r.add({ fp, taken: NOW, record: null }) });
    }
    return entries;
  };
  const checkAll = async (entries) => checkList({ host: ann.id, hostingKey: ann.state.current.hosting, list, rules: makeRules({ host: ann.id, list, owner: ann.id }), entries, lookups,
    signedHead: await signHead(ann.hosting.privateKey, { host: ann.id, list, n: entries.length, head: entries.at(-1).head }) });
  const full = await build(2010);
  let started = Date.now();
  const fullRead = await checkAll(full);
  const fullMs = Date.now() - started;
  check("A2: a list as long as one gets, every entry emptied with nothing saying why, is checked quickly (and not believed)",
    fullRead.problem === "unexpected" && fullRead.entries.length === 2010 && fullMs < 1000, `${fullRead.problem}, ${fullMs} ms`);
  const flood = await build(15_000);
  started = Date.now();
  const floodRead = await checkAll(flood);
  const floodMs = Date.now() - started;
  check("…and one longer than any list gets is refused before any of it is checked", floodRead.problem === "broken" && floodRead.entries.length === 0
    && floodMs < 200, `${floodRead.problem}, ${floodMs} ms`);
}

// A host spoiling a delete, or withholding what lets it be checked, so the words it deleted come back: spotted.
{
  const shed = new Host(ann);
  const opener = await makeRecord({ kind: "item", author: ann.id, host: ann.id }, { text: "Bonfire?" }, ann.browser);
  await shed.take(opener.sent);
  writes.set(mineOn(shed, ann), opener.fp);
  const comment = await write(bob, shed, { kind: "comment" }, { text: "Something Sam regrets" });
  const words = structuredClone(comment.sent);
  await shed.take(comment.sent);
  writes.set(mineOn(shed, bob), comment.fp);
  const unsaid = await writeAndTake(bob, shed, { kind: "delete", about: comment.fp }, undefined);
  check("(a comment, then its writer deletes it)", !unsaid.refused && !shed.entries[1].sent);
  // The host puts the words back, and spoils the delete so it doesn't count.
  const revived = structuredClone(shed.entries);
  revived[1].sent = words;
  revived[2].sent.sig = b64url(new Uint8Array(64));
  check("a delete whose signature the host spoiled doesn't bring its words back: spotted", (await read(shed, { entries: revived })).problem === "unexpected");
  check("deleting it again adds nothing, so it isn't taken", (await writeAndTake(bob, shed, { kind: "delete", about: comment.fp }, undefined)).refused === "That's already gone.");
  check("…nor is deleting the delete", (await writeAndTake(bob, shed, { kind: "delete", about: unsaid.fp }, undefined)).refused === "That's already gone.");
  const withWords = structuredClone(shed.entries);
  withWords[1].sent = words;
  const noKey = await checkList({ host: ann.id, hostingKey: ann.state.current.hosting, list: shed.list, rules: makeRules({ host: ann.id, list: shed.list, owner: ann.id }), entries: withWords,
    signedHead: await shed.signed(), lookups: { ...lookups, delegationOf: async (k) => (k === bob.browser.publicKey ? null : delegations.get(k) ?? null) } });
  check("…nor one sent without its delegation", noKey.problem === "unexpected", noKey.problem);
  // …nor one simply left out: the words back, the delete's entry emptied (its fingerprint, time and head kept).
  const dropped = structuredClone(shed.entries);
  dropped[1].sent = words;
  delete dropped[2].sent;
  check("…nor a delete left out, its words put back", (await read(shed, { entries: dropped })).problem === "unexpected");
  // A removal whose writer the host left out of who's who (so it can't be judged here), the post it removed still shown.
  const removable = new Host(ann);
  const walk = await makeRecord({ kind: "item", author: ann.id, host: ann.id }, { text: "Walk?" }, ann.browser);
  await removable.take(walk.sent);
  writes.set(mineOn(removable, ann), walk.fp);
  const rude = await writeAndTake(cat, removable, { kind: "comment" }, { text: "Rude" });
  const words2 = structuredClone(removable.entries[1].sent);
  await writeAndTake(ann, removable, { kind: "remove", about: rude.fp }, undefined);
  const unremoved = structuredClone(removable.entries);
  unremoved[1].sent = words2;
  const annUnknown = await checkList({ host: ann.id, hostingKey: ann.state.current.hosting, list: removable.list, rules: makeRules({ host: ann.id, list: removable.list, owner: ann.id }), entries: unremoved,
    signedHead: await removable.signed(), lookups: { ...lookups, identityOf: async (p) => (p === ann.id ? null : states.get(p) ?? null) } });
  check("…nor a removal by someone the host left unknown, with what it removed shown again", annUnknown.problem === "unexpected", annUnknown.problem);
  // A comment (not a delete or removal) whose delegation the host leaves out: an honest host always has it.
  const hidden = await checkList({ host: ann.id, hostingKey: ann.state.current.hosting, list: post.list, rules: makeRules({ host: ann.id, list: post.list, owner: ann.id }), entries: post.entries,
    signedHead: await post.signed(), lookups: { ...lookups, delegationOf: async (k) => (k === bob.browser.publicKey ? null : delegations.get(k) ?? null) } });
  check("…nor a comment sent without its delegation, to hide it quietly", hidden.problem === "unexpected", hidden.problem);
}

// A full list takes nothing more, but its item can still be deleted or removed, or closed.
{
  const { MAX_ENTRIES } = await import(pathToFileURL(`${process.env.OUT}/bundle.mjs`).href);
  const full = new Rules({ host: ann.id, list: post.list, owner: ann.id });
  const h = "h".repeat(43);
  full.startAt(MAX_ENTRIES, h);
  const at = { n: MAX_ENTRIES, h };
  const one = async (who, fields, content) => (await checkRecord((await makeRecord({ author: who.id, host: ann.id, item: post.list, seen: at, prev: null, ...fields },
    content, who.browser)).sent, { ...lookups, at: NOW }));
  check("a full list takes no more comments", full.refuse(await one(bob, { kind: "comment" }, { text: "one more" }), NOW) === "This is as long as a list gets.");
  check("…but its owner can still delete their post", full.refuse(await one(ann, { kind: "delete", about: post.list }), NOW, { checkpointed: full.from }) === null);
  check("…or close it", full.refuse(await one(ann, { kind: "close" }), NOW, { checkpointed: full.from }) === null);
}

// Reading on from what a reader kept: what's new is held to the same rules as reading from the start.
{
  const chat = new Host(ann);
  const opener = await makeRecord({ kind: "item", author: ann.id, host: ann.id }, { text: "Quiz night" }, ann.browser);
  await chat.take(opener.sent);
  writes.set(mineOn(chat, ann), opener.fp);
  const y = await writeAndTake(bob, chat, { kind: "comment" }, { text: "Count me in" });
  const whole = await read(chat);
  const kept = whole.entries.map((e, i) => ({ ...e, head: chat.entries[i].head }));
  // A host that takes Ann's "delete" of Bob's comment, which no honest host would: only its writer deletes.
  const hers = await write(ann, chat, { kind: "delete", about: y.fp }, undefined);
  const hersFp = await fingerprintOf("record", fromB64url(hers.sent.record));
  const { headOf } = await import(pathToFileURL(`${process.env.OUT}/bundle.mjs`).href);
  const head = await headOf({ host: ann.id, list: chat.list, prev: chat.entries.at(-1).head, n: 3, fp: hersFp, taken: NOW });
  const fresh = [{ n: 3, fp: hersFp, taken: NOW, head, sent: await stamped(hers.sent, NOW) }];
  const signedHead = await signHead(ann.hosting.privateKey, { host: ann.id, list: chat.list, n: 3, head });
  const onward = await checkList({ host: ann.id, hostingKey: ann.state.current.hosting, list: chat.list, rules: await makeRules({ host: ann.id, list: chat.list, owner: ann.id }).carryOn(kept), entries: fresh, signedHead, lookups });
  check("reading on from what was kept, a delete of someone else's words is spotted", onward.problem === "unexpected", onward.problem);
  const fromStart = await checkList({ host: ann.id, hostingKey: ann.state.current.hosting, list: chat.list, rules: makeRules({ host: ann.id, list: chat.list, owner: ann.id }),
    entries: [...structuredClone(chat.entries), ...fresh], signedHead, lookups });
  check("…as it is reading from the start", fromStart.problem === "unexpected", fromStart.problem);
}

// --- a comment from a laptop whose passkey was removed later stays the writer's -------------------------------------

{
  const laptop = await softPasskey("https://dee.example");
  const phone = await softPasskey("https://dee.example");
  const hosting = await newKeyPair();
  const recovery = (await recoveryKey(newRecoveryCode())).publicKey;
  const doc = (seq, prev, passkeys) => encode({ v: 2, kind: "identity", seq, prev, origin: "https://dee.example", passkeys, recovery, hosting: ann.state.current.hosting });
  const g = doc(0, null, [laptop.passkey, phone.passkey]);
  const gFp = await fingerprintOf("identity", g);
  const browser = await newKeyPair();
  const key = await publicKeyText(browser.publicKey);
  const dBytes = encode({ v: 2, kind: "delegation", person: gFp, key, origin: "https://dee.example", expires: NOW + 30 * DAY });
  const chain = [{ bytes: g, sig: { passkey: await laptop.sign([gFp, await fingerprintOf("delegation", dBytes)]) } }];
  const proof = chain[0].sig.passkey;
  const removed = doc(1, gFp, [phone.passkey]);
  const removedFp = await fingerprintOf("identity", removed);
  chain.push({ bytes: removed, sig: { passkey: await phone.sign([removedFp]) } });
  // Removing the laptop was first seen on day 1, so it takes effect on day 8.
  const dee = await readIdentity(chain, (fp) => (fp === removedFp ? NOW + DAY : 0), NOW + 10 * DAY);
  states.set(gFp, dee);
  hostingOf.set(gFp, ann.hosting.privateKey); // (Dee's identity names Ann's hosting key, to keep this short)
  delegations.set(key, { bytes: b64url(dBytes), proof });
  const said = await makeRecord({ kind: "comment", author: gFp, host: ann.id, item: post.list, seen: seenFirst, prev: null }, { text: "From my laptop" },
    { privateKey: browser.privateKey, publicKey: key });
  check("a comment from a laptop, taken before its passkey was removed, still checks afterwards",
    (await checkRecord(said.sent, { ...lookups, at: NOW + 2 * DAY }))?.content.text === "From my laptop");
  check("…but anything that laptop signs after the removal took effect doesn't", (await checkRecord(said.sent, { ...lookups, at: NOW + 9 * DAY })) === null);

  // --- stamps (security review 2026-11 M2): Dee's site stamps what it passes on, and readers go by that time --------
  // Someone with Dee's laptop, after its removal, signs a new delegation for a browser key of theirs with the laptop's
  // passkey, and a comment with it, and a host they run dates it before the removal. Before stamps, that checked, for good.
  // (Dee's site would never stamp it: they could only send it unstamped, or with a stamp of their own making.)
  const thiefBrowser = await newKeyPair();
  const thiefKey = await publicKeyText(thiefBrowser.publicKey);
  const thiefD = encode({ v: 2, kind: "delegation", person: gFp, key: thiefKey, origin: "https://dee.example", expires: NOW + 400 * DAY });
  delegations.set(thiefKey, { bytes: b64url(thiefD), proof: await laptop.sign([await fingerprintOf("delegation", thiefD)]) });
  const forged = await makeRecord({ kind: "comment", author: gFp, host: ann.id, item: post.list, seen: seenFirst, prev: null }, { text: "Not from Dee" },
    { privateKey: thiefBrowser.privateKey, publicKey: thiefKey });
  const bare = (sent) => ({ ...sent, stamp: undefined });
  check("a record without its writer's site's stamp doesn't check, however early its host says it took it",
    (await recordTrouble(bare(forged.sent), { ...lookups, at: NOW + 2 * DAY })).why === "unstamped");
  check("…nor an honest one with its stamp taken off", (await recordTrouble(bare(said.sent), { ...lookups, at: NOW + 2 * DAY })).why === "unstamped");
  const forgedFp = (sent) => fingerprintOf("record", fromB64url(sent.record));
  const stampAt = async (sent, at) => ({ ...sent, stamp: await makeStamp(ann.hosting.privateKey, await forgedFp(sent), at) });
  const honest = await stampAt(said.sent, NOW + 2 * DAY);
  check("a comment Dee's site stamped while the laptop was hers checks, whenever the host says it took it",
    (await checkRecord(honest, { ...lookups, at: NOW + 6 * DAY }))?.content.text === "From my laptop");
  check("…however long after (a host down for a while)", (await checkRecord(honest, { ...lookups, at: NOW + 60 * DAY }))?.content.text === "From my laptop");
  check("…but not taken before Dee's site sent it", (await recordTrouble(honest, { ...lookups, at: NOW + DAY })).why === "bad");
  const late = await stampAt(forged.sent, NOW + 9 * DAY);
  check("a stamp from after the removal took effect doesn't help (Dee's site wouldn't give one, but even so)",
    (await recordTrouble(late, { ...lookups, at: NOW + 9 * DAY })).why === "bad");
  const otherKey = await newKeyPair();
  const notDees = { ...forged.sent, stamp: await makeStamp(otherKey.privateKey, await forgedFp(forged.sent), NOW + 2 * DAY) };
  check("a stamp by any other site's key doesn't check", (await recordTrouble(notDees, { ...lookups, at: NOW + 6 * DAY })).why === "bad");
  check("…nor one moved onto another record", (await recordTrouble({ ...forged.sent, stamp: honest.stamp }, { ...lookups, at: NOW + 6 * DAY })).why === "bad");
  check("…nor one changed", (await recordTrouble({ ...said.sent, stamp: { ...honest.stamp, at: honest.stamp.at - 1 } }, { ...lookups, at: NOW + 6 * DAY })).why === "bad");
  // A stamp made later is signed with the key the site has then, which may have been replaced since; never one
  // replaced before the stamp's time.
  const keyed = { current: { hosting: "K3" }, history: [{ doc: { hosting: "K1" }, from: 0 }, { doc: { hosting: "K2" }, from: 100 }, { doc: { hosting: "K3" }, from: 200 }] };
  check("a stamp may be signed with the key of its time, or any since", [...stampKeys(keyed, 50)].sort().join() === "K1,K2,K3");
  check("…but not one replaced before then", [...stampKeys(keyed, 150)].sort().join() === "K2,K3");
  // In a list, an unstamped record is left out (shown as failed), not held against the host: this reader can't tell
  // whether its writer's site never sent it or the host dropped the stamp.
  const stamping = new Host(ann);
  await stamping.take((await makeRecord({ kind: "item", author: ann.id, host: ann.id }, { text: "Stamps" }, ann.browser)).sent);
  await writeAndTake(bob, stamping, { kind: "comment" }, { text: "Stamped, then not" });
  for (const e of stamping.entries) e.sent = bare(e.sent);
  const shown = await read(stamping);
  check("a list whose records have lost their stamps still reads, without them",
    !shown.problem && shown.entries[1].state === "failed" && shown.entries[0].state === "failed", `${shown.problem} ${shown.entries.map((e) => e.state)}`);
}

// --- the host's own storage (listhost.js), on real SQLite through the site's database layer --------------------------

{
  // A Durable Object's storage, as far as src/base/sqlite.js uses it, over Node's SQLite.
  const raw = new DatabaseSync(":memory:");
  const total = () => raw.prepare("SELECT total_changes() AS t").get().t;
  const storage = {
    sql: { exec(text, ...params) {
      const before = total();
      const rows = raw.prepare(text).all(...params);
      const written = total() - before;
      return { toArray: () => rows, one: () => rows[0], rowsRead: rows.length, rowsWritten: written, columnNames: rows[0] ? Object.keys(rows[0]) : [] };
    } },
    transactionSync(fn) { raw.exec("BEGIN"); try { const r = fn(); raw.exec("COMMIT"); return r; } catch (e) { raw.exec("ROLLBACK"); throw e; } },
  };
  // The lists' own tables, as a site has them (migrations/0000_baseline.sql).
  const { statements } = await import("../../src/base/statements.js");
  const listTables = /^CREATE (TABLE (lists|list_pages|checkpoints) |(UNIQUE )?INDEX \w+ ON (lists|list_pages|checkpoints)\()/;
  for (const statement of statements(readFileSync(new URL("../../migrations/0000_baseline.sql", import.meta.url), "utf8")).filter((s) => listTables.test(s))) {
    raw.exec(statement);
  }
  // The host's index of others' records (sentchecks.js), which taking a record writes to.
  raw.exec("CREATE TABLE authored (fp TEXT PRIMARY KEY, author TEXT, list TEXT NOT NULL, n INTEGER NOT NULL, taken INTEGER NOT NULL)");
  // …and the part of `items` it reads: whether comments are turned off.
  raw.exec("CREATE TABLE items (id TEXT PRIMARY KEY, author TEXT, comments_off_at INTEGER)");
  // …and the part of `notices` it clears when something's deleted (security review 2026-11 L16).
  raw.exec("CREATE TABLE notices (id INTEGER PRIMARY KEY, fp TEXT, item TEXT, text TEXT)");
  const db = local(storage);
  const host = { person: ann.id, privateKey: ann.hosting.privateKey };
  const itemRecord = await makeRecord({ kind: "item", author: ann.id, host: ann.id }, { text: "Big thread" }, ann.browser);
  const took = await takeRecord(db, { sent: itemRecord.sent, host, lookups, taken: NOW });
  check("the host takes a new post into its own storage", took.entry?.n === 1, took.refused);
  check("…once", (await takeRecord(db, { sent: itemRecord.sent, host, lookups, taken: NOW })).refused === "duplicate");
  // Only what was brought over from afterwrd 1 (until 2.7) could say when it was first written: nothing can now.
  const backdated = await makeRecord({ kind: "item", author: ann.id, host: ann.id, before: 1_700_000_000 }, { text: "Old, says me" }, ann.browser);
  check("a post saying it was written earlier is refused", /written earlier/.test((await takeRecord(db, { sent: backdated.sent, host, lookups, taken: NOW })).refused ?? ""));
  // Sixty people comment at the same moment, all having seen only the post.
  const crowd = await Promise.all(Array.from({ length: 60 }, (_, i) => person(`https://p${i}.example`)));
  const seenPost = { n: 1, h: took.entry.head };
  const made = await Promise.all(crowd.map((p) => makeRecord({ kind: "comment", author: p.id, host: ann.id, item: itemRecord.fp, seen: seenPost, prev: null },
    { text: `hello from ${p.origin}` }, p.browser)));
  const answers = await Promise.all(made.map((m) => takeRecord(db, { sent: m.sent, host, lookups, taken: NOW + 1 })));
  const numbers = answers.map((a) => a.entry?.n).filter(Boolean).sort((x, y) => x - y);
  check("sixty comments at once each get their own number, none lost", numbers.length === 60 && numbers.every((n, i) => n === i + 2),
    answers.filter((a) => a.refused).map((a) => a.refused).join("; "));
  check("…kept 50 to a row", raw.prepare("SELECT COUNT(*) AS n FROM list_pages WHERE list = ?").get(itemRecord.fp).n === 2);
  // Someone on the first page deletes theirs once the list runs onto the second.
  const first = answers.find((a) => a.entry.n === 2);
  const writer = crowd[made.findIndex((m) => m.fp === first.entry.fp)];
  const del = await makeRecord({ kind: "delete", author: writer.id, host: ann.id, item: itemRecord.fp, seen: { n: 61, h: answers.find((a) => a.entry.n === 61).entry.head },
    prev: first.entry.fp, about: first.entry.fp }, undefined, writer.browser);
  check("a delete on the second page", !(await takeRecord(db, { sent: del.sent, host, lookups, taken: NOW + 2 })).refused);
  const back = await readList(db, itemRecord.fp, { host });
  const seen = await checkList({ host: ann.id, hostingKey: ann.state.current.hosting, list: itemRecord.fp, rules: makeRules({ host: ann.id, list: itemRecord.fp, owner: ann.id }), entries: back.entries, signedHead: back.signedHead, lookups });
  check("…reaches back to the first: the whole list, read back, checks, with it deleted and its words gone",
    !seen.problem && seen.entries.length === 62 && seen.entries[1].state === "deleted" && seen.entries.filter((e) => e.state === "ok").length === 61
    && !JSON.stringify(back.entries).includes(b64url(encode({ text: `hello from ${writer.origin}` }))), seen.problem);
  const since = await readList(db, itemRecord.fp, { host, after: 60 });
  check("a reader that has checked up to 60 reads only what's after", since.entries.length === 2 && since.entries[0].n === 61);

  // A long list: 520 entries, from 26 people writing 20 each, in turn.
  const longItem = await makeRecord({ kind: "item", author: ann.id, host: ann.id }, { text: "Long" }, ann.browser);
  let point = { n: 1, h: (await takeRecord(db, { sent: longItem.sent, host, lookups, taken: NOW })).entry.head };
  const writers = crowd.slice(0, 26);
  const lastOf = new Map();
  for (let round = 0; round < 20; round++) {
    for (const w of writers) {
      const m = await makeRecord({ kind: "comment", author: w.id, host: ann.id, item: longItem.fp, seen: point, prev: lastOf.get(w.id) ?? null }, { text: `${round}` }, w.browser);
      const r = await takeRecord(db, { sent: m.sent, host, lookups, taken: NOW + round });
      if (r.entry) { point = { n: r.entry.n, h: r.entry.head }; lastOf.set(w.id, m.fp); }
    }
  }
  check("a long list fills: 521 entries", point.n === 521, `${point.n}`);
  const fresh = await readList(db, longItem.fp, { host });
  const fromCp = fresh.checkpoint && await checkHead(fresh.checkpoint, { hostingKey: ann.state.current.hosting, host: ann.id, list: longItem.fp });
  const longRead = fromCp && await checkList({ host: ann.id, hostingKey: ann.state.current.hosting, list: longItem.fp, rules: makeRules({ host: ann.id, list: longItem.fp, owner: ann.id }),
    entries: fresh.entries, signedHead: fresh.signedHead, from: fromCp, lookups });
  check("a new reader of it starts from the signed checkpoint at 500, and checks the rest", fromCp?.n === 500 && fresh.entries.length === 21
    && !longRead?.problem && longRead.upTo === 521, longRead?.problem);
  // A group's members list is read whole (groupmembers.js signedMembers): who's in follows from every join and approval.
  const whole = await readList(db, longItem.fp, { host, whole: true });
  check("…but read whole, as a group's members list is, it starts from the first entry", !whole.checkpoint && whole.entries.length === 521
    && whole.entries[0].n === 1, `${whole.entries.length}`);
  // Ann deletes the whole post: everything on it goes, and it can't be put back.
  const gone = await makeRecord({ kind: "delete", author: ann.id, host: ann.id, item: itemRecord.fp, seen: { n: 62, h: back.entries.at(-1).head },
    prev: itemRecord.fp, about: itemRecord.fp }, undefined, ann.browser);
  const deleted = await takeRecord(db, { sent: gone.sent, host, lookups, taken: NOW + 3 });
  check("Ann deletes her post: everything on it goes", deleted.deleted && (await readList(db, itemRecord.fp, { host })).deleted
    && raw.prepare("SELECT COUNT(*) AS n FROM list_pages WHERE list = ?").get(itemRecord.fp).n === 0, deleted.refused);
  check("…and it can't be put back, with or without its old comments", (await takeRecord(db, { sent: itemRecord.sent, host, lookups, taken: NOW + 4 })).refused === "That's been deleted."
    && (await takeRecord(db, { sent: made[5].sent, host, lookups, taken: NOW + 4 })).refused === "That's been deleted.");

  // A group's members list (its id is the group's own) hosted the same way: removing someone is about their `join`,
  // which stays (step 6e found it emptied, so nobody could check the list after anyone was removed).
  const group = await person("https://group.example");
  const gHost = { person: group.id, privateKey: group.hosting.privateKey };
  raw.prepare("INSERT INTO lists (id, owner, n, head, created_at) VALUES (?, ?, 0, '', ?)").run(group.id, ann.id, NOW);
  const memberAt = async () => { const r = await readList(db, group.id, { host: gHost }); const e = r.entries.at(-1); return e ? { n: e.n, h: e.head } : null; };
  const joined = await makeRecord({ kind: "join", author: cat.id, host: group.id, item: group.id, seen: null, prev: null }, { name: "Cat" }, cat.browser);
  const tookJoin = await takeRecord(db, { sent: joined.sent, host: gHost, lookups, taken: NOW + 5 });
  const letIn = await makeRecord({ kind: "approve", author: ann.id, host: group.id, item: group.id, seen: await memberAt(), prev: null, about: joined.fp }, undefined, ann.browser);
  const tookIn = await takeRecord(db, { sent: letIn.sent, host: gHost, lookups, taken: NOW + 6 });
  const out = await makeRecord({ kind: "remove", author: ann.id, host: group.id, item: group.id, seen: await memberAt(), prev: letIn.fp, about: joined.fp }, undefined, ann.browser);
  const tookOut = await takeRecord(db, { sent: out.sent, host: gHost, lookups, taken: NOW + 7 });
  const members = await readList(db, group.id, { host: gHost });
  const read = await checkList({ host: group.id, hostingKey: group.state.current.hosting, list: group.id, rules: makeRules({ host: group.id, list: group.id, owner: ann.id }),
    entries: members.entries, signedHead: members.signedHead, lookups });
  check("removing someone from a group keeps their join on its members list, which still checks", !tookJoin.refused && !tookIn.refused && !tookOut.refused
    && members.entries[0].sent && !read.problem && read.rules.roleOf(cat.id) === null, `${tookJoin.refused} ${tookIn.refused} ${tookOut.refused} ${read.problem}`);
}

// --- a group's members list (step 6b: src/groupsite/memberrules.js) ------------------------------------------------------------------
// The group G (its id is its members list's) is owned by Ann; Bob and Cat ask to join; Dave too, later.
{
  const dave = await person("https://dave.example");
  const G = "g".repeat(43);
  const rules = new MemberRules({ host: G, list: G, owner: ann.id });
  const last = new Map();
  const at = () => (rules.n ? { n: rules.n, h: rules.heads.get(rules.n) } : null);
  const sign = async (who, kind, extra = {}, content) => {
    const made = await makeRecord({ kind, author: who.id, host: G, item: G, seen: at(), prev: last.get(who.id) ?? null, ...extra }, content, who.browser);
    return { got: await checkRecord(made.sent, { ...lookups, at: NOW }), fp: made.fp, who };
  };
  const take = async ({ got, fp, who }) => {
    const why = rules.refuse(got, NOW);
    if (!why) { await rules.add({ fp, taken: NOW, record: got.record, content: got.content }); last.set(who.id, fp); }
    return why;
  };
  check("a group's owner is in, without joining", rules.roleOf(ann.id) === "owner" && (await take(await sign(ann, "join", {}, { name: "Ann" }))) === "The owner is in already.");
  const bobJoin = await sign(bob, "join", {}, { name: "Bob" });
  check("someone asks to join with their own signed join, and waits", !(await take(bobJoin)) && rules.roleOf(bob.id) === "waiting");
  const eve = await person("https://eve.example");
  const asks = [];
  for (let i = 0; i < 11; i++) asks.push(await take(await sign(eve, "join", {}, { name: "Eve" })));
  check("someone can ask again while they wait, but not for ever", asks.slice(0, 10).every((x) => x === null)
    && asks[10] === "You've asked to join this group too many times.", asks.join());
  // Turned down: that ask was decided on, so it no longer counts, and they can ask once more (the owner says each time).
  await take(await sign(ann, "remove", { about: last.get(eve.id) }));
  check("…though once the group turns them down, they can ask again", (await take(await sign(eve, "join", {}, { name: "Eve" }))) === null);
  const catJoin = await sign(cat, "join", {}, { name: "Cat" });
  await take(catJoin);
  check("someone waiting can't let anyone in", (await take(await sign(bob, "approve", { about: catJoin.fp, role_at: at() }))) === "Only the group's admins can do that.");
  check("the owner lets them in", !(await take(await sign(ann, "approve", { about: bobJoin.fp }))) && !(await take(await sign(ann, "approve", { about: catJoin.fp })))
    && rules.roleOf(bob.id) === "member" && rules.roleOf(cat.id) === "member");
  check("a member can't make admins", (await take(await sign(cat, "role", { about: bobJoin.fp, role_at: at() }, { role: "admin" }))) === "Only the group's admins can do that.");
  check("the owner makes Bob an admin", !(await take(await sign(ann, "role", { about: bobJoin.fp }, { role: "admin" }))) && rules.roleOf(bob.id) === "admin");
  const bobSaw = at();
  const daveJoin = await sign(dave, "join", {}, { name: "Dave" });
  await take(daveJoin);
  const early = await sign(bob, "approve", { about: daveJoin.fp, role_at: bobSaw });
  check("an admin lets someone in, saying when they held the role", !(await take(early)) && rules.roleOf(dave.id) === "member");
  check("an admin can't remove the owner, nor make admins", (await take(await sign(bob, "remove", { about: "x".repeat(43), role_at: at() }))) === "They aren't in this group, or asking."
    && (await take(await sign(bob, "role", { about: catJoin.fp, role_at: at() }, { role: "admin" }))) === "Only the group's owner can make admins.");
  const stale = at();
  check("the owner takes Bob's role back", !(await take(await sign(ann, "role", { about: bobJoin.fp }, { role: "member" }))) && rules.roleOf(bob.id) === "member");
  check("…and he can't act on what he saw as an admin before", (await take(await sign(bob, "remove", { about: daveJoin.fp, role_at: stale }))) === "Only the group's admins can do that.");
  check("a member leaves", !(await take(await sign(cat, "leave"))) && rules.roleOf(cat.id) === null);
  check("…and can't be approved again without joining again", (await take(await sign(ann, "approve", { about: catJoin.fp }))) === "They aren't in this group, or asking.");
  check("the owner can't leave", (await take(await sign(ann, "leave"))) === "The owner can't leave: close the group instead.");
  // Asking again while still waiting (the group stops showing a request after a week) replaces the earlier one.
  const catAgain = await sign(cat, "join", {}, { name: "Cat" });
  check("someone who left asks to join again, and waits", !(await take(catAgain)) && rules.roleOf(cat.id) === "waiting");
  const catThird = await sign(cat, "join", {}, { name: "Cat E." });
  check("…and may ask again while still waiting", !(await take(catThird)) && rules.roleOf(cat.id) === "waiting");
  check("…which takes the place of the earlier request", (await take(await sign(ann, "approve", { about: catAgain.fp }))) === "They aren't in this group, or asking."
    && !(await take(await sign(ann, "approve", { about: catThird.fp }))) && rules.roleOf(cat.id) === "member");
  check("…and these kinds belong only in a members list", new Rules({ host: G, list: "i".repeat(43), owner: ann.id })
    .refuse({ ...(await sign(bob, "join", {}, { name: "Bob" })).got, record: { ...(await sign(bob, "join", {}, { name: "Bob" })).got.record, item: "i".repeat(43) } }, NOW)
    === "That belongs in a group's members list.");
}

// --- which rules judge which list (memberrules.js makeRules): one choice for the host and every reader ---------------------

{
  const H = "h".repeat(43), L = "l".repeat(43), who = "w".repeat(43);
  const group = { owner: who, admin: () => false };
  const kindOf = (rules) => (rules instanceof MemberRules ? "members" : rules instanceof GroupRules ? "group" : rules instanceof Rules ? "item" : "?");
  check("a list whose id is the host's own is a members list, in a group or not",
    kindOf(makeRules({ host: H, list: H, owner: who })) === "members" && kindOf(makeRules({ host: H, list: H, owner: who, group })) === "members");
  check("a post in a group goes by the group's rules; any other list, by an item's",
    kindOf(makeRules({ host: H, list: L, owner: who, group })) === "group" && kindOf(makeRules({ host: H, list: L, owner: who })) === "item");
  check("only a members list asks for each entry's words (the cost of reading them is only worth it for its roles)",
    makeRules({ host: H, list: H }).readsContent === true && makeRules({ host: H, list: L, group }).readsContent === false && makeRules({ host: H, list: L }).readsContent === false);
}

// --- an item's list: whose it is, and closing (lists.js Rules) -------------------------------------------------------
{
  const L = "l".repeat(43);
  const rules = new Rules({ host: ann.id, list: L, owner: ann.id });
  check("a list's first record must be by whoever the list says it's by", rules.refuse({ record: { kind: "item", author: bob.id, host: ann.id }, fp: L }, NOW)
    === "That isn't by whoever this list says.");
  await rules.add({ fp: L, taken: NOW, record: { kind: "item", author: ann.id, host: ann.id } });
  const C = "c".repeat(43);
  const close = { kind: "close", author: ann.id, host: ann.id, item: L, seen: { n: 1, h: rules.heads.get(1) }, prev: L };
  check("its owner closes it", rules.refuse({ record: close, fp: C }, NOW) === null);
  await rules.add({ fp: C, taken: NOW, record: close });
  check("…after which nothing new is taken", rules.refuse({ record: { kind: "comment", author: bob.id, host: ann.id, item: L,
    seen: { n: 2, h: rules.heads.get(2) }, prev: null }, fp: "d".repeat(43) }, NOW) === "This is closed.");
  check("…but its writer can still delete what's theirs", rules.refuse({ record: { kind: "delete", author: ann.id, host: ann.id, item: L, about: L,
    seen: { n: 2, h: rules.heads.get(2) }, prev: C }, fp: "e".repeat(43) }, NOW) === null);
}

// --- names (step 7b: src/signed/names.js): look-alikes fold to the same ---------------------------------------------------
{
  const { fold } = await import(pathToFileURL(`${process.env.OUT}/bundle.mjs`).href);
  check("names fold case, accents, spaces and signs", fold("  Zoë   O'Brien ") === fold("zoe obrien"));
  check("…and look-alike letters: digits, Cyrillic, Greek, I and l", fold("B0b Ехаmple") === fold("Bob Example") && fold("Вill") === fold("BiII")
    && fold("Αnn") === fold("Ann") && fold("Mia") !== fold("Mi"), [fold("B0b Ехаmple"), fold("Bob Example")].join(" "));
  check("…but different names stay different", fold("Bob Example") !== fold("Rob Example") && fold("Ann") !== fold("Anne"));
}

// --- learning people and keeping their keys from what another site sends (identities.js, groupcopies.js) ---------------
/** The schema every migration makes (ensureSchema runs once a process), for another database below. */
let siteSchema = [];
{
  // A site's whole database, on Node's SQLite, as the site's object has it.
  const raw = new DatabaseSync(":memory:");
  const total = () => raw.prepare("SELECT total_changes() AS t").get().t;
  const storage = {
    sql: { exec(text, ...params) {
      const before = total();
      const rows = raw.prepare(text).all(...params);
      return { toArray: () => rows, one: () => rows[0], rowsRead: rows.length, rowsWritten: total() - before, columnNames: rows[0] ? Object.keys(rows[0]) : [] };
    } },
    transactionSync(fn) { raw.exec("BEGIN"); try { const r = fn(); raw.exec("COMMIT"); return r; } catch (e) { raw.exec("ROLLBACK"); throw e; } },
  };
  const env = { DB: local(storage) };
  await ensureSchema(env); // every migration, as a site runs them
  siteSchema = raw.prepare("SELECT type, sql FROM sqlite_master WHERE sql IS NOT NULL AND name NOT LIKE 'sqlite_%' ORDER BY type = 'table' DESC").all();
  const real = Math.floor(Date.now() / 1000);
  const count = (sql) => raw.prepare(sql).get()?.n ?? 0;
  const fake = (who, key = "k".repeat(43)) => ({ record: b64url(encode({ v: 2, kind: "comment", author: who.id, key })), sig: "x".repeat(86) });
  // Someone named as the writer of records that don't check, with their real identity beside them: not learnt.
  const note = { items: [{ sent: fake(bob), taken: real }] };
  const GROUP = "G".repeat(43);
  await learnPeopleIn(env, { [bob.id]: { chain: bob.chain } }, signersIn(note), { by: GROUP, kind: "group" });
  check("a person named only as the writer of records that don't check isn't learnt", count("SELECT COUNT(*) AS n FROM identities") === 0);
  // With a record of theirs that checks, they are, and it's counted against the site that sent them.
  const real1 = await makeRecord({ kind: "comment", author: bob.id, host: ann.id, item: "i".repeat(43), seen: null, prev: null }, { text: "hi" }, bob.browser);
  real1.sent = await stamped(real1.sent, real);
  await learnPeopleIn(env, { [bob.id]: { chain: bob.chain } }, signersIn({ items: [{ sent: real1.sent, taken: real }] }),
    { delegations: { [bob.browser.publicKey]: delegations.get(bob.browser.publicKey) }, by: GROUP, kind: "group" });
  check("…and one whose record checks is, counted against the group that sent them, today and in all", count(`SELECT COUNT(*) AS n FROM identities WHERE person = '${bob.id}'`) === 1
    && count(`SELECT n FROM learning WHERE host = '${GROUP}'`) === 1 && count(`SELECT n FROM learnt_by WHERE host = '${GROUP}'`) === 1
    && count(`SELECT COUNT(*) AS n FROM identity_hosts WHERE person = '${bob.id}' AND host = '${GROUP}'`) === 1
    && count(`SELECT COUNT(*) AS n FROM identities WHERE person = '${bob.id}' AND brought_at IS NOT NULL`) === 1);
  const real2 = await makeRecord({ kind: "comment", author: cat.id, host: ann.id, item: "i".repeat(43), seen: null, prev: null }, { text: "hi" }, cat.browser);
  real2.sent = await stamped(real2.sent, real);
  // A friend that has brought its first 300 in all may bring 10 a day after (security review 2026-12 3m-2).
  const FRIEND = "F".repeat(43);
  const learnCat = () => learnPeopleIn(env, { [cat.id]: { chain: cat.chain } }, signersIn({ items: [{ sent: real2.sent, taken: real }] }),
    { delegations: { [cat.browser.publicKey]: delegations.get(cat.browser.publicKey) }, by: FRIEND, kind: "friend" });
  const today = Math.floor(real / 86400);
  raw.prepare("INSERT INTO learnt_by (host, n) VALUES (?, 310)").run(FRIEND);
  raw.prepare("INSERT INTO learning (host, day, n) VALUES (?, ?, 10)").run(FRIEND, today);
  await learnCat();
  check("3m-2: a friend past its first 300 in all, that has brought 10 today, brings nobody new", count(`SELECT COUNT(*) AS n FROM identities WHERE person = '${cat.id}'`) === 0);
  raw.prepare("UPDATE learning SET n = 9 WHERE host = ?").run(FRIEND);
  await learnCat();
  check("…but with one of its 10 left today, does", count(`SELECT COUNT(*) AS n FROM identities WHERE person = '${cat.id}'`) === 1);
  // Two answers from one friend at once, with room for one new person between them, each bringing someone else.
  const BUSY = "B".repeat(43);
  raw.prepare("INSERT INTO learnt_by (host, n) VALUES (?, 309)").run(BUSY);
  raw.prepare("INSERT INTO learning (host, day, n) VALUES (?, ?, 9)").run(BUSY, today);
  const news = [];
  for (const who of [await person("https://dee.example"), await person("https://eli.example")]) {
    const made = await makeRecord({ kind: "comment", author: who.id, host: ann.id, item: "i".repeat(43), seen: null, prev: null }, { text: "hi" }, who.browser);
    news.push({ who, sent: await stamped(made.sent, real) });
  }
  await Promise.all(news.map(({ who, sent }) => learnPeopleIn(env, { [who.id]: { chain: who.chain } }, signersIn({ items: [{ sent, taken: real }] }),
    { delegations: { [who.browser.publicKey]: delegations.get(who.browser.publicKey) }, by: BUSY, kind: "friend" })));
  check("two answers from a friend at once can't both use its last place", news.filter(({ who }) =>
    count(`SELECT COUNT(*) AS n FROM identities WHERE person = '${who.id}'`) === 1).length <= 1);
  check("…and what neither used is given back", count(`SELECT n FROM learning WHERE host = '${BUSY}'`) === count(`SELECT n FROM learnt_by WHERE host = '${BUSY}'`) - 300
    && count(`SELECT n FROM learning WHERE host = '${BUSY}'`) === 9 + count(`SELECT COUNT(*) AS n FROM identity_hosts WHERE host = '${BUSY}'`));
  // Cat (running a group) signs a delegation for Bob's browser key as hers, and names herself the writer of a record
  // "signed" with it, which doesn't check: Bob's key isn't kept as Cat's.
  const forBob = encode({ v: 2, kind: "delegation", person: cat.id, key: bob.browser.publicKey, origin: cat.origin, expires: NOW + 30 * DAY });
  const catsClaim = { bytes: b64url(forBob), proof: await cat.passkey.sign([await fingerprintOf("delegation", forBob)]) };
  await keepSentKeys(env, [{ key: bob.browser.publicKey, d: catsClaim, records: [{ sent: fake(cat, bob.browser.publicKey), taken: real }] }]);
  check("a group can't have someone's browser key kept as another's by naming them as the writer of a record that doesn't check",
    count(`SELECT COUNT(*) AS n FROM known_delegations WHERE key = '${bob.browser.publicKey}'`) === 0);
  await keepSentKeys(env, [{ key: bob.browser.publicKey, d: delegations.get(bob.browser.publicKey), records: [{ sent: real1.sent, taken: real }] }]);
  check("…while Bob's own, with a record of his that checks, is kept as his",
    raw.prepare(`SELECT person FROM known_delegations WHERE key = '${bob.browser.publicKey}'`).get()?.person === bob.id);

  // Forgetting people only a friend or group that's gone brought (identities.js forgetPeople, security review 2026-12 3m-2).
  raw.prepare("INSERT INTO groups (name, created_at, identity, joined_at) VALUES ('G', ?, ?, ?)").run(real, GROUP, real);
  raw.prepare("UPDATE identities SET brought_at = ?").run(real - 31 * DAY);
  const known = (who) => count(`SELECT COUNT(*) AS n FROM identities WHERE person = '${who.id}'`) === 1;
  await forgetPeople(env);
  check("people brought by a group this site is still in, or by a friend gone, more than 30 days ago: only the friend's are forgotten",
    known(bob) && !known(cat) && count(`SELECT COUNT(*) AS n FROM identity_hosts WHERE host = '${FRIEND}'`) === 0);
  raw.prepare("DELETE FROM groups WHERE identity = ?").run(GROUP);
  await forgetPeople(env);
  check("…at most once a day", known(bob));
  raw.prepare("DELETE FROM settings WHERE key = 'people_forgotten_at'").run();
  raw.prepare("INSERT INTO connections (name, origin, created_at, identity) VALUES ('Bob', ?, ?, ?)").run(bob.origin, real, bob.id);
  await forgetPeople(env);
  check("…and someone who has become a friend isn't, though the group that brought them has gone", known(bob));
  raw.prepare("DELETE FROM connections WHERE identity = ?").run(bob.id);
  raw.prepare("DELETE FROM settings WHERE key = 'people_forgotten_at'").run();
  await forgetPeople(env);
  check("…until they aren't: then their identity and browser keys go", !known(bob)
    && count(`SELECT COUNT(*) AS n FROM known_delegations WHERE person = '${bob.id}'`) === 0);
}


// --- what friends are shown of the Facebook download, read without going through all of it (share.js, G1) -------------
{
  const raw = new DatabaseSync(":memory:");
  const total = () => raw.prepare("SELECT total_changes() AS t").get().t;
  const ran = [];
  const storage = {
    sql: { exec(text, ...params) {
      ran.push({ text, params });
      const before = total();
      const rows = raw.prepare(text).all(...params);
      return { toArray: () => rows, one: () => rows[0], rowsRead: rows.length, rowsWritten: total() - before, columnNames: rows[0] ? Object.keys(rows[0]) : [] };
    } },
    transactionSync(fn) { raw.exec("BEGIN"); try { const r = fn(); raw.exec("COMMIT"); return r; } catch (e) { raw.exec("ROLLBACK"); throw e; } },
  };
  const env = { DB: local(storage), OUTBOX_KEY: "k" };
  for (const { sql } of siteSchema) raw.exec(sql);
  raw.exec("BEGIN");
  for (let i = 1; i <= 100; i++) raw.prepare("INSERT INTO posts (id, source, key, created_at, text) VALUES (?, 'facebook', ?, ?, 'x')").run(i, `post-${i}-abcd1234`, 1_500_000_000 + i);
  for (let i = 1; i <= 1500; i++) raw.prepare("INSERT INTO media (id, source, path, kind, created_at, post_id, hash) VALUES (?, 'facebook', 'p', 'photo', ?, ?, ?)")
    .run(i, 1_500_000_000 + i, 1 + (i % 100), i.toString(16).padStart(64, "0"));
  raw.exec("COMMIT");
  raw.exec("INSERT OR REPLACE INTO settings (key, value) VALUES ('friends_see', '[\"posts\",\"photos\"]')");
  raw.exec("INSERT OR REPLACE INTO settings (key, value) VALUES ('sections', '[\"posts\",\"photos\"]')");
  raw.exec("DELETE FROM share_counts");
  raw.exec("INSERT INTO share_counts (key, n) SELECT 'posts', COUNT(*) FROM posts WHERE source = 'facebook'");
  raw.exec("INSERT INTO share_counts (key, n) SELECT 'other', COUNT(*) FROM media WHERE album_id IS NULL AND source = 'facebook' AND kind = 'photo'");
  const peer = { id: 1 };
  const site = "https://ann.example";
  // Every statement a call made that reads the download, with how SQLite reads it.
  const plans = async (call) => {
    ran.length = 0;
    const answer = await call();
    const reads = ran.filter((r) => /FROM (posts|media)\b/.test(r.text) && /^\s*SELECT/i.test(r.text));
    return { answer, reads, scans: reads.flatMap((r) => raw.prepare(`EXPLAIN QUERY PLAN ${r.text}`).all(...r.params).map((p) => p.detail))
      .filter((d) => /^SCAN (media|posts|p)\b/.test(d)), // (sorts of a page's own rows are fine)
      detail: reads.map((r) => `${r.text.replace(/\s+/g, " ").slice(0, 160)} => ${raw.prepare(`EXPLAIN QUERY PLAN ${r.text}`).all(...r.params).map((p) => p.detail).join("; ")}`) };
  };
  let got = await plans(() => sharePosts(env, site, 10000, "Ann", peer));
  check("G1: the call for the owner's picture alone (posts page 10,000) reads none of the download", got.reads.every((r) => !/LIMIT/.test(r.text))
    && got.answer.totalItems === 100 && got.answer.orderedItems.length === 0, got.reads.map((r) => r.text.replace(/\s+/g, " ")).join(" | "));
  got = await plans(() => sharePosts(env, site, 2, "Ann", peer));
  check("…a page of posts reads it from an index, not all of it", got.answer.orderedItems.length === 30 && got.scans.length === 0, got.detail.join(" || "));
  got = await plans(() => shareAlbum(env, site, "other", 3, peer));
  check("…so does a page of Other photos", got.answer.orderedItems.length === 150 && got.answer.totalItems === 1500 && got.scans.length === 0, got.scans.join(" | "));
  got = await plans(() => shareAlbums(env, site, peer));
  check("…and the list of albums", got.answer.items.some((a) => a["afterwrd:key"] === "other" && a.totalItems === 1500) && got.scans.length === 0, got.scans.join(" | "));
  got = await plans(() => sharePhoto(env, site, (700).toString(16).padStart(64, "0"), peer));
  check("…and a photo, with its neighbours, but no place in a set too big to count", got.answer["afterwrd:album"]?.key === "other"
    && got.answer["afterwrd:album"].index === undefined && got.answer["afterwrd:prev"] === (699).toString(16).padStart(64, "0")
    && got.answer["afterwrd:next"] === (701).toString(16).padStart(64, "0") && got.scans.length === 0, `${JSON.stringify(got.answer["afterwrd:album"])} ${got.detail.join(" || ")}`);

  // How much an import may write in a day (importer.js writesCheck, security review 2026-12 H4): the 100 posts and
  // 1,500 photos here are written again (deleted) when an import replaces them.
  const small = await writesCheck(env, ARCHIVE, { rows: { posts: 100, facebook_comments: 200 }, files: 50 }, { replacing: true });
  check("H4: a small import is let through", !small.tooBig && !small.mayStop && small.writes > 0, JSON.stringify(small));
  const photos = await writesCheck(env, ARCHIVE, { rows: { posts: 1000, media: 1500 }, files: 12_000 }, { replacing: true });
  check("…one with many photos to send is asked about (today's might run out)", !photos.tooBig && photos.mayStop, JSON.stringify(photos));
  const huge = await writesCheck(env, ARCHIVE, { rows: { posts: 10_000, media: 20_000 }, files: 0 }, { replacing: true });
  check("…and one whose rows alone are too many for a day is refused", huge.tooBig, JSON.stringify(huge));
  let bad = null;
  try { await writesCheck(env, ARCHIVE, { rows: { "connections; DROP TABLE posts": 1 } }); } catch (error) { bad = error; }
  check("…naming only the tables an import brings", bad?.message === "Bad rows.");
  check("…and nothing to say on a self-hosted site", (await writesCheck({ ...env, HOSTING: "self" }, ARCHIVE, { rows: { posts: 1e6 } })).ok === true);
}


// --- the site's objects answer only calls carrying its own key (objects.js checkKey, objects.js) ------------
{
  const raw = new DatabaseSync(":memory:");
  const sql = { exec(text, ...params) { const rows = raw.prepare(text).all(...params); return { toArray: () => rows, one: () => rows[0] }; } };
  const box = new Outbox({ id: { name: "vault" }, storage: { sql } }, { OUTBOX_KEY: "the-site-key" });
  box.keepSecret("the-site-key", "auto_refresh", "secret token");
  let refused = null;
  try { box.secret("someone-else", "auto_refresh"); } catch (error) { refused = error.message; }
  check("the site's vault refuses a call without its key (another Worker bound to it)", refused === "Not allowed.");
  check("…and answers one with it", box.secret("the-site-key", "auto_refresh") === "secret token");
  let noKey = null;
  try { box.keepSecret(undefined, "auto_refresh", "theirs"); } catch (error) { noKey = error.message; }
  check("…nor changes anything for a call with none", noKey === "Not allowed." && box.secret("the-site-key", "auto_refresh") === "secret token");
  // The owner's commands on a server of their own (servertools.js) give a way in, so they need it too, and the site's own object.
  const site = new Outbox({ id: { name: "site" }, storage: { sql } }, { OUTBOX_KEY: "the-site-key" });
  const command = (object, key, tool = "recover") => object.serverTool(key, tool, "https://ann.example", {}).then(() => "answered", (error) => error.message);
  check("a server's owner and recover commands are refused without the site's key", await command(site, undefined) === "Not allowed."
    && await command(site, "") === "Not allowed." && await command(site, "someone-else", "owner") === "Not allowed.");
  check("…and, with it, anywhere but the site's own object, or for anything else", (await command(box, "the-site-key")).startsWith("Only the site's own")
    && await command(site, "the-site-key", "constructor") === "No such command.");
  // The site's own calls carry it, through objectNamed.
  const seen = [];
  const env = { OUTBOX_KEY: "the-site-key", OUTBOX: { idFromName: (n) => n, get: () => ({ secret: (...args) => { seen.push(args); return "ok"; }, fetch: () => "fetched" }) } };
  const vault = objectNamed(env, "vault");
  check("the site's own calls to its objects carry its key", (await vault.secret("auto_key")) === "ok" && seen[0][0] === "the-site-key" && seen[0][1] === "auto_key");
  check("…but not a request handed on (fetch)", vault.fetch() === "fetched");
  // A Worker without a key (none has been since 2.10.0) answers no call at all, with a key or without.
  const keyless = new Outbox({ id: { name: "vault" }, storage: { sql } }, {});
  const tried = (key) => { try { keyless.secret(key, "auto_refresh"); return "answered"; } catch (error) { return error.message; } };
  check("a Worker without a key of its own answers no call", tried(undefined) === "Not allowed." && tried("") === "Not allowed." && tried("the-site-key") === "Not allowed.");
}

// --- what a friend's or group's site can make this one keep (copies.js trimCopies; security review 2026-12 D3, E2) --
{
  const raw = new DatabaseSync(":memory:");
  const total = () => raw.prepare("SELECT total_changes() AS t").get().t;
  const storage = {
    sql: { exec(text, ...params) {
      const before = total();
      const rows = raw.prepare(text).all(...params);
      return { toArray: () => rows, one: () => rows[0], rowsRead: rows.length, rowsWritten: total() - before, columnNames: rows[0] ? Object.keys(rows[0]) : [] };
    } },
    transactionSync(fn) { raw.exec("BEGIN"); try { const r = fn(); raw.exec("COMMIT"); return r; } catch (e) { raw.exec("ROLLBACK"); throw e; } },
  };
  const db = local(storage);
  for (const { sql } of siteSchema) raw.exec(sql);
  const real = Math.floor(Date.now() / 1000);
  const insert = raw.prepare(`INSERT INTO copies (id, connection_id, group_id, author, record, content, comments, created_at, changed_at, kept_until)
    VALUES (?, ?, ?, 'a', '{}', ?, 0, ?, ?, ?)`);
  const event = (starts, extra = {}) => JSON.stringify({ text: "", photos: [], type: "event", event: { title: "x", starts_at: starts, ends_at: null, all_day: 0,
    time_zone: "Europe/London", place: null, ...extra } });
  const post = JSON.stringify({ text: "hi", photos: [] });
  let n = 0;
  const add = (where, content, created, keptUntil = null) => insert.run(`p${n++}`, where.c ?? null, where.g ?? null, content, created, created, keptUntil);
  // A friend's site sends 5,000 events dated far ahead (D3), and ordinary posts; then some it really has coming up.
  const friend = { c: 7 };
  for (let i = 0; i < 300; i++) add(friend, post, real - 86400 - i);                       // older ordinary posts
  for (let i = 0; i < 5000; i++) add(friend, event(4_000_000_000 + i), real - 2 * 86400 - i); // events in 2096
  for (let i = 0; i < 150; i++) add(friend, event(real + 86400 * (10 + i)), real - 3 * 86400 - i); // real ones, coming up within a year
  add(friend, event(real + 86400 * 5, { cancelled: true }), real - 4 * 86400);              // called off
  add(friend, event(real - 30 * 86400), real - 40 * 86400);                                   // over
  add(friend, post, real - 50 * 86400, real + 3600);                                           // an older post read in the last day
  add(friend, post, real - 60 * 86400);                                                        // one the owner commented on
  const acted = `p${n - 1}`, readToday = `p${n - 2}`, over = `p${n - 3}`, calledOff = `p${n - 4}`;
  const newest = raw.prepare("SELECT id FROM copies WHERE connection_id = 7 ORDER BY created_at DESC LIMIT 200").all().map((r) => r.id);
  const other = { c: 8 };
  for (let i = 0; i < 10; i++) add(other, event(4_000_000_000 + i), real - 5 * 86400);
  await trimCopies(db, "connection_id", 7, 200, [acted]);
  const left = new Set(raw.prepare("SELECT id FROM copies WHERE connection_id = 7").all().map((r) => r.id));
  const far = raw.prepare("SELECT COUNT(*) AS n FROM copies WHERE connection_id = 7 AND json_extract(content, '$.event.starts_at') >= 4000000000").get().n;
  const soon = raw.prepare(`SELECT COUNT(*) AS n FROM copies WHERE connection_id = 7 AND json_extract(content, '$.event.starts_at') BETWEEN ${real} AND ${real + 366 * 86400}
    AND id NOT IN (SELECT value FROM json_each(?))`).get(JSON.stringify(newest)).n;
  check("a friend's far-future events (5,000, dated 2096) aren't kept past their newest 200 posts", far === 0 && newest.every((id) => left.has(id)), `${far} kept`);
  check("…but their soonest 100 still to come within a year are, beyond the newest", soon === 100, String(soon));
  check("…as is a post the owner acted on, and one read in the last day; not one called off, or over", left.has(acted) && left.has(readToday)
    && !left.has(calledOff) && !left.has(over));
  check("…and another friend's copies are left alone", raw.prepare("SELECT COUNT(*) AS n FROM copies WHERE connection_id = 8").get().n === 10);
  check("…so what's kept stays bounded: newest + 100 + what the owner acted on", left.size === 200 + 100 + 2, String(left.size));
  // A group's: the same, by group.
  const group = { g: 3 };
  for (let i = 0; i < 2000; i++) add(group, event(4_000_000_000 + i), real - i);
  for (let i = 0; i < 60; i++) add(group, post, real - 10_000 - i);
  await trimCopies(db, "group_id", 3, 50, []);
  check("a group's far-future events go the same way, past its newest 50", raw.prepare("SELECT COUNT(*) AS n FROM copies WHERE group_id = 3").get().n === 50);
  // The daily allowance: by friend or group, apart.
  const friend7 = friendSource({ id: 7, origin: "https://friend.example", name: "F", identity: null });
  const group7 = groupSource({ id: 7, origin: "https://group.example", name: "G", identity: "g7" });
  const group8 = groupSource({ id: 8, origin: "https://group.example", name: "G", identity: "g8" });
  await countFrom(db, friend7, 590).run();
  await countFrom(db, group7, 5).run();
  check("copies count against a day's allowance by where they came from: a friend and a group apart",
    (await allowedFrom(db, friend7, 600)) === 10 && (await allowedFrom(db, group7, 600)) === 595 && (await allowedFrom(db, group8, 600)) === 600);
  check("…and no more are allowed than were asked for", (await allowedFrom(db, friend7, 4)) === 4 && (await allowedFrom(db, group8, 60)) === 60);
  let refused = false; try { await trimCopies(db, "author", 1, 1, []); } catch { refused = true; }
  check("trimming takes only the two columns copies come by", refused);
  // trimSource: a group's newest 50, its pinned posts, and posts the owner acted on there (one date of a repeating
  // event counts as the event); a friend's newest 200, and what the owner acted on on their site.
  const g9 = { g: 9 };
  for (let i = 0; i < 80; i++) add(g9, post, real - 20_000 - i);
  const pinned = "p" + (n - 1), answered = "p" + (n - 2), oldest = "p" + (n - 3);
  const sentRow = raw.prepare("INSERT INTO sent (fp, host, item, kind, record, created_at) VALUES (?, ?, ?, 'answer', '{}', ?)");
  sentRow.run("f1", "g9", `${answered}/2027-01-01`, real - 86400);
  sentRow.run("f2", "g9", oldest, real - 31 * 86400); // over 30 days ago: no longer counts
  const group9 = groupSource({ id: 9, origin: "https://group.example", name: "G", identity: "g9", pinned: JSON.stringify([pinned]) });
  check("what the owner acted on is by post, from the last 30 days", [...(await actedOn(db, "g9"))].join() === answered && (await actedOn(db, null)).size === 0);
  await trimSource({ DB: db }, group9);
  const left9 = new Set(raw.prepare("SELECT id FROM copies WHERE group_id = 9").all().map((r) => r.id));
  check("a group's trim keeps its newest 50, its pinned post and one the owner answered", left9.size === 52 && left9.has(pinned) && left9.has(answered) && !left9.has(oldest), String(left9.size));
  const c11 = { c: 11 };
  for (let i = 0; i < 230; i++) add(c11, post, real - 30_000 - i);
  const commented = "p" + (n - 1);
  sentRow.run("f3", "friend11", commented, real - 3600);
  await trimSource({ DB: db }, friendSource({ id: 11, origin: "https://friend.example", name: "F", identity: "friend11" }));
  const left11 = new Set(raw.prepare("SELECT id FROM copies WHERE connection_id = 11").all().map((r) => r.id));
  check("a friend's trim keeps their newest 200 and one the owner commented on", left11.size === 201 && left11.has(commented), String(left11.size));
}

// --- a call naming a member, from an address that isn't theirs (groupmembers.js signedMember; security review 2026-12 F2) --
// A stranger who knows a group's address and someone's id sends it a call naming them, from the stranger's own address,
// with no signature. The group mustn't go to that address because of who's named, or anyone could find out who's in
// it by seeing whether it came; it looks the member up where it knows them to be, as a member who moved needs it to.
{
  const raw = new DatabaseSync(":memory:");
  const storage = {
    sql: { exec(text, ...params) {
      const rows = raw.prepare(text).all(...params);
      return { toArray: () => rows, one: () => rows[0], rowsRead: rows.length, rowsWritten: 0, columnNames: rows[0] ? Object.keys(rows[0]) : [] };
    } },
    transactionSync(fn) { raw.exec("BEGIN"); try { const r = fn(); raw.exec("COMMIT"); return r; } catch (e) { raw.exec("ROLLBACK"); throw e; } },
  };
  const env = { DB: local(storage) };
  for (const { sql } of siteSchema) raw.exec(sql);
  const real = Math.floor(Date.now() / 1000);
  const PROBE = "https://probe.example";
  const dee = await person("https://dee.example");
  for (const p of [ann, bob, dee]) {
    raw.prepare("INSERT INTO identities (person, origin, chain, origin_checked_at, updated_at) VALUES (?, ?, ?, ?, ?)")
      .run(p.id, p.origin, JSON.stringify(p.chain), real - DAY, real - DAY);
    raw.prepare("INSERT INTO identity_seen (fp, first_seen) VALUES (?, ?)").run(p.id, real - 30 * DAY);
  }
  // Ann is a member; Bob has asked to join; Dee isn't in it.
  const member = raw.prepare(`INSERT INTO group_members (group_id, origin, name, role, created_at, approved_at, identity)
    VALUES (1, ?, ?, 'member', ?, ?, ?)`);
  member.run(ann.origin, "Ann Example", real - DAY, real - DAY, ann.id);
  member.run(bob.origin, "Bob Example", real - DAY, null, bob.id);
  const fetched = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (u) => {
    const url = new URL(u instanceof Request ? u.url : String(u));
    fetched.push(url.origin);
    const who = [ann, bob, dee].find((p) => p.origin === url.origin);
    if (!who || url.pathname !== "/.well-known/afterwrd") return new Response("Not found", { status: 404 });
    return new Response(JSON.stringify({ chain: who.chain, settled: who.chain.length }), { headers: { "Content-Type": "application/json" } });
  };
  const probe = async (id, from = PROBE) => {
    fetched.length = 0;
    const waits = [];
    const request = new Request("https://walkers.example/_group/items?since=0", { headers: { "Afterwrd-From": from,
      "Signature-Input": `sig1=("@method" "@target-uri" "afterwrd-from");created=${real};keyid="${id}";alg="ed25519";tag="afterwrd"` } });
    const found = await withWork({ waitUntil: (p) => waits.push(p) }, () => signedMember(request, env, new URL(request.url)));
    await Promise.all(waits);
    return found;
  };
  const annFound = await probe(ann.id);
  check("F2: a call naming a member from somewhere else, unsigned, isn't taken as theirs", annFound === null);
  check("…and the group doesn't go to the address it came from", !fetched.includes(PROBE), fetched.join());
  check("…but looks the member up where it knows them to be, which shows any move", fetched.join() === ann.origin, fetched.join());
  const bobFound = await probe(bob.id);
  check("…the same for someone waiting to be let in", bobFound === null && !fetched.includes(PROBE) && fetched.join() === bob.origin, fetched.join());
  const deeFound = await probe(dee.id);
  check("…and for someone not in it the group goes nowhere either", deeFound === null && fetched.length === 0, fetched.join());
  await probe(ann.id);
  check("…and within 10 minutes it doesn't look her up again", fetched.length === 0, fetched.join());
  globalThis.fetch = realFetch;
}

// --- one daily budget for what a friend's or group's site makes this one write (allowances.js chargedTo: 3m-3) ---------
{
  const raw = new DatabaseSync(":memory:");
  for (const { sql } of siteSchema) raw.exec(sql);
  const total = () => raw.prepare("SELECT total_changes() AS t").get().t;
  const storage = {
    sql: { exec(text, ...params) {
      const before = total();
      const rows = raw.prepare(text).all(...params);
      return { toArray: () => rows, one: () => rows[0], rowsRead: rows.length, rowsWritten: total() - before, columnNames: rows[0] ? Object.keys(rows[0]) : [] };
    } },
    transactionSync(fn) { raw.exec("BEGIN"); try { const r = fn(); raw.exec("COMMIT"); return r; } catch (e) { raw.exec("ROLLBACK"); throw e; } },
  };
  const env = measured({ DB: local(storage) });
  const was = LIMITS.written;
  testLimits({ ALLOW_LOCAL_SITES: "1", TEST_LIMITS: "written=3" });
  let n = 0;
  const pull = () => async () => {
    for (let i = 0; i < 3; i++) await env.DB.prepare("INSERT INTO usage (day, site, requests, rows_read, rows_written) VALUES (?, 'x', 0, 0, 0)").bind(++n).run();
    return "kept";
  };
  const [first, second, other] = await measure(async () => [await chargedTo(env, "P".repeat(43), pull()), await chargedTo(env, "P".repeat(43), pull()),
    await chargedTo(env, "Q".repeat(43), pull())]);
  check("what keeping a friend's posts writes is charged to them, and runs while they have room", first.result === "kept");
  check("…past their day's share, the next pull from them doesn't run", second.skipped === true && n === 6, `${JSON.stringify(second)} ${n}`);
  check("…while another friend's still does", other.result === "kept");
  testLimits({ ALLOW_LOCAL_SITES: "1", TEST_LIMITS: `written=${was}` });
}

// An edit or comment "taken" far ahead of now (security review 2027-01 R5): no honest host has one.
{
  const far = new Host(ann);
  await far.take((await makeRecord({ kind: "item", author: ann.id, host: ann.id }, { text: "x" }, ann.browser)).sent);
  const taken = NOW + 10 * DAY;
  await writeAndTake(bob, far, { kind: "comment" }, { text: "Hi" }, {}, taken);
  const how = { host: ann.id, hostingKey: ann.state.current.hosting, list: far.list, signedHead: await far.signed(), lookups };
  const rules = () => makeRules({ host: ann.id, list: far.list, owner: ann.id });
  const answer = await checkList({ ...how, rules: await rules(), entries: structuredClone(far.entries), latest: NOW + DAY });
  check("an entry dated far ahead stops a conversation there", far.entries.length === 2 && answer.problem === "unexpected" && answer.entries.length === 1, `${far.entries.length} ${answer.problem}`);
}

process.exit(failed ? 1 : 0);
