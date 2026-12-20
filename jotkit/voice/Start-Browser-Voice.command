#!/bin/zsh -f
# This launcher is for an isolated, browser-only room on the current Mac.
set +x
set -eu
setopt pipefail
umask 077
if [[ ! -t 0 || ! -t 1 ]]; then
    print -u2 'Open this command in Terminal on the Mac running Jot Voice.'
    exit 1
fi
here="${0:A:h}"
if [[ ! -x "$here/jot-voice" || ! -f "$here/Jot Voice.html" ]]; then
    print -u2 'Keep this command beside the jot-voice program and Jot Voice.html.'
    exit 1
fi
unset SONIOX_API_KEY JOT_VOICE_PAIR
print 'Jot Voice · Soniox in a browser on this Mac'
print 'Open the local address printed below. Enter the temporary pairing code in the browser.'
print 'Never paste the project key into the web page.'
print 'Only starting a conversation sends data to Soniox. Charges and transcript storage apply.'
if [[ -e "$here/.env" || -L "$here/.env" ]]; then
    print 'Press Return to load the private .env beside this launcher or Control-C to cancel.'
    read -r reply
    exec "$here/jot-voice" --listen 127.0.0.1:0 --live --env-file "$here/.env"
fi
print 'Press Return to load the Keychain item or Control-C to cancel.'
read -r reply
/usr/bin/security find-generic-password -a "$(/usr/bin/id -un)" -s dev.jotkit.voice.soniox -w | \
    "$here/jot-voice" --listen 127.0.0.1:0 --live --key-stdin
