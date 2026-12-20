# Shared resources in Rust

This preview works with compiled Jot screens on Rust and WebAssembly. A trusted host owns the resource and performs I/O. The resource is independent of the transport and executor. An application can deliver completions on its event loop in any order.

## One request, two screens

Create one [cache](src/resource.rs) per store instance and resource declaration. Include all inputs affecting a result in the typed key. A different identity gets a new owner, even when an ID happens to match. Give each parameterized cache a finite capacity.

```rust
use jotkit::resource::{Cache, State};

let mut users: Cache<u32, String, String> = Cache::new(8.try_into().unwrap());
let (home, start) = users.subscribe(42).unwrap();
let (settings, shared) = users.subscribe(42).unwrap();
assert!(shared.is_none());

let read = start.unwrap();
// Send a request for *read.key() and keep the token with its callback.
assert!(users.finish_read(&read, Ok("Sam".into())));
assert_eq!(users.state(&settings).unwrap().value().unwrap(), "Sam");

let refresh = users.refresh(&settings).unwrap().unwrap();
assert!(matches!(users.state(&home), Ok(State::Refreshing(_))));
assert!(users.unsubscribe(settings).unwrap().is_none());
let cancel = users.unsubscribe(home).unwrap().unwrap();
assert!(cancel.same_request(&refresh));
assert!(!users.finish_read(&refresh, Ok("obsolete".into())));
```

Only start work for a returned read. A dropped subscription ends its demand. Calling `unsubscribe` explicitly also returns the exact request to cancel when the last screen leaves. A late completion is ignored either way. Unobserved keys without pending writes are evicted in order of least recent subscription. If all entries are pinned, `subscribe` returns `AccessError::Capacity`.

The default freshness policy is reuse until explicit refresh. A failed read requires a retry via `refresh`. A refresh failure retains the previous same-key value and exposes a typed error. Do not keep private data on an authorization failure. Clear the owner and dispose its screens first.

## Tie a cache to a signed-in session

After the host activates a session, obtain the root's `session_scope()`. Construct the cache with `Cache::scoped(limit, scope)`. A screen remount leaves it live. Logout, a new account, a full reset or dropping the root revokes the scope. Even if a callback still holds the old cache, its data is inaccessible via the cache API and its completions are ignored. Drop or clear that cache to release its memory. A new account needs a new cache.

Use `root.owns_session(&scope)` to check a continuation from a service. Two independent handles can both have generation 1. Their scopes never match. The scope holds no token or user ID.

## Writes and retries

Call `begin_write` before starting an effect. It supersedes older reads immediately. Forward any cancellation to the transport. Keep the write token private. One reservation can be active per key. A second request returns `Busy`. The owner decides whether to queue a distinct edit or ignore a duplicate tap.

| Result of the save | Hand the cache | What the caller should do |
| --- | --- | --- |
| Confirmed reply with the correct subject and schema | `Outcome::Confirmed(value)` | Show the returned value on all screens in one batch. No extra read. |
| Known rejection | `Outcome::Rejected` | Preserve confirmed content. Show the error on the initiating form and keep the draft. |
| Unknown outcome, such as losing the connection during a save | `Outcome::Uncertain` | Run the returned reconciliation read. Further writes return `Reconcile` until a read succeeds. |
| Obsolete operation | `finish_write` returns `None` | Ignore both success and failure, including any form feedback. |

A current result returns a settlement. Run `settlement.read` if present. For a rejection this can happen when the original read was still pending and there is no confirmed data. Reconciliation only covers a live entry. A transport must provide its own durable operation identifiers and server-side deduplication when an action must survive a restart.

Use a resource token to decide whether a reply belongs to the current request. Use a screen revision to decide whether an input belongs to the current frame. An unrelated edit can advance the revision without invalidating the request. Never accept a cache key, service name or credential supplied by markup as authority for a service call.

## Preview overlapping edits

Use `Cache` for confirmed writes by default. Choose [`Optimistic`](src/optimistic.rs) when the owner has a pure, repeatable way to apply a patch to a newer base. For example, a name edit can replace only the name and leave a server-assigned score intact.

