#!/usr/bin/env bash
# afterwrd's end-to-end tests: real local copies of the site (wrangler dev) driven by Chrome, with a virtual
# passkey authenticator. See README.md.
#   npm run test:e2e                     everything except upgrade
#   npm run test:e2e -- <suite>…         some (README.md lists every suite and what it covers)
#   npm run test:e2e -- upgrade v0.17.0  an older release's site (0.17.0 or later), upgraded in place to this code
#   npm run test:e2e -- crossover v0.58.2  three sites and a group on afterwrd 1, all brought over to this code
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
restore() {
  pkill -f "wrangler dev --port 87" 2>/dev/null
  pkill -f "wrangler dev --name afterwrd-87" 2>/dev/null
  pkill -f "wrangler dev --name afterwrd-88" 2>/dev/null
  pkill -f "wrangler dev -c central" 2>/dev/null
  sleep 1
  cp "$OUT/package.json.saved" "$WORKER/package.json"
  rm -rf "$WORKER/.wrangler/state"
  if [ -d "$OUT/saved-state" ]; then mkdir -p "$WORKER/.wrangler"; mv "$OUT/saved-state" "$WORKER/.wrangler/state"; fi
  if [ -d "$OUT/old" ]; then git -C "$WORKER" worktree remove --force "$OUT/old" 2>/dev/null; fi
}
trap restore EXIT

