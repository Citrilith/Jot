#!/bin/bash
# Reuse the exact observed Rust group and native SwiftUI host. No WebView.
set -euo pipefail
cd "$(dirname "$0")/.."
kit="${JOTKIT_ROOT:-$PWD/../../../jotkit}"
export CARGO_TARGET_DIR="${CARGO_TARGET_DIR:-$PWD/build/target}"
export IPHONEOS_DEPLOYMENT_TARGET=17.0
if [[ ${1:-} != --reuse ]]; then
  python3 build.py "$@"
fi
flags=(--locked --offline --release --lib --crate-type staticlib --manifest-path build/Cargo.toml)
rust=aarch64-apple-ios-sim
triple=arm64-apple-ios17.0-simulator
if [[ $(uname -m) == x86_64 ]]; then
  rust=x86_64-apple-ios
  triple=x86_64-apple-ios17.0-simulator
fi
cargo rustc "${flags[@]}" --target "$rust"
app="$PWD/build/ios/Fieldday.app"
mkdir -p "$app"
python3 - "$app" <<'PY'
import plistlib, sys
from pathlib import Path
info = dict(CFBundleName='Fieldday',CFBundleDisplayName='Fieldday',
            CFBundleIdentifier='com.citrilith.fieldday',CFBundleExecutable='Fieldday',
            CFBundleInfoDictionaryVersion='6.0',CFBundleDevelopmentRegion='en',
            CFBundleShortVersionString='0.1',CFBundleVersion='1',CFBundlePackageType='APPL',
            CFBundleSupportedPlatforms=['iPhoneSimulator'],UIDeviceFamily=[1],MinimumOSVersion='17.0',
            LSRequiresIPhoneOS=True,UILaunchScreen={},UISupportedInterfaceOrientations=['UIInterfaceOrientationPortrait'],
            UIApplicationSceneManifest=dict(UIApplicationSupportsMultipleScenes=False,UISceneConfigurations={}))
(Path(sys.argv[1])/'Info.plist').write_bytes(plistlib.dumps(info))
PY
if [[ ! -s build/screen/JotNavigation.json ]]; then
  echo "Missing navigation. Rebuild with a Jot CLI that supports iOS navigation and omit --reuse." >&2
  exit 1
fi
cp build/screen/JotNavigation.json "$app/JotNavigation.json"
units=("$kit"/apple/{JotModel,JotStyle,JotField,JotControls,JotView,JotCarousel,JotNavigation,JotStorage}.swift)
xcrun --sdk iphonesimulator swiftc -swift-version 6 -warnings-as-errors -parse-as-library -module-name Fieldday \
  -sdk "$(xcrun --sdk iphonesimulator --show-sdk-path)" -target "$triple" \
  -import-objc-header "$kit/host/jotkit.h" -Xlinker -dead_strip \
  "${units[@]}" ios/*.swift "$CARGO_TARGET_DIR/$rust/release/libfieldday_group.a" -o "$app/Fieldday"
codesign --force --sign - --timestamp=none "$app"
codesign --verify --strict "$app"
xcrun vtool -show-build "$app/Fieldday"
otool -L "$app/Fieldday" > build/ios/dependencies.txt
if grep -E 'WebKit|JavaScriptCore|Flutter' build/ios/dependencies.txt; then exit 1; fi
echo "Built $app"
