#!/usr/bin/env bash
# Run the browser test suite in headless Chrome, then check the generated EPUBs.
# Usage: tests/run.sh   (needs Python 3 and Google Chrome or Chromium; EPUBCheck optional)
set -euo pipefail

cd "$(dirname "$0")/.."
PORT="${PORT:-8765}"
CHROME="${CHROME:-}"
if [ -z "$CHROME" ]; then
  for c in "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" google-chrome chromium chromium-browser; do
    if command -v "$c" >/dev/null 2>&1 || [ -x "$c" ]; then CHROME="$c"; break; fi
  done
fi
[ -n "$CHROME" ] || { echo "Chrome or Chromium not found; set CHROME=/path/to/chrome"; exit 2; }

rm -rf tests/out
python3 tests/serve.py "$PORT" >/dev/null 2>&1 &
SERVER=$!
trap 'kill $SERVER 2>/dev/null' EXIT
sleep 1

PROFILE="$(mktemp -d)"
"$CHROME" --headless=new --disable-gpu --no-first-run --user-data-dir="$PROFILE" \
  --virtual-time-budget=60000 --dump-dom "http://localhost:$PORT/tests/?save=1" 2>/dev/null \
  | grep -o '<p id="summary">[^<]*\|class="fail">[^<]*' | sed 's/<p id="summary">/Browser tests: /; s/class="fail">/  /'
rm -rf "$PROFILE"

[ -f tests/out/results.json ] || { echo "Tests did not finish"; exit 1; }
grep -q '"failed": 0' tests/out/results.json || { echo "Browser tests failed"; exit 1; }

echo
python3 tests/check_epub.py tests/out/*.epub

if command -v epubcheck >/dev/null 2>&1; then
  echo
  EC_FAIL=0
  for f in tests/out/*.epub; do
    echo "EPUBCheck: $f"
    if epubcheck -q "$f"; then echo "  no errors or warnings"; else EC_FAIL=1; fi
  done
  [ "$EC_FAIL" = 0 ] || { echo "EPUBCheck reported problems"; exit 1; }
else
  echo
  echo "EPUBCheck not installed; skipped (brew install epubcheck)."
fi
