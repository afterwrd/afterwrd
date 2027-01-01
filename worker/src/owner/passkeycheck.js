// Checking what one of the owner's passkeys here answered: for signing in (auth.js) and opening the diary on a device
// that keeps its key locked (posts/diary.js). Spends the challenge, so an answer works once.
import { verifyAuthenticationResponse } from "@simplewebauthn/server";
import { fromBase64Url, now } from "../base/util.js";
import { spendChallenge } from "./challenge.js";

/** One of the owner's passkeys here, as kept, or null. @param {any} env @param {unknown} id */
export const storedPasskey = (env, id) => env.DB.prepare("SELECT * FROM credentials WHERE id = ?").bind(String(id)).first();

/**
 * Whether `response` is `stored`'s answer to `expected` (the challenge, or one made from it), with the person checked by
 * their device. `challenge`: the site's own, spent.
 * @param {any} env @param {URL} url @param {{ response: any, stored: any, challenge: string, expected?: string }} answer
 */
export async function passkeyAnswered(env, url, { response, stored, challenge, expected = challenge }) {
  const { verified, authenticationInfo } = await verifyAuthenticationResponse({
    response,
    expectedChallenge: expected,
    expectedOrigin: url.origin,
    expectedRPID: url.hostname,
    requireUserVerification: true,
    credential: {
      id: stored.id,
      publicKey: fromBase64Url(stored.public_key),
      counter: stored.counter,
      transports: JSON.parse(stored.transports),
    },
  });
  if (!verified || !(await spendChallenge(env, challenge))) return false;
  await env.DB.prepare("UPDATE credentials SET counter = ?, last_used_at = ? WHERE id = ?")
    .bind(authenticationInfo.newCounter, now(), stored.id).run();
  return true;
}
