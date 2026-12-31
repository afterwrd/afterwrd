// afterwrd.app's Connect page (installer/connect.html), the relay between Cloudflare's Allow page and a site, in a
// real browser: afterwrd.app, Cloudflare and the site are all stood in for, so nothing leaves this computer.
// Sites send the browser to Cloudflare themselves and name their return address in the state (src/update/cloudflare.js
// allowLink); this page hands Cloudflare's answer back, asking first for a site this browser hasn't been back to. The
// old way out through this page (?to=…, for sites before 2.4) is gone.
import { checks, launch } from "./helpers.mjs";
const { check, finish } = checks();
// The page as afterwrd.app serves it: from the installer's Worker (central/site.js, run by run.sh on 8791).
const served = []; // what afterwrd.app answered: {path, status, policy}
const RELAY = "https://afterwrd.app/connect/";
const SITE = "https://ann.example-1.workers.dev";
const NEW = "https://afterwrd.cat-example.workers.dev"; // sites this browser hasn't been back to before
const LOOKALIKE = "https://afterwrd.cat-examp1e.workers.dev";
const errors = [];

const browser = await launch();
let backAt = null; // where it sent the browser back to
/** A tab, everything around afterwrd.app stood in for. (Tabs share what the page keeps in localStorage, not sessionStorage.) */
async function openTab() {
  const tab = await browser.newPage();
  tab.on("pageerror", (e) => errors.push(e.message));
  tab.on("console", (m) => { if (/Content Security Policy|'integrity'/.test(m.text())) errors.push(m.text()); }); // blocked by the page's policy
  await tab.setRequestInterception(true);
  tab.on("request", standIn);
  return tab;
}
function standIn(req) {
  const at = new URL(req.url());
  if (at.pathname === "/favicon.ico") return req.respond({ status: 404, body: "" });
  if (at.origin === "https://afterwrd.app") {
    fetch(`http://localhost:8791${at.pathname}${at.search}`, { headers: { "X-Test-Site": "1" }, redirect: "manual" }).then(async (r) => {
      served.push({ path: at.pathname, status: r.status, policy: r.headers.get("content-security-policy") });
      req.respond({ status: r.status, headers: Object.fromEntries(r.headers), body: await r.text() });
    }, () => req.respond({ status: 502, body: "" }));
    return;
  }
  if (at.hostname.endsWith(".workers.dev")) {
    backAt = at;
    return req.respond({ status: 200, contentType: "text/html", body: "<title>site stand-in</title>" });
  }
  req.continue();
}
let page = await openTab();
const shown = (id) => page.$eval(id, (e) => !e.hidden).catch(() => false);
const words = (id) => page.$eval(id, (e) => e.textContent.replace(/\s+/g, " ")).catch(() => "");
// The way back from 2.4 on: the state a site gives Cloudflare names where it goes back to (`<random>~<base64url>`).
const stateFor = (to, encoded = Buffer.from(to).toString("base64url")) => `${"r".repeat(32)}~${encoded}`;
const back = async (to, answer = { code: "code-2" }, state = stateFor(to)) => {
  backAt = null;
  // (Handed straight on, the page can be gone before it has finished loading, which Puppeteer counts as goto failing.)
  await page.goto(`${RELAY}?${new URLSearchParams({ ...answer, state })}`).catch((e) => { if (!/ERR_ABORTED|detached|destroyed/i.test(e.message)) throw e; });
};
const handedOver = () => page.waitForFunction(() => document.title === "site stand-in", { timeout: 5000 }).then(() => true, () => false);
// Nothing handed over: still here a moment later, saying why or asking.
const stayed = async () => { await new Promise((r) => setTimeout(r, 700)); return backAt === null && new URL(page.url()).origin === "https://afterwrd.app"; };

