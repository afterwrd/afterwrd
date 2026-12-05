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
    console.error("Couldn't keep an error:", failed?.message);
  }
}

/** The errors kept, newest first, as Help shows them: plain data. @param {D1Database} db */
export async function recentErrors(db) {
  const { results } = await db.prepare("SELECT at, place, message, version FROM errors WHERE at > ? ORDER BY id DESC LIMIT ?")
    .bind(now() - KEEP_SECONDS, KEEP).all();
  return results.map((r) => ({ at: Number(r.at), place: String(r.place), message: String(r.message), version: String(r.version) }));
}
