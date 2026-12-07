// Part of `npm run check`: every place the site's pages put built text in unescaped (views/html.js unescaped()) is
// listed here, with why it's safe, and the check fails when one is added, moved to another file, or taken away, until
// this list says so. Anything else that goes into a page unescaped is raw(), which the type checks let take only fixed
// text, or attrs()/scriptJson(), which escape what they're given. So a new way for another site's words to reach a page
// unescaped can't come in unnoticed: whoever adds one has to come here, and every security review starts from this list.
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";

const worker = fileURLToPath(new URL("..", import.meta.url));

// file: how many, and why each is safe.
const ALLOWED = {
  "src/views/format.js": [1, "linkify: every part of the words escaped, mentions matched in the escaped words, links only to http(s) addresses, escaped"],
  "src/views/icons.js": [1, "icon: SVG written in icons.js's ICONS, chosen by name"],
  "src/views/pages.js": [1, "page(): its own CLIENT and SIGNING scripts, and a page's script, which the type checks let be only fixed text"],
};

const files = (dir) => readdirSync(dir).flatMap((name) => {
  const path = join(dir, name);
  return statSync(path).isDirectory() ? files(path) : path.endsWith(".js") ? [path] : [];
});

const found = {};
for (const path of [...files(join(worker, "src")), ...files(join(worker, "central"))]) {
  const file = relative(worker, path);
  if (file === "src/views/html.js") continue; // where it's made
  const n = (readFileSync(path, "utf8").match(/\bunescaped\(/g) ?? []).length;
  if (n) found[file] = n;
}

const wrong = [...new Set([...Object.keys(found), ...Object.keys(ALLOWED)])]
  .filter((file) => (found[file] ?? 0) !== (ALLOWED[file]?.[0] ?? 0))
  .map((file) => `  ${file}: ${found[file] ?? 0} unescaped(), where scripts/unescaped.mjs lists ${ALLOWED[file]?.[0] ?? 0}`);
if (wrong.length) {
  console.error(`Text put into pages unescaped has changed:\n${wrong.join("\n")}\nIf it's safe, say why in scripts/unescaped.mjs.`);
  process.exit(1);
}
