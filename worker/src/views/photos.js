// Adding photos to an album made here, or choosing a profile picture or cover (photos.js; the page's script is
// public/static/add-photos.js).
import { html } from "./html.js";
import { asset, integrity } from "./assets.js";
import { icon } from "./icons.js";
import { ownerPage } from "./layout.js";

export function addPage({ albums, chosen, role, max, me = null }) {
  const title = role === "profile" ? "Choose a profile picture" : role === "cover" ? "Choose a cover photo" : "Add photos";
  return ownerPage({ title: title, current: "photos", me, mainClass: "add-photos" },
  html`<p class="crumbs"><a href="${role ? "/posts" : "/photos"}">${role ? "Posts" : "Photos"}</a> /</p>
<h1>${title}</h1>
${role && html`<p class="meta">Upload one here, or open any of your photos and press <b>Make ${role === "profile" ? "profile picture" : "cover"}</b>.</p>`}
<form class="card composer" id="add" data-role="${role ?? ""}" data-max="${max}">
  ${!role && html`<label>Album
    <select name="album" data-search="Type an album's name" aria-label="Album">
      <option value="new">New album…</option>
      ${albums.map((a) => html`<option value="${a.id}" ${a.id === chosen && html`selected`}>${a.name}</option>`)}
    </select></label>
  <div class="new-album">
    <input name="name" maxlength="200" placeholder="Album name, e.g. Summer 2026" aria-label="Album name">
    <textarea name="description" rows="2" maxlength="2000" placeholder="What's it about? (optional)" aria-label="Album description"></textarea>
  </div>`}
  <ul class="picked" hidden></ul>
  <p class="error" role="alert"></p>
  <div class="actions"><label class="chip pick">${icon("photos")}
    <span>${role ? "Choose a photo" : "Choose photos"}</span><input type="file" accept="image/*" ${!role && html`multiple`} class="hidden"></label>
    <span class="status meta" role="status"></span><button class="post">${role ? "Use this photo" : "Add photos"}</button></div>
</form>`,
  html`<script type="module" src="${asset("/static/add-photos.js")}" integrity="${integrity("/static/add-photos.js")}"></script>`);
}
