// What the import page (main.js) and the move page (move.js) both do to send a lot to this site: calls to
// /_admin/import/… that try again when the site is busy, a few at a time, rows in requests small enough for
// Cloudflare, and the progress box both pages have (#progress: #steps, #bar, #status; #go starts, #error says why not).
import { roomFor } from "./room.js";

/** How many bytes of rows go in one request (src/move/importer.js and src/move/move.js take them a request at a time). */
const ROWS_PER_REQUEST_BYTES = 150_000;
/** How many files are sent at once. */
export const PARALLEL = 4;

/** @type {(id: string) => any} the page's own elements, each a different kind (a button, a progress bar, lists) */
const $ = (id) => document.getElementById(id);

/**
 * A call to /_admin/import`path`, tried again (up to `attempts` times, waiting longer each time) when the site is busy
 * or can't be reached; the site's own refusal is thrown with its words.
 */
export async function api(path, body, { method = "POST", type = "application/json", attempts = 3 } = {}) {
  for (let attempt = 1; ; attempt++) {
    let response;
    try {
      response = await fetch(`/_admin/import${path}`, {
        method,
        headers: { "Content-Type": type },
        body: type === "application/json" ? JSON.stringify(body) : body,
      });
    } catch (error) {
      if (attempt >= attempts) throw new Error(`Lost connection to the site (${error.message}).`);
    }
    if (response?.ok) return response.json();
    if (response && response.status < 500 && response.status !== 429) {
      const data = await response.json().catch(() => ({}));
      throw new Error(data.error || `The site said ${response.status}.`);
    }
    if (attempt >= attempts) throw new Error(`The site kept failing (${response?.status ?? "no response"}).`);
    await new Promise((r) => setTimeout(r, 1000 * 2 ** attempt));
  }
}

/** Runs `work` over `items`, `limit` at a time. */
export async function eachLimited(items, limit, work) {
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) await work(items[next++]);
  }));
}

function* rowBatches(rows) {
  let batch = [];
  let bytes = 0;
  for (const row of rows) {
    const size = JSON.stringify(row).length;
    if (batch.length && bytes + size > ROWS_PER_REQUEST_BYTES) {
      yield batch;
      batch = [];
      bytes = 0;
    }
    batch.push(row);
    bytes += size;
  }
  if (batch.length) yield batch;
}

/**
 * Sends every table's rows to `path` (`{ table, rows }`, a request at a time, in the order given), counting them on the bar.
 * @param {string} path
 * @param {[string, any[]][]} tables
 * @param {(table: string, row: any) => any} [shape] what of each row is sent
 */
export async function sendRows(path, tables, shape = (table, row) => row) {
  const total = tables.reduce((n, [, rows]) => n + rows.length, 0);
  let sent = 0;
  for (const [table, rows] of tables) {
    for (const batch of rowBatches(rows.map((row) => shape(table, row)))) {
      await api(path, { table, rows: batch });
      sent += batch.length;
      progress(sent, total, `${sent.toLocaleString("en-GB")} of ${total.toLocaleString("en-GB")} rows`);
    }
  }
}

// --- the progress box ---------------------------------------------------------

/** The run has begun: the button off, the box shown and empty, and leaving the page asks first. */
export function started(leaving) {
  $("go").disabled = true;
  $("error").textContent = "";
  $("steps").replaceChildren();
  $("progress").hidden = false;
  window.onbeforeunload = () => leaving;
}

/** The run has stopped before changing anything (or after failing): the button back, leaving freely. */
export function stopped() {
  if ($("go")) $("go").disabled = false;
  window.onbeforeunload = null;
}

/** The last step is done, and the next begins. */
export function step(text) {
  document.querySelector("#steps li:last-child")?.classList.add("done");
  const li = document.createElement("li");
  li.textContent = text;
  $("steps").append(li);
  progress(0, 1, "");
}

export function progress(done, total, text) {
  $("bar").max = total || 1;
  $("bar").value = done;
  $("status").textContent = text;
}

/** Every step is done: `html` (the page's own words, with a link on) says what next. */
export function finished(html) {
  document.querySelector("#steps li:last-child").classList.add("done");
  progress(1, 1, "");
  $("status").innerHTML = html;
  window.onbeforeunload = null;
}

/**
 * Whether there's room on Cloudflare's free plan today for `rows` (a count by table) and `files`, as the site at
 * `path` works it out (room.js). Not: the box is put away, the button back, and false.
 */
export async function roomToGo(path, rows, files, doing) {
  if (await roomFor(await api(path, { rows, files }), doing)) return true;
  $("progress").hidden = true;
  stopped();
  return false;
}
