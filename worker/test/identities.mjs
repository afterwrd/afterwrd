// An identity's address is only its own claim until this site fetches it from there (security review 2026-11 H1):
// learnt second-hand (a friend's or group's `people`, a comment note), an identity that names someone else's address
// mustn't make signed calls "from" that address check. Run with the repo's own code over node:sqlite, no network:
//   node --no-warnings test/identities.mjs
import { DatabaseSync } from "node:sqlite";
import * as signed from "../public/static/signed.js";
import * as records from "../public/static/records.js";
import * as identities from "../src/signed/identities.js";
import * as peoplebrought from "../src/signed/peoplebrought.js";
import * as callerkeys from "../src/signed/callerkeys.js";
import { makeStamp } from "../src/signed/recordcheck.js";
import * as signedcalls from "../src/signed/signedcalls.js";
import * as lists from "../src/signed/lists.js";
import { entryNote, entryOnList } from "../src/signed/listentry.js";

const { b64url, concat, encode, fingerprintOf, fromB64url, newKeyPair, publicKeyText, recoveryKey, newRecoveryCode, sha256, signAs, statementsChallenge, utf8 } = signed;
const results = [];
const check = (name, ok, extra = "") => { results.push(ok); console.log(`${ok ? "PASS" : "FAIL"}  ${name}${extra ? `  (${extra})` : ""}`); };

// A tiny D1 stand-in: the tables these modules use, as the migrations make them.
class Stmt {
  constructor(db, sql) { this.db = db; this.sql = sql; this.params = []; }
  bind(...p) { this.params = p.map((v) => (typeof v === "boolean" ? Number(v) : v)); return this; }
  async first() { const r = this.db.prepare(this.sql).get(...this.params); return r ? { ...r } : null; }
  async all() { return { results: this.db.prepare(this.sql).all(...this.params).map((r) => ({ ...r })) }; }
  async run() {
    if (/RETURNING/i.test(this.sql)) { const rows = this.db.prepare(this.sql).all(...this.params).map((r) => ({ ...r })); return { results: rows, meta: { changes: rows.length } }; }
    const r = this.db.prepare(this.sql).run(...this.params); return { results: [], meta: { changes: Number(r.changes) } };
  }
}
function d1() {
  const db = new DatabaseSync(":memory:");
  db.exec(`
    CREATE TABLE identities (person TEXT PRIMARY KEY, origin TEXT NOT NULL, chain TEXT NOT NULL, origin_checked_at INTEGER,
      profile TEXT, updated_at INTEGER NOT NULL, moving_to TEXT, moving_at INTEGER, confirm_asked_at INTEGER, brought_at INTEGER);
    CREATE TABLE identity_seen (fp TEXT PRIMARY KEY, first_seen INTEGER NOT NULL, confirmed_at INTEGER);
    CREATE TABLE learning (host TEXT, day INTEGER, n INTEGER, PRIMARY KEY (host, day));
    CREATE TABLE learnt_by (host TEXT PRIMARY KEY, n INTEGER NOT NULL);
    CREATE TABLE identity_hosts (person TEXT NOT NULL, host TEXT NOT NULL, PRIMARY KEY (person, host));
    CREATE TABLE refetches (id INTEGER PRIMARY KEY CHECK (id = 1), day INTEGER NOT NULL, n INTEGER NOT NULL);
    CREATE TABLE known_delegations (key TEXT, person TEXT, bytes TEXT, proof TEXT, expires_at INTEGER, learnt_at INTEGER, PRIMARY KEY (key, person));
  `);
  return { prepare: (sql) => new Stmt(db, sql), async batch(s) { const out = []; for (const x of s) out.push(await x.run()); return out; } };
}

