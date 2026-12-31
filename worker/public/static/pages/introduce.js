// Introducing several friends to each other (src/views/connections.js togetherPage): choosing them, then telling each of
// their sites about the others, one at a time, saying how each went. The form's data-max is how many at once.
import { postJson } from "../post.js";

const form = /** @type {HTMLFormElement} */ (document.getElementById("together"));
const boxes = /** @type {HTMLInputElement[]} */ ([...form.querySelectorAll("input[name=friend]")]);
const go = /** @type {HTMLButtonElement} */ (document.getElementById("together-go"));
const count = document.getElementById("together-count");
const max = Number(form.dataset.max);
const chosen = () => boxes.filter((b) => b.checked);

form.addEventListener("change", () => {
  const n = chosen().length;
  go.disabled = n < 2 || n > max;
  count.textContent = n < 2 ? `Choose at least two, and up to ${max}.`
    : n > max ? `That's more than ${max}: untick some, or do it in two goes.`
      : `${n} chosen: each will be told about the other ${n - 1}.`;
});

document.getElementById("together-filter").addEventListener("input", (e) => {
  const words = /** @type {HTMLInputElement} */ (e.target).value.trim().toLowerCase();
  for (const b of boxes) b.closest("label").hidden = Boolean(words) && !b.dataset.name.toLowerCase().includes(words) && !b.checked;
});

form.addEventListener("submit", async (e) => {
  e.preventDefault();
  const people = chosen();
  if (people.length < 2) return;
  go.disabled = true;
  const note = /** @type {HTMLTextAreaElement} */ (form.elements.namedItem("note")).value;
  const log = document.getElementById("together-log");
  log.textContent = "";
  let trouble = 0;
  for (const person of people) {
    const line = document.createElement("li");
    line.textContent = `Telling ${person.dataset.name}…`;
    log.append(line);
    try {
      await postJson("/_admin/connections/together",
        { to: Number(person.value), others: people.filter((p) => p !== person).map((p) => Number(p.value)), note });
      line.textContent = `Told ${person.dataset.name} ✓`;
    } catch (err) {
      trouble++;
      line.textContent = `Couldn't tell ${person.dataset.name}: ${err.message}`;
    }
  }
  document.getElementById("error").textContent = trouble === people.length ? "Nobody could be told. Try again later." : "";
  if (trouble < people.length) {
    const done = document.createElement("p");
    done.className = "meta";
    done.append("Done. It's up to them now. ", Object.assign(document.createElement("a"), { href: "/friend", textContent: "Back to Friends" }));
    log.after(done);
  }
});
