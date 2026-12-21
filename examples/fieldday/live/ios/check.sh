#!/bin/bash
# Mac command-line checks of the same Swift adapter and generated Rust group.
# Build the group first with python3 build.py or ios/build.sh.
set -euo pipefail
cd "$(dirname "$0")/.."
kit="${JOTKIT_ROOT:-$PWD/../../../jotkit}"
export CARGO_TARGET_DIR="${CARGO_TARGET_DIR:-$PWD/build/target}"
cargo rustc --offline --locked --manifest-path build/Cargo.toml --lib --crate-type staticlib
mkdir -p build/check
common=(-target "$(uname -m)-apple-macosx14.0" -swift-version 6 -warnings-as-errors -parse-as-library
  -import-objc-header "$kit/host/jotkit.h" "$kit/apple/JotModel.swift" "$kit/apple/JotStorage.swift"
  "$CARGO_TARGET_DIR/debug/libfieldday_group.a")
for test in nativeStore nativeBindings; do
  xcrun --sdk macosx swiftc "${common[@]}" ios/FielddayStore.swift "tests/$test.swift" -o "build/check/$test"
  "build/check/$test"
done
xcrun --sdk macosx swiftc "${common[@]}" "$kit"/apple/{JotStyle,JotView,JotControls,JotCarousel,JotField}.swift \
  "$kit/tests/appleTable.swift" -o build/check/tables
build/check/tables
