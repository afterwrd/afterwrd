// The birthday page (src/views/birthday.js): saving the owner's choices, then signing the say-so that tells friends'
// sites, here, as they press Save, and only if it says what they chose (signprofile.js signBirthday). A new birthday is
// never signed in the background (src/posts/birthdays.js birthdayToSign).
import { signBirthday } from "./signprofile.js";

const form = /** @type {HTMLFormElement | null} */ (document.querySelector(".birthday-form"));
form?.addEventListener("submit", async (e) => {
  e.preventDefault();
  const data = new FormData(form);
  const button = form.querySelector("button");
  if (button) button.disabled = true;
  try {
    const saved = await fetch(form.action, { method: "POST", body: data });
    // Refused (a day that doesn't exist): the page that says why.
    if (!saved.ok || !saved.redirected) { form.submit(); return; }
    const { bytes } = await (await fetch("/_admin/birthday/to-sign")).json();
    const on = data.get("share") === "1";
    if (bytes) await signBirthday(bytes, { on, month: Number(data.get("month")), day: Number(data.get("day")), post: on && data.get("post") === "1" });
  } catch {}
  location.reload();
});
