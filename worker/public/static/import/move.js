// Moving a whole afterwrd site here (src/move/move.js): reads another site's Download everything zip on this computer,
// then sends this site its photos, videos and thumbnails (skipping any already here), its rows, and asks it to put
// them all in at once, so nothing is half-moved. Before that, a site with an identity moves it (src/move/movein.js): this
// site's passkey asks, and the owner agrees on their old site.
/* global zip */
import { MEDIA_TYPES } from "./schema.js";
import { api, eachLimited, finished, PARALLEL, progress, roomToGo, sendRows, started, step, stopped } from "./upload.js";
import { passkeySigns } from "../passkey.js";
import { fingerprintOf, fromB64url, signAs } from "../signed.js";
import { keyAllowed, newBrowserKey } from "../browserkey.js";

const FILE_BATCH = 200; // fingerprints asked about at once

/** @type {(id: string) => any} the page's own elements */
const $ = (id) => document.getElementById(id);
let chosen = null;

$("zip")?.addEventListener("change", (e) => {
  chosen = /** @type {HTMLInputElement} */ (e.target).files[0] ?? null;
  $("go").disabled = !chosen;
  $("error").textContent = "";
});
$("go")?.addEventListener("click", () => run().catch(fail));

// --- the identity: asking, then checking the old site has agreed ------------------------------------------------------

$("ask")?.addEventListener("submit", (e) => {
  e.preventDefault();
  $("error").textContent = "";
  ask().catch((error) => { $("error").textContent = error.name === "NotAllowedError" ? "Cancelled, or no passkey was chosen. Try again." : error.message; });
});
async function ask() {
  const start = await api("/move/identity/start", { from: $("from").value });
  const response = await passkeySigns(start.nonce, [await fingerprintOf("move", fromB64url(start.request))], start.allow);
  const { go } = await api("/move/identity/finish", { request: start.request, response });
  location.assign(go);
}
document.addEventListener("click", (e) => {
  const button = /** @type {HTMLElement} */ (e.target).closest?.("button[data-move]");
  if (!button) return;
  e.preventDefault();
  $("error").textContent = "";
  const what = /** @type {HTMLButtonElement} */ (button).dataset.move;
  (what === "forget" ? api("/move/identity/forget", {}).then(() => location.reload()) : check(true))
    .catch((error) => { $("error").textContent = error.message; });
});
/** Reads the old site's identity again; reloads if the move has got further. */
async function check(saying) {
  const { stage } = await api("/move/identity/fetch", {});
  if (stage === "agree") {
    if (saying) $("error").textContent = "Your old site hasn't agreed yet. Open it, and agree there.";
    return;
  }
  location.reload();
}
// Back from agreeing on the old site: see straight away.
if ($("agree")) check(false).catch(() => {});

function fail(error) {
  console.error(error);
  $("error").textContent = `${error.message} Nothing has been moved yet.`;
  stopped();
}