// A software passkey made at `origin` (P-256), as test/e2e/keys.mjs makes one.
function der(raw) {
  const int = (b) => { let i = 0; while (i < b.length - 1 && b[i] === 0) i++; b = b.subarray(i); return b[0] & 0x80 ? concat(new Uint8Array([0]), b) : b; };
  const r = int(raw.subarray(0, 32)), s = int(raw.subarray(32));
  const body = concat(new Uint8Array([0x02, r.length]), r, new Uint8Array([0x02, s.length]), s);
  return concat(new Uint8Array([0x30, body.length]), body);
}
async function softPasskey(origin) {
  const kp = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"]);
  const jwk = await crypto.subtle.exportKey("jwk", kp.publicKey);
  const cose = concat(new Uint8Array([0xa5, 0x01, 0x02, 0x03, 0x26, 0x20, 0x01, 0x21, 0x58, 0x20]), fromB64url(jwk.x), new Uint8Array([0x22, 0x58, 0x20]), fromB64url(jwk.y));
  const id = b64url(crypto.getRandomValues(new Uint8Array(16)));
  return {
    passkey: { id, key: b64url(cose), origin },
    async sign(statements) {
      const nonce = b64url(crypto.getRandomValues(new Uint8Array(24)));
      const clientData = utf8(JSON.stringify({ type: "webauthn.get", challenge: await statementsChallenge(nonce, statements), origin, crossOrigin: false }));
      const authData = concat(await sha256(utf8(new URL(origin).hostname)), new Uint8Array([0x05, 0, 0, 0, 0]));
      const raw = new Uint8Array(await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, kp.privateKey, concat(authData, await sha256(clientData))));
      return { credential: id, nonce, statements, response: { authenticatorData: b64url(authData), clientDataJSON: b64url(clientData), signature: b64url(der(raw)) } };
    },
  };
}
/** Someone whose identity says it's at `origin`, its passkey made at `passkeyOrigin`. */
async function person(origin, passkeyOrigin = origin) {
  const pk = await softPasskey(passkeyOrigin);
  const hosting = await newKeyPair(true);
  const doc0 = encode({ v: 2, kind: "identity", seq: 0, prev: null, origin, passkeys: [pk.passkey],
    recovery: (await recoveryKey(newRecoveryCode())).publicKey, hosting: await publicKeyText(hosting.publicKey) });
  const id = await fingerprintOf("identity", doc0);
  return { pk, hosting, chain: [{ bytes: doc0, sig: { passkey: await pk.sign([id]) } }], id };
}
const wire = (chain) => chain.map((d) => ({ bytes: b64url(d.bytes), sig: d.sig }));

const ANN = "https://ann.example", BOB = "https://bob.example", MAL = "https://mallory.example";
const env = { DB: d1() };
// The network: each site's /.well-known/afterwrd, as the real sites would answer: {chain, settled} (how many of its
// documents that site has decided), or a chain alone, every document but the last decided; a site in `gone` has been
// deleted; anything else fails.
const served = new Map();
const gone = new Set();
let fetched = [];
globalThis.fetch = async (u) => {
  const url = new URL(String(u));
  fetched.push(url.origin);
  if (gone.has(url.origin)) return new Response("There is nothing here yet", { status: 404 });
  const answer = url.pathname === "/.well-known/afterwrd" && served.get(url.origin);
  if (!answer) throw new Error("no such site");
  const { chain, settled } = Array.isArray(answer) ? { chain: answer, settled: answer.length - 1 } : answer;
  return new Response(JSON.stringify({ chain: wire(chain), settled }), { headers: { "Content-Type": "application/json" } });
};
async function call(from, who) {
  const body = JSON.stringify({ via: { introduction: true } });
  const url = `${ANN}/_connect/ask`;
  const headers = new Headers(await signedcalls.signCall({ method: "POST", url, body, person: who.id, from, privateKey: who.hosting.privateKey }));
  fetched = [];
  return signedcalls.checkCall({ method: "POST", url, headers, body: new TextEncoder().encode(body) },
    { ownOrigin: ANN, hostingKeyOf: (p, s, o) => callerkeys.hostingKeyFor(env, p, s, o) });
}

const bob = await person(BOB);
served.set(BOB, bob.chain);
// Mallory's identity names Bob's address; its passkey and browser key are Mallory's. It reaches Ann's site second-hand,
// with a comment it signed (a friend's or group's answer).
const m = await person(BOB, MAL);
const bk = await newKeyPair(false);
const bkPub = await publicKeyText(bk.publicKey);
const delegation = encode({ v: 2, kind: "delegation", person: m.id, key: bkPub, origin: MAL, expires: Math.floor(Date.now() / 1000) + 30 * 86400 });
const dProof = await m.pk.sign([await fingerprintOf("delegation", delegation)]);
const made = await records.makeRecord({ kind: "comment", author: m.id, host: "A".repeat(43), item: "B".repeat(43), seen: null, prev: null },
  { text: "hi" }, { privateKey: bk.privateKey, publicKey: bkPub });
