#!/usr/bin/env bash
# afterwrd's quick tests: everything that needs no browser and no running site, in under a minute. The pure logic
# (test/e2e/logic.mjs), hostile input through the real parsing code (forged.mjs), keys and identities (keys.mjs), records
# and lists (lists.mjs), checking a friend's site (sitecheck.mjs), the oldest database a site can update from
# (migrate.mjs), what an outside scan found (scan.mjs), and the database layer, web push's encryption, the database's own triggers, learning identities, that no
# key is in what Download everything gives, the one statement that counts and writes, and connecting to Cloudflare
# (test/*.mjs). Suites that need
# src/ modules node can't import straight are given them by e2e/unit-entry.js, bundled first. Run on every push by
# .github/workflows/check.yml, and as part of `npm run test:e2e -- forged`.
#   npm run test:quick
set -uo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
WORKER="$(cd "$HERE/.." && pwd)"
E2E="$HERE/e2e"
export OUT="${OUT:-$E2E/out}"
export NODE_OPTIONS="${NODE_OPTIONS:-} --disable-warning=ExperimentalWarning"
mkdir -p "$OUT"
FAILED=0
run() { echo "== $1"; (cd "$2" && node --no-warnings "$1") | grep -v '^PASS'; [ "${PIPESTATUS[0]}" = 0 ] || FAILED=1; }

node "$WORKER/scripts/asset-hashes.mjs" # the static file hashes src/base/static.js bundles
"$WORKER/node_modules/.bin/esbuild" "$E2E/unit-entry.js" --bundle --format=esm --platform=node --loader:.json=json \
  --loader:.sql=text --alias:cloudflare:workers="$E2E/workers-stub.js" --outfile="$OUT/bundle.mjs" --log-level=error \
  || { echo "FAIL  the code for the quick tests didn't build (see above)"; exit 1; }
for suite in logic.mjs forged.mjs keys.mjs lists.mjs sitecheck.mjs migrate.mjs scan.mjs; do run "$suite" "$E2E"; done
for suite in test/webpush.mjs test/sqlite.mjs test/triggers.mjs test/identities.mjs test/exports.mjs test/counted.mjs test/forgetting.mjs test/connect.mjs; do run "$suite" "$WORKER"; done

if [ "$FAILED" = 0 ]; then echo "All passed."; else echo "Something failed (see above)."; fi
exit "$FAILED"
