// What went wrong lately (migrations/0068): when something fails that afterwrd didn't expect, the site keeps a note of
// it (keepError), so the owner can copy the last few from Help and send them to whoever's helping (views/help.js).
// Only where it happened (the page, with every id, number, hash and link blanked) and what the error said (with any
// address blanked): never names, words, who's asking or the site's own address. At most KEEP, for a week.
import pkg from "../package.json";
import { ID_PATTERN, now } from "./util.js";

const ID_IN_PATH_RE = new RegExp(String.raw`/${ID_PATTERN}(?=/|$)`, "g");

const KEEP = 20;
const KEEP_SECONDS = 7 * 86400;

/** A path with anything that could say who or what blanked: ids, numbers, hashes, link tokens. */
export function placeOf(method, pathname) {
  const path = String(pathname)
    .replace(/\/(_connect|_join)\/[^/]+/g, "/$1/<link>")
    .replace(/\/[0-9a-f]{64}(?=\/|$)/g, "/<hash>")
    .replace(ID_IN_PATH_RE, "/<id>")
    .replace(/\/post-\d+-[0-9a-f]{8}(?=\/|$)/g, "/<post>")
    .replace(/\/\d+(?=\/|$)/g, "/<n>")
    .slice(0, 120);
  return `${String(method).toUpperCase()} ${path}`;
}

/** What an error said, with addresses and email-like things blanked, and the top of where it came from. */
export function messageOf(error) {
  const said = `${error?.name ?? "Error"}: ${error?.message ?? String(error)}`;
  const where = String(error?.stack ?? "").split("\n").slice(1, 4).map((l) => l.trim().replace(/\(.*\)$/, "").replace(/^at /, "")).filter(Boolean);
  return [said, ...(where.length ? [`  in ${where.join(" < ")}`] : [])].join("\n")
    .replace(/\b[a-z][a-z0-9+.-]*:\/\/[^\s"'<>)]+/gi, "<address>")
    .replace(/[^\s@]+@[^\s@]+\.[^\s@]+/g, "<email>")
    // A site's address on its own (ann.example.workers.dev often has a name in it), but not a file name (items.js).
    .replace(/\b(?:[a-z0-9-]+\.)+(?!m?js\b)[a-z]{2,}\b/gi, "<address>")
    // Anything quoted, which can be another site's own words (or a piece of what it sent): left out, so nobody can put
    // words of their choosing in front of the owner here.
    .replace(/"[^"\n]*"|(?<=^|[\s(:=])'[^'\n]*'(?=$|[\s),.;:])|“[^”\n]*”/g, "<…>")
    .slice(0, 500);
}

/**
 * Keeps a note of `error`, which happened at `place` (placeOf), and lets the oldest go. Never fails: a site whose
 * database is the trouble just doesn't keep it. Not on a group's site, which nobody signs in to.
 * @param {any} env @param {string} place @param {unknown} error
 */
export async function keepError(env, place, error) {
  if (env.GROUP_KEY) return;
  try {
    const at = now();
    await env.DB.batch([
      env.DB.prepare("INSERT INTO errors (at, place, message, version) VALUES (?, ?, ?, ?)").bind(at, place, messageOf(error), pkg.version),
      env.DB.prepare("DELETE FROM errors WHERE at < ? OR id NOT IN (SELECT id FROM errors ORDER BY id DESC LIMIT ?)").bind(at - KEEP_SECONDS, KEEP),
    ]);
  } catch (failed) {
    logError("Couldn't keep an error", failed);
  }
}

/**
 * The one way an error goes in the log: "Context: what it said". Its words only, not the error whole (which would write
 * its stack and, sometimes, an address); keepError is the place for the top of the stack.
 * @param {string} context @param {unknown} error
 */
export const logError = (context, error) => console.error(`${context}:`, /** @type {any} */ (error)?.message ?? String(error));

/**
 * Notes that work which was allowed to fail did. What another site answered, or didn't (an error with a `status`, as
 * callError and Refusal have), is not news: that's the friend who "hasn't answered", recorded by whoever asked. Anything
 * else is a fault in afterwrd's own code or database: logged, and kept for Help (keepError). `label` says what was being
 * done, in words that hold nothing of anyone's ("pulling friends' posts").
 * @param {any} env @param {string} label @param {unknown} error
 */
export async function noteFailure(env, label, error) {
  if (Number.isInteger(/** @type {any} */ (error)?.status)) return;
  logError(label, error);
  await keepError(env, label, error);
}

/**
 * Waits for `job`, which may fail without stopping what's being done: its answer, or `fallback` if it threw (after
 * noteFailure). For work that is best-effort but whose own faults shouldn't vanish.
 * @template T @param {any} env @param {string} label @param {Promise<T>} job @param {T | null} [fallback]
 */
export const attempt = (env, label, job, fallback = null) => Promise.resolve(job).catch(async (error) => { await noteFailure(env, label, error); return fallback; });

/**
 * Starts `job` to finish after the answer has gone (the request's waitUntil, if it has one), and never lets it fail the
 * request: a failure goes through noteFailure.
 * @param {any} env @param {{ waitUntil?: (promise: Promise<any>) => void } | null | undefined} work @param {string} label @param {Promise<any>} job
 */
export function background(env, work, label, job) {
  const done = attempt(env, label, job);
  work?.waitUntil?.(done);
  return done;
}

/** The errors kept, newest first, as Help shows them: plain data. @param {D1Database} db */
export async function recentErrors(db) {
  const { results } = await db.prepare("SELECT at, place, message, version FROM errors WHERE at > ? ORDER BY id DESC LIMIT ?")
    .bind(now() - KEEP_SECONDS, KEEP).all();
  return results.map((r) => ({ at: Number(r.at), place: String(r.place), message: String(r.message), version: String(r.version) }));
}
