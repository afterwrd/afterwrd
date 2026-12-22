// The owner's sessions: a cookie per signed-in device (only its hash is kept), started by a passkey's sign-in (auth.js)
// and ended by signing out, or from Your devices.
import { htmlResponse, json, now, randomToken, readCookie, sha256Hex } from "../base/util.js";
import { messagePage } from "../views/pages.js";

// __Host- cookies can only be set by this exact site, over HTTPS, for the whole site.
const SESSION_COOKIE = "__Host-session";
const SESSION_SECONDS = 30 * 24 * 3600;

/** The signed-in owner this request comes from (their users row, with the session's passkey and hash), or null. */
export async function currentUser(request, env) {
  const token = readCookie(request, SESSION_COOKIE);
  if (!token) return null;
  return env.DB.prepare(
    // session_credential: the passkey this device signed in with.
    // session_hash: which session this is, so a device turned on for notifications here goes when it signs out (push.js).
    `SELECT u.*, s.credential_id AS session_credential, s.token_hash AS session_hash FROM sessions s JOIN users u ON u.id = s.user_id
     WHERE s.token_hash = ? AND s.expires_at > ?`,
  ).bind(await sha256Hex(token), now()).first();
}

/**
 * Starts a session for `userId` and sets its cookie on `response`. `then`, if given, runs once the session exists,
 * with its hash, and gives the response to send instead (its cookie is set on that).
 * @param {(sessionHash: string) => Promise<Response>} [then]
 */
export async function startSession(env, userId, response, credentialId, then) {
  const token = randomToken();
  // Not for a passkey from before a recovery through Cloudflare that's still waiting (recover.js), even if the sign-in
  // began before it did: loginVerify's own check could be a moment too early.
  const [, made] = await env.DB.batch([
    env.DB.prepare("DELETE FROM sessions WHERE expires_at < ?").bind(now()),
    env.DB.prepare(`INSERT INTO sessions (token_hash, user_id, expires_at, credential_id) SELECT ?1, ?2, ?3, ?4
      WHERE NOT EXISTS (SELECT 1 FROM settings s JOIN credentials c ON c.id = ?4 WHERE s.key = 'recovering'
        AND json_extract(s.value, '$.until') > ?5 AND c.created_at <= json_extract(s.value, '$.at'))`)
      .bind(await sha256Hex(token), userId, now() + SESSION_SECONDS, credentialId, now()),
  ]);
  if (!made.meta.changes) {
    return json({ error: "Someone is getting back into your site without a passkey, so the passkeys from before can't sign in for the next hour." }, 403);
  }
  if (then) response = await then(await sha256Hex(token));
  response.headers.append("Set-Cookie",
    `${SESSION_COOKIE}=${token}; Path=/; Max-Age=${SESSION_SECONDS}; HttpOnly; Secure; SameSite=Lax`);
  return response;
}

/** Signs this device out: its session, its notifications and its browser key here; and clears what the browser kept. */
export async function logout(request, env) {
  const token = readCookie(request, SESSION_COOKIE);
  if (token) {
    // And a device that turned notifications on while signed in here stops getting them (push.js).
    const hash = await sha256Hex(token);
    await env.DB.batch([
      env.DB.prepare("DELETE FROM sessions WHERE token_hash = ?").bind(hash),
      env.DB.prepare("DELETE FROM push_devices WHERE session_hash = ?").bind(hash),
      // And this browser's key stops signing for the owner here (browserkeys.js).
      env.DB.prepare("DELETE FROM delegations WHERE session_hash = ?").bind(hash),
    ]);
  }
  const response = htmlResponse(messagePage("You've signed out.", { href: "/_auth/login", label: "Sign in again" }));
  response.headers.append("Set-Cookie", `${SESSION_COOKIE}=; Path=/; Max-Age=0; HttpOnly; Secure; SameSite=Lax`);
  // Nor should an hour's Cloudflare connection (cloudflare.js), for browsers that don't clear cookies below.
  response.headers.append("Set-Cookie", "cf_token=; Path=/; Max-Age=0; HttpOnly; Secure; SameSite=Strict");
  // Photos are cached for a long time; on a shared computer they shouldn't outlive the session.
  // And "storage": anything kept in this browser for the site, a service worker it didn't make included (security
  // review 2026-11 M13). The site's own comes back on the next page; this device's notifications are off already.
  response.headers.set("Clear-Site-Data", '"cache", "cookies", "storage"');
  return response;
}
