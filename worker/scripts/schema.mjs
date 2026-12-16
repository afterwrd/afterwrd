// The database a new site makes, on Node's SQLite in memory: every migration in migrations/, in order, split as the
// Worker splits them (src/base/statements.js). For the tools and tests that need the real tables without a site running:
// scripts/row-types.mjs, test/triggers.mjs, test/exports.mjs, test/forgetting.mjs.
import { readdirSync, readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";
import { statements } from "../src/base/statements.js";

const folder = fileURLToPath(new URL("../migrations/", import.meta.url));

/** A new in-memory database with every migration run on it. */
export function freshDatabase() {
  const db = new DatabaseSync(":memory:");
  for (const file of readdirSync(folder).filter((f) => f.endsWith(".sql")).sort()) {
    for (const s of statements(readFileSync(`${folder}${file}`, "utf8"))) db.exec(s);
  }
  return db;
}
