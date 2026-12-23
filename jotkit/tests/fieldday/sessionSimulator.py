"""Test Keychain sign-in in an isolated, already booted iPhone simulator.

Set IPHONE (UDID), AXE, JOT and optionally FIELDDAY_SERVER. No personal
identity, system trust change or simulator UI is needed.
Use --switch with CITRUSCON_SERVER to exercise two independent HTTPS logins.
Use --shared with the same servers to exercise paired guest sign-in.
Use --app-login for one app login followed by an authorized event picker.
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
if flags not in ([], ["--views"], ["--views", "--guest"], ["--citruscon"], ["--switch"], ["--shared"], ["--app-login"]):
    raise SystemExit("Expected [--views [--guest] | --citruscon | --switch | --shared | --app-login]")
app_login = "--app-login" in flags
shared = app_login or "--shared" in flags
switch = shared or "--switch" in flags
citrus = switch or "--citruscon" in flags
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
    bundle = "dev.jotkit.citruscon.sessions" if citrus else "dev.jotkit.fieldday.sessions"
    if switch:
        bundle = "dev.jotkit.fieldday.login" if app_login else "dev.jotkit.fieldday.events"
    Path("jotkit.jd").write_text((live / "jotkit.jd").read_text().replace("com.citrilith.fieldday", bundle))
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
    env = dict(os.environ, FIELDDAY_SERVER=str(server), FIELDDAY_URL=origin,
               FIELDDAY_SESSION_FIXTURE=str(root), JOT_APP=str(app))
    if citrus:
        options = ["--app-login"] if app_login else ["--shared-sign-in"] if shared else []
        subprocess.run([sys.executable, con / "ios/attach.py", app, "--port", str(port), *options], check=True)
        subprocess.run(["codesign", "--force", "--sign", "-", "--timestamp=none", app], check=True)
        host = f"127.0.0.1:{port}"
        con_origin = "https://" + host
        accounts = root / ("con-accounts.json" if switch and not shared else "accounts.json")
        sessions = root / ("con-sessions.json" if switch else "sessions.json")
        config = dict(
            listen=host, origin=con_origin, cert=str(root / "leaf.crt"), key=str(root / "leaf.key"),
            credentials=str(accounts), sessionFile=str(sessions))
        if shared:
            tickets = root / "tickets"
            tickets.mkdir(mode=0o700)
            config["partnerDir"] = str(tickets)
        Path("service.json").write_text(json.dumps(config))
        if switch:
            env.update(CITRUSCON_SERVER=str(service), CITRUSCON_URL=con_origin)
        else:
            env.update(FIELDDAY_SERVER=str(service), FIELDDAY_URL=con_origin)

    def provision(path, *profiles):
        passwords = {profile: secrets.token_hex(12) for profile in profiles}
        subprocess.run([server, "provision", "--auth-file", path],
                       input=json.dumps(passwords).encode(), check=True)
        return list(passwords.values())

    payload = None
    if switch:
        # Only the driver gets the passwords. Keep them out of command lines
        # and the environment inherited by either service or the simulator.
        env.pop("FIELDDAY_PASSWORD", None)
        if app_login:
            passwords = provision(accounts, "mira", "rowan", "desk")
        elif shared:
            passwords = provision(accounts, "mira", "rowan")
        else:
            passwords = provision(root / "accounts.json", "mira") + provision(accounts, "rowan")
        payload = json.dumps(passwords).encode()
    else:
        profile = "rowan" if citrus or "--guest" in flags else "desk"
        env["FIELDDAY_PASSWORD"], = provision(root / "accounts.json", profile)
    subprocess.run(["node", live / "tests/auth.cjs", "--sessions", *flags], check=True,
                   timeout=420 if switch else 240, input=payload, env=env)
