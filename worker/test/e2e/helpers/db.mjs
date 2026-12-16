// Reading and writing a local test site's database, straight from its SQLite file.
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";
import { objectFile } from "../../../scripts/local-site.mjs";

const WORKER = fileURLToPath(new URL("../../..", import.meta.url));

/**
 * The SQLite file behind a local test site's database, in its object (src/base/sqlite.js), or null if it hasn't made it
 * yet. With AFTERWRD_SELFHOST set (the only site's data folder), the sites are self-hosted ones (selfhost/), whose
 * objects are in <data folder>/outbox.
 */
function databaseFile(state) {
  const selfhost = process.env.AFTERWRD_SELFHOST;
  return objectFile(selfhost ? join(state ?? selfhost, "outbox") : join(state ?? join(WORKER, ".wrangler", "state"), "v3", "do"));
}

/**
 * Rows from a local test site's database: `state`, its --persist-to folder (each site in a multi-site suite has one),
 * or null for a suite's only site. Read straight from its SQLite file, alongside the running site (as wrangler d1
 * execute does, but without starting a Workers runtime for every query: dozens of those at once, polling, took the
 * Mac short of memory, and Chrome threw the tests' tabs away). Several statements at once run, returning nothing.
 * A site that hasn't made its database yet is waited for, a little.
 * @param {string | null} state
 * @param {string} query
 * @returns {any[]}
 */
export function siteSql(state, query) {
  const file = databaseFile(state);
  const db = new DatabaseSync(file ?? awaitedFile(state));
  try {
    db.exec("PRAGMA busy_timeout = 5000");
    if (/;\s*\S/.test(query.trim().replace(/;\s*$/, ""))) {
      db.exec(query);
      return [];
    }
    return db.prepare(query).all().map((row) => ({ ...row })); // a change runs, and returns no rows
  } finally {
    db.close();
  }
}

/** The site's database file once it has made it (on its first request), waiting up to five seconds for it. */
function awaitedFile(state) {
  for (let i = 0; i < 20; i++) {
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 250);
    const file = databaseFile(state);
    if (file) return file;
  }
  throw new Error("The test site hasn't made its database: has it been opened once?");
}

/** Rows from a suite's only test site. */
export const ownSql = (query) => siteSql(null, query);

/** How many rows `from` (a table, and perhaps WHERE …) has on the site at `state`. */
export const count = (state, from) => siteSql(state, `SELECT COUNT(*) AS n FROM ${from}`)[0].n;
