// A lasting permission from Cloudflare ("Background Access"): a refresh token, kept in the outbox's vault and never in the
// site's database, that gives an hour's access token whenever one's needed, until the owner turns it off. There are
// two, each as narrow as its job: automatic updates' (autoconnect.js) and friends' checks' (checkgrant.js). What guards
// them is here, once: only as much as was asked for is ever kept, one refresh goes at a time, and a permission is
// renewed with the sign-in app it was given to.
import pkg from "../../package.json";
import { vault } from "../base/objects.js";
import { CLIENT_ID, OAUTH_VALUE_RE, TOKEN_ENDPOINT } from "./cloudflare.js";
import { standIn } from "../base/testing.js";

// Earlier sign-in apps (package.json cloudflareClientsBefore, oldest first) keep working for what they were given: a
// lasting permission is renewed with the app that was allowed (grantClient). So moving to a new app never ends anyone's
// automatic updates or friends' checks.
export const EARLIER_CLIENTS = /** @type {string[]} */ (pkg.afterwrd.cloudflareClientsBefore ?? []);
/** The app a lasting permission must be renewed with: the one noted when it was given, or else the first. */
export const grantClient = (noted) => (noted === CLIENT_ID || EARLIER_CLIENTS.includes(noted) ? noted : EARLIER_CLIENTS[0] ?? CLIENT_ID);

/**
 * A lasting permission: `name`, what its secrets are called in the vault (<name>_refresh, <name>_client); `scopes`, all it
 * may ever be; `words`, for the owner, when Cloudflare gave no background access, or more than was asked for.
 * @param {{ name: string, scopes: string, words: { none: string, wider: string } }} grant
 */
export function lastingGrant({ name, scopes, words }) {
  const refreshKey = `${name}_refresh`;
  const clientKey = `${name}_client`;
  const asked = scopes.split(" ");
  /** Whether Cloudflare says a token may do anything that wasn't asked for. @param {string} scope */
  const wider = (scope) => scope.split(/\s+/).filter(Boolean).some((one) => !asked.includes(one));
  const forget = (env) => vault(env).keepSecret(refreshKey, null);

  /** The refresh token swapped for a new access token (renew, one at a time). */
  async function refreshed(env, origin, renewed, refused) {
    const box = vault(env);
    const refresh = await box.secret(refreshKey);
    if (!refresh) return null;
    const got = await swap(env, origin, refresh, await box.secret(clientKey));
    if ("refused" in got) {
      if (got.refused) {
        await forget(env);
        await refused();
      }
      return null;
    }
    // The new refresh token first: the old one may not work again.
    if (got.refresh) await box.keepSecret(refreshKey, got.refresh);
    return renewed(got);
  }

  return {
    /**
     * Throws, in words for the owner, unless what Cloudflare gave (exchangeCode's answer) is this permission and no more:
     * anything broader is never kept, so a tampered relay page can't leave a wider lasting permission here. Cloudflare
     * always says what it gave; an answer that doesn't isn't trusted.
     * @param {any} data
     */
    check(data) {
      if (typeof data.refresh_token !== "string" || !OAUTH_VALUE_RE.test(data.refresh_token)) throw new Error(words.none);
      if (typeof data.scope !== "string" || wider(data.scope)) throw new Error(words.wider);
    },

    /** Keeps it (after check), with the app it was given to. @param {any} env @param {any} data */
    async keep(env, data) {
      await vault(env).keepSecret(refreshKey, data.refresh_token);
      await vault(env).keepSecret(clientKey, CLIENT_ID);
    },

    /** Forgets it. */
    forget,
    wider,

    /**
     * A new access token, one refresh at a time (oneRefresh). `held` is asked first, once it's this one's turn: a token
     * another refresh has just kept, say, to use instead. `renewed({ access, scope, expiresIn })` keeps what it needs to
     * and says what to return. `refused`: Cloudflare said no to the permission itself, so it has been forgotten. Null if
     * there's no permission, or no token came of it.
     * @template T @param {any} env @param {string} origin
     * @param {{ held?: () => Promise<T | null>, renewed: (got: Renewed) => Promise<T | null>, refused: () => Promise<unknown> }} options
     * @returns {Promise<T | null>}
     */
    renew: (env, origin, { held = async () => null, renewed, refused }) =>
      oneRefresh(env.DB, name, async () => (await held()) ?? refreshed(env, origin, renewed, refused)),
  };
}

/** What a refresh gave. @typedef {{ access: string, refresh: string | null, scope: unknown, expiresIn: unknown }} Renewed */

/**
 * Runs `refresh` (swapping a grant's refresh token for a new access token) with no other refresh of the grant `name`
 * going at once, from any request on any of the site's isolates: if two ran together, both would send the same refresh
 * token, Cloudflare would refuse whichever came second (a refresh token works once), and that refusal would look like
 * the grant being taken away, so it would be forgotten (security review 2026-12 J4). One that finds another under way
 * waits for it (up to 10 seconds), then runs, and should read what that one kept first. Null if it waited that long.
 * @template T @param {D1Database} db @param {string} name @param {() => Promise<T>} refresh @returns {Promise<T | null>}
 */
async function oneRefresh(db, name, refresh) {
  const key = `refreshing_${name}`;
  for (let tries = 0; tries < 40; tries++) {
    const at = Math.floor(Date.now() / 1000);
    const mine = `${at}:${crypto.randomUUID()}`;
    // (One left by a request that stopped part-way is taken over after a minute.)
    const took = await db.prepare(`INSERT INTO settings (key, value) VALUES (?1, ?2)
      ON CONFLICT (key) DO UPDATE SET value = ?2 WHERE CAST(settings.value AS INTEGER) < ?3`).bind(key, mine, at - 60).run();
    if (took.meta?.changes) {
      try {
        return await refresh();
      } finally {
        await db.prepare("DELETE FROM settings WHERE key = ? AND value = ?").bind(key, mine).run();
      }
    }
    await new Promise((done) => setTimeout(done, 250));
  }
  return null;
}

/**
 * A refresh token swapped for a new access token, with the app noted when it was given (grantClient). `refresh`, the new
 * refresh token, is null if Cloudflare gave none. Or { refused } if it didn't give an access token (`refused`: it said
 * no to the permission, 400 or 401, so it's no use any more; otherwise it may only have stumbled).
 * @param {any} env @param {string} origin @param {string} refresh @param {string | null} client
 * @returns {Promise<Renewed | { refused: boolean }>}
 */
async function swap(env, origin, refresh, client) {
  const endpoint = standIn(env, origin, "OAUTH_TOKEN_URL", TOKEN_ENDPOINT);
  const response = await fetch(endpoint, {
    method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ grant_type: "refresh_token", refresh_token: refresh, client_id: grantClient(client) }),
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok || typeof data.access_token !== "string" || !OAUTH_VALUE_RE.test(data.access_token)) {
    return { refused: response.status === 400 || response.status === 401 };
  }
  return { access: data.access_token, refresh: typeof data.refresh_token === "string" && OAUTH_VALUE_RE.test(data.refresh_token) ? data.refresh_token : null,
    scope: data.scope, expiresIn: data.expires_in };
}
