import Foundation

@MainActor
private final class Service {
    var reads: [JotRead] = []
    var writes: [JotWrite] = []
    var name = "Sam"
    var id = "s"
    var failNextRead = false
    var interrupted = Set<String>()
    private var requests: [String: CheckedContinuation<JotWriteReply, Error>] = [:]

    func load(_ item: JotRead) async throws -> JotReply {
        reads.append(item)
        if item.resource == "account.user" {
            if failNextRead { failNextRead = false; throw JotFailure.unavailable }
            return .value(.object(["id": .string(id), "name": .string(name)]))
        }
        return .value(.array([]))
    }

    func write(_ item: JotWrite) async throws -> JotWriteReply {
        writes.append(item)
        defer { if Task.isCancelled { interrupted.insert(item.id) } }
        return try await withCheckedThrowingContinuation { requests[item.id] = $0 }
    }

    func answer(_ index: Int, _ result: JotWriteReply?) {
        let reply = requests.removeValue(forKey: writes[index].id)!
        if let result { reply.resume(returning: result) }
        else { reply.resume(throwing: JotFailure.unavailable) }
    }
}

@main @MainActor
struct AppleGroupTests {
    static func until(_ ready: () -> Bool) async {
        let deadline = ContinuousClock.now + .seconds(4)
        while !ready() {
            precondition(ContinuousClock.now < deadline, "Timed out waiting for a local callback")
            await Task.yield()
        }
    }

    static func main() async throws {
        let api = Service()
        let group = try JotSessionGroup(load: api.load, write: api.write)
        let other = try JotSessionGroup()
        let home = group["home"]!, edit = group["profile"]!, settings = group["settings"]!
        let success = JotWriteReply.value(.object(["id": .string("s"), "name": .string("Ada L.")]))
        let failure = JotWriteReply.error(.object(["code": .string("taken"), "message": .string("Name taken")]))
        func has(_ page: JotSession, _ text: String) -> Bool { page.root.first { $0.text == text } != nil }
        func headings(_ name: String) {
            precondition(has(home, "Welcome, " + name))
            precondition(has(edit, "Hello, " + name))
            precondition(has(settings, "Settings for " + name))
        }
        func field(_ page: JotSession) -> JotNode { page.root.first { $0.field == 0 }! }
        func draft(_ page: JotSession) -> String { field(page).attrs["value"].text }
        func button() -> JotNode { edit.root.first { $0.event != nil }! }
        func set(_ text: String) { precondition(edit.edit(field(edit).id, value: .string(text))) }

        precondition(!group.sessionActive && group.pendingReads.isEmpty && group["missing"] == nil)
        precondition(group.changeSession(active: true) && other.changeSession(active: true))
        let request = group.pendingReads[0]
        precondition(group.pendingReads.count == 1 && request.resource == "account.user")
        precondition(!other.complete(request, with: .value(.null)))
        await until { group.pendingReads.isEmpty }
        precondition(api.reads.count == 3 && api.reads.filter { $0.resource == "account.user" }.count == 1)
        headings("Sam")
        let homeID = field(home).id, nameID = field(edit).id
        let duplicate = JotValue.object(["id": .string("s"), "name": .string("Sam")])
        precondition(other.complete(other.pendingReads[0], with: .value(duplicate)))
        for read in other.pendingReads { precondition(other.complete(read, with: .value(.array([])))) }
        let peer = other["profile"]!
        precondition(peer.root.revision == edit.root.revision)
        precondition(!peer.edit(nameID, value: .string("wrong window")) && draft(peer).isEmpty)
        precondition(homeID != nameID && !home.edit(nameID, value: .string("bad")))
        precondition(home.edit(homeID, value: .string("Private")))
        let homeRevision = home.root.revision, settingsRevision = settings.root.revision
        precondition(!edit.press(button()) && group.pendingWrites.isEmpty)
        precondition(edit.focusRequest == nameID && home.focusRequest == nil && settings.focusRequest == nil)
        set(" Ada  ")
        precondition(home.root.revision == homeRevision && settings.root.revision == settingsRevision)
        precondition(edit.press(button()))
        await until { api.writes.count == 1 }
        let first = api.writes[0]
        precondition(first.arguments == [.object(["name": .string("Ada")])])
        precondition(!other.complete(first, with: success))
        precondition(has(edit, "Saving…") && !edit.press(button()))
        let pendingHome = home.root.revision, pendingSettings = settings.root.revision
        set("Next draft")
        precondition(home.root.revision == pendingHome && settings.root.revision == pendingSettings)
        headings("Sam")
        api.answer(0, success)
        await until { group.pendingWrites.isEmpty }
        headings("Ada L.")
        precondition(api.writes.count == 1 && api.reads.count == 3)
        precondition(draft(edit) == "Next draft" && draft(home) == "Private")
        precondition(!group.complete(first, with: failure) && !group.complete(request, with: .value(.null)))
        precondition(edit.press(button()))
        await until { api.writes.count == 2 }
        api.answer(1, failure)
        await until { group.pendingWrites.isEmpty }
        headings("Ada L.")
        precondition(has(edit, "Name taken") && draft(edit) == "Next draft")
        precondition(!has(home, "Name taken") && !has(settings, "Name taken") && api.reads.count == 3)
        set("Mia")
        api.name = "Recovered"
        precondition(edit.press(button()))
        await until { api.writes.count == 3 }
        api.answer(2, nil)
        await until { group.pendingWrites.isEmpty && group.pendingReads.isEmpty }
        headings("Recovered")
        precondition(api.reads.count == 4 && api.reads.last?.resource == "account.user")
        precondition(edit.message?.contains("Could not confirm the save") == true)
        precondition(home.message == nil && settings.message == nil && draft(edit) == "Mia")
        set("Keep private")
        let stale = button()
        precondition(edit.press(stale))
        await until { api.writes.count == 4 }
        api.id = "b"
        api.name = "Bea"
        api.failNextRead = true
        precondition(group.changeSession(active: true))
        api.answer(3, success)
        await until { api.interrupted.contains(api.writes[3].id) && group.loadFailed }
        precondition(group.pendingReads.count == 1 && group.pendingWrites.isEmpty && !has(edit, "Hello, Recovered"))
        home.retryLoads()
        await until { !group.loadFailed && group.pendingReads.isEmpty }
        headings("Bea")
        precondition(api.reads.count == 8 && draft(home).isEmpty && draft(edit).isEmpty && edit.message == nil)
        precondition(!edit.press(stale) && !edit.edit(nameID, value: .string("stale")))
        precondition(!home.edit(homeID, value: .string("stale")) && !group.complete(api.writes[3], with: success))
        precondition(edit.changeSession(active: false))
        precondition(!group.sessionActive && group.screens.values.allSatisfy { $0.sessionActive == false })
        precondition(!has(home, "Welcome, Bea") && !has(settings, "Settings for Bea"))
        precondition(group.pendingReads.isEmpty && group.pendingWrites.isEmpty)

        var temp: JotSessionGroup? = try JotSessionGroup()
        let detached = temp!["home"]!
        precondition(temp!.changeSession(active: true))
        let old = temp!.pendingReads[0]
        temp = nil
        precondition(detached.pendingReads.isEmpty && !detached.complete(old, with: .value(.null)))
        precondition(!detached.changeSession(active: true))
        print("Swift ↔ Rust · three screens shared one request, confirmed and failed saves, private drafts, lost reply, retry, account replacement and logout passed")
    }
}
