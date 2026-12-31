// A page with a [data-browser-sign] box (Home, Your devices) shows it only while this browser can't sign for the owner;
// its button lets it (letsign.js).
import { signingKey } from "../browserkey.js";
import { letThisBrowserSign } from "../letsign.js";

const box = /** @type {HTMLElement | null} */ (document.querySelector("[data-browser-sign]"));
if (box && !(await signingKey())) {
  box.hidden = false;
  const button = /** @type {HTMLButtonElement | null} */ (box.querySelector("button"));
  const error = /** @type {HTMLElement | null} */ (box.querySelector(".error"));
  button?.addEventListener("click", async () => {
    button.disabled = true;
    if (error) error.textContent = "";
    try {
      await letThisBrowserSign();
      box.replaceChildren(Object.assign(document.createElement("span"), { textContent: "Done: this browser signs for you now." }));
      setTimeout(() => { box.hidden = true; }, 4000);
    } catch (err) {
      button.disabled = false;
      if (error) error.textContent = /** @type {Error} */ (err).name === "NotAllowedError" ? "That was cancelled. Try again when you're ready." : /** @type {Error} */ (err).message;
    }
  });
}
