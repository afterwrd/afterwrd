// A request to this site's own address, from this site: how a long job (an update, friends' checks) gets each of its
// steps done in a request of its own, so each has the free plan's 50 outside calls. The steps carry a key only this
// site has (in the vault, made when automatic updates or friends' checks are turned on); stepCaller is the receiving
// side's check of it, and the steps themselves are auto.js handleAutoStep's.
import { vault } from "../base/objects.js";
import { sameSecret } from "../base/util.js";

/**
 * Has the site's own address do one step (handleAutoStep), with the vault's key; throws with its message if it fails, or
 * if it isn't done within `timeout` ms (friends' checks give one; an update's steps are left to finish).
 * @param {any} env @param {string} origin @param {Record<string, any> & { step: string }} body @param {{ timeout?: number }} [options]
 */
export async function step(env, origin, body, { timeout } = {}) {
  const key = await vault(env).secret("auto_key");
  if (!key) throw new Error("The key for automatic updates is missing. Allow them again from the Update page.");
  const response = await fetch(`${origin}/_auto/step`, {
    method: "POST", redirect: "manual",
    headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" }, body: JSON.stringify(body),
    ...(timeout && { signal: AbortSignal.timeout(timeout) }),
  });
  const data = await response.json().catch((error) => {
    if (timeout && response.ok) throw error; // cut off part-way: never taken for an answer with nothing in it
    return {};
  });
  if (!response.ok) {
    throw Object.assign(new Error(data.error || `The ${body.step} step failed (${response.status}).`), { passing: data.passing === true || response.status >= 500 });
  }
  return data;
}

/**
 * Whether `request` is one of this site's own steps: a POST carrying the vault's key. Nothing else learns whether the
 * key exists: a request without a well-formed key isn't checked against it at all.
 */
export async function stepCaller(request, env) {
  const given = /^Bearer ([0-9a-f]{64})$/.exec(request.headers.get("Authorization") ?? "")?.[1];
  if (!given) return false;
  const key = await vault(env).secret("auto_key");
  return Boolean(key && (await sameSecret(given, key)));
}
