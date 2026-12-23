"""Headless macOS trust and redirect tests for the real JotWire URLSession.

Only the generated Fieldday schema is reused. No account, keychain, real
backend, or system trust settings are needed. All keys live under one temporary
directory and each client process starts with a fresh trust configuration.
"""

import base64
import json
import os
import ssl
import subprocess
import sys
import tempfile
from contextlib import contextmanager
from http.server import BaseHTTPRequestHandler, HTTPServer
from pathlib import Path
from threading import Thread


def openssl(*args):
    return subprocess.run(["/usr/bin/openssl", *args], check=True, capture_output=True).stdout


def authority(name):
    Path("root.cnf").write_text(f"""[req]
distinguished_name=dn
x509_extensions=ca
prompt=no
[dn]
CN={name}
[ca]
basicConstraints=critical, CA:true, pathlen:0
keyUsage=critical, keyCertSign, cRLSign
subjectKeyIdentifier=hash
""")
    openssl("req", "-newkey", "rsa:2048", "-sha256", "-nodes", "-x509", "-days", "1",
            "-keyout", name + ".key", "-out", name + ".crt", "-config", "root.cnf")
    der = openssl("x509", "-in", name + ".crt", "-outform", "DER")
    return base64.b64encode(der).decode("ascii")


def certificate(host):
    Path("leaf.ext").write_text(f"""basicConstraints=critical,CA:false
keyUsage=critical,digitalSignature,keyEncipherment
extendedKeyUsage=serverAuth
subjectAltName=IP:{host}
""")
    openssl("req", "-nodes", "-newkey", "rsa:2048", "-sha256", "-subj", "/CN=" + host,
            "-keyout", "leaf.key", "-out", "leaf.csr")
    openssl("x509", "-req", "-in", "leaf.csr", "-CA", "root.crt", "-CAkey", "root.key",
            "-CAcreateserial", "-out", "leaf.crt", "-days", "1", "-sha256", "-extfile", "leaf.ext")
    context = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
    context.minimum_version = ssl.TLSVersion.TLSv1_2
    context.load_cert_chain("leaf.crt", "leaf.key")
    return context


class Handler(BaseHTTPRequestHandler):
    def log_message(self, *args):
        pass

    def do_POST(self):
        self.server.requests.append(("POST", self.path))
        body = self.rfile.read(int(self.headers.get("Content-Length", "0")))
        if self.path != "/login" or json.loads(body) != {
            "account": "desk", "password": "local transport fixture"
        }:
            self.server.invalid = True
            self.send_response(400)
        elif self.server.mode == "login":
            self.send_response(307)
            self.send_header("Location", self.server.destination + "/redirected")
        elif self.server.mode == "snapshot":
            payload = json.dumps({
                "id": "desk", "organizer": True, "token": "a" * 48, "event": "b" * 48,
                "expiresInSeconds": 43200, "idleSeconds": 1800,
            }).encode()
            self.send_response(200)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(payload)))
            self.end_headers()
            self.wfile.write(payload)
            return
        else:
            # The positive trust control needs to reach HTTP, not start a session.
            self.send_response(401)
        self.end_headers()

    def do_GET(self):
        self.server.requests.append(("GET", self.path))
        if self.path == "/snapshot" and self.headers.get("Authorization") == "Bearer " + "a" * 48:
            self.send_response(307)
            self.send_header("Location", "/redirected")
        else:
            self.server.invalid = True
            self.send_response(400)
        self.end_headers()


class Endpoint(HTTPServer):
    def get_request(self):
        client, address = super().get_request()
        self.attempts += 1
        client.settimeout(5)
        return self.context.wrap_socket(client, server_side=True), address

    def handle_error(self, request, client_address):
        self.invalid = True


@contextmanager
def serve(context, mode, destination=None):
    with Endpoint(("127.0.0.1", 0), Handler) as server:
        server.context = context
        server.mode = mode
        server.destination = destination
        server.origin = f"https://127.0.0.1:{server.server_port}"
        server.attempts = 0
        server.requests = []
        server.invalid = False
        thread = Thread(target=server.serve_forever, args=(0.05,), daemon=True)
        thread.start()
        try:
            yield server
        finally:
            server.shutdown()
            thread.join()


def run(binary, fixture):
    root = authority("root")
    other = authority("other")
    valid = certificate("127.0.0.1")
    wrong = certificate("127.0.0.2")
    login = [("POST", "/login")]
    cases = [
        ("configured private CA reaches login", valid, root, "trusted", login),
        ("system trust rejects an unknown private CA", valid, None, "deny", []),
        ("wrong private CA blocks login", valid, other, "deny", []),
        ("trusted CA with the wrong hostname blocks login", wrong, root, "deny", []),
        ("login refuses a cross-origin redirect", valid, root, "login", login),
        ("authenticated snapshot refuses a same-origin redirect", valid, root, "snapshot",
         login + [("GET", "/snapshot")]),
    ]
    with serve(valid, "destination") as destination:
        for name, context, anchor, mode, expected in cases:
            with serve(context, mode, destination.origin) as source:
                config = dict(fixture, origin=source.origin, caCertificate=anchor,
                              transport="https-v1", port=0, portVariable="")
                path = Path("config.json").resolve()
                path.write_text(json.dumps(config))
                subprocess.run([binary, mode], env=dict(os.environ, JOT_WIRE_CONFIG=str(path)),
                               check=True, timeout=15)
            # Even a rejected certificate must have reached the TLS listener.
            if not source.attempts or source.invalid or source.requests != expected or destination.attempts:
                raise AssertionError(f"{name}: unexpected transport behavior {source.requests}")
            print("PASS  Native TLS " + name, flush=True)


if __name__ == "__main__":
    client = Path(sys.argv[1]).resolve()
    schema = json.loads(Path(os.environ["JOT_WIRE_CONFIG"]).read_text())
    with tempfile.TemporaryDirectory() as directory:
        os.chdir(directory)
        run(client, schema)
