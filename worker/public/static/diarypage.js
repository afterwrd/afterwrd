// The Diary page (views/items.js diaryPage): setting the diary up, unlocking it on this device, locking it again, and
// showing its entries by label once they're open (static/diary.js). What the page knows comes as data (#diary-data):
// the locked copies of the key, the owner's passkeys, and their recovery key's public half.
import { lock, NEEDS_CODE, openAll, setUp, unlock, unlockWithCode, usable } from "./diary.js";

const data = JSON.parse(document.getElementById("diary-data")?.textContent ?? "{}");
const $ = (id) => /** @type {HTMLElement} */ (document.getElementById(id));
const error = $("diary-error");
const busy = async (button, work) => {
  error.textContent = "";
  /** @type {HTMLButtonElement} */ (button).disabled = true;
  try { await work(); location.reload(); } catch (err) {
    error.textContent = err?.message ?? "That didn't work. Try again.";
    if (err?.message === NEEDS_CODE) { $("unlock-code").hidden = false; $("code").focus(); error.textContent = ""; }
  } finally { /** @type {HTMLButtonElement} */ (button).disabled = false; }
};
const value = (id) => /** @type {HTMLInputElement} */ ($(id)).value;

async function show() {
  const set = (data.keys ?? []).some((k) => k.kind === "recovery");
  const key = set ? await usable(data) : null;
  $("diary-setup").hidden = set;
  $("unlock-go").hidden = !set || Boolean(key);
  $("lock-go").hidden = !key;
  $("diary-write").hidden = !key;
  if (key) await openAll();
}

$("setup-go").addEventListener("click", (e) => busy(e.currentTarget, () => setUp(value("setup-code"), data)));
$("unlock-go").addEventListener("click", (e) => busy(e.currentTarget, () => unlock(data)));
$("code-go").addEventListener("click", (e) => busy(e.currentTarget, () => unlockWithCode(value("code"), data)));
$("lock-go").addEventListener("click", (e) => busy(e.currentTarget, () => lock()));

// Once entries are open: their labels, to show the diary by one, and to suggest as the owner writes.
document.addEventListener("afterwrd-diary", () => {
  const articles = [.../** @type {NodeListOf<HTMLElement>} */ (document.querySelectorAll("main .feed > article"))];
  const labels = [...new Set(articles.flatMap((a) => JSON.parse(a.dataset.labels ?? "[]")))].sort((x, y) => x.localeCompare(y));
  const bar = $("diary-labels");
  bar.textContent = "";
  const choose = (label) => {
    for (const a of articles) a.hidden = Boolean(label) && !JSON.parse(a.dataset.labels ?? "[]").includes(label);
    for (const b of bar.querySelectorAll("button")) b.setAttribute("aria-pressed", String(b.dataset.label === (label ?? "")));
  };
  if (labels.length) {
    for (const label of ["", ...labels]) {
      const b = Object.assign(document.createElement("button"), { type: "button", className: "label", textContent: label || "Everything" });
      b.dataset.label = label;
      b.addEventListener("click", () => choose(label || null));
      bar.append(b);
    }
    choose(null);
  }
  for (const a of articles) {
    for (const b of a.querySelectorAll(".labels button")) b.addEventListener("click", () => choose(/** @type {HTMLElement} */ (b).textContent));
  }
  const known = document.getElementById("known-labels");
  if (known) known.replaceChildren(...labels.map((l) => Object.assign(document.createElement("option"), { value: l })));
});

show();
