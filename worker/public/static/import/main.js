// The import page: read the export here, then upload the chosen sections to this site (src/move/importer.js).
// Files go first (the slow part, and skipped when already stored), then the rows, then one swap so visitors
// never see a half-finished import.
import { withoutPlace } from "./place.js";
import { ingest } from "./ingest.js";
import { mediaType, photoInfo, sha256 } from "./images.js";
import { ARCHIVE } from "./schema.js";
import { select } from "./select.js";
import { folderSource, zipSource } from "./sources.js";
import { api, eachLimited, finished, PARALLEL, progress, roomToGo, sendRows, started, step, stopped } from "./upload.js";

const FILE_BATCH = 24; // files prepared, checked and uploaded together

/** @type {(id: string) => any} the page's own elements, each a different kind (inputs, a progress bar, lists) */
const $ = (id) => document.getElementById(id);
let chosen = null;

const filesOf = (e) => /** @type {HTMLInputElement} */ (e.target).files;
$("zips").addEventListener("change", (e) => pick(filesOf(e).length ? { zips: [...filesOf(e)] } : null));
$("folder").addEventListener("change", (e) => pick(filesOf(e).length ? { folder: filesOf(e) } : null));
$("go").addEventListener("click", () => run().catch(fail));

function pick(selection) {
  chosen = selection;
  $("go").disabled = !chosen;
  $("error").textContent = "";
}

function note(text) {
  const li = document.createElement("li");
  li.textContent = text;
  $("notes").append(li);
}

function fail(error) {
  console.error(error);
  $("error").textContent = `${error.message} Nothing has changed on the site; fix that and try again.`;
  stopped();
}

const sizeText = (bytes) => `${(bytes / 1e6).toLocaleString("en-GB", { maximumFractionDigits: 0 })} MB`;

// --- the import --------------------------------------------------------------

async function run() {
  const sections = [.../** @type {NodeListOf<HTMLInputElement>} */ (document.querySelectorAll("input[name=section]:checked"))].map((i) => i.value);
  if (!sections.length) throw new Error("Tick at least one section to publish.");
  started("The import is still running.");
  $("notes").replaceChildren();

  step("Reading your export");
  const source = chosen.zips ? await zipSource(chosen.zips) : folderSource(chosen.folder);
  const { tables, me } = await ingest(source);
  progress(1, 1, `${me}: ${tables.posts.length.toLocaleString("en-GB")} posts, ${tables.media.length.toLocaleString("en-GB")} photos and videos`);

  const locations = $("locations").checked;
  const { tables: publish, tooBig } = select(tables, sections, (m) => (source.has(m.file) ? source.size(m.file) : null),
    { locations });
  for (const [path, size] of tooBig) note(`Left out ${path} (${sizeText(size)}): too big for the site.`);

  // Whether Cloudflare's free plan has room for it today (src/move/importer.js writesCheck).
  const rows = Object.fromEntries(Object.entries(publish).map(([table, list]) => [table, list.length]));
  if (!(await roomToGo("/check", rows, publish.media.length, "Bringing this in"))) return;

  step("Uploading photos and videos");
  await uploadMedia(source, publish.media, { locations });

  step("Uploading posts, people and the rest");
  await api("/start", {});
  // Each row as the site's table has it: every column, in order, null where the export had nothing.
  await sendRows("/rows", Object.entries(publish),
    (table, row) => Object.fromEntries(Object.keys(ARCHIVE[table].columns).map((c) => [c, row[c] ?? null])));

  step("Publishing");
  // What friends can see (Posts, Photos), as ticked: nothing unless the owner says so.
  const friends = [.../** @type {NodeListOf<HTMLInputElement>} */ (document.querySelectorAll("input[name=friends]:checked"))].map((i) => i.value);
  const { removed } = await api("/finish", { sections, friends });
  if (removed) note(`Deleted ${removed.toLocaleString("en-GB")} files the archive no longer uses.`);
  finished('Done. <a href="/">See your archive</a>');
}

// Each file is fingerprinted (and photos measured and thumbnailed), then only files the site doesn't already
// have are sent: re-importing the same archive uploads almost nothing.
async function uploadMedia(source, media, { locations }) {
  const totalBytes = media.reduce((n, m) => n + source.size(m.file), 0);
  const sent = new Set();
  let doneBytes = 0;
  let uploadedBytes = 0;
  let unreadable = 0;
  let unlooked = 0;
  for (let i = 0; i < media.length; i += FILE_BATCH) {
    const batch = media.slice(i, i + FILE_BATCH);
    const blobs = new Map();
    await eachLimited(batch, PARALLEL, async (m) => {
      const head = await source.head(m.file, 12);
      m.type = mediaType(m.file, m.kind, head);
      if (!m.type) {
        m.skip = true;
        note(`Left out ${m.path}: not a photo or video this site can show.`);
        return;
      }
      let blob = await source.blob(m.file, m.type);
      // Without locations: not in the file itself either (place.js).
      if (!locations) {
        const placeless = await withoutPlace(blob, m.type);
        blob = placeless.blob;
        if (!placeless.looked) unlooked++;
      }
      m.size = blob.size;
      m.hash = await sha256(blob);
      blobs.set(m.hash, blob);
      if (m.kind === "photo") {
        const info = await photoInfo(blob);
        m.width = info.width;
        m.height = info.height;
        if (info.thumb) {
          m.thumb_hash = await sha256(info.thumb);
          blobs.set(m.thumb_hash, info.thumb);
        } else unreadable++;
      }
    });

    const { missing } = await api("/missing", { hashes: [...blobs.keys()].filter((h) => !sent.has(h)) });
    await eachLimited(missing, PARALLEL, async (hash) => {
      const blob = blobs.get(hash);
      await api(`/files/${hash}`, blob, { method: "PUT", type: blob.type });
      sent.add(hash);
      uploadedBytes += blob.size;
    });
    doneBytes += batch.reduce((n, m) => n + source.size(m.file), 0);
    progress(doneBytes, totalBytes, `${sizeText(doneBytes)} of ${sizeText(totalBytes)} checked, ${sizeText(uploadedBytes)} uploaded`);
  }
  // Anything that couldn't be stored isn't published either.
  for (let i = media.length - 1; i >= 0; i--) if (media[i].skip) media.splice(i, 1);
  if (unlooked) note(`${unlooked} photos or videos couldn't be checked for a location inside the file, so they may still have one.`);
  if (unreadable) note(`${unreadable} photos couldn't be read for a thumbnail; they show full size instead.`);
}
