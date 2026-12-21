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

        var normalized: Self {
            var result = self
            result.title = title.trimmingCharacters(in: .whitespacesAndNewlines)
            result.place = place.trimmingCharacters(in: .whitespacesAndNewlines)
            result.detail = detail.trimmingCharacters(in: .whitespacesAndNewlines)
            return result
        }

        var complete: Bool {
            let trimmed = normalized
            return valid && !trimmed.title.isEmpty && !trimmed.place.isEmpty && !trimmed.detail.isEmpty
        }

        var value: JotValue {
            .object(["id": .int(id), "version": .int(version), "title": .string(title),
                     "place": .string(place), "time": .string(time), "kind": .string(kind),
                     "seats": .int(seats), "detail": .string(detail)])
        }

        var command: JotValue {
            var fields = normalized.value.object
            fields["category"] = .string(kind)
            fields["kind"] = .string(id == 0 ? "create" : "edit")
            fields["name"] = .string("")
            fields["email"] = .string("")
            return .object(fields)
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

        init(manual: Revision) {
            request = UUID()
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
    }

    private func outbox(_ action: String, _ arguments: [String:JotValue] = [:],
                        queue: [Delivery]? = nil) throws -> JotValue {
        var message = arguments
        message["action"] = .string(action)
        message["scope"] = .string(scope)
        message["items"] = .array((queue ?? state.queue).map { $0.item(scope: scope) })
        let result = try engine.send("outbox", message)
        guard result["ok"] == .bool(true), case .array = result["items"] else { throw Failure.invalid }
        return result
    }

    private func read(_ queue: [Delivery]) throws -> JotValue? {
        let result = try outbox("read", queue: queue)
        let next = result["next"]
        guard next != .null else { return nil }
        var item = result["body"].object
        guard item["request"] == next["request"], item["command"] != nil else { throw Failure.invalid }
        item["original"] = next["command"]["original"]
        item["id"] = next["command"]["original"]["id"]
        return .object(item)
    }

    func retryDelay(failures: Int) throws -> Int {
        guard let ms = try outbox("retry", ["failures": .int(failures)])["delayMs"].integer else {
            throw Failure.invalid
        }
        return ms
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
            "deliveries": .array(state.queue.map {
                .object(["id": .int($0.original.id), "reason": .string($0.reason)])
            }),
        ]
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
        guard let manual = state.manual, stillCurrent() else { return nil }
        return .object(["request": .string(manual.request.uuidString), "command": manual.original.local.command])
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
            let result = try outbox("remove", ["id": .string(String(id))])
            candidate.queue = try result["items"].values.map(Delivery.init)
        }
        return candidate
    }

    func capture(_ row: JotValue) {
        guard let draft = try? Revision(row), draft != received else { return }
        if state.drafts.contains(draft) {
            // Retrying a failed file write is not an edit to a blocked row.
            if !durable { try? save(state) }
            return
        }
        guard var changed = try? removing(draft.id) else { return }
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
        }
    }

    func discard(_ id: Int) {
        guard var changed = try? removing(id) else { return }
        changed.drafts.removeAll { $0.id == id }
        if changed.manual?.original.id == id { changed.manual = nil }
        try? save(changed)
    }

    func leaveEditor() { received = nil }

    func enqueue(_ row: JotValue) throws {
        let draft = try Revision(row)
        guard state.drafts.contains(draft) else { throw Failure.invalid }
        guard state.manual?.original.id != draft.id else { throw Failure.busy }
        let result = try outbox("enqueue", ["draft": draft.value, "request": .string(UUID().uuidString)])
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
        let result = try outbox("receipt", [
            "request": item["request"], "snapshot": snapshot, "receipt": answer,
            "draft": draft?.value ?? .null, "fresh": .string(UUID().uuidString),
        ])
        return Decision(item: item, source: items, result: result)
    }

    func commit(_ plan: Decision, reply: JotValue) throws -> Decision {
        guard next == plan.item, plan.send, let after = plan.cursor else { throw Failure.changed }
        let result = try outbox("commit", [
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
    func stage(_ command: JotValue) throws -> String {
        guard ["edit", "create"].contains(command["kind"].text),
              let id = command["id"].integer, let draft = state.drafts.first(where: { $0.id == id })
        else { return UUID().uuidString }
        guard command == draft.local.command, draft.local.complete else { throw Failure.invalid }
        if let pending = state.manual, pending.original == draft {
            guard stillCurrent() else { throw Failure.changed }
            return pending.request.uuidString
        }
        var changed = try removing(id)
        let manual = Delivery(manual: draft)
        changed.manual = manual
        try save(changed)
        received = nil
        return manual.request.uuidString
    }

    func finish(_ request: String, applied: Bool, visible: Int?) {
        guard let manual = state.manual, manual.request.uuidString == request else { return }
        var changed = state
        changed.manual = nil
        let matches = applied && changed.drafts.contains(manual.original)
        if matches { changed.drafts.removeAll { $0 == manual.original } }
        do {
            try save(changed)
            if matches && manual.original.id == visible { received = manual.original }
        } catch { /* Retry the exact receipt after storage recovers. */ }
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
