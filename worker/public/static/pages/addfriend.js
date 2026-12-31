// Add a friend, and an invite opened (src/views/connections.js; the site's side is src/friends/connect.js): making one to
// send (invite/send.js), pasting one in a tap, and the button that makes them friends.
import { postJson } from "../post.js";
import { showInvite } from "../invite/send.js";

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
  const make = button("make");
  make.addEventListener("click", async () => {
    make.disabled = true;
    error.textContent = "";
    try {
      showInvite(await postJson("/_admin/connections/link"));
      make.textContent = "Make another";
    } catch (err) { error.textContent = err.message; }
    make.disabled = false;
  });
}

// Confirming: this page's own address says whose invite it is.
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
