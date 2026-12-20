import Foundation

@MainActor
private final class Service {
    var reads: [JotRead] = []
    var writes: [JotWrite] = []
    var name = "Sam"
    var interrupted = Set<String>()
    private var requests: [String: CheckedContinuation<JotWriteReply, Error>] = [:]

    func load(_ item: JotRead) async throws -> JotReply {
        reads.append(item)
        if item.resource == "account.user" {
            return .value(.object(["id": .string("s"), "name": .string(name)]))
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
struct AppleWriteTests {
    static func until(_ ready: () -> Bool) async {
        let deadline = ContinuousClock.now + .seconds(4)
        while !ready() {
            precondition(ContinuousClock.now < deadline, "Timed out waiting for a local callback")
            await Task.yield()
        }
    }

    static func main() async throws {
        let api = Service()
        let session = try JotSession(load: api.load, write: api.write)
        let other = try JotSession()
        let success = JotWriteReply.value(.object(["id": .string("s"), "name": .string("Ada L.")]))
        let failure = JotWriteReply.error(.object(["code": .string("taken"), "message": .string("Name taken")]))
        let wrong = JotWriteReply.value(.object(["id": .string("other"), "name": .string("Wrong account")]))
        func has(_ text: String) -> Bool { session.root.first { $0.text == text } != nil }
        func press() -> Bool { session.press(session.root.first { $0.event != nil }!) }
        func edit(_ text: String) {
            precondition(session.edit(session.root.first { $0.field == 0 }!.id, value: .string(text)))
        }
        func draft() -> String { session.root.first { $0.field == 0 }!.attrs["value"].text }

        precondition(session.changeSession(active: true))
        await until { api.reads.count == 3 && session.pendingReads.isEmpty }
        precondition(has("Hello, Sam"))
        precondition(!press() && session.pendingWrites.isEmpty)
        edit(" Ada  ")
        precondition(press())
        await until { api.writes.count == 1 }
        let first = api.writes[0]
        precondition(first.arguments == [.object(["name": .string("Ada")])])
        precondition(first.method == "app/api.updateUser")
        precondition(!other.complete(first, with: success))
        precondition(has("Saving…") && has("Hello, Sam") && !press())
        edit("Next draft")
        session.submit(from: session.root.first { $0.field == 0 }!.id)
        precondition(session.pendingWrites.map(\.id) == [first.id])
        api.answer(0, success)
        await until { session.pendingWrites.isEmpty }
        precondition(api.writes.count == 1 && api.reads.count == 3)
        precondition(has("Hello, Ada L.") && draft() == "Next draft")
        precondition(!session.complete(first, with: failure))
        precondition(press())
        await until { api.writes.count == 2 }
        api.answer(1, failure)
        await until { session.pendingWrites.isEmpty }
        precondition(has("Name taken") && draft() == "Next draft" && has("Hello, Ada L."))
        precondition(session.message == nil && api.reads.count == 3)
        edit("Mia")
        precondition(!has("Name taken"))
        api.name = "Recovered"
        let outcomes: [JotWriteReply?] = [nil, wrong, .uncertain]
        for (index, result) in outcomes.enumerated() {
            precondition(press())
            await until { api.writes.count == index + 3 }
            api.answer(index + 2, result)
            await until { session.pendingWrites.isEmpty && session.pendingReads.isEmpty }
            precondition(session.message?.contains("Could not confirm the save") == true)
            precondition(has("Hello, Recovered") && !has("Wrong account") && draft() == "Mia")
            precondition(api.reads.count == index + 4 && api.reads.last?.resource == "account.user")
            session.retryLoads()
            precondition(api.writes.count == index + 3)
        }
        edit("Keep private")
        precondition(session.message == nil && press())
        await until { api.writes.count == 6 }
        api.name = "Bea"
        precondition(session.changeSession(active: true))
        api.answer(5, success)
        await until { api.interrupted.contains(api.writes[5].id) && session.pendingReads.isEmpty }
        precondition(has("Hello, Bea") && draft().isEmpty && session.message == nil)
        precondition(session.pendingWrites.isEmpty && api.reads.count == 9)
        print("Swift ↔ Rust · one save, typed rejection, newer draft, lost reply and owner replacement passed")
    }
}
