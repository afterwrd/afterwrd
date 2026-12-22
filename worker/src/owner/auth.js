// Passkey sign-in, for the owner only. Your devices (or setup, or scripts/owner.mjs) makes a one-time link; opening
// it registers a passkey on that device, which then signs in. Nothing here
// needs a password or email.
import { selfHosted, serverCommand } from "../base/hosting.js";
import {
  generateAuthenticationOptions,
  generateRegistrationOptions,
  verifyAuthenticationResponse,
  verifyRegistrationResponse,
} from "@simplewebauthn/server";
import { createDeviceLink, DEVICE_LINK_SECONDS } from "./admin.js";
import { holdsKey, keepDelegation, loginDelegation, sentDelegation } from "./browserkeys.js";
import { handleRecover, recovering, recoveryDone } from "./recover.js";
import { deviceLinkPage, loginPage, messagePage, setupPage, signOutPage } from "../views/pages.js";
import { fromBase64Url, htmlResponse, json, now, randomToken, readCookie, sameSecret, sha256Hex, toBase64Url, readJson } from "../base/util.js";
import { b64url, fingerprintOf, statementsChallenge } from "../../public/static/signed.js";
import { getSetting, SETTING, setSettingIfNone } from "../base/settings.js";
import { hasIdentity } from "./owner.js";
import { logError } from "../base/errors.js";

// __Host- cookies can only be set by this exact site, over HTTPS, for the whole site.
const SESSION_COOKIE = "__Host-session";
const CHALLENGE_COOKIE = "__Host-challenge";
const SESSION_SECONDS = 30 * 24 * 3600;
const CHALLENGE_SECONDS = 5 * 60;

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

export async function handleAuth(request, env, url) {
  if (request.method === "POST" && request.headers.get("Origin") !== url.origin) {
    return json({ error: "Request from another site" }, 403);
  }
  const route = `${request.method} ${url.pathname}`;
  const body = request.method === "POST" && request.headers.get("Content-Type")?.startsWith("application/json")
    ? await readJson(request)
    : {};
  try {
    if (route === "GET /_auth/login") {
      // Signed in already (a link to this page in someone's comment, say): straight on, as the page would after signing
      // in. Its script clears what this browser keeps for a signed-out visitor (its key, unsent words), which mustn't
      // happen to someone who is signed in (security review 2026-11 L1).
      // Never on to starting a Connect or a lasting permission: those only start from the site's own pages, by a press,
      // and a link through here would get past that (security review 2026-11 L3).
      const asked = safeNext(url.searchParams.get("next"), url);
      const next = asked.startsWith("/_cloudflare/") ? "/" : asked;
      if (await currentUser(request, env)) return Response.redirect(new URL(next, url.origin).toString(), 302);
      return htmlResponse(loginPage(next, { recoverCommand: selfHosted(env) ? serverCommand("recover") : null }));
    }
    // Signing out is a form post, so another site can't sign people out by linking here.
    if (route === "GET /_auth/logout") return htmlResponse(signOutPage());
    if (route === "POST /_auth/logout") return await logout(request, env);
    if (route === "GET /_auth/setup" || route === "POST /_auth/setup") return await setup(request, env, url, body);
    // Lost every passkey: back in through the site's Cloudflare account (recover.js).
    if (url.pathname === "/_auth/recover" || url.pathname.startsWith("/_auth/recover/")) {
      const signedIn = request.method === "GET" && url.pathname === "/_auth/recover" && Boolean(await currentUser(request, env));
      const answer = await handleRecover(request, env, url, body, signedIn);
      if (answer) return answer;
    }
    if (request.method === "GET" && url.pathname.startsWith("/_auth/device/")) {
      const link = await findDeviceLink(env, url.pathname.slice("/_auth/device/".length));
      return link
        ? htmlResponse(deviceLinkPage(link.name))
        : htmlResponse(messagePage("This link has expired or has already been used. Make a new one from Your devices."), 404);
    }
    // `return await` so a rejected verification lands in the catch below.
    if (route === "POST /_auth/register/options") return await registerOptions(env, url, body);
    if (route === "POST /_auth/register/verify") return await registerVerify(request, env, url, body);
    if (route === "POST /_auth/login/options") return await loginOptions(env, url, body);
    if (route === "POST /_auth/login/verify") return await loginVerify(request, env, url, body);
  } catch (error) {
    // The browser gets a plain message; the details stay in the log, as some come from the database or the passkey
    // library and would tell a stranger more than they need.
    logError(route, error);
    return json({ error: "That didn't work. Try again." }, 400);
  }
  return new Response("Not found", { status: 404 });
}

