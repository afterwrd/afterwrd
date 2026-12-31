// Letting this browser sign for the owner while it's signed in, with one passkey prompt, as at sign-in (src/owner/keyroutes.js
// browser/start and browser/finish). For a browser that can't: it never made a key (signed in before the owner had an
// identity here, or before a move: import/move.js), or its key's 30 days ran out (pages/letsign.js).
import { newBrowserKey, keyAllowed } from "./browserkey.js";
import { passkeySigns } from "./passkey.js";
import { postJson } from "./post.js";
import { fingerprintOf, fromB64url, signAs } from "./signed.js";

/** Makes this browser a key and has one of the owner's passkeys let it sign for them. */
export async function letThisBrowserSign() {
  const key = await newBrowserKey();
  const start = await postJson("/_admin/keys/browser/start", { browserKey: key.publicKey });
  const delegation = fromB64url(start.delegation);
  const response = await passkeySigns(start.nonce, [await fingerprintOf("delegation", delegation)], start.allow);
  // This browser signs the delegation with its own key too, showing it holds the key it names (keys.js holdsKey).
  const possession = await signAs("delegation", key.privateKey, delegation);
  const done = await postJson("/_admin/keys/browser/finish", { delegation: start.delegation, response, possession });
  await keyAllowed(key, done.person, done.expires);
}
