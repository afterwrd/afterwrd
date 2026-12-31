// Friends' "From your Facebook download" (src/views/friends.js): finding a name, and making an invite for that person.
import { postJson } from "../post.js";
import { showInvite } from "../invite/send.js";

const table = /** @type {HTMLTableElement} */ (document.getElementById("fb-people"));
const error = document.getElementById("invite-error");

document.getElementById("fb-filter-form").addEventListener("submit", (e) => e.preventDefault()); // narrows as you type
document.getElementById("fb-filter").addEventListener("input", (e) => {
  const q = /** @type {HTMLInputElement} */ (e.target).value.trim().toLowerCase();
  for (const row of table.querySelectorAll("tbody tr")) {
    /** @type {HTMLTableRowElement} */ (row).hidden = Boolean(q) && !/** @type {HTMLTableRowElement} */ (row).cells[0].textContent.toLowerCase().includes(q);
  }
});
table.addEventListener("click", async (e) => {
  const button = /** @type {HTMLButtonElement | null} */ (/** @type {Element} */ (e.target).closest("button[data-invite]"));
  if (!button) return;
  button.disabled = true;
  error.textContent = "";
  try {
    const made = await postJson("/_admin/connections/invite", { name: button.dataset.invite });
    document.getElementById("invite-name").textContent = made.name;
    showInvite(made);
  } catch (err) { error.textContent = err.message; }
  button.disabled = false;
});
document.getElementById("invite-done").addEventListener("click", () => location.reload());
