#!/bin/bash
# Mac command-line checks of the same Swift adapter and generated Rust group.
# Compile the generated iOS group's Rust sources for these macOS checks.
set -euo pipefail
cd "$(dirname "$0")/.."
kit="${JOTKIT_ROOT:-$PWD/../../../jotkit}"
export CARGO_TARGET_DIR="${CARGO_TARGET_DIR:-$PWD/build/target}"
export JOT_WIRE_CONFIG="$PWD/build/ios-sim-app/JotApp.app/JotWire.json"
if [[ ! -s "$JOT_WIRE_CONFIG" ]]; then echo "Build the app first with ios/build.sh" >&2; exit 1; fi
cargo rustc --offline --locked --manifest-path build/ios-sim-app/Cargo.toml --lib --crate-type staticlib
mkdir -p build/check
common=(-target "$(uname -m)-apple-macosx14.0" -swift-version 6 -warnings-as-errors -parse-as-library
  -import-objc-header "$kit/host/jotkit.h" "$kit/apple/JotModel.swift" "$kit/apple/JotStorage.swift"
  "$CARGO_TARGET_DIR/debug/libjot_main.a")
tests=(nativeStore nativeBindings nativeClient nativeSessions nativeTLS nativeDrafts nativeViews)
if [[ "${1:-}" == "--recovery" ]]; then
  tests=(nativeRecovery)
  if [[ -z "${FIELDDAY_SERVER:-}" ]]; then
    cargo build --locked --offline --manifest-path server/Cargo.toml --features server-ui
    export FIELDDAY_SERVER="$CARGO_TARGET_DIR/debug/fieldday-server"
  fi
fi
for test in "${tests[@]}"; do
  xcrun --sdk macosx swiftc "${common[@]}" "$kit"/apple/{JotWireConfiguration,JotWireStore,JotWireClient,JotAtlas,JotScene,JotBuilding,JotRemotePage,JotRemoteView}.swift \
    "$kit/tests/fieldday/$test.swift" -o "build/check/$test"
  if [[ "$test" == nativeTLS ]]; then
    /usr/bin/python3 "$kit/tests/fieldday/nativeTLS.py" "build/check/$test"
  elif [[ "$test" == nativeRecovery ]]; then
    FIELDDAY_NATIVE_RECOVERY="$PWD/build/check/$test" node tests/recovery.cjs
    exit 0
  else
    "build/check/$test"
  fi
done
xcrun --sdk macosx swiftc "${common[@]}" "$kit"/apple/{JotStyle,JotView,JotControls,JotCarousel,JotField}.swift \
  "$kit/tests/appleTable.swift" -o build/check/tables
build/check/tables
