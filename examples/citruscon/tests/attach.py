"""Exercise font staging without a device, a signing identity or private files."""
import json
import os
from pathlib import Path
import subprocess
import sys
from tempfile import TemporaryDirectory

attach = Path(__file__).resolve().parents[1] / "ios" / "attach.py"


def stage(folder=None, expect_error=None, *options):
    env = os.environ.copy()
    env.pop("CITRUSCON_FONTS", None)
    if folder:
        env["CITRUSCON_FONTS"] = str(folder)
    result = subprocess.run([sys.executable, attach, host, *options], env=env, capture_output=True, text=True)
    if expect_error:
        assert result.returncode and expect_error in result.stderr, result.stderr
    else:
        assert result.returncode == 0, result.stderr
    return json.loads((host / "JotEvents.json").read_text())[0]["config"]


with TemporaryDirectory() as root:
    host = Path(root) / "JotHost"
    fonts = Path(root) / "fonts"
    host.mkdir()
    fonts.mkdir()
    config = {
        "screen": "fieldday", "transport": "loopback-demo-v1",
        "serverViews": {"root": "/desk"}, "typefaces": {"brand": "OtherEvent"},
        "accounts": [{"id": name, "organizer": False} for name in ("rowan", "mira")],
    }
    (host / "JotWire.json").write_text(json.dumps(config))
    (host / "JotNavigation.json").write_text("{}")
    assert "typefaces" not in stage()
    stage(None, "separate Fieldday", "--shared-sign-in")
    stage(None, "separate Fieldday", "--app-login")
    config.update(transport="https-v1", origin="https://preview.test:48443", storage="fieldday")
    primary = host / "JotWire.json"
    primary.write_text(json.dumps(config))
    stage(None, "separate Fieldday", "--shared-sign-in", "--port", "48443")
    assert "signInPartner" not in stage()
    paired = stage(None, None, "--shared-sign-in")
    assert paired["signInPartner"] == "fieldday"
    assert json.loads(primary.read_text()) == dict(config, signInPartner="citruscon")
    assert paired == stage(None, None, "--shared-sign-in")
    app = stage(None, None, "--app-login")
    assert app == dict(paired, appGuest=True)
    assert json.loads(primary.read_text()) == dict(config, signInPartner="citruscon", appLogin=True)
    assert app == stage(None, None, "--app-login")
    assert paired == stage(None, None, "--shared-sign-in")
    assert json.loads(primary.read_text()) == dict(config, signInPartner="citruscon")
    assert app == stage(None, None, "--app-login")
    stage(None, "not allowed", "--app-login", "--shared-sign-in")
    assert "signInPartner" not in stage()
    assert json.loads(primary.read_text()) == config
    print("PASS Shared guest sign-in is reciprocal, opt-in, HTTPS-only and reversible.")
    files = [f"Citrilith{family}Alpha12-Roman.ttf"
             for family in ("Text", "Orbit", "Sprint", "ValeDisplay")]
    for name in files[:-1]:
        (fonts / name).write_text(name)
    stage(fonts, "missing " + files[-1])
    assert not list(host.glob("*.ttf"))
    (fonts / files[-1]).write_text(files[-1])
    branded = stage(fonts)
    assert branded == stage(fonts)
    assert branded["typefaces"] == {
        "body": Path(files[0]).stem, "brand": Path(files[1]).stem,
        "heading": Path(files[2]).stem, "control": Path(files[2]).stem,
        "part.wordmark": Path(files[1]).stem, "part.vendorName": Path(files[3]).stem,
    }
    assert stage(None, "clean staging") == branded
    for name in files:
        assert (host / name).read_text() == name
    modified = host / files[0]
    modified.write_text("user edits")
    stage(fonts, "clean staging")
    assert modified.read_text() == "user edits"
    modified.unlink()
    modified.symlink_to(fonts / files[0])
    stage(fonts, "clean staging")
    assert (fonts / files[0]).read_text() == files[0]

print("PASS Optional fonts, event isolation, incomplete inputs and protected staging files.")
