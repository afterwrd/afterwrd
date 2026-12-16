# Security and install plan

> *A record of why the design is as it is, not a specification. `PROTOCOL.md` is the specification; where this differs from it or from the code, those win.*

Worked out in conversation on 6–7 November 2026, after 0.22.0. Nothing here is built yet unless it says so. Work
through it in order; each section says why, so decisions can be revisited without starting again.

Guiding aims, from that conversation:

- People should be able to install afterwrd entirely on a phone.
- No single central point should be able to compromise everyone. Where something central is unavoidable, a second,
  independent check should be needed too ("two keys").
- Keep it calm: security notices only when they matter, never nags.

## 0. README correction (released in 0.23.0)

- README correction: friends see what you've written on afterwrd **plus any parts of your Facebook download you
  chose to publish when importing**. The README used to say an imported archive is never shared, which was wrong
  (see `postShared` / `photoShared` in `worker/src/posts/share.js`).

## 1. A small security release (released as 0.23.0, 7 Nov 2026)

All ten are in the working tree, with end-to-end checks. Notes on how they turned out:

- 1.2 uses `actions/attest` (v4.2.2, pinned), which `attest-build-provenance` now just wraps. Records start with the
  first release after 0.22.0.
- 1.4: a clean clone built with `npm ci --ignore-scripts` gave the same manifest as with scripts (and as the
  published v0.22.0, `9658a3e5…`).
- 1.6: `afterwrd.securityFix` in `worker/package.json` names the newest release that fixed a security problem; set it
  to the version being released when it fixes one, and leave it otherwise. It goes into the manifest as
  `security_fix`; sites older than it say so on Home and the Update page. Not set yet (nothing so far fixes a known
  problem).
- 1.8: shown on Home for 14 days on every device except the new one, listing each new device's date. "That was
  me" only works from a device whose own passkey isn't new (a review found an intruder could add a second passkey
  and confirm from the first; fixed and tested). The first passkey (setup) never shows.
- Review, 7 Nov: it also suggested moving the attest step into a separate job so `npm ci` never runs with
  `id-token: write`. Not done: a rogue build dependency already controls the files that get published and signed;
  the separate job would only stop it signing other files. The rebuild check (1.3) is the defence there.
- 1.10: deleted with the fresh token just before the new version is deployed. Pre-0.20 sites run their old update
  code for the update that brings them this, so theirs goes at the update after (or with Forget, still offered).

1. **Advise a Cloudflare account just for afterwrd** if someone already uses Cloudflare for other things. The
   permission afterwrd asks for (`workers-scripts.admin d1.write account-settings.read`, one hour) covers every
   Worker and D1 database in the account; in an afterwrd-only account that's just afterwrd. Add back to the README
   install steps and afterwrd.app.
2. **Signed build records.** Add GitHub's build provenance attestation (`actions/attest-build-provenance`) to
   `.github/workflows/release.yml` for the release files. Proves they were built by the workflow from the tagged
   commit, and records them in Sigstore's public transparency log (Rekor), which also covers the "tamper-evident
   public log" idea (no blockchain needed).
3. **"Check it yourself"** in `SECURITY.md` and the how-it-works page: how to rebuild a release from its tag and
   compare the manifest fingerprint (builds are reproducible: a local rebuild of v0.22.0 matched the published
   manifest, `9658a3e5…`), and what the Cloudflare permission does and doesn't cover, in plain words.
