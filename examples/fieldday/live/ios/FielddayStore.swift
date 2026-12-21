import Foundation

/// One organizer, one event, one device. Only allowlisted editor projections
/// reach disk. A successful queue mutation and its draft share one atomic file.
@MainActor final class FielddayStore {
    private enum Failure: LocalizedError {
        case invalid, busy, changed, full

        var errorDescription: String? {
            switch self {
            case .invalid: "Check your session details and try again."
            case .busy: "Check the previous save before scheduling another."
            case .changed: "The saved event changed in another window. Reopen it to continue."
            case .full: "Device storage is full. Keep your edits open."
            }
        }
    }

    // Never retain the original board, credentials, tickets or check-in totals.
    private struct Edit: Codable, Equatable {
        let id: Int
        let version: Int
        var title: String
        var place: String
        var time: String
        var kind: String
        var seats: Int
        var detail: String

        init(_ value: JotValue) throws {
            guard let id = value["id"].integer, let version = value["version"].integer,
                  let seats = value["seats"].integer,
                  case .string(let title) = value["title"], case .string(let place) = value["place"],
                  case .string(let time) = value["time"], case .string(let kind) = value["kind"],
                  case .string(let detail) = value["detail"] else { throw Failure.invalid }
            self.id = id
            self.version = version
            self.title = title
            self.place = place
            self.time = time
            self.kind = kind
            self.seats = seats
            self.detail = detail
            guard valid else { throw Failure.invalid }
        }

        var valid: Bool {
            let times = ["8:00 AM", "9:00 AM", "10:00 AM", "11:00 AM", "12:00 PM", "1:00 PM",
                         "2:00 PM", "3:00 PM", "4:00 PM", "5:00 PM", "6:30 PM", "7:00 PM", "8:00 PM"]
            return (0...Int(Int32.max)).contains(id) && (0...Int(Int32.max)).contains(version)
                && (id == 0) == (version == 0) && [1, 6, 12, 24, 60, 120].contains(seats)
                && ["Music", "Workshop", "Outdoors"].contains(kind) && times.contains(time)
                && [title, place, detail].allSatisfy { $0.utf16.count <= 4096 }
        }

        var complete: Bool {
            valid && [title, place, detail].allSatisfy { !$0.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty }
        }

        var value: JotValue {
            .object(["id": .int(id), "version": .int(version), "title": .string(title),
                     "place": .string(place), "time": .string(time), "kind": .string(kind),
                     "seats": .int(seats), "detail": .string(detail)])
        }
    }

    private struct Revision: Codable, Equatable {
        let base: Edit
        let local: Edit
        var id: Int { base.id }
        var value: JotValue { .object(["id": .int(id), "base": base.value, "local": local.value]) }
        var valid: Bool {
            base.valid && local.valid && id == local.id && base.version == local.version
        }

        init(_ row: JotValue) throws {
            base = try Edit(row["base"])
            local = try Edit(row["local"])
            guard id == row["id"].integer, valid else { throw Failure.invalid }
        }
    }

    /// The original file format has UUIDs and omits the derived row ID.
    /// Preserve it across upgrades, including a previously rebased request.
    private struct Delivery: Codable, Equatable {
        let request: UUID
        let original: Revision
        let change: Revision
        let reason: String

        init(manual: Revision, request: UUID) {
            self.request = request
            original = manual
            change = manual
            reason = ""
        }

        init(item: JotValue) throws {
            guard let id = UUID(uuidString: item["request"].text) else { throw Failure.invalid }
            request = id
            original = try Revision(item["command"]["original"])
            change = try Revision(item["command"]["change"])
            reason = item["reason"].text
        }

        func item(scope: String) -> JotValue {
            var fields: [String: JotValue] = [
                "id": .string(String(original.id)), "request": .string(request.uuidString),
                "command": .object(["scope": .string(scope), "original": original.value, "change": change.value]),
            ]
            if !reason.isEmpty { fields["reason"] = .string(reason) }
            return .object(fields)
        }
    }

    private struct Image: Codable {
        let schema: Int
        let account: String
        let event: String
        var program: [Edit] = []
        var drafts: [Revision] = []
        var queue: [Delivery] = []
        var manual: Delivery?