// --- the old way out, gone --------------------------------------------------------------------------------------------
await page.goto(`${RELAY}?${new URLSearchParams({ to: `${SITE}/_cloudflare/done`, state: "s".repeat(20), challenge: "c".repeat(43) })}`);
check("the old way out (?to=…, sites before 2.4) gets nothing: no question, no Cloudflare, just a word why",
  await stayed() && !(await shown("#send")) && (await words("#error")).includes("only used while connecting"), await words("#error"));
// Passing through (on the way back from Cloudflare, say), the page shows nothing but its background at first, so a
// page gone in a blink doesn't flash. (Without its script, it's never told it's asking, so it stays passing.)
await page.setJavaScriptEnabled(false);
await page.goto(RELAY);
check("passing through, at first only the background shows", await page.$eval("main", (m) => getComputedStyle(m).visibility) === "hidden");
await page.setJavaScriptEnabled(true);

// --- the way back, for a site this browser hasn't been back to ---------------------------------------------------------
await back(`${NEW}/_cloudflare/done`);
const sendHost = await page.$eval("#send-host", (p) => ({ text: p.textContent, mark: p.querySelector("mark")?.textContent })).catch(() => ({}));
check("a site this browser hasn't connected before is shown first, nothing handed over", await stayed() && await shown("#send")
  && sendHost.text === new URL(NEW).host, JSON.stringify(sendHost));
check("…its Cloudflare name picked out, where a look-alike would differ", sendHost.mark === "cat-example");
check("…saying it's new to this browser, and that afterwrd never sends you here from a link", await shown("#send-new")
  && (await words("#send")).includes("afterwrd never sends you here from a link"));
check("…shown at once (asking isn't passing through)", await page.evaluate(() => !document.body.classList.contains("passing")));
check("neither the code nor the state stays in the address", page.url() === RELAY, page.url());
await Promise.all([handedOver(), page.click("#send-go")]);
check("Carry on hands Cloudflare's answer to the site's return address, in the fragment", backAt?.origin + backAt?.pathname === `${NEW}/_cloudflare/done`
  && backAt.search === "" && new URLSearchParams(backAt.hash.slice(1)).get("code") === "code-2"
  && new URLSearchParams(backAt.hash.slice(1)).get("state") === stateFor(`${NEW}/_cloudflare/done`), backAt?.href);
await back(`${NEW}/_cloudflare/auto-done`, { code: "code-3" });
check("then the same site again goes straight through, whichever of its return paths", await handedOver()
  && backAt?.href.startsWith(`${NEW}/_cloudflare/auto-done#`) && backAt.hash.includes("code=code-3"), backAt?.href);
await page.goto(RELAY);
const known = await page.evaluate(() => JSON.parse(localStorage.getItem("afterwrd-known-sites") ?? "[]")).catch(() => []);
check("…remembered as known in this browser", known.includes(new URL(NEW).host));
check("…once, however many times it's been carried on to (or 20 sites would soon be about 5)", known.length === new Set(known).size, JSON.stringify(known));
await back(`${LOOKALIKE}/_cloudflare/done`);
check("a look-alike of it is asked about, with its own name picked out", await stayed() && await shown("#send")
  && (await page.$eval("#send-host mark", (m) => m.textContent).catch(() => "")) === "cat-examp1e");
await back(`${LOOKALIKE}/_cloudflare/checks-done`, { error: "access_denied" });
check("Cloudflare saying it wasn't allowed goes straight back, as there's nothing to hand over", await handedOver()
  && backAt?.href === `${LOOKALIKE}/_cloudflare/checks-done#error=access_denied`, backAt?.href);
await back(`${LOOKALIKE}/_cloudflare/done`);
check("…and doesn't make the site known", await stayed() && await shown("#send"));
await back(`${LOOKALIKE}/_cloudflare/checks-done`, { error: "Your site has been reported. Call 01234 567890" });
check("an error that isn't one of OAuth's own is passed on as one, never its words (a link could say anything)", await handedOver()
  && backAt?.href === `${LOOKALIKE}/_cloudflare/checks-done#error=server_error`, backAt?.href);