4. **`npm ci --ignore-scripts` in the release Action.** Install scripts are the usual way rogue npm packages attack;
   check the release still builds (esbuild's binary, wrangler).
5. **`connect-src 'self'`** added to the Content-Security-Policy in `worker/src/index.js`, so a rogue browser
   library (e.g. zip.js reading a Facebook download) can't send data elsewhere with fetch. Doesn't stop every leak
   (image addresses, navigation) and doesn't constrain the server's own code. Run the full test suite.
6. **Mark security releases.** A flag in the release (e.g. in the commit message or manifest) that makes each
   site show its owner a clear notice on Home: "This update fixes a security problem." Owner only; no push.
7. **Point people at GitHub's releases feed / Watch → Releases** in `SECURITY.md` and the how-it-works page.
8. **New-device notice on Home** when a passkey is added: "A new device was added on 7 Nov. Not you? Remove it."
   An intruder's best move is adding their own passkey to stay in after a fix; this makes it visible.
9. **Require user verification up front:** `userVerification: "required"` in the passkey options in
   `worker/src/owner/auth.js` (the server check already requires it via the library's default; this makes it explicit).
10. **Delete the old `UPDATE_TOKEN` secret automatically during an update** (pre-0.20 sites that ticked Remember
    still keep a long-lived, powerful token; 0.20+ only uses it to delete itself via Forget). The update already
    has a fresh token to do this with.

## 2. Ste's own jobs (done 7 Nov 2026)

- Two-factor sign-in on GitHub and Cloudflare (matters more once there's a central installer).
- Tag protection on the repo, so only you can make release tags.
- Turn on Dependabot alerts (alerts only).
- A passphrase on the SSH key used for releases.
- Update npm packages rarely and on purpose: versions a couple of weeks old, read the lockfile diff.
- Update the GitHub About box (description, website https://afterwrd.app). Done 7 Nov; topics left off on purpose (low profile for now).
- Ask the friend whose update hit a GitHub 504 to press Update again.

## 3. Real-install test (do before designing further)

Findings so far (7 Nov 2026, Ste installing 0.23.0 on his phone into a spare account):

- On a phone, Cloudflare's Deploy page hides the **Visit** button after Deploy: it's in the **⋯** (three dots) menu
  at the top. Until the phone installer exists, afterwrd.app step 3 should say this for phones. (Done in the
  working tree, for the next release.)
- **Bug:** the first install failed with Error 1101, "D1_ERROR: table users already exists": the installer's
  `findOrCreateDatabase` (src/update/deploy.js) reused a database of the same name left by a pre-0.17 test install, whose
  migrations bookkeeping didn't know 0001_schema.sql. A leftover database from 0.17+ would instead be silently taken
  over (old owner, setup link refused). After deleting the Worker and old database, the reinstall worked. Proposed
  fix: reuse a same-named database only if it's empty (a retried install); otherwise stop and say so (choose
  another address, or delete it in Cloudflare yourself). Never delete it automatically.
  **Fixed (unreleased):** findOrCreateDatabase reuses only an empty database (sqlite_master has no tables bar
  Cloudflare's own); the installer's first step refuses a name whose database has things in it, before uploading.
- **Dashboard links** contain the account id (`dash.cloudflare.com/<account>/workers-and-pages`, `…/workers/d1`,
  `…/audit-log`); Connected applications is `dash.cloudflare.com/profile/access-management/authorization`. Untested
  yet: the `?to=/:account/…` forms (for links that work for anyone), and opening them on a phone.
- **A read-only token** (Workers Scripts Read + Account Settings Read) downloads the deployed code
  (`GET /accounts/<a>/workers/scripts/<name>`, multipart): all five modules matched 0.23.0 byte for byte. Static
  site files aren't in it (stored separately), nor are secrets. The same token gets 401 listing D1 databases.
- **The etag is the same for every install of a release**: `78b51307d4bcea2d…` for 0.23.0 on a fresh install (spare
  account), Ste's main site (updated, not installed) and his group Worker (group mode, other secrets and bindings,
  another account). So it depends only on the code modules, not account, name, bindings or secrets. It isn't the
  SHA-256 of any single module (algorithm undocumented), so each release would publish the etag seen on a real
  install. Listing Workers (which shows the etag) needs only Workers Metadata Read-Only per Cloudflare's docs. It
  doesn't cover static site files. The main site's downloaded code also matched 0.23.0 byte for byte.
- **Audit log v1** (`/audit_logs`): short, one line per change (script_create, script_deploy, script_on_subdomain,
  script_update with version_id, script_delete, patch_settings), actor "user" only. No D1 or asset-upload entries,
  nothing saying an app did it.
- **Audit log v2** (`/logs/audit`): everything, including page views (353 entries in an hour of dashboard use; skip
  `view`). Install actions carry `actor.context: "oauth"`, but **no app name or client id**, so a check can say "made
  through an app you allowed", not "made by afterwrd". An install's trail: Create Worker Assets Upload Session →
  3 × Upload Worker Assets (context empty) → Create D1 Database → Upload Worker → Update Worker Script Subdomain →
  Delete Worker (the installer). v2 doesn't record the Deploy page making the installer (v1 does), and neither log
  records pressing Allow. Both need only Account Settings Read.
- **Revoking does NOT end a live token.** Ste connected (Groups → Start a group → Connect → Allow), revoked afterwrd
  under Connected applications, then started the group: it worked. Revoke only stops new tokens; a token already
  issued lasts its hour. So the installer "handing the token back" can't be relied on as a Cloudflare-side
  guarantee; the one-hour expiry is the real limit. (Worth checking whether the OAuth revoke endpoint behaves
  differently from the dashboard's button.)
- **afterwrd's OAuth client can offer read-only scopes**: the client settings list Workers → Admin, Edit, **Content
  Read**, **Metadata Read** (plus Account Settings). So "Check my site" can ask for Content Read (download code) or
  just Metadata Read (etag), plus Account Settings Read (audit log). Note: the client has Workers Edit ticked as well
  as Admin; harmless (only Admin is requested), could be unticked.
- Small UX finding: Ste couldn't find how to delete a group. It's at the bottom of the group's Members page; too hidden. **Fixed (unreleased):** the owner's tab reads "Members & settings", with links at the top to edit or delete.
- **Direct links work on a phone**, in the right account: `https://dash.cloudflare.com/?to=/:account/workers-and-pages`,
  `…?to=/:account/workers/d1`, `…?to=/:account/audit-log`, and `https://dash.cloudflare.com/profile/access-management/authorization`.

What this means for section 4 (test finished 7 Nov 2026):

- **The installer's borrowed token can't be cut short.** Revoke doesn't end it, so a tampered central installer
  would hold each token for its full hour, not "about a minute". The two-key checks matter more, not less.
- **"Check my site" should ask for Content Read, not rely on the etag.** The etag is the same for every install, but
  it can't be worked out from a rebuild (algorithm undocumented), so comparing etags means trusting whoever
  published the expected one. Downloading the code (Content Read) lets a friend compare against their own rebuild,
  as section 4 intends. The etag stays useful as a quick everyday check.
- **Open question: static site files.** Neither the code download nor the etag covers them, and they include the
  scripts the owner's browser runs. Find out whether the API can list a Worker's assets with their hashes before
  designing the check.
- **"Check your install"** can list the v2 audit-log trail above and link straight to the right pages, phone included.
  It can only say "through an app you allowed", since entries don't name the app.

Install the same release into a spare Cloudflare account (and compare with an existing one) to find out:

- **Audit log** (Manage account → Audit logs; all plans, 18 months, records API actions): exactly what an install
  records, what each entry is called, and whether it names the afterwrd app. Cloudflare's docs don't list Workers
  actions.
- **Direct links** into the dashboard (Workers & Pages, D1, audit log, Connected applications) open the right page
  in the right account, and work on a phone.
- **Read-only permission:** whether the afterwrd OAuth client can ask for read-only Workers access, and whether that
  allows downloading a Worker's code (`GET …/workers/scripts/<name>/content`) and reading the audit log
  (`account-settings.read` should).
- **Etag:** the API's per-Worker etag ("hash of script content", algorithm undocumented). Is it the same for every
  install of a release? If so, each release can publish its expected etag. Does it cover all modules? Do bindings or
  secrets change it? Site files (static assets) are separate either way.
- **Revoking:** Profile → Access Management → Connected applications → Revoke (added April 2026). Check it ends a
  live token at once.

## 4. Bigger design (after the test)

**Order (proposed 7 Nov 2026, after the test):** each step makes the next safer.

1. **Static files checked by the code.** Every static file request already goes through the Worker
   (`run_worker_first: true`, `serveStatic` in src/index.js). The build records each file's SHA-256 in a code
   module; `serveStatic` hashes what ASSETS returns and refuses a mismatch. Then a code check covers the whole site,
   which answers the test's open question about static files without needing an assets API. (Mind: dev mode, where
   files change without a build; the free plan's CPU limit on hashing the largest file; keep the build reproducible.)
2. **"Check your install" page** (static, on afterwrd.app): the direct links and the expected audit-log trail.
3. **"Check my site" by a friend's site**, the second key: Content Read + Account Settings Read, compared with the
   friend's own rebuild. Before the installer, because it's what makes a central installer acceptable.
4. **Phone installer** on afterwrd.app: the new central risk (a whole hour per token, since Revoke can't cut it short).
5. **Friend-vouched updates**, building on 3. **Deferred (7 Nov, Ste):** he accepts the risk of a GitHub takeover
   for now and will come back to it. Until then, the rebuild check (SECURITY.md) is the only defence against it.

Progress: **1 built** (src/base/static.js, scripts/asset-hashes.mjs run by wrangler's build.command into the git-ignored
worker/generated/; release.mjs refuses a build whose hashes don't match public/; ETag = the file's hash, 304
without re-reading; tamper tests in forged.mjs; full suite passed 7 Nov). **2 built** (installer/check.html →
afterwrd.app/check/, linked from the install page and How it works; worker/scripts/check-site.mjs; SECURITY.md).
Neither released yet.

**3 built** (7 Nov, unreleased): src/update/checks.js, migration 0005_site_checks, relay scope by return path
(`/_check/done` → `workers-scripts.content_read account-settings.read`, the scope ids from GET /client/v4/oauth/scopes),
Friends page "Make a check link" / "Check their site", test/e2e/checks.mjs with stand-ins. Ste ticked Content Read on
the OAuth client. Known limit: the account's workers.dev name needs Workers Scripts Read, which the client isn't offered,
so the check can't confirm the Worker it read is the one answering at that address; it names the Worker and the end of
the account id instead, and the person chose the account on Cloudflare's own page.

Review of steps 1–3 (7 Nov): no token leaks, CSRF gaps or XSS. Fixed from it: the check now also reads the Worker's
setup (script-settings: tail consumers, Logpush, log destinations; deployments: one version at 100%; that version's
bindings must be exactly afterwrd's, no plain-text settings, release compatibility settings) and asks the site for each
static file without signing in (a genuine site redirects; Cloudflare handing the file out directly means
run_worker_first was turned off); test stand-ins (OAUTH_TOKEN_URL etc.) only honoured on localhost; audit log read
newest first, a page per request driven from the friend's browser (token waits in their HttpOnly cookie, Path=/_check,
10 min), "all good" needs the whole log read; OAuth actions on Workers count as afterwrd's only for the site, its groups
(`<site>-…`) and the installer; other resources' names aren't kept; out-of-date (before a security fix) needs a look;
a failed step leaves the link usable; the relay says plainly what full access allows. Not doable with read-only
access: the assets config itself (hence the probe), and the account's workers.dev name.

Released in **0.24.0** (7 Nov). **Real check done 7 Nov, 21:14 UTC**: Ste's main site checked the spare-account test
site (both 0.24.0): code matched, setup clean (bindings, settings, deployments, static-file probe all as expected
against real Cloudflare), audit log read in full (17 changes, all afterwrd's), verdict all good. Ste found it hard to
tell who checked what, so results now open with "Site checked: … / Checked by: …" (unreleased). Then, at Ste's request, **asking for a check** (unreleased): "Ask a friend to check my
site" on Friends only writes a message to send by the person's usual means; the friend pastes it (or an address)
into "A friend's site" and makes a link fixed to that site (migration 0006 site_fixed). The request deliberately goes
outside afterwrd (the airgap): a tampered site in the loop could fake the whole check. Nudges after an update and on
afterwrd.app (install page, /check/). (Released in 0.25.0. Then, at Ste's request: "Ask a friend to check my site" moved to the
Update page, always shown; "Check their site" removed from friends' cards, since the person being checked asks.)

**Step 3 design:** the check runs on the *checker's* site, so the checked site never handles the token
(a tampered site could otherwise hand over a token for a clean decoy). The checker's owner makes a one-time check link
(like an invite; with a new friend, it comes with the invite: "install, then I'll check it before you start"). The
person opens it; the checker's site starts Connect with a read-only scope set (Content Read + Account Settings Read;
the relay must accept a named scope set, not free text), keeps the PKCE secret, swaps the code itself, finds the
Worker whose address is the person's site (workers.dev subdomain via account settings), downloads its code and
compares with the release (later: with vouched fingerprints, step 5), reads the audit log for anything unexpected
(OAuth actions outside the expected trail), shows the result on that page and on the checker's site, and drops the
token. "Check again" from a friend's page after updates. Needs: Content Read ticked on the OAuth client; the exact
scope names (GET /client/v4/oauth/scopes with any token).

### Phone-friendly installer on afterwrd.app

- The hard part on phones is Cloudflare's Deploy page (a code editor). Browsers can't call Cloudflare's API (no
  CORS), so a small installer Worker run by Ste borrows the token for about a minute: sign up to Cloudflare → choose
  a name on afterwrd.app → Allow → installs → passkey on the new site.
- The installer keeps nothing, and hands the token back to Cloudflare when done (revoke).
- In a fresh account the borrowed token can only touch the site being made, which people already trust the code to
  run. The new risk is central: if Ste's Cloudflare or GitHub were taken over, tokens could be collected from
  everyone installing at the time. Hence section 1 and the two-key checks below.

**Design (proposed 7 Nov, after steps 1–3 shipped):**

- **Where:** a Worker in Ste's Cloudflare account at `install.afterwrd.app` (custom domain; afterwrd.app's DNS is
  already on Cloudflare). Registered on the OAuth client as a second redirect address, so Cloudflare returns straight
  to it: no relay, and the relay keeps its workers.dev-only rule.
- **Flow on a phone:** afterwrd.app → "Make a free Cloudflare account" (stay signed in) → "Install" → install.afterwrd.app
  asks for the site's name → Connect → Cloudflare's Allow → steps run with progress → "Ready" → the new site's setup
  page → passkey. No Deploy page, no code editor.
- **The token:** PKCE secret and token held in HttpOnly cookies on install.afterwrd.app in the person's own browser,
  one step per request (as the current installer); nothing stored on the server, no logs, tails or observability on
  the Worker. Revoke can't cut the hour short (test), so the hour is the real limit.
- **What it installs:** the latest release, every file checked against its manifest, as today. It rarely changes,
  so Ste deploys it by hand with wrangler when it does: no Cloudflare credential goes into GitHub.
- **workers.dev name:** read it (GET /workers/subdomain); a brand-new account may have none, so ask for one and set it
  (PUT). Untested: needs a brand-new Cloudflare account.
- **The two keys:** "Check your install" and a friend's check catch a tampered install. Gap found while designing:
  someone holding a borrowed token could wait until after a check, within the hour, then tamper. So a check that runs
  less than an hour after the Worker was last changed says so and asks for another check after that time.
- **Kept:** the Deploy-page installer, under "Prefer not to use afterwrd.app's installer?", for anyone who'd rather
  not trust it.
- **Built 7 Nov (unreleased, not yet deployed):** worker/central/ (index.js, wrangler.jsonc: custom domain
  install.afterwrd.app, no bindings, observability and logpush off, workers_dev off); shared pieces from src/
  (pkce, exchangeCode with its own redirect address, deploy.js with useApiBase for tests); test/e2e/central.mjs (18
  checks with stand-ins; wrangler dev needs --infer-origin-from-routes=false). Friend checks now say "check again
  later" when the site changed less than an hour before. afterwrd.app's Install button points at install.afterwrd.app,
  with the Deploy page folded under "Prefer not to use afterwrd's installer?" (#by-hand): release that only once the
  installer is deployed and tested with a brand-new account.
- **Deployed and tested 7 Nov:** Ste added https://install.afterwrd.app/done to the OAuth client, deleted the old
  "afterwrd test" client, deployed central/, cleared the spare account (and removed its workers.dev name with the API's
  DELETE …/workers/subdomain: Cloudflare says a new account gets one automatically on first opening Workers & Pages, so
  phone installs really do need the naming step) and installed on his phone: it all worked. Bug found on the way: the
  return from Cloudflare counts as cross-site, so a redirect to /?go=1 didn't carry the SameSite=Strict token cookie;
  /done now serves a page that moves on itself (the test now returns from a stand-in Cloudflare page too). Friend
  checks count OAuth changes to workers/subdomain as afterwrd's.
- **Released in 0.27.0 (7 Nov):** afterwrd.app's Install button points at install.afterwrd.app; docs updated for
  both installers. The installer itself is redeployed by hand only when central/ or what it imports changes.
- **Security sweep (7 Nov, after 0.27.0):** no token theft, forced install or XSS found in install.afterwrd.app. Fixed:
  friend checks flag a workers.dev rename after install (it could move a site to a copy at the same address) and any
  other Worker bound to the site's D1 (a backdoor named like a group passed before); the installer treats only a 404 as
  "no workers.dev name" (a hiccup could have renamed an existing one), database check fails closed, page errors are
  fixed words (no free text from links), only the latest release installs; failed GitHub checks recorded. Open:
  whether D1 queries appear in the audit log (noted as a limit on How it works); optional for Ste: a Cloudflare rate
  limiting rule on install.afterwrd.app/step/* and /connect, and GitHub's immutable releases.
- **Mislabelled check found (7 Nov, after 0.28.0):** Ste's first test (21:14) appeared under Keri's address: the
  link came from 0.24.0's "Check their site" on her card (fixed to her address), he allowed his spare account, and the
  check found a Worker called "afterwrd" there and reported it under her name. Fix (released in 0.29.0): every install/update
  adds a version_metadata binding (VERSION); sites answer GET /_version with its id; checks compare it with the
  version Cloudflare says is serving, and report "isn't the Worker that was checked" if they differ or the site
  doesn't answer (strict, by Ste's choice: only three sites, all updating). Closes the known limit about the account's
  workers.dev name for honest mix-ups (a hostile copy could still repeat the id).
- **Ste's jobs before building:** add `https://install.afterwrd.app/done` (or similar) as a redirect address on the
  OAuth client; confirm a custom domain is fine; a brand-new Cloudflare account (new email) for the end-to-end test.

### "Check your install" page

A plain page on afterwrd.app that never touches the account: links to Cloudflare's own pages and exactly what
should be there (the audit-log entries by "afterwrd" at install time, one Worker, one database, no cron triggers,
then Revoke), plus what to do if something's wrong. Optional section for technical people: standard commands (curl
and a fingerprint check) to download the deployed code with a read-only token and compare it with the release.

### "Check my site" by a friend's site (the second key)

- A site can't vouch for itself (tampered code would just answer from a copy of the real code), so the evidence
  must come from Cloudflare. The person allows **read-only** access; the token goes to a friend's site they trust;
  that site downloads their deployed code from Cloudflare, compares it with the release, and reads the audit log
  for anything unexpected. Both see the result.
- The friend compares against fingerprints **from their own rebuild**, not GitHub's, or a GitHub takeover passes.
- Do it **before the new site is used** (nothing in it yet). The prompt comes from the friend's invite, not the
  installer: "install at afterwrd.app, then come back here and I'll check it before you start."
- Re-check after updates.

### Friend-vouched updates

- A friend's site sends "I've checked release X, fingerprint H" over the existing friend link; the Update page only
  offers releases vouched for by people the owner picked ("Checked by Bob"), still downloading from GitHub and
  refusing a mismatched fingerprint. A release then needs both GitHub and a friend's check.
- Each circle's root is someone who rebuilds and checks by hand (their own site can do the rebuild check). Circles
  without one keep today's behaviour.
- Lets a circle follow a fork instead of stemill/afterwrd if it wants.

### Friending and onboarding (released in 0.30.0, 8 Nov; installer redeployed the same day)

Agreed with Ste after weighing options (afterwrd.app remembering "your site" dropped: it would have put afterwrd.app in
every friendship and could have collected who invited whom; friends' sites as installers rejected again: each inviting
site would hold newcomers' full access, the inviter is usually the checker, and "verified" is only a snapshot):
- One kind of friend link (30 days, works once), sent inside a ready-written message; it points at the inviter's own site.
- That page welcomes both kinds of friend: with a site, give its address (or paste the link into Add a friend);
  without, "Set up your own afterwrd" goes to install.afterwrd.app carrying the link (and the invited name) after the
  #, so no server sees it. The installer suggests a workers.dev name from it and hands the link to the new site's setup
  page the same way; after the passkey the new site opens "Add … as a friend?".
- Requests show on Home with Approve / Decline (one tap); approval stays required (it's what makes forwarded links harmless).
- "Add a friend" everywhere; hint about links opened inside apps (passkeys often fail there).
- Installer changed: needs Ste's hand redeploy with the release.
- **Fewer installer pages (8 Nov, after a tester's feedback; unreleased):** afterwrd.app's Install goes straight to
  install.afterwrd.app/connect (Sec-Fetch-Site same-site allowed), skipping a page that repeated the front page; no
  site-name box (always "afterwrd", asked only if taken in the account); the workers.dev name is asked as "Your
  address" with the whole address shown; "Your site is ready" moves straight on to the passkey, and the advice to get
  it checked moved to the new site's Home for its first week; a friend's invitation is kept in the installer's
  localStorage for a day (survives going off to sign up to Cloudflare); Cloudflare's confirmation email mentioned.
  Plus afterwrd.app/compared/ ("How afterwrd is different from Facebook", public-record facts only, sourced).

### Kept in mind

- **A record of who checked your site** (Ste, 7 Nov: later). Private, on the checked site: who checked it, when, on
  which version, the result; shown on the Update page ("Last checked by Ann on 7 Nov, on 0.24.0: all good. You've
  updated since, so worth asking again"). Sent by the checker's site over the friend link (so the checked site can't
  invent one); checks made before it's built could be sent across once both sites update. A public trust *chain* was
  decided against for now: each check stands alone against GitHub's release, a chain would reveal who knows whom, and
  "verified by" badges go stale. Revisit with step 5 (vouched updates), where trust does flow through people.

- A switch list read from GitHub ("versions below X: turn off adding devices") so unpatched sites can turn off a
  vulnerable feature without stored credentials. Gives the GitHub account a small remote "off" switch; weigh that.

### Known remaining central point

The OAuth relay (`afterwrd.app/connect/`, `worker/installer/connect.html`) exists because Cloudflare only returns
to the app's registered address and workers.dev can't be registered. It can't use a code meant for someone else's
site (that site holds the PKCE secret), but a tampered relay could swap in its own challenge before sending someone
to Cloudflare and collect their token. Only matters at the moment of connecting. Ways round it today: pasting a
token by hand, or registering your own OAuth client.

## 5. Decided against (and why)

- ~~**Automatic updates:** need a stored long-lived token, and remove the human pause that stops a bad release (or a
  hijacked GitHub account) reaching every site within hours.~~ **Reopened 10 Nov 2026 (Ste):** updates and checks
  are too much effort for most people. See section 6 for how both objections are answered.
- **A second sign-in factor on top of passkeys:** passkeys are already two factors; an extra one adds friction and
  lockouts for everyone to guard against a library bug. The new-device notice (1.8) gives most of the benefit.
- **Passing friends' photos through your own site** (to hide your IP and viewing times from a friend's site):
  affordable within the free plan, but a small gain against friends you chose; more code that could go wrong.
- **Friends' sites installing for each other:** one hacked site would install tampered sites down its invite chain
  and also be the one checking them. Central install + independent friend check keeps two keys.
- **Replacing the passkey library with our own code:** certificate and signature parsing is easy to get subtly
  wrong; @simplewebauthn/server is the standard and well maintained. (Its one known advisory, Low, concerned
  attestation, which afterwrd doesn't use: `attestationType: "none"`. The serious real-world bugs are apps taking the
  challenge from the client; afterwrd's comes from a signed, single-use cookie.)
- **A blockchain:** the useful part, a public append-only log, comes free with Sigstore (1.2); a ledger of vouches
  would leak people's social graph; wallets and fees, and the label would put off both ordinary users and the
  fediverse community.

## 6. Automatic updates, checked by friends (planned 10 Nov 2026)

Why: updating (Update → Connect → Allow) and getting checked (ask a friend, they make a link, you open it, Connect,
Allow) are too much effort for most people, so most sites will drift out of date and never be checked. Aim: both
happen with nobody doing anything, without giving up the two keys.

### The design

1. **Two background grants, kept as OAuth refresh tokens** (rewritten 10 Nov after the tests below; the first idea, a
   token the site makes for itself, needs API Tokens Write, which turns out to be the whole account). At the end of
   install, two more Allow pages from the same afterwrd client, each with "Background Access" (`offline_access`):
   - **update grant**: `offline_access workers-scripts.edit`. Enough to stage and deploy a version (tested), nothing
     else: no Admin, no D1, no account settings, no token-making.
   - **check grant**: `offline_access workers-scripts.content_read account-settings.read`. Read-only; it's what
     friends get one-hour access tokens from (step 4).
   Both refresh tokens are kept in the outbox Durable Object's storage (they change at every refresh, so not a Worker
   secret: updating a secret makes a new Worker version), never in D1, an export or a response. Both show as one app
   under Connected Applications; one Revoke ends them. A copied refresh token keeps working until Revoke (no reuse
   detection), so a leak lasts until the owner revokes. Edit covers every Worker in the account (groups included), so
   the separate-account advice (1.1) stays strongly recommended. The install grant itself (Admin + D1, one hour,
   no Background Access) is unchanged, as are the one-off Allows for new groups and a database restore.
2. **Release signing key, kept off GitHub.** Ste signs each release manifest with a key kept on Ste's own machine; sites
   carry the public key in their code. A site only updates itself to a release that's signed and has been out for a
   few days (security fixes: shorter). A hijacked GitHub account can publish but can't sign; the wait gives time to
   pull a bad release. Updating by hand keeps working as today.
3. **Staged, not live.** The site uploads the release as a new *version* of its own Worker without deploying it
   (Cloudflare Worker versions), so the code doesn't run and the database isn't touched (migrations run on the first
   request, src/base/migrate.js). Version preview URLs must be off, or the unchecked code could run against the live data.
   Not a second Worker: the workers.dev address belongs to the Worker's name, and a second Worker on the same
   database is what the check flags.
4. **Checked by friends' Workers, automatically.** The site refreshes its check grant for a one-hour, read-only
   access token (Content Read + Account Settings Read: reads the workers.dev name, code, versions and audit log, can't
   change anything; tested) and sends it, with the staged version's id, to one or two friends' sites over the friend
   link. Refreshing ends the previous access token, so the site refreshes the check grant only to hand out a new one
   and never while a check is running. Each friend's Worker runs the check with no one present: code against the signed
   release, the account's workers.dev name (proves this account serves the address, closing the decoy-account gap
   that today relies on the person picking the account), every version since the last check (so "deploy clean for
   the check, then switch back" shows), setup, static-file probe, audit log. The check is split into steps driven by
   the checker's outbox Durable Object alarms (50 subrequests each on the free plan); the token waits in that DO's
   storage and is deleted when the check ends. Result sent back over the friend link.
5. **Then live.** With a pass (both, if two friends), the site switches to exactly the checked version id (see
   "Switching and rolling back"). If no check comes, the update waits; after a week a quiet line on Home says so. A
   failed check shows on both Homes; the checker's copy is the one that counts (a tampered site could hide its own).
6. **Releases that add a store are never automatic.** Cloudflare refuses to stage a version with a Durable Object
   migration (test 3), so those go live the moment they're uploaded. The site knows (newClasses in src/update/deploy.js is
   non-empty): it says an update is waiting for the owner, who updates by hand as today; the friends' check follows.

### Switching and rolling back

The database upgrade isn't a separate step: the new code runs its migrations at the start of its first request
(`ensureSchema`, src/index.js). Unchecked code never runs, so the upgrade always comes after the check. But the check
proves the code is the genuine release, not that it works with this site's data; only running it does, and running
it upgrades the database. So the switch keeps the gap between "upgraded" and "known to work" to seconds:

1. Note a D1 Time Travel restore point (a bookmark for now: always on, nothing to copy; tested 10 Nov).
2. Deploy the checked version id.
3. At once, call the site's own health address: it runs the migrations and a few typical reads (Home, Friends,
   Messages) and answers with its version id. If a Worker can't call its own workers.dev address (test 5), the
   friend's site makes this call instead.
4. If that fails, deploy the previous version id again (seconds) and restore the database to the restore point:
   almost nothing can have arrived in those seconds. A quiet line on Home says the update didn't take.

Rules that make code-only rollback safe:

- ~~**Migrations only add.**~~ **Dropped on 11 Nov 2026** (Ste: it bakes in rot early on). Migrations may change
  anything (0013_one_set_of_tables renames and drops tables). Instead (0.41.0): an older version on a newer database
  shows "being updated" and writes nothing, and a switch never puts the old version back once the new one has
  changed the database (src/base/migrate.js, src/index.js, src/update/auto.js switchCarefully). See [recovery.md](recovery.md).
- **Newer code copes with rows written by older code** (new columns left empty).
- **Rollback only ever goes back one version, automatically only within minutes of a failed switch, and never past a
  security fix.** Rolling back brings back old bugs, which is why updates otherwise only go forward.
- Old code on a newer database ignores what it doesn't know, but can misread what newer code wrote (e.g. rolling back
  past 0011, group chats would show as friend chats and deleted messages as blank ones). Another reason to keep
  rollback short.

**Putting the database back later is the owner's choice, never automatic.** The site keeps the restore point of every
update; the Update page offers "Put the database back to before the update on 10 Nov, 21:50", saying plainly that
messages, notes and posts since then will be lost (friends' sites already believe they delivered them) and that photos
and the outbox stay as they are (they're in Durable Objects, which D1's restore doesn't cover). Restoring needs D1
write, which the stored token doesn't have: it asks for a one-off Connect → Allow at that moment. Time Travel keeps
7 days on the free plan, as far as known (bookmarks 6 days back worked on 10 Nov; the database was 6 days old).

One-off choices: the owner picks which friends check them; a friend ticks "check my friends' sites automatically"
(their Worker spends its allowance and receives read access to your account). This drops the 7 Nov airgap (the
person asks by message); Ste accepted that on 10 Nov.

### What it still doesn't cover

- A tampered site holds the update grant, so it can redeploy whenever it likes and skip the gate. The way out is
  Revoke under Connected Applications (say how on afterwrd.app/check/), which ends both grants at once (tested). The gate stops bad *updates*, not a site that's
  already tampered with; the friends' later checks are what show the latter.
- A checker whose own site is tampered could wave things through; two checkers make that much harder.
- The checker reads the whole account, audit log included (emails and IP addresses of whoever made changes,
  every Worker's code). The relay and the settings must say so plainly.

### Tests first (prove the Cloudflare side before building)

1. Can afterwrd's OAuth client ask for a scope that creates API tokens (user or account-owned)? How does the consent
   screen show it (the user-token one was "sensitive", unticked by default, 4 Nov)?
2. Can a token made that way carry Workers Scripts Read (the workers.dev name, which OAuth isn't offered), an expiry
   and IP limits? Can a short read-only token be made from the stored one?
3. Versions: can a version be uploaded without deploying it *with static assets*? Can a version that adds a Durable
   Object class (a new store) be uploaded that way, or must it be deployed directly? How many versions does
   Cloudflare keep? Can preview URLs be switched off for good?
4. Cron trigger on the free plan: enough CPU and subrequests to run an update, or does it need splitting into steps
   like the check?
5. Can a Worker call its own workers.dev address (the health call)?
6. D1 Time Travel: does restoring to a bookmark work through the API, how long does it take, and does the Worker see
   the restored data straight away?
7. **Escalation:** a token that can create tokens may be able to create ones with *more* permissions than itself. If
   the stored token (Workers Edit + API Tokens Write) can make a token with, say, D1 Write or DNS Edit, it's in effect
   the whole account, and the design needs another way to make the friends' read-only tokens.

Results:

- **10 Nov, read-only probes (wrangler's token on Ste's main account):**
  - Cloudflare's OAuth scope list (GET /oauth/scopes) includes **`account-api-tokens.write`** (account-owned tokens,
    so not tied to the person's own login) as well as `user-api-tokens.write`, and **`workers-scripts.read`** and
    `workers-scripts.metadata_read`. Whether afterwrd's client can be set to offer them is for the client settings
    page (4 Nov: `workers-scripts.write` was listed but not offered there).
  - Versions are all kept so far: the main site has 26 (every one since install), the group 22, the installer 7.
    Cloudflare's per-Worker limit not reached yet; the check needs "every version since the last check", so a
    limit only matters if a site goes ~100 updates unchecked.
  - Preview URLs are already off (`previews_enabled: false`) on all three Workers. A tampered site with the token could
    turn them on, so the check should flag `previews_enabled: true`.
  - The permission-group lists (which permissions a made token could carry) need an API-tokens scope; wrangler's
    token gets 403. Answered by test 1.
- **10 Nov, 21:50 UTC, throwaway Worker `afterwrd-probe` on Ste's main account (deleted afterwards):**
  - **Staging works, site files included.** POST …/scripts/<name>/versions with a fresh assets upload session and the
    usual metadata was accepted. 15 s later the site still served the old code *and the old files*, and the deployment
    was still the old version at 100%. POST …/deployments `{strategy: "percentage", versions: [{version_id, percentage:
    100}]}` switched code and files together within ~2 s; the version id the site reported (version_metadata) was the
    one deployed. Rolling back to the old version by id worked the same way, files too.
  - **A version that adds a Durable Object class is refused** (10211: "migrations must be fully applied via a
    non-versioned deployment"). So a release that adds a store can't be staged: it goes live the moment it's uploaded.
    Proposal: such releases (two so far, MediaStore and Outbox) are never automatic; the owner updates by hand as
    today, and the friends' check follows. The site can tell by itself: deployVersion already works out the classes
    the Worker hasn't got yet (newClasses in src/update/deploy.js); a non-empty list means "by hand".
  - **Cron works on this plan.** A new schedule (`* * * * *`, PUT …/schedules) first ran ~5 minutes after it was set
    (21:54:25 → 21:59:38), then each minute. The run made 10 outside calls (~260 ms wall time) and wrote to a Durable
    Object. So a daily cron can start an update; the steps (check, assets, upload version, ask friends, deploy) still
    go one per invocation, chained by the outbox's alarms, as each already fits in one request today.
- **10 Nov, 22:15 UTC, throwaway Worker + throwaway D1 database (both deleted afterwards):**
  - **Test 5, self-call: works with the site's flags.** Without `global_fetch_strictly_public` a Worker calling its
    own workers.dev address gets Cloudflare's 1042 (404); with it (afterwrd's wrangler.jsonc already sets it) the call
    reached the Worker and got its version id back. So the health call can be the site's own.
  - **Test 6, restore: works, in about a second, and the Worker sees it at once.** 3 rows → restore point → 5 more
    rows and a new table (standing in for a migration) → restore: the Worker read 3 rows on its very next request
    (+995 ms) and the new table was gone. The restore answers with `previous_bookmark`, so a restore can itself be
    undone.
  - **Take the restore point without a timestamp.** GET …/time_travel/bookmark (no timestamp) gives the current
    point. With `?timestamp=now` the main database returned an older bookmark (the same as one minute earlier), and a
    database minutes old gave only 500s for two minutes. So step 1 of the switch asks for the current bookmark.
- **10 Nov, token test, first runs (private client "afterwrd probe", Ste's main account; nothing left behind):**
  - **Account API Tokens Write is a "sensitive scope", switched OFF by default on the Allow page** (like the user-token
    one on 4 Nov). Every person would have to find and turn on a switch beside a warning shield: a real cost to the
    design, and the reason to look for a way that doesn't need it.
  - The client wasn't allowed to ask for `workers-scripts.read` (refused at the Allow step: "invalid_scope").
  - **A token made with an OAuth token can't have more than that OAuth session's scopes** (1001: "The OAuth session
    does not include the scopes required for the requested permission groups"). With Workers Editor + Account Settings
    Read + API Tokens Write, the site's token (Workers Scripts Write + API Tokens Write) was refused. Good for safety;
    which scope each permission needs is being found out one at a time.
- **10 Nov, token test, full run (scopes: Workers Admin, Workers Content Read, Account Settings Read, API Tokens
  Write; every token deleted afterwards):**
  - **Test 1: works, with Workers *Admin*.** One at a time, the OAuth token could put Workers Scripts Write, Workers
    Scripts Read (although the client can't ask for `workers-scripts.read` itself), Account Settings Read and Account
    API Tokens Write into a token; D1 Write was refused (not in the session). The site's token (Workers Scripts Write +
    API Tokens Write) was made. Editor wasn't enough for Workers Scripts Write.
  - **Test 2: works.** The site's token made a read-only token (Workers Scripts Read + Account Settings Read, 1 hour,
    this IP only) that read the account's workers.dev name, the Worker's code, its script settings and the audit log,
    and could neither delete a Worker (403) nor make tokens (403). A token limited to another IP was refused (401).
  - **Test 7: ESCALATION, confirmed by a second run.** A token with Account API Tokens Write can make a token with
    *any* permission in the account, whatever the Allow page granted. The site's token (Workers Scripts Write + API
    Tokens Write) couldn't read the audit log, D1 or KV itself, yet the tokens it made with Account Settings Read
    (inside the grant), D1 Read and Workers KV Storage Read (both outside it) all worked: the first at once, the other
    two after ~15 s (new tokens take a few seconds to work; the first run's D1 401 was only that delay). So:
    - **a stored token that can make tokens is the whole Cloudflare account**, for as long as it lives;
    - **an Allow with API Tokens Write is the whole account too**, in two steps, even though the OAuth token itself is
      capped (it was refused D1 Write directly). Cloudflare marks it sensitive for this reason.
    **Consequence: afterwrd must never store a token that can make tokens, and shouldn't ask for API Tokens Write at
    all** (it would turn the installer, the central point, from "your Workers for an hour" into "your whole account").
    Step 1 of the design needs another way: see "Next" below.

### Next (10 Nov, after the escalation finding) — answered: refresh tokens work; see the results and step 1

Ways to keep a stored credential without API Tokens Write, to test:
- **OAuth refresh tokens.** `offline_access` was refused on 4 Nov with the private test client; the client form has a
  "Grant type" field, which may offer Refresh Token. A refresh token is capped by the Allow grant, shows under the
  person's Connected Applications, and Revoke there stops new access tokens. If Cloudflare also lets a refresh ask for
  *fewer* scopes (RFC 6749 allows it), the site could get a one-hour read-only access token for a friend's check with
  no token-making at all.
- Failing that: the person pastes one narrow token at install (the step Connect removed), or updates stay manual.
- **10 Nov, refresh tokens (probe client with grant types Authorization Code + Refresh Token, API Tokens unticked):**
  asking for `offline_access` is refused at the Allow step ("client is not allowed to request scope
  'offline_access'"); without it, Allow works but the token answer has **no refresh token** (1 hour, as before).
  Open: whether the scopes list has an "offline access" entry to tick, and whether a public (verified) client differs.
- **10 Nov, refresh tokens, full run (probe client saved with `offline_access` ticked; scopes offline_access,
  Workers Admin, Workers Content Read, Account Settings Read; Ste revoked it at the end):**
  - **They work.** The earlier refusal was only the client not saved yet. The Allow page shows `offline_access` as
    **"Background Access"**, a plain line under "OAuth scopes": not sensitive, no switch. The token answer carried a
    refresh token; refreshing gave a new one-hour token with the full grant (list, code, workers.dev name, audit log,
    write).
  - **Capped by the grant, no token-making**: nothing in it can create tokens, so no escalation.
  - **Asking a refresh for fewer scopes is ignored**: asked for Content Read + Account Settings Read, got the full
    grant again, write included. So a refresh can't make a read-only token for a friend.
  - **Rotation without reuse detection**: every refresh returns a new refresh token, but the first, already-used one
    still worked afterwards (and didn't break the current one). A copied refresh token stays good until Revoke.
  - **Revoke stops it completely**: after Ste pressed Revoke under Connected Applications, refreshing was refused
    (400 invalid_grant) *and an access token issued before the revoke stopped working too*. That differs from 4 Nov
    (a live access token from a plain authorisation-code grant kept working after Revoke): worth rechecking.
- **10 Nov, 23:04 UTC, two grants from one client (throwaway Worker, deleted afterwards):**
  - **Grant 1, update: `offline_access workers-scripts.edit` is enough to update.** Its token listed accounts, read
    the workers.dev name and the Worker's settings (what findWorker needs), opened an assets upload session, uploaded
    a version without deploying (old code and files kept serving), then deployed it (new code and files live in ~5 s).
    It couldn't create a D1 database (401) or read the audit log (403). So the stored update grant needs no Admin, no
    D1, no account settings.
  - **Grant 2, check: `offline_access workers-scripts.content_read account-settings.read`** read the workers.dev name
    (so Content Read is enough to tie account to address), the code, deployments and versions, and the audit log;
    deleting a Worker got 403. Its refresh stayed read-only.
  - **Both grants live side by side**: after the second Allow, grant 1 still refreshed with its own scope. One client
    is enough; both show as one app under Connected Applications, so one Revoke ends both.
  - **Refreshing ends the previous access token** (grant 1's first access token got 401 after its refresh). So a
    friend's one-hour token stops working as soon as the site refreshes grant 2 again: the site should refresh grant 2
    only when it's about to hand out a new one, and the check must finish within that token's life.
  - Day-long check started (later.mjs): do used refresh tokens still work after 1, 6 and 24 hours, then the revoke.

### Build plan, phase 1 (agreed 10 Nov): automatic updates; friends' checks gate them in phase 2

Ste's choices: updates first (friends' automatic checks next release); signed releases; wait 3 days (1 for a release
that fixes a security problem); on by default once background access is allowed, with an off switch.

1. **The update grant.** The relay (installer/connect.html) gets a third return path, `/_auto/done` →
   `offline_access workers-scripts.edit`. "Keep afterwrd up to date by itself" (Update page; a quiet line on a new
   site's Home in its first week) runs Connect with it; the refresh token goes into the outbox Durable Object's storage
   (new table, never in D1, exports or responses). "Turn off" deletes it and says how to Revoke in Cloudflare. Ste's
   job first: tick Background Access (offline_access), Workers Editor and the Refresh Token grant on the public client.
2. **Signing.** `scripts/sign.mjs`, run by Ste after the Action has published a release: rebuilds from the tag,
   refuses unless its manifest matches the published one byte for byte, then signs `{version, manifest_sha256,
   signed_at}` with an Ed25519 key kept outside the repo (passphrase in Bitwarden), and writes `signatures/vX.Y.Z.json`,
   committed and pushed with the personal key. Sites carry the public key (package.json `afterwrd.releaseKey`) and
   fetch the signature from the repo. No signature, no automatic update; deleting the file pulls a release. The wait
   counts from `signed_at`. Lost key: automatic updates stop until a hand update brings a new public key.
3. **The daily run.** A cron trigger at a random minute per site (set when automatic updates are turned on). Each
   step is its own request to the site's own address (self-calls work, test 5), so each gets the free plan's 50 calls:
   look (latest release, its signature, the wait, new store classes → "needs you") → refresh the grant (store the new
   refresh token first) → upload site files → upload the version without deploying → switch (below). Steps carry an
   internal key kept in the outbox DO; the endpoints answer nothing without it.
4. **Switch and roll back**, in one request run by the *old* code: note the live version id and the time (for a later
   owner-chosen database restore by timestamp; the update grant has no D1, so no automatic restore), deploy the
   staged version, then ask the site's own `/_version?health=1` (migrations plus a few typical reads) until the new
   version answers; healthy → done; errors or no answer within ~3 minutes → deploy the old version id again, mark that
   release "didn't take" (not tried again automatically), and say so in one quiet line on Home.
5. **Groups** this site made follow on the next run with the same grant (staged, switched, checked with
   `/_group/ping`, rolled back the same way).
6. **The Update page** shows: automatic updates on or off, what's next ("0.40.0 will install on 14 Nov"), what last
   happened, and "needs you" cases. Updating by hand stays as it is (and gains step 4's rollback). Home gets a line only
   when something needs the owner.
7. **Words**: how-it-works, Check your install (one cron trigger is now expected), SECURITY.md, README.
8. **Tests**: an e2e suite with stand-ins (as checks.mjs): grant, signature good/bad/missing/too new, the wait,
   staged-then-switched, a version whose health fails rolled back, new store classes refused, groups, turning off.
   Then two independent security reviews, then a real run on Ste's spare-account site before release.

Unknowns to test first: can a Workers Editor token set the cron schedule? Does a request keep running (and can it roll
back) for ~3 minutes after deploying a new version of its own Worker?

- **10 Nov, 23:24 UTC, the two unknowns (throwaway Worker, deleted; Editor + Background Access grant from the probe
  client):** **a Workers Editor token can set, read and clear a Worker's cron schedule** (PUT/GET …/schedules), and
  **a request keeps running after it deploys a new version of its own Worker**: v1, handling one request, deployed v2,
  saw v2 answering its own address 6 s later, kept running another 20 s, deployed v1 again and saw it back 6 s after
  that, then answered normally (34 s in all, 4 self-calls). So the switch-and-roll-back step can run in one request of
  the old code, as planned.

**Phase 1 built (10–11 Nov, unreleased, nothing committed):** src/update/auto.js (turning on/off, the daily run, the steps
at /_auto/step behind a vault key, switchCarefully, health), src/update/releases.js (Ed25519 check against
package.json afterwrd.releaseKey, signatures from raw.githubusercontent.com/…/main/signatures/), src/update/deploy.js
(stageVersion, liveVersion, switchTo; deployVersion unchanged in effect), the outbox's vault table (src/base/outbox.js),
src/index.js (scheduled(), /_auto/, /_version?health=1, /_cloudflare/auto-*), the relay's third return path and its
own wording (installer/connect.html), the Update page section and Home lines, the hand update now staged and switched
carefully too (update.js), scripts/release-key.mjs and scripts/sign.mjs, signatures/index.json (empty), words in
check.html, how-it-works.html, SECURITY.md and README.md, and test/e2e/auto.mjs (35 checks, all passing).
Extra details decided while building: a grant refused by Cloudflare turns automatic updates off and says why; the
grant is refreshed at least every 6 days even with nothing to install (lifetime of unused refresh tokens unknown); a
release found to need installing by hand isn't re-uploaded daily.
Before release: Ste makes the signing key (node worker/scripts/release-key.mjs) and puts its public key in
package.json; confirm the audit-log names for versions/deployments/schedules (checks.js TODO) on a real run; a real
run on the spare-account site (turn on, a signed test release, switch, a forced rollback); the security review;
groups' automatic updates have no e2e test yet (no group Worker locally can be staged): test on the real run.

**Security review of phase 1 (11 Nov, two independent read-only agents: owner side + outside/integrity).**
Fixed:
- HIGH: groups were auto-updated from GitHub's release without a signature check (a GitHub takeover could swap a
  signed release's files and reach every group). Groups now only get the version the site runs if it's in the signed
  list, loaded with exactly the signed manifest hash; no signature, no group updates.
- MEDIUM: pulling by deleting a signature file could be undone from git history, and the unsigned index let an
  attacker hide or restore releases. Now ONE signed list (signatures/index.json: {seq, releases[{version,
  manifest_sha256, signed_at}], signature}); sites remember the highest `seq` and refuse a lower one; pulling = signing
  the list again without it (scripts/sign.mjs --pull). sign.mjs refuses to build on a list not signed with the key, and
  refuses (without --key-change) a release that changes afterwrd.releaseKey or afterwrd.releases since the last one.
- LOW: the run sent the step key and a token to whatever origin was stored: now only the site's own
  https://<script>.<name>.workers.dev. Turning off also forgets the step key; a new one is made at each turn-on; the run
  re-checks "still on" before staging, switching and each group. /_version?health=1 no longer gives the version.
- Hardening: a grant broader than `offline_access workers-scripts.edit` isn't kept; token names added to
  SECRET_FIELDS; /_auto/step refuses without a well-formed key before waking the Durable Object; the step key is 64 hex;
  manifests over 2 MB aren't read; the switch refuses if Cloudflare's live version isn't the one running it; a release
  is tried twice before it's turned down for good; the relay says the access is lasting; the hand update asks to keep
  the page open (closing it mid-switch leaves the new version live without its health check, as before 0.39).
Accepted / later:
- Phishing: an attacker's own workers.dev site can start the flow and send the link; the relay shows that host, but
  Cloudflare's page doesn't. Same shape as Connect (which gives more, for an hour); this one lasts. Consider a louder
  relay or a site-signed relay request later.
- Phase 2: a friend's check accepts OAuth versions/deployments on the site's Worker as afterwrd's own; with lasting
  grants that hides "deploy bad, then switch back". Phase 2's check must compare every version since the last check
  against the signed list's manifests.
- sign.mjs signs whatever the tag points at (no signed tags/commits); the rebuild proves source + lockfile, not that
  npm packages are honest; the key file uses Node's default PBKDF2 and a ≥12-character passphrase.
Tests after the fixes: auto 38/38, update 31/31.

**Rule (11 Nov, Ste): no new store classes.** A release that adds a Durable Object class can't be staged (Cloudflare
only applies the migration in a direct deploy), so it would go live with no health check, and Cloudflare may not allow
rolling back past it. New storage goes into MediaStore or Outbox as tables (the automatic-update secrets are in an
Outbox object named "vault", separate from the "outbox" queue object). scripts/release.mjs refuses a new class without
--new-store. If one is ever truly needed: release it first with nothing using it, then use it in the next release.

**Released 11 Nov 2026: 0.39.0 (automatic updates) and 0.39.1 ("Look for an update now" says what it's doing).**
Real run on Ste's main site (Ste chose it over the spare: it's the canary, with TEST_AUTO_WAIT_SECONDS=0 as a Worker
secret, so it takes each release as soon as it's signed):
- Hand update to 0.39.0 staged and switched on real Cloudflare; health ok.
- Automatic group update (culture-club 0.38.0 → 0.39.0): group-assets 2 s, group-stage 5 s, group-switch 9 s.
- First press of "Look for an update now" was cut off by a second press (the page gave no sign of working), leaving a
  15-minute lock: fixed in 0.39.1 (button says "Looking…", can't be pressed twice, results shown, lock 6 minutes).
- 0.39.1 signed (list seq 2) and installed itself on the main site in ~20 s; culture-club followed on the next press.
Still to do:
- Confirm the real audit-log names for versions/deployments/schedules (checks.js TODO): have the spare site (or a
  friend) check the main site. Until then friends' checks may list automatic updates as unexpected.
- The main site's TEST_AUTO_WAIT_SECONDS secret is deliberate; friends' checks flag it. Consider a proper "get updates
  first" setting that checks expect. **Done (15 Nov, unreleased):** "Get updates first" on the Update page (auto.js
  setEarly, kept in the database, so checks don't see it); the secret is no longer read. Once the main site runs it and
  has it turned on, delete the secret there.
- Phase 2: friends' automatic checks (decide on the audit log: lasting read grant vs version-history comparison).
- The probe OAuth client ("afterwrd probe") can be deleted once the day-long refresh-token test is done (or now).

**12 Nov: the day-long refresh-token check (later.mjs) found the probe grants DEAD by the 1-hour check** (both the
used and the newest refresh token of both grants: 400 invalid_grant at +1 h, +6 h, +24 h). Two explanations:
(a) unused refresh tokens expire within ~1 hour (would break automatic updates: the run only refreshes when there's
work, or every 6 days); (b) a later Allow for the same client (switch.mjs at 23:24) cancels earlier grants (would mean
a hand Connect, starting a group, or a friend's check of your site silently ends background access). Fails safe
either way (a refused grant turns automatic updates off and says so). Test next, with the probe client: one Allow,
nothing else for 65 min, refresh; and Allow A, Allow B, refresh A. Fix accordingly: (a) refresh hourly (cron
"m * * * *"); (b) hand updates/groups use the background grant while it's on, and checks get their own OAuth client.
Keep the probe client until then.

## 7. Friends' automatic checks (agreed 12 Nov 2026)

Ste's design, replacing section 6's phase 2: after install, sites update themselves (phase 1) and the network checks
itself. Now and then (about weekly, and soon after an update) a site's friends check it, with no one present: the
minimal check only (code and setup against the signed release; no audit log, no database). The fuller check (today's
check link, one-off Allow, audit log) stays as an option.

Agreed details (Claude's three changes, accepted 12 Nov):
1. **Friends choose when to check, not the site checked.** Each site asks 2–3 of its friends, picked at random, for a
   check about once a week (and nudges after an update). A tampered site can't pick friendly checkers or stop being
   checked: a refusal or no answer is itself a failed result.
2. **Friends hold nothing lasting.** The site keeps one lasting read-only grant (`offline_access
   workers-scripts.content_read`) and hands an approved friend who asks a one-hour access token from it. One Revoke
   ends everything; removing a friend ends theirs. (A refresh can't narrow scopes, so this must be its own grant, apart
   from the update grant.)
3. **Compared with the signed list (signatures/index.json), not GitHub.**

Minimal check: live code file by file against the signed manifest; every version since the last check (closes
"deploy bad, then switch back"); the account's workers.dev name (ties the token to the address); the serving version
is the one answering /_version, at 100%; bindings, no other Worker on the site's database; no tail Worker, Logpush or
log destinations; static files only through the code. Misses: someone with the Cloudflare login using the database
directly (only the audit log shows that: the fuller check). A pass is quiet; a failure shows on both Homes, the
checker's copy is the one that counts. Content Read covers every Worker in the account (groups too): keep the
afterwrd-only account advice.

Cost: install ends with two more Allow pages (update grant, check grant). Existing sites turn each on once.

Order: (1) probe below; (2) grant lifetime fix + one way to update on the Update page (groups follow, each shown);
(3) the friend checks.

**12 Nov, 15:25 UTC, probe (allows.mjs, "afterwrd probe" client, Ste's main account; read-only):** four Allows in a
row: A `offline_access workers-scripts.edit`, B `offline_access workers-scripts.content_read`, C one-off
`workers-scripts.content_read account-settings.read` (no refresh token), D = A again. **After each Allow every earlier
grant still refreshed** with its own scope: a later Allow (lasting or one-off, same or different scopes) doesn't end
earlier grants. **Code-only (B) reads all the minimal check needs:** workers.dev name, code, script-settings,
subdomain, deployments, versions. **Version history is kept in full:** afterwrd 35 versions (oldest 4 Nov 01:20, the
reinstall), afterwrd-culture-club 30. Still to come: refreshes at +65 min and +3 h (does an unused grant lapse?).
Ste's main site asked him to Connect for hand updates 0.40–0.43 while automatic updates were "on": the Update page
only shows Connect when they're off, so his grant was probably refused and auto turned itself off (and he turned it
on again). The +65 min result should say why.

**12 Nov, 15:50 UTC, older versions' code (wrangler's token, Ste's main account, read-only):** Cloudflare can't hand
back an older version's code: `content/v2?version=<id>` ignores the id (always the live code) and
`versions/<id>/content` is only the version's details. But every version's details carry `resources.script.etag`
(64 hex), which is code only (a secrets change, version 28, kept 27's etag) and, per section 3, the same for every
install of a release. Not a plain hash of the code parts (sha256/sha1/md5 of index.js, all parts, sorted, with names:
no match). So "every version since the last check" = every such version's etag must be a known release's etag.
Proposal (needs Ste's OK): sign.mjs uploads the rebuilt release as a version (not deployed) to a Worker kept for the
purpose in Ste's account, reads its etag, and the signed list gains `etag` per release under a second signature
(`signature2` over text with etags), so older sites' `signature` still checks. Still to prove: the etag sign.mjs gets
equals a real site's (0.43.0 on Ste's site: 7b0085ec…).
**12 Nov, ~16:00 UTC, the etag test (Ste said go ahead):** made Worker `afterwrd-etag` in Ste's main account (a
placeholder answering 404, not on workers.dev, previews off; kept for sign.mjs) and uploaded afterwrd 0.43.0's code,
checked against its manifest, as versions (never deployed), three times: no bindings, a version_metadata binding, no
bindings again. **All three etags equal the live site's 0.43.0 etag (7b0085ec…).** So a release's etag can be
worked out before any site installs it, independent of the Worker, account and bindings: sign.mjs can upload to
afterwrd-etag, read the etag and sign it into the list. Next: build that (signature2), then the friend checks.

**12 Nov, built (uncommitted, unreleased), steps (2) and (3) of section 7:**
- *One way to update* (src/update/auto.js, src/update/update.js, src/views/update.js): with automatic updates on, the Update page
  says when the newest signed release installs itself and offers "Install it now" (the run, no wait, signed only,
  progress lines via GET /_admin/update/progress); groups follow in the same run (the old version asks its own address
  for step "groups", which only the new version answers); "Look for an update now" and the unsigned hand update are
  gone; hand steps that use the background grant only install signed manifests (site and groups). Auto off: the hand
  update carries straight on to the groups (?go=groups on the new version's page).
- *Etags in the signed list* (src/update/releases.js, scripts/sign.mjs): `etag` per release under `signature2`
  (signedText2, "afterwrd releases 2"); sites require signature2 from list seq 9 (SIGNATURE2_FROM) on, so the next
  signing MUST be done with the new sign.mjs (it will be: it's in the next release's tag). sign.mjs gets etags with
  wrangler's sign-in by uploading to afterwrd-etag (never deployed) and backfills missing ones; checked: 0.43.0 and
  0.42.1 match Ste's live versions.
- *Friends' automatic checks* (src/update/friendchecks.js, migration 0016, PROTOCOL 5.16–5.18, relay path
  /_cloudflare/checks-done): as agreed above. Checking needs automatic updates on (the cron and the step key). Home
  shows a friend's failed check of your site, your site's finding about a friend's, and 3 refusals in a row (after a
  friend once allowed it). Tests: test/e2e/friendchecks.mjs (two sites), auto.mjs (60).
- Not done yet: the installer's two extra Allow pages (central/, Ste deploys by hand) and a Home nudge to "let
  friends check"; words in how-it-works, check.html, SECURITY.md, README; the grant-lifetime fix (probe pending);
  security review. Ste's main site has the TEST_AUTO_WAIT_SECONDS secret, which friends' automatic checks will flag
  (as an unexpected binding) until it's removed.
**12 Nov, 16:30 UTC, probe +65 min:** all three lasting grants (A update, B check, D update again) still refreshed
after over an hour unused. So unused grants don't lapse within an hour, and later Allows don't end earlier ones; the
10 Nov probe's dead grants had another cause (a Revoke of the probe client that night is the likeliest). +3 h due
18:25. No grant-lifetime fix needed so far.

**Security review of 0.44.0 work (12 Nov, two independent read-only agents: outside/integrity and owner side).**
Found and confirmed: Cloudflare's "download a Worker's code" returns the NEWEST UPLOAD, not what's serving (tested:
afterwrd-etag serves its placeholder but hands over 0.43.0). So the check by link already shipped could be fooled by
uploading a genuine version unused on top of a bad live one. Fixed for both kinds of check: the serving version's etag
must equal the signed etag of the release it claims (checks.js), when the site has the signed list.
Fixed:
- HIGH: a tampered site could make friends' checks fail silently (404/429/a dud token/a step throwing left no record):
  every outcome after picking a friend is now kept; refusals count (alert after 3 in a row, only for a friend that has
  let it check before); the newest check that got through and the newest complete one are never trimmed, so the
  alert doesn't vanish after 5.
- HIGH: putting an older bad upload back live makes no new version: the check now walks deployments since the last
  check too; every version uploaded or made live must have a signed etag.
- HIGH (owner): "Install it now" ran inside the page's request (cut off if the phone locked mid-switch): now started
  by the vault Durable Object's alarm (outbox.js runSoon → /_auto/step run-now), up to 15 min, the page only watches.
  A switch is noted before it happens; a later run that finds one cut off looks at it and says so (no automatic
  switch-back from the new version, which can't tell whether the database changed).
- MEDIUM: "since the last check" moves only after a complete check (right account, every upload looked at), from when
  the check started; sign.mjs no longer carries forward etags a valid signature2 didn't cover, and requires
  signature2 from seq 9; Cloudflare answers without `scope` are refused (both grants); a friend's finding arrives as
  codes the receiving site words itself, only from a friend handed a token in the last 2 h, and clears only with a
  later pass from that friend (or the owner's own check); the run lock is "<time>:<run>", renewed by each progress
  line, removed only by its own run; turning automatic updates off mid-run waits for the run before forgetting the
  grant; a grant Cloudflare refuses sets `problem` (Home says so) and later clean runs don't clear it; settings writes
  are one json_patch statement; the check steps refuse a list older than the site has seen; friend checks are skipped
  (not recorded as refusals) when the checker can't read its own list.
- LOW: --pull never waits on Cloudflare; consent wording says "every Worker in the account"; local tests never read
  the real signed list.
Accepted / later: concurrent check-token requests can both refresh the check grant (a 401 mid-check is now a
refusal, not a finding); the cron's 15-minute and 50-subrequest budgets with many groups plus friend checks (unsure
whether Durable Object calls count); a friend's pass via /_peer/checked needs no token (check-by-link passes use it).
Tests: auto 64, friendchecks 47, checks 61.
**12 Nov, probe +3 h: inconclusive.** Due 18:25, ran 18:51 (Mac asleep, timer late) and every refresh got NO ANSWER
(network down on waking), not a refusal; the grants lived only in that process, so they're gone. Rerun offered to Ste
(two Allows, caffeinate, retry on network errors before recording). Probe client still to be revoked afterwards.

## 8. Quieter checks, and self-hosters (agreed 14 Nov 2026)

Feedback: checking was confusing and nerdy. Ste: work on the basis that almost nobody will do anything or read any of
it. Alerts when they're needed; everything else tucked away; still a way to do a full check.

**Built on branch `quieter-checks` (14 Nov 2026):**

- Home shows checks only when something's wrong: a friend's site found a problem with yours; yours found a problem
  with a friend's ("let them know": the alert that counts, as a taken-over site can hide alerts on its own Home but
  not on its friend's); a friend's site that used to allow checks has stopped; Cloudflare no longer allows your grant.
  Gone: "not checked yet" (Home, Add a friend), the separate "let friends check" offer, friends' check requests.
- Update: one line ("✓ Last checked by …"), everything else under "More": one switch for both ways (letting friends'
  sites check yours, and yours checking theirs), what your site found on friends' sites, a full check, check it yourself.
- Full check without the friend doing anything: pick a friend under More; your site asks theirs (`POST
  /_peer/check-link`, PROTOCOL.md 5.21), which makes a one-time link for your address as it has it; the page opens it.
  It reads the audit log, which automatic checks don't. Known limit: the link reaches you through your own site, so a
  taken-over site could show a fake result; tampered code is what the automatic checks catch, on the checker's Home.
  "Ask a friend" by message is gone (`/_peer/check-request` answers 404; migration 0020 drops `check_requests`).
- Checks happen where they're useful: a friend's site that has never allowed checks, and said so last time, isn't
  asked again for a week (one that used to allow them still is: stopping is what Home warns about). After an update,
  friends whose sites have checked yours before are asked to check soon first. A site nobody has checked for ten days
  asks three friends to check it soon (at most every three days), silently.

**Network view (14 Nov, not built):** Ste asked whether the network could work out who checks whom and where the weak
links are. Constraint: a person's list of friends stays hidden from their friends. So no who-checks-whom map. The
private version is the "nobody's checked me lately" reminder above: each site looks only at its own checks. It can't
spot a closed circle of taken-over friends who only check each other; judged not worth giving up friend-list privacy.

**Self-hosters (later, when afterwrd can run off Cloudflare):** they take on the responsibility themselves. They can't
be checked and can't be checkers, by their choice; they aren't part of checks at all.

- A site says what it runs on when friending (in the hello/accept exchange). A self-hosted site is never picked for
  automatic checks, never checks anyone, and isn't offered for a full check.
- People are told only when they friend one: one line on the request or confirm step ("Sam runs afterwrd on their own
  server, so it can't be checked. What you share with Sam is only as safe as their server."), and a small label on
  that friend's page. Nothing on Home.
- The claim is the site's own word, so a taken-over Cloudflare site could claim it to stop being checked. Rules: a
  `*.workers.dev` address can never count as self-hosted; and a friend's site that changes to self-hosted after
  you're friends is treated like one that stopped allowing checks (the Home alert). See also docs/sealed-hosting.md,
  "Hosts that can't seal".