// Stamped by "its site" (Mallory's hosting key), as every site stamps what it passes on (recordcheck.js).
const sent = { ...made.sent, stamp: await makeStamp(m.hosting.privateKey, made.fp, Math.floor(Date.now() / 1000)) };
const entries = [{ n: 2, taken: Math.floor(Date.now() / 1000), sent }];
await peoplebrought.learnPeopleIn(env, { [m.id]: { chain: wire(m.chain) } }, peoplebrought.signersIn(entries),
  { delegations: { [bkPub]: { bytes: b64url(delegation), proof: dProof } }, by: "M".repeat(43), kind: "friend" });
const kept = await env.DB.prepare("SELECT origin, origin_checked_at FROM identities WHERE person = ?").bind(m.id).first();
check("an identity learnt second-hand keeps its claimed address, unconfirmed", kept?.origin === BOB && kept.origin_checked_at === null, JSON.stringify(kept));

let caller = await call(BOB, m);
check("…and a call signed by it \"from\" that address doesn't check: the address is asked, and it's someone else's",
  caller === null && fetched.includes(BOB), `${JSON.stringify(caller)} fetched ${fetched}`);
caller = await call(BOB, bob);
check("the real site's call from its own address checks (its identity fetched from there)", caller?.person === bob.id && caller.from === BOB);
const bobRow = await env.DB.prepare("SELECT origin_checked_at FROM identities WHERE person = ?").bind(bob.id).first();
check("…and that address is now confirmed", Boolean(bobRow?.origin_checked_at));
caller = await call(BOB, bob);
check("…so its next call checks without fetching anything", caller?.person === bob.id && fetched.length === 0, `fetched ${fetched}`);
caller = await call(BOB, m);
check("Mallory's still doesn't, however often it tries", caller === null);

