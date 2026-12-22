// Passkey sign-in, for the owner only: the /_auth/ routes, first-run setup, registering a passkey and signing in.
// Sessions are session.js's, the challenge challenge.js's, and where to go next redirects.js's. Your devices (or setup, or scripts/owner.mjs) makes a one-time link; opening
// it registers a passkey on that device, which then signs in. Nothing here
// needs a password or email.
import { selfHosted, serverCommand } from "../base/hosting.js";
import {
  generateAuthenticationOptions,
  generateRegistrationOptions,
  verifyAuthenticationResponse,
  verifyRegistrationResponse,
} from "@simplewebauthn/server";
import { createDeviceLink, DEVICE_LINK_SECONDS } from "./devices.js";
import { holdsKey, keepDelegation, loginDelegation, sentDelegation } from "./browserkeys.js";
import { handleRecover, recovering, recoveryDone } from "./recover.js";
import { deviceLinkPage, loginPage, messagePage, setupPage, signOutPage } from "../views/pages.js";
import { fromBase64Url, htmlResponse, json, now, sameSecret, sha256Hex, toBase64Url, readJson } from "../base/util.js";
import { b64url, fingerprintOf, statementsChallenge } from "../../public/static/signed.js";
import { hasIdentity } from "./owner.js";
import { readChallenge, spendChallenge, withChallenge } from "./challenge.js";
import { currentUser, logout, startSession } from "./session.js";
import { safeNext } from "./redirects.js";
import { logError } from "../base/errors.js";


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


// --- storage ---------------------------------------------------------------

async function findDeviceLink(env, token) {
  if (!token) return null;
  return env.DB.prepare(
    `SELECT l.token_hash, u.id AS user_id, u.name FROM device_links l JOIN users u ON u.id = l.user_id
     WHERE l.token_hash = ? AND l.used_at IS NULL AND l.expires_at > ?`,
  ).bind(await sha256Hex(String(token)), now()).first();
}
