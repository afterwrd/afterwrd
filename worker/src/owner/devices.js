// Your devices (/_admin): the owner's passkeys, links to add another device, signing out everywhere, and Home's notice
// about a newly added one. Only the owner signs in, so no one else needs a way in: friends see each other from their own
// sites (connect.js). scripts/owner.mjs makes the first device link for a new site from the terminal.
import { identitySummary } from "./keyroutes.js";
import { listDevices, pushKey } from "./push.js";
import { headerMe } from "./ownerheader.js";
import { recoveredSeen, recovering } from "./recover.js";
import { htmlResponse, json, now, pageData, randomToken, Refusal, sha256Hex, readJson } from "../base/util.js";
import { devicesPage } from "../views/devices.js";
import { SETTING, setSetting } from "../base/settings.js";

// A device link grants owner access to whoever opens it, so it's short-lived.
export const DEVICE_LINK_SECONDS = 3600;

/** Your devices' page. */
export async function devicesAdminPage(env, owner) {
  return htmlResponse(devicesPage(pageData(env, { ...(await devicesData(env, owner)), pushKey: await pushKey(env), me: await headerMe(env.DB, owner) })));
}

/** Your devices' actions (POST /_admin/devices/…): JSON back, or a redirect to Home for its notices. */
export async function handleDevices(request, env, url, owner) {
  const body = await readJson(request);
  // While a recovery through Cloudflare waits for its new passkey (recover.js), a session that slipped in from before
  // it can't make a way in of its own, or cancel the recovery's link.
  if (/^\/_admin\/devices\/(link|cancel-links)$/.test(url.pathname) && await recovering(env.DB)) {
    return json({ error: "Someone is getting back into your site without a passkey: finish that first." }, 409);
  }
  const action = /^\/_admin\/devices\/(link|cancel-links|sign-out|delete-passkey|seen|recovered-seen)$/.exec(url.pathname)?.[1];
  try {
    switch (action) {
      case "seen":
        await devicesSeen(env, owner);
        return Response.redirect(`${url.origin}/`, 303);
      case "recovered-seen": // "Done" on Home's notice after getting back in through Cloudflare (recover.js)
        await recoveredSeen(env, owner);
        return Response.redirect(`${url.origin}/`, 303);
      case "link":
        return json({ link: await createDeviceLink(env, url, owner.id, DEVICE_LINK_SECONDS, { session: owner.session_hash }) });
      case "cancel-links":
        await cancelDeviceLinks(env, owner);
        return json({ ok: true });
      case "sign-out":
        await signOutEverywhere(env, owner);
        return json({ ok: true });
      case "delete-passkey":
        await deletePasskey(env, owner, body.credential);
        return json({ ok: true });
    }
  } catch (error) {
    if (error instanceof Refusal) return json({ error: error.message }, error.status);
    throw error;
  }
  return new Response("Not found", { status: 404 });
}

/**
 * "That was me" on Home's new-device notice. Only a device whose own passkey isn't new can say so, so an intruder
 * can't hide their passkey's notice, even by adding a second one and confirming from the first.
 */
export async function devicesSeen(env, owner) {
  if (!(await newDevices(env.DB, owner)).canConfirm) throw new Refusal("Confirm this from one of your older devices.", 403);
  const seen = await env.DB.prepare("SELECT created_at AS at, rowid AS row FROM credentials WHERE user_id = ? ORDER BY created_at DESC, rowid DESC LIMIT 1")
    .bind(owner.id).first();
  if (seen?.at) {
    await env.DB.batch([
      setSetting(env.DB, SETTING.devicesSeen, String(seen.at)),
      setSetting(env.DB, SETTING.devicesSeenRow, String(seen.row)),
    ]);
  }
}

/** Cancels the device links nobody has used yet. */
export async function cancelDeviceLinks(env, owner) {
  await env.DB.prepare("DELETE FROM device_links WHERE user_id = ? AND used_at IS NULL").bind(owner.id).run();
}

/**
 * The statements that sign every device out, for a batch: signing out everywhere (below), getting back in without a
 * passkey (recover.js startRecovery) and that recovery's new passkey (recover.js recoveryDone). Always: every session goes,
 * and notifications go off on every device (whoever has a lost one shouldn't keep seeing events on its lock screen).
 * `early`: "Get updates first" goes off too (autostate.js setEarly), as a session someone else had could have turned it on;
 * the new passkey's step leaves it, as nothing has signed in since the recovery began. `delegations`: no browser may
 * sign for the owner here any more (browserkeys.js) until it signs in again; a recovery's first step leaves them, and
 * says why (recover.js startRecovery).
 */
export const signedOutStatements = (db, userId, { early = true, delegations = true } = {}) => [
  db.prepare("DELETE FROM sessions WHERE user_id = ?").bind(userId),
  db.prepare("DELETE FROM push_devices"),
  ...(early ? [db.prepare("UPDATE settings SET value = json_remove(value, '$.early') WHERE key = 'auto_update'")] : []),
  ...(delegations ? [db.prepare("DELETE FROM delegations")] : []),
];

/** Signs out on every device, this one included (signedOutStatements, all of it). */
export async function signOutEverywhere(env, owner) {
  await env.DB.batch(signedOutStatements(env.DB, owner.id));
}