// --- first-run setup (from the installer) ------------------------------------

// The installer deploys afterwrd with a one-time SETUP_CODE and sends its owner to /_auth/setup?code=…. Until
// someone has a passkey, that link makes (or remakes) the owner's device link, so an abandoned setup can be finished
// later. Once any passkey exists it does nothing.
async function setup(request, env, url, body) {
  const code = request.method === "POST" ? String(body.code ?? "") : url.searchParams.get("code") ?? "";
  if (!env.SETUP_CODE || !(await sameSecret(code, env.SETUP_CODE))) {
    return htmlResponse(messagePage("This setup link isn't valid."), 403);
  }
  if (await env.DB.prepare("SELECT 1 FROM credentials LIMIT 1").first()) {
    return htmlResponse(messagePage("This site is already set up. Sign in with your passkey."), 409);
  }
  if (request.method === "GET") return htmlResponse(setupPage());

  const name = String(body.name ?? "").trim().slice(0, 100);
  if (!name) return json({ error: "Give your name." }, 400);
  let owner = await env.DB.prepare("SELECT id FROM users LIMIT 1").first();
  if (owner) {
    await env.DB.prepare("UPDATE users SET name = ? WHERE id = ?").bind(name, owner.id).run();
  } else {
    // Only creates the owner while there's still no one, so two setups racing can't both succeed.
    owner = await env.DB.prepare(`INSERT INTO users (name, created_at)
      SELECT ?, ? WHERE NOT EXISTS (SELECT 1 FROM users) RETURNING id`).bind(name, now()).first();
    if (!owner) return json({ error: "This site is already set up." }, 409);
  }
  // One live setup link at a time, so an earlier one (from a shared or synced link) can't be kept back.
  await env.DB.prepare("DELETE FROM device_links WHERE user_id = ? AND used_at IS NULL").bind(owner.id).run();
  return json({ link: await createDeviceLink(env, url, owner.id, DEVICE_LINK_SECONDS) });
}

// --- registration (from a device link) -----------------------------------------

async function registerOptions(env, url, { token }) {
  const link = await findDeviceLink(env, token);
  if (!link) return json({ error: "This link has expired or has already been used." }, 400);
  const { results: existing } = await env.DB.prepare("SELECT id, transports FROM credentials WHERE user_id = ?")
    .bind(link.user_id).all();
  const options = await generateRegistrationOptions({
    rpName: "afterwrd",
    rpID: url.hostname,
    userName: link.name,
    userID: /** @type {Uint8Array<ArrayBuffer>} */ (new TextEncoder().encode(String(link.user_id))),
    attestationType: "none",
    excludeCredentials: existing.map((c) => ({ id: c.id, transports: JSON.parse(c.transports) })),
    // The device checks it's you (face, fingerprint or PIN), not just that someone pressed it; the checks below insist too.
    authenticatorSelection: { residentKey: "required", userVerification: "required" },
  });
  return withChallenge(env, "register", options.challenge, json(options));
}

