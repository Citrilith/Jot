"""After Fieldday's build.py, ios/build.sh and ios/check.sh on macOS:
python3 jotkit/tests/fieldday/remoteRoundTrip.py

Requires Node, Playwright and Chromium. Set NODE_PATH and CHROMIUM_PATH if
needed. Uses the generated native group and host only, no Simulator or device.
"""

import base64
import hashlib
import json
import os
import platform
import secrets
import select
import shutil
import socket
import subprocess
import sys
import tempfile
import time
import uuid
from contextlib import contextmanager
from pathlib import Path

sys.dont_write_bytecode = True
from nativeTLS import authority, certificate, openssl


tests = Path(__file__).resolve().parent
kit = tests.parents[1]
live = kit.parent / "examples/fieldday/live"
build = live / "build"
server = Path(os.getenv("FIELDDAY_SERVER", build / "fieldday-server")).resolve()
views = sys.argv[1:] == ["--views"]
library = Path(os.getenv("CARGO_TARGET_DIR", build / "target")).resolve() / "debug/libjot_main.a"
host = "127.0.0.1"


def compile_client():
    sources = ["JotModel", "JotStorage", "JotWireStore", "JotWireConfiguration", "JotWireClient", "JotScene", "JotAtlas", "JotBuilding", "JotRemotePage"]
    if views:
        sources.append("JotRemoteView")
    subprocess.run([
        "xcrun", "--sdk", "macosx", "swiftc", "-target", platform.machine() + "-apple-macosx14.0",
        "-swift-version", "6", "-warnings-as-errors", "-parse-as-library",
        "-import-objc-header", kit / "host/jotkit.h",
        *(kit / "apple" / (name + ".swift") for name in sources),
        tests / ("liveViewsJourney.swift" if views else "remoteJourney.swift"), library, "-o", "journey",
    ], check=True, timeout=120)


@contextmanager
def running(*args, **kwargs):
    process = subprocess.Popen(args, **kwargs)
    try:
        yield process
    finally:
        if process.poll() is None:
            process.terminate()
            try:
                process.wait(timeout=5)
            except subprocess.TimeoutExpired:
                process.kill()
                process.wait()


def board():
    state = json.loads(Path("event.json").read_text())
    if state.get("authMode") != "password-v1":
        raise AssertionError("Expected protected state. Rebuild the Fieldday server.")
    return state["board"]