        func validate() throws {
            guard schema == 1,
                  program.allSatisfy({ $0.id > 0 && $0.complete }),
                  Set(program.map(\.id)).count == program.count,
                  drafts.allSatisfy({ $0.valid && $0.base != $0.local }),
                  Set(drafts.map(\.id)).count == drafts.count,
                  queue.allSatisfy({ drafts.contains($0.original) })
            else { throw Failure.invalid }
            if let manual {
                guard manual.original.valid, manual.original.local.complete,
                      manual.reason.isEmpty, manual.change == manual.original,
                      !queue.contains(where: { $0.request == manual.request || $0.original.id == manual.original.id })
                else { throw Failure.invalid }
            }
        }
    }

    private static let lock = NSLock()
    private static let limit = 768 * 1024
    private let file: URL
    private var previous: Data?
    private var state: Image
    // This handle runs the same pure outbox endpoint as the browser.
    // A decision becomes visible only after its file transaction commits.
    private let engine: JotModel
    private let scope: String
    private var active: JotValue?
    private var received: Revision?
    private(set) var visible: Int?
    private(set) var durable = true

    init(directory: URL, account: String, event: String) throws {
        guard ["desk", "studio"].contains(account), event.utf8.count == 48,
              event.utf8.allSatisfy({ (48...57).contains($0) || (97...102).contains($0) })
        else { throw Failure.invalid }
        scope = "fieldday:device:v2:\(account):\(event)"
        engine = try JotModel()
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
        file = directory.appendingPathComponent("fieldday-\(account)-\(event).json")
        previous = try Self.load(file)
        if let previous {
            state = try JSONDecoder().decode(Image.self, from: previous)
            guard state.account == account, state.event == event else { throw Failure.invalid }
            try state.validate()
        } else {
            state = Image(schema: 1, account: account, event: event)
        }
        active = try read(state.queue)
        if state.manual != nil { _ = try outbox().receiptBody() }
    }

    private func outbox(_ queue: [Delivery]? = nil) -> JotWireOutbox {
        JotWireOutbox(model: engine, scope: scope,
                      items: (queue ?? state.queue).map { $0.item(scope: scope) },
                      pending: state.manual.map { .init(request: $0.request.uuidString, draft: $0.original.value) })
    }

    private func read(_ queue: [Delivery]) throws -> JotValue? {
        let result = try outbox(queue).step("read")
        let next = result["next"]
        guard next != .null else { return nil }
        var item = result["body"].object
        guard item["request"] == next["request"], item["command"] != nil else { throw Failure.invalid }
        item["original"] = next["command"]["original"]
        item["id"] = next["command"]["original"]["id"]
        return .object(item)
    }

    func retryDelay(failures: Int) throws -> Int {
        try outbox().retryDelay(failures: failures)
    }

    private static func load(_ file: URL) throws -> Data? {
        guard FileManager.default.fileExists(atPath: file.path) else { return nil }
        let info = try file.resourceValues(forKeys: [.fileSizeKey, .isRegularFileKey, .isSymbolicLinkKey])
        guard info.isRegularFile == true, info.isSymbolicLink != true,
              let count = info.fileSize, count <= limit else { throw Failure.invalid }
        return try Data(contentsOf: file)
    }

    /// Serialize writes from multiple windows and reject stale owners. On a
    /// failed write, retain unsaved typing but never authorize a new delivery.
    private func save(_ candidate: Image) throws {
        do {
            try candidate.validate()
            let next = candidate.queue == state.queue ? active : try read(candidate.queue)
            let encoded = try JSONEncoder().encode(candidate)
            guard encoded.count <= Self.limit else { throw Failure.full }
            Self.lock.lock()
            defer { Self.lock.unlock() }
            guard try Self.load(file) == previous else { throw Failure.changed }
            #if os(iOS)
            try encoded.write(to: file, options: [.atomic, .completeFileProtection])
            #else
            try encoded.write(to: file, options: .atomic)
            #endif
            active = next
            state = candidate
            previous = encoded
            durable = true
        } catch {
            durable = false
            throw error
        }
    }

    var props: [String: JotValue] {
        [
            "cached": .array(state.program.map(\.value)),
            "durable": .bool(durable),
            "saved": .array(state.drafts.map(\.value)),
            "received": received?.value ?? .null,
        ]
    }