// A note's entry on a host's list, with the host's receipt (listentry.js entryOnList): each check failing in turn. Bob's
// site is the host; the entry is Mallory's comment (her identity and delegation learnt above).
{
  const list = "L".repeat(43);
  const taken = Math.floor(Date.now() / 1000);
  const delegations = { [bkPub]: { bytes: b64url(delegation), proof: dProof } };
  const entryAt = (fields = {}) => ({ n: 2, fp: made.fp, taken, prev: "P".repeat(43), ...fields });
  const receiptFor = async (e, { key = bob.hosting.privateKey, n = e.n } = {}) =>
    lists.signHead(key, { host: bob.id, list, n, head: await lists.headOf({ host: bob.id, list, prev: e.prev, n: e.n, fp: e.fp, taken: e.taken }) });
  let learnt = 0;
  const learn = async () => { learnt++; return new Map(); };
  const on = (e, receipt, more = {}) => entryOnList({ ...env }, { host: bob.id, list, entry: e, receipt, sent, delegations, learn, ...more });
  const good = entryAt();
  let r = await on(good, await receiptFor(good));
  check("an entry where the host's receipt says, with its record, checks", r.got?.fp === made.fp && learnt === 1, r.error ?? "");
  r = await on(entryAt({ n: 1 }), await receiptFor(entryAt({ n: 1 })));
  check("…not one before the least it may be (a comment is never first)", r.error === "That didn't work.", r.error ?? "it checked");
  r = await on(entryAt({ fp: "not an id" }), await receiptFor(good));
  check("…nor one without a proper fingerprint", r.error === "That didn't work.", r.error ?? "it checked");
  r = await on(good, await receiptFor(good), { host: "H".repeat(43) });
  check("…nor from a host this site can't check", r.error === "The host's identity couldn't be checked.", r.error ?? "it checked");
  r = await on(good, await receiptFor(good), { withOwner: true });
  check("…nor, for a group, from an identity that names no owner", r.error === "The host's identity couldn't be checked.", r.error ?? "it checked");
  learnt = 0;
  r = await on(good, await receiptFor(good, { key: m.hosting.privateKey }));
  check("…nor with a receipt signed by someone else", r.error === "That receipt doesn't check." && learnt === 0, r.error ?? "it checked");
  r = await on(good, await receiptFor(good, { n: 3 }));
  check("…nor with a receipt for another point of the list", r.error === "That receipt doesn't check.", r.error ?? "it checked");
  r = await on(good, await receiptFor(entryAt({ prev: "Q".repeat(43) })));
  check("…nor after another fingerprint than the one the host signed", r.error === "That receipt doesn't check.", r.error ?? "it checked");
  r = await on(good, await receiptFor(good), { list: "M".repeat(43) });
  check("…nor on another list", r.error === "That receipt doesn't check.", r.error ?? "it checked");
  check("…and nobody is learnt from a note whose receipt doesn't check", learnt === 0);
  const other = entryAt({ fp: "F".repeat(43) });
  r = await on(other, await receiptFor(other));
  check("…nor a record other than the one the host took there", r.error === "That doesn't check." && learnt === 1, r.error ?? "it checked");
  // The host's side (entryNote): what it builds from its own list is what entryOnList takes. Bob's list holds a first
  // entry, then Mallory's comment; its pages stood in for by a database that answers with them.
  const first = { n: 1, fp: "X".repeat(43), taken, head: "P".repeat(43), sent: { record: "x" } };
  const second = { n: 2, fp: made.fp, taken, sent, head: await lists.headOf({ host: bob.id, list, prev: first.head, n: 2, fp: made.fp, taken }) };
  const pages = { prepare: () => ({ bind: () => ({ all: async () => ({ results: [{ entries: JSON.stringify([first, second]) }] }) }) }) };
  const host = { person: bob.id, privateKey: bob.hosting.privateKey };
  const note = await entryNote(/** @type {any} */ (pages), host, list, made.fp);
  r = note ? await on(note.entry, note.receipt) : { error: "no note" };
  check("what a host's entryNote builds, entryOnList checks", r.got?.fp === made.fp && note.entry.prev === first.head && note.record?.author === m.id, r.error ?? "");
  const opening = await entryNote(/** @type {any} */ (pages), host, list, first.fp);
  check("…a list's first entry follows \"\"", opening?.entry.prev === "" && opening.entry.n === 1);
  check("…and an entry that isn't on the list (deleted since) is null", (await entryNote(/** @type {any} */ (pages), host, list, "F".repeat(43))) === null);
}
// A newer chain naming a different address forgets the confirmation: Bob moves to a new address (a slow change, in
// effect here once its 7 days have run from when this site first saw it).
const NEW = "https://bob-new.example";
const newHosting = await newKeyPair(true);
const doc0 = JSON.parse(new TextDecoder().decode(bob.chain[0].bytes));
const doc1 = encode({ ...doc0, seq: 1, prev: bob.id, origin: NEW, hosting: await publicKeyText(newHosting.publicKey) });
const fp1 = await fingerprintOf("identity", doc1);
// (In effect here once Bob's old site says it is there: security review 2026-11 M1, below.)
served.set(BOB, { chain: [...bob.chain, { bytes: doc1, sig: { passkey: await bob.pk.sign([fp1]) } }], settled: 2 });
await identities.fetchIdentity(env, BOB);
const after = await env.DB.prepare("SELECT origin, origin_checked_at FROM identities WHERE person = ?").bind(bob.id).first();
check("an identity that moves isn't confirmed at its new address until fetched from there", after.origin === NEW && after.origin_checked_at === null,
  JSON.stringify(after));

