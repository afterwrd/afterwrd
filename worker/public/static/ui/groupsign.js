// A group's signed members list (src/groupsite/memberrules.js): a button with data-group-record="<kind>" (join,
// approve, remove, role, leave) signs that record in this browser and has the owner's site pass it on. The site says
// first where the list is up to (what the record says it saw); the button says what it's about: data-group (the group's
// number here) or data-link (an invite link, to join), data-about (a member's join), data-role (for role), and
// data-ask (a question to ask first). Then the page opens again, or where the site says.
import { makeRecord } from "../records.js";
import { CANT_SIGN, signingKey } from "../browserkey.js";
import { postJson } from "../post.js";
import { askFirst } from "./confirm.js";

document.addEventListener("click", async (e) => {
  const button = /** @type {HTMLButtonElement | null} */ (/** @type {HTMLElement} */ (e.target).closest?.("button[data-group-record]"));
  if (!button) return;
  e.preventDefault();
  const d = button.dataset;
  const error = document.getElementById("error") ?? button.parentElement;
  try {
    if (d.ask && !(await askFirst(d.ask, { ok: d.askOk ?? "OK" }))) return;
    button.disabled = true;
    const key = await signingKey();
    if (!key) throw new Error(CANT_SIGN);
    const kind = d.groupRecord;
    const joining = kind === "join";
    const at = await postJson(joining ? "/_groups/join/point" : `/_groups/${d.group}/point`, joining ? { link: d.link } : {});
    const fields = { kind, author: key.person, host: at.host, item: at.item, seen: at.seen ?? null, prev: at.prev ?? null,
      ...(d.about && { about: d.about }), ...(at.role_at && ["approve", "remove", "role"].includes(kind) && { role_at: at.role_at }) };
    const made = await makeRecord(fields, kind === "role" ? { role: d.role } : joining ? { name: at.name } : undefined, key);
    // data-clear: "Remove and clear up", everything they wrote goes too (docs/safety-plan.md 3.4).
    const done = await postJson(joining ? "/_groups/join" : `/_groups/${d.group}/records`, { sent: made.sent, ...(joining && { link: d.link }), ...(d.clear && { clear: true }) });
    if (joining) location.assign(`/groups/${done.id}`);
    else if (done.go) location.assign(done.go);
    else location.reload();
  } catch (err) {
    button.disabled = false;
    if (error) error.textContent = /** @type {Error} */ (err).message;
  }
});
