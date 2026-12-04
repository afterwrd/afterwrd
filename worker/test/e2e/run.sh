#!/usr/bin/env bash
# afterwrd's end-to-end tests: real local copies of the site (wrangler dev) driven by Chrome, with a virtual
# passkey authenticator. See README.md.
#   npm run test:e2e                     everything
#   npm run test:e2e -- <suite>…         some (README.md lists every suite and what it covers)
#   npm run test:e2e -- upgrade v2.0.0   an earlier afterwrd 2 release's sites (v2.6.1 if not given), updated to this code
set -uo pipefail

# Kept awake while it runs (macOS): a laptop going to sleep part-way through stops the sites and loses Chrome's tabs.
if [ -z "${AFTERWRD_AWAKE:-}" ] && command -v caffeinate >/dev/null 2>&1; then
  AFTERWRD_AWAKE=1 exec caffeinate -ims "$0" "$@"
fi

HERE="$(cd "$(dirname "$0")" && pwd)"
WORKER="$(cd "$HERE/../.." && pwd)"
export OUT="$HERE/out"
WRANGLER="$WORKER/node_modules/.bin/wrangler"
FAILED=0
mkdir -p "$OUT"

# The tests' own Chrome, the version this Puppeteer is made for (chrome.mjs; downloaded the first time), unless CHROME
# names another.
if [ -z "${CHROME:-}" ]; then
  CHROME="$(cd "$WORKER" && node test/e2e/chrome.mjs)" || { echo "Couldn't get the tests' Chrome (see above)." >&2; exit 1; }
fi
export CHROME
# The tests read the sites' databases with Node's own SQLite (helpers.mjs), which Node still calls experimental.
export NODE_OPTIONS="${NODE_OPTIONS:-} --disable-warning=ExperimentalWarning"

for port in 8787 8788 8789 8790; do
  if lsof -iTCP:$port -sTCP:LISTEN >/dev/null 2>&1; then
    echo "Port $port is in use (is \`npm run dev\` running?). Stop it and try again." >&2
    exit 1
  fi
done

# The made-up Facebook downloads: the basic one, and one with a friends list.
rm -rf "$OUT/fake-export.zip" "$OUT/friends-export.zip" "$OUT/friends-export"
(cd "$HERE/fixtures/export" && zip -qr "$OUT/fake-export.zip" .)
cp -R "$HERE/fixtures/export" "$OUT/friends-export"
mkdir -p "$OUT/friends-export/connections/friends"
cp "$HERE/fixtures/friends.json" "$OUT/friends-export/connections/friends/your_friends.json"
(cd "$OUT/friends-export" && zip -qr "$OUT/friends-export.zip" .)
PHOTOS="$HERE/fixtures/photos"

# Tests use the default local database; any of yours is set aside and put back afterwards. So is package.json, which
# the update tests change for a moment.
if [ -d "$WORKER/.wrangler/state" ]; then rm -rf "$OUT/saved-state"; mv "$WORKER/.wrangler/state" "$OUT/saved-state"; fi
cp "$WORKER/package.json" "$OUT/package.json.saved"
# Stops the local sites whose wrangler matches any of the patterns given, and waits (at most 10 seconds) until they and
# everything they started (workerd, which holds the port and the database) have gone, so the next can start.
tree() { local pid; for pid in "$@"; do echo "$pid"; tree $(pgrep -P "$pid"); done; }
halt() {
  local pattern pids=""
  for pattern in "$@"; do pids="$pids $(tree $(pgrep -f "$pattern"))"; done
  for pattern in "$@"; do pkill -f "$pattern" 2>/dev/null; done
  for _ in $(seq 1 100); do
    # shellcheck disable=SC2086
    kill -0 $pids 2>/dev/null || return 0 # (true while any is left)
    sleep 0.1
  done
  # shellcheck disable=SC2086
  kill $pids 2>/dev/null; sleep 1
}
restore() {
  halt "wrangler dev --port 87" "wrangler dev --name afterwrd-87" "wrangler dev --name afterwrd-88" "wrangler dev -c central"
  cp "$OUT/package.json.saved" "$WORKER/package.json"
  rm -rf "$WORKER/.wrangler/state"
  if [ -d "$OUT/saved-state" ]; then mkdir -p "$WORKER/.wrangler"; mv "$OUT/saved-state" "$WORKER/.wrangler/state"; fi
  if [ -d "$OUT/old" ]; then git -C "$WORKER" worktree remove --force "$OUT/old" 2>/dev/null; fi
}
trap restore EXIT

