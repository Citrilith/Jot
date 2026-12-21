import Foundation

/// One organizer, one event, one device. Only allowlisted editor projections
/// reach disk. A successful queue mutation and its draft share one atomic file.
final class FielddayStore {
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

        init(base: Edit, local: Edit) {
            self.base = base
            self.local = local
        }

        init(_ row: JotValue) throws {
            try self.init(base: Edit(row["base"]), local: Edit(row["local"]))
            guard id == row["id"].integer, valid else { throw Failure.invalid }
        }

        /// Always compare against the original offline edit. An earlier
        /// rebase might have temporarily agreed with another device.
        func merged(onto latest: Edit) -> Revision? {
            guard latest.id == id, latest.version >= base.version else { return nil }
            if latest.version == base.version { return latest == base ? self : nil }
            let mine = local.normalized
            var combined = latest
            func copy<T: Equatable>(_ field: WritableKeyPath<Edit, T>) -> Bool {
                let before = base[keyPath: field], proposed = mine[keyPath: field]
                if proposed == before { return true }
                let current = latest[keyPath: field]
                if current != before && current != proposed { return false }
                combined[keyPath: field] = proposed
                return true
            }
            guard copy(\.title), copy(\.place), copy(\.time), copy(\.kind), copy(\.seats), copy(\.detail)
            else { return nil }
            return Revision(base: latest, local: combined)
        }
    }

    private struct Delivery: Codable, Equatable {
        var request = UUID()
        let original: Revision
        var change: Revision
        var reason = ""

        var body: JotValue {
            .object(["request": .string(request.uuidString), "command": change.local.command])
        }

        var value: JotValue {
            var item = body.object
            item["id"] = .int(original.id)
            item["original"] = original.value
            item["change"] = change.value
            return .object(item)
        }

        var valid: Bool {
            original.valid && change.valid && original.local.complete && change.local.complete
                && original.merged(onto: change.base) == change && reason.utf16.count <= 1024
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
            guard schema == 1, queue.count <= 64,
                  program.allSatisfy({ $0.id > 0 && $0.complete }),
                  Set(program.map(\.id)).count == program.count,
                  drafts.allSatisfy({ $0.valid && $0.base != $0.local }),
                  Set(drafts.map(\.id)).count == drafts.count,
                  Set(queue.map(\.request)).count == queue.count,
                  Set(queue.map { $0.original.id }).count == queue.count,
                  queue.allSatisfy({ $0.valid && drafts.contains($0.original) })
            else { throw Failure.invalid }
            if let manual {
                guard manual.valid, manual.reason.isEmpty, manual.change == manual.original,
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
    private var received: Revision?
    private(set) var durable = true

    init(directory: URL, account: String, event: String) throws {
        guard ["desk", "studio"].contains(account), event.utf8.count == 48,
              event.utf8.allSatisfy({ (48...57).contains($0) || (97...102).contains($0) })
        else { throw Failure.invalid }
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

    var hasQueued: Bool { state.queue.contains { $0.reason.isEmpty } }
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
        guard let item = state.queue.first(where: { $0.reason.isEmpty }), stillCurrent() else { return nil }
        return item.value
    }

    var pending: JotValue? {
        guard let manual = state.manual, stillCurrent() else { return nil }
        return manual.body
    }

    func updateProgram(_ events: JotValue) {
        guard case .array(let values) = events, let program = try? values.map(Edit.init),
              Set(program.map(\.id)).count == program.count,
              program.allSatisfy({ $0.complete && $0.id > 0 }) else { return }
        if program == state.program && durable { return }
        state.program = program
        try? save(state)
    }

    func capture(_ row: JotValue) {
        guard let draft = try? Revision(row), draft != received else { return }
        if let item = state.queue.first(where: { $0.original.id == draft.id }) {
            guard !item.reason.isEmpty, item.original != draft else { return }
            state.queue.removeAll { $0.original.id == draft.id }
        }
        if state.drafts.contains(draft) && durable { return }
        if draft.local == draft.base {
            state.drafts.removeAll { $0.id == draft.id }
        } else if let index = state.drafts.firstIndex(where: { $0.id == draft.id }) {
            state.drafts[index] = draft
        } else {
            state.drafts.append(draft)
        }
        try? save(state)
    }

    func discard(_ id: Int) {
        guard !state.queue.contains(where: { $0.original.id == id && $0.reason.isEmpty }) else { return }
        var changed = state
        changed.drafts.removeAll { $0.id == id }
        changed.queue.removeAll { $0.original.id == id }
        if changed.manual?.original.id == id { changed.manual = nil }
        try? save(changed)
    }

    func leaveEditor() { received = nil }

    func enqueue(_ row: JotValue) throws {
        let draft = try Revision(row)
        guard draft.local.complete, draft.base != draft.local, state.drafts.contains(draft) else {
            throw Failure.invalid
        }
        guard state.manual?.original.id != draft.id,
              !state.queue.contains(where: { $0.original.id == draft.id }) else { throw Failure.busy }
        var changed = state
        changed.queue.append(Delivery(original: draft, change: draft))
        try save(changed)
    }

    /// Only the exact pending request can affect its draft. Acknowledging a
    /// different row cannot overwrite the visible editor's receipt.
    func accept(_ item: JotValue, visible: Int?) {
        guard let pending = state.queue.first(where: { $0.value == item && $0.reason.isEmpty }) else { return }
        var changed = state
        changed.queue.removeAll { $0.request == pending.request }
        changed.drafts.removeAll { $0 == pending.original }
        do {
            try save(changed)
            if pending.original.id == visible { received = pending.original }
        } catch { /* The original request remains on disk for receipt recovery. */ }
    }

    func block(_ item: JotValue, reason: String) {
        guard let index = state.queue.firstIndex(where: { $0.value == item && $0.reason.isEmpty }) else { return }
        var changed = state
        changed.queue[index].reason = reason.isEmpty || reason.utf16.count > 1024
            ? "Review this draft before saving." : reason
        try? save(changed)
    }

    /// Returns true only when the original payload may be sent unchanged.
    /// A replacement must be re-read and checked under its own request UUID.
    @discardableResult
    func rebase(_ item: JotValue, events: JotValue, visible: Int?) throws -> Bool {
        guard let active = state.queue.firstIndex(where: { $0.value == item && $0.reason.isEmpty }),
              stillCurrent() else { return false }
        let delivery = state.queue[active]
        let current = delivery.change.base
        if current.id == 0 { return true }
        guard case .array(let values) = events else { throw Failure.invalid }
        let matches = values.filter { $0["id"].integer == current.id }
        if matches.isEmpty {
            block(item, reason: "This session is no longer available. Your draft is still here.")
            return false
        }
        let latest = try Edit(matches[0])
        guard matches.count == 1, latest.complete, latest.version >= current.version else { throw Failure.invalid }
        if latest.version == current.version {
            if current == latest { return true }
            block(item, reason: "The saved version could not be verified. Review your draft.")
        } else if let merged = delivery.original.merged(onto: latest) {
            if merged.local == latest {
                accept(item, visible: visible)
            } else {
                var changed = state
                changed.queue[active] = Delivery(original: delivery.original, change: merged)
                try save(changed)
            }
        } else {
            block(item, reason: "Two edits overlap. Review the published version and your draft before saving.")
        }
        return false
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
        guard !state.queue.contains(where: { $0.original.id == id && $0.reason.isEmpty }) else {
            throw Failure.busy
        }
        var changed = state
        changed.queue.removeAll { $0.original.id == id }
        let manual = Delivery(original: draft, change: draft)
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
        state = Image(schema: 1, account: state.account, event: state.event)
        durable = true
        received = nil
    }
}
