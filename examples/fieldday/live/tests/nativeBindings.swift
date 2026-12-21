import Foundation

// Use the compiled Fieldday form, including the model's conditional notice
// and the nested status and props callback that follows an accepted edit.
@main @MainActor
enum NativeBindings {
    static func main() throws {
        let resource = JotValue.string("live.board")
        for invalid in [
            ["resource": resource, "action": .string("enqueue"), "draft": .object([:])],
            ["resource": resource, "action": .string("leave"), "id": .int(1)],
            ["resource": resource, "action": .string("discard"), "id": .bool(true)],
            ["resource": resource, "action": .string("discard"), "id": .int(Int.max)],
            ["resource": resource, "action": .string("unknown"), "id": .int(1)],
            ["resource": .string("live"), "action": .string("leave")],
        ] {
            precondition(JotWireIntent(.object(invalid)) == nil)
        }
        for (field, key) in [("title", "title"), ("venue", "place"), ("description", "detail")] {
            try exercise(field, key, .string("F"), .string("Fieldday"), typing: true)
        }
        try exercise("start", "time", .string("8:00 AM"), .string("10:00 AM"))
        try exercise("kind", "kind", .string("Music"), .string("Workshop"))
        try exercise("capacity", "seats", .int(6), .int(24))
        print("PASS  Named SwiftUI bindings and scoped JotWire drafts, navigation, discard and offline delivery")
        print("PASS  Atomic JotWire status, blocked and queued counts, interrupted saves, stale owners and recovery")
    }

