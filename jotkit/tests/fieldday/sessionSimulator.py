"""Test Keychain sign-in in an isolated, already booted iPhone simulator.

Set IPHONE (UDID), AXE, JOT and optionally FIELDDAY_SERVER. No personal
identity, system trust change or simulator UI is needed.
"""
import json
import os
from pathlib import Path
import secrets
import shutil
import socket
import subprocess
import sys
import tempfile

sys.dont_write_bytecode = True
from nativeTLS import authority, certificate

live = Path(__file__).resolve().parents[3] / "examples/fieldday/live"
server = Path(os.getenv("FIELDDAY_SERVER", live / "build/fieldday-server")).resolve()
jot = shutil.which(os.environ.get("JOT", "jot"))
if not jot or jot == "/usr/bin/jot" or not os.getenv("IPHONE") or not server.is_file():
    raise SystemExit("Set JOT, IPHONE and FIELDDAY_SERVER for the isolated simulator test.")
flags = sys.argv[1:]
if flags not in ([], ["--views"], ["--views", "--guest"], ["--citruscon"]):
    raise SystemExit("Expected [--views [--guest] | --citruscon]")
citrus = "--citruscon" in flags
con = live.parents[1] / "citruscon"
service = Path(os.getenv("CITRUSCON_SERVER", con / "target/debug/citruscon")).resolve() if citrus else server
if not service.is_file():
    raise SystemExit("Build CitrusCon or set CITRUSCON_SERVER.")
os.umask(0o077)
with tempfile.TemporaryDirectory(prefix="jot-session-") as tmp:
    root = Path(tmp).resolve()
    os.chdir(root)
    for name in ("main.jot", "app.joss", "helpers.jots", "live.jots", "api.json", "policy.rs"):
        shutil.copyfile(live / name, name)
    # Never replace the developer's regular Fieldday app, even in this simulator.
    Path("jotkit.jd").write_text((live / "jotkit.jd").read_text().replace(
        "com.citrilith.fieldday", "dev.jotkit.citruscon.sessions" if citrus else "dev.jotkit.fieldday.sessions"))
    Path("public").mkdir()
    Path("public/index.html").write_text("<title>Fieldday</title>")
    authority("root")
    certificate("127.0.0.1")
    with socket.socket() as probe, socket.socket() as second:
        probe.bind(("127.0.0.1", 0))
        origin = f"https://127.0.0.1:{probe.getsockname()[1]}"
        if citrus:
            second.bind(("127.0.0.1", 0))
            port = second.getsockname()[1]
    subprocess.run([jot, "build", ".", "-t", "ios-sim-app", "--offline",
                    "--wire-policy", "policy.rs", "--wire-origin", origin,
                    "--wire-ca", root / "root.crt"], check=True)
    app = root / "build/ios-sim-app/JotApp.app"
    if citrus:
        subprocess.run([sys.executable, con / "ios/attach.py", app, "--port", str(port)], check=True)
        subprocess.run(["codesign", "--force", "--sign", "-", "--timestamp=none", app], check=True)
        host = f"127.0.0.1:{port}"
        origin = "https://" + host
        Path("service.json").write_text(json.dumps(dict(
            listen=host, origin=origin, cert=str(root / "leaf.crt"), key=str(root / "leaf.key"),
            credentials=str(root / "accounts.json"), sessionFile=str(root / "sessions.json"))))
    profile = "rowan" if citrus or "--guest" in flags else "desk"
    password = secrets.token_hex(12)
    subprocess.run([server, "provision", "--auth-file", root / "accounts.json"],
                   input=json.dumps({profile: password}).encode(), check=True)
    subprocess.run(["node", live / "tests/auth.cjs", "--sessions", *flags], check=True, timeout=240,
                   env=dict(os.environ, FIELDDAY_SERVER=str(service), FIELDDAY_URL=origin,
                            FIELDDAY_SESSION_FIXTURE=str(root), FIELDDAY_PASSWORD=password,
                            JOT_APP=str(app)))
