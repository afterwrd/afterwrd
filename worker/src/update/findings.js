// What a check of a site can find, one row a kind (code, what the site checked is told, and when a result has it), and
// what's made of a result from that: the codes a friend's site is told (findingCodes) and the check's verdict
// (verdictOf). A new kind of finding is a row here, a field on CheckResult (types/afterwrd.d.ts) set by the check
// (checks.js), and, if the checker's own page says more than the check's own words (its `problems`), a line in
// views/checks.js resultHtml. Imports nothing: the checking site, the site checked and the tests all read it.

/**
 * @typedef {{ code: string, told: string, found: (r: CheckResult) => boolean }} Finding
 * `told`: the words the site checked shows for it (its own: a friend's site sends only the code, so it can't put text
 * of its choosing on Home). In the order a friend's site lists them (Home shows the first).
 */

// The problems in words that another row already stands for: the rest are "setup".
const accounted = (r) => (r.files ?? []).length + [r.servingMismatch || r.servingUnconfirmed, r.unsigned, r.tieFailed].filter(Boolean).length;

/** @type {Finding[]} */
export const FINDINGS = [
  { code: "missing", told: "The Cloudflare account it was given has no Worker for your site.", found: (r) => r.problem === "missing" },
  { code: "several", told: "More than one Cloudflare account it was given has a Worker for your site.", found: (r) => r.problem === "several" },
  { code: "unreadable", told: "Cloudflare wouldn't hand over your site's code.", found: (r) => r.problem === "unreadable" },
  { code: "code", told: "Your site's code isn't the published afterwrd release it says it is.", found: (r) => r.code === "different" },
  { code: "serving", told: "The code serving your site's visitors isn't the signed afterwrd release.",
    found: (r) => Boolean(r.servingMismatch || r.servingUnconfirmed) },
  { code: "unsigned", told: "Your site says it's a release that isn't signed with afterwrd's own key.", found: (r) => Boolean(r.unsigned) },
  { code: "account", told: "The Cloudflare account it was given isn't the one at your site's address.", found: (r) => Boolean(r.tieFailed) },
  { code: "upload", told: "Since the last check, something other than a signed afterwrd release was uploaded or made live as your site's code.",
    found: (r) => (r.versions?.unknown ?? []).length > 0 },
  { code: "too-many", told: "There were too many uploads to your site's code since the last check to look at them all.",
    found: (r) => Boolean(r.versions?.more) },
  { code: "unread", told: "Twice running, Cloudflare didn't hand over another Worker in your Cloudflare account, so it couldn't make sure that Worker isn't connected to your site's database.",
    found: (r) => Boolean(r.unreadAgain) },
  // (With code "different", `files` are the files that differ, so this is found too, as it always has been: see
  // plan.md's Noticed.)
  { code: "files", told: "Cloudflare hands out some of your site's files without its code checking them first.", found: (r) => (r.files ?? []).length > 0 },
  { code: "setup", told: "Your site isn't set up the way afterwrd sets it up (what it's connected to, or where its requests and logs go).",
    found: (r) => (r.problems ?? []).length > accounted(r) },
];

/** The words the site checked shows for each code. @type {Record<string, string>} */
export const TOLD = Object.fromEntries(FINDINGS.map((f) => [f.code, f.told]));

/**
 * What a check found, as codes, for the site checked: never none, as it's only told when something needs a look (a
 * release that couldn't be compared, say, is "code").
 * @param {CheckResult} r @returns {string[]}
 */
export function findingCodes(r) {
  const codes = FINDINGS.filter((f) => f.found(r)).map((f) => f.code);
  return codes.length ? codes : ["code"];
}

/**
 * "all good", "needs a look" (any finding; a token for an account without the site's Worker counts: it's not what was
 * asked), or "not finished": nothing wrong, but more uploads since the last check than one looks at, and the next
 * carries on from how far this one got (`upTo`); or another Worker in the account couldn't be read, and the next looks
 * again (twice running is a finding: unreadAgain).
 * @param {CheckResult} r
 */
export function verdictOf(r) {
  const versions = r.versions ?? {};
  const fine = r.code === "matches" && r.versions && !FINDINGS.some((f) => f.code !== "too-many" && f.found(r));
  return !fine ? "needs a look" : versions.more && !versions.upTo ? "needs a look"
    : versions.more || r.unread?.length ? "not finished" : "all good";
}