# Every page's data is checked as it's made (src/util.js pageData): plain, and never carrying a key.
# Every record needs its writer's site's stamp from the start, here (records.js STAMPS_FROM), so a way of sending one
# that doesn't stamp it shows up.
CHECKS="--var CHECK_PAGE_DATA:1 --var TEST_STAMPS_FROM:0 ${TEST_VARS:-}" # TEST_VARS: settings for every test site, e.g. "--var TEST_DB_DELAY:15"
wait_for() { for _ in $(seq 1 450); do curl -s -o /dev/null "http://localhost:$1/_auth/login" && return 0; sleep 0.2; done; echo "Site on $1 didn't start" >&2; return 1; }
start() { # [code dir] [extra wrangler args…] — one fresh site on 8787
  local dir="$WORKER"
  if [ "${1:-}" != "" ] && [ -d "$1" ]; then dir="$1"; shift; fi
  (cd "$dir" && "$WRANGLER" dev --port 8787 --ip 127.0.0.1 --var SETUP_CODE:local-test-setup-code $CHECKS "$@" > "$OUT/dev.log" 2>&1 &)
  wait_for 8787
}
stop() { halt "wrangler dev --port 8787"; }
fresh() { stop; rm -rf "$WORKER/.wrangler/state"; start "$@"; }
# Each suite's whole output, every line with the seconds since it started, goes to out/times/<suite>.txt, and how long
# it took to out/times/summary.txt, to see where a run's time goes.
TIMES="$OUT/times"; rm -rf "$TIMES"; mkdir -p "$TIMES"
stamp() { perl -MTime::HiRes=time -e '$| = 1; $t = time; open(F, ">", shift) or die; select((select(F), $| = 1)[0]);
  while (<STDIN>) { printf F "%6.1f %s", time - $t, $_; print }' "$1"; }
suite() {
  echo "== $1"; local t0=$SECONDS
  (cd "$HERE" && node "$@") | stamp "$TIMES/${1%.mjs}.txt" | grep -v '^PASS' ; [ "${PIPESTATUS[0]}" = 0 ] || FAILED=1
  echo "  suite $1: $((SECONDS - t0))s" >> "$TIMES/summary.txt"
}

run_core() { # each on a new site (the first with the key its objects' calls carry, as an installed site has: sqlite.js)
  fresh --var OUTBOX_KEY:local-test-outbox-key; suite security.mjs
  fresh; suite comments.mjs "$OUT/fake-export.zip"
  fresh; suite posts.mjs "$OUT/fake-export.zip" "$PHOTOS"
  fresh; suite admin.mjs
  stop
}
run_fresh() { fresh; suite fresh.mjs "$OUT/fake-export.zip" "$PHOTOS"; stop; }
run_albums() { fresh; suite albums.mjs "$PHOTOS"; stop; }
run_update() {
  fresh; suite update-ui.mjs current; stop
  # Pretend to be an older version, so an update is waiting (package.json is put back afterwards).
  sed -i.bak 's/"version": "[^"]*"/"version": "0.0.1"/' "$WORKER/package.json" && rm -f "$WORKER/package.json.bak"
  # With a stand-in for Cloudflare's token endpoint (run by the test) for Connect Cloudflare.
  # And the signed list of releases (signing.js), which the test makes: GitHub's latest, signed with the test key.
  fresh --var ALLOW_LOCAL_SITES:1 --var OAUTH_TOKEN_URL:http://127.0.0.1:8799/token \
    --var SIGNATURES_URL:http://127.0.0.1:8799/signatures --var TEST_RELEASE_KEY:H1DwXVvwn1lXX22JrLZPLTs+Gh5c1QcWFyqbVDWXbe0=; suite update-ui.mjs behind; stop
  cp "$OUT/package.json.saved" "$WORKER/package.json"
}
three_sites() { # $1: the suite, run against three sites, each with its own database; $2: also a group's Worker (G, 8790)
  stop
  local sites="8787:A 8788:B 8789:C"
  if [ "${2:-}" = group ]; then sites="$sites 8790:G"; fi
  for site in $sites; do
    local port="${site%%:*}" name="${site##*:}" mode="--var SETUP_CODE:local-test-setup-code" extra="EXTRA_${site##*:}"
    if [ "$name" = G ]; then mode="--var GROUP_KEY:local-test-group-key"; fi
    mode="$mode ${!extra:-}" # anything one site needs besides (EXTRA_A…, see run_selfhosted)
    rm -rf "$OUT/state$name"
    (cd "$WORKER" && "$WRANGLER" dev --name "afterwrd-$port" --port "$port" --ip 127.0.0.1 --inspector-port $((port + 500)) \
      --persist-to "$OUT/state$name" $mode $CHECKS --var ALLOW_LOCAL_SITES:1 --var TEST_VERSION_AT:2026-01-01T00:00:00Z > "$OUT/dev$port.log" 2>&1 &)
  done
  wait_for 8787 && wait_for 8788 && wait_for 8789 && { [ "${2:-}" != group ] || wait_for 8790; }
  suite "$1" "$OUT/fake-export.zip" "$PHOTOS" "$OUT/stateA" "$OUT/stateB" "$OUT/stateC" "$OUT/stateG"
  halt "wrangler dev --name afterwrd-87" "wrangler dev -c central"
}
# Ann's site checks what she sent with a "day" of 8 seconds (TEST_SENT_SECONDS, local sites only: sentchecks.js).
run_feed() { EXTRA_A="--var TEST_SENT_SECONDS:8" three_sites feed.mjs; }
# A whole site moved to a new one, with its identity (src/move.js, src/movein.js): a change of address waits 30 seconds
# here rather than 7 days (TEST_SLOW_SECONDS, local sites only), so the test sees it take effect.
# Bob's group (G) follows Ann to her new site.
run_move() { local slow="--var TEST_SLOW_SECONDS:30"; EXTRA_A="$slow" EXTRA_B="$slow" EXTRA_C="$slow" EXTRA_G="$slow" three_sites move.mjs group; }
run_selfhosted() { # a self-hosted site (A, HOSTING=self: src/hosting.js) next to one on Cloudflare (B), and a group's site
  local close="--var TEST_CLOSE_SECONDS:10" # a closed group goes 10 seconds after, here (groups.js)
  EXTRA_A="--var HOSTING:self $close" EXTRA_B="--var TEST_SELF_HOSTED:http://localhost:8787" EXTRA_G="$close" three_sites selfhosted.mjs group
  suite selfhosttools.mjs # the server itself (selfhost/): workerd, its router and tools, and new-group
}
run_notifications() { # notifications on the owner's devices (src/push.js), their encryption (src/webpush.js), the app
  echo "== webpush"
  (cd "$WORKER" && node test/webpush.mjs) | grep -v '^PASS'; [ "${PIPESTATUS[0]}" = 0 ] || FAILED=1
  echo "== sqlite" # the database layer's whole numbers (src/sqlite.js), and the one-off move into the site's object
  (cd "$WORKER" && node test/sqlite.mjs) | grep -v '^PASS'; [ "${PIPESTATUS[0]}" = 0 ] || FAILED=1
  (cd "$WORKER" && node --no-warnings test/sitecopy.mjs) | grep -v '^PASS'; [ "${PIPESTATUS[0]}" = 0 ] || FAILED=1
  (cd "$WORKER" && node --no-warnings test/triggers.mjs) | grep -v '^PASS'; [ "${PIPESTATUS[0]}" = 0 ] || FAILED=1
  echo "== identities" # an identity's address is believed only once fetched from there (security review 2026-11 H1)
  (cd "$WORKER" && node --no-warnings test/identities.mjs) | grep -v '^PASS'; [ "${PIPESTATUS[0]}" = 0 ] || FAILED=1
  three_sites notifications.mjs
}
# A closed group goes 10 seconds after, here, rather than 30 days (TEST_CLOSE_SECONDS, local sites only: groups.js).
run_groups() {
  local close="--var TEST_CLOSE_SECONDS:10"
  EXTRA_A="$close" EXTRA_B="$close" EXTRA_C="$close" EXTRA_G="$close" three_sites groups.mjs group
}
run_polls() { three_sites polls.mjs group; }
run_mentions() { three_sites mentions.mjs group; }
run_safety() { three_sites safety.mjs group; } # docs/safety-plan.md: removing comments, comments off, mute
# Daily limits (src/allowances.js, docs/signed-conversations.md step 8), small enough to reach (TEST_LIMITS, local sites
# only: limits.js): Bob's site, 40 calls a caller and a day of 30 seconds; Cat's, 3 records a writer and 2 notices from
# one writer (1 to the phone); the group's, 3 records a member.
run_limits() {
  EXTRA_B="--var TEST_LIMITS:calls=40 --var TEST_DAY_SECONDS:30" EXTRA_C="--var TEST_LIMITS:records=3,notices=2,pushes=1" \
    EXTRA_G="--var TEST_LIMITS:records=3" three_sites limits.mjs group
}
run_events() { three_sites events.mjs group; }
# Who sees a post: chosen friends, Only me, and friend lists (src/friendlists.js).
run_audiences() { three_sites audiences.mjs; }
# Older posts (a friend's from their site, Home, Posts), and groups' posts on Home.
run_older() { three_sites older.mjs group; }
# Likes: one kind, signed, kept apart, seen only by whoever wrote what's liked (src/likes.js).
run_likes() { three_sites likes.mjs group; }
# Birthdays: the owner's signed say-so, one words-free post on the day, wishes together (src/birthdays.js).
run_birthdays() { three_sites birthdays.mjs; }
# Labels on posts, the owner's and a group's (public/static/labels.js), and the diary.
run_labels() { three_sites labels.mjs group; }
# Pinned posts in groups (groups.js POST /_group/admin/pin).
run_pinned() { three_sites pinned.mjs group; }
# A group's Photos and shared albums (PROTOCOL.md 10.16).
run_groupphotos() { three_sites groupphotos.mjs group; }
# A hostile friend's site and group's site (hostile.mjs): Bob's site (8798) and the group's (8800) behind hostile.mjs's
# proxy on 8788 and 8790, the addresses they're known by, which twists what they answer Ann's site (8787).
run_hostile() {
  stop
  for site in 8787:A 8798:B 8800:G; do
    local port="${site%%:*}" name="${site##*:}" mode="--var SETUP_CODE:local-test-setup-code"
    if [ "$name" = G ]; then mode="--var GROUP_KEY:local-test-group-key"; fi
    rm -rf "$OUT/state$name"
    (cd "$WORKER" && "$WRANGLER" dev --name "afterwrd-$port" --port "$port" --ip 127.0.0.1 --inspector-port $((port + 500)) \
      --persist-to "$OUT/state$name" $mode $CHECKS --var ALLOW_LOCAL_SITES:1 --var TEST_VERSION_AT:2026-01-01T00:00:00Z > "$OUT/dev$port.log" 2>&1 &)
  done
  wait_for 8787 && wait_for 8798 && wait_for 8800
  suite hostile.mjs "$PHOTOS" "$OUT/stateA" "$OUT/stateB" "$OUT/stateG"
  halt "wrangler dev --name afterwrd-87" "wrangler dev --name afterwrd-88"
}
# Hosts that misbehave (docs/signed-conversations.md step 9a): Cat's site checks what she sent with a "day" of 8 seconds.
run_hosts() { EXTRA_C="--var TEST_SENT_SECONDS:8" three_sites hosts.mjs group; }
# Updating from an earlier afterwrd 2 release (upgrade.mjs): Ann's site, Bob's and a group's Worker on that release's
# code (a worktree of its tag), then all three on this code, with the same databases.
run_upgrade() { # $1: an earlier release's tag (default v2.6.1)
  local tag="${1:-v2.6.1}"
  rm -rf "$OUT/old"
  git -C "$WORKER" worktree add -q --detach "$OUT/old" "$tag" || { FAILED=1; return; }
  ln -s "$WORKER/node_modules" "$OUT/old/worker/node_modules"
  stop
  for site in 8787:A 8788:B 8790:G; do rm -rf "$OUT/state${site##*:}"; done
  upgrade_sites "$OUT/old/worker"
  suite upgrade.mjs before "$PHOTOS" "$OUT/stateA" "$OUT/stateB" "$OUT/stateG"
  halt "wrangler dev --name afterwrd-87"
  upgrade_sites "$WORKER"
  suite upgrade.mjs after "$PHOTOS" "$OUT/stateA" "$OUT/stateB" "$OUT/stateG"
  halt "wrangler dev --name afterwrd-87"
  git -C "$WORKER" worktree remove --force "$OUT/old"
}
upgrade_sites() { # $1: the code's folder
  for site in 8787:A 8788:B 8790:G; do
    local port="${site%%:*}" name="${site##*:}" mode="--var SETUP_CODE:local-test-setup-code"
    if [ "$name" = G ]; then mode="--var GROUP_KEY:local-test-group-key"; fi
    (cd "$1" && "$WRANGLER" dev --name "afterwrd-$port" --port "$port" --ip 127.0.0.1 --inspector-port $((port + 500)) \
      --persist-to "$OUT/state$name" $mode $CHECKS --var ALLOW_LOCAL_SITES:1 --var TEST_VERSION_AT:2026-01-01T00:00:00Z > "$OUT/dev$port.log" 2>&1 &)
  done
  wait_for 8787 && wait_for 8788 && wait_for 8790
}
run_central() { # the installer at install.afterwrd.app, on 8791, with stand-ins on 8797 and 8799 (central.mjs runs them)
  stop
  (cd "$WORKER" && "$WRANGLER" dev -c central/wrangler.jsonc --port 8791 --ip 127.0.0.1 --infer-origin-from-routes=false --var ALLOW_LOCAL_SITES:1 \
    --var OAUTH_TOKEN_URL:http://127.0.0.1:8799/token --var CLOUDFLARE_API_URL:http://127.0.0.1:8799/client/v4 \
    --var RELEASES_ROOT:http://127.0.0.1:8799/releases --var TEST_SITE_URL:http://127.0.0.1:8797 \
    --var SIGNATURES_URL:http://127.0.0.1:8799/signatures --var TEST_RELEASE_KEY:H1DwXVvwn1lXX22JrLZPLTs+Gh5c1QcWFyqbVDWXbe0= > "$OUT/central.log" 2>&1 &)
  wait_for 8791
  suite central.mjs
  suite relay.mjs # afterwrd.app's Connect page, served by the installer's Worker, everything around it stood in for
  halt "wrangler dev -c central"
}
run_recover() { # getting back in without a passkey (recover.js): one site, a stand-in for Cloudflare on 8799 (recover.mjs runs it)
  fresh --var ALLOW_LOCAL_SITES:1 --var OAUTH_TOKEN_URL:http://127.0.0.1:8799/token \
    --var CLOUDFLARE_API_URL:http://127.0.0.1:8799/client/v4 --var TEST_SUBDOMAIN:ann \
    --var TEST_VERSION_ID:22222222-2222-4222-8222-222222222222
  suite recover.mjs; stop
}
run_auto() { # automatic updates: one site, the daily run started by /__scheduled, stand-ins on 8799 (auto.mjs runs them)
  fresh --test-scheduled --var ALLOW_LOCAL_SITES:1 --var OAUTH_TOKEN_URL:http://127.0.0.1:8799/token \
    --var CLOUDFLARE_API_URL:http://127.0.0.1:8799/client/v4 --var RELEASES_URL:http://127.0.0.1:8799/releases \
    --var SIGNATURES_URL:http://127.0.0.1:8799/signatures --var TEST_HEALTH_URL:http://127.0.0.1:8799/health --var TEST_HEALTH_MS:1500 \
    --var TEST_WORKER:0123456789abcdef0123456789abcdef:localhost --var TEST_RELEASE_KEY:H1DwXVvwn1lXX22JrLZPLTs+Gh5c1QcWFyqbVDWXbe0= \
    --var TEST_SIGNATURE2_FROM:5
  suite auto.mjs; stop
}
run_friendchecks() { # friends' automatic checks (src/friendchecks.js): Ann's site (A, 8787) lets friends check it, Sam's
  # (B, 8788) checks it in its daily run (/__scheduled); stand-ins on 8799 for Cloudflare, GitHub and the signatures
  stop
  local common="--var ALLOW_LOCAL_SITES:1 --var TEST_VERSION_AT:2026-01-01T00:00:00Z --var OAUTH_TOKEN_URL:http://127.0.0.1:8799/token
    --var CLOUDFLARE_API_URL:http://127.0.0.1:8799/client/v4 --var RELEASES_URL:http://127.0.0.1:8799/releases
    --var SIGNATURES_URL:http://127.0.0.1:8799/signatures --var TEST_RELEASE_KEY:H1DwXVvwn1lXX22JrLZPLTs+Gh5c1QcWFyqbVDWXbe0=
    --var TEST_SIGNATURE2_FROM:1 --var TEST_SUBDOMAIN:ann"
  for site in 8787:A 8788:B; do
    local port="${site%%:*}" name="${site##*:}" extra=""
    if [ "$name" = B ]; then extra="--test-scheduled --var TEST_WORKER:0123456789abcdef0123456789abcdef:samsite --var TEST_CHECK_EVERYONE:1"; fi
    rm -rf "$OUT/state$name"
    # shellcheck disable=SC2086
    (cd "$WORKER" && "$WRANGLER" dev --name "afterwrd-$port" --port "$port" --ip 127.0.0.1 --inspector-port $((port + 500)) \
      --persist-to "$OUT/state$name" --var SETUP_CODE:local-test-setup-code $CHECKS $common $extra > "$OUT/dev$port.log" 2>&1 &)
  done
  wait_for 8787 && wait_for 8788
  suite friendchecks.mjs "$OUT/stateA" "$OUT/stateB"
  halt "wrangler dev --name afterwrd-87"
}
run_screenshots() { three_sites screenshots.mjs group; } # the README's pictures, in docs/screenshots (not a test)
run_forged() { # everything without a browser (test/quick.sh): logic, hostile input, keys, records and lists, checks
  "$WORKER/test/quick.sh" || FAILED=1
}

if [ $# -eq 0 ]; then set -- core fresh albums notifications update auto friendchecks feed move groups polls mentions safety limits events audiences older likes birthdays labels pinned groupphotos hostile upgrade hosts selfhosted recover central forged; fi
RUN_START=$SECONDS
while [ $# -gt 0 ]; do
  name="$1"; t0=$SECONDS
  case "$1" in
    upgrade) if [[ "${2:-}" =~ ^v[0-9] ]]; then shift; run_upgrade "$1"; else run_upgrade; fi ;;
    core|fresh|albums|update|auto|friendchecks|feed|move|groups|recover|central|forged|screenshots|notifications|polls|mentions|safety|limits|events|audiences|older|likes|birthdays|labels|pinned|groupphotos|hostile|hosts|selfhosted) "run_$1" ;;
    *) echo "Unknown suite: $1" >&2; FAILED=1 ;;
  esac
  echo "$name: $((SECONDS - t0))s" >> "$TIMES/summary.txt"
  shift
done
echo "everything: $((SECONDS - RUN_START))s" >> "$TIMES/summary.txt"

if [ "$FAILED" = 0 ]; then echo "All passed."; else echo "Something failed (see above; logs and screenshots are in $OUT)."; fi
exit "$FAILED"