async function keysApi(path, body) {
  const response = await fetch(`/_admin/keys${path}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.error || `The site said ${response.status}.`);
  return data;
}

/** The download's files by path below its top folder (the one holding site/about.json). */
async function readZip(file) {
  zip.configure({ useWebWorkers: false });
  const entries = (await new zip.ZipReader(new zip.BlobReader(file)).getEntries()).filter((e) => !e.directory);
  const about = entries.find((e) => /(^|\/)site\/about\.json$/.test(e.filename));
  if (!about) {
    throw new Error("This isn't a download this version of afterwrd can move: make a new one from Download everything on your old site.");
  }
  const prefix = about.filename.slice(0, about.filename.length - "site/about.json".length);
  const files = new Map(entries.filter((e) => e.filename.startsWith(prefix)).map((e) => [e.filename.slice(prefix.length), e]));
  const text = (path) => files.get(path)?.getData(new zip.TextWriter("utf-8"));
  // Photos and videos (media/) and thumbnails (site/thumbs/), by fingerprint, with the type their extension gives.
  const stored = new Map();
  for (const [path, entry] of files) {
    const match = /^(?:media|site\/thumbs)\/([0-9a-f]{64})(\.\w+)?$/.exec(path);
    if (match) stored.set(match[1], { entry, type: MEDIA_TYPES[match[2]?.toLowerCase()] });
  }
  return { about: JSON.parse(await text("site/about.json")), text, stored };
}

// --- the move ---------------------------------------------------------------------------------------------------------

async function run() {
  started("The move is still running.");

  step("Reading your download");
  const { download, tables, data } = await readDownload(chosen);
  const { about } = download;
  // Whether Cloudflare's free plan has room for it today (src/move/importer.js writesCheck).
  const rows = Object.fromEntries(tables.map((t) => [t, data[t].length]));
  if (!(await roomToGo("/move/size", rows, data.media.length, "This move"))) return;

  step("Sending photos and videos");
  await sendFiles(download, data);

  step("Sending posts, comments and the rest");
  await api("/move/start", { about });
  await sendRows("/move/rows", tables.map((t) => [t, data[t]]));

  // Every post's list is checked against the identity before anything is taken (src/move/movein.js).
  step("Checking your posts and comments");
  await checkLists(about, data);

  step("Putting it all in place");
  await api("/move/finish", { about });
  // This browser signed in before the identity was here, so it can't sign yet: one prompt, as at sign-in (keys.js).
  step("Letting this browser sign for you here");
  window.onbeforeunload = null;
  await letThisBrowserSign();
  finished('Done: you\'ve moved, with your friends. Their sites find you here as they hear (within the hour), and your old site tells anyone who looks there where you\'ve gone. <a href="/">Go to Home</a>.');
}

/** The download, the tables this site takes from it (it says which), and their rows. */
async function readDownload(file) {
  const download = await readZip(file);
  const { about } = download;
  const { tables } = await api("/move/check", { about });
  const data = {};
  for (const table of tables) {
    const text = await download.text(`site/${table}.json`);
    data[table] = text ? JSON.parse(text) : [];
  }
  const postCount = data.posts.length + (data.items ?? []).filter((i) => i.type === "post").length;
  progress(1, 1, `From ${new URL(about.site).host}: ${postCount.toLocaleString("en-GB")} posts, ${data.media.length.toLocaleString("en-GB")} photos and videos`);
  return { download, tables, data };
}

/** Every photo, video and thumbnail the rows name, sent unless this site has it already. */
async function sendFiles(download, data) {
  const { about } = download;
  const types = new Map();
  for (const m of data.media) {
    if (m.hash) types.set(m.hash, m.type);
    if (m.thumb_hash && !types.has(m.thumb_hash)) types.set(m.thumb_hash, null);
  }
  // The profile picture and cover are photos too (the site checks the settings themselves).
  for (const s of data.settings) if (/^(profile|cover)_hash$/.test(s.key) && !types.has(s.value)) types.set(s.value, null);
  const hashes = [...types.keys()];
  const absent = hashes.filter((h) => !download.stored.has(h));
  if (absent.length) {
    throw new Error(about.media === false
      ? "This download was made without photos and videos. Make it again with Include photos and videos ticked."
      : `${absent.length} photos and videos are missing from this download. Make it again from your old site.`);
  }
  for (let i = 0; i < hashes.length; i += FILE_BATCH) {
    const { missing } = await api("/missing", { hashes: hashes.slice(i, i + FILE_BATCH) });
    await eachLimited(missing, PARALLEL, async (hash) => {
      const { entry, type } = download.stored.get(hash);
      const kind = types.get(hash) ?? type;
      if (!kind) throw new Error("The download has a file this site can't store.");
      await api(`/files/${hash}`, await entry.getData(new zip.BlobWriter(kind)), { method: "PUT", type: kind });
    });
    const sent = Math.min(i + FILE_BATCH, hashes.length);
    progress(sent, hashes.length, `${sent.toLocaleString("en-GB")} of ${hashes.length.toLocaleString("en-GB")}`);
  }
}

/** Has the site check every list it was sent, 20 at a time (src/move/movein.js). */
async function checkLists(about, data) {
  let after = "";
  let lists = 0;
  const listCount = data.lists?.filter((l) => !l.deleted_at).length ?? 0;
  do {
    ({ next: after } = await api("/move/verify", { about, after }));
    lists = Math.min(listCount, lists + 20);
    progress(lists, listCount, `${lists.toLocaleString("en-GB")} of ${listCount.toLocaleString("en-GB")}`);
  } while (after);
}

/**
 * A key for this browser, allowed by the owner's passkey, as ../ui/letsign.js does (that copy, and this one's own
 * keysApi, go together later). Failing is said, not thrown: everything has moved by then.
 */
async function letThisBrowserSign() {
  try {
    const key = await newBrowserKey();
    const start = await keysApi("/browser/start", { browserKey: key.publicKey });
    const response = await passkeySigns(start.nonce, [await fingerprintOf("delegation", fromB64url(start.delegation))], start.allow);
    // This browser signs the delegation with its own key too, showing it holds the key it names (keys.js holdsKey).
    const possession = await signAs("delegation", key.privateKey, fromB64url(start.delegation));
    const done = await keysApi("/browser/finish", { delegation: start.delegation, response, possession });
    await keyAllowed(key, done.person, done.expires);
  } catch {
    $("error").textContent = "Everything has moved, but this browser can't sign for you yet: sign out and in again before you post.";
  }
}
