import Foundation

/// One account and workspace per snapshot. Only projected editor fields
/// reach disk. A successful queue mutation and its draft share one atomic file.
@MainActor final class JotWireStore {
    private typealias Fields = [String: JotWireConfiguration.Field]
    private enum Failure: LocalizedError {
        case invalid, busy, changed, full

        var errorDescription: String? {
            switch self {
            case .invalid: "Check your details and try again."
            case .busy: "Check the previous save before scheduling another."
            case .changed: "The saved data changed in another window. Reopen it to continue."
            case .full: "Device storage is full. Keep your edits open."
            }
        }
    }

    // Account data outside the declared projection must never reach a snapshot.
    // Preserve the flat v1 JSON representation of each versioned row.
    private struct Edit: Codable, Equatable {
        let value: JotValue
        var id: Int { value["id"].integer ?? -1 }
        var version: Int { value["version"].integer ?? -1 }

        init(_ source: JotValue, fields: Fields) throws {
            var row = ["id": source["id"], "version": source["version"]]
            for key in fields.keys { row[key] = source[key] }
            value = .object(row)
            guard valid(fields) else { throw Failure.invalid }
        }

        init(from decoder: Decoder) throws { value = try JotValue(from: decoder) }
        func encode(to encoder: Encoder) throws { try value.encode(to: encoder) }

        func valid(_ fields: Fields) -> Bool {
            // A persisted row with extra keys belongs to a different schema.
            guard value.object.count == fields.count + 2,
                  (0...Int(Int32.max)).contains(id), (0...Int(Int32.max)).contains(version),
                  (id == 0) == (version == 0) else { return false }
            return fields.allSatisfy { name, field in
                switch (value[name], field.values, field.maxLength) {
                case (.string(let text), nil, let limit?): return text.utf16.count <= limit
                case (.string, let choices?, nil), (.int, let choices?, nil): return choices.contains(value[name])
                default: return false
                }
            }
        }

        func complete(_ fields: Fields) -> Bool {
            valid(fields) && fields.allSatisfy { name, field in
                field.maxLength == nil || !value[name].text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
            }
        }
    }

    private struct Revision: Codable, Equatable {
        let base: Edit
        let local: Edit
        var id: Int { base.id }
        var value: JotValue { .object(["id": .int(id), "base": base.value, "local": local.value]) }
        func valid(_ fields: Fields) -> Bool {
            base.valid(fields) && local.valid(fields) && id == local.id && base.version == local.version
        }

