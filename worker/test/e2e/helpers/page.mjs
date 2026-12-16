// Pages in Chrome: waiting for a form a click sends, and a tab that is opened again if Chrome drops it.

/**
 * Waits for a form sent by a click: in place (ui.js fires "afterwrd-inplace" when it's done) or the old way, with a
 * new page, whichever happens. Resolves with whether it went (a new page counts as having gone). Start it before the
 * click: `await Promise.all([settled(page), page.click(…)])`.
 * @param {import("puppeteer-core").Page} page
 * @param {import("puppeteer-core").WaitForOptions} [options] for the new page, if there is one
 * @returns {Promise<boolean>}
 */
export const settled = (page, options) => Promise.race([
  page.waitForNavigation(options).then(() => true),
  page.evaluate(() => new Promise((resolve) => document.addEventListener("afterwrd-inplace", (e) => resolve(e.detail.sent), { once: true })))
    .catch(() => new Promise(() => {})), // the page went away: the new page is the answer
]);

/**
 * A page that's opened again if Chrome drops it. A long suite on a busy Mac sometimes loses every tab at once, with no
 * crash and nothing navigating (the pages' frames are just gone), and the next goto then fails with "Attempted to use
 * detached Frame". The same browser context keeps the cookies, so a new page there is still signed in: `prepare` sets
 * it up as the first was (listeners, request interception). Everything else is passed straight to the page.
 * @param {import("puppeteer-core").Page} page
 * @param {(page: import("puppeteer-core").Page) => Promise<void>} prepare
 * @returns {import("puppeteer-core").Page}
 */
export function steady(page, prepare) {
  let current = page;
  async function reopen() {
    const next = await current.browserContext().newPage();
    await prepare(next);
    await current.close().catch(() => {});
    current = next;
    console.log("(Chrome dropped a tab: opened it again)");
  }
  return /** @type {any} */ (new Proxy({}, {
    get(_, key) {
      const value = current[key];
      if (typeof value !== "function") return value;
      // Answered there and then, or setting things up: no waiting.
      if (["url", "on", "off", "once", "mainFrame", "browserContext", "isClosed"].includes(String(key))) return value.bind(current);
      return async (...args) => {
        if (current.mainFrame().detached) await reopen();
        return current[key](...args);
      };
    },
  }));
}

/**
 * Opens a post's comments, behind its Comments button (ui/threads.js), unless they're open already.
 * @param {import("puppeteer-core").Page} page
 * @param {string} card the post's selector
 */
export async function openThread(page, card) {
  if (!(await page.$(`${card} details.comments[open]`))) await page.click(`${card} details.comments summary`);
  await page.waitForSelector(`${card} .say textarea`, { timeout: 15_000 });
}
