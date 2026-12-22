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

## Call JotWire from JotScript

This local preview is opt-in. Import the built-in `wire` binding in the screen that owns the editor. The [Fieldday screen](../../examples/fieldday/live/main.jot) uses a session store and a typed projection of the draft. Its actions include these calls.

~~~ts
import { wire } from "jot/wire"
import { live } from "./live.jots"

action edited() { wire.draft(live.board, checkpoint) }
action saveOffline() { wire.enqueue(live.board, checkpoint) }
action discardSession(id: Int) { wire.discard(live.board, id) }
action leaveEditor() { wire.leave(live.board) }
~~~

Here `checkpoint` is a derived record containing `id`, `base` and `local`. The compiler checks that the first argument names a declared `@session` resource. Naming it does not trigger a read or require a loaded value. For each resource in the screen, use one draft record type with an `Int` or `String` ID. String IDs must be nonempty. Pass the same ID type to `discard`. The application policy defines the remaining fields. Project only the editable data you intend to store.

| Call | When to use it | Fieldday behavior |
| --- | --- | --- |
| `draft` | On opening an editor, after a bound field changes, or after conflict resolution | Keep local work without permission to send it. Reopening a blocked draft preserves its review status. |
| `enqueue` | On explicit offline save | Ask to persist this exact edit for automatic delivery. |
| `discard` | When the organizer discards the active draft | Check the owner and pending delivery before deleting. |
| `leave` | On navigation out of the editor | Clear the visible confirmation and retain saved work. |

Use these as statements in synchronous screen actions. A local input can produce at most one JotWire request. Rust rejects conflicting requests or a simultaneous host effect and rolls back the action. A successful action attaches `wire` once to the initiating screen's response. Snapshots, redraws, props and network responses cannot replay it. Keep ordinary online writes in typed async actions.

The call returns no delivery result. It requests work from the bound host. Only show a queued confirmation after the host has durably recorded the request. A host without a matching handler performs no work. Server-rendered templates and unattended background delivery are outside this preview.

### Read delivery status

Read the resource in a screen `derive` or action. These queries work before the first successful snapshot, including an offline launch. Use derived values in markup. In a pure function, pass the values as arguments.

~~~ts
derive connected = wire.connected(live.board)
derive pendingCount = wire.pendingCount(live.board)
derive syncError = wire.error(live.board) ?? ""
derive queued = wire.queued(live.board, editing)
derive waitingForReceipt = wire.confirming(live.board, editing)
derive stopReason = wire.error(live.board, editing) ?? ""
~~~

| Query | Result |
| --- | --- |
| `wire.status(resource)` | A string, one of `offline`, `connecting`, `live`, `saving` or `error`. Starts offline. |
| `wire.connected(resource)` | True for `live` and `saving`. The host verifies the service before going live. |
| `wire.pendingCount(resource)` | Number of distinct IDs awaiting delivery, review or confirmation. Unscheduled drafts contribute zero. |
| `wire.pending(resource, id)` | True for any of those three states. Filter your own draft list to find the records. |
| `wire.queued(resource, id)` | Scheduled for automatic delivery. |
| `wire.blocked(resource, id)` | Delivery paused for review. A reason can describe a validation failure or a conflict. |
| `wire.confirming(resource, id)` | A foreground request still has an outstanding receipt. A missing reply alone does not authorize another write. |
| `wire.error(resource)` | A user-facing transport or storage issue as `String?`. Choosing offline mode is normal. |
| `wire.error(resource, id)` | The reason this change is blocked as `String?`. Returns null for other states. |

The host supplies one current snapshot per screen and resource. The runtime rejects an obsolete session generation, stale screen revision, duplicate ID, mixed ID types or malformed change. A snapshot holds up to 64 queued or blocked changes plus one foreground receipt. Its error and reason strings each fit 1024 UTF-16 units. String IDs fit 128 UTF-8 bytes. Host inputs may be updated in the same transaction. A rejected transaction preserves the last valid editor. Status is excluded from serialized screen state and cleared on account replacement. Keep credentials, commands and request tokens in the host.

### Review concurrent edits

These pure functions use three values of the same record type. Supply the original record, your draft and the latest shared record in that order. Fieldday trims the same text fields in the editor and the offline policy.

~~~ts
derive overlaps = wire.conflicts(base, review, newest)
derive resolved = wire.resolve(base, review, newest, keep, take)
~~~

`wire.conflicts` returns the names of fields changed to different values on both sides, in name order. `wire.resolve` takes two additional `String[]` lists. The first names fields to keep locally and the second names fields to take from the shared record. Each overlapping field needs exactly one choice. Pass two empty lists to attempt an automatic merge.

Independent edits and identical values merge automatically. Lists and nested records are compared as whole fields. An `id` field must match across all three records. Resolution returns null on incompatible identities or missing, duplicate or unrelated choices. Use that nullable result to disable **Apply**. Applying the result changes only the draft. Clear choices when the reviewed version or local edit changes, and use the reviewed version on the next save. The [Fieldday example](../../examples/fieldday/live/main.jot) shows how to handle a second remote edit during review.

