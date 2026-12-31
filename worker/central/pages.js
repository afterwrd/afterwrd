// The installer's two pages: installing (GET /, install.html) and putting a site back as released (GET /repair,
// repair.html). Each is a file of its own, filled in when it's served: the look, the brand and the few lines of script
// both pages use are written once here; the rest of each page's script is in its file, as it runs in the browser.
import pkg from "../package.json";
import INSTALL from "./install.html";
import REPAIR from "./repair.html";

const REPO = pkg.afterwrd.releases;

// The installer's look, shared by its two pages (installing, and putting a site back as released).
const STYLES = `<style>
  :root { --bg: #16201b; --surface: #1f2b25; --raised: #263329; --sunken: #121a16; --text: #ede6da; --muted: #a9a092;
          --border: #2e3d35; --accent: #ff8a3d; --accent-strong: #ffab73; --on-accent: #16201b; --moss: #8fbf7f;
          --round: ui-rounded, "SF Pro Rounded", "Nunito", "Quicksand", system-ui, sans-serif; color-scheme: dark; }
  * { box-sizing: border-box; }
  body { margin: 0; padding: 16px; background: var(--bg); color: var(--text); font: 16px/1.55 system-ui, -apple-system, "Segoe UI", Roboto, sans-serif; }
  main { max-width: 520px; margin: 16px auto; background: var(--surface); border-radius: 24px; padding: 24px; }
  .brand { display: flex; align-items: center; font: 900 1.35rem/1 var(--round); margin: 0 0 18px; letter-spacing: -0.02em; }
  .brand .o { width: 0.82em; height: 0.82em; color: var(--accent); margin: 0 0.02em; }
  h1 { font: 900 1.7rem/1.2 var(--round); margin: 0 0 8px; letter-spacing: -0.015em; }
  h2 { font: 800 1.05rem/1.3 var(--round); margin: 18px 0 4px; }
  p { margin: 8px 0; }
  a { color: var(--accent-strong); }
  .meta { color: var(--muted); font-size: 0.9rem; }
  .button, button { display: block; width: 100%; min-height: 3rem; margin-top: 12px; padding: 12px 18px; border: 0; border-radius: 999px;
    background: var(--text); color: var(--on-accent); font: inherit; font-weight: 800; text-align: center; text-decoration: none; cursor: pointer; }
  .button.secondary, button.secondary { background: var(--raised); color: var(--text); }
  button.linkish { display: inline; width: auto; min-height: 0; margin: 0; padding: 0; background: none; color: var(--accent-strong);
    font-weight: 400; font-size: 0.9rem; text-decoration: underline; border-radius: 0; }
  button:disabled { opacity: 0.6; cursor: default; }
  .field { display: flex; align-items: center; gap: 4px; flex-wrap: wrap; margin: 8px 0; }
  input[type=text] { flex: 1 1 8em; min-width: 0; font: inherit; font-weight: 700; padding: 10px 16px; border: 1px solid var(--border);
    border-radius: 999px; background: var(--sunken); color: var(--text); }
  .suffix, .address-preview { color: var(--muted); word-break: break-all; }
  .address-preview { color: var(--text); }
  label.account { display: flex; gap: 10px; align-items: center; padding: 10px 14px; margin: 6px 0; border-radius: 16px; background: var(--raised); }
  [hidden] { display: none !important; }
  #log { list-style: none; padding: 0; margin: 16px 0 0; }
  #log li { position: relative; padding-left: 26px; margin: 4px 0; color: var(--muted); }
  #log li::before { content: ""; position: absolute; left: 4px; top: 0.6em; width: 9px; height: 9px; border-radius: 50%; background: var(--accent); }
  /* The line being worked on turns, so it can be seen to be going; stopped, once something's gone wrong. */
  #log li:last-child:not(.done, .stopped) { color: var(--text); font-weight: 700; }
  #log li:last-child:not(.done, .stopped)::before { box-sizing: border-box; left: 0; top: 0.25em; width: 18px; height: 18px; background: none; border: 3px solid var(--border);
    border-top-color: var(--accent); animation: turn 0.9s linear infinite; }
  @keyframes turn { to { transform: rotate(360deg); } }
  @media (prefers-reduced-motion: reduce) { #log li:last-child:not(.done, .stopped)::before { animation-duration: 4s; } }
  #log progress { display: block; width: 100%; height: 8px; margin: 8px 0 4px; appearance: none; border: 0; border-radius: 999px; overflow: hidden; background: var(--sunken); }
  #log progress::-webkit-progress-bar { background: var(--sunken); }
  #log progress::-webkit-progress-value { background: var(--accent); border-radius: 999px; transition: width 0.4s; }
  #log progress::-moz-progress-bar { background: var(--accent); border-radius: 999px; }
  #log li.done { color: var(--text); }
  #log li.done::before { content: "✓"; background: none; color: var(--moss); top: 0; left: 2px; width: auto; height: auto; font-weight: 800; }
  #error, .error { color: #ff8070; }
  #error:empty, .error:empty { display: none; }
  .field label { flex: 1 0 100%; font-weight: 700; }
  .ready { border-top: 1px solid var(--border); margin-top: 18px; padding-top: 8px; }
  .callout { background: var(--raised); border-left: 4px solid var(--accent); border-radius: 12px; padding: 12px 16px; margin: 14px 0; }
  .foot { margin-top: 22px; }
  details.more { margin-top: 10px; }
  details.more summary { cursor: pointer; }
</style>`;

