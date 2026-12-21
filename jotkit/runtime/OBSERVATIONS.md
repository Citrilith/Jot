# Continuing a shared read

This is a JotWire preview. The optional Rust feature `observe-preview` adds `SessionGroup::request_observed`. A trusted host chooses this entry point. The ordinary `request`, exported groups, compiler, JotData, and remote screen protocol keep their existing behavior. The [offline example endpoint](../tests/resources/observed-group.rs) links three independently compiled screens against one group. [Fieldday](../../examples/fieldday/live) connects multiple browser sessions to a local Rust server.

## Host responsibilities

Authenticate the connection, authorize the projection, and bind incoming results to the current local handle and read. Use a fresh, opaque scope identifier when the connection or authorization changes. Keep credentials out of all messages. Forward only validated results from a host adapter. Never forward arbitrary network messages to a group endpoint. The runtime does not verify identity, grant permissions, retain server history or manage a socket.

1. Start a group session and find the pending shared read in `reads`. An ordinary `resolve` or `reject` still works. To continue the read, obtain a consistent snapshot and revision from the authorized provider, retaining later updates until installation completes.
2. Supply the current generation and exact request. For example, with values taken from the first frame, send `{op:"observe", request, generation, scope:"login-1", layout:"user-v1", cursor:5, value:{id:"a", name:"Sam"}}`. On success take the complete `watch` ticket from the corresponding row of `observations`. One ticket covers the matching screens.
3. A full replacement can skip revisions. Send `{op:"update", watch, cursor:7, value:{id:"a", name:"Kit"}}`. Alternatively use `{op:"patch", watch, base:5, cursor:7, set:{name:"Kit"}}`. A patch replaces existing top-level fields, with no insertion, removal or nested merge. An existing record ID must remain stable. Every affected root validates the complete result before any screen changes.
4. Acknowledge only the cursor returned from the committed frame. On resume or after a quiet interval, use `{op:"check", watch, head:7}`. A higher head or incompatible base reports `snapshot-required`. Fetch a complete, current value. A stale cursor never rolls state back. A failed receiver leaves the old cursor eligible for a corrected update.
5. Stop upstream work when a ticket disappears from the frame. Refresh, writes, a final unsubscribe and a session transition retire the old ticket. To end just the continuation, send `{op:"release", watch}`. This keeps the cached value. On logout or lost authorization **close the session** to clear private state and discard queued work. Keep ordinary action receipts separate from snapshots.

## Browser adapter

[observeGroup](../host/wire.mjs) connects one session resource to a host-provided read and write. The initial read takes no arguments. Each write takes one command record. The [Fieldday host](../../examples/fieldday/live/client.mjs) provides HTTP, per-tab credentials, a request timeout, a byte limit and an account check. These are host decisions. The transport never supplies a group instruction, a watch or an event handle.

Mount without other load or write handlers, forward the group's `onResponse` to `wire?.sync()`, and start the session only after selecting the correct owner. Call `wire.sync()` after the session starts. Call `wire.dispose()` before disposing the group. Create a new adapter with a fresh scope on account change.

- `read({after, signal})` returns `{cursor, value}`. A null `after` requires a full snapshot. Return null for an unchanged continuation only. The adapter polls serially and backs off after failures. `retry()` checks the server again without resubmitting a command.
- `write({request, command, signal})` receives a fresh request UUID. Bind it to the owner and command on the server. A confirmed full snapshot with its cursor supplies the next watch, avoiding a redundant fetch. Return `{error:{code,message}}` for a confirmed refusal. Throw for an unknown outcome. The adapter rechecks the server after a refusal or uncertain result, without an automatic write replay.
- `onStatus` receives `connecting`, `live`, `saving`, `offline` or `error`. Revoke an expired session in the host even if the HTTP response has no body. Keep the current authenticated snapshot visible during a transient interruption only while the same owner is still authorized.

## Apple adapter

Use [JotSessionGroup](../apple/JotModel.swift) with a generated `request_observed` endpoint. Keep one group per authenticated workspace. Finish a pending read with `observe(_:scope:layout:cursor:value:)` to install the initial snapshot. The host chooses the authorized scope and layout. The group supplies the read identity and active session generation.

