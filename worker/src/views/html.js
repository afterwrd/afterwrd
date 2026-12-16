// A tagged template for HTML: every interpolated value is escaped unless it's already HTML (another html``
// result or raw()), arrays are joined, and null/undefined/false render as nothing.
import { escape } from "../base/util.js";

class Html {
  constructor(text) {
    this.text = text;
  }
  toString() {
    return this.text;
  }
}

/**
 * Text that goes into the page as it is, unescaped: only ever fixed text written here, never anything built from data
 * (npm run check refuses anything but a literal string's type). Attributes built from data go through attrs(); the
 * few places that must put built text in unescaped use unescaped(), each with its reason.
 * @template {string} T
 * @param {T & (string extends T ? never : unknown)} text
 */
export const raw = (text) => new Html(String(text));

/** Attributes as attrs() makes them, or none. @typedef {Html | ""} Attrs */

/**
 * Built text that goes into the page unescaped, where nothing else will do: `why` says what makes it safe (it's
 * escaped already, say). Each is looked at in every security review: scripts/unescaped.mjs fails npm run check when
 * one is added, until it's listed there.
 * @param {string} text
 * @param {string} why
 */
export const unescaped = (text, why) => (void why, new Html(String(text)));

/**
 * Attributes, each value escaped: ` name="value"` for each, in order; a value of true is the name alone, and null,
 * undefined or false leaves it out. For attributes built from data (data-sign-*, say), in place of text raw()'d in.
 * @param {Record<string, string | number | boolean | null | undefined>} pairs
 */
export const attrs = (pairs) => new Html(Object.entries(pairs)
  .filter(([, value]) => value !== null && value !== undefined && value !== false)
  .map(([name, value]) => {
    if (!/^[a-z][a-z0-9-]*$/.test(name)) throw new Error(`Not an attribute name: ${name}`);
    return value === true ? ` ${name}` : ` ${name}="${escape(value)}"`;
  }).join(""));

/**
 * A value as JSON inside a <script> (an import map, say, or the address of a module): "<" written as \u003c, so no
 * text in it can end the script.
 * @param {unknown} value
 */
export const scriptJson = (value) => new Html(JSON.stringify(value).replace(/</g, "\\u003c"));

/**
 * Data for the browser's scripts, in the page: `value` as JSON in a <script type="application/json">, which never
 * runs. "<" is written as \u003c, so nothing in it (friends' names come from their sites) can end the script early.
 */
export const dataScript = (id, value) => html`<script type="application/json" id="${id}">${scriptJson(value)}</script>`;

export function html(strings, ...values) {
  let out = strings[0];
  values.forEach((value, i) => {
    out += render(value) + strings[i + 1];
  });
  return new Html(out);
}

function render(value) {
  if (value === null || value === undefined || value === false) return "";
  if (value instanceof Html) return value.text;
  if (Array.isArray(value)) return value.map(render).join("");
  return escape(value);
}
