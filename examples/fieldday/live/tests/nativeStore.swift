// Headless tests. Link with the same JotValue and FielddayStore as the app.
import Foundation

@main
enum NativeStoreRegression {
    static let event = String(repeating: "a", count: 48)
    static let base: JotValue = .object([
        "id": .int(1), "version": .int(1), "title": .string("River"),
        "time": .string("9:00 AM"), "kind": .string("Outdoors"),
        "place": .string("Pier"), "seats": .int(12), "detail": .string("Bring water"),
    ])

    static func changing(_ value: JotValue, _ fields: [String: JotValue]) -> JotValue {
        .object(value.object.merging(fields) { _, new in new })
    }

    static func row(_ original: JotValue, _ fields: [String: JotValue]) -> JotValue {
        .object(["id": original["id"], "base": original, "local": changing(original, fields)])
    }

    static func rejects(_ operation: () throws -> Void) {
        do { try operation() } catch { return }
        preconditionFailure("Unexpected acceptance")
    }

    static func main() throws {
        let directory = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: directory) }
        func open(_ account: String = "desk", _ scope: String = event) throws -> FielddayStore {
            try FielddayStore(directory: directory, account: account, event: scope)
        }
        let file = directory.appendingPathComponent("fieldday-desk-\(event).json")
        rejects { _ = try open("rowan") }
        rejects { _ = try open("desk", "../other-device") }

        var store = try open()
        let extra: [String: JotValue] = [
            "tickets": .array([.string("PRIVATE")]), "token": .string("PRIVATE"),
            "email": .string("PRIVATE"), "taken": .int(3), "arrived": .int(2),
        ]
        let second = changing(base, ["id": .int(2)])
        store.updateProgram(.array([changing(base, extra), second]))
        store.updateProgram(.array([base, base]))
        let draft = row(base, ["place": .string("Gallery")])
        store.capture(row(changing(base, extra), ["place": .string("Gallery")]))
        store = try open()
        precondition(store.props["cached"] == .array([base, second]))
        precondition(store.props["saved"] == .array([draft]) && store.next == nil)
        let other = try open("studio")
        let differentEvent = try open("desk", String(repeating: "b", count: 48))
        precondition(other.props["saved"] == .array([]) && differentEvent.props["cached"] == .array([]))
        try store.enqueue(draft)
        let contents = try String(contentsOf: file, encoding: .utf8)
        for field in ["PRIVATE", "tickets", "taken", "arrived", "token", "email"] {
            precondition(!contents.contains(field))
        }
        print("PASS  Scoped offline program and draft retain only public editor fields")

        let first = store.next!
        store.capture(row(base, ["place": .string("Unconfirmed")]))
        store.discard(1)
        rejects { try store.enqueue(draft) }
        store = try open()
        precondition(store.next == first && store.next?["command"]["kind"] == .string("edit"))
        precondition(first["command"]["category"] == base["kind"] && first["command"]["name"] == .string(""))
        let send = try store.rebase(first, events: .array([base]), visible: 1)
        precondition(send)
        let revision2 = changing(base, ["title": .string("Walk"), "version": .int(2)])
        let retry = try store.rebase(first, events: .array([revision2]), visible: 1)
        precondition(!retry)
        let rebased = store.next!
        precondition(first["request"] != rebased["request"] && rebased["original"] == draft)
        precondition(rebased["command"]["place"] == .string("Gallery"))
        precondition(rebased["command"]["title"] == .string("Walk"))
        precondition(rebased["command"]["version"] == .int(2))
        store.accept(first, visible: 1)
        rejects { try store.rebase(rebased, events: .array([base]), visible: 1) }
        store = try open()
        precondition(store.next == rebased)
        let same = changing(revision2, ["version": .int(3), "place": .string("Gallery")])
        try store.rebase(rebased, events: .array([same]), visible: 1)
        precondition(store.next == nil && store.props["received"] == draft)
        store.leaveEditor()
        print("PASS  A confirmed stale edit rebases atomically, ignores late replies and converges without a duplicate")

        let both = row(base, ["place": .string("Gallery"), "detail": .string("Meet at noon")])
        let another = row(second, ["title": .string("Second session")])
        for entry in [both, another] {
            store.capture(entry)
            try store.enqueue(entry)
        }
        try store.rebase(store.next!, events: .array([same]), visible: 1)
        let moved = changing(same, ["version": .int(4), "place": .string("Terrace")])
        try store.rebase(store.next!, events: .array([moved]), visible: 1)
        store = try open()
        precondition(store.props["deliveries"]!.values[0]["reason"].text.contains("overlap"))
        precondition(store.next?["id"] == .int(2))
        store.accept(store.next!, visible: 1)
        precondition(store.props["received"] == .null && store.props["saved"] == .array([both]))
        store.capture(both)
        precondition(!store.props["deliveries"]!.values.isEmpty)
        let resolved = row(moved, ["place": .string("Gallery"), "detail": .string("Meet at noon")])
        store.capture(resolved)
        precondition(store.props["deliveries"] == .array([]))
        print("PASS  A second race compares original intent and pauses only the conflicting session")

        let manual = changing(first["command"], ["title": moved["title"], "detail": .string("Meet at noon"), "version": .int(4)])
        let request = try store.stage(manual)
        store = try open()
        let repeated = try store.stage(manual)
        precondition(request == repeated && store.pending?["command"] == manual)
        rejects { try store.enqueue(resolved) }
        let pause = try store.stage(.object(["kind": .string("pause")]))
        store.finish(pause, applied: true, visible: 1)
        precondition(store.pending?["request"] == .string(request))
        let newer = row(moved, ["place": .string("Newer")])
        store.capture(newer)
        store.finish(request, applied: true, visible: 1)
        precondition(store.pending == nil && store.props["saved"] == .array([newer]))
        precondition(store.props["received"] == .null)
        store.discard(1)
        print("PASS  Manual receipt identity survives restart and preserves later input")

        let blank = changing(base, ["id": .int(0), "version": .int(0), "title": .string("")])
        let partial = row(blank, ["title": .string(" ")])
        store.capture(partial)
        rejects { try store.enqueue(partial) }
        let create = row(blank, ["title": .string("  Festival  ")])
        for entry in [create, another] {
            store.capture(entry)
            try store.enqueue(entry)
        }
        let creation = store.next!
        precondition(creation["command"]["kind"] == .string("create"))
        precondition(creation["command"]["title"] == .string("Festival"))
        store.accept(creation, visible: 0)
        store.accept(store.next!, visible: 0)
        precondition(store.props["received"] == create && !store.hasQueued)
        store.leaveEditor()
        print("PASS  New sessions require complete input and visible confirmations stay pinned")

        let stale = try open()
        store.capture(draft)
        try store.enqueue(draft)
        stale.capture(another)
        precondition(!stale.durable && stale.props["saved"] == .array([another]))
        rejects { try stale.enqueue(another) }
        rejects { try stale.clear() }
        precondition(stale.next == nil)
        store = try open()
        precondition(store.next?["original"] == draft)
        let intact = try Data(contentsOf: file)
        let inFlight = store.next!
        try Data("not an image".utf8).write(to: file)
        store.accept(inFlight, visible: 1)
        precondition(!store.durable && store.next == nil && store.props["received"] == .null)
        rejects { _ = try open() }
        try intact.write(to: file)
        var corrupted = try JSONDecoder().decode(JotValue.self, from: intact)
        let entry = corrupted["queue"].values[0]
        let altered = changing(entry["change"]["local"], ["title": .string("Surprise")])
        let change = changing(entry["change"], ["local": altered])
        corrupted = changing(corrupted, ["queue": .array([changing(entry, ["change": change])])])
        try JSONEncoder().encode(corrupted).write(to: file)
        rejects { _ = try open() }
        try intact.write(to: file)
        store = try open()
        let suspended = try open()
        let scheduled = suspended.next!
        other.capture(another)
        try store.clear()
        precondition(suspended.next == nil, "A stale window could send an edit cleared on sign-out")
        let released = try suspended.rebase(scheduled, events: .array([base]), visible: 1)
        precondition(!released)
        let unchanged = try open("studio")
        precondition(unchanged.props["saved"] == .array([another]))
        precondition(!FileManager.default.fileExists(atPath: file.path))
        print("PASS  Damaged files, stale writers and failed acknowledgements fail closed. Logout clears only this owner")

        let temporary = directory.appendingPathComponent("offline")
        let unavailable = try FielddayStore(directory: temporary, account: "desk", event: event)
        try FileManager.default.removeItem(at: temporary)
        try Data().write(to: temporary)
        unavailable.capture(draft)
        precondition(!unavailable.durable && unavailable.props["saved"] == .array([draft]))
        rejects { try unavailable.enqueue(draft) }
        precondition(!unavailable.hasQueued && unavailable.next == nil)
        try FileManager.default.removeItem(at: temporary)
        try FileManager.default.createDirectory(at: temporary, withIntermediateDirectories: true)
        unavailable.capture(draft)
        try unavailable.enqueue(draft)
        let recovered = try FielddayStore(directory: temporary, account: "desk", event: event)
        precondition(recovered.durable && recovered.next?["original"] == draft)
        print("PASS  A failed write preserves typing without scheduling it until storage is restored")
    }
}