// --- Slow changes wait for the identity's own site (security review 2026-11 M1) ------------------------------------
// Each reader is a site of its own (its own database). A slow change takes effect at a reader only once the identity's
// own site says it has there, however long the reader has waited itself: so a change the owner cancelled in time can't
// take effect at a reader that didn't hear of the cancel, nor at one handed the chain cut off before the cancel.
const NOW = Math.floor(Date.now() / 1000), DAY = 86400;
const reader = () => ({ DB: d1() });
/** Someone with two passkeys (phone, laptop) and a recovery code, at `origin`. */
async function owner(origin) {
  const phone = await softPasskey(origin), laptop = await softPasskey(origin);
  const recovery = await recoveryKey(newRecoveryCode());
  const hosting = await newKeyPair(true);
  const content = { origin, passkeys: [phone.passkey, laptop.passkey], recovery: recovery.publicKey, hosting: await publicKeyText(hosting.publicKey) };
  const doc0 = encode({ v: 2, kind: "identity", seq: 0, prev: null, ...content });
  const id = await fingerprintOf("identity", doc0);
  const chain = [{ bytes: doc0, sig: { passkey: await phone.sign([id]) } }];
  /** The next document: `change` over what's in effect (the document before it, or `base`), signed by `by` (a passkey or "recovery"). */
  const next = async (on, change, by, base = JSON.parse(new TextDecoder().decode(on.at(-1).bytes))) => {
    const { cancels: _c, ...was } = base;
    const bytes = encode({ ...was, seq: on.length, prev: await fingerprintOf("identity", on.at(-1).bytes), ...change });
    const fp = await fingerprintOf("identity", bytes);
    return [...on, { bytes, sig: by === "recovery" ? { recovery: await signAs("identity", recovery.privateKey, bytes) } : { passkey: await by.sign([fp]) } }];
  };
  return { origin, phone, laptop, recovery, hosting, content, chain, id, next, doc: (c, i) => JSON.parse(new TextDecoder().decode(c[i].bytes)) };
}
const fpOf = (c, i) => fingerprintOf("identity", c[i].bytes);
/** A reader that first saw `chain`'s documents `daysAgo` days ago (all of them read cleanly then). */
async function sawIt(r, chain, daysAgo) {
  await identities.learnIdentity(r, chain);
  for (let i = 0; i < chain.length; i++) await r.DB.prepare("UPDATE identity_seen SET first_seen = ? WHERE fp = ?").bind(NOW - daysAgo * DAY, await fpOf(chain, i)).run();
}
const hasLaptop = (state, c) => state.current.passkeys.some((p) => p.id === c.laptop.passkey.id);

// A thief with Carol's phone removes her laptop and sets a recovery code of their own; Carol cancels it in time with
// hers. A friend's site saw the thief's change ten days ago and didn't hear of the cancel.
const CAROL = "https://carol.example";
const carol = await owner(CAROL);
const thief = await carol.next(carol.chain, { passkeys: [carol.phone.passkey], recovery: (await recoveryKey(newRecoveryCode())).publicKey }, carol.phone);
const cancelled = await carol.next(thief, { ...carol.content, cancels: await fpOf(thief, 1) }, "recovery", carol.doc(thief, 0));
const away = reader();
await sawIt(away, thief, 10);
let st = await identities.identityState(away, carol.id, { confirming: false });
check("a slow change seen 10 days ago isn't in effect at a reader until Carol's site says it is", st?.pending && hasLaptop(st, carol) && st.current.recovery === carol.recovery.publicKey);
served.set(CAROL, { chain: cancelled, settled: 3 });
fetched = [];
await identities.identityState(away, carol.id);
check("…the reader asks Carol's site once its own 7 days are up", fetched.includes(CAROL), `fetched ${fetched}`);
st = await identities.identityState(away, carol.id, { confirming: false });
check("…learns the cancel there, and the thief's change never takes effect", st && !st.pending && hasLaptop(st, carol) && st.current.recovery === carol.recovery.publicKey && !st.problem);
fetched = [];
await identities.identityState(away, carol.id);
check("…and with nothing waiting, nothing more is asked", fetched.length === 0);

// Anyone can hand a reader that hasn't met Carol her chain cut off before the cancel. The change waits there, and her
// site is asked when the reader's 7 days are up, so it never takes effect.
const stranger = reader();
await sawIt(stranger, thief, 8);
st = await identities.identityState(stranger, carol.id, { confirming: false });
check("a cancelled change handed to a reader that never met Carol doesn't take effect", st?.pending && hasLaptop(st, carol));
await identities.fetchIdentity(stranger, CAROL);
st = await identities.identityState(stranger, carol.id, { confirming: false });
check("…and her site puts it right", st && !st.pending && hasLaptop(st, carol));

