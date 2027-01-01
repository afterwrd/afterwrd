// People, as the suites start them: an owner with a new site, two people becoming friends, the diary, the composer.
import { setUpSigning } from "./signing.mjs";

/** The setup code run.sh gives every test site (SETUP_CODE). */
export const SETUP_CODE = "local-test-setup-code";

/**
 * Someone with their own new site at `site`, in a browser of their own: its first passkey made on a virtual
 * authenticator (as a phone's would be), their name given, and (unless `signing` is false) this browser allowed to sign
 * for them. Script errors, pages the site's policy blocked and the browser's own dialogs are noted in `errors`. `confirm`:
 * afterwrd's "Are you sure?" (ui/confirm.js) is answered yes, as a person would. `timezone`: where the browser is.
 * @param {import("puppeteer-core").Browser} browser @param {string[]} errors @param {string} site @param {string} name
 * @param {{ signing?: boolean, confirm?: boolean, timezone?: string | null }} [options]
 */
export async function newOwner(browser, errors, site, name, { signing = true, confirm = true, timezone = null } = {}) {
  const context = await browser.createBrowserContext();
  const page = await context.newPage();
  if (timezone) await page.emulateTimezone(timezone);
  page.on("pageerror", (e) => errors.push(`${site}: ${e.message}`));
  page.on("console", (m) => { if (/Content Security Policy|'integrity'/.test(m.text())) errors.push(`${site}: ${m.text()}`); }); // blocked by the page's policy
  page.on("dialog", (d) => { errors.push(`a browser dialog: ${d.message()}`); d.dismiss(); });
  if (confirm) {
    await page.evaluateOnNewDocument(() => new MutationObserver(() => document.querySelector("dialog.ask[open] .chip.danger")?.click())
      .observe(document, { childList: true, subtree: true }));
  }
  const cdp = await page.createCDPSession();
  await cdp.send("WebAuthn.enable");
  // With PRF, as phones' passkeys have: a secret of the passkey's own, which locks the diary (static/diary.js).
  const { authenticatorId } = await cdp.send("WebAuthn.addVirtualAuthenticator", { options: { protocol: "ctap2", transport: "internal",
    hasResidentKey: true, hasUserVerification: true, isUserVerified: true, automaticPresenceSimulation: true, hasPrf: true } });
  // Kept with the page, for a test that takes this person's passkeys to another browser (upgrade.mjs).
  /** @type {any} */ (page).authenticator = { cdp, authenticatorId };
  await page.goto(`${site}/_auth/setup?code=${SETUP_CODE}`);
  await page.type("#name", name);
  await Promise.all([page.waitForNavigation(), page.click("#go")]);
  // On a release before 3.3.1 (upgrade.mjs), the passkey is made on a page of its own.
  if (new URL(page.url()).pathname.startsWith("/_auth/device/")) await Promise.all([page.waitForNavigation(), page.click("#go")]);
  // Their recovery code, as shown them once, kept with the page for a test that needs it (the diary).
  if (signing) /** @type {any} */ (page).recoveryCode = await setUpSigning(page);
  return page;
}

/**
 * The link of a new invite, made on Add a friend, where `page` already is. On a release before 3.3 (upgrade.mjs), a
 * friend link, shown in a box of its own.
 * @param {import("puppeteer-core").Page} page
 */
export async function makeInvite(page) {
  await page.click("#make");
  await page.waitForSelector("#invite:not([hidden]), #link:not([hidden])");
  return (await page.$eval("#invite-message, #link-url", (t) => /** @type {HTMLTextAreaElement} */ (t).value)).split(" ").at(-1);
}

/**
 * Two people become friends the way people do: `inviter` makes an invite on their site, and `friend` pastes it on theirs
 * and presses Be friends. Then `inviter` opens Home, so each site has heard from the other (and before 3.3, approves).
 * @param {import("puppeteer-core").Page} inviter @param {string} site @param {import("puppeteer-core").Page} friend @param {string} friendSite
 */
export async function befriend(inviter, site, friend, friendSite) {
  await inviter.goto(`${site}/_admin/connections`);
  const link = await makeInvite(inviter);
  await friend.goto(`${friendSite}/_admin/connections`);
  await friend.type("#paste input[name=link]", link);
  await Promise.all([friend.waitForNavigation(), friend.click("#paste button:not([type=button])")]);
  await Promise.all([friend.waitForNavigation({ timeout: 30_000 }), friend.click("#go")]);
  await inviter.goto(`${site}/`);
  const approve = await inviter.$('.notice.asking button[formaction*="/approve"]');
  if (approve) await Promise.all([inviter.waitForNavigation(), approve.click()]);
}

/** The diary's Lock button showing, so it's open. Before 3.3.2 the button itself wasn't hidden, only the box around it. */
const DIARY_OPEN = "#lock-go:not([hidden]):not(#diary-open[hidden] *)";

/**
 * Opens `page`'s owner's diary (static/diary.js), which a new site has from its setup. On a release before 3.3.2
 * (upgrade.mjs), sets it up with the recovery code they were shown.
 */
export async function setUpDiary(page, site) {
  await page.goto(`${site}/diary`);
  await page.waitForSelector(`#diary-setup:not([hidden]), ${DIARY_OPEN}`, { timeout: 15_000 });
  if (await page.$(DIARY_OPEN)) return;
  await page.type("#setup-code", /** @type {any} */ (page).recoveryCode);
  await page.click("#setup-go");
  await page.waitForSelector(DIARY_OPEN, { timeout: 20_000 }).catch(async () => {
    throw new Error(`The diary wasn't set up: ${await page.$eval("#diary-error", (e) => e.textContent).catch(() => "?")} (code ${/** @type {any} */ (page).recoveryCode})`);
  });
}

/** Chooses who a post is for in the owner's composer (views/parts.js audienceMenu): friends, me, list:<id> or pick. */
export async function chooseAudience(page, value) {
  await page.click("#composer .audience-menu summary");
  await page.waitForSelector("#composer .audience-menu[open] .menu", { timeout: 3000 });
  await page.click(`#composer .audience-menu button[data-value="${value}"]`);
}

/** Opens the composer's labels (hidden until "Label" is pressed), if they aren't open already. */
export async function openLabels(page) {
  if (await page.$("#composer .add-labels:not([hidden])")) await page.click("#composer .add-labels");
}
