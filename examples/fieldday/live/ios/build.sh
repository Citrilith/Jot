#!/bin/bash
# Convenience wrapper for the local demo server, browser and generated iOS app.
set -euo pipefail
cd "$(dirname "$0")/.."
export CARGO_TARGET_DIR="${CARGO_TARGET_DIR:-$PWD/build/target}"
jot="${JOT:-$(command -v jot || true)}"
if [[ -z "$jot" || "$jot" == /usr/bin/jot ]]; then
  echo "Set JOT to the native Jot CLI." >&2
  exit 1
fi
flags=(--release --target ios-sim-app --wire-policy policy.rs)
case "${1:-}" in
  --reuse) flags+=(--offline) ;;
  --offline) flags+=(--offline); python3 build.py --offline ;;
  "") python3 build.py ;;
  *) echo 'Usage: ios/build.sh [--offline|--reuse]' >&2; exit 2 ;;
esac
"$jot" build . "${flags[@]}"
app=build/ios-sim-app/JotApp.app
codesign --verify --strict "$app"
test -s "$app/JotWire.json"
cmp "$app/JotNavigation.json" build/screen/JotNavigation.json
otool -L "$app/JotApp" > build/ios-sim-app/dependencies.txt
if grep -E 'WebKit|JavaScriptCore|Flutter' build/ios-sim-app/dependencies.txt; then exit 1; fi
