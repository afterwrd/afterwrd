// Kind of file: public (served before sign-in: src/base/static.js PUBLIC_SIGNING), for browsers only. The one rule: it may import
// only other public files (today signed.js), or the sign-in page fails in a signed-out browser.
// This browser's key (docs/signed-conversations.md, section 1). It's made here at sign-in, kept in
// IndexedDB, and can never be copied out, not even by this page: the browser keeps the private half and only signs
// with it. One passkey prompt at sign-in lets it sign for the owner for 30 days (src/owner/keys.js); everything it signs
// goes out through the owner's own site, which stops passing on what it signs as soon as the browser signs out.
//
// Without IndexedDB (some private windows) the key lasts only as long as the page: signing in again makes another.
import { newKeyPair, publicKeyText } from "./signed.js";

const DB = "afterwrd-keys";
const STORE = "keys";
const ID = "browser";

/** @typedef {{ privateKey: CryptoKey, publicKey: string, person: string | null, expires: number }} BrowserKey */

/** @returns {Promise<IDBDatabase>} */
function open() {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB, 1);
    request.onupgradeneeded = () => request.result.createObjectStore(STORE);
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

/** @param {IDBTransactionMode} mode @param {(store: IDBObjectStore) => IDBRequest} act */
async function use(mode, act) {
  const db = await open();
  try {
    return await new Promise((resolve, reject) => {
      const request = act(db.transaction(STORE, mode).objectStore(STORE));
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
  } finally { db.close(); }
}

/** The key this browser has, if any. @returns {Promise<BrowserKey | null>} */
export async function savedKey() {
  try { return (await use("readonly", (s) => s.get(ID))) ?? null; } catch { return null; }
}

export const CANT_SIGN = "This browser can't sign for you yet. Choose Let this browser sign, on Home or in Your devices.";

/**
 * The key, only if it may sign for the owner now: this browser has one, the site has allowed it, and its 30 days
 * (src/owner/keys.js) haven't run out. The one place that is tested; callers that must sign throw `CANT_SIGN` on null.
 * @returns {Promise<(BrowserKey & { person: string }) | null>}
 */
export async function signingKey() {
  const key = await savedKey();
  return key?.person && key.expires >= Date.now() / 1000 ? /** @type {BrowserKey & { person: string }} */ (key) : null;
}

/** A new key for this browser, replacing any it had; not yet allowed to sign for anyone. @returns {Promise<BrowserKey>} */
export async function newBrowserKey() {
  const pair = await newKeyPair(false);
  const key = { privateKey: pair.privateKey, publicKey: await publicKeyText(pair.publicKey), person: null, expires: 0 };
  try { await use("readwrite", (s) => s.put(key, ID)); } catch {}
  return key;
}

/** Notes that `key` may now sign for `person` until `expires` (seconds), once the site has said so. @param {BrowserKey} key */
export async function keyAllowed(key, person, expires) {
  try { await use("readwrite", (s) => s.put({ ...key, person, expires }, ID)); } catch {}
}

// What else a signed-in browser keeps, named here so that signing out clears all of it whatever the scripts that use it
// are called: the words being written (ui/drafts.js), and the unlocked diary key (diary.js).
export const DRAFT = "afterwrd-draft:"; // the start of each one's name in localStorage
export const DIARY_DB = "afterwrd-diary";

/**
 * Forgets everything this browser kept for the owner: once it's signed out, however that happened, a shared phone or
 * computer keeps nothing that signs or can be read. Each goes whether or not the others could.
 */
export async function forgetEverything() {
  try { Object.keys(localStorage).filter((k) => k.startsWith(DRAFT)).forEach((k) => localStorage.removeItem(k)); } catch {}
  try { indexedDB.deleteDatabase(DIARY_DB); } catch {}
  try { await use("readwrite", (s) => s.delete(ID)); } catch {}
}