# Every page's data is checked as it's made (src/util.js pageData): plain, and never carrying a key.
CHECKS="--var CHECK_PAGE_DATA:1 ${TEST_VARS:-}" # TEST_VARS: settings for every test site, e.g. "--var TEST_DB_DELAY:15"
wait_for() { for _ in $(seq 1 90); do curl -s -o /dev/null "http://localhost:$1/_auth/login" && return 0; sleep 1; done; echo "Site on $1 didn't start" >&2; return 1; }
start() { # [code dir] [extra wrangler args…] — one fresh site on 8787
  local dir="$WORKER"
  if [ "${1:-}" != "" ] && [ -d "$1" ]; then dir="$1"; shift; fi
  (cd "$dir" && "$WRANGLER" dev --port 8787 --ip 127.0.0.1 --var SETUP_CODE:local-test-setup-code $CHECKS "$@" > "$OUT/dev.log" 2>&1 &)
  wait_for 8787
}
stop() { pkill -f "wrangler dev --port 8787" 2>/dev/null; sleep 2; }
fresh() { stop; rm -rf "$WORKER/.wrangler/state"; start "$@"; }
suite() { echo "== $1"; (cd "$HERE" && node "$@") | grep -v '^PASS' ; [ "${PIPESTATUS[0]}" = 0 ] || FAILED=1; }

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
  fresh --var UPDATE_TOKEN:test-token-not-real; suite update-ui.mjs remembered; stop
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
  pkill -f "wrangler dev --name afterwrd-87" 2>/dev/null
  pkill -f "wrangler dev -c central" 2>/dev/null; sleep 2
}
# Ann's site checks what she sent with a "day" of 8 seconds (TEST_SENT_SECONDS, local sites only: sentchecks.js).
run_feed() { EXTRA_A="--var TEST_SENT_SECONDS:8" three_sites feed.mjs; }
# A whole site moved to a new one, with its identity (src/move.js, src/movein.js): a change of address waits 90 seconds
# here rather than 7 days (TEST_SLOW_SECONDS, local sites only), so the test sees it take effect.
# Bob's group (G) follows Ann to her new site.
run_move() { local slow="--var TEST_SLOW_SECONDS:90"; EXTRA_A="$slow" EXTRA_B="$slow" EXTRA_C="$slow" EXTRA_G="$slow" three_sites move.mjs group; }
run_selfhosted() { # a self-hosted site (A, HOSTING=self: src/hosting.js) next to one on Cloudflare (B), and a group's site
  local close="--var TEST_CLOSE_SECONDS:30" # a closed group goes 30 seconds after, here (groups.js)
  EXTRA_A="--var HOSTING:self $close" EXTRA_B="--var TEST_SELF_HOSTED:http://localhost:8787" EXTRA_G="$close" three_sites selfhosted.mjs group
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
# A closed group goes 30 seconds after, here, rather than 30 days (TEST_CLOSE_SECONDS, local sites only: groups.js).
run_groups() {
  local close="--var TEST_CLOSE_SECONDS:30"
  EXTRA_A="$close" EXTRA_B="$close" EXTRA_C="$close" EXTRA_G="$close" three_sites groups.mjs group
}
run_polls() { three_sites polls.mjs group; }
run_mentions() { three_sites mentions.mjs group; }
run_safety() { three_sites safety.mjs group; } # docs/safety-plan.md: removing comments, comments off, mute
# Daily limits (src/allowances.js, docs/signed-conversations.md step 8), small enough to reach (TEST_LIMITS, local sites
# only: limits.js): Bob's site, 40 calls a caller and a day of 90 seconds; Cat's, 3 records a writer and 2 notices from
# one writer (1 to the phone); the group's, 3 records a member.
run_limits() {
  EXTRA_B="--var TEST_LIMITS:calls=40 --var TEST_DAY_SECONDS:90" EXTRA_C="--var TEST_LIMITS:records=3,notices=2,pushes=1" \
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
  pkill -f "wrangler dev --name afterwrd-87" 2>/dev/null; pkill -f "wrangler dev --name afterwrd-88" 2>/dev/null; sleep 2
}
# Hosts that misbehave (docs/signed-conversations.md step 9a): Cat's site checks what she sent with a "day" of 8 seconds.
run_hosts() { EXTRA_C="--var TEST_SENT_SECONDS:8" three_sites hosts.mjs group; }
run_central() { # the installer at install.afterwrd.app, on 8791, with stand-ins on 8797 and 8799 (central.mjs runs them)
  stop
  (cd "$WORKER" && "$WRANGLER" dev -c central/wrangler.jsonc --port 8791 --ip 127.0.0.1 --infer-origin-from-routes=false --var ALLOW_LOCAL_SITES:1 \
    --var OAUTH_TOKEN_URL:http://127.0.0.1:8799/token --var CLOUDFLARE_API_URL:http://127.0.0.1:8799/client/v4 \
    --var RELEASES_ROOT:http://127.0.0.1:8799/releases --var TEST_SITE_URL:http://127.0.0.1:8797 \
    --var SIGNATURES_URL:http://127.0.0.1:8799/signatures --var TEST_RELEASE_KEY:H1DwXVvwn1lXX22JrLZPLTs+Gh5c1QcWFyqbVDWXbe0= > "$OUT/central.log" 2>&1 &)
  wait_for 8791
  suite central.mjs
  suite relay.mjs # afterwrd.app's Connect page, served by the installer's Worker, everything around it stood in for
  pkill -f "wrangler dev -c central" 2>/dev/null; sleep 1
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
  pkill -f "wrangler dev --name afterwrd-87" 2>/dev/null; sleep 2
}
run_screenshots() { three_sites screenshots.mjs group; } # the README's pictures, in docs/screenshots (not a test)
run_forged() { # everything without a browser (test/quick.sh): logic, hostile input, keys, records and lists, checks
  "$WORKER/test/quick.sh" || FAILED=1
}
# Groups from afterwrd 1 carried over (step 10d): three people's sites and a group's own Worker on an older release, then
# all four on this code, with the same databases.
crossover_sites() { # $1: the code's folder; then any more wrangler settings for every site
  local dir="$1"; shift
  for site in 8787:A 8788:B 8789:C 8790:G; do
    local port="${site%%:*}" name="${site##*:}" mode="--var SETUP_CODE:local-test-setup-code"
    if [ "$name" = G ]; then mode="--var GROUP_KEY:local-test-group-key"; fi
    (cd "$dir" && "$WRANGLER" dev --name "afterwrd-$port" --port "$port" --ip 127.0.0.1 --inspector-port $((port + 500)) \
      --persist-to "$OUT/stateX$name" $mode "$@" --var ALLOW_LOCAL_SITES:1 --var TEST_VERSION_AT:2026-01-01T00:00:00Z > "$OUT/dev$port.log" 2>&1 &)
  done
  wait_for 8787 && wait_for 8788 && wait_for 8789 && wait_for 8790
}
run_crossover() { # $1: an older release tag
  local tag="$1"
  rm -rf "$OUT/old" "$OUT/stateXA" "$OUT/stateXB" "$OUT/stateXC" "$OUT/stateXG"
  git -C "$WORKER" worktree add -q --detach "$OUT/old" "$tag" || { FAILED=1; return; }
  ln -s "$WORKER/node_modules" "$OUT/old/worker/node_modules"
  local states="$OUT/stateXA $OUT/stateXB $OUT/stateXC $OUT/stateXG"
  crossover_sites "$OUT/old/worker" && suite crossover.mjs before $states
  pkill -f "wrangler dev --name afterwrd-87" 2>/dev/null; sleep 2
  crossover_sites "$WORKER" $CHECKS && suite crossover.mjs after $states
  pkill -f "wrangler dev --name afterwrd-87" 2>/dev/null; sleep 2
  git -C "$WORKER" worktree remove --force "$OUT/old"
}

run_upgrade() { # $1: an older release tag
  local tag="$1"
  rm -rf "$OUT/old" "$OUT/stateU"
  git -C "$WORKER" worktree add -q --detach "$OUT/old" "$tag" || { FAILED=1; return; }
  ln -s "$WORKER/node_modules" "$OUT/old/worker/node_modules"
  stop
  (cd "$OUT/old/worker" && "$WRANGLER" dev --port 8787 --ip 127.0.0.1 --persist-to "$OUT/stateU" --var SETUP_CODE:local-test-setup-code > "$OUT/dev.log" 2>&1 &)
  wait_for 8787; suite upgrade.mjs before "$PHOTOS" "$OUT/fake-export.zip"; stop
  (cd "$WORKER" && "$WRANGLER" dev --port 8787 --ip 127.0.0.1 --persist-to "$OUT/stateU" --var SETUP_CODE:local-test-setup-code $CHECKS > "$OUT/dev.log" 2>&1 &)
  wait_for 8787; suite upgrade.mjs after "$PHOTOS" "$OUT/fake-export.zip"; stop
  git -C "$WORKER" worktree remove --force "$OUT/old"
}

if [ $# -eq 0 ]; then set -- core fresh albums notifications update auto friendchecks feed move groups polls mentions safety limits events audiences older likes birthdays labels pinned groupphotos hostile hosts selfhosted recover central forged; fi
while [ $# -gt 0 ]; do
  case "$1" in
    core|fresh|albums|update|auto|friendchecks|feed|move|groups|recover|central|forged|screenshots|notifications|polls|mentions|safety|limits|events|audiences|older|likes|birthdays|labels|pinned|groupphotos|hostile|hosts|selfhosted) "run_$1" ;;
    upgrade) shift; run_upgrade "${1:?give an older release tag, e.g. v0.12.0}" ;;
    crossover) shift; run_crossover "${1:?give an older release tag, e.g. v0.58.2}" ;;
    *) echo "Unknown suite: $1" >&2; FAILED=1 ;;
  esac
  shift
done

if [ "$FAILED" = 0 ]; then echo "All passed."; else echo "Something failed (see above; logs and screenshots are in $OUT)."; fi
exit "$FAILED"