async function registerVerify(request, env, url, { token, response }) {
  const link = await findDeviceLink(env, token);
  const challenge = await readChallenge(request, env, "register");
  if (!link || !challenge) return json({ error: "This link has expired or the request timed out." }, 400);
  const { verified, registrationInfo } = await verifyRegistrationResponse({
    response,
    expectedChallenge: challenge,
    expectedOrigin: url.origin,
    expectedRPID: url.hostname,
    requireUserVerification: true,
  });
  if (!verified || !(await spendChallenge(env, challenge))) return json({ error: "The passkey couldn't be verified." }, 400);

  // Spend the link before storing the passkey, so two registrations racing on one link can't both succeed.
  const spent = await env.DB.prepare("UPDATE device_links SET used_at = ? WHERE token_hash = ? AND used_at IS NULL")
    .bind(now(), link.token_hash).run();
  if (!spent.meta.changes) return json({ error: "This link has already been used." }, 400);

  const { credential } = registrationInfo;
  // The link a recovery through Cloudflare made (recover.js): this passkey replaces all the others.
  const recovery = (await recovering(env.DB))?.link === link.token_hash;
  const [, , count] = await env.DB.batch([
    env.DB.prepare(
      `INSERT INTO credentials (id, user_id, public_key, counter, transports, created_at, last_used_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
    ).bind(credential.id, link.user_id, toBase64Url(credential.publicKey), credential.counter,
      JSON.stringify(credential.transports ?? []), now(), now()),
    // The first passkey ends setup: any other unused link for the owner (setup can be posted more than once) goes.
    env.DB.prepare(`DELETE FROM device_links WHERE user_id = ?1 AND used_at IS NULL
      AND (SELECT COUNT(*) FROM credentials WHERE user_id = ?1) = 1`).bind(link.user_id),
    env.DB.prepare("SELECT COUNT(*) AS n FROM credentials WHERE user_id = ?").bind(link.user_id),
    ...(recovery ? recoveryDone(env.DB, link.user_id, credential.id) : []),
  ]);
  // The first passkey is the end of a new site's setup: the page goes on to its permissions (setupPermissionsPage).
  const first = /** @type {{ n: number } | undefined} */ (count.results?.[0])?.n === 1;
  // signing: the owner has an identity, so this device's page goes on to be let sign for them (keyroutes.js joinPage).
  return startSession(env, link.user_id, json({ ok: true, first, signing: !first && !recovery && (await hasIdentity(env.DB)) }), credential.id);
}

// --- sign-in ---------------------------------------------------------------

// Signing in also lets this browser's key sign for the owner for 30 days (browserkeys.js), in the same prompt:
// the passkey signs a challenge made from the server's random nonce and the delegation's fingerprint, so a sign-in is
// still single-use, and the delegation can be checked by anyone later. A site whose owner hasn't set up signing yet
// (or a browser that didn't send a key) signs in as before, on the nonce alone.
/** @param {any} env @param {URL} url @param {{ browserKey?: string }} [body] */
async function loginOptions(env, url, body = {}) {
  const { browserKey } = body;
  const options = await generateAuthenticationOptions({ rpID: url.hostname, userVerification: "required" });
  const nonce = options.challenge;
  const delegation = await loginDelegation(env, url, browserKey);
  if (!delegation) return withChallenge(env, "login", nonce, json(options));
  const challenge = await statementsChallenge(nonce, [await fingerprintOf("delegation", delegation)]);
  return withChallenge(env, "login", nonce, json({ ...options, challenge, afterwrd: { delegation: b64url(delegation) } }));
}

async function loginVerify(request, env, url, { response, delegation: sent, possession }) {
  const challenge = await readChallenge(request, env, "login");
  if (!challenge) return json({ error: "The request timed out. Try again." }, 400);
  // The delegation the options gave, if any: the passkey signed the nonce and its fingerprint together.
  const delegation = sent === undefined ? null : await sentDelegation(env, url, sent);
  // …and only for a key this browser holds (browserkeys.js holdsKey).
  if (sent !== undefined && (!delegation || !(await holdsKey(delegation, possession)))) return json({ error: "That didn't work. Try again." }, 400);
  const statements = delegation ? [await fingerprintOf("delegation", delegation)] : null;
  const stored = await env.DB.prepare(
    "SELECT * FROM credentials WHERE id = ?",
  ).bind(String(response?.id)).first();
  if (!stored) return json({ error: "That passkey isn't recognised here." }, 400);
  // While a recovery through Cloudflare waits for its new passkey (recover.js), the older ones can't sign in, so
  // whoever has a lost device can't get back in and cancel it. (Once it's made, they're removed.)
  const pending = await recovering(env.DB);
  if (pending && stored.created_at <= pending.at) {
    return json({ error: "Someone is getting back into your site without a passkey, so the passkeys from before can't sign in for the next hour." }, 403);
  }

  const { verified, authenticationInfo } = await verifyAuthenticationResponse({
    response,
    expectedChallenge: statements ? await statementsChallenge(challenge, statements) : challenge,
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
  if (!verified || !(await spendChallenge(env, challenge))) return json({ error: "The passkey couldn't be verified." }, 400);
  await env.DB.prepare("UPDATE credentials SET counter = ?, last_used_at = ? WHERE id = ?")
    .bind(authenticationInfo.newCounter, now(), stored.id).run();
  // signing: this browser's key may now sign for the owner (keyroutes.js). keys: "setup" when the owner hasn't set up
  // signing yet, so the page goes on to do it; "device" when this passkey isn't one of the identity's yet.
  let answer = { ok: true, signing: false, keys: delegation || (await hasIdentity(env.DB)) ? null : "setup" };
  return startSession(env, stored.user_id, json(answer), stored.id, async (sessionHash) => {
    if (!delegation) return json(answer);
    const r = response.response ?? {};
    const proof = { credential: stored.id, nonce: challenge, statements, response: { authenticatorData: r.authenticatorData,
      clientDataJSON: r.clientDataJSON, signature: r.signature, ...(r.userHandle ? { userHandle: r.userHandle } : {}) } };
    const kept = await keepDelegation(env, { bytes: delegation, proof, credentialId: stored.id, sessionHash });
    answer = kept ? { ok: true, signing: true, keys: null, person: kept.person, expires: kept.expires } : { ok: true, signing: false, keys: "device" };
    return json(answer);
  });
}

async function logout(request, env) {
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

// --- challenges ----------------------------------------------------------------

// A WebAuthn challenge travels in a signed cookie rather than the database, so strangers asking to sign in
// cost nothing but a request. It's recorded only once a passkey has verified against it, which makes each
// challenge single-use without letting anonymous requests write to the database.

export async function withChallenge(env, purpose, challenge, response) {
  const expires = now() + CHALLENGE_SECONDS;
  const value = `${challenge}.${expires}.${await sign(env, `${purpose}.${challenge}.${expires}`)}`;
  response.headers.append("Set-Cookie",
    `${CHALLENGE_COOKIE}=${value}; Path=/; Max-Age=${CHALLENGE_SECONDS}; HttpOnly; Secure; SameSite=Strict`);
  return response;
}

export async function readChallenge(request, env, purpose) {
  const [challenge, expires, mac] = (readCookie(request, CHALLENGE_COOKIE) ?? "").split(".");
  if (!challenge || !mac || !(Number(expires) > now())) return null;
  return (await verify(env, `${purpose}.${challenge}.${expires}`, mac)) ? challenge : null;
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
export async function sign(env, text) {
  return toBase64Url(new Uint8Array(await crypto.subtle.sign("HMAC", await key(env), new TextEncoder().encode(text))));
}

export async function verify(env, text, mac) {
  try {
    return await crypto.subtle.verify("HMAC", await key(env), fromBase64Url(mac), new TextEncoder().encode(text));
  } catch {
    return false;
  }
}

// --- storage ---------------------------------------------------------------

async function findDeviceLink(env, token) {
  if (!token) return null;
  return env.DB.prepare(
    `SELECT l.token_hash, u.id AS user_id, u.name FROM device_links l JOIN users u ON u.id = l.user_id
     WHERE l.token_hash = ? AND l.used_at IS NULL AND l.expires_at > ?`,
  ).bind(await sha256Hex(String(token)), now()).first();
}

/**
 * Starts a session for `userId` and sets its cookie on `response`. `then`, if given, runs once the session exists,
 * with its hash, and gives the response to send instead (its cookie is set on that).
 * @param {(sessionHash: string) => Promise<Response>} [then]
 */
async function startSession(env, userId, response, credentialId, then) {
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

// --- helpers ---------------------------------------------------------------

// Only a path on this site, resolved the way the browser will resolve it: "/\evil.example" and "/\t/evil.example"
// both look like paths but take browsers to another site. So does a path that resolves to "//…" ("/.//evil.example"):
// browsers read that as another site's address.
export function safeNext(next, url) {
  if (!next) return "/";
  let target;
  try {
    target = new URL(next, url.origin);
  } catch {
    return "/";
  }
  if (target.origin !== url.origin || target.pathname.startsWith("/_auth/") || /^\/[/\\]/.test(target.pathname)) return "/";
  return target.pathname + target.search + target.hash;
}

/** Where a form's `back` field says to go back to, as a path on this site: `safeNext` is the only thing that reads it. */
export function backPath(form, url, fallback = "/") {
  return safeNext(String(form.get("back") ?? fallback), url);
}

/** The same, as a URL on this site (to set a hash on, or to send the person on to). */
export function backTo(form, url, fallback = "/") {
  return new URL(backPath(form, url, fallback), url.origin);
}