```rust
use jotkit::resource::{Next, Optimistic, Outcome};

#[derive(Clone)]
struct User { name: String, score: i32 }

let mut users: Optimistic<u32, User, String, String> = Optimistic::new(
    10.try_into().unwrap(), // at most ten cached keys
    3.try_into().unwrap(),  // at most three unconfirmed edits per key
    |user, name| user.name.clone_from(name),
);
let (home, read) = users.subscribe(42).unwrap();
let (profile, shared) = users.subscribe(42).unwrap();
assert!(shared.is_none());
let sam = User { name: "Sam".into(), score: 2 };
assert!(matches!(users.finish_read(&read.unwrap(), Ok(sam)), Some(Next::Idle)));

let first = users.enqueue(&profile, "Sammy".into()).unwrap().send.unwrap();
let later = users.enqueue(&profile, "Ada".into()).unwrap();
assert!(later.send.is_none());
assert_eq!(users.visible(&home).unwrap().unwrap().name, "Ada");
assert_eq!(users.confirmed(&home).unwrap().value().unwrap().name, "Sam");

let Some(Next::Send(next)) = users.finish_write(&first.write, Outcome::Rejected)
    else { panic!("expected the second edit") };
assert!(next.id.same_edit(&later.id));
assert_eq!(next.confirmed.name, "Sam");
assert_eq!(next.edit, "Ada");
let server = User { name: "Ada L.".into(), score: 3 };
assert!(matches!(users.finish_write(&next.write, Outcome::Confirmed(server)), Some(Next::Idle)));
let shown = users.visible(&profile).unwrap().unwrap();
assert_eq!((shown.name.as_str(), shown.score), ("Ada L.", 3));
```

Use `Optimistic::scoped(keys, edits, owner, apply)` for account data. Subscribe and observe it from one store. Only `visible` includes the queued edits. Keep `confirmed` as the service state. Queueing requires a confirmed value and available capacity. The limit includes the active write. A pending queue keeps one subscription until settlement so an editor can close while a save is in flight.

- Send only `Enqueued.send` or `Next::Send`. Use its confirmed base and one edit, forward any read cancellation and retain its write token. One key may send one request at a time. Different keys can proceed independently.
- A rejection removes only that edit. Attribute feedback to its ID so an earlier failure cannot flag a newer draft. A confirmation replaces the base with a validated server reply. Reapply all remaining edits in order. `None` means a completion was obsolete.
- A lost response removes the uncertain projection. Follow `Next::Read` before sending later edits. A failed reconciliation waits for `refresh`. Never send the uncertain edit again without an application-specific decision. The edit IDs and queue live in memory and do not provide server-side deduplication.
- Clear or drop the owner at logout. If later edits depend on an earlier edit succeeding, use confirmed writes or resolve the dependency in the application before queueing.

## Publish to mounted screens

After an accepted change, reevaluate the inputs of dependent reads. Start independent requests as soon as their inputs are available. For a name change that leaves the user ID alone, both lists can keep their original subscriptions. On logout, synchronously clear all private caches, revoke service access, drop private models and replace them before rendering the next identity.

Use `session.prepare_update(session.revision(), edit)` for each participating screen. An edit should only update that screen's staged model. If any preparation fails, drop the staged updates. No frame or revision changes. If all succeed, call `commit()` on each, then deliver the frames together. This stages presentation, without rolling back a confirmed server operation. A host can rebuild failed presentation from the cache.

## Session groups

[SessionGroup](src/group.rs) combines independently compiled session roots in one trusted application. Use `mount::<Screen>("profile")` and `unmount("profile")` from Rust, or export one fixed [set of screens](../tests/resources/group.rs) with `jotkit::export_group!`. A generated `screen.rs` contains the model. A stand-alone build puts the ABI export in `bridge.rs`. A grouped build supplies one export for all screens.

- `{"op":"view"}` returns the current group revision, session status, a `screens` object and arrays of outstanding `reads` and `writes`. Read-only inspection and coalesced refreshes leave the revision alone.
- Use the group revision for `session`. Use the target's revision for events. For example, if the profile revision is 8, send `{"op":"screen","screen":"profile","message":{"op":"edit","revision":8,"field":0,"value":"Ada"}}`. A sibling can be at another revision.
- Deliver `resolve`, `reject`, `confirm`, `decline` and `uncertain` once to the group with the original request token. A screen cannot send a reply to a peer. A per-screen rejection such as failed field validation is reported inside that screen. A group failure leaves the committed views unchanged unless an identity change failed, in which case every view is signed out.
- Session resources with matching qualified name, service method and arguments share both the value and in-flight request. Use consistent contracts for those names. The runtime validates the payload against the receiving Rust types and checks all affected views before publishing. No transport is launched from a failed candidate. Inactive readers keep a ready value while the declaration is retained. The last unsubscribe cancels pending reads.
- One confirmed write per key may be in flight. A submitted change can finish after the editor leaves. Its private continuation is discarded. An uncertain result requires a fresh read before the next write. A new account discards the entire private pool, including outstanding request identities.
- Only session resources participate. Local fields, ordinary state, app and screen resources, and optimistic edit queues are separate. A group supplies neither authentication nor durable account storage. The host owns credentials and the matching service adapter.

