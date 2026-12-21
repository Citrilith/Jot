import Foundation
import Observation

/// The sample transport talks to a loopback authority only. Never follow a
/// redirect carrying a session credential or forward an arbitrary model op.
private final class Loopback: NSObject, URLSessionTaskDelegate {
    enum Failure: Error { case expired, invalid, differentEvent }
    let port: UInt16
    private let session: URLSession
    init(port: UInt16) {
        self.port = port
        let config = URLSessionConfiguration.ephemeral
        config.timeoutIntervalForRequest = 7
        config.timeoutIntervalForResource = 10
        config.httpShouldSetCookies = false
        config.urlCache = nil
        config.urlCredentialStorage = nil
        session = URLSession(configuration: config)
    }

    func urlSession(_ session: URLSession, task: URLSessionTask,
                    willPerformHTTPRedirection response: HTTPURLResponse,
                    newRequest request: URLRequest) async -> URLRequest? { nil }

    func call(_ path: String, token: String? = nil, body: JotValue? = nil) async throws -> JotValue {
        try Task.checkCancellation()
        guard let url = URL(string: "http://127.0.0.1:\(port)/\(path)") else { throw Failure.invalid }
        var request = URLRequest(url: url)
        if let token { request.setValue("Bearer " + token, forHTTPHeaderField: "Authorization") }
        if let body {
            request.httpMethod = "POST"
            request.setValue("application/json", forHTTPHeaderField: "Content-Type")
            request.httpBody = try JSONEncoder().encode(body)
        }
        let (data, response) = try await session.data(for: request, delegate: self)
        try Task.checkCancellation()
        guard let http = response as? HTTPURLResponse else { throw Failure.invalid }
        if http.statusCode == 401 { throw Failure.expired }
        if http.statusCode == 204 { return .null }
        guard http.mimeType == "application/json", data.count <= 66560 else { throw Failure.invalid }
        let payload = try JSONDecoder().decode(JotValue.self, from: data)
        if http.statusCode == 200 { return payload }
        if ["commit","receipt"].contains(path), [400,403,404,409,422,507].contains(http.statusCode),
           !payload["code"].text.isEmpty, !payload["message"].text.isEmpty {
            return .object(["error": payload])
        }
        throw Failure.invalid
    }
}

@MainActor @Observable
final class FielddayClient {
    static let names = ["desk":"Organizer", "studio":"Studio", "rowan":"Rowan", "mira":"Mira"]
    private let resource = "live.board"
    private let api: Loopback
    private let scope = UUID().uuidString
    private var token: String?
    private var store: FielddayStore?
    @ObservationIgnored private var worker: Task<Void, Never>?
    @ObservationIgnored private var lastProps: [String: JotValue] = [:]
    @ObservationIgnored private var lastStatus: JotWireStatus?
    @ObservationIgnored private var syncIssue = ""
    @ObservationIgnored private var uncertain: (request:String, write:JotWrite)?
    private(set) var account = ""
    private(set) var event = ""
    private(set) var group: JotSessionGroup?
    private(set) var status = "Connecting"
    private(set) var notice = ""
    private(set) var joining = false
    private var connection = JotWireStatus.State.connecting
    var connected: Bool { connection == .live || connection == .saving }
    private(set) var paused = false
    private(set) var sending = false
    private(set) var hasWork = false
    var screen: JotSession? { group?["fieldday"] }
    var organizer: Bool { account == "desk" || account == "studio" }
    var name: String { Self.names[account] ?? "" }
    private var folder: URL { URL.applicationSupportDirectory.appending(path:"Fieldday-\(api.port)") }
    private func key(_ id: String) -> String { "event.\(api.port).\(id)" }
    func savedEvent(_ id: String) -> String? { UserDefaults.standard.string(forKey:key(id)) }

    init() {
        let port = ProcessInfo.processInfo.environment["FIELDDAY_PORT"].flatMap(UInt16.init) ?? 4388
        api = Loopback(port: port)
    }