    /// Read the committed image, including a manual receipt while offline.
    /// A draft alone is never pending delivery. Image validation prevents a
    /// manual receipt and a queue entry from sharing the same editor ID.
    var changes: [JotWireStatus.Change] {
        var result = state.queue.map { item -> JotWireStatus.Change in
            let id = JotWireStatus.ID.int(item.original.id)
            return item.reason.isEmpty ? .queued(id) : .blocked(id, reason: item.reason)
        }
        if let manual = state.manual { result.append(.confirming(.int(manual.original.id))) }
        return result
    }

    var hasQueued: Bool { active != nil }
    // Another scene can sign out after this store was suspended. Recheck
    // ownership when reading work and again after each network round trip.
    private func stillCurrent() -> Bool {
        guard durable else { return false }
        Self.lock.lock()
        defer { Self.lock.unlock() }
        do {
            guard try Self.load(file) == previous else { throw Failure.changed }
            return true
        } catch {
            durable = false
            return false
        }
    }

    var next: JotValue? {
        guard let active, stillCurrent() else { return nil }
        return active
    }

    var pending: JotValue? {
        guard state.manual != nil, stillCurrent() else { return nil }
        return try? outbox().receiptBody()
    }

    func updateProgram(_ events: JotValue) {
        guard case .array(let values) = events, let program = try? values.map(Edit.init),
              Set(program.map(\.id)).count == program.count,
              program.allSatisfy({ $0.complete && $0.id > 0 }) else { return }
        if program == state.program && durable { return }
        state.program = program
        try? save(state)
    }

    private func removing(_ id: Int) throws -> Image {
        var candidate = state
        if let item = state.queue.first(where: { $0.original.id == id }) {
            guard !item.reason.isEmpty else { throw Failure.busy }
            let result = try outbox().step("remove", ["id": .string(String(id))])
            candidate.queue = try result["items"].values.map(Delivery.init)
        }
        return candidate
    }

    /// Only a committed editor projection can authorize a subsequent save
    /// or discard. Navigation clears that authority, never a pending delivery.
    func apply(_ intent: JotWireIntent, connected: Bool) throws {
        switch intent {
        case .draft(let row):
            let draft = try Revision(row)
            visible = draft.id
            try capture(draft)
        case .enqueue(let row):
            guard !connected, durable, let id = row["id"].integer, visible == id else { throw Failure.invalid }
            try enqueue(row)
        case .discard(let key):
            guard let id = key.integer, visible == id else { throw Failure.invalid }
            defer { leaveEditor() }
            try discard(id)
        case .leave:
            leaveEditor()
        }
    }

    private func capture(_ draft: Revision) throws {
        guard draft != received else { return }
        if state.drafts.contains(draft) {
            // Retrying a failed file write is not an edit to a blocked row.
            if !durable { try save(state) }
            return
        }
        if durable, draft.local == draft.base, !state.drafts.contains(where: { $0.id == draft.id }) { return }
        var changed = try removing(draft.id)
        if draft.local == draft.base {
            changed.drafts.removeAll { $0.id == draft.id }
        } else if let index = changed.drafts.firstIndex(where: { $0.id == draft.id }) {
            changed.drafts[index] = draft
        } else {
            changed.drafts.append(draft)
        }
        do { try save(changed) }
        catch {
            // Keep ordinary typing in memory, but never publish a queue
            // mutation that couldn't be written to disk.
            if changed.queue == state.queue { state.drafts = changed.drafts }
            throw error
        }
    }

    private func discard(_ id: Int) throws {
        var changed = try removing(id)
        changed.drafts.removeAll { $0.id == id }
        if changed.manual?.original.id == id { changed.manual = nil }
        try save(changed)
    }

    func leaveEditor() {
        visible = nil
        received = nil
    }

    func enqueue(_ row: JotValue) throws {
        let draft = try Revision(row)
        guard state.drafts.contains(draft) else { throw Failure.invalid }
        let result: JotValue
        do {
            result = try outbox().step("enqueue", ["draft": draft.value, "request": .string(UUID().uuidString)])
        } catch is JotWireOutbox.Rejection where state.manual?.original.id == draft.id {
            throw Failure.busy
        }
        var changed = state
        changed.queue = try result["items"].values.map(Delivery.init)
        try save(changed)
    }