Before an asynchronous continuation, retain `watch(resource:)` and the current `cursor(resource:)`. Apply the result with `update(_:cursor:value:)` using that same watch. A stale or foreign watch fails without replacing the current board. The resource-only overload is for synchronous updates. A resource with multiple active observations has no unambiguous lookup. After a write, service the fresh pending read with its own snapshot. On logout, cancel transport tasks and deactivate the session.

`onResponse` runs after the accepted frame, screen bindings and pending work are installed. Capture the host weakly and guard against a callback updating props redundantly. When a late receipt confirms a previously uncertain write, use `acknowledgeWrite(_:)` with the original write to clear only its warning. Receipt verification belongs to the trusted transport.

The [Fieldday example](../../examples/fieldday/live/ios) implements loopback transport and an atomic per-organizer draft and delivery file in Swift. Both clients use the same Rust queue, merge policy, screen model and authority. Run `node jotkit/tests/apple-group.mjs --headless` on macOS for the group checks and follow the [paired simulator test](../../examples/fieldday/live#native-regression-checks) for end-to-end delivery.

## Interrupted connections

Call `wire.setOnline(false)` to suspend polling in one adapter. It aborts pending reads and ignores their late results. Provide the optional `offlineError` in the error shape declared by the service. This lets the adapter decline a new write locally before it reaches the transport, including during revalidation. A write already dispatched has an uncertain outcome and must be reconciled. Disposing a host must not hand its outstanding command to the next session.

Call `wire.setOnline(true)` or `wire.retry()` to check the last accepted cursor or obtain a new snapshot. Wait for `live` before offering publication. A browser's online event alone cannot establish that the server is current. Ordinary model writes are never queued implicitly. A host can opt in to the separate persistent outbox below.

A matching server receipt can resolve an interrupted request after the authoritative state is installed. Keep the server request UUID associated with the original local write token. Call `group.acknowledgeWrite(screen, localRequest)` with that original runtime token to clear the matching uncertain warning. This does not change the model, release a watch or confirm a pending write. An unrelated receipt, a new owner or a later validation error leaves this operation with nothing to clear.

## Shared Rust outbox

The [outbox module](src/outbox.rs) ships with `observe-preview`. Implement `jotkit::outbox::Policy` once to define the allowed command projection, request payload, snapshot checks, merge and confirmation rules. See the [Fieldday policy](../../examples/fieldday/live/policy.rs) and its [endpoint](../../examples/fieldday/live/group.rs). A second, minimal policy in the [runtime tests](tests/outbox.rs) works without any festival data.

The host sends `{op:"outbox", action, scope, items, ...}` locally. The input is the last durable set of rows for this account, event and schema. The result includes proposed `items`, the first unblocked `next`, its exact write `body`, and a `status`. The Rust function retains no state between calls. An error leaves the old queue intact. Never forward an operation from the network.

| Action | Host responsibility |
| --- | --- |
| `read` | Restore validated rows under an exclusive writer lock. Require a current authenticated watch before sending anything. |
| `enqueue` | Supply the explicitly saved draft and a unique request ID. Store the result atomically before reporting success or attempting delivery. |
| `receipt` | Read the current snapshot if required, then check the exact body with the idempotent service. Supply the snapshot, reply, current draft, active request ID and a fresh ID for a possible replacement. |
| `commit` | Only on `send`, submit the exact body. Pass the reply and the preceding receipt cursor as `after`. Reject replies for a retired request or owner. |
| `retry` | Pass the consecutive failure count, starting at zero. The timer uses the returned `delayMs`, one to thirty seconds by default. Cancel it on suspension. |
| `remove`, `clear` | Remove a reviewed row by string ID or clear the full queue. Retire obsolete in-flight work. |

For `done`, wait for the authenticated board to reach the returned cursor before persisting removal and clearing only the matching draft. Persist `replace` before checking the new body's receipt. A `blocked` row stays for review while others progress. A `retry`, uncertain response or interrupted request preserves the original ID and payload. A negative receipt from a newer board invalidates even a tentative no-op. Read again before choosing a merge.

The [web adapter](../host/wire-queue.mjs) and [Apple adapter](../../examples/fieldday/live/ios/FielddayStore.swift) translate their existing storage formats. The host still owns authentication, file or browser storage, HTTP, timers, cancellation and screen updates. The service must persist each effect with its receipt and reject reuse for a different payload. The host must recheck ownership after each await and preserve newly queued rows while an acknowledgement is pending. This preview runs only while the app is open.

## Existing browser-only outbox

[createOutbox](../host/outbox.mjs) remains available for existing JavaScript integrations with custom validation and delivery callbacks. Fieldday uses the shared Rust implementation above.

1. Acquire exclusive ownership of a device storage key scoped to the event, account and schema. Fieldday uses a Web Lock. The storage comparison in the queue detects a changed value but cannot serialize two writers. Keep credentials and private server snapshots out of the queue.
2. Create the outbox with `{storage,key,validate,deliver,onChange}`. Storage implements synchronous `getItem`, `setItem` and `removeItem`. The validator accepts only allowed JSON record shapes on enqueue and recovery. Invalid stored data throws before any delivery. The outbox starts paused.
3. Pass the authenticated owner's `outbox` to `observeGroup`. An accepted watch starts delivery. Revalidation, a foreground write, a failed read, suspension, watch removal or disposal pauses delivery and aborts outstanding work. Before switching owners, dispose the adapter and outbox and release the lock. Decide explicitly whether a logout must `clear()` the queue first.
4. Call `outbox.enqueue({id,request,command})` on explicit user intent. Use a unique logical row ID and a stable request UUID. Treat a throw as an unscheduled save. A successful call has already written the item to storage. The `items` getter returns copies. Draft autosave and queued intent have distinct lifetimes.
5. Implement `deliver(item, signal)` to check the authenticated server's receipt for the exact request and payload. Respect cancellation. The server must persist the effect and its receipt atomically, reject reuse with another payload and enforce access and version checks. A transport failure throws. The queue retries with the same payload and ID using exponential backoff from one second to 30 seconds. A confirmed refusal returns `{status:"blocked",reason}`. Other rows continue. After proven non-application and a safe merge, return `{status:"replace",item}` with the same row ID and a new request ID. The replacement is stored before dispatch. Return `{status:"done",value}` after confirmation or a verified no-op.
6. Use `onChange` for sending, retry, blocked, done, change and error feedback. An error persisting a delivery outcome pauses sync. Repair storage and revalidate before resuming. Resolve a blocked row with `replaceBlocked(item)` or `remove(id)`. Removing an item cannot undo an in-flight effect. Disposing preserves saved rows.

The current preview accepts 64 queued rows, 64 KiB per command envelope and 256 KiB across command envelopes, with separate bounded space for refusal text. Delivery runs in the open application. Browser eviction, clearing site data, and private browsing can remove local work. This supports retry against a durable idempotent authority. It does not guarantee a single network attempt or provide a background operating system service.

## Boundaries

The preview permits 16 observations per group, 64 KiB per reconstructed JSON value, 64 fields per patch and nonnegative JavaScript-safe integer cursors. Scope and layout names use 1–96 ASCII letters, digits or `.-_:/`. A trusted adapter must also limit inbound frames, parsing and queued work. A new observation needs a pending read, including after a write. Independent observed resources commit separately.

From a built checkout with Rust, the Wasm target and the standalone Jot CLI, run the [paired replay](../tests/observations.mjs) with `JOT_CLI=jot node --test --test-concurrency=1 jotkit/tests/group.mjs jotkit/tests/observations.mjs`. Node is the contributor test harness. The compiled applications use Rust and WebAssembly. Run `cargo test --locked --all-features --manifest-path jotkit/Cargo.toml` for rollback, identity and teardown cases. The adapter tests run with `node --test jotkit/tests/wire.mjs jotkit/tests/wire-dom.mjs jotkit/tests/outbox.mjs`. The Fieldday tests cover loopback HTTP and simulated interruptions. Public networks, production authentication providers, device radios and energy use remain unmeasured.