// --- the way back, with a return address that isn't an afterwrd site's -------------------------------------------------
const refused = async (name, state) => {
  await back(null, { code: "code-4" }, state);
  check(name, await stayed() && !(await shown("#send")) && (await words("#error")).length > 0, `${page.url()} ${await words("#error")}`);
};
await refused("a return address that isn't https is refused, and nothing handed over", stateFor(`http://${new URL(NEW).host}/_cloudflare/done`));
await refused("…as is one at a path that isn't a return path", stateFor(`${NEW}/_admin/update`));
await refused("…or a friend's old check link's way back (gone in 2.4)", stateFor(`${NEW}/_check/done`));
await refused("…or one with a query string", stateFor(`${NEW}/_cloudflare/done?next=/elsewhere`));
await refused("…or with a port", stateFor(`${NEW}:8443/_cloudflare/done`));
await refused("…or one that isn't on workers.dev", stateFor("https://afterwrd.example.com/_cloudflare/done"));
await refused("…or under a workers.dev address's own subdomain", stateFor("https://a.b.cat-example.workers.dev/_cloudflare/done"));
await refused("…or that isn't base64 at all", stateFor(null, "a"));
await refused("…or a state with nothing to say where", `${"r".repeat(32)}~`);

// --- a friend's invite, on to the visitor's own site (/invite/) ----------------------------------------------------------
{
  const invite = `https://ann.example.org/_connect/${"k7mq2xrp4t"}${"-".repeat(30)}`;
  const open = async (more = {}) => {
    backAt = null;
    await page.goto("about:blank"); // a new hash alone wouldn't load the page again
    await page.goto(`https://afterwrd.app/invite/#${new URLSearchParams({ invite, name: "Ann Example", ...more })}`)
      .catch((e) => { if (!/ERR_ABORTED|detached|destroyed/i.test(e.message)) throw e; });
  };
  const arrived = (site) => backAt?.origin === site && backAt.pathname === "/_admin/connections/new" && backAt.searchParams.get("link") === invite && backAt.searchParams.get("name") === "Ann Example";
  await open();
  check("an invite goes straight on to the site this browser last connected", await handedOver() && arrived(NEW), backAt?.href);
  await open({ choose: "1" });
  check("…or asks which, when that's wanted", await stayed() && await shown("#ask"));
  await page.type("#site", "not a site");
  await page.click("#ask button");
  check("something that isn't an address is said so", await stayed() && (await words("#error")).includes("doesn't look like"));
  await page.$eval("#site", (i) => { i.value = ""; });
  await page.type("#site", "dan-example");
  await Promise.all([handedOver(), page.click("#ask button")]);
  check("just a name is enough", arrived("https://afterwrd.dan-example.workers.dev"), backAt?.href);
  await open();
  check("…and it's remembered for the next", await handedOver() && arrived("https://afterwrd.dan-example.workers.dev"), backAt?.href);
  await back("https://afterwrd.dan-example.workers.dev/_cloudflare/done");
  check("…but isn't trusted with a Cloudflare answer for having been typed there", await stayed() && await shown("#send"));
  await open({ invite: "https://evil.example/_admin/export" });
  check("anything but an invite goes nowhere", await stayed() && !(await shown("#ask")) && (await words("#status")).includes("Open the invite again"));
  check("the server never sees the invite: it's all after the #", served.filter((p) => p.path === "/invite/").length === 4 && served.every((p) => !p.path.includes("_connect")));
}

check("afterwrd.app's Connect page comes from the installer's Worker, its script allowed only by the answer's nonce",
  served.length > 0 && served.every((p) => !["/connect/", "/invite/"].includes(p.path) || (p.status === 200 && /script-src 'nonce-[\w-]{24}'/.test(p.policy ?? ""))),
  JSON.stringify(served.slice(0, 2)));
check("no script errors", errors.length === 0, errors.join(" | "));
await finish(browser);