/** Removes one of the owner's passkeys (never the last), and signs out the device it's on. */
export async function deletePasskey(env, owner, credential) {
  const { results: keys } = await env.DB.prepare("SELECT id FROM credentials WHERE user_id = ?").bind(owner.id).all();
  if (!keys.some((k) => k.id === credential)) throw new Refusal("That isn't one of your passkeys.", 404);
  if (keys.length === 1) throw new Refusal("That's your only passkey; add another device first, or you'd be locked out.", 400);
  // Sign out the device it's on too.
  await env.DB.batch([
    env.DB.prepare("DELETE FROM credentials WHERE id = ? AND user_id = ?").bind(credential, owner.id),
    env.DB.prepare("DELETE FROM sessions WHERE user_id = ? AND credential_id = ?").bind(owner.id, credential),
    // And notifications on any device that turned them on while signed in with it (push.js).
    env.DB.prepare("DELETE FROM push_devices WHERE credential_id = ?").bind(credential),
    // And browser keys it allowed stop signing for the owner here (browserkeys.js). Taking it out of the owner's identity, so
    // other sites stop believing it too, is a signed change that waits 7 days (docs/signed-conversations.md, 2d).
    env.DB.prepare("DELETE FROM delegations WHERE credential_id = ?").bind(credential),
    // And the diary's key locked for it (diary.js): no use without it.
    env.DB.prepare("DELETE FROM diary_keys WHERE kind = 'passkey' AND credential = ?").bind(credential),
  ]);
}

// How long Home mentions a newly added device, unless the owner says it was them sooner.
const NEW_DEVICE_SECONDS = 14 * 86400;

// A passkey is "new" while all of these hold: it was added in the last 14 days, it isn't the first one, made when
// the site was set up (the oldest, and from then: deleting older passkeys never makes a later one the first), and the owner hasn't since said it was them (settings 'devices_seen', 'devices_seen_row').
// Which came first goes by the second it was added, then by the order it was stored: two passkeys added in the same
// second are still told apart (a row's number alone isn't enough, as SQLite can give a deleted row's number again).
// A 'devices_seen' without a 'devices_seen_row' counts everything in that second as seen.
const IS_NEW = `created_at > ?2
  AND (created_at > (SELECT created_at FROM users WHERE id = ?1) + ${DEVICE_LINK_SECONDS}
    OR (created_at, rowid) > (SELECT created_at, rowid FROM credentials WHERE user_id = ?1 ORDER BY created_at, rowid LIMIT 1))
  AND (created_at, rowid) > (COALESCE((SELECT CAST(value AS INTEGER) FROM settings WHERE key = 'devices_seen'), 0),
    COALESCE((SELECT CAST(value AS INTEGER) FROM settings WHERE key = 'devices_seen_row'), 9223372036854775807))`;

/**
 * For a notice on Home ("A new device was added… Not you? Remove it."): someone who got in would add their own
 * passkey to stay in, and this makes that visible. `devices`: the new passkeys other than the one this device signed
 * in with. `canConfirm`: whether this device may say they were all the owner's, which needs its own passkey not to be
 * new (otherwise a new passkey could vouch for itself or for another the same person added).
 */
export async function newDevices(db, owner) {
  const since = now() - NEW_DEVICE_SECONDS;
  const [{ results: devices }, { results: own }] = await db.batch([
    db.prepare(`SELECT id, created_at FROM credentials WHERE user_id = ?1 AND ${IS_NEW} AND id IS NOT ?3 ORDER BY created_at`)
      .bind(owner.id, since, owner.session_credential),
    db.prepare(`SELECT ${IS_NEW} AS new FROM credentials WHERE user_id = ?1 AND id = ?3`)
      .bind(owner.id, since, owner.session_credential),
  ]);
  return { devices, canConfirm: own.length === 1 && !own[0].new };
}

/** A link that adds a device (auth.js): only a hash is stored, so the link can be shown once and never again. */
export async function createDeviceLink(env, url, userId, seconds = DEVICE_LINK_SECONDS, { session = null } = {}) {
  const token = randomToken();
  // Asked for by a signed-in device (`session`): only if it's still signed in as the link is made. A request can be held
  // open while the owner signs that device out.
  const made = await env.DB.prepare(`INSERT INTO device_links (token_hash, user_id, expires_at) SELECT ?1, ?2, ?3
    WHERE ?4 IS NULL OR EXISTS (SELECT 1 FROM sessions WHERE token_hash = ?4 AND user_id = ?2 AND expires_at > ?5)`)
    .bind(await sha256Hex(token), userId, now() + seconds, session, now()).run();
  if (!made.meta.changes) throw new Refusal("This device has been signed out.", 401);
  return `${url.origin}/_auth/device/${token}`;
}

/** Your devices: the owner's passkeys, how many device links are still unused, and how many devices are signed in. */
async function devicesData(env, owner) {
  const db = env.DB;
  const [{ results: passkeys }, links, sessions] = await db.batch([
    db.prepare("SELECT id, created_at, last_used_at FROM credentials WHERE user_id = ? ORDER BY created_at").bind(owner.id),
    db.prepare("SELECT COUNT(*) AS n FROM device_links WHERE user_id = ? AND used_at IS NULL AND expires_at > ?").bind(owner.id, now()),
    db.prepare("SELECT COUNT(*) AS n FROM sessions WHERE user_id = ? AND expires_at > ?").bind(owner.id, now()),
  ]);
  return { passkeys, openLinks: links.results[0].n, sessions: sessions.results[0].n, notifying: await listDevices(db),
    identity: await identitySummary(env), thisCredential: owner.session_credential };
}