// Dave removes his laptop himself. His site says the change is still waiting there, then that it's taken effect.
const DAVE = "https://dave.example";
const dave = await owner(DAVE);
const removed = await dave.next(dave.chain, { passkeys: [dave.phone.passkey] }, dave.phone);
const friend = reader();
await sawIt(friend, removed, 8);
served.set(DAVE, { chain: removed, settled: 1 });
await identities.fetchIdentity(friend, DAVE);
st = await identities.identityState(friend, dave.id, { confirming: false });
check("a change Dave's site says is still waiting there waits at a reader too, whatever the reader's clock says", st?.pending && hasLaptop(st, dave));
served.set(DAVE, { chain: removed, settled: 2 });
await identities.fetchIdentity(friend, DAVE);
st = await identities.identityState(friend, dave.id, { confirming: false });
check("…and takes effect there once his site says it has", st && !st.pending && !hasLaptop(st, dave));
// Now confirmed, it can't be undone at that reader: a cancel signed with the laptop (in the document before it), however
// it arrives, is out of place.
const late = await dave.next(removed, { ...dave.content, cancels: await fpOf(removed, 1) }, dave.laptop, dave.doc(removed, 0));
await identities.learnIdentity(friend, late);
st = await identities.identityState(friend, dave.id, { confirming: false });
check("…after which a cancel signed with the removed passkey changes nothing", st && !st.pending && !hasLaptop(st, dave));

// A brand-new reader of a chain with an old slow change and more after it reads all of it at once, from Dave's own site
// (before, it waited 7 days for each slow change in the chain, as if each were new).
const tablet = await softPasskey(DAVE);
const longer = await dave.next(removed, { passkeys: [dave.phone.passkey, tablet.passkey] }, dave.phone);
served.set(DAVE, { chain: longer, settled: 3 });
const newFriend = reader();
st = await identities.fetchIdentity(newFriend, DAVE);
check("a new reader takes a whole chain its own site has decided, at once", st && !st.pending && st.current.seq === 2 && st.current.passkeys.some((p) => p.id === tablet.passkey.id));
// A site that doesn't say how many it has decided (every site has since 2.8.0) isn't read at all.
const older = reader();
served.set(DAVE, { chain: longer });
st = await identities.fetchIdentity(older, DAVE);
check("…and from a site that doesn't say, nothing is learnt", st === null);

// What a reader saw before 2.8.0 (noted with confirmed_at 0 by a migration in 2.8.0) settles by its 7 days, as it did then.
const before = reader();
await sawIt(before, removed, 8);
await before.DB.prepare("UPDATE identity_seen SET confirmed_at = 0").run();
st = await identities.identityState(before, dave.id, { confirming: false });
check("a change seen before 2.8.0 settles by the reader's own 7 days", st && !st.pending && !hasLaptop(st, dave));

// Erin moves to a new site, and later deletes her old one. A new reader meets her at her new site: the old one can't be
// asked, so the site where her chain now ends says.
const ERIN = "https://erin.example", ERIN2 = "https://erin-new.example";
const erin = await owner(ERIN);
const there = await softPasskey(ERIN2);
const moved = await erin.next(erin.chain, { origin: ERIN2, passkeys: [there.passkey], hosting: await publicKeyText((await newKeyPair(true)).publicKey) }, erin.phone);
served.set(ERIN2, { chain: moved, settled: 2 });
gone.add(ERIN);
st = await identities.fetchIdentity(reader(), ERIN2);
check("a move whose old site has been deleted is confirmed by the site the chain ends at", st?.current.origin === ERIN2 && !st.pending);
// Someone this reader knows already waits 30 days from when it first heard: whoever signed the move may be using a
// recovery code they've since replaced, and the site it's to would only be speaking for itself.
const knew = reader();
await identities.learnIdentity(knew, erin.chain);
const fromThere = { signed: async (state) => state.current.origin === ERIN2 };
st = await identities.fetchIdentity(knew, ERIN2, fromThere);
check("…but not at once for someone known here already", st === null);
await knew.DB.prepare("UPDATE identity_seen SET first_seen = first_seen - 29 * 86400").run();
check("…nor after 29 days", (await identities.fetchIdentity(knew, ERIN2, fromThere)) === null);
await knew.DB.prepare("UPDATE identity_seen SET first_seen = first_seen - 2 * 86400").run();
st = await identities.fetchIdentity(knew, ERIN2, fromThere);
check("…after 30, it is", st?.current.origin === ERIN2 && !st.pending);
// Nobody has to ask there by hand: reading who they are does it, once the 30 days are up.
for (const [days, moves] of /** @type {[number, boolean][]} */ ([[29, false], [31, true]])) {
  const r = reader();
  await identities.learnIdentity(r, erin.chain);
  await identities.learnIdentity(r, moved);
  await r.DB.prepare("UPDATE identity_seen SET first_seen = first_seen - ?").bind(days * 86400).run();
  const waiting = await identities.identityState(r, erin.id, { confirming: false });
  await identities.askAboutMove(r, waiting);
  st = await identities.identityState(r, erin.id, { confirming: false });
  check(`…asked by itself: ${days} days after, they ${moves ? "are" : "aren't"} followed`, Boolean(waiting.pending) && (st?.current.origin === ERIN2) === moves, JSON.stringify(st?.current.origin));
}
// But while the old site is there, only it decides: a site the chain moves to can't confirm the move itself.
gone.delete(ERIN);
served.set(ERIN, { chain: moved, settled: 1 });
st = await identities.fetchIdentity(reader(), ERIN2);
check("…while the old site answers, the new one can't", st === null);

