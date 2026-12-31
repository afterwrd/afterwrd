// Add a friend, and confirming a friend link (src/views/connections.js; the site's side is src/friends/connect.js):
// making a link and copying or sharing the message it goes in, pasting one in a tap, and the button that adds someone.
import { postJson } from "../post.js";

const error = document.getElementById("error");
/** @param {string} id */
const button = (id) => /** @type {HTMLButtonElement | null} */ (document.getElementById(id));

const paste = /** @type {HTMLFormElement | null} */ (document.getElementById("paste"));
if (paste) {
  // Paste in one tap where the browser allows reading what was copied (it may ask first).
  const pasteClip = button("paste-clip");
  if (navigator.clipboard?.readText) {
    pasteClip.hidden = false;
    pasteClip.addEventListener("click", async () => {
      const box = /** @type {HTMLInputElement} */ (paste.elements.namedItem("link"));
      try { box.value = (await navigator.clipboard.readText()).trim(); } catch { box.focus(); return; }
      if (box.value) paste.requestSubmit();
    });
  }
  const message = /** @type {HTMLTextAreaElement} */ (document.getElementById("link-message"));
  button("make").addEventListener("click", async () => {
    try {
      const made = await postJson("/_admin/connections/link");
      /** @type {HTMLInputElement} */ (document.getElementById("link-url")).value = made.link;
      message.value = made.message;
      document.getElementById("link").hidden = false;
      message.select();
    } catch (err) { error.textContent = err.message; }
  });
  const copy = button("copy");
  copy.addEventListener("click", async () => {
    await navigator.clipboard.writeText(message.value);
    copy.textContent = "Copied";
    setTimeout(() => { copy.textContent = "Copy message"; }, 1500);
  });
  if (navigator.share) {
    const share = button("share");
    share.hidden = false;
    share.addEventListener("click", () => navigator.share({ text: message.value }).catch(() => {}));
  }
}

// Confirming: this page's own address says whose link it is.
const add = button("go");
add?.addEventListener("click", async () => {
  add.disabled = true;
  error.textContent = "";
  try {
    await postJson(location.pathname + location.search);
    location.assign("/");
  } catch (err) {
    error.textContent = err.message;
    add.disabled = false;
  }
});
