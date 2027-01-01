#!/usr/bin/env bash
# afterwrd's random-input tests (README.md): about a minute. MS: how long each part runs, in thousandths of a second
# (4000). SEED: start from this seed. ONLY: one part. ONCE=1 with both: that one try, with where it failed.
#   npm run test:fuzz
set -uo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"; WORKER="$(cd "$HERE/../.." && pwd)"
export OUT="${OUT:-$HERE/out}"; mkdir -p "$OUT"
[ -f "$WORKER/generated/asset-hashes.json" ] || node "$WORKER/scripts/asset-hashes.mjs"
"$WORKER/node_modules/.bin/esbuild" "$HERE/entry.js" --bundle --format=esm --platform=node --loader:.json=json --loader:.sql=text \
  --alias:cloudflare:workers="$HERE/../e2e/workers-stub.js" --outfile="$OUT/fuzz.mjs" --log-level=error || exit 1
FAILED=0
# Both at once: neither touches anything the other does.
node --no-warnings "$HERE/parsers.mjs" > "$OUT/parsers.txt" 2>&1 & P=$!
node --no-warnings "$HERE/posts.mjs" > "$OUT/posts.txt" 2>&1 || FAILED=1
wait $P || FAILED=1
cat "$OUT/parsers.txt" "$OUT/posts.txt"
exit "$FAILED"
