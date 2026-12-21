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

## Interrupted connections

Call `wire.setOnline(false)` to suspend polling in one adapter. It aborts pending reads and ignores their late results. Provide the optional `offlineError` in the error shape declared by the service. This lets the adapter decline a new write locally before it reaches the transport, including during revalidation. A write already dispatched has an uncertain outcome and must be reconciled. Disposing a host must not hand its outstanding command to the next session.

Call `wire.setOnline(true)` or `wire.retry()` to check the last accepted cursor or obtain a new snapshot. Wait for `live` before offering publication. A browser's online event alone cannot establish that the server is current. JotWire does not queue writes for later delivery. The host owns its draft policy and any durable receipt lookup.

A matching server receipt can resolve an interrupted request after the authoritative state is installed. Keep the server request UUID associated with the original local write token. Call `group.acknowledgeWrite(screen, localRequest)` with that original runtime token to clear the matching uncertain warning. This does not change the model, release a watch or confirm a pending write. An unrelated receipt, a new owner or a later validation error leaves this operation with nothing to clear.

## Boundaries

The preview permits 16 observations per group, 64 KiB per reconstructed JSON value, 64 fields per patch and nonnegative JavaScript-safe integer cursors. Scope and layout names use 1–96 ASCII letters, digits or `.-_:/`. A trusted adapter must also limit inbound frames, parsing and queued work. A new observation needs a pending read, including after a write. Independent observed resources commit separately.

From a built checkout with Rust, the Wasm target and the standalone Jot CLI, run the [paired replay](../tests/observations.mjs) with `JOT_CLI=jot node --test --test-concurrency=1 jotkit/tests/group.mjs jotkit/tests/observations.mjs`. Node is the contributor test harness. The compiled applications use Rust and WebAssembly. Run `cargo test --locked --all-features --manifest-path jotkit/Cargo.toml` for rollback, identity and teardown cases. The adapter tests run with `node --test jotkit/tests/wire.mjs jotkit/tests/wire-dom.mjs`. The Fieldday tests cover loopback HTTP and simulated interruptions. Public networks, production authentication providers, device radios and energy use remain unmeasured.
