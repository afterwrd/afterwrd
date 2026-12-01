// The owner's profile (their name), signed by this browser's key in the background (afterwrd 2: src/keys.js), so
// friends' sites can show it knowing it's theirs. No prompt: the browser key already signs for the owner. A browser
// without one (not signed in since signing was set up, or it can't make keys) leaves it for another that has.
import { decode, signAs, fromB64url } from "./signed.js";
import { savedKey } from "./browserkey.js";

/** Signs `bytes` (base64url, the profile the site made) and hands it back to the site. */
export async function signProfile(bytes) {
  const key = await savedKey();
  if (!key?.person || key.expires < Date.now() / 1000) return;
  const signature = await signAs("profile", key.privateKey, fromB64url(bytes));
  await fetch("/_admin/keys/profile", { method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ bytes, key: key.publicKey, signature }) });
}

/**
 * Signs the owner's birthday say-so (`bytes`, base64url, as the site made it: src/birthdays.js) and hands it back. With
 * `chosen` ({on, month, day, post}: what the owner just saved on its page), only if it says exactly that; without, it's
 * the same say-so again as its key runs out, which the site only asks for when nothing's changed (birthdayToSign).
 */
export async function signBirthday(bytes, chosen = null) {
  const key = await savedKey();
  if (!key?.person || key.expires < Date.now() / 1000) return;
  const said = decode(fromB64url(bytes) ?? new Uint8Array());
  if (!said || said.kind !== "birthday" || said.person !== key.person) return;
  if (chosen && (said.on !== chosen.on || (chosen.on && (said.month !== chosen.month || said.day !== chosen.day || said.post !== chosen.post)))) return;
  const signature = await signAs("birthday", key.privateKey, fromB64url(bytes));
  await fetch("/_admin/birthday/sign", { method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ bytes, key: key.publicKey, signature }) });
}