        init(_ row: JotValue, fields: Fields) throws {
            base = try Edit(row["base"], fields: fields)
            local = try Edit(row["local"], fields: fields)
            guard id == row["id"].integer, id == local.id, base.version == local.version else { throw Failure.invalid }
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

        init(item: JotValue, fields: Fields) throws {
            guard let id = UUID(uuidString: item["request"].text) else { throw Failure.invalid }
            request = id
            original = try Revision(item["command"]["original"], fields: fields)
            change = try Revision(item["command"]["change"], fields: fields)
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

        func validate(_ fields: Fields) throws {
            guard schema == 1,
                  program.allSatisfy({ $0.id > 0 && $0.complete(fields) }),
                  Set(program.map(\.id)).count == program.count,
                  drafts.allSatisfy({ $0.valid(fields) && $0.base != $0.local }),
                  Set(drafts.map(\.id)).count == drafts.count,
                  queue.allSatisfy({ drafts.contains($0.original) && $0.change.valid(fields) })
            else { throw Failure.invalid }
            if let manual {
                guard manual.original.valid(fields), manual.original.local.complete(fields),
                      manual.reason.isEmpty, manual.change == manual.original,
                      !queue.contains(where: { $0.request == manual.request || $0.original.id == manual.original.id })
                else { throw Failure.invalid }
            }
        }
    }

    private let fields: Fields
    private let edits: [String]
    private let storage: JotStorage
    private var state: Image
    // This handle runs the same pure outbox endpoint as the browser.
    // A decision becomes visible only after its file transaction commits.
    private let engine: JotModel
    private let scope: String
    private var active: JotValue?
    private var received: Revision?
    private(set) var visible: Int?
    private(set) var durable = true

    init(directory: URL, account: String, event: String, config: JotWireConfiguration) throws {
        func component(_ name: String) -> Bool {
            !name.isEmpty && name.utf8.allSatisfy {
                (48...57).contains($0) || (65...90).contains($0) || (97...122).contains($0) || $0 == 45 || $0 == 95
            }
        }
        guard component(config.storage), component(account),
              config.accounts.contains(where: { $0.id == account && $0.organizer }),
              !config.fields.isEmpty, config.fields["id"] == nil, config.fields["version"] == nil,
              event.utf8.count == 48,
              event.utf8.allSatisfy({ (48...57).contains($0) || (97...102).contains($0) })
        else { throw Failure.invalid }
        fields = config.fields
        edits = config.edits
        scope = "\(config.storage):device:v2:\(account):\(event)"
        engine = try JotModel()
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
        let file = directory.appendingPathComponent("\(config.storage)-\(account)-\(event).json")
        storage = try Self.access { try JotStorage(file: file, limit: 768 * 1024) }
        if let previous = storage.bytes {
            state = try JSONDecoder().decode(Image.self, from: previous)
            guard state.account == account, state.event == event else { throw Failure.invalid }
            try state.validate(fields)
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

    private static func access<T>(_ operation: () throws -> T) throws -> T {
        do { return try operation() }
        catch JotStorage.Failure.invalid { throw Failure.invalid }
        catch JotStorage.Failure.changed { throw Failure.changed }
        catch JotStorage.Failure.full { throw Failure.full }
    }

    /// Serialize writes from multiple windows and reject stale owners. On a
    /// failed write, retain unsaved typing but never authorize a new delivery.
    private func save(_ candidate: Image) throws {
        do {
            try candidate.validate(fields)
            let next = candidate.queue == state.queue ? active : try read(candidate.queue)
            let encoded = try JSONEncoder().encode(candidate)
            try Self.access { try storage.replace(with: encoded) }
            active = next
            state = candidate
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
        do {
            try storage.checkCurrent()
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

    func updateProgram(_ records: JotValue) {
        guard case .array(let values) = records, let program = try? values.map({ try Edit($0, fields: fields) }),
              Set(program.map(\.id)).count == program.count,
              program.allSatisfy({ $0.complete(fields) && $0.id > 0 }) else { return }
        if program == state.program && durable { return }
        state.program = program
        try? save(state)
    }

    private func removing(_ id: Int) throws -> Image {
        var candidate = state
        if let item = state.queue.first(where: { $0.original.id == id }) {
            guard !item.reason.isEmpty else { throw Failure.busy }
            let result = try outbox().step("remove", ["id": .string(String(id))])
            candidate.queue = try result["items"].values.map { try Delivery(item: $0, fields: fields) }
        }
        return candidate
    }

    /// Only a committed editor projection can authorize a subsequent save
    /// or discard. Navigation clears that authority, never a pending delivery.
    func apply(_ intent: JotWireIntent, connected: Bool) throws {
        switch intent {
        case .draft(let row):
            let draft = try Revision(row, fields: fields)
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
        let draft = try Revision(row, fields: fields)
        guard state.drafts.contains(draft) else { throw Failure.invalid }
        let result: JotValue
        do {
            result = try outbox().step("enqueue", ["draft": draft.value, "request": .string(UUID().uuidString)])
        } catch is JotWireOutbox.Rejection where state.manual?.original.id == draft.id {
            throw Failure.busy
        }
        var changed = state
        changed.queue = try result["items"].values.map { try Delivery(item: $0, fields: fields) }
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
            let original = try Revision(plan.item["original"], fields: fields)
            changed.drafts.removeAll { $0 == original }
            if original.id == visible { accepted = original }
        } else if !["replace", "blocked"].contains(plan.result["status"].text) {
            throw Failure.invalid
        }
        changed.queue = try plan.result["items"].values.map { try Delivery(item: $0, fields: fields) }
        try save(changed)
        if let accepted { received = accepted }
    }

    /// Only configured editor writes use the manual receipt slot.
    func stage(_ command: JotValue) throws -> JotValue {
        guard edits.contains(command["kind"].text) else {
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
        try Self.access { try storage.replace(with: nil) }
        active = nil
        state = Image(schema: 1, account: state.account, event: state.event)
        durable = true
        leaveEditor()
    }
}
