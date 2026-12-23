"""Exercise native JotWire sessions on disposable, verified loopback HTTPS.

Build citruscon and fieldday-server first. Set CITRUSCON_SERVER and
FIELDDAY_SERVER to override their respective target/debug executables.
"""
import contextlib
import http.client
import json
import os
from pathlib import Path
import re
import secrets
import socket
import ssl
import subprocess
import tempfile
import time


ROOT = Path(__file__).resolve().parents[1]
CITRUS = Path(os.getenv("CITRUSCON_SERVER", ROOT / "target/debug/citruscon")).resolve()
FIELD = Path(os.getenv("FIELDDAY_SERVER", ROOT / "../fieldday/live/server/target/debug/fieldday-server")).resolve()
HOST = "127.0.0.1"
NATIVE = "native-v1"


def certificates(root):
    # Scope trust to this test client. Nothing is installed on the machine.
    def openssl(*args):
        subprocess.run(["openssl", *args], cwd=root, check=True,
                       stdout=subprocess.DEVNULL, stderr=subprocess.PIPE, timeout=30)

    (root / "test.cnf").write_text("""[req]
distinguished_name=dn
[dn]
[ca]
basicConstraints=critical,CA:TRUE
keyUsage=critical,keyCertSign,cRLSign
subjectKeyIdentifier=hash
[server]
basicConstraints=critical,CA:FALSE
keyUsage=critical,digitalSignature,keyEncipherment
extendedKeyUsage=serverAuth
authorityKeyIdentifier=keyid
subjectAltName=IP:127.0.0.1
""")
    req = ["req", "-config", "test.cnf", "-newkey", "rsa:2048", "-nodes", "-sha256"]
    openssl(*req, "-x509", "-days", "1", "-extensions", "ca", "-subj", "/CN=CitrusCon Test",
            "-keyout", "ca.key", "-out", "ca.pem")
    openssl(*req, "-new", "-subj", f"/CN={HOST}", "-keyout", "server.key", "-out", "server.csr")
    openssl("x509", "-req", "-days", "1", "-sha256", "-CA", "ca.pem", "-CAkey", "ca.key",
            "-set_serial", "2", "-in", "server.csr", "-extfile", "test.cnf", "-extensions",
            "server", "-out", "server.pem")
    (root / "server.key").chmod(0o600)
    return ssl.create_default_context(cafile=str(root / "ca.pem"))


@contextlib.contextmanager
def service(root, request):
    with subprocess.Popen([CITRUS, "--port", "0", "--data", "event.json", "--phone",
                           root / "service.json"], cwd=root, stdout=subprocess.DEVNULL) as process:
        try:
            deadline = time.monotonic() + 10
            while True:
                if process.poll() is not None:
                    raise RuntimeError("CitrusCon exited during startup")
                try:
                    request("/view", expected=401)
                    break
                except ConnectionRefusedError:
                    if time.monotonic() >= deadline:
                        raise TimeoutError("CitrusCon did not start")
                    time.sleep(0.05)
            yield
        finally:
            process.terminate()
            try:
                process.wait(timeout=5)
            except subprocess.TimeoutExpired:
                process.kill()