    struct Decision {
        fileprivate let item: JotValue
        fileprivate let source: JotValue
        fileprivate let result: JotValue
        var send: Bool { result["status"] == .string("send") }
        var cursor: Int? { result["cursor"].integer }
        var done: Bool { result["status"] == .string("done") }
    }

    private var items: JotValue { .array(state.queue.map { $0.item(scope: scope) }) }

    func receipt(_ item: JotValue, snapshot: JotValue, answer: JotValue) throws -> Decision {
        guard next == item else { throw Failure.changed }
        let draft = state.drafts.first { $0.id == item["id"].integer }
        let result = try outbox().step("receipt", [
            "request": item["request"], "snapshot": snapshot, "receipt": answer,
            "draft": draft?.value ?? .null, "fresh": .string(UUID().uuidString),
        ])
        return Decision(item: item, source: items, result: result)
    }

    func commit(_ plan: Decision, reply: JotValue) throws -> Decision {
        guard next == plan.item, plan.send, let after = plan.cursor else { throw Failure.changed }
        let result = try outbox().step("commit", [
            "request": plan.item["request"], "after": .int(after), "reply": reply,
        ])
        return Decision(item: plan.item, source: items, result: result)
    }

    /// A late result must still own the exact queue. A confirmation cannot
    /// unlock its editor before the Rust screen observes that revision.
    func persist(_ plan: Decision, observed: Int, visible: Int?) throws {
        guard next == plan.item, items == plan.source else { throw Failure.changed }
        if plan.result["status"] == .string("retry") { return }
        var changed = state
        var accepted: Revision?
        if plan.done {
            guard let cursor = plan.cursor, observed >= cursor else { throw Failure.invalid }
            let original = try Revision(plan.item["original"])
            changed.drafts.removeAll { $0 == original }
            if original.id == visible { accepted = original }
        } else if !["replace", "blocked"].contains(plan.result["status"].text) {
            throw Failure.invalid
        }
        changed.queue = try plan.result["items"].values.map(Delivery.init)
        try save(changed)
        if let accepted { received = accepted }
    }

    /// Manual online writes have a separate receipt slot. Guest commands,
    /// attendance and reservations never become scheduled offline edits.
    func stage(_ command: JotValue) throws -> JotValue {
        guard ["edit", "create"].contains(command["kind"].text) else {
            return .object(["request": .string(UUID().uuidString), "command": command])
        }
        guard let id = command["id"].integer, let draft = state.drafts.first(where: { $0.id == id })
        else { throw Failure.invalid }
        var changed = try removing(id)
        let body = try outbox(changed.queue).stage(draft: draft.value, command: command)
        guard let request = UUID(uuidString: body["request"].text) else { throw Failure.invalid }
        changed.manual = Delivery(manual: draft, request: request)
        try save(changed)
        received = nil
        return body
    }

    func verify(_ request: String, reply: JotValue) throws {
        guard stillCurrent() else { throw Failure.changed }
        try outbox().verify(request: request, reply: reply)
    }

    func recover(_ request: String, receipt: JotValue, observed: Int?) throws -> JotWireOutbox.Recovery {
        guard stillCurrent() else { throw Failure.changed }
        return try outbox().recover(request: request, receipt: receipt, observed: observed)
    }

    /// Persist settlement before acknowledging any warning. An unrelated
    /// operation or failed file transaction leaves the original request intact.
    @discardableResult
    func finish(_ request: String, applied: Bool, visible: Int?) -> Bool {
        guard let manual = state.manual, manual.request.uuidString == request else { return false }
        let id = manual.original.id
        let current = state.drafts.first { $0.id == id }
        do {
            let clear = try outbox().shouldClearDraft(request: request, applied: applied, draft: current?.value)
            var changed = state
            changed.manual = nil
            if clear { changed.drafts.removeAll { $0.id == id } }
            try save(changed)
            if clear && id == visible { received = manual.original }
            return true
        } catch { return false }
    }

    func clear() throws {
        Self.lock.lock()
        defer { Self.lock.unlock() }
        guard try Self.load(file) == previous else { throw Failure.changed }
        if previous != nil { try FileManager.default.removeItem(at: file) }
        previous = nil
        active = nil
        state = Image(schema: 1, account: state.account, event: state.event)
        durable = true
        received = nil
    }
}
