#!/bin/zsh -f
# This command uses macOS's hidden prompt. The key never becomes a shell argument.
set +x
set -eu
if [[ ! -t 0 || ! -t 1 ]]; then
    print -u2 'Open this file directly in Terminal on the Mac running Jot Voice.'
    exit 1
fi
print 'Jot Voice · Soniox setup'
print
print 'This saves or replaces the Jot Voice Soniox key in your login Keychain.'
print 'Paste the API key at the password prompt, press Return, then repeat to confirm.'
print 'No characters will appear. Press Control-C to cancel.'
print
if /usr/bin/security add-generic-password -a "$(/usr/bin/id -un)" \
     -s 'dev.jotkit.voice.soniox' -l 'Jot Voice · Soniox' \
     -D 'Soniox API key' -T "" -U -w ; then
    print
    print 'Saved in Keychain. Start Jot Voice on this Mac when you are ready.'
    print 'Keychain may ask for permission when the server starts.'
else
    print -u2 'The key could not be saved. Open this command to try again.'
    exit 1
fi
