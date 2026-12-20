#!/bin/bash
# Make a disposable leaf certificate for the test server. No system trust changes.
set -euo pipefail
umask 077
dir=${1:?Pass a new directory for the loopback test certificate}
mkdir -p "$dir"
for item in server.pem server.key VoiceServer.cer; do
    if [[ -e "$dir/$item" || -L "$dir/$item" ]]; then
        echo "Use a new test certificate directory." >&2
        exit 1
    fi
done
openssl req -x509 -newkey rsa:2048 -nodes -sha256 -days 2 \
    -subj '/CN=Jot Voice local test' \
    -addext 'subjectAltName=IP:127.0.0.1' \
    -addext 'basicConstraints=critical,CA:FALSE' \
    -addext 'extendedKeyUsage=serverAuth' \
    -addext 'keyUsage=critical,digitalSignature,keyEncipherment' \
    -keyout "$dir/server.key" -out "$dir/server.pem"
openssl x509 -in "$dir/server.pem" -outform DER -out "$dir/VoiceServer.cer"