// --- A fork proves nothing against the owner (security review 2026-12 A4) ------------------------------------------
// Fran removed her phone long ago (her site has confirmed it) and added a tablet since. Whoever kept the phone can still
// sign another document 1 with it (it was in document 0): here, a move to their own address, which only has to be
// waiting. Before, one call naming Fran from that address, signed by nobody, froze her for good at any site it reached.
const FRAN = "https://fran.example", THIEF = "https://thief.example", READER = "https://reader.example";
const fran = await owner(FRAN);
const franRemoved = await fran.next(fran.chain, { passkeys: [fran.laptop.passkey] }, fran.laptop);
const franTablet = await softPasskey(FRAN);
const franNow = await fran.next(franRemoved, { passkeys: [fran.laptop.passkey, franTablet.passkey] }, fran.laptop);
served.set(FRAN, { chain: franNow, settled: 3 });
const thiefKey = await newKeyPair(true);
const franFork = await fran.next(fran.chain, { origin: THIEF, hosting: await publicKeyText(thiefKey.publicKey) }, fran.phone);
served.set(THIEF, { chain: franFork, settled: 1 });
const callAt = async (r, from, privateKey) => {
  const body = JSON.stringify({ via: { introduction: true } });
  const url = `${READER}/_connect/ask`;
  const headers = new Headers(await signedcalls.signCall({ method: "POST", url, body, person: fran.id, from, privateKey }));
  fetched = [];
  return signedcalls.checkCall({ method: "POST", url, headers, body: new TextEncoder().encode(body) },
    { ownOrigin: READER, hostingKeyOf: (p, s, o) => callerkeys.hostingKeyFor(r, p, s, o) });
};
const keptChain = async (r) => JSON.parse(String((await r.DB.prepare("SELECT chain FROM identities WHERE person = ?").bind(fran.id).first())?.chain ?? "[]"));
const sameAs = async (r, chain) => {
  const kept = await keptChain(r);
  return kept.length === chain.length && kept.every((d, i) => d.bytes === b64url(chain[i].bytes));
};
const forkFp = await fpOf(franFork, 1);
const r4 = reader();
await identities.fetchIdentity(r4, FRAN);
caller = await callAt(r4, FRAN, fran.hosting.privateKey);
check("A4: a reader that knows Fran takes her own calls", caller?.person === fran.id);
caller = await callAt(r4, THIEF, (await newKeyPair(true)).privateKey);
check("…a call naming her from the thief's address, signed by nobody, is refused and teaches the reader nothing",
  caller === null && fetched.includes(THIEF) && (await sameAs(r4, franNow))
  && !(await r4.DB.prepare("SELECT 1 FROM identity_seen WHERE fp = ?").bind(forkFp).first()), `fetched ${fetched}`);
caller = await callAt(r4, THIEF, thiefKey.privateKey);
check("…so is one signed with the key the thief's version names (it isn't in effect at that address)", caller === null && (await sameAs(r4, franNow)));
caller = await callAt(r4, FRAN, fran.hosting.privateKey);
check("…and Fran's own calls still check after both", caller?.person === fran.id);
st = await identities.learnIdentity(r4, franFork);
check("the thief's version passed on second-hand is dropped, and what was known kept",
  st?.current.seq === 2 && st.current.passkeys.some((p) => p.id === franTablet.passkey.id) && (await sameAs(r4, franNow)));
// A reader that met the thief's version first (second-hand) takes Fran's from her own site.
const r5 = reader();
await identities.learnIdentity(r5, franFork);
st = await identities.fetchIdentity(r5, FRAN);
check("a reader handed the thief's version first takes Fran's when it asks her site", st?.current.origin === FRAN && !st.pending
  && st.current.passkeys.some((p) => p.id === franTablet.passkey.id) && (await sameAs(r5, franNow)));
