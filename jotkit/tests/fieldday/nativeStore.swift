// Headless tests. Link with the same JotValue and JotWireStore as the app.
import Foundation

@main @MainActor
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

    static func snapshots(in directory: URL) throws {
        let file = directory.appendingPathComponent("snapshot.bin")
        let writer = try JotStorage(file: file, limit: 3)
        let stale = try JotStorage(file: file, limit: 3)
        let data = Data([1, 2, 3])
        try writer.replace(with: data)
        rejects { try stale.checkCurrent() }
        rejects { try stale.replace(with: nil) }
        rejects { try stale.replace(with: Data()) }
        rejects { try writer.replace(with: Data([1, 2, 3, 4])) }
        rejects { _ = try JotStorage(file: file, limit: 2) }
        try writer.checkCurrent()
        precondition(writer.bytes == data && stale.bytes == nil)
        let link = directory.appendingPathComponent("link")
        try FileManager.default.createSymbolicLink(at: link, withDestinationURL: file)
        rejects { _ = try JotStorage(file: link, limit: 3) }
        try writer.replace(with: nil)
        precondition(writer.bytes == nil && !FileManager.default.fileExists(atPath: file.path))
        print("PASS  JotStorage rejects oversized snapshots, links and stale writes or deletion")
    }

    // A different row schema must work without compiled Swift model types.
    // Use local drafts only. Queued delivery has its own app-specific Rust policy.
    static func projection(in directory: URL) throws {
        guard let path = ProcessInfo.processInfo.environment["JOT_WIRE_CONFIG"] else {
            preconditionFailure("Set JOT_WIRE_CONFIG to the generated app configuration")
        }
        let source = try Data(contentsOf: URL(fileURLWithPath: path))
        let json = try JSONDecoder().decode(JotValue.self, from: source)
        let rules = changing(json, [
            "storage": .string("notebook"),
            "fields": .object([
                "summary": .object(["maxLength": .int(6)]),
                "priority": .object(["values": .array([.int(1), .int(2)])]),
                "color": .object(["values": .array([.string("teal"), .string("lime")])]),
            ]),
        ])
        let config = try JSONDecoder().decode(JotWireConfiguration.self, from: JSONEncoder().encode(rules))
        func open() throws -> JotWireStore {
            try JotWireStore(directory: directory, account: "desk", event: event, config: config)
        }
        let note: JotValue = .object([
            "id": .int(2), "version": .int(1), "summary": .string("Plan"),
            "priority": .int(1), "color": .string("teal"),
        ])
        let privateNote = changing(note, ["owner": .string("PRIVATE")])
        let draft = row(note, ["summary": .string("Review")])
        let store = try open()
        store.updateProgram(.array([privateNote]))
        try store.apply(.draft(row(privateNote, ["summary": .string("Review")])), connected: false)
        let file = directory.appendingPathComponent("notebook-desk-\(event).json")
        let bytes = try Data(contentsOf: file)
        precondition(!String(decoding: bytes, as: UTF8.self).contains("PRIVATE"))
        let restored = try open()
        precondition(restored.props["cached"] == .array([note]) && restored.props["saved"] == .array([draft]))
        for invalid: [String: JotValue] in [
            ["summary": .string("abcdefg")], ["summary": .string("🟦🟦🟦🟦")],
            ["summary": .null], ["priority": .string("1")], ["priority": .int(3)],
            ["color": .string("red")], ["color": .bool(true)], ["version": .int(0)],
        ] {
            rejects { try restored.apply(.draft(row(note, invalid)), connected: false) }
            restored.updateProgram(.array([changing(note, invalid)]))
        }
        let unchanged = try Data(contentsOf: file)
        precondition(unchanged == bytes)
        // Never silently reinterpret a previously stored row with extra fields.
        let image = try JSONDecoder().decode(JotValue.self, from: bytes)
        try JSONEncoder().encode(changing(image, ["program": .array([privateNote])])).write(to: file)
        rejects { _ = try open() }
        print("PASS  Reusable projection filters unlisted data and checks text, enum and version fields on restart")
    }

    static func main() throws {
        let directory = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: directory) }
        let config = try JotWireConfiguration.load()
        func open(_ account: String = "desk", _ scope: String = event) throws -> JotWireStore {
            try JotWireStore(directory: directory, account: account, event: scope, config: config)
        }
        let file = directory.appendingPathComponent("fieldday-desk-\(event).json")
        rejects { _ = try open("rowan") }
        rejects { _ = try open("desk", "../other-device") }

        var store = try open()
        try snapshots(in: directory)
        try projection(in: directory)
        func snapshot(_ event: JotValue, _ cursor: Int) -> JotValue {
            .object(["cursor": .int(cursor), "value": .object([
                "events": .array([event]), "tickets": .array([]), "id": .string("desk"), "organizer": .bool(true),
            ])])
        }
        func receipt(_ item: JotValue, _ latest: JotValue, applied: Bool = false) throws -> JotWireStore.Decision {
            let cursor = latest["version"].integer!
            return try store.receipt(item, snapshot: snapshot(latest, cursor),
                                     answer: .object(["applied": .bool(applied), "cursor": .int(cursor)]))
        }
        // Feed the real server shape into the linked Rust model. A returned
        // send plan never modifies the saved queue by itself.
        func check(_ latest: JotValue, applied: Bool = false, visible: Int = 1) throws {
            let plan = try receipt(store.next!, latest, applied: applied)
            precondition(!plan.send)
            try store.persist(plan, observed: latest["version"].integer!, visible: visible)
        }
        let firstDelay = try store.retryDelay(failures: 0)
        let cappedDelay = try store.retryDelay(failures: 6)
        precondition(firstDelay == 1000 && cappedDelay == 30000)
        let extra: [String: JotValue] = [
            "tickets": .array([.string("PRIVATE")]), "token": .string("PRIVATE"),
            "email": .string("PRIVATE"), "taken": .int(3), "arrived": .int(2),
        ]
        let second = changing(base, ["id": .int(2)])
        store.updateProgram(.array([changing(base, extra), second]))
        store.updateProgram(.array([base, base]))
        let draft = row(base, ["place": .string("Gallery")])
        try store.apply(.draft(row(changing(base, extra), ["place": .string("Gallery")])), connected: false)
        store = try open()
        precondition(store.props["cached"] == .array([base, second]))
        precondition(store.props["saved"] == .array([draft]) && store.next == nil)
        precondition(store.changes.isEmpty && Set(store.props.keys) == ["cached", "durable", "saved", "received"])
        let other = try open("studio")
        let differentEvent = try open("desk", String(repeating: "b", count: 48))
        precondition(other.props["saved"] == .array([]) && differentEvent.props["cached"] == .array([]))
        rejects { try store.apply(.enqueue(draft), connected: false) }
        rejects { try store.apply(.discard(.int(1)), connected: false) }
        try store.apply(.draft(draft), connected: false)
        rejects { try store.apply(.draft(changing(draft, ["id": .int(2)])), connected: false) }
        rejects { try store.apply(.enqueue(draft), connected: true) }
        rejects { try store.apply(.discard(.int(2)), connected: false) }
        rejects { try store.apply(.enqueue(row(base, ["place": .string("Stale")])), connected: false) }
        precondition(store.visible == 1 && store.next == nil)
        try store.apply(.enqueue(draft), connected: false)
        let contents = try String(contentsOf: file, encoding: .utf8)
        for field in ["PRIVATE", "tickets", "taken", "arrived", "token", "email"] {
            precondition(!contents.contains(field))
        }
        print("PASS  Scoped offline program and draft retain only public editor fields")

        let first = store.next!
        rejects { try store.apply(.draft(row(base, ["place": .string("Unconfirmed")])), connected: false) }
        rejects { try store.apply(.discard(.int(1)), connected: false) }
        precondition(store.visible == nil)
        rejects { try store.enqueue(draft) }
        store = try open()
        precondition(store.next == first && store.next?["command"]["kind"] == .string("edit"))
        precondition(store.changes == [.queued(.int(1))])
        precondition(first["command"]["category"] == base["kind"] && first["command"]["name"] == .string(""))
        let send = try receipt(first, base)
        precondition(send.send && send.cursor == 1)
        rejects { _ = try store.commit(send, reply: snapshot(base, 2)) }
        let staleReply = try store.commit(send, reply: .object([
            "error": .object(["code": .string("stale-version"), "message": .string("Changed")]),
        ]))
        try store.persist(staleReply, observed: 1, visible: 1)
        precondition(store.next == first)
        let revision2 = changing(base, ["title": .string("Walk"), "version": .int(2)])
        try check(revision2)
        let rebased = store.next!
        precondition(first["request"] != rebased["request"] && rebased["original"] == draft)
        precondition(rebased["command"]["place"] == .string("Gallery"))
        precondition(rebased["command"]["title"] == .string("Walk"))
        precondition(rebased["command"]["version"] == .int(2))
        rejects { _ = try receipt(first, revision2, applied: true) }
        rejects { _ = try receipt(rebased, base) }
        store = try open()
        precondition(store.next == rebased)
        let same = changing(revision2, ["version": .int(3), "place": .string("Gallery")])
        try check(same)
        precondition(store.next == nil && store.props["received"] == draft)
        precondition(store.changes.isEmpty)
        store.leaveEditor()
        print("PASS  A confirmed stale edit rebases atomically, ignores late replies and converges without a duplicate")

        let both = row(base, ["place": .string("Gallery"), "detail": .string("Meet at noon")])
        let another = row(second, ["title": .string("Second session")])
        for entry in [both, another] {
            try store.apply(.draft(entry), connected: false)
            try store.enqueue(entry)
        }
        try check(same)
        let moved = changing(same, ["version": .int(4), "place": .string("Terrace")])
        try check(moved)
        store = try open()
        guard case .blocked(.int(1), let reason) = store.changes.first else {
            preconditionFailure("Missing blocked status")
        }
        precondition(reason.contains("overlap"))
        let blockedStatus = JotWireStatus.Change.blocked(.int(1), reason: reason)
        precondition(store.changes == [blockedStatus, .queued(.int(2))])
        precondition(store.next?["id"] == .int(2))
        let blocked = try Data(contentsOf: file)
        try Data("temporarily unavailable".utf8).write(to: file)
        precondition(store.next == nil && !store.durable)
        try blocked.write(to: file)
        try store.apply(.draft(both), connected: false)
        precondition(store.durable && store.next?["id"] == .int(2))
        precondition(store.changes == [blockedStatus, .queued(.int(2))])
        print("PASS  Storage recovery retains a blocked draft and keeps the next delivery eligible")
        try check(second, applied: true)
        precondition(store.props["received"] == .null && store.props["saved"] == .array([both]))
        try store.apply(.draft(both), connected: false)
        precondition(store.changes == [blockedStatus])
        let resolved = row(moved, ["place": .string("Gallery"), "detail": .string("Meet at noon")])
        try store.apply(.draft(resolved), connected: false)
        precondition(store.changes.isEmpty)
        print("PASS  A second race compares original intent and pauses only the conflicting session")

        let manual = changing(first["command"], ["title": moved["title"], "detail": .string("Meet at noon"), "version": .int(4)])
        rejects { _ = try store.stage(changing(manual, ["title": .string("Mismatched")])) }
        let sent = try store.stage(manual)
        let request = sent["request"].text
        store = try open()
        precondition(store.pending == sent && sent["command"] == manual)
        precondition(store.changes == [.confirming(.int(1))])
        rejects { try store.verify(request, reply: snapshot(moved, 5)) }
        let committed = changing(resolved["local"], ["version": .int(5)])
        try store.verify(request, reply: snapshot(committed, 5))
        precondition(store.pending == sent)
        let negative: JotValue = .object(["applied": .bool(false), "cursor": .int(4)])
        let awaiting = try store.recover(request, receipt: negative, observed: 4)
        precondition(awaiting == .wait && store.next == nil && store.pending == sent)
        let repeated = try store.stage(manual)
        precondition(sent == repeated)
        rejects { try store.enqueue(resolved) }
        precondition(store.changes == [.confirming(.int(1))])
        let pause = try store.stage(.object(["kind": .string("pause")]))
        precondition(!store.finish(pause["request"].text, applied: true, visible: 1))
        rejects { _ = try store.recover(pause["request"].text, receipt: negative, observed: 4) }
        rejects { _ = try store.recover(request, receipt: .object(["applied": .bool(true)]), observed: 4) }
        precondition(store.pending == sent && store.props["saved"] == .array([resolved]))
        print("PASS  Restart reuses a manual ID only on explicit retry and rejects malformed or unrelated receipts")

        let confirmed: JotValue = .object(["applied": .bool(true), "cursor": .int(5)])
        let refresh = try store.recover(request, receipt: confirmed, observed: 4)
        precondition(refresh == .refresh(5) && store.pending == sent && store.props["received"] == .null)
        let newer = row(moved, ["place": .string("Newer")])
        try store.apply(.draft(newer), connected: false)
        let acknowledged = try store.recover(request, receipt: confirmed, observed: 6)
        precondition(acknowledged == .done)
        precondition(store.finish(request, applied: true, visible: 1))
        store = try open()
        precondition(store.pending == nil && store.props["saved"] == .array([newer]))
        precondition(store.changes.isEmpty)
        precondition(store.props["received"] == .null)
        try store.apply(.draft(newer), connected: true)
        try store.apply(.discard(.int(1)), connected: true)
        precondition(store.visible == nil && store.props["saved"] == .array([]))
        print("PASS  Manual recovery waits for an installed board and preserves later input")

        try store.apply(.draft(resolved), connected: false)
        let rejected = try store.stage(manual)["request"].text
        let refusal: JotValue = .object(["error": .object(["code": .string("refused"), "message": .string("Changed")])])
        let rejectedPlan = try store.recover(rejected, receipt: refusal, observed: 4)
        precondition(rejectedPlan == .refused && store.finish(rejected, applied: false, visible: 1))
        precondition(store.changes.isEmpty)
        store = try open()
        precondition(store.props["saved"] == .array([resolved]) && store.pending == nil)
        let fresh = try store.stage(manual)["request"].text
        precondition(fresh != rejected)
        rejects { _ = try store.recover(rejected, receipt: confirmed, observed: 5) }
        let otherWindow = try open()
        precondition(store.finish(fresh, applied: true, visible: 1))
        precondition(store.props["received"] == resolved && store.props["saved"] == .array([]))
        rejects { _ = try otherWindow.recover(fresh, receipt: confirmed, observed: 5) }
        precondition(!otherWindow.finish(fresh, applied: true, visible: 1) && !otherWindow.durable)
        store.leaveEditor()
        print("PASS  A refusal retains the draft and stale receipts cannot retire the next save")

        let blank = changing(base, ["id": .int(0), "version": .int(0), "title": .string("")])
        let partial = row(blank, ["title": .string(" ")])
        try store.apply(.draft(partial), connected: false)
        rejects { try store.enqueue(partial) }
        let create = row(blank, ["title": .string("  Festival  ")])
        for entry in [create, another] {
            try store.apply(.draft(entry), connected: false)
            try store.enqueue(entry)
        }
        let creation = store.next!
        precondition(creation["command"]["kind"] == .string("create"))
        precondition(creation["command"]["title"] == .string("Festival"))
        let createPlan = try receipt(creation, base)
        precondition(createPlan.send)
        let created = changing(base, ["id": .int(3), "title": .string("Festival")])
        let afterCreate = try store.commit(createPlan, reply: snapshot(created, 2))
        rejects { try store.persist(afterCreate, observed: 1, visible: 0) }
        precondition(store.next == creation && store.props["received"] == .null)
        try store.persist(afterCreate, observed: 2, visible: 0)
        rejects { try store.persist(afterCreate, observed: 2, visible: 0) }
        try check(second, applied: true, visible: 0)
        precondition(store.props["received"] == create && !store.hasQueued)
        store.leaveEditor()
        print("PASS  New sessions require complete input and visible confirmations stay pinned")

        // Handwritten v1 disk rows omitted the ID at the revision level.
        // A restored rebase must retain its original request and only send
        // the merged content, even when the original version is now stale.
        let legacyID = "17C51231-A07A-47A0-8A85-44F666921E19"
        let legacyOriginal: JotValue = .object(["base": base, "local": draft["local"]])
        let legacyChange: JotValue = .object([
            "base": revision2, "local": changing(revision2, ["place": .string("Gallery")]),
        ])
        let legacy: JotValue = .object([
            "schema": .int(1), "event": .string(event), "account": .string("desk"),
            "program": .array([revision2]), "drafts": .array([legacyOriginal]),
            "queue": .array([.object(["request": .string(legacyID), "original": legacyOriginal,
                                      "change": legacyChange, "reason": .string("")])]),
        ])
        let manualFile = changing(legacy, [
            "queue": .array([]),
            "manual": .object(["request": .string(legacyID), "original": legacyOriginal,
                               "change": legacyOriginal, "reason": .string("")]),
        ])
        let manualBytes = try JSONEncoder().encode(manualFile)
        try manualBytes.write(to: file)
        store = try open()
        let reopened = try Data(contentsOf: file)
        precondition(reopened == manualBytes && store.next == nil)
        let legacyBody = store.pending!
        precondition(legacyBody["request"] == .string(legacyID) && legacyBody["command"] == first["command"])
        let whitespace = row(base, ["place": .string("  Gallery  ")])
        try store.apply(.draft(whitespace), connected: false)
        let sameCommand = try store.stage(first["command"])
        precondition(sameCommand == legacyBody)
        store = try open()
        precondition(store.finish(legacyID, applied: true, visible: 1))
        precondition(store.props["received"] == whitespace && store.props["saved"] == .array([]))
        print("PASS  Legacy manual storage keeps the request ID across normalized retries")

        let bytes = try JSONEncoder().encode(legacy)
        try bytes.write(to: file)
        store = try open()
        let untouched = try Data(contentsOf: file)
        precondition(untouched == bytes && store.next?["request"] == .string(legacyID))
        precondition(store.next?["command"] == rebased["command"])
        let delayed = try store.receipt(store.next!, snapshot: snapshot(revision2, 2),
                                        answer: .object(["applied": .bool(true), "cursor": .int(3)]))
        rejects { try store.persist(delayed, observed: 2, visible: 1) }
        try store.persist(delayed, observed: 3, visible: 1)
        precondition(store.next == nil && store.props["received"] == draft)
        store.leaveEditor()
        print("PASS  Legacy iOS v1 rebase and delayed receipt survive upgrade without changing the request")

        let stale = try open()
        try store.apply(.draft(draft), connected: false)
        try store.enqueue(draft)
        rejects { try stale.apply(.draft(another), connected: false) }
        precondition(!stale.durable && stale.props["saved"] == .array([another]))
        rejects { try stale.enqueue(another) }
        rejects { try stale.clear() }
        precondition(stale.next == nil)
        store = try open()
        precondition(store.next?["original"] == draft)
        let intact = try Data(contentsOf: file)
        let inFlight = try receipt(store.next!, base, applied: true)
        try Data("not an image".utf8).write(to: file)
        rejects { try store.persist(inFlight, observed: 1, visible: 1) }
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
        try other.apply(.draft(another), connected: false)
        try store.apply(.draft(draft), connected: false)
        precondition(store.visible == 1)
        try store.clear()
        precondition(store.visible == nil && store.props["received"] == .null)
        precondition(suspended.next == nil, "A stale window could send an edit cleared on sign-out")
        rejects {
            _ = try suspended.receipt(scheduled, snapshot: snapshot(base, 1),
                                      answer: .object(["applied": .bool(false), "cursor": .int(1)]))
        }
        let unchanged = try open("studio")
        precondition(unchanged.props["saved"] == .array([another]))
        precondition(!FileManager.default.fileExists(atPath: file.path))
        print("PASS  Damaged files, stale writers and failed acknowledgements fail closed. Logout clears only this owner")

        let temporary = directory.appendingPathComponent("offline")
        let unavailable = try JotWireStore(directory: temporary, account: "desk", event: event, config: config)
        try FileManager.default.removeItem(at: temporary)
        try Data().write(to: temporary)
        rejects { try unavailable.apply(.draft(draft), connected: false) }
        precondition(!unavailable.durable && unavailable.props["saved"] == .array([draft]))
        rejects { try unavailable.apply(.enqueue(draft), connected: false) }
        rejects { try unavailable.apply(.discard(.int(1)), connected: false) }
        precondition(unavailable.visible == nil && unavailable.props["saved"] == .array([draft]))
        precondition(!unavailable.hasQueued && unavailable.next == nil)
        try FileManager.default.removeItem(at: temporary)
        try FileManager.default.createDirectory(at: temporary, withIntermediateDirectories: true)
        try unavailable.apply(.draft(draft), connected: false)
        try unavailable.enqueue(draft)
        let recovered = try JotWireStore(directory: temporary, account: "desk", event: event, config: config)
        precondition(recovered.durable && recovered.next?["original"] == draft)
        print("PASS  A failed write preserves typing without scheduling it until storage is restored")
    }
}
