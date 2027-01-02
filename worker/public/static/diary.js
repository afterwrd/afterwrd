// The diary, in the owner's browser (src/posts/diary.js, PROTOCOL.md 7.12): posts for nobody but them, locked here before
// they're signed, so their site keeps and passes on only what it can't read.
//
// One diary key (AES-GCM, 256 bits) locks every entry. The site keeps copies of it, each locked in turn: one with the
// owner's recovery code (so losing every device never loses the diary), and one for each passkey that can give a secret
// of its own (WebAuthn's PRF: the same passkey, synced to another phone, gives the same secret). Unlocked, the key is kept
// in this browser (IndexedDB) until the owner locks it or signs out, which clears it. Kept so that even the page can't
// read it back out (not extractable: security review 2026-12 L2), so long as this browser's passkey has a copy: making
// a new recovery code then opens that copy again for the bytes. A browser whose passkeys can't give a secret keeps it
// extractable instead, as that's the only way a new recovery code can still lock the diary there.
//
// Locking the diary must never mean typing the recovery code to open it again, and not every passkey can give a secret.
// So a browser that has had the diary open also keeps the key locked with a random half the site holds (`shelf`), which the
// site hands back only for a passkey's answer. Neither opens anything alone, and any passkey will do. It outlives the
// sign-in page's tidying (forgetEverything), being no use without the site's half; signing out clears it.
//
// Imported by any page that shows a locked entry, it opens them all (openAll); the Diary page adds setting up, unlocking
// and locking (data-diary-*).
import { DIARY_DB } from "./browserkey.js";
import { credentialJSON } from "./passkey.js";
import { answered, postJson } from "./post.js";
import { b64url, concat, decode, fromB64url, sha256, tagged, tidyRecoveryCode, recoveryKey, utf8 } from "./signed.js";

const AES = { name: "AES-GCM", length: 256 };
// What every passkey is asked for its secret with: the same for every diary (the secret is the passkey's own).
const PRF_SALT = sha256(utf8("afterwrd diary prf 1"));
export const NEEDS_CODE = "Type your recovery code to unlock your diary on this device.";
const CANCELLED = "Cancelled, or no passkey was chosen. Try again.";
const SHELF_DB = `${DIARY_DB}-locked`;

const store = (mode, work, name = DIARY_DB) => new Promise((resolve, reject) => {
  const open = indexedDB.open(name, 1);
  open.onupgradeneeded = () => open.result.createObjectStore("keys");
  open.onerror = () => reject(open.error);
  open.onsuccess = () => {
    const tx = open.result.transaction("keys", mode);
    const req = work(tx.objectStore("keys"));
    tx.oncomplete = () => { open.result.close(); resolve(req?.result); };
    tx.onerror = () => reject(tx.error);
  };
});

/** The diary key, if this browser has it unlocked; else null. @returns {Promise<CryptoKey | null>} */
export async function diaryKey() {
  try { return (await store("readonly", (s) => s.get("diary"))) ?? null; } catch { return null; }
}
/**
 * Keeps the diary key here: not extractable when a passkey here can open a copy of it (see the top). With its
 * fingerprint, to tell whether it's still the diary's (usable), and on the shelf, for after it's locked. `locks`, if given:
 * how many times the diary had been locked here when this began (timesLocked); if it's been locked since, nothing's kept.
 * (Counted and kept in one go each, in every tab, so a lock can't fall between the looking and the keeping.)
 */
