// What every page's head needs to load its scripts and styles safely: each file's address with its fingerprint, its
// integrity value, the import map, and the browser parts to fetch early. All from the release's own list of file
// hashes (scripts/asset-hashes.mjs).
import { nonce } from "../base/nonce.js";
import pkg from "../../package.json";
import HASHES from "../../generated/asset-hashes.json";
import { toBase64 } from "../base/util.js";
import { html, scriptJson } from "./html.js";

/**
 * A site file's address with its fingerprint (the start of its SHA-256), which static.js serves to be kept for good:
 * a changed file has a new address, so a browser never asks about a file it already has. A file the release doesn't
 * list keeps the version instead, and is checked each time.
 */
export const asset = (path) => `${path}?v=${Object.hasOwn(HASHES, path) ? HASHES[path].slice(0, 16) : pkg.version}`;

// The scripts' own imports (./ui/menus.js and the like) by their fingerprinted addresses too: an import map, before
// any module script. (The service worker isn't imported, and keeps its own address.)

// Each script's SHA-256 too ("integrity"), so a browser runs only the release's own scripts, whatever serves them: the
// same hashes static.js checks before sending a file, built into this code (scripts/asset-hashes.mjs).
/** A site file's Subresource Integrity value ("sha256-…"), or "" for one the release doesn't list. */
export const integrity = (path) => (Object.hasOwn(HASHES, path)
  ? `sha256-${toBase64(Uint8Array.from(HASHES[path].match(/../g), (h) => Number.parseInt(h, 16)))}` : "");
const MODULES = Object.keys(HASHES).filter((path) => path.endsWith(".js") && !path.startsWith("/static/vendor/") && !path.startsWith("/static/app/"));
const IMPORTS = scriptJson({
  imports: Object.fromEntries(MODULES.map((path) => [path, asset(path)])),
  integrity: Object.fromEntries(MODULES.map((path) => [asset(path), integrity(path)])),
});
/** The import map, for a page's head before any module script (siteHeader, and pages.js's pages). */
export const importMap = () => html`<script type="importmap" nonce="${nonce()}">${IMPORTS}</script>`;

// The browser parts (public/static/ui/), fetched alongside main.js rather than after it (a slow phone network would
// otherwise wait twice before asking first, in place and the rest work). Every file in ui/ but main.js itself and
// letsign.js (which only Home and Your devices load), worked out from the file list, so a new part is preloaded
// without a list to keep in step.
const NOT_EVERYWHERE = ["/static/ui/main.js", "/static/ui/letsign.js"];
const UI_PARTS = Object.keys(HASHES).filter((path) => /^\/static\/ui\/[^/]+\.js$/.test(path) && !NOT_EVERYWHERE.includes(path)).sort();
export const UI_PRELOAD = UI_PARTS.map((path, i) =>
  html`${i > 0 && "\n"}<link rel="modulepreload" href="${asset(path)}" integrity="${integrity(path)}">`);