    static func exercise(_ name: String, _ key: String, _ first: JotValue, _ second: JotValue,
                         typing: Bool = false) throws {
        let group = try JotSessionGroup()
        let screen = group["fieldday"]!
        let board = JotValue.object([
            "id": .string("desk"), "name": .string("Organizer"), "organizer": .bool(true), "tickets": .array([]),
            "events": .array([.object([
                "id": .int(1), "title": .string("Event"), "kind": .string("Outdoors"), "place": .string("Park"),
                "seats": .int(12), "open": .bool(true), "version": .int(1), "taken": .int(0),
                "arrived": .int(0), "detail": .string("Description"), "time": .string("9:00 AM"),
            ])]),
        ])
        let directory = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: directory) }
        let store = try FielddayStore(directory: directory, account: "desk", event: String(repeating: "a", count: 48))
        var connected = true
        var intents: [JotWireIntent] = []
        func target() -> JotWireTarget {
            group.wireTarget(screen: "fieldday", resource: "live.board")!
        }
        func feedback() {
            let status = JotWireStatus(status: connected ? .live : .offline, changes: store.changes)
            precondition(group.updateWire(target(), status: status, props: store.props))
        }
        func part(_ label: String) -> JotNode? { screen.root.first { $0.attrs["part"].text == label } }
        func field() -> JotNode { screen.root.first { $0.attrs["name"].text == name }! }
        func rejectsBinding(_ screen: String) {
            do { try group.bindWire(screen: screen, resource: "live.board") { _ in preconditionFailure() } }
            catch { return }
            preconditionFailure("Unexpected binding")
        }
        rejectsBinding("fieldday")
        precondition(group.wireTarget(screen: "fieldday", resource: "live.board") == nil)
        precondition(group.changeSession(active: true))
        group.onResponse = { [weak group] _, frame in
            precondition(group?.revision == frame["revision"].integer, "Obsolete frame after wire feedback")
        }
        rejectsBinding("other")
        try group.bindWire(screen: "fieldday", resource: "live.other") { _ in preconditionFailure("Wrong resource") }
        try group.bindWire(screen: "fieldday", resource: "live.board") { intent in
            intents.append(intent)
            do { try store.apply(intent, connected: connected) }
            catch { preconditionFailure(error.localizedDescription) }
            feedback()
        }
        rejectsBinding("fieldday")
        let initial = target()
        feedback()
        precondition(!group.updateWire(initial, status: .init(status: .offline)))
        precondition(group.observe(group.pendingReads[0], scope: "test", layout: "festival-v1", cursor: 1, value: board))
        precondition(screen.press(part("organize")!))
        if name == "title" {
            let another = try JotSessionGroup()
            precondition(another.changeSession(active: true))
            let invalid = JotWireStatus(status: .offline, changes: [.queued(.int(1)), .confirming(.int(1))])
            let current = target()
            precondition(!another.updateWire(current, status: .init(status: .live), props: store.props))
            precondition(!group.updateWire(current, status: invalid))
            precondition(!group.updateWire(current, status: .init(status: .offline), props: ["unknown": .bool(true)]))
            precondition(current == target() && part("pendingSummary") == nil)
            let changes: [JotWireStatus.Change] = [.queued(.int(1)), .blocked(.int(2), reason: "Review")]
            precondition(group.updateWire(current, status: .init(status: .error, error: "Interrupted", changes: changes)))
            precondition(part("syncError")?.text.contains("Interrupted") == true)
            precondition(part("pendingSummary")?.text.contains("2 pending changes") == true)
            feedback()
            precondition(part("syncError") == nil && part("pendingSummary") == nil)
        }
        precondition(intents.isEmpty)
        precondition(screen.press(part("editSession")!))
        precondition(intents.count == 1 && store.visible == 1 && store.props["saved"] == .array([]))
        let binding = field().id
        precondition(part("localDraft") == nil)
        precondition(screen.edit(binding, value: first, fromTextField: typing))
        precondition(part("localDraft") != nil, "No draft notice for \(name)")
        precondition(field().id == binding, "Moved \(name) from \(binding) to \(field().id)")
        precondition(screen.edit(binding, value: second, fromTextField: typing))
        precondition(field().attrs["value"] == second)
        let row = store.props["saved"]!.values[0]
        precondition(row["local"][key] == second)
        precondition(intents.count == 3 && intents.last == .draft(row) && store.next == nil)
        precondition(screen.press(part("draftBack")!))
        precondition(intents.last == .leave && store.visible == nil)
        precondition(screen.press(part("resume")!))
        precondition(intents.last == .draft(row) && store.visible == 1)
        if name == "title" || name == "capacity" {
            connected = false
            feedback()
            let save = part("saveOffline")!
            precondition(screen.press(save) && !screen.press(save))
            precondition(intents.last == .enqueue(row) && store.next?["original"] == row)
            precondition(part("queued") != nil && field().disabled)
            connected = true
            feedback()
            precondition(part("queued") != nil && field().disabled)
        } else if name == "description" {
            screen.submit(from: binding)
            let write = group.pendingWrites[0]
            let sent = try store.stage(write.arguments[0])
            precondition(group.updateWire(target(), status: .init(status: .saving, changes: store.changes)))
            precondition(group.complete(write, with: .uncertain))
            let warning = screen.message
            precondition(warning != nil)
            let bad = JotWireStatus(status: .live, changes: [.queued(.string("1"))])
            precondition(!group.updateWire(target(), status: bad))
            precondition(screen.message == warning, "A malformed host update replaced the uncertain write")
            let outage = JotWireStatus(status: .error, error: "Connection lost", changes: store.changes)
            precondition(group.updateWire(target(), status: outage, props: store.props))
            precondition(part("confirming") != nil && part("syncError") != nil)
            precondition(screen.message == warning, "A status refresh acknowledged a lost write")
            precondition(store.finish(sent["request"].text, applied: true, visible: store.visible))
            feedback()
            precondition(group.acknowledgeWrite(write) && screen.message == nil)
            precondition(part("applied") != nil && part("confirming") == nil && part("syncError") == nil)
            precondition(screen.press(part("done")!))
            precondition(intents.last == .leave)
        } else {
            precondition(screen.press(part("discard")!))
            precondition(intents.last == .discard(.int(1)) && store.visible == nil)
            precondition(store.props["saved"] == .array([]))
        }
        precondition(intents.count == 6)
        let previousOwner = target()
        precondition(group.changeSession(active: true))
        precondition(!group.updateWire(previousOwner, status: .init(status: .live), props: store.props))
        precondition(group.wireTarget(screen: "fieldday", resource: "bad") == nil)
        try group.bindWire(screen: "fieldday", resource: "live.board") { _ in }
        precondition(intents.count == 6)
    }
}