async function keep(/** @type {Uint8Array<ArrayBuffer>} */ raw, /** @type {boolean} */ byPasskey, /** @type {number | null} */ locks = null) {
  const key = await crypto.subtle.importKey("raw", raw, AES, !byPasskey, ["encrypt", "decrypt"]);
  const check = await keyCheck(raw);
  const kept = await store("readwrite", (s) => {
    const put = () => { s.put(check, "check"); s.put(key, "diary"); };
    const asked = s.get("locks");
    asked.onsuccess = () => { if (locks === null || (asked.result ?? 0) === locks) put(); };
    return asked;
  });
  if (locks !== null && (kept ?? 0) !== locks) return;
  // Not being able to put it there just now (no signal) is no reason not to open the diary: locking it tries again.
  if ((await shelf())?.check !== check) await shelve(raw, check).catch(() => null);
}
/** How many times the diary's been locked on this browser. @returns {Promise<number>} */
const timesLocked = async () => (await store("readonly", (s) => s.get("locks"))) ?? 0;
/** The diary key as this browser keeps it locked: {id, wrapped, check}, or null. */
async function shelf() {
  try { return (await store("readonly", (s) => s.get("diary"), SHELF_DB)) ?? null; } catch { return null; }
}
/** Locks a copy of the key with a new random half, which goes to the site; only the locked copy stays here. */
async function shelve(raw, check) {
  const half = crypto.getRandomValues(new Uint8Array(32));
  const wrapped = await wrap(await lockKeyFrom(half), raw);
  const { id } = await postJson("/_admin/diary/device", { half: b64url(half), check });
  await store("readwrite", (s) => s.put({ id, wrapped, check }, "diary"), SHELF_DB);
}
/** The diary key here, if it's open and still the diary's (`data`: the site's diaryData); else null. */
export async function usable(data) {
  const key = await diaryKey();
  if (!key) return null;
  const check = await store("readonly", (s) => s.get("check")).catch(() => null);
  // One kept before its fingerprint was: the diary's, if there's anything in it (only an empty one is ever set up again).
  return (check ? check === data.check : data.entries) ? key : null;
}
/** The diary key's own fingerprint, which every copy the site keeps must have (src/posts/diary.js): it says nothing of the key. */
const keyCheck = async (/** @type {Uint8Array} */ raw) => b64url(await sha256(tagged("diary", concat(utf8("check\n"), raw))));
/**
 * Locks the diary on this browser: the key goes (its locked copies stay with the site). If no passkey's own secret opens
 * it here, only once it's on the shelf, or opening it again would take the recovery code.
 */
export async function lock() {
  const key = await diaryKey();
  if (key?.extractable) {
    const raw = new Uint8Array(await crypto.subtle.exportKey("raw", key));
    const check = await keyCheck(raw);
    if ((await shelf())?.check !== check) await shelve(raw, check);
  }
  await store("readwrite", (s) => {
    const asked = s.get("locks");
    asked.onsuccess = () => { s.put((asked.result ?? 0) + 1, "locks"); };
    return s.delete("diary");
  });
  tabs?.postMessage("locked"); // every other tab here with it open
}

// The diary locked in one tab is locked in them all: whatever this page has opened goes at once, then the page is asked for
// again, as the site has it. Also looked at whenever this page comes back into view, for one that was asleep meanwhile.
const tabs = typeof BroadcastChannel === "function" ? new BroadcastChannel("afterwrd-diary") : null;
let locked = false;
// From having the key's bytes for a new recovery code until the diary's locked with it: this page mustn't be asked for again
// meanwhile, as they're only in its memory, and the new code would be left not opening the diary. It is straight after.
let relocking = false;
function lockPage() {
  if (locked || document.documentElement.dataset.diary !== "open") return;
  locked = true; // (openAll, if it's still going, opens no more)
  for (const box of /** @type {NodeListOf<HTMLElement>} */ (document.querySelectorAll("[data-opened]"))) {
    box.textContent = "";
    if (box.nextElementSibling?.matches("p.labels")) box.nextElementSibling.remove();
    box.closest("article")?.removeAttribute("data-labels");
  }
  document.getElementById("diary-labels")?.replaceChildren();
  if (!relocking) location.reload();
}
const lookAgain = async () => { if (document.documentElement.dataset.diary === "open" && !(await diaryKey())) lockPage(); };
tabs?.addEventListener("message", (e) => { if (e.data === "locked") lockPage(); });
globalThis.addEventListener?.("pageshow", lookAgain);
globalThis.document?.addEventListener("visibilitychange", () => { if (document.visibilityState === "visible") lookAgain(); });

/** An AES-GCM key from 32 secret bytes (a passkey's, or the recovery code's), to lock or unlock the diary key with. */
const lockKeyFrom = async (/** @type {Uint8Array} */ secret) => crypto.subtle.importKey("raw",
  /** @type {Uint8Array<ArrayBuffer>} */ (await sha256(tagged("diary", secret))), AES, false, ["encrypt", "decrypt"]);
