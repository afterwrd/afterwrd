// What every suite starts with: its checks and how they're reported, waiting for something to happen (or making sure
// it doesn't), reading a page's words, the test sites' addresses and settings, and the browser.
import puppeteer from "puppeteer-core";

/** The test sites, as run.sh starts them: three people's sites, and a group's Worker. */
export const A = "http://localhost:8787";
export const B = "http://localhost:8788";
export const C = "http://localhost:8789";
export const G = "http://localhost:8790";
/** The group key run.sh gives a group's test Worker (GROUP_KEY); the setup code is people.mjs's SETUP_CODE. */
export const GROUP_KEY = "local-test-group-key";

/**
 * A suite's checks. `check` prints each as PASS or FAIL (run.sh shows only what isn't PASS), with `extra` saying more
 * when it's given, and `tag` (a suite run in stages: [before], [after]) before its name; `finish` closes the browser, if
 * given, says how many passed, and exits 0 only if every check did.
 * @param {string} [tag]
 */
export function checks(tag = "") {
  const results = [];
  const check = (name, ok, extra = "") => {
    results.push(Boolean(ok));
    console.log(`${ok ? "PASS" : "FAIL"}  ${tag ? `[${tag}] ` : ""}${name}${extra ? `  (${extra})` : ""}`);
    return Boolean(ok);
  };
  const finish = async (browser = null) => {
    await browser?.close();
    console.log(`${results.filter(Boolean).length}/${results.length} passed`);
    process.exit(results.length && results.every(Boolean) ? 0 : 1);
  };
  return { check, finish, results };
}

/** Waits up to `ms` for `test` to be true, asking every `every` ms. Resolves whether it was. */
export async function waitFor(test, ms = 20_000, every = 300) {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(every)) if (await test()) return true;
  return false;
}

export const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Waits `ms` to give something that shouldn't happen time to, before checking it didn't. You can't wait for nothing,
 * so this is a fixed wait; `why` says what it's for, so a reader can tell it from a wait that hides a race.
 * @param {number} ms @param {string} why
 */
export const quiet = (ms, why) => (void why, sleep(ms));

/** The words of `selector` on `page` (its main column, if not given), or "" if there's no such thing. */
export const text = (page, selector = "main") => page.$eval(selector, (m) => m.innerText).catch(() => "");

/** Chrome, as the tests drive it: the one run.sh chose (CHROME), headless, without motion. */
export const launch = () => puppeteer.launch({ executablePath: process.env.CHROME, headless: true, args: ["--force-prefers-reduced-motion"] });
