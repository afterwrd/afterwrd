// The owner's commands on a server of their own (selfhost/tools.js: `owner` and `recover`), done here, in the site's own
// object, with the site's own code. Asked for through the object (outbox.js serverTool), which takes only a call carrying
// the site's key: the same key that lets a caller run any statement on the site's database, so this opens nothing new.
import { now } from "../base/util.js";
import { createDeviceLink, DEVICE_LINK_SECONDS } from "./devices.js";
import { recovering, startRecovery } from "./recover.js";

/** @typedef {{ name: string, link: string, minutes: number } | { error: string }} Told what the command says */

/**
 * Makes `name` the owner of a new site, or, with no name, a link for another device of the owner's.
 * @param {any} env @param {string} origin @param {{ name?: unknown }} asked @returns {Promise<Told>}
 */
async function owner(env, origin, { name: given }) {
  const name = typeof given === "string" ? given.trim().slice(0, 100) : "";
  const known = await env.DB.prepare("SELECT id, name FROM users LIMIT 1").first();
  if (name && known) return { error: `This site already has an owner, ${known.name}. For another device, leave out the name.` };
  if (!name && !known) return { error: "No owner yet. Give your name." };
  // Not while getting back in waits for its new passkey (as devices.js refuses): a link made now would skip "the new
  // passkey replaces all the others".
  if (known && await recovering(env.DB)) {
    return { error: "Someone is getting back into your site without a passkey: use the link recover gave, or run recover again." };
  }
  const user = known ?? await env.DB.prepare("INSERT INTO users (name, created_at) VALUES (?, ?) RETURNING id, name").bind(name, now()).first();
  // Setting up still, the first link not used in time: it starts again from now, as setting up on Cloudflare does (auth.js
  // setup), so the first device counts as the first (devices.js newDevices). Never once there's a passkey.
  if (known) await env.DB.prepare("UPDATE users SET created_at = ? WHERE id = ? AND NOT EXISTS (SELECT 1 FROM credentials)").bind(now(), known.id).run();
  return { name: user.name, link: await createDeviceLink(env, { origin }, user.id), minutes: DEVICE_LINK_SECONDS / 60 };
}

/** Getting back in after losing every device (recover.js startRecovery). @param {any} env @param {string} origin @returns {Promise<Told>} */
async function recover(env, origin) {
  const known = await env.DB.prepare("SELECT id, name FROM users LIMIT 1").first();
  if (!known) return { error: "This site has no owner yet, so there's nothing to get back into." };
  return { name: known.name, link: await startRecovery(env, origin, known.id), minutes: DEVICE_LINK_SECONDS / 60 };
}

export const SERVER_TOOLS = { owner, recover };