/** @param {CryptoKey} lockKey @param {Uint8Array<ArrayBuffer>} raw */
async function wrap(lockKey, raw) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  return b64url(concat(iv, new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv }, lockKey, raw))));
}
/** The diary key's bytes from a locked copy, or null if `lockKey` doesn't open it. */
async function unwrap(lockKey, wrapped) {
  try {
    const bytes = fromB64url(wrapped);
    return new Uint8Array(await crypto.subtle.decrypt({ name: "AES-GCM", iv: bytes.slice(0, 12) }, lockKey, bytes.slice(12)));
  } catch { return null; }
}
const send = (body) => postJson("/_admin/diary/keys", body);

/** A passkey's own secret (PRF), asking the owner for it (face, fingerprint or PIN): {credential, secret}, or null. */
async function passkeySecret(credentials) {
  if (!credentials.length) return null;
  try {
    const got = /** @type {PublicKeyCredential | null} */ (await navigator.credentials.get({ publicKey: {
      challenge: crypto.getRandomValues(new Uint8Array(32)), userVerification: "required",
      allowCredentials: credentials.map((id) => ({ type: "public-key", id: fromB64url(id) })),
      extensions: { prf: { eval: { first: /** @type {Uint8Array<ArrayBuffer>} */ (await PRF_SALT) } } } } }));
    const first = /** @type {any} */ (got?.getClientExtensionResults())?.prf?.results?.first;
    return first ? { credential: got.id, secret: new Uint8Array(first) } : null;
  } catch { return null; }
}

/** Locks a copy of `raw` (the diary key) for a passkey that can give its secret, and hands it to the site. */
async function addPasskeyCopy(raw, credentials) {
  const got = await passkeySecret(credentials);
  if (got) await sendPasskeyCopy(raw, got);
  return Boolean(got);
}
const sendPasskeyCopy = async (raw, { credential, secret }) =>
  send({ kind: "passkey", credential, wrapped: await wrap(await lockKeyFrom(secret), raw), check: await keyCheck(raw) });
/** Locks a copy of `raw` with the recovery code `tidy`, whose recovery key's public half is `recovery`, for the site. */
const sendRecoveryCopy = async (raw, tidy, recovery) =>
  send({ kind: "recovery", credential: recovery, wrapped: await wrap(await lockKeyFrom(utf8(tidy)), raw), check: await keyCheck(raw) });

/**
 * Sets the diary up: a new key, a copy locked with the owner's recovery code (`code`, checked first against their
 * identity's recovery key, `recovery`, so a mistyped one can't lock anything), and one for this passkey if it can. A new
 * site does this while its recovery code is on the screen (views/pages.js keysPage), with no `credentials`, so nothing
 * more is asked: the passkey's copy comes the first time it unlocks the diary.
 */
export async function setUp(code, { recovery, credentials }) {
  const tidy = tidyRecoveryCode(code);
  if (!tidy || (await recoveryKey(tidy))?.publicKey !== recovery) throw new Error("That isn't your recovery code. Check it and try again.");
  const raw = crypto.getRandomValues(new Uint8Array(32));
  await sendRecoveryCopy(raw, tidy, recovery); // refused if the diary has entries already (another device set it up)
  await keep(raw, await addPasskeyCopy(raw, credentials));
}

/** The diary key's bytes from this browser's passkey's copy (asking for it), or null if none has one that opens. */
async function openWithPasskey({ keys, credentials }) {
  const copies = keys.filter((k) => k.kind === "passkey");
  const got = await passkeySecret(credentials.filter((id) => copies.some((k) => k.credential === id)));
  const copy = got && copies.find((k) => k.credential === got.credential);
  return copy ? unwrap(await lockKeyFrom(got.secret), copy.wrapped) : null;
}

/**
 * The diary key's bytes from this browser's shelf, once a passkey has answered for the site's half; null if there's none
 * here, or it's no use now. Asks the passkey for its own secret in the same prompt, and if it gives one and has no copy,
 * adds it. Throws if the owner cancels, or the site can't be reached.
 */
