// The owner's composer on Home and Posts: text and up to 20 photos (prepared and uploaded by upload.js), and perhaps a
// poll (the text is its question; src/polls.js), then the post is signed here and saved (src/items.js). In a group, the
// form says where it goes and how many photos it takes (src/groups.js); in a signed group (data-host, step 6c), the
// post is signed here too, hosted by the group (src/groupcopies.js).
import { call, picker, uploadPhotos } from "./upload.js";
import { MAX_LABELS, readLabels } from "./labels.js";

const form = /** @type {HTMLFormElement} */ (document.getElementById("composer"));
const MAX_PHOTOS = Number(form.dataset.max) || 20;
const MAX_OPTIONS = 10;
const ACTION = form.dataset.action || null; // a group's; none for the owner's own signed posts
const HOST = form.dataset.host || null; // a signed group's identity (step 6c): its posts are signed here too
// Adding photos to one of a group's albums (PROTOCOL.md 10.16): up to PICK_MAX at once, posted MAX_PHOTOS at a time.
const ALBUM = (HOST && form.dataset.album) || null;
const PICK_MAX = ALBUM ? 100 : MAX_PHOTOS;
const input = /** @type {HTMLInputElement} */ (form.querySelector("input[type=file]"));
const status = /** @type {HTMLElement} */ (form.querySelector(".status"));
const error = /** @type {HTMLElement} */ (form.querySelector(".error"));
const button = /** @type {HTMLButtonElement} */ (form.querySelector("button.post"));
const picked = picker(input, /** @type {HTMLElement} */ (form.querySelector(".picked")), {
  max: PICK_MAX,
  onChange: (list) => { error.textContent = list.length > PICK_MAX ? (ALBUM ? `Up to ${PICK_MAX} photos at a time.` : `Up to ${MAX_PHOTOS} photos in a post.`) : ""; },
});

// Who it's for (the owner's own posts only): every friend unless chosen otherwise, which signs a salted fingerprint of
// who into the post (records.js audienceOf) and sends the site who, to check against it (src/items.js createItem).
// Mentions are offered only from those (ui/mentions.js, data-mention-only).
const choices = (() => {
  try { return JSON.parse(document.getElementById("audience-choices")?.textContent ?? "null"); } catch { return null; }
})();
const choice = /** @type {HTMLInputElement | null} */ (form.querySelector("input[name=audience]"));
const audienceMenu = /** @type {HTMLDetailsElement | null} */ (form.querySelector(".audience-menu"));
const pickBox = /** @type {HTMLFieldSetElement | null} */ (form.querySelector(".guest-picker"));
const ticked = () => [.../** @type {NodeListOf<HTMLInputElement>} */ (form.querySelectorAll("input[name=guest]:checked"))].map((b) => Number(b.value));

// Written in the diary, from its page (views/parts.js composer `diary`).
const DIARY = form.dataset.diary !== undefined;
// Written to one friend from their page (views/parts.js composer `to`): for them alone, saying so.
const TO = form.dataset.toId ? { id: Number(form.dataset.toId), person: String(form.dataset.toPerson) } : null;

/** Who the post is for: null for every friend; otherwise their connection ids, and the list it came from or is saved as. */
function readAudience() {
  if (TO) return { ids: [TO.id], people: [TO.person], list: null, save: null };
  // Written in the diary (its page's composer: data-diary): for nobody but the owner, locked.
  if (DIARY) return { ids: [], people: [], list: null, save: null };
  const value = choice?.value ?? "friends";
  if (!choices || value === "friends") return null;
  if (value === "me") return { ids: [], list: null, save: null };
  if (value.startsWith("list:")) {
    const list = choices.lists.find((l) => `list:${l.id}` === value);
    return { ids: list?.members ?? [], list: list?.id ?? null, save: null };
  }
  const save = /** @type {HTMLInputElement | null} */ (form.querySelector("input[name=save]"))?.value.trim() || null;
  return { ids: ticked(), list: null, save };
}