## Connect a screen

Enable `observe-preview`, define an application [Policy](src/outbox.rs), and bind it once for both targets. The [Fieldday policy](../../examples/fieldday/live/policy.rs) projects editable fields, merges independent edits and checks that a service response actually contains the expected change. The [notes fixture](tests/outbox.rs) shows a much smaller policy.

~~~rust
#[path = "screen/screen.rs"]
mod screen;
mod policy;

jotkit::export_wire_group!(Fieldday, policy::Festival, {
    "fieldday" => screen::Screen,
});
~~~

The browser adapter works with a mounted group. This example assumes an authenticated `call(path, body, signal)`, exclusive access to storage for this owner, and the [Fieldday draft store](../../examples/fieldday/live/draft.mjs). Acquire the writer lock before opening the store. Provide a stable storage scope per schema, account and event. The adapter creates a fresh observation scope on each connection.

~~~js
import {connectWire} from './host/wire-queue.mjs'
import {mountGroup} from './host/dom.mjs'

let wire
const group = mountGroup({fieldday: root}, model, {
  onResponse(message, frame) { wire?.sync(message, frame) }
})
wire = connectWire(group, {
  model, scope, storage, call,
  screen: 'fieldday', resource: 'live.board', layout: 'festival-v1', idType: 'Int',
  onStatus: updateEditor,
  onIntent: handleEditorRequest,
  draft: id => drafts.saved.find(row => String(row.id) === id),
  manual: {
    store: drafts,
    id: command => ['edit','create'].includes(command.kind) ? String(command.id) : null,
    rowId: row => String(row.id),
    onChange: updateEditor
  },
  onChange(event) {
    if (event.type === 'done' && !drafts.accept(event.item.command.original, visibleId())) {
      reportStorageFailure()
    }
    updateEditor()
  },
  offlineError: {code: 'offline', message: 'Reconnect before publishing.'}
})
group.changeSession(true)
wire.sync()
updateEditor()
~~~

On the web, schedule `wire.publishStatus(props, {error})` from `updateEditor` after callbacks finish. Pass the current screen props when needed and a display-safe error or an empty string. The adapter reads connectivity, queued changes, blocked reasons and the manual receipt from its current owner. It skips identical updates. The result is false when the update cannot be applied. Keys are strings by default. Use `idType: 'Int'` for integer records. See [the browser example](../../examples/fieldday/live/client.mjs) for the coalesced update.

On Apple platforms, capture the current target after a local change or a checked network response. An older target becomes invalid after a revision or owner change.

~~~swift
guard let target = group.wireTarget(screen: "fieldday", resource: "live.board") else { return }
let status = JotWireStatus(status: .live, changes: [
    .queued(.int(1)), .blocked(.int(2), reason: "Review the location.")
])
guard group.updateWire(target, status: status, props: store.props) else { return }
~~~

