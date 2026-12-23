# JotWire server

This unpublished Rust crate provides HTTPS, request checks and local accounts
for single-process JotWire services on Unix. [Fieldday](../../examples/fieldday/live/server/src/main.rs)
is a working Axum integration. The application owns routes, account IDs, roles,
event storage and authorization on every operation.

## Provision and serve

1. Call `auth::provision(path, reader, allowed)` with a JSON object mapping
   account IDs to passwords from a private input stream. The predicate accepts
   only known IDs. Provisioning creates a new owner-only file of salted PBKDF2
   verifiers and refuses to overwrite it. Use 15–128 Unicode scalar values per
   password. Keep secrets out of command arguments and logs.
2. Load `auth::Passwords::load(path, site, allowed)` once into an `Arc`.
   Load the server certificate chain and key with `tls::load(cert, key, site)`.
   Keep the key, verifiers and event data outside the public site with mode
   `0600`. Use a private directory and a certificate trusted by all clients.
3. Build `guard::Policy::https(origin, port)` for the listener. Install
   `policy.run(request, next, forbidden_response)` as outer Axum middleware
   on all routes. It checks Host and Origin, limits request time and sets
   response protections. Use `tls::serve(listener, acceptor, router)` to supply
   the peer socket through Axum's `ConnectInfo`. Reject incomplete configuration.
   Reserve `Policy::demo` for loopback listeners with separate demo data.

## Authenticate requests

On a bounded JSON login POST, call `passwords.verify(peer.ip(), id, password).await`.
Map `Denied::Invalid`, `Throttled` and `Unavailable` to 401, 429 and 503. Return
the same denial for unknown accounts and wrong passwords. Use one shared
`auth::Sessions::new(true)` for remote access. After verification, issue the
bearer with `sessions.issue(account, Instant::now())` and return it only in the
login response. A missing token from issuance means the service is unavailable.

Extract `auth::bearer(headers)` and look up `sessions.account(token, now, activity)`
on each request. Conditional polls use `Activity::Poll`. Full connections, receipt
checks and writes use `Activity::Request` and renew the 30-minute idle deadline.
The absolute lifetime is 12 hours. Call `sessions.remove(token)` on sign-out
for a session without a remembered device. Restarting clears all access tokens
and in-memory rate limits. Rotate passwords by provisioning a fresh file and
restarting with that file.

## Remember a device

For an HTTPS service that supports returning users, open one
`auth::Remembered::open(path, site, origin, event, &passwords)`. Choose a
dedicated path in a private directory (mode `0700`) outside the served site.
The data and adjacent `.lock` files are private (mode `0600`). Use one server per
store. A changed origin, event ID or verifier generation retires all prior
grants on open. Never reuse an old snapshot after sign-out.

1. After a successful password check, call `remembered.issue(account, kind, now)`
   with the server-selected transport (for example `native-v1` or `browser-v1`)
   and a `SystemTime`. Use `sessions.issue_linked(owner, Instant::now(), &grant.id)`
   for the first bearer. The grant ID is public. Its separate private token
   belongs in host-managed secure storage. Keep credentials out of UI state,
   logs, URLs and script-readable browser storage. The file contains grant
   digests, account IDs, transport labels and issue times.
2. On return, check `remembered.resolve(id, token, kind, now)` and authorize
   the resulting account. A valid grant can obtain another access token with
   `sessions.issue_linked_for(owner, Instant::now(), id, remembered.remaining(id, now))`.
   Use the same wall time for both checks. Reads leave the grant unchanged and
   it expires 30 days after login. The eight latest access tokens per device
   can coexist so tabs can renew independently.
3. On sign-out, call `remembered.revoke(id, token, kind)`. On `Ok(true)`, call
   `sessions.remove_linked(id)` before allowing another request. Serialize this
   pair with issue and renewal. A host with a valid access token can instead
   call `sessions.revoke_linked(token, now, &mut remembered)` after request
   verification. This also works if the persistent cookie was lost.
   Never revoke by a caller-supplied ID alone.
   Report write failures so the client can retry.