def round_trip(config, origin, spki, passwords):
    # Do not pass the other organizer's password to either client.
    env = {k: v for k, v in os.environ.items() if not k.startswith("FIELDDAY_")}
    if views:
        before = board()
        with running("node", tests / "liveViewsPeer.cjs",
                     env=dict(env, FIELDDAY_TEST_ROOT=str(Path.cwd()), FIELDDAY_TEST_ORIGIN=origin,
                              FIELDDAY_TEST_GUEST=passwords["mira"], FIELDDAY_SPKI=spki)) as peer:
            deadline = time.monotonic() + 25
            while board()["cursor"] == 1:
                if peer.poll() is not None or time.monotonic() >= deadline:
                    raise RuntimeError("No reservation arrived from the browser")
                time.sleep(0.1)
            subprocess.run(["./journey"], timeout=35, check=True,
                           env=dict(env, JOT_WIRE_CONFIG=str(config), FIELDDAY_TEST_ORIGIN=origin,
                                    FIELDDAY_TEST_EVENT=before["event"], FIELDDAY_TEST_PASSWORD=passwords["studio"]))
            if peer.wait(timeout=20):
                raise RuntimeError("Browser did not observe the two transitions")
        after = board()
        owners = sorted(key.split("/", 1)[0] for key in after["receipts"])
        if after["event"] != before["event"] or after["cursor"] != 4 or owners != ["Mira", "Studio", "Studio"]:
            raise RuntimeError("Expected one reservation, one check-in and one undo")
        return
    browser = dict(env, FIELDDAY_URL=origin + "/", FIELDDAY_SPKI=spki,
                   FIELDDAY_PASSWORD=passwords["desk"])
    subprocess.run(["node", live / "tests/remote.cjs"], check=True, timeout=120,
                   env=dict(browser, FIELDDAY_GUEST_PASSWORD=passwords["mira"]))
    before = board()
    if before["cursor"] != 1 or before["receipts"]:
        raise AssertionError("Authentication checks published changes")

    run_id = str(uuid.uuid4()).upper()
    shared = dict(FIELDDAY_TEST_ID=run_id, FIELDDAY_TEST_EVENT=before["event"],
                  FIELDDAY_TEST_ORIGIN=origin)
    ready = Path("ready").resolve()
    with running("node", tests / "remotePeer.cjs",
                 env=dict(browser, **shared, FIELDDAY_READY=str(ready))) as peer:
        deadline = time.monotonic() + 30
        while not ready.exists():
            if peer.poll() is not None or time.monotonic() >= deadline:
                raise RuntimeError("Browser did not reach the live program")
            time.sleep(0.05)
        subprocess.run(["./journey"], check=True, timeout=60,
                       env=dict(env, **shared, FIELDDAY_TEST_PASSWORD=passwords["studio"],
                                JOT_WIRE_CONFIG=str(config)))
        if peer.wait(timeout=20) != 0:
            raise RuntimeError("Browser reply failed")

    after = board()
    owners = sorted(key.split("/", 1)[0] for key in after["receipts"])
    session = next(row for row in after["events"] if row["id"] == 1)
    if (after["event"] != before["event"] or after["cursor"] != 3 or owners != ["Desk", "Studio"]
            or session["place"] != "Grove " + run_id[:8] or session["title"] != "River walk " + run_id[:8]):
        raise AssertionError("Expected one durable change from each organizer on the same event")
    print("PASS  Two HTTPS commits persisted exactly once, one per organizer")


def main():
    schema = Path(os.getenv("FIELDDAY_SCHEMA", build / "ios-sim-app/JotApp.app/JotWire.json")).resolve()
    if not all(path.is_file() for path in (schema, server, library, build / "public/fieldday.wasm")):
        raise SystemExit("Run Fieldday build.py, ios/build.sh and ios/check.sh with the same CARGO_TARGET_DIR first.")
    compile_client()
    ca = authority("root")
    certificate(host)
    public = openssl("x509", "-in", "leaf.crt", "-pubkey", "-noout")
    key = subprocess.run(["/usr/bin/openssl", "pkey", "-pubin", "-outform", "DER"],
                         input=public, capture_output=True, check=True).stdout
    spki = base64.b64encode(hashlib.sha256(key).digest()).decode("ascii")
    passwords = {name: secrets.token_urlsafe(24) for name in ("desk", "studio", "mira")}
    subprocess.run([server, "provision", "--auth-file", "accounts.json"], check=True,
                   input=json.dumps(passwords).encode(), timeout=30)

    with socket.socket() as probe:
        probe.bind((host, 0))
        listen = f"{host}:{probe.getsockname()[1]}"
    origin = "https://" + listen
    config = Path("JotWire.json").resolve()
    config.write_text(json.dumps(dict(json.loads(schema.read_text()), transport="https-v1",
                                      origin=origin, caCertificate=ca, port=0, portVariable="")))
    if views:
        shutil.copytree(live / "views", "views")
        Path("views/edition.txt").unlink(missing_ok=True)
    with running(server, "--site", build / "public", "--data", "event.json", "--listen", listen,
                 *(["--views", "views"] if views else []),
                 "--origin", origin, "--tls-cert", "leaf.crt", "--tls-key", "leaf.key",
                 "--auth-file", "accounts.json", stdout=subprocess.PIPE) as service:
        if (not select.select([service.stdout], [], [], 10)[0]
                or service.stdout.readline().decode().strip() != origin + "/"):
            raise RuntimeError("The isolated HTTPS server failed to start")
        round_trip(config, origin, spki, passwords)


if __name__ == "__main__":
    os.umask(0o077)
    with tempfile.TemporaryDirectory(prefix="fieldday-https-") as directory:
        os.chdir(directory)
        main()