    func join(_ id: String, offline: Bool = false) async {
        guard !joining, group == nil, Self.names[id] != nil else { return }
        joining = true
        notice = ""
        defer { joining = false }
        do {
            account = id
            if offline {
                guard organizer, let cached = savedEvent(id) else { throw Loopback.Failure.invalid }
                event = cached
            } else { try await login() }
            if organizer {
                store = try FielddayStore(directory: folder, account: id, event: event)
                UserDefaults.standard.set(event, forKey:key(id))
            }
            let fresh = try JotSessionGroup()
            group = fresh
            guard fresh.changeSession(active:true), screen != nil else { throw JotFailure.invalidResponse }
            if organizer, let store {
                try fresh.bindWire(screen: "fieldday", resource: resource) { [weak self, weak fresh, weak store] intent in
                    guard let self, let fresh, let store, self.group === fresh, self.store === store,
                          self.organizer, fresh.sessionActive else { return }
                    self.record(intent, store: store)
                }
            }
            paused = offline
            setConnection(offline ? .offline : .connecting, offline ? "Offline" : "Connecting")
            if !paused { resume() }
        } catch {
            close()
            notice = "Couldn’t open Fieldday. Check the local server and saved event."
        }
    }

    private func login() async throws {
        let reply = try await api.call("login", body:.object(["account":.string(account)]))
        try Task.checkCancellation()
        let identity = reply["event"].text
        guard identity.utf8.count == 48, !reply["token"].text.isEmpty,
              reply["organizer"] == .bool(organizer) else { throw Loopback.Failure.invalid }
        guard event.isEmpty || identity == event else {
            _ = try? await api.call("logout",token:reply["token"].text,body:.object([:]))
            throw Loopback.Failure.differentEvent
        }
        token = reply["token"].text
        event = identity
    }

    func signOut() {
        do {
            try store?.clear()
            UserDefaults.standard.removeObject(forKey:key(account))
            close()
        } catch { notice = "Couldn’t clear this device. Check storage and retry sign-out." }
    }

    private func close() {
        worker?.cancel()
        worker = nil
        if let token {
            Task { [api] in _ = try? await api.call("logout",token:token,body:.object([:])) }
        }
        group?.changeSession(active:false)
        group = nil
        lastProps = [:]
        lastStatus = nil
        syncIssue = ""
        uncertain = nil
        store = nil
        event = ""
        token = nil
        paused = false
        connection = .offline
        sending = false
        hasWork = false
        notice = ""
    }

    private func record(_ intent: JotWireIntent, store: FielddayStore) {
        do {
            try store.apply(intent, connected: connected)
            if intent != .leave { syncIssue = "" }
        } catch {
            switch intent {
            case .discard: syncIssue = "Couldn’t discard the draft. Check device storage and try again."
            case .draft: syncIssue = "Couldn’t save this draft. Keep the editor open and copy your changes."
            case .enqueue: syncIssue = "Couldn’t schedule this save. Check your previous save and device storage."
            case .leave: break
            }
        }
        publishStatus()
    }

    private func publishStatus() {
        guard let group, let target = group.wireTarget(screen: "fieldday", resource: resource) else { return }
        var props = store?.props ?? ["saved":.array([]), "cached":.array([]),
                                     "received":.null, "durable":.bool(false)]
        if connected { props["cached"] = .array([]) }
        hasWork = !(props["saved"]?.values.isEmpty ?? true)
        // Never pass arbitrary network or filesystem diagnostics to a screen.
        var issue = syncIssue
        if issue.isEmpty && store?.durable == false { issue = "Check device storage. Keep your unsaved edits open." }
        if issue.isEmpty && connection == .error { issue = "Sync interrupted. Retrying automatically." }
        let update = JotWireStatus(status: connection, error: issue, changes: store?.changes ?? [])
        guard update != lastStatus || props != lastProps else { return }
        if group.updateWire(target, status: update, props: props) {
            lastStatus = update
            lastProps = props
        } else { notice = "Couldn’t update the editor." }
    }

    func pause() {
        guard !sending, group?.pendingWrites.isEmpty == true else { return }
        paused = true
        worker?.cancel()
        setConnection(.offline, "Offline")
    }

