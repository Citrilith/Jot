#!/bin/bash
# Headless packaging regression. No developer team, simulator boot or app launch.
set -euo pipefail
cd "$(dirname "$0")/../.."
jot="${JOT:?Set JOT to the native Jot command}"
tmp=$(mktemp -d "${TMPDIR:-/tmp}/jot-apple.XXXXXXXX")
trap 'rm -rf "$tmp"' EXIT
source_dir="$tmp/Pocket"
mkdir "$source_dir"
cp examples/fieldday/pocket/{main.jot,jotkit.jd} "$source_dir"
sim="$tmp/Simulator Build"
device="$tmp/Device Build"
flags=(--offline --persist)
"$jot" build "$source_dir" --target ios-sim-app "${flags[@]}" -o "$sim"
codesign --verify --strict "$sim/JotApp.app"
xcrun vtool -show-build "$sim/JotApp.app/JotApp" | grep 'platform IOSSIMULATOR'
test -s "$sim/JotApp.app/JotNavigation.json"
"$jot" build "$source_dir" --target ios-project "${flags[@]}" -o "$device"
project="$device/JotApp.xcodeproj"
cmp "$sim/JotApp.app/JotNavigation.json" "$device/JotHost/JotNavigation.json"
grep -q JOT_PERSIST "$device/JotApp.xcconfig"
grep -q JOT_SCOPED_SAVES "$device/JotApp.xcconfig"
echo '// Local signing settings' >> "$project/project.pbxproj"
cp "$project/project.pbxproj" "$tmp/before"
"$jot" build "$source_dir" --target ios-project "${flags[@]}" -o "$device"
cmp "$tmp/before" "$project/project.pbxproj"
xcodebuild -quiet -project "$project" -scheme JotApp -configuration Debug \
  -destination generic/platform=iOS -derivedDataPath "$tmp/Derived" \
  CODE_SIGNING_ALLOWED=NO CODE_SIGNING_REQUIRED=NO build
app="$tmp/Derived/Build/Products/Debug-iphoneos/JotApp.app"
xcrun vtool -show-build "$app/JotApp" | grep 'platform IOS$'
cmp "$app/JotNavigation.json" "$sim/JotApp.app/JotNavigation.json"
test "$(plutil -extract CFBundleDisplayName raw "$app/Info.plist")" = Fieldday

# A rebuild without navigation must not retain the previous menu or persistence.
printf '>> jotkit\n  edition: "0.6"\n  profile: local\n' > "$source_dir/jotkit.jd"
"$jot" build "$source_dir" --target ios-project --offline -o "$device"
test "$(cat "$device/JotHost/JotNavigation.json")" = null
if grep -Eq 'JOT_PERSIST|JOT_SCOPED_SAVES' "$device/JotApp.xcconfig"; then exit 1; fi
cmp "$tmp/before" "$project/project.pbxproj"
"$jot" init "$tmp/basic" --template app --name Checklist
"$jot" build "$tmp/basic" --target ios-sim-app --offline
codesign --verify --strict "$tmp/basic/build/ios-sim-app/JotApp.app"
test ! -e "$tmp/basic/build/ios-sim-app/JotApp.app/JotNavigation.json"
echo "PASS  Independent simulator and device builds, project settings and plain app starter"
