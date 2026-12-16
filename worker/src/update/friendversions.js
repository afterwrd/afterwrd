// Which release each friend's site runs, so the owner can see who has updated. Only when the owner asks, from the Update
// page, and only ever between friends, in signed calls (calls.js):
//   POST /_p/version                 {type: "Version"}: a friend's site asks which release this one runs; answered {version}
//   POST /_admin/checks/versions     the owner asks every friend's site now (the ones asked longest ago, at most ASKED)
// A friend's site that doesn't know the call (an older release) answers a bare "Not found": kept as "older", which is
// all that can be said of it. What each said, and when, is kept in settings as {<connection id>: {state, version?, at}}.
import pkg from "../../package.json";
import { callFriend, isBehind } from "../signed/calls.js";
import { friendSql } from "../copies/predicates.js";
import { getSetting, SETTING, setSetting } from "../base/settings.js";
import { VERSION_RE } from "../base/version.js";
import { now } from "../base/util.js";

const ASKED = 40; // friends asked in one go: each is a call to another site, and a request may make only 50 (the free plan)
const WAIT_MS = 8000;

/** A friend's site asking which release this one runs (POST /_p/version). Returns [body, status]. @param {any} body */
export function giveVersion(body) {
  if (body?.type !== "Version") return [{ error: "That isn't a question about the version." }, 400];
  return [{ version: pkg.version }, 200];
}

/** What each friend's site last said: {<connection id>: {state: "ok" | "older" | "away", version?, at}}. @param {D1Database} db */
async function kept(db) {
  try {
    const raw = JSON.parse((await getSetting(db, SETTING.friendVersions)) ?? "{}");
    return raw && typeof raw === "object" && !Array.isArray(raw) ? raw : {};
  } catch { return {}; }
}

/**
 * Asks the friends' sites which release they run, and keeps what they say. `origin` is this site's address.
 * @param {Env} env @param {string} origin
 */
export async function askFriendVersions(env, origin) {
  const known = await kept(env.DB);
  const { results } = await env.DB.prepare(`SELECT c.id, c.origin FROM connections c WHERE ${friendSql("c")}`).all();
  const friends = results.sort((a, b) => Number(known[String(a.id)]?.at ?? 0) - Number(known[String(b.id)]?.at ?? 0)).slice(0, ASKED);
  const at = now();
  const answers = await Promise.all(friends.map(async (f) => {
    try {
      const said = await callFriend(env, origin, String(f.origin), "/_p/version", { body: { type: "Version" }, timeout: WAIT_MS, maxReply: 2000 });
      return { id: String(f.id), answer: typeof said?.version === "string" && VERSION_RE.test(said.version) ? { state: "ok", version: said.version, at } : { state: "away", at } };
    } catch (error) {
      return { id: String(f.id), answer: isBehind(error) ? { state: "older", at } : { state: "away", at } };
    }
  }));
  // Only people who are still friends are kept.
  const friendIds = new Set(results.map((r) => String(r.id)));
  const next = Object.fromEntries(Object.entries(known).filter(([id]) => friendIds.has(id)));
  for (const { id, answer } of answers) next[id] = answer;
  await setSetting(env.DB, SETTING.friendVersions, JSON.stringify(next)).run();
  return answers.length;
}

/**
 * Every friend, with what their site last said, for the Update page: [{name, state: "ok" | "older" | "away" | "never",
 * version?, at?}], by name.
 * @param {D1Database} db
 */
export async function friendVersions(db) {
  const known = await kept(db);
  const { results } = await db.prepare(`SELECT c.id, c.name FROM connections c WHERE ${friendSql("c")} ORDER BY c.name COLLATE NOCASE`).all();
  return results.map((r) => {
    const said = known[String(r.id)];
    return { name: String(r.name), state: said?.state ?? "never", ...(said?.version && { version: String(said.version) }), ...(said?.at && { at: Number(said.at) }) };
  });
}
