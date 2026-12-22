// The site's hosting key (docs/signed-conversations.md, section 1; settings 'hosting_key', made on first use): it signs
// what the site does as host, and its calls to other sites, never anything as the owner. The owner can give the site a
// new one (keyroutes.js, the "hosting" change), for when someone else may have had a copy: it's kept beside the old one
// ('hosting_key_next') and signs from when the change takes effect (security review 2026-12 A1). Its private half is
// never extractable once read, and lives only in this module's memory and in settings.
import { makeStamp } from "../signed/recordcheck.js";
import { b64url, fingerprintOf, fromB64url, newKeyPair } from "../../public/static/signed.js";
import { now } from "../base/util.js";
import { ownIdentity } from "./owner.js";
import { getSetting, SETTING, setSetting, setSettingIfNone } from "../base/settings.js";

const PKCS8_PREFIX = "MC4CAQAwBQYDK2VwBCIEI"; // base64url of an Ed25519 PKCS #8 key's fixed first bytes, for a sanity check

/** @type {{ privateKey: CryptoKey, publicKey: string, until: number | null } | null} the key in use, until when */
let hosting = null;

/** A hosting key kept in settings (PKCS #8, base64url) as {privateKey, publicKey (base64url)}. */
async function readHostingKey(value) {
  if (!String(value).startsWith(PKCS8_PREFIX)) throw new Error("The hosting key isn't readable.");
  const pkcs8 = fromB64url(String(value));
  const extractable = await crypto.subtle.importKey("pkcs8", pkcs8, { name: "Ed25519" }, true, ["sign"]);
  const { x } = /** @type {JsonWebKey} */ (await crypto.subtle.exportKey("jwk", extractable));
  return { privateKey: await crypto.subtle.importKey("pkcs8", pkcs8, { name: "Ed25519" }, false, ["sign"]), publicKey: String(x) };
}

/**
 * The site's hosting key: {privateKey, publicKey (base64url)}, made on first use and kept in settings. While the owner's
 * "hosting" change waits, the new key is kept beside it ('hosting_key_next') and the old one signs; once the change is
 * in effect here, the new one takes the old one's place. A new key no change names (cancelled, or never signed) is
 * never used, and the next one made replaces it.
 */
export async function hostingKey(env) {
  if (hosting && (hosting.until === null || now() < hosting.until)) return hosting;
  hosting = null;
  const db = env.DB;
  let stored = await getSetting(db, SETTING.hostingKey);
  if (stored === null) {
    const pair = await newKeyPair(true);
    const pkcs8 = b64url(/** @type {ArrayBuffer} */ (await crypto.subtle.exportKey("pkcs8", pair.privateKey)));
    await setSettingIfNone(db, SETTING.hostingKey, pkcs8).run();
    stored = await getSetting(db, SETTING.hostingKey); // whichever won a race
  }
  const next = await getSetting(db, SETTING.hostingKeyNext);
  let until = null;
  if (next) {
    const pair = await readHostingKey(next);
    const { state } = (await ownIdentity(db)) ?? {};
    if (state?.current.hosting === pair.publicKey) {
      await db.batch([
        db.prepare("UPDATE settings SET value = ? WHERE key = ?").bind(next, SETTING.hostingKey),
        db.prepare("DELETE FROM settings WHERE key = ? AND value = ?").bind(SETTING.hostingKeyNext, next),
      ]);
      hosting = { ...pair, until: null };
      return hosting;
    }
    if (state?.pending?.hosting === pair.publicKey) until = state.effectiveAt;
  }
  hosting = { ...(await readHostingKey(String(stored))), until };
  return hosting;
}

/**
 * A new hosting key for the owner's "hosting" change (or a recovery's "devices", or a group's: groupidentity.js), kept
 * beside the one in use until the change takes effect (hostingKey). Returns its public half. Starting again before
 * signing makes another in its place.
 */
export async function newHostingKey(env) {
  const pair = await newKeyPair(true);
  const pkcs8 = b64url(/** @type {ArrayBuffer} */ (await crypto.subtle.exportKey("pkcs8", pair.privateKey)));
  await setSetting(env.DB, SETTING.hostingKeyNext, pkcs8).run();
  hosting = null;
  return (await readHostingKey(pkcs8)).publicKey;
}

/** The public halves of the hosting keys this site holds: the one in use and any new one waiting. */
export async function heldHostingKeys(env) {
  const next = await getSetting(env.DB, SETTING.hostingKeyNext);
  return [(await hostingKey(env)).publicKey, ...(next ? [(await readHostingKey(next)).publicKey] : [])];
}

/** Forgets the key in use, so the next hostingKey() reads it again: after the owner's identity changes (ownchain.js). */
export function forgetHostingKey() {
  hosting = null;
}

/**
 * The owner's record `sent`, signed by a browser key that signs for them here now (the caller has checked), stamped by
 * this site as it passes it on: its hosting key's word that it did, now (recordcheck.js makeStamp). Readers check what
 * allowed the key at that time rather than at the host's word for when it took it (security review 2026-11 M2).
 * @template {{ record: string }} T @param {Env} env @param {T} sent @returns {Promise<T & { stamp: { at: number, sig: string } }>}
 */
export async function stampOwnRecord(env, sent) {
  const { privateKey } = await hostingKey(env);
  return { ...sent, stamp: await makeStamp(privateKey, await fingerprintOf("record", fromB64url(sent.record)), now()) };
}