    private func setConnection(_ state: JotWireStatus.State, _ label: String) {
        connection = state
        status = label
        publishStatus()
    }

    func resume() {
        guard !sending, let group else { return }
        worker?.cancel()
        paused = false
        notice = ""
        syncIssue = ""
        setConnection(.connecting, "Connecting")
        worker = Task { [weak self] in
            var failures = 0
            while !Task.isCancelled, let self, self.group === group {
                do {
                    if self.token == nil { try await self.login() }
                    try await self.cycle(group)
                    failures = 0
                } catch is CancellationError { return }
                catch Loopback.Failure.expired {
                    guard !Task.isCancelled, self.group === group else { return }
                    self.close()
                    self.notice = "Session ended. Sign back in to resume saved changes."
                    return
                } catch Loopback.Failure.differentEvent {
                    guard !Task.isCancelled, self.group === group else { return }
                    self.pause()
                    self.notice = "This server has a different event. Your drafts remain here."
                    return
                } catch {
                    guard !Task.isCancelled, self.group === group else { return }
                    self.setConnection(.error, "Offline")
                    failures = min(6, failures + 1)
                }
                // A successful poll has its own cadence. Failed deliveries use
                // the same bounded backoff as the web host.
                let delay: Int
                if failures == 0 { delay = 450 }
                else if let store = self.store { delay = (try? store.retryDelay(failures: failures - 1)) ?? 30000 }
                else { delay = min(15000, 500 * (1 << failures)) } // Guests only poll.
                try? await Task.sleep(for:.milliseconds(delay))
            }
        }
    }

    private func call(_ path: String, _ body: JotValue? = nil) async throws -> JotValue {
        guard let token else { throw Loopback.Failure.expired }
        let reply = try await api.call(path,token:token,body:body)
        // A paused worker may already have received its HTTP response while
        // waiting to resume on the main actor. Retire it before UI or disk I/O.
        try Task.checkCancellation()
        guard self.token == token else { throw CancellationError() }
        return reply
    }

    private func version(_ reply: JotValue) throws -> Int {
        guard let cursor = reply["cursor"].integer, cursor > 0, reply["value"]["id"].text == account,
              reply["value"]["organizer"] == .bool(organizer), case .array = reply["value"]["events"],
              case .array = reply["value"]["tickets"] else { throw Loopback.Failure.invalid }
        return cursor
    }

    private func install(_ reply: JotValue, group: JotSessionGroup, watch: JotWatch?) throws {
        let cursor = try version(reply)
        let value = reply["value"]
        if let watch {
            guard group.watch(resource:resource) == watch, let last = group.cursor(resource:resource),
                  cursor >= last, cursor == last || group.update(watch,cursor:cursor,value:value)
            else { throw Loopback.Failure.invalid }
        } else {
            guard let read = group.pendingReads.first(where:{ $0.resource == resource }),
                  group.observe(read,scope:scope,layout:"festival-v1",cursor:cursor,value:value)
            else { throw Loopback.Failure.invalid }
        }
        store?.updateProgram(value["events"])
    }