async function openFromShelf({ keys, credentials, check }) {
  const kept = await shelf();
  if (!kept || kept.check !== check) return null;
  const { challenge } = await postJson("/_admin/diary/device/start");
  /** @type {any} */
  let got;
  try {
    got = await navigator.credentials.get({ publicKey: {
      challenge: fromB64url(challenge), userVerification: "required",
      allowCredentials: credentials.map((id) => ({ type: "public-key", id: fromB64url(id) })),
      extensions: { prf: { eval: { first: /** @type {Uint8Array<ArrayBuffer>} */ (await PRF_SALT) } } } } });
  } catch { throw new Error(CANCELLED); }
  // The passkey's own secret stays here: what goes to the site is its answer, without the extension's results.
  const first = got.getClientExtensionResults()?.prf?.results?.first;
  const { half } = await postJson("/_admin/diary/device/open", { id: kept.id, response: { ...credentialJSON(got), clientExtensionResults: {} } });
  const raw = half && (await unwrap(await lockKeyFrom(fromB64url(half)), kept.wrapped));
  if (!raw) { // no use any more (the site has let its half go): a new one's made once the diary's open again
    await store("readwrite", (s) => s.delete("diary"), SHELF_DB);
    return null;
  }
  const secret = first ? new Uint8Array(first) : null;
  let byPasskey = Boolean(secret) && keys.some((k) => k.kind === "passkey" && k.credential === got.id);
  if (secret && !byPasskey) byPasskey = await sendPasskeyCopy(raw, { credential: got.id, secret }).then(() => true, () => false);
  return { raw, byPasskey };
}

/** The diary key's bytes, with one of this browser's passkeys: {raw, byPasskey (by its own secret)}, or null if none can. */
async function openHere(data) {
  const shelved = await openFromShelf(data);
  if (shelved) return shelved;
  const raw = await openWithPasskey(data);
  return raw && { raw, byPasskey: true };
}

/** Unlocks the diary here with a passkey; throws NEEDS_CODE if this browser has never had it open and no passkey has a copy. */
export async function unlock(data) {
  const opened = await openHere(data);
  // It's the recovery code's turn, which puts a good copy back.
  if (!opened) throw new Error(NEEDS_CODE);
  await keep(opened.raw, opened.byPasskey);
}

/** The diary key, to write with: unlocking it first, if it's locked here. */
export async function keyToWrite() {
  const data = await answered(fetch("/_admin/diary/keys"));
  if (!data.keys.some((k) => k.kind === "recovery")) throw new Error("Set up your diary first: it's behind your picture.");
  const key = await usable(data);
  if (key) return key;
  await unlock(data).catch((err) => {
    throw err?.message === NEEDS_CODE ? new Error("Your diary's locked on this device. Open Diary, behind your picture, to unlock it first.") : err;
  });
  return /** @type {CryptoKey} */ (await diaryKey());
}

/**
 * Unlocks the diary here with the recovery code, then (if this browser's passkey can give a secret) adds a copy for it,
 * so next time it's only a face, fingerprint or PIN.
 */
export async function unlockWithCode(code, { keys, credentials }) {
  const tidy = tidyRecoveryCode(code);
  const copy = keys.find((k) => k.kind === "recovery");
  if (!tidy || !copy) throw new Error("That isn't your recovery code. Check it and try again.");
  const raw = await unwrap(await lockKeyFrom(utf8(tidy)), copy.wrapped);
  if (!raw) throw new Error("That isn't the recovery code your diary was set up with.");
  // Whichever of this browser's passkeys answers gets a copy (a new one, or one put back that didn't open).
  await keep(raw, await addPasskeyCopy(raw, credentials));
}

// The diary key's bytes, from readyToRelock until relock has used them: only ever in this page's memory.
/** @type {Uint8Array<ArrayBuffer> | null} */
let relockRaw = null;
let relockFresh = false; // a new key, for a diary with nothing in it
let relockLocks = 0; // timesLocked when it began