const escapeHtml = (text) => String(text).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

const BRAND = `<p class="brand" aria-label="afterwrd">afterw<svg class="o" viewBox="0 0 24 24" aria-hidden="true"><path d="M12 4a8 8 0 1 1-4.7 14.5L3.8 20l1.2-3.6A8 8 0 0 1 12 4z" fill="none" stroke="currentColor" stroke-width="3" stroke-linejoin="round"/></svg>rd</p>`;

// Both pages' scripts start with these: finding things, the progress list, one step (POST /step/<name>), copying
// afterwrd's files with a bar that shows how far it's got, and waiting for a button.
const COMMON_SCRIPT = `  const $ = (id) => document.getElementById(id);
  const logList = $("log");
  const tick = (li) => { if (li) { li.classList.add("done"); li.textContent = li.textContent.replace(/…$/, ""); } };
  const stopped = () => logList.lastElementChild?.classList.add("stopped");
  const log = (text) => { tick(logList.lastElementChild); const li = document.createElement("li"); li.textContent = text; logList.append(li); };
  async function step(name, body = {}) {
    const res = await fetch("/step/" + name, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || "Something went wrong.");
    return data;
  }
  // Three parts at a time, as Cloudflare's own tool does. One that fails is asked for again with whatever's still missing.
  async function copyFiles(site) {
    const bar = document.createElement("progress");
    bar.setAttribute("aria-label", "Files copied");
    bar.value = 0;
    logList.lastElementChild.append(bar);
    for (let round = 0; round < 5; round++) {
      const { jwt, session, parts } = await step("assets", site);
      if (jwt) return jwt;
      const size = (part) => part.reduce((n, bucket) => n + bucket.length, 0);
      const left = parts.reduce((n, part) => n + size(part), 0);
      if (!round) bar.max = left;
      let copied = bar.max - left, deploy = null, worked = 0, problem = null;
      bar.value = copied;
      const next = async () => {
        for (let part = parts.shift(); part; part = parts.shift()) {
          try {
            deploy = (await step("files", { ...site, session, part })).jwt || deploy;
            worked++;
            bar.value = copied += size(part);
          } catch (err) { problem = err; }
        }
      };
      await Promise.all([next(), next(), next()]);
      if (!problem && deploy) return deploy;
      if (!worked) throw problem;
    }
    throw new Error("Couldn't finish uploading afterwrd's site files. Try again in a minute.");
  }
  const waitFor = (button) => new Promise((resolve) => button.addEventListener("click", resolve, { once: true }));`;

/**
 * A page with its __NAME__s filled in, in one pass (nothing put in is read again). `connected`: this browser holds an
 * hour's token; `go`: it has just come back from Cloudflare, so the steps start by themselves (and the first part is
 * hidden); `error`: fixed words for what went wrong connecting, or null.
 * @param {string} template @param {boolean} connected @param {boolean} go @param {string | null} error
 */
function filled(template, connected, go, error) {
  const values = { STYLES, BRAND, COMMON_SCRIPT, REPO, START_HIDDEN: connected && go ? " hidden" : "",
    ERROR: error ? escapeHtml(error) : "", GO: String(connected && go) };
  return template.replace(/\n$/, "").replace(/__([A-Z_]+)__/g, (whole, name) => (Object.hasOwn(values, name) ? values[name] : whole));
}

/** GET /: installing afterwrd, from a Cloudflare account to the new site's first page. */
export const installPage = (connected, go, error) => filled(INSTALL, connected, go, error);

/**
 * GET /repair: putting a site back as released, for when a friend's check finds its code changed, or it's broken.
 * Connect, choose the site, and the newest signed release goes over its code, keeping everything in it. It runs here,
 * not on the site, because a site whose code has changed can't be trusted to put itself right.
 */
export const repairPage = (connected, go, error) => filled(REPAIR, connected, go, error);