    private func cycle(_ group: JotSessionGroup) async throws {
        if let write = group.pendingWrites.first {
            try await foreground(write,group)
            return
        }
        let watch = group.watch(resource:resource)
        if watch == nil && group.pendingReads.isEmpty { _ = screen?.refresh(resource) }
        let cursor = group.cursor(resource:resource)
        let queued = store?.next
        let full = queued != nil || !connected || watch == nil
        let path = full ? "snapshot" : "snapshot?after=\(cursor ?? 0)"
        let snapshot = try await call(path)
        guard group.watch(resource:resource) == watch, group.pendingWrites.isEmpty else { return }
        if snapshot != .null { try install(snapshot,group:group,watch:watch) }
        else if full { throw Loopback.Failure.invalid }
        if let store, snapshot != .null, let manual = store.pending {
            guard let ticket = group.watch(resource: resource) else { return }
            let request = manual["request"].text
            func current() -> Bool {
                self.group === group && self.store === store && group.watch(resource: resource) == ticket
                    && group.pendingWrites.isEmpty && store.pending == manual
            }
            let receipt = try await call("receipt",manual)
            guard current() else { return }
            func decision() throws -> JotWireOutbox.Recovery {
                try store.recover(request, receipt: receipt, observed: group.cursor(resource: resource))
            }
            var plan = try decision()
            if case .refresh = plan {
                let latest = try await call("snapshot")
                guard current() else { return }
                try install(latest, group: group, watch: ticket)
                plan = try decision()
            }
            switch plan {
            case .wait: break
            case .refresh: throw Loopback.Failure.invalid
            case .done, .refused:
                guard store.finish(request, applied: plan == .done, visible: store.visible) else {
                    throw Loopback.Failure.invalid
                }
                if let uncertain, uncertain.request == request {
                    if plan == .done { _ = group.acknowledgeWrite(uncertain.write) }
                    self.uncertain = nil
                }
                if plan == .refused { syncIssue = "A previous save was refused. Review your draft before retrying." }
                else { syncIssue = "" }
            }
        }
        setConnection(.live, "Live")
        guard let queued, let store, let ticket = group.watch(resource:resource) else { return }
        sending = true
        setConnection(.saving, "Syncing")
        defer { sending = false }
        try await deliver(queued, snapshot:snapshot, store:store, group:group, watch:ticket)
        setConnection(.live, "Live")
    }

    private func deliver(_ item:JotValue, snapshot:JotValue, store:FielddayStore,
                         group:JotSessionGroup, watch:JotWatch) async throws {
        func current() -> Bool {
            !Task.isCancelled && self.group === group && group.watch(resource:resource) == watch
                && group.pendingWrites.isEmpty && store.next == item
        }
        guard current() else { return }
        let body = JotValue.object(["request":item["request"],"command":item["command"]])
        let answer = try await call("receipt",body)
        guard current() else { return }
        var plan = try store.receipt(item, snapshot:snapshot, answer:answer)
        if plan.send {
            let reply = try await call("commit",body)
            guard current() else { return }
            plan = try store.commit(plan, reply:reply)
            if plan.done { try install(reply,group:group,watch:watch) }
        }
        if plan.done, let head = plan.cursor, let seen = group.cursor(resource:resource), head > seen {
            let fresh = try await call("snapshot")
            guard current() else { return }
            guard try version(fresh) >= head else { throw Loopback.Failure.invalid }
            try install(fresh,group:group,watch:watch)
        }
        guard current(), let cursor = group.cursor(resource:resource) else { return }
        try store.persist(plan, observed:cursor, visible:store.visible)
    }

    private func foreground(_ write:JotWrite, _ group:JotSessionGroup) async throws {
        guard let command = write.arguments.first, write.resource == resource else { throw Loopback.Failure.invalid }
        sending = true
        syncIssue = ""
        defer { sending = false }
        let body: JotValue
        do {
            body = try store?.stage(command) ?? .object(["request": .string(UUID().uuidString), "command": command])
        } catch {
            syncIssue = "Couldn’t prepare this save. Check your previous save and device storage."
            group.complete(write,with:.error(.object(["code":.string("storage"),"message":.string(syncIssue)])))
            setConnection(.connecting, "Checking")
            return
        }
        setConnection(.saving, "Saving")
        let request = body["request"].text
        do {
            let result = try await call("commit",body)
            if ["edit","create"].contains(command["kind"].text) {
                try store?.verify(request,reply:result)
            }
            if result["error"] != .null {
                group.complete(write,with:.error(result["error"]))
                store?.finish(request,applied:false,visible:store?.visible)
            } else {
                _ = try version(result)
                guard group.complete(write,with:.value(result["value"])) else { throw Loopback.Failure.invalid }
                if let store, ["edit", "create"].contains(command["kind"].text) {
                    store.leaveEditor()
                    if !store.finish(request, applied: true, visible: nil) {
                        syncIssue = "The server saved your change. Couldn’t clear the local draft yet."
                    }
                }
            }
            setConnection(.connecting, "Checking")
        } catch {
            if !Task.isCancelled, group.complete(write,with:.uncertain), store?.pending?["request"].text == request {
                uncertain = (request, write)
            }
            throw error
        }
    }
}