The browser `mountGroup` adapter and Apple `JotSessionGroup` consume the group frame directly. They each schedule a single operation per request token. On Apple platforms, hold the group above the screens, pass a child to `JotScreen` and always change the session on sign-out. The child holds a weak group reference. The group validates the page set before updating the views on the main actor. An unrelated private edit leaves sibling bindings and revisions alone. Beginning or settling a shared write can change several revisions.

## Verify the behavior

With the portable developer kit, run `node --test jotkit/tests/resources.mjs` from the extracted Jot directory. The kit uses its bundled compiler. In a full checkout with workspace dependencies, Rust and the `wasm32-unknown-unknown` target installed, run the following.

```sh
cargo test --locked --manifest-path jotkit/Cargo.toml --test resource --test optimistic --test session --test loads --test mutations --test group
npm run build --workspace jotlang
node --test jotkit/tests/resources.mjs
node --test jotkit/tests/group.mjs
node --test jotkit/tests/group-dom.mjs
```

The [host test](../tests/resources/trace.rs) compiles a [Jot screen](../tests/resources/account.jot) with its [JotScript store](../tests/resources/account.jots). Three independent screen instances use the same Rust cache. The host checks the displayed text, editable field, local error, request counts and all [13 expected snapshots](tests/fixtures/profile-trace.json) on native and WebAssembly. It also tests a failed parent read, parallel child demand and retry of just the failed child. The [cache tests](tests/resource.rs) cover last-reader cancellation, owner isolation, uncertain writes and capacity. The [edit tests](tests/optimistic.rs) include all 729 sequences of confirmations, rejections and lost replies for six edits. The same three compiled profile screens verify five successive views and the removal of two pending edits on an account change.

## Compiled reads

The [feed](../tests/resources/feed.jot) and [conditional example](../tests/resources/conditions.jot) exercise a second path. The compiler generates the dependencies from [store declarations](../tests/resources/feed.jots) and active expressions. The runtime stages the discovered reads with the candidate frame, accepts one current argument tuple per declaration and starts no external work until the host receives a committed frame. A serialized argument array can be at most 16 KiB. Multiple distinct keys for a single declaration in one frame fail the transaction.

A reader leaving releases its pending token only after the last reader has gone. A ready value can be reused when the same section reappears. A different key immediately drops the previous value. Session replacement invalidates private slots even when the replacement account would use identical arguments. A late or duplicate result fails with `stale-read`. A result of the wrong shape fails with `invalid-reply` and leaves the request open for a valid completion.

The [host protocol](../README.md#run-service-reads) lets the application deliver data without passing credentials into markup. Tests use a simulated service on native Rust and WebAssembly. Single roots own their reads. Session groups share matching session reads. The optimistic edit queue remains an explicit Rust API.

## Compiled writes

The [editor](../tests/resources/edit.jot) uses the [same store](../tests/resources/feed.jots). A generated `Model::launch` prepares one typed `Mutation`. It reserves the current key only when that resource has a visible confirmed value. A validation failure, busy key or invalid candidate view publishes no write. A prior refresh loses its token. Repainting an outstanding frame repeats its operation ID so the [host](../README.md#run-service-writes) can avoid another call.

`Model::resume` continues the originating action with the captured local bindings and the latest screen state. A valid confirmation replaces the complete value, checking the subject's `id` if present. A known rejection keeps the old value. The editor handles that failure locally. An invalid raw completion leaves the write pending. The built-in browser and Apple adapters then report `uncertain` so the model can reconcile. A manual adapter should do the same when the service outcome is unknown.

Leaving the editor detaches its local continuation on remount. An app or session write can still update the retained store. A different key releases staged editor state and retires the previous operation. Replacing the session invalidates its private requests. Nonprivate snapshots are blocked with `pending-write` during an outstanding operation. The host skips automatic snapshots while waiting. The runtime stores no callbacks, credential or pending request in saved state.

The [Rust tests](tests/mutations.rs) exercise failed candidate views, same-key refreshes, malformed answers, rekeying, account replacement, remount and snapshot isolation. The [native and WebAssembly comparison](../tests/resources.mjs) sends the same typed form operations and compares every reply. It includes editing during a save and a failed reconciliation followed by a successful retry.