/**
 * Before making a new recovery code (Your devices): if there's a diary, its key's bytes are got now, from this
 * browser's passkey's copy (asking for it), or from the key kept here where it was kept extractable, so it can be locked
 * with the new code too (relock). One with nothing in it just gets a new key. Returns whether there's a diary; throws if
 * it can't be opened.
 */
export async function readyToRelock() {
  relocking = true;
  relockLocks = await timesLocked();
  const data = await answered(fetch("/_admin/diary/keys"));
  if (!data.keys.some((k) => k.kind === "recovery")) return false;
  relockFresh = !data.entries;
  if (relockFresh) {
    relockRaw = crypto.getRandomValues(new Uint8Array(32));
    return true;
  }
  const kept = await usable(data);
  const opened = kept?.extractable ? null : await openHere(data);
  relockRaw = kept?.extractable ? new Uint8Array(await crypto.subtle.exportKey("raw", kept)) : opened?.raw ?? null;
  if (!relockRaw) {
    throw new Error(kept
      ? "Your diary is locked with your recovery code too, and your passkey didn't open it. Try again, and choose the passkey you use on this device."
      : "Your diary is locked with your recovery code too. Unlock it first (Diary, behind your picture), so it can be locked with the new one.");
  }
  if (!kept && opened) await keep(opened.raw, opened.byPasskey, relockLocks);
  return true;
}

/** The change to a new recovery code didn't happen: the key's bytes are forgotten. */
export function notRelocking() {
  relockRaw = null;
  relocking = false;
}

/** Locks the diary with a new recovery code (`code`, whose recovery key's public half is `recovery`), once it's signed. */
export async function relock(code, recovery) {
  const raw = relockRaw;
  relockRaw = null;
  const tidy = tidyRecoveryCode(code);
  if (!raw || !tidy) throw new Error("Your diary couldn't be locked with your new recovery code: unlock it on Diary and try again.");
  await sendRecoveryCopy(raw, tidy, recovery);
  if (relockFresh) await keep(raw, false, relockLocks); // (not if it was locked in another tab meanwhile)
}

/** Locks an entry ({text, labels}) with the diary key: a post's `sealed` content. */
export async function seal(key, entry) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const data = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv }, key, utf8(JSON.stringify(entry))));
  return { v: 1, iv: b64url(iv), data: b64url(data) };
}

/** Opens a locked entry: {text, labels}, or null if this key can't. */
export async function open(key, sealed) {
  try {
    const bytes = await crypto.subtle.decrypt({ name: "AES-GCM", iv: fromB64url(sealed.iv) }, key, fromB64url(sealed.data));
    const entry = decode(new Uint8Array(bytes));
    return { text: typeof entry.text === "string" ? entry.text : "", labels: Array.isArray(entry.labels) ? entry.labels.filter((l) => typeof l === "string") : [] };
  } catch { return null; }
}

/**
 * Opens every locked entry on the page ([data-sealed]): its words and labels, put in as text. Those it can't open stay
 * as they are ("locked"). Then tells the page (`afterwrd-diary`), for the Diary's labels.
 */
export async function openAll() {
  const key = await diaryKey();
  const boxes = /** @type {NodeListOf<HTMLElement>} */ (document.querySelectorAll("[data-sealed]"));
  if (!key) { document.documentElement.dataset.diary = "locked"; return; }
  document.documentElement.dataset.diary = "open"; // (said first, so locking it meanwhile is noticed)
  for (const box of boxes) {
    if (box.dataset.opened) continue;
    let sealed = null;
    try { sealed = JSON.parse(box.dataset.sealed ?? ""); } catch {}
    const entry = sealed && (await open(key, sealed));
    if (locked) return;
    if (!entry) continue;
    box.dataset.opened = "1";
    box.classList.remove("locked");
    box.textContent = entry.text;
    if (entry.labels.length) {
      const p = Object.assign(document.createElement("p"), { className: "labels" });
      for (const l of entry.labels) p.append(Object.assign(document.createElement("button"), { type: "button", className: "label", textContent: l }));
      box.after(p);
      box.closest("article")?.setAttribute("data-labels", JSON.stringify(entry.labels));
    }
  }
  document.dispatchEvent(new CustomEvent("afterwrd-diary"));
}

openAll();