caller = await callAt(r5, FRAN, fran.hosting.privateKey);
check("…and her calls check there", caller?.person === fran.id);
// Her own site is the one that decides: if it serves another version (say, put back from a backup and changed again),
// readers take it.
const franAgain = await fran.next(franRemoved, { passkeys: [fran.laptop.passkey, (await softPasskey(FRAN)).passkey] }, fran.laptop);
served.set(FRAN, { chain: franAgain, settled: 3 });
st = await identities.fetchIdentity(r4, FRAN);
check("a different version served by Fran's own site replaces the one a reader had", st?.current.seq === 2 && (await sameAs(r4, franAgain)));

// --- An identity learnt after the answer (connect.js ask) ---------------------------------------------------------------
// With no request to hand it to, it's awaited: fetched once, not twice.
const r8 = reader();
fetched = [];
const learntLater = await callerkeys.hostingKeyFor(r8, fran.id, FRAN, { learnLater: true });
check("an identity to learn after the answer is fetched once, and kept", learntLater === null && fetched.filter((o) => o === FRAN).length === 1
  && (await keptChain(r8)).length > 0, `fetched ${fetched}`);

// --- Fetching again on a call that doesn't check (security review 2026-12 3m-3) -----------------------------------------
// A stranger naming a friend in calls nobody signed made this site write two rows and fetch the friend's address every
// 10 minutes, outside every allowance. Now nothing is written for it, and the whole site has a daily budget.
const HAL = "https://hal.example";
const hal = await person(HAL);
served.set(HAL, hal.chain);
const r6 = reader();
await identities.fetchIdentity(r6, HAL);
const halRow = async () => ({ ...(await r6.DB.prepare("SELECT updated_at, origin_checked_at FROM identities WHERE person = ?").bind(hal.id).first()) });
const halBefore = await halRow();
const badAt = async () => {
  const body = "{}", url = `${READER}/_connect/ask`;
  const headers = new Headers(await signedcalls.signCall({ method: "POST", url, body, person: hal.id, from: HAL, privateKey: (await newKeyPair(true)).privateKey }));
  fetched = [];
  return signedcalls.checkCall({ method: "POST", url, headers, body: new TextEncoder().encode(body) },
    { ownOrigin: READER, hostingKeyOf: (p, s, o) => callerkeys.hostingKeyFor(r6, p, s, o) });
};
await new Promise((resolve) => setTimeout(resolve, 1100)); // a second on, so a write of `now` would show
caller = await badAt();
const firstFetched = fetched.includes(HAL);
const halAfter = await halRow();
check("3m-3: a call naming a friend, signed by nobody, is refused; their address is asked again, and nothing is written",
  caller === null && firstFetched && halAfter.updated_at === halBefore.updated_at && halAfter.origin_checked_at === halBefore.origin_checked_at,
  `${JSON.stringify(halBefore)} -> ${JSON.stringify(halAfter)}`);
caller = await badAt();
check("…and a second within 10 minutes asks nothing", caller === null && !fetched.includes(HAL), `fetched ${fetched}`);
const r7 = reader();
let allowed = 0;
for (let i = 0; i < 305; i++) if (await callerkeys.mayRefetch(r7, `someone-${i}`)) allowed++;
check("…and the whole site fetches again at most 300 a day, however many people are named", allowed === 300, String(allowed));

// --- a site that says 404 to its identity, then answers /_version for ever (security review 2027-01 R1) ----------------
let read = 0;
const streams = (body) => { globalThis.fetch = async () => body(); };
streams(() => new Response(new ReadableStream({ pull(c) { read += 100_000; if (read > 20_000_000) c.close(); else c.enqueue(new Uint8Array(100_000).fill(32)); } })));
check("a /_version that never stops isn't afterwrd, and isn't read past its limit", !(await identities.answersAsAfterwrd(reader(), "https://ivy.example")) && read < 1_000_000, String(read));
streams(() => Response.json({ id: null }));
check("…and an ordinary one still is", await identities.answersAsAfterwrd(reader(), "https://ivy.example"));

console.log(`\n${results.filter(Boolean).length}/${results.length} passed`);
process.exit(results.every(Boolean) ? 0 : 1);