Issue and revoke perform blocking, atomic file replacements. Keep them off
async worker threads. New grants reclaim expired entries. At 32 grants per
account or 256 total the store refuses more grants and leaves existing
devices signed in. The ordinary access-token limit remains 256.

The crate does not implement distributed session storage, MFA or account recovery.
Run `cargo test --locked` here and in `examples/fieldday/live/server` for the
crate and application integration checks.

## Paired native guest sign-in

Two trusted HTTPS services on one Unix host can optionally accept a single
fresh password login for a shared guest. Both must use the same account
verifier and independently allow that guest. Keep access tokens, saved
device credentials, roles and logout handling local to each service.
See the [Fieldday and CitrusCon setup](../../examples/citruscon/README.md#sign-in-once-for-both-events).

Configure each `Passwords` instance with `with_partner(directory, site, local, peer)`
using reciprocal service IDs. Use a dedicated owner-only directory (0700)
on a local filesystem with file locking, outside the public roots. Treat
both processes and anyone able to write that directory as trusted to
participate in authentication. Use one directory per service pair.

1. A native password login may send `X-JotWire-Partner` with the configured
   peer ID. Require `requested_partner`, authenticate the password and
   check the guest allowlist before calling `issue_partner`. Only include
   the resulting `partnerTicket` in that response. A missing ticket leaves
   the original sign-in usable.
2. The app sends the ticket once as a bearer on the peer’s
   `POST /session/exchange`, with `X-JotWire-Session: native-v1` and a JSON
   body containing `account` and `remember`. Reject cookies, browser origins,
   nested handoffs and non-guest accounts. Call `redeem_partner` before
   issuing that service’s own login response. Never forward passwords or
   reuse existing access or resume credentials for this exchange.
3. A ticket expires after 60 seconds. Redemption checks the service pair,
   account, verifier and persistence choice and consumes the ticket under
   a lock. Issuance removes expired records and limits the directory to
   128 outstanding tickets. Use a blocking worker for both operations.
   Keep tickets out of URLs, logs and device storage.

Resuming an individual event session cannot sign the user back in to a
peer they left. This local preview assumes a common trust boundary and
offers no cross-machine identity provider.

## One native app login

The [Fieldday issuer](../../examples/fieldday/live/server/src/remembered/application.rs)
offers a separate app login when the HTTPS service is paired with CitrusCon.
Use the existing `native-v1` transport for these POST requests, without
an Origin, Cookie or `X-JotWire-Partner` header.

- `/app/login` takes `account`, `password` and the boolean `remember`. It
  authenticates against the same password file and resolves roles on the
  server. Send no bearer on this request.
- `/app/resume` and `/app/forget` take the existing device proof and marker.
  Only the issuer stores a persistent app grant. Its server-side kind is
  `app-v1`. Keep the device copy separate from individual event grants.
  Login and resume include `appLogin: 1` to confirm the channel.
- On entry to CitrusCon, call `/app/partner` with the issuer’s app access
  bearer, the matching guest `account` and `partner` set to `citruscon`.
  Exchange the returned `partnerTicket` on the peer with `remember: false`.
  Obtaining a ticket does not renew the issuer’s idle deadline. Event-only
  credentials and staff accounts cannot request tickets this way.
- After explicit user navigation in the companion, `/app/activity` accepts the
  same issuer bearer, account and partner as `/app/partner`. A successful
  request renews only the idle deadline and returns 204 without a ticket.
  Keep it off automatic polls, retries and background refreshes.

The host signs out of each live event with its own bearer and forgets the
app grant at the issuer. Destroy child workspaces when the app session ends.
Revocation at the issuer prevents new tickets. It cannot remotely retire a
previously issued, independent peer bearer on an unreachable service.
