// Sending an invite someone's just been made (Add a friend, and Invite on Friends): the phone's own share menu, copying it, and
// for someone who's there, a QR code to point their camera at and the code to type (views/connections.js invitePanel).
import { qrCode } from "./qr.js";

/** @param {string} id */
const part = (id) => /** @type {HTMLElement} */ (document.getElementById(id));
let message = "";

const share = () => navigator.share({ text: message }).catch(() => {}); // they closed it, or it can't just now: the buttons are there

/** The panel's buttons, once, when there's first an invite for them (not every page this is loaded on has the panel). */
let ready = false;
function buttons() {
  if (ready) return;
  ready = true;
  const copy = part("invite-copy");
  copy.addEventListener("click", async () => {
    try {
      await navigator.clipboard.writeText(message);
      copy.textContent = "Copied";
      setTimeout(() => { copy.textContent = "Copy"; }, 1500);
    } catch { /** @type {HTMLTextAreaElement} */ (part("invite-message")).select(); }
  });
  if (typeof navigator.share !== "function") return;
  part("invite-share").hidden = false;
  part("invite-share").addEventListener("click", share);
}

/**
 * Shows an invite to send, and on a phone opens its share menu straight away.
 * @param {{ link: string, code: string, message: string }} made what the site gave (connect.js toSend)
 */
export function showInvite(made) {
  buttons();
  message = made.message;
  const box = /** @type {HTMLTextAreaElement} */ (part("invite-message"));
  box.value = made.message;
  part("invite-code").textContent = made.code;
  const qr = qrCode(made.link, "A QR code that opens this invite");
  part("invite-qr").replaceChildren(...(qr ? [qr] : []));
  part("invite").hidden = false;
  part("invite").scrollIntoView({ block: "nearest" });
  if (typeof navigator.share === "function" && matchMedia("(pointer: coarse)").matches) share();
}
