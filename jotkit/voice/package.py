"""Build an unpaired Apple silicon demo from an explicit list of files."""
import json
import os
from pathlib import Path
import re
from shutil import copyfile, copymode
import subprocess
import tempfile
from zipfile import ZipFile, ZIP_DEFLATED

os.chdir(Path(__file__).resolve().parent)


def run(*args):
    return subprocess.check_output(args, text=True).strip()


def package(dest):
    def copy(src, target=None, example_id=False):
        src = Path(src)
        if not src.is_file() or src.is_symlink():
            raise ValueError(f"Missing or unexpected release input: {src}")
        output = dest / (target or src)
        output.parent.mkdir(exist_ok=True, parents=True)
        if example_id:
            text = src.read_text()
            if "dev.jotkit.voice.preview" not in text:
                raise ValueError(f"Check bundle ID in {src}")
            output.write_text(text.replace("dev.jotkit.voice.preview", "dev.jotkit.voice.example"))
        else:
            copyfile(src, output)
            copymode(src, output)

    for path in ("START.md", "Set-Up-Soniox.command", "Check-Soniox.command",
                 "Start-Browser-Voice.command", "server/Cargo.toml", "server/Cargo.lock",
                 "screen/main.jot", "screen/jotkit.json", "screen/surface.jots"):
        copy(path)
    for name in ("config.rs", "demo.rs", "main.rs", "omnio.rs", "screen.rs", "tests.rs", "tls.rs",
                 "schema.json", "initial.json", "instructions.txt"):
        copy("server/src/" + name)
    for name in ("jot-voice", "Jot Voice.html"):
        copy("build/" + name, name)
    for name in ("VoiceApp.swift", "VoiceAudio.swift", "VoiceLink.swift", "VoiceTrust.swift",
                 "JotModel.swift", "JotView.swift", "JotStyle.swift", "JotCarousel.swift",
                 "JotControls.swift", "JotField.swift", "jotkit.h", "Example.json"):
        copy("build/ios/App/" + name, "iOS/App/" + name)
    for name in ("Contents.json", "AppIcon.appiconset/Contents.json", "AppIcon.appiconset/Jot.png",
                 "Jot.imageset/Contents.json", "Jot.imageset/Jot-light.svg", "Jot.imageset/Jot-dark.svg"):
        copy("build/ios/Artwork.xcassets/" + name, "iOS/Artwork.xcassets/" + name)
    for target in ("iphoneos", "iphonesimulator"):
        lib = f"Model/{target}/libjot.a"
        copy("build/ios/" + lib, "iOS/" + lib)
    project = "JotVoice.xcodeproj/"
    for name in ("project.yml", project + "project.pbxproj", project + "project.xcworkspace/contents.xcworkspacedata"):
        copy("build/ios/" + name, "iOS/" + name, example_id=not name.endswith("xcworkspacedata"))

    copy("../../LICENSE", "LICENSE")
    copy("../citrilith/inter-license.txt", "Notices/Inter.txt")
    copy("../citrilith/icons/LICENSE.txt", "Notices/Tabler.txt")
    system = Path(run("rustc", "--print", "sysroot")) / "share/doc/rust"
    copy(system / "COPYRIGHT-library.html", "Notices/Rust-library.html")
    for item in (system / "licenses").rglob("*"):
        if item.is_file():
            copy(item, "Notices/Rust-licenses/" + str(item.relative_to(system / "licenses")))
    seen = set()
    for package_name, platform in [("server", "aarch64-apple-darwin"), ("offline", "wasm32-unknown-unknown"),
                                   ("offline", "aarch64-apple-ios"), ("build/web", "wasm32-unknown-unknown")]:
        graph = json.loads(run("cargo", "metadata", "--format-version", "1", "--locked", "--offline",
                               "--filter-platform", platform, "--manifest-path", package_name + "/Cargo.toml"))
        for pkg in graph["packages"]:
            if not pkg["source"] or pkg["id"] in seen:
                continue
            seen.add(pkg["id"])
            folder = Path(pkg["manifest_path"]).parent
            files = [item for item in folder.iterdir()
                     if item.is_file() and re.match("^(LICENSE|COPYRIGHT|NOTICE|UNLICENSE)", item.name, re.I)]
            if not files:
                raise ValueError(f"Missing notices for {pkg['name']}")
            for item in files:
                copy(item, f"Notices/{pkg['name']}-{pkg['version']}/{item.name}")


def check(path):
    if path.is_symlink() or path.name in {"Live.json", "Pairing.json", "embedded.mobileprovision"}:
        raise ValueError(f"Personal file in release: {path.name}")
    if path.suffix in {".key", ".cer", ".pem", ".p12", ".mobileprovision"}:
        raise ValueError(f"Signing data in release: {path.name}")
    data = path.read_bytes()
    if any(t in data for t in (b"/Users/", b"BEGIN PRIVATE KEY", b"BEGIN RSA PRIVATE KEY",
                               b"dev.jotkit.voice.preview", b"DEVELOPMENT_TEAM =")):
        raise ValueError(f"Unwanted local metadata in {path.name}")


if __name__ == "__main__":
    archive = Path("build/Jot-Voice.zip")
    with tempfile.TemporaryDirectory(dir="build") as tmp:
        out = Path(tmp) / "Jot Voice"
        package(out)
        with ZipFile(Path(tmp) / archive.name, "x", ZIP_DEFLATED, compresslevel=9) as z:
            for path in sorted(out.rglob("*")):
                if path.is_file():
                    check(path)
                    z.write(path, path.relative_to(tmp))
        (Path(tmp) / archive.name).replace(archive)
    print(f"{archive} · {archive.stat().st_size:,} bytes")
