// Writes types/rows.d.ts: what a row of each table looks like, for the type checks (`npm run check`). Made from the
// migrations themselves, run here in an empty in-memory SQLite database as a new site runs them (scripts/schema.mjs),
// so the types can't drift from the real tables. Made afresh by every check, and git-ignored, like Cloudflare's own
// types/worker-configuration.d.ts.
//
// In the code: /** @type {Row<"connections">} */, or Row<"connections"> | null for .first().
import { writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { freshDatabase } from "./schema.mjs";

const worker = fileURLToPath(new URL("..", import.meta.url));
const db = freshDatabase();

const TYPES = { INTEGER: "number", REAL: "number", NUMERIC: "number", TEXT: "string", BLOB: "ArrayBuffer" };
const tables = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '\\_cf\\_%' ESCAPE '\\' ORDER BY name").all();
const lines = tables.map(({ name }) => {
  const columns = db.prepare(`PRAGMA table_info("${name}")`).all().map((c) => {
    const type = TYPES[String(c.type).toUpperCase()] ?? "unknown";
    return `    ${c.name}: ${type}${c.notnull || c.pk ? "" : " | null"};`;
  });
  return `  ${name}: {\n${columns.join("\n")}\n  };`;
});

writeFileSync(`${worker}types/rows.d.ts`, `// Made by scripts/row-types.mjs from migrations/ (npm run check): don't edit.

/** A row of each table, as D1 returns it. */
interface Rows {
${lines.join("\n")}
}

/** A row of table \`T\`, as D1 returns it (in the code: @type {Row<"connections">}). */
type Row<T extends keyof Rows> = Rows[T];
`);
