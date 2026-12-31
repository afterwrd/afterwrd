// The event form (src/views/events.js eventForm): its times are in this browser's time zone unless it says another, and
// the ways it can repeat follow the day chosen ("Every week on Tuesday"). A page may have several of these forms.
import { repeatChoices } from "../repeatwords.js";

for (const input of /** @type {NodeListOf<HTMLInputElement>} */ (document.querySelectorAll("input[data-zone]"))) {
  try { input.value ||= Intl.DateTimeFormat().resolvedOptions().timeZone; } catch {}
}
for (const form of document.querySelectorAll("form.event-form")) {
  const day = /** @type {HTMLInputElement} */ (form.querySelector("input[name=start_date]"));
  const pick = /** @type {HTMLSelectElement | null} */ (form.querySelector("select[name=repeat]"));
  if (!pick) continue;
  const label = () => {
    if (!day.value) return;
    const ways = new Map(/** @type {[string, string][]} */ (repeatChoices(day.value)));
    for (const [value, words] of ways) {
      const option = [...pick.options].find((o) => o.value === value) ?? pick.appendChild(Object.assign(document.createElement("option"), { value }));
      option.textContent = words;
    }
    // One this day doesn't have (a fifth Friday, a last Friday) is put away; if it was the one chosen, it no longer is.
    for (const option of pick.options) option.hidden = option.disabled = Boolean(option.value) && !ways.has(option.value);
    if (pick.selectedOptions[0]?.disabled) pick.value = "";
  };
  day.addEventListener("change", label);
  label();
}