function audienceChanged() {
  if (!choice) return;
  if (pickBox) pickBox.hidden = choice.value !== "pick";
  // Words for Only me go in the diary, locked: never kept as a draft in the clear (ui/drafts.js), which could come back
  // in a box that posts to friends. (The diary's own composer keeps none.)
  const box = /** @type {HTMLTextAreaElement} */ (form.text);
  if (choice.value === "me" && box.dataset.draft) {
    try { localStorage.removeItem(`afterwrd-draft:${box.dataset.draft}`); } catch {}
    box.dataset.noDraft = box.dataset.draft;
    delete box.dataset.draft;
  } else if (choice.value !== "me" && box.dataset.noDraft) {
    box.dataset.draft = box.dataset.noDraft;
    delete box.dataset.noDraft;
  }
  const chosen = readAudience();
  if (!chosen) delete form.dataset.mentionOnly;
  else form.dataset.mentionOnly = JSON.stringify(choices.friends.filter((f) => chosen.ids.includes(f.id)).map((f) => f.person));
}
// The menu (views/parts.js audienceMenu; ui/menus.js closes it after a choice): sets the hidden `audience`, and says
// what's chosen on its button.
audienceMenu?.querySelector(".menu").addEventListener("click", (e) => {
  const item = /** @type {HTMLButtonElement | null} */ (/** @type {Element} */ (e.target).closest("button[data-value]"));
  if (!item || !choice) return;
  choice.value = String(item.dataset.value);
  for (const b of audienceMenu.querySelectorAll("button[data-value]")) b.setAttribute("aria-checked", String(b === item));
  /** @type {HTMLElement} */ (audienceMenu.querySelector(".chosen")).textContent = item.querySelector(".name").textContent;
  audienceMenu.querySelector(".mark").replaceChildren(item.querySelector("svg").cloneNode(true));
  audienceMenu.open = false;
  audienceChanged();
  if (choice.value === "pick") /** @type {HTMLInputElement | null} */ (form.querySelector(".guest-filter, input[name=guest]"))?.focus();
});
pickBox?.addEventListener("change", audienceChanged);

// Labels: hidden until asked for (views/parts.js composer).
const labelsBox = /** @type {HTMLElement | null} */ (form.querySelector(".labels-box"));
const addLabels = /** @type {HTMLButtonElement | null} */ (form.querySelector(".add-labels"));
addLabels?.addEventListener("click", () => {
  labelsBox.hidden = false;
  addLabels.hidden = true;
  /** @type {HTMLElement | null} */ (labelsBox.querySelector("input[name=labels], input[name=label]"))?.focus();
});

// The poll: hidden until asked for.
const poll = /** @type {HTMLFieldSetElement} */ (form.querySelector(".poll-maker"));
const addPoll = /** @type {HTMLButtonElement} */ (form.querySelector(".add-poll"));
const options = /** @type {HTMLElement} */ (poll.querySelector(".poll-options"));
const addOption = /** @type {HTMLButtonElement} */ (poll.querySelector(".add-option"));
const closes = /** @type {HTMLInputElement} */ (poll.querySelector("input[name=closes]"));
const placeholder = form.text.placeholder;
const pad = (n) => String(n).padStart(2, "0");
const today = new Date();
closes.min = `${today.getFullYear()}-${pad(today.getMonth() + 1)}-${pad(today.getDate())}`;

function showPoll(on) {
  poll.hidden = !on;
  addPoll.hidden = on;
  form.text.placeholder = on ? "Ask a question" : placeholder;
  if (on) (form.text.value.trim() ? options.querySelector("input") : form.text).focus();
  else addPoll.focus();
}
addPoll.addEventListener("click", () => showPoll(true));
poll.querySelector(".remove-poll").addEventListener("click", () => showPoll(false));
addOption.addEventListener("click", () => {
  const n = options.children.length + 1;
  if (n > MAX_OPTIONS) return;
  const item = document.createElement("li");
  const box = Object.assign(document.createElement("input"), { name: "option", maxLength: 100, placeholder: `Option ${n}` });
  box.setAttribute("aria-label", `Option ${n}`);
  item.append(box);
  options.append(item);
  box.focus();
  addOption.hidden = n >= MAX_OPTIONS;
});

