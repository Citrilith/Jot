# Continuing a shared read

This is an offline JotWire experiment. The optional Rust feature `observe-preview` adds `SessionGroup::request_observed`. A trusted host chooses this entry point. The ordinary `request`, exported groups, compiler, JotData, and remote screen protocol keep their existing behavior. The [example endpoint](../tests/resources/observed-group.rs) links three independently compiled screens against one group.

## Host responsibilities

Authenticate the connection, authorize the projection, and bind incoming results to the current local handle and read. Use a fresh, opaque scope identifier when the connection or authorization changes. Keep credentials out of all messages. Forward only validated results from a host adapter. Never forward arbitrary network messages to a group endpoint. The runtime does not verify identity, grant permissions, retain server history or manage a socket.

1. Start a group session and find the pending shared read in `reads`. An ordinary `resolve` or `reject` still works. To continue the read, obtain a consistent snapshot and revision from the authorized provider, retaining later updates until installation completes.
2. Supply the current generation and exact request. For example, with values taken from the first frame, send `{op:"observe", request, generation, scope:"login-1", layout:"user-v1", cursor:5, value:{id:"a", name:"Sam"}}`. On success take the complete `watch` ticket from the corresponding row of `observations`. One ticket covers the matching screens.
3. A full replacement can skip revisions. Send `{op:"update", watch, cursor:7, value:{id:"a", name:"Kit"}}`. Alternatively use `{op:"patch", watch, base:5, cursor:7, set:{name:"Kit"}}`. A patch replaces existing top-level fields, with no insertion, removal or nested merge. An existing record ID must remain stable. Every affected root validates the complete result before any screen changes.
4. Acknowledge only the cursor returned from the committed frame. On resume or after a quiet interval, use `{op:"check", watch, head:7}`. A higher head or incompatible base reports `snapshot-required`. Fetch a complete, current value. A stale cursor never rolls state back. A failed receiver leaves the old cursor eligible for a corrected update.
5. Stop upstream work when a ticket disappears from the frame. Refresh, writes, a final unsubscribe and a session transition retire the old ticket. To end just the continuation, send `{op:"release", watch}`. This keeps the cached value. On logout or lost authorization **close the session** to clear private state and discard queued work. Keep ordinary action receipts separate from snapshots.

## Boundaries

The preview permits 16 observations per group, 64 KiB per reconstructed JSON value, 64 fields per patch and nonnegative JavaScript-safe integer cursors. Scope and layout names use 1–96 ASCII letters, digits or `.-_:/`. A trusted adapter must also limit inbound frames, parsing and queued work. A new observation needs a pending read, including after a write. Independent observed resources commit separately.

From a built checkout with Rust, the Wasm target and the standalone Jot CLI, run the [paired replay](../tests/observations.mjs) with `JOT_CLI=jot node --test --test-concurrency=1 jotkit/tests/group.mjs jotkit/tests/observations.mjs`. Node is the contributor test harness. The compiled applications use Rust and WebAssembly. Run `cargo test --locked --all-features --manifest-path jotkit/Cargo.toml` for rollback, identity and teardown cases. Transport, permission providers, bandwidth, device energy and lost-network recovery remain unmeasured.
