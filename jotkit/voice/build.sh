#!/bin/bash
# Build the local reference host. The default is an unpaired local demo.
set -euo pipefail
cd "$(dirname "$0")"
root=$PWD
mode=${1:-web}
case "$mode" in
  server|web|ios|test-ios) ;;
  *) echo 'Usage: ./build.sh [server|web|ios|test-ios]' >&2; exit 2 ;;
esac

unset SONIOX_API_KEY JOT_VOICE_PAIR
export CARGO_TARGET_DIR="${CARGO_TARGET_DIR:-$root/build/target}"
mkdir -p "$CARGO_TARGET_DIR" build
CARGO_TARGET_DIR=$(cd "$CARGO_TARGET_DIR" && pwd)
cargo build --manifest-path server/Cargo.toml --release --locked
host="$CARGO_TARGET_DIR/release/jot-voice"
install -m 755 "$host" build/jot-voice
if [[ "$mode" == server ]]; then exit 0; fi

if [[ -z "${JOT:-}" ]]; then
    if [[ -x ../cli/target/release/jot ]]; then
        JOT=../cli/target/release/jot
    else
        echo 'Build the Jot CLI first or set JOT to the compiler executable.' >&2
        exit 1
    fi
fi
"$JOT" check screen
if [[ "$mode" == web ]]; then
    "$JOT" build screen --target web --release -o build/web
    cargo build --manifest-path offline/Cargo.toml --locked --release --target wasm32-unknown-unknown
    cp "$CARGO_TARGET_DIR/wasm32-unknown-unknown/release/jot_voice_demo.wasm" build/web/demo.wasm
    node web/bundle.mjs "build/Jot Voice.html"
    echo 'Start with ./build/jot-voice then open the printed URL.'
    exit 0
fi

# Keep unpaired, simulated and personal installations in different trees.
# Never copy a device .app, user settings or the private signing directory.
dir=build/ios
if [[ "$mode" == test-ios ]]; then dir=build/uitest; fi
test -x "$(command -v xcodegen)" || { echo 'Install XcodeGen for the iOS target.' >&2; exit 1; }
if [[ "$mode" == ios ]]; then
    for f in Pairing.json Live.json VoiceServer.cer; do
        if [[ -e "$dir/App/$f" ]]; then
            echo "The project contains local pairing data. Move it aside before building the unpaired demo." >&2
            exit 1
        fi
    done
fi
mkdir -p "$dir/App" "$dir/Artwork.xcassets/Jot.imageset" "$dir/Artwork.xcassets/AppIcon.appiconset"
cp app/Voice*.swift ../apple/Jot{Model,View,Style,Carousel,Controls,Field}.swift ../host/jotkit.h "$dir/App/"
"$host" --example > "$dir/App/Example.json"
cp app/AppIcon.appiconset/{Contents.json,Jot.png} "$dir/Artwork.xcassets/AppIcon.appiconset/"
cp app/Contents.json "$dir/Artwork.xcassets/"
cp app/Jot.imageset.json "$dir/Artwork.xcassets/Jot.imageset/Contents.json"
for theme in light dark; do
    cp "../citrilith/$theme/Jot.svg" "$dir/Artwork.xcassets/Jot.imageset/Jot-$theme.svg"
done
"$JOT" build screen --target rust -o build/generated
archive() {
    local arch=$1 folder=$2
    mkdir -p "$dir/Model/$folder"
    IPHONEOS_DEPLOYMENT_TARGET=17.0 cargo rustc --manifest-path offline/Cargo.toml --locked \
        --lib --crate-type staticlib --release --target "$arch"
    cp "$CARGO_TARGET_DIR/$arch/release/libjot_voice_demo.a" "$dir/Model/$folder/libjot.a"
}
archive aarch64-apple-ios-sim iphonesimulator
if [[ "$mode" == ios ]]; then
    archive aarch64-apple-ios iphoneos
    cp app/project.yml "$dir/"
else
    mkdir -p "$dir/UITests"
    cp tests/VoiceTests.swift "$dir/UITests/"
    sed -e 's/dev\.jotkit\.voice\.preview/dev.jotkit.test.voicecheck/g' \
        -e '/SWIFT_VERSION:/a\
        SWIFT_ACTIVE_COMPILATION_CONDITIONS: "$(inherited) JOT_TEST_AUDIO"
' app/project.yml > "$dir/project.yml"
    cat tests/ui.yml >> "$dir/project.yml"
    if [[ ! -f "$dir/tls/server.key" ]]; then tests/localhost.sh "$dir/tls"; fi
    cp "$dir/tls/VoiceServer.cer" "$dir/App/"
    echo '{"url":"ws://127.0.0.1:4817/session","token":""}' > "$dir/App/Pairing.json"
    echo '{"url":"wss://127.0.0.1:4818/session","token":"test-only"}' > "$dir/App/Live.json"
fi
(cd "$dir" && xcodegen generate)
echo "$dir/JotVoice.xcodeproj"