Supply a synchronous `handleEditorRequest` like [Fieldday's onIntent](../../examples/fieldday/live/client.mjs). It receives a validated envelope with `action`, `resource` and either `draft`, `id` or no payload. Check the app-specific fields, active editor, owner and delivery state before performing work. Report storage failures to the user. Forward the original message and frame to `sync` directly from the group's response callback. A later `sync()` only advances observation.

For Swift, bind the same resource on the active group with `try group.bindWire(screen: "fieldday", resource: "live.board") { intent in … }`. Handle the four cases of `JotWireIntent` in your store. See [JotWireClient](../apple/JotWireClient.swift) and [JotWireStore](../apple/JotWireStore.swift). A new session requires a new binding.

Call `wire.outbox.enqueue(revision)` only on an explicit offline save. Typing saves a draft locally. A foreground save checks its own receipt after a lost reply and waits for explicit retry if unapplied. The optional `manual` adapter identifies which commands have recoverable drafts. Other commands retain ordinary observation behavior. Its store exposes `pending` (null or the original `{request, draft}`), synchronously persists `stage({request, draft})` or throws, and implements `finish(request, clearDraft)`. Return false from `finish` on storage failure and retain the previous record so settlement can be retried. Keep pending records scoped to their original owner.

The transport receives `/snapshot`, `/snapshot?after=N`, `/receipt` and `/commit`. Validate the account and response schema, honor cancellation, and return null for an unchanged conditional read. Bind every receipt to the authenticated owner, request ID and exact command. The service must persist the change and receipt atomically. Only the local adapter chooses a model operation. Use `wire.setOnline(false)` to suspend, `wire.retry()` to revalidate, and `wire.dispose()` before releasing the lock or unmounting the group. Disposal preserves drafts. See [Fieldday's browser client](../../examples/fieldday/live/client.mjs) for logout and offline startup.

On Apple platforms, construct a [JotWireOutbox](../apple/JotModel.swift) from the handle, scope, current durable items and optional pending save. Rebuild this value after each suspension. Use `stage` before sending, `verify` before accepting the immediate reply, and `receiptBody` and `recover` for an interruption. Install a newer snapshot when asked to refresh. Use `shouldClearDraft` with the current edit and persist the result before acknowledging the original warning. [JotWireStore](../apple/JotWireStore.swift) shows the atomic file transaction.

## Password sessions over HTTPS

The [JotWire server crate](../wire-server) supplies the request guard, TLS listener, password verifiers and revocable session store. The [Fieldday server](../../examples/fieldday/live/server/src/main.rs) binds those pieces to its application roles. The transport and origin come from trusted configuration. A server response cannot downgrade a client to the demo.

Fieldday's same-origin browser checks `GET /auth-mode` for `password-v1` on HTTPS. Native apps select `https-v1` at build time. Both send `POST /login` with `account` and `password` in the JSON body. Success includes `id`, `name`, `organizer`, `event`, `token`, `expiresInSeconds` and `idleSeconds`. The last two must be positive integers, capped at 43,200 and 1,800 respectively, with idle no greater than the absolute lifetime. A token is scoped to its service. Clients keep it in memory, use the Authorization bearer header and refuse redirects. The event and token are separate 48-character lowercase hex strings.

Only full connections, writes and receipt requests renew the idle deadline. Conditional snapshot polls never do. A 401, identity mismatch or expiry retires the workspace. Reauthenticate at the same origin, account and event to continue an offline draft. Explicit sign-out removes local work for the current owner and attempts `POST /logout`. When the network is unavailable, server revocation can only be guaranteed by expiry or server-side intervention.

### Remembered devices

This optional HTTPS extension keeps the existing login shape for callers that omit the session header. A password is used only at login. A remembered device may obtain fresh short access tokens for a fixed 30 days. [The Rust store](../wire-server/README.md#remember-a-device) scopes each grant to the origin, event, password file generation, account and transport. Each service owns its routes and role mapping. See [Fieldday’s handlers](../../examples/fieldday/live/server/src/remembered.rs).

- Request a saved sign-in on `POST /login` using `X-JotWire-Session` with either `native-v1` or `browser-v1`. When enabled, the reply adds a nonauthorizing `sessionId` and positive `resumeSeconds` of at most 2,592,000. A legacy reply with no extension fields gives temporary access. Reject partial replies.
- A native host receives a separate `resumeToken` only at login. Store it in device-only Keychain storage. For future exchanges send it as a bearer with the same session header, without browser cookies or an Origin header. Never use the resume token as an access token.
- [The browser adapter](../host/wire-session.mjs) sends same-origin JSON requests with the session header and an exact Origin. It uses a host-only `Secure`, `HttpOnly`, `SameSite=Strict` cookie scoped to `/session`. No Authorization header or JSON resume secret is used. Browser storage contains only the expected account, event and grant ID. Use a dedicated trusted host. Cookie paths and port-specific names do not isolate other services on the same hostname.
- On launch, foreground reentry after expiry, or explicit continuation, send `POST /session/resume` with exactly `{sessionId, account, event}` plus the matching credential. Verify the new bearer, profile, role, event, grant ID and deadlines before opening any private state. A network error keeps that state locked and retryable. A rejected grant requires a new login. Ignore results for retired sessions. Polls never silently renew an idle workspace.
- `POST /session/forget` uses the same proof and body. Success returns 204, revokes the grant and retires every access token linked to it. A mismatched request cannot clear another device’s cookie. Clear the local opt-in immediately on sign-out even if offline. `POST /logout` alone retires one short bearer, so an idle lock can preserve a saved sign-in.

The script-free desk uses a separate cookie pair scoped to `/desk` and the `desk-v1` transport. Only a GET can restore a workspace. It issues a fresh form token and rechecks the active layout. A stale form submission must never be replayed automatically.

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
| `stage` | Supply the original draft, command, a fresh request ID and any pending manual slot. Persist the draft and the ID from the returned `manual` body before dispatch. |
| `pending` | Reconstruct a receipt lookup from a stored manual slot. This never schedules delivery. |
| `verify` | Supply the manual ID and immediate `reply`. Treat invalid confirmations as uncertain and reconcile by receipt. |
| `recover` | Supply the manual ID, receipt and observed cursor. A positive receipt returns `refresh` until the board catches up, then `done`. A negative receipt returns `wait`. A valid service refusal returns `refused`. |
| `settle` | Supply the manual ID, applied flag and current draft. Remove only the matching pending slot. Clear the editor only if `clearDraft` is true. |

For `done`, wait for the authenticated board to reach the returned cursor before persisting removal and clearing only the matching draft. Persist `replace` before checking the new body's receipt. A `blocked` row stays for review while others progress. A `retry`, uncertain response or interrupted request preserves the original ID and payload. A negative receipt from a newer board invalidates even a tentative no-op. Read again before choosing a merge.

The [web adapter](../host/wire-queue.mjs) and [Apple adapter](../apple/JotWireStore.swift) translate their existing storage formats. The host still owns authentication, file or browser storage, HTTP, timers, cancellation and screen updates. The service must persist each effect with its receipt and reject reuse for a different payload. The host must recheck ownership after each await and preserve newly queued rows while an acknowledgement is pending. This preview runs only while the app is open.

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
