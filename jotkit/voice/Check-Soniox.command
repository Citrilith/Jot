#!/bin/zsh -f
# Run by the key owner. A single request goes to the fixed Soniox model
# endpoint. Only the HTTP result and presence of Omnio are printed.
set +x
set -eu
setopt pipefail
if [[ ! -t 0 || ! -t 1 ]]; then
    print -u2 "Open this file in Terminal."
    exit 1
fi
print 'Jot Voice · Check Soniox in Keychain'
if [[ -e "${0:A:h}/.env" || -L "${0:A:h}/.env" ]]; then
    print -u2 'The browser launcher will use .env. This optional checker reads Keychain only. No request was made.'
    exit 1
fi
print 'This checks the US model list once. It starts no conversation.'
print 'Press Return to continue or Control-C to cancel.'
read -r _
if ! secret="$(/usr/bin/security find-generic-password -a "$(/usr/bin/id -un)" -s dev.jotkit.voice.soniox -w)"; then
    print -u2 'Cannot read the Jot Voice entry. Run Set-Up-Soniox.command and allow Keychain access.'
    exit 1
fi
if [[ -z "$secret" || "$secret" == *[[:space:]]* || "$secret" == *[[:cntrl:]]* || "$secret" == *\"* || "$secret" == *\'* ]]; then
    unset secret
    print 'Paste the project key only. Leave out quotes, spaces and the word Bearer. No request was made.'
    exit 1
fi
if ! result="$(printf 'Authorization: Bearer %s\n' "$secret" | /usr/bin/curl -q --silent --show-error --proto '=https' --max-time 15 --max-filesize 1048576 -H @- --write-out '\n%{http_code}' 'https://api.soniox.com/v1/interaction-models')"; then
    unset secret
    print -u2 'Could not reach the Soniox service. Check your connection.'
    exit 1
fi
unset secret
case "${result##*$'\n'}" in
    200)
        if [[ "$result" == *'"omnio-v1"'* ]]; then
            print 'Success. Soniox recognizes this key and lists Omnio v1. Starting a conversation requires Interactions write access.'
        else
            print 'Soniox recognized the key. Omnio v1 was not listed.'
        fi ;;
    401) print 'Authentication failed. Use a complete, active project key from the US region.' ;;
    403) print 'Access denied. Review the project region and Interactions permissions.' ;;
    429) print 'The service is rate limiting this check. Try again later.' ;;
    *) print 'The model list was unavailable. No conversation started.' ;;
esac
unset result
