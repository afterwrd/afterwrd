// The challenge a passkey signs (auth.js sign-in and registration, keyroutes.js, recover.js), carried in a cookie this
// site signs (an HMAC with a key of its own, made on first use), and spent once used: single-use, without anonymous
// requests writing to the database. Also that HMAC for recover.js's own cookie (macOf, macOk).
import { fromBase64Url, now, randomToken, readCookie, toBase64Url } from "../base/util.js";
import { getSetting, SETTING, setSettingIfNone } from "../base/settings.js";

// __Host- cookies can only be set by this exact site, over HTTPS, for the whole site.
const CHALLENGE_COOKIE = "__Host-challenge";
const CHALLENGE_SECONDS = 5 * 60;

// A WebAuthn challenge travels in a signed cookie rather than the database, so strangers asking to sign in
// cost nothing but a request. It's recorded only once a passkey has verified against it, which makes each
// challenge single-use without letting anonymous requests write to the database.

export async function withChallenge(env, purpose, challenge, response) {
  const expires = now() + CHALLENGE_SECONDS;
  const value = `${challenge}.${expires}.${await macOf(env, `${purpose}.${challenge}.${expires}`)}`;
  response.headers.append("Set-Cookie",
    `${CHALLENGE_COOKIE}=${value}; Path=/; Max-Age=${CHALLENGE_SECONDS}; HttpOnly; Secure; SameSite=Strict`);
  return response;
}

export async function readChallenge(request, env, purpose) {
  const [challenge, expires, mac] = (readCookie(request, CHALLENGE_COOKIE) ?? "").split(".");
  if (!challenge || !mac || !(Number(expires) > now())) return null;
  return (await macOk(env, `${purpose}.${challenge}.${expires}`, mac)) ? challenge : null;
}

/** Records a challenge as used; false if it already was (a replay). */
export async function spendChallenge(env, challenge) {
  const [, recorded] = await env.DB.batch([
    env.DB.prepare("DELETE FROM used_challenges WHERE expires_at < ?").bind(now()),
    env.DB.prepare("INSERT OR IGNORE INTO used_challenges (challenge, expires_at) VALUES (?, ?)")
      .bind(challenge, now() + CHALLENGE_SECONDS),
  ]);
  return recorded.meta.changes === 1;
}

let signingKey = null;

// One random key per site, made on first use and kept in the settings table.
async function key(env) {
  if (!signingKey) {
    await setSettingIfNone(env.DB, SETTING.challengeKey, randomToken()).run();
    const value = String(await getSetting(env.DB, SETTING.challengeKey));
    signingKey = await crypto.subtle.importKey("raw", fromBase64Url(value), { name: "HMAC", hash: "SHA-256" }, false,
      ["sign", "verify"]);
  }
  return signingKey;
}

/** An HMAC of `text` with this site's challenge key, for a cookie only it could have set (recover.js). */
export async function macOf(env, text) {
  return toBase64Url(new Uint8Array(await crypto.subtle.sign("HMAC", await key(env), new TextEncoder().encode(text))));
}

/** Whether `mac` is macOf(`text`). */
export async function macOk(env, text, mac) {
  try {
    return await crypto.subtle.verify("HMAC", await key(env), fromBase64Url(mac), new TextEncoder().encode(text));
  } catch {
    return false;
  }
}