/** The post's labels (public/static/labels.js): typed (the owner's own), or ticked (a group's); throws if too many. */
function readPostLabels() {
  const box = /** @type {HTMLInputElement | null} */ (form.querySelector("input[name=labels]"));
  const ticked_ = [.../** @type {NodeListOf<HTMLInputElement>} */ (form.querySelectorAll("input[name=label]:checked"))].map((b) => b.value);
  const labels = box ? readLabels(box.value) : readLabels(ticked_);
  if (!labels) throw new Error(`Labels can be up to ${MAX_LABELS}, each up to 30 characters.`);
  return labels;
}

/** The poll to send, or null; throws with a message if it isn't ready. */
function readPoll(text) {
  if (poll.hidden) return null;
  if (!text) throw new Error("Write the question your poll asks.");
  const list = [...options.querySelectorAll("input")].map((i) => i.value.trim()).filter(Boolean);
  if (list.length < 2) throw new Error("Give your poll at least two options.");
  // A closing day ends at midnight, wherever the person asking is.
  const day = closes.value ? new Date(`${closes.value}T23:59:59`) : null;
  if (day && !(day > new Date())) throw new Error("Pick a closing day that hasn't gone yet.");
  return { options: list, multiple: /** @type {HTMLInputElement} */ (poll.querySelector("input[name=multiple]")).checked, closes_at: day ? Math.floor(day.getTime() / 1000) : null };
}

function busy(on) {
  button.disabled = on;
  form.text.readOnly = on;
  input.disabled = on;
  poll.disabled = on;
  addPoll.disabled = on;
  for (const b of audienceMenu?.querySelectorAll("summary, button") ?? []) b.toggleAttribute("inert", on);
  if (audienceMenu && on) audienceMenu.open = false;
  if (pickBox) pickBox.disabled = on;
}

form.addEventListener("submit", async (event) => {
  event.preventDefault();
  const text = form.text.value.trim();
  if (!text && !picked.length && poll.hidden) {
    form.text.focus();
    return;
  }
  if (picked.length > PICK_MAX) return;
  if (ALBUM && !picked.length) {
    error.textContent = "Add some photos: that's what the album's for.";
    return;
  }
  let question;
  let audience;
  /** @type {string[]} */
  let labels = [];
  try {
    question = readPoll(text);
    labels = readPostLabels();
    audience = readAudience();
    // (A diary entry takes words and labels only, for now: said before anything's uploaded.)
    if (!TO && (DIARY || choice?.value === "me") && (picked.length || question)) {
      throw new Error("Your diary takes words, and labels: photos and polls can't go in it yet.");
    }
    if (audience && choice?.value === "pick" && !audience.ids.length) throw new Error("Tick at least one friend, or choose Diary to keep it to yourself.");
  } catch (err) {
    error.textContent = err.message;
    return;
  }
  busy(true);
  error.textContent = "";
  // An album's photos go MAX_PHOTOS to a post, the words with the first; each post shows in the group as well.
  const batches = ALBUM ? Array.from({ length: Math.ceil(picked.length / MAX_PHOTOS) }, (_, i) => picked.slice(i * MAX_PHOTOS, (i + 1) * MAX_PHOTOS)) : [picked];
  const step = (b, said) => (batches.length > 1 ? `${said} (${b + 1} of ${batches.length})` : said);
  let done = 0;
  try {
    for (const [b, batch] of batches.entries()) {
      if (await postOne(b === 0 ? text : "", batch.map((p) => p.file), (said) => { status.textContent = step(b, said); }, { question, labels, audience })) return;
      done += batch.length;
    }
    window.afterwrdSent?.(form.text); // it's posted: no need to keep the words on this device (ui/drafts.js)
    location.href = location.pathname; // back to the page it was written on (Home or Posts), showing the new post
  } catch (err) {
    // Some of an album's photos may be in already: said, so they're not added twice.
    error.textContent = done ? `${done} of ${picked.length} photos were added. ${err.message}` : err.message;
    status.textContent = "";
    busy(false);
  }
});

/**
 * Uploads `files` and posts them with `text` (and the poll, labels and who it's for), signed here where it's signed.
 * Returns true if it went on to the post's own page (one written to a friend), once it's posted.
 */
