// Fails (exit 1) if docs/architecture.md's "Where things are" doesn't name every file in src/, or names one that isn't
// there, so the list can't quietly go stale: `npm run check` runs it. Each bullet names its files in backticks before its
// first colon; the bold line above a group of bullets names their folder (**`base/`: …**), or **At the top** for src/.
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";

const worker = fileURLToPath(new URL("..", import.meta.url));
const src = join(worker, "src");
const doc = readFileSync(join(worker, "../docs/architecture.md"), "utf8");

const files = [];
const walk = (dir) => {
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) walk(path);
    else if (name.endsWith(".js")) files.push(relative(src, path));
  }
};
walk(src);

const section = doc.split(/^## /m).find((s) => s.startsWith("Where things are"));
if (!section) {
  console.error('docs/architecture.md has no "Where things are" section.');
  process.exit(1);
}
const named = new Set();
let folder = null;
for (const line of section.split("\n")) {
  if (/^\*\*At the top/.test(line)) folder = "";
  else if (/^\*\*Beside/.test(line)) folder = null;
  else if (/^\*\*`[\w/]+\/`/.test(line)) folder = /^\*\*`([\w/]+)\/`/.exec(line)[1];
  else if (folder !== null && line.startsWith("- ")) {
    const head = line.slice(2).split(":")[0];
    for (const [, name] of head.matchAll(/`([\w.-]+\.js)`/g)) named.add(folder ? `${folder}/${name}` : name);
  }
}
const missing = files.filter((f) => !named.has(f)).sort();
const gone = [...named].filter((f) => !files.includes(f)).sort();
for (const f of missing) console.error(`docs/architecture.md "Where things are" doesn't list src/${f}: add a line for it.`);
for (const f of gone) console.error(`docs/architecture.md "Where things are" lists src/${f}, which isn't there.`);
if (missing.length || gone.length) process.exit(1);
