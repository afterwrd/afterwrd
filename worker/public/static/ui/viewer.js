// The photo viewer (body.viewer; views/parts.js viewer): moving to the next or previous photo takes the place of the one you were on, rather
// than adding to the page's history, so back (or ✕) returns to wherever you opened it from, not through every photo.
// ✕ goes back the same way when that's where it leads; opened from a link elsewhere, it goes where it says.

const FROM = "afterwrd-viewer-from";
const PAGING = "afterwrd-viewer-paging";
const pathOf = (href) => { try { const u = new URL(href, location.href); return u.origin === location.origin ? u.pathname + u.search : null; } catch { return null; } };
const store = (key, value) => { try { if (value === null) sessionStorage.removeItem(key); else sessionStorage.setItem(key, value); } catch {} };
const read = (key) => { try { return sessionStorage.getItem(key); } catch { return null; } };

if (document.body?.classList.contains("viewer")) {
  // Where this run of photos was opened from: kept while paging through them, else the page that opened this one.
  if (read(PAGING)) store(PAGING, null);
  else store(FROM, pathOf(document.referrer));
  document.addEventListener("click", (e) => {
    const link = /** @type {HTMLAnchorElement | null} */ (/** @type {Element} */ (e.target).closest?.(".stage a.nav, .stage a.close"));
    if (!link || e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey) return;
    e.preventDefault();
    if (link.classList.contains("close")) {
      // Back to where it was opened, as it was (scrolled to the same place), if that's where ✕ leads.
      const from = read(FROM);
      store(FROM, null);
      if (from && from === pathOf(link.href) && history.length > 1) history.back();
      else location.href = link.href;
      return;
    }
    store(PAGING, "1");
    location.replace(link.href);
  });

  // ← and → go to the previous and next photo, and Esc to where ✕ leads: the page's own links, clicked (so the paging
  // above applies). Not while typing in a comment box.
  /** @type {Record<string, string>} */
  const KEYS = { ArrowLeft: "prev", ArrowRight: "next", Escape: "close" };
  document.addEventListener("keydown", (e) => {
    if (/** @type {Element} */ (e.target).matches("input, textarea, select") || e.metaKey || e.ctrlKey) return;
    document.getElementById(KEYS[e.key] ?? "")?.click();
  });

  // On a touch screen, swiping the photo left or right goes to the next or previous one, as ‹ and › do. Only a clear
  // sideways swipe with one finger counts: not scrolling the page, not pinching, not panning round a zoomed-in photo,
  // and not dragging along a video's controls.
  const stage = /** @type {HTMLElement | null} */ (document.querySelector(".stage"));
  /** @type {{ x: number, y: number, t: number } | null} */
  let start = null;
  stage?.addEventListener("touchstart", (e) => {
    const t = e.touches[0];
    const video = /** @type {Element} */ (e.target).closest?.("video");
    const onControls = video && t.clientY > video.getBoundingClientRect().bottom - 64;
    const zoomed = (window.visualViewport?.scale ?? 1) > 1.01;
    start = e.touches.length === 1 && !onControls && !zoomed ? { x: t.clientX, y: t.clientY, t: e.timeStamp } : null;
  }, { passive: true });
  stage?.addEventListener("touchmove", (e) => { if (e.touches.length > 1) start = null; }, { passive: true });
  stage?.addEventListener("touchend", (e) => {
    if (!start || e.touches.length) return;
    const t = e.changedTouches[0];
    const dx = t.clientX - start.x, dy = t.clientY - start.y;
    const quick = e.timeStamp - start.t < 800;
    start = null;
    if (!quick || Math.abs(dx) < 50 || Math.abs(dx) < Math.abs(dy) * 1.5) return;
    document.getElementById(dx < 0 ? "next" : "prev")?.click();
  }, { passive: true });
  stage?.addEventListener("touchcancel", () => { start = null; }, { passive: true });
}

export {};