async function postOne(text, files, say, { question, labels, audience }) {
  const photos = await uploadPhotos(files, say);
  say("Posting…");
  // Who it mentions, as picked (ui/mentions.js): the site keeps those whose @name is still in the words.
  const mentions = /** @type {HTMLInputElement | null} */ (form.querySelector("input[name=mentions]"))?.value ?? null;
  if (!ACTION || HOST) {
    // The owner's own post (and any poll in it) is a record signed here, with this browser's key (src/items.js); so
    // is a post in a signed group (src/groupcopies.js), hosted by the group.
    const [{ audienceOf, makeRecord, pickedMentions, says }, { savedKey }, { CANT_SIGN }, { b64url }] = await Promise.all([import("./records.js"),
      import("./browserkey.js"), import("./ui/sign.js"), import("./signed.js")]);
    const key = await savedKey();
    if (!key?.person || key.expires < Date.now() / 1000) throw new Error(CANT_SIGN);
    // Each photo is an item of its own (its own page and comments), signed first; the post lists them.
    const fields = ["hash", "thumb_hash", "width", "height", "size"];
    const own = { kind: "item", author: key.person, host: HOST ?? key.person };
    const madePhotos = [];
    for (const p of photos) madePhotos.push(await makeRecord(own, { type: "photo", ...Object.fromEntries(fields.map((f) => [f, p[f]])) }, key));
    const listed = photos.map((p, i) => ({ item: madePhotos[i].fp, ...Object.fromEntries(fields.map((f) => [f, p[f]])) }));
    // Who it mentions: in the record by identity, and named in its content.
    const picked = pickedMentions(text, mentions);
    // A poll, as the site keeps one (polls.js readPoll): its options tidied, one choice or several, when it closes.
    const poll = question && { options: question.options.map((o) => o.replace(/\s+/g, " ").trim()).filter(Boolean),
      multiple: question.multiple ? 1 : 0, closes_at: question.closes_at ?? null };
    // In a group, @here (if the words say it) is for everyone in it: the group decides whether it's allowed.
    const here = Boolean(HOST && says(text, "here"));
    // For the owner alone: a diary entry (static/diary.js), locked here before it's signed, words and labels together,
    // so their site never has them in the clear. Words only, for now: no photos or poll.
    let sealed = null;
    if (!TO && (DIARY || choice?.value === "me")) {
      const { diaryKey, seal } = await import("./diary.js");
      const diary = await diaryKey();
      if (!diary) throw new Error("Unlock your diary first, on Diary (behind your picture): what's only for you is kept locked there.");
      sealed = await seal(diary, { text, labels });
    }
    // For chosen friends, or the owner alone: a salted fingerprint of who, whose salt goes to the site with them.
    const salt = audience ? b64url(crypto.getRandomValues(new Uint8Array(16))) : null;
    const people = audience?.people ?? (audience ? choices.friends.filter((f) => audience.ids.includes(f.id)).map((f) => f.person) : []);
    const fp = audience ? await audienceOf(salt, people) : null;
    const made = await makeRecord({ ...own, ...(!sealed && picked.mentions.length && { mentions: picked.mentions }), ...(fp && { audience: { kind: "invited", fp } }) },
      sealed ? { type: "post", sealed } : { type: "post", text, photos: listed, ...(poll && { poll }), ...(picked.shown.length && { mentions: picked.shown }),
        ...(here && { here: true }), ...(TO && { to: TO.person }), ...(labels.length && { labels }), ...(ALBUM && { album: ALBUM }) }, key);
    if (HOST) {
      // The photos were uploaded to this site; it sends the group links to them (files), and lets them go afterwards.
      await call(ACTION, { sent: made.sent, photos: madePhotos.map((m) => m.sent), files: photos.map((p) => ({ ...Object.fromEntries(fields.map((f) => [f, p[f]])) })) });
    } else {
      const posted = await call("/_admin/items", { sent: made.sent, photos: madePhotos.map((m) => m.sent),
        ...(audience && { guests: audience.people ? audience.ids : choices.friends.filter((f) => audience.ids.includes(f.id)).map((f) => f.id), salt,
          list: audience.list, save: audience.save }) });
      // Written to a friend from their page: on to the post, on the owner's own site, where it now is.
      if (TO && posted?.id) {
        window.afterwrdSent?.(form.text);
        location.href = `/posts/${posted.id}`;
        return true;
      }
    }
  } else {
    await call(ACTION, { text, photos, ...(question && { poll: question }), ...(mentions && { mentions }) });
  }
  return false;
}
