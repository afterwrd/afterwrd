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
// Imported by any page that shows a locked entry, it opens them all (openAll); the Diary page adds setting up, unlocking
// and locking (data-diary-*).
import { b64url, concat, fromB64url, sha256, tagged, tidyRecoveryCode, recoveryKey, utf8 } from "./signed.js";

const DB_NAME = "afterwrd-diary";
const AES = { name: "AES-GCM", length: 256 };
// What every passkey is asked for its secret with: the same for every diary (the secret is the passkey's own).
const PRF_SALT = sha256(utf8("afterwrd diary prf 1"));
export const NEEDS_CODE = "Type your recovery code to unlock your diary on this device.";

const store = (mode, work) => new Promise((resolve, reject) => {
  const open = indexedDB.open(DB_NAME, 1);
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
/** Keeps the diary key here: not extractable when a passkey here can open a copy of it (see the top). */
async function keep(/** @type {BufferSource} */ raw, /** @type {boolean} */ byPasskey) {
  const key = await crypto.subtle.importKey("raw", raw, AES, !byPasskey, ["encrypt", "decrypt"]);
  await store("readwrite", (s) => s.put(key, "diary"));
}
/** The diary key's own fingerprint, which every copy the site keeps must have (src/posts/diary.js): it says nothing of the key. */
const keyCheck = async (/** @type {Uint8Array} */ raw) => b64url(await sha256(tagged("diary", concat(utf8("check\n"), raw))));
/** Locks the diary on this browser: the key goes (its locked copies stay with the site). */
export const lock = () => store("readwrite", (s) => s.delete("diary"));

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
const send = async (body) => {
  const res = await fetch("/_admin/diary/keys", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error ?? "Your site didn't keep it. Try again.");
};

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
  if (got) await send({ kind: "passkey", credential: got.credential, wrapped: await wrap(await lockKeyFrom(got.secret), raw), check: await keyCheck(raw) });
  return Boolean(got);
}
/** Locks a copy of `raw` with the recovery code `tidy`, whose recovery key's public half is `recovery`, for the site. */
const sendRecoveryCopy = async (raw, tidy, recovery) =>
  send({ kind: "recovery", credential: recovery, wrapped: await wrap(await lockKeyFrom(utf8(tidy)), raw), check: await keyCheck(raw) });

/**
 * Sets the diary up: a new key, a copy locked with the owner's recovery code (`code`, checked first against their
 * identity's recovery key, `recovery`, so a mistyped one can't lock anything), and one for this passkey if it can.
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

/** Unlocks the diary here with a passkey's secret; throws NEEDS_CODE if none of this browser's passkeys has a copy. */
export async function unlock(data) {
  const raw = await openWithPasskey(data);
  // No copy for this passkey, or one that doesn't open (it's the recovery code's turn, which puts a good one back).
  if (!raw) throw new Error(NEEDS_CODE);
  await keep(raw, true);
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

/**
 * Before making a new recovery code (Your devices): if there's a diary, its key's bytes are got now, from this
 * browser's passkey's copy (asking for it), or from the key kept here where it was kept extractable, so it can be locked
 * with the new code too (relock). Returns whether there's a diary; throws if it can't be opened.
 */
export async function readyToRelock() {
  const data = await (await fetch("/_admin/diary/keys")).json();
  if (!data.keys?.some((k) => k.kind === "recovery")) return false;
  const kept = await diaryKey();
  relockRaw = kept?.extractable ? new Uint8Array(await crypto.subtle.exportKey("raw", kept)) : await openWithPasskey(data);
  if (!relockRaw) {
    throw new Error(kept
      ? "Your diary is locked with your recovery code too, and your passkey didn't open it. Try again, and choose the passkey you use on this device."
      : "Your diary is locked with your recovery code too. Unlock it first (Diary, behind your picture), so it can be locked with the new one.");
  }
  // Opened with the passkey: kept here unextractable from now on, if it wasn't kept here at all.
  if (!kept) await keep(relockRaw, true);
  return true;
}

/** Locks the diary with a new recovery code (`code`, whose recovery key's public half is `recovery`), once it's signed. */
export async function relock(code, recovery) {
  const raw = relockRaw;
  relockRaw = null;
  const tidy = tidyRecoveryCode(code);
  if (!raw || !tidy) throw new Error("Your diary couldn't be locked with your new recovery code: unlock it on Diary and try again.");
  await sendRecoveryCopy(raw, tidy, recovery);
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
    const entry = JSON.parse(new TextDecoder().decode(bytes));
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
  for (const box of boxes) {
    if (box.dataset.opened) continue;
    let sealed = null;
    try { sealed = JSON.parse(box.dataset.sealed ?? ""); } catch {}
    const entry = sealed && (await open(key, sealed));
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
  document.documentElement.dataset.diary = "open";
  document.dispatchEvent(new CustomEvent("afterwrd-diary"));
}

openAll();
