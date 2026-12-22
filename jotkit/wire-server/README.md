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
The absolute lifetime is 12 hours. Call `sessions.remove(token)` on sign-out.
Restarting revokes all sessions and resets the in-memory rate limits. Rotate
passwords by provisioning a fresh file and restarting with that file.

The crate does not implement distributed session storage, MFA or account recovery.
Run `cargo test --locked` here and in `examples/fieldday/live/server` for the
crate and application integration checks.
