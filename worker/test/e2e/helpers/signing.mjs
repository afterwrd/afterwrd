// Signing as the tests need it: setting it up as a new owner does, this browser's key, and calls signed as a site.
import { signCall } from "../../../src/signed/signedcalls.js";
import { siteSql } from "./db.mjs";

/**
 * After a site's first passkey comes the recovery code (src/owner/keys.js, views/pages.js keysPage): said to be
 * kept, then one passkey prompt signs the owner's identity and this browser's key. `waitFor` is what that leads to.
 */
export async function setUpSigning(page, waitFor = () => page.waitForNavigation({ timeout: 30_000 })) {
  await page.waitForFunction(() => /^([0-9A-Z]{5}-){4}[0-9A-Z]{5}$/.test(document.getElementById("code")?.textContent ?? ""), { timeout: 15_000 });
  const code = await page.$eval("#code", (c) => c.textContent);
  if (await page.$("#kept")) await page.click("#kept"); // a box to tick, on a release before 3.3.1 (upgrade.mjs)
  await page.waitForSelector("#go:not([disabled])");
  await Promise.all([waitFor(), page.click("#go")]);
  return code;
}

/** What this browser keeps of its key (public/static/browserkey.js), as the page sees it; null if none. */
export const browserKeyOf = (page) => page.evaluate(() => new Promise((resolve) => {
  const open = indexedDB.open("afterwrd-keys", 1);
  open.onupgradeneeded = () => open.result.createObjectStore("keys");
  open.onerror = () => resolve(null);
  open.onsuccess = () => {
    const get = open.result.transaction("keys").objectStore("keys").get("browser");
    get.onerror = () => resolve(null);
    get.onsuccess = () => { const k = get.result; open.result.close();
      resolve(k ? { extractable: k.privateKey.extractable, publicKey: k.publicKey, person: k.person, expires: k.expires } : null); };
  };
}));

/**
 * A call from the site whose database is at `state` (its address `from`) to `url`, signed with that site's hosting
 * key, as its own code would make it (src/signed/calls.js callFriend): what friends' sites say to each other. `body` (an
 * object) makes it a POST. `headers` adds or replaces any. Returns the Response.
 */
export async function siteCall(state, from, url, body = null, { headers = {}, at } = {}) {
  const person = siteSql(state, "SELECT person FROM own_identity")[0].person;
  const privateKey = await crypto.subtle.importKey("pkcs8",
    Buffer.from(siteSql(state, "SELECT value FROM settings WHERE key = 'hosting_key'")[0].value, "base64url"), { name: "Ed25519" }, false, ["sign"]);
  const text = body === null ? null : JSON.stringify(body);
  const signed = await signCall({ method: text === null ? "GET" : "POST", url, body: text, person, from, privateKey, ...(at && { at }) });
  return fetch(url, { method: text === null ? "GET" : "POST", redirect: "manual",
    headers: { ...signed, ...(text !== null && { "Content-Type": "application/json" }), ...headers }, body: text });
}
