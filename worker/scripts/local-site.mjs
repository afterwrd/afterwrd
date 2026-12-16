// A local site's database file, as wrangler (or a self-hosted server) keeps it on this computer: for the tests
// (test/e2e/helpers/db.mjs) and for `npm run owner` on a local site (owner.mjs).
import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

/**
 * The SQLite file of the site's object (src/base/sqlite.js): the Outbox object that has the site's tables (the others hold
 * the outbox and the vault), or null if it hasn't made them yet.
 * @param {string} dir a local site's v3/do folder (its objects are in *-Outbox), or a self-hosted site's outbox folder
 */
export function objectFile(dir) {
  if (!existsSync(dir)) return null;
  const folders = [".", ...readdirSync(dir).filter((f) => f.endsWith("-Outbox"))];
  for (const folder of folders) {
    for (const name of readdirSync(join(dir, folder)).filter((f) => f.endsWith(".sqlite") && f !== "metadata.sqlite")) {
      const db = new DatabaseSync(join(dir, folder, name), { readOnly: true });
      try {
        db.exec("PRAGMA busy_timeout = 5000"); // a site writing just then: wait for it, as siteSql does
        if (db.prepare("SELECT 1 FROM sqlite_master WHERE name = 'users'").get()) return join(dir, folder, name);
      } finally {
        db.close();
      }
    }
  }
  return null;
}