def exercise(root):
    context = certificates(root)
    passwords = {name: secrets.token_hex(20) for name in ("rowan", "mira")}
    subprocess.run([FIELD, "provision", "--auth-file", root / "accounts"], cwd=root,
                   input=json.dumps(passwords).encode(), check=True, timeout=30)
    with socket.socket() as listener:
        listener.bind((HOST, 0))
        port = listener.getsockname()[1]
    listen = f"{HOST}:{port}"
    settings = dict(listen=listen, origin="https://" + listen, cert=str(root / "server.pem"),
                    key=str(root / "server.key"), credentials=str(root / "accounts"),
                    sessionFile=str(root / "grants"))
    (root / "service.json").write_text(json.dumps(settings))

    def request(path, token=None, body=None, expected=200, kind=None):
        headers = {"Jotl-Accept": "0.6", "JotKit-Visuals": "1"}
        if token:
            headers["Authorization"] = "Bearer " + token
        if kind:
            headers["X-JotWire-Session"] = kind
        if body is not None:
            headers["Content-Type"] = "application/json"
            body = json.dumps(body)
        with contextlib.closing(http.client.HTTPSConnection(HOST, port, context=context, timeout=10)) as conn:
            conn.request("POST" if body else "GET", path, body=body, headers=headers)
            response = conn.getresponse()
            assert response.status == expected, (path, response.status, expected)
            assert response.getheader("Cache-Control") == "no-store"
            assert response.getheader("Set-Cookie") is None
            data = response.read()
            if expected == 200:
                return json.loads(data)

    def login(guest, kind=NATIVE):
        return request("/login", body={"account": guest, "password": passwords[guest]}, kind=kind)

    def marker(reply):
        return {"sessionId": reply["sessionId"], "event": reply["event"], "account": reply["id"]}

    def resume(grant):
        reply = request("/session/resume", grant["resumeToken"], marker(grant), kind=NATIVE)
        assert marker(reply) == marker(grant) and "resumeToken" not in reply
        assert 0 < reply["resumeSeconds"] <= grant["resumeSeconds"]
        assert reply["token"] not in (grant["token"], grant["resumeToken"])
        return reply["token"]

    def tickets(access, name, booked):
        assert request("/snapshot", access)["value"]["id"] == name.lower()
        page = request("/view?page=tickets", access)
        assert page["document"]["jotl"] == "0.6" and name in page["scenes"]["badge"]["label"]
        assert ("CC-00001" in json.dumps(page["document"])) == booked

    with service(root, request):
        request("/login", body={"account": "rowan", "password": passwords["rowan"]},
                expected=400, kind="browser-v1")
        old = login("mira", None)
        assert "resumeToken" not in old and "sessionId" not in old
        request("/logout", old["token"], {}, 204)
        request("/view", old["token"], expected=401)
        rowan = login("rowan")
        assert rowan["resumeSeconds"] == 30 * 86400 and rowan["serverViews"] == 1
        for key in ["sessionId", "resumeToken", "token"]:
            assert re.fullmatch("[0-9a-f]{48}", rowan[key])
            assert rowan[key] not in (root / "grants").read_text()
        request("/view", rowan["resumeToken"], expected=401)
        request("/session/resume", rowan["token"], marker(rowan), 401, NATIVE)
        request("/view", rowan["token"], dict(path="/desk/book", id=3, version=0,
                                             request=secrets.token_hex(24), fields={}))
        tickets(rowan["token"], "Rowan", True)

    with service(root, request):
        request("/view", rowan["token"], expected=401)
        first, second = resume(rowan), resume(rowan)
        assert first != second
        tickets(first, "Rowan", True)
        mira = login("mira")
        tickets(mira["token"], "Mira", False)
        for path in ["/session/resume", "/session/forget"]:
            request(path, rowan["resumeToken"], marker(rowan), 400, "browser-v1")
            for wrong in [dict(marker(rowan), account="mira"), marker(mira),
                          dict(marker(rowan), event="0" * 48)]:
                request(path, rowan["resumeToken"], wrong, 401, NATIVE)
        request("/session/forget", rowan["resumeToken"], marker(rowan), 204, NATIVE)
        for access in [first, second]:
            request("/view", access, expected=401)
        tickets(mira["token"], "Mira", False)

    with service(root, request):
        request("/session/resume", rowan["resumeToken"], marker(rowan), 401, NATIVE)
        tickets(resume(mira), "Mira", False)
        request("/session/forget", mira["resumeToken"], marker(mira), 204, NATIVE)

    del settings["sessionFile"]
    (root / "service.json").write_text(json.dumps(settings))
    with service(root, request):
        legacy = login("rowan")
        assert "resumeToken" not in legacy and "sessionId" not in legacy
        tickets(legacy["token"], "Rowan", True)
    print("PASS CitrusCon HTTPS restart, guest tickets, access isolation, logout and durable revocation")


if __name__ == "__main__":
    with tempfile.TemporaryDirectory(prefix="citruscon-sessions-") as scratch:
        exercise(Path(scratch).resolve())
