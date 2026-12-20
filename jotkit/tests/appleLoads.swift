import Foundation

/// Each continuation represents a host service call. Resuming a cancelled
/// request deliberately simulates a transport that cannot stop delivery.
@MainActor
private final class Service {
    var calls: [JotRead] = []
    var cancelled = Set<String>()
    private var requests: [String: CheckedContinuation<JotReply, Error>] = [:]

    func load(_ item: JotRead) async throws -> JotReply {
        calls.append(item)
        let result = try await withCheckedThrowingContinuation { requests[item.id] = $0 }
        if Task.isCancelled { cancelled.insert(item.id) }
        return result
    }

    func answer(_ index: Int, _ result: JotReply) {
        requests.removeValue(forKey: calls[index].id)!.resume(returning: result)
    }

    func interrupt(_ index: Int) {
        requests.removeValue(forKey: calls[index].id)!.resume(throwing: JotFailure.unavailable)
    }
}

@MainActor @main
struct AppleLoadTests {
    static func until(_ ready: () -> Bool) async {
        let deadline = ContinuousClock.now + .seconds(4)
        while !ready() {
            precondition(ContinuousClock.now < deadline, "Timed out waiting for a local callback")
            await Task.yield()
        }
    }

    static func main() async throws {
        let api = Service()
        let alice = JotReply.value(.object(["id": .string("a"), "name": .string("Alice")]))
        let alex = JotReply.value(.object(["id": .string("a"), "name": .string("Alex")]))
        let fault = JotReply.error(.object(["code": .string("offline"), "message": .string("Offline")]))
        let session = try JotSession(load: api.load)
        let other = try JotSession()
        precondition(api.calls.isEmpty && session.changeSession(active: true))
        await until { api.calls.count == 1 }
        precondition(api.calls[0].method == "app/api.getCurrentUser")
        precondition(other.changeSession(active: true))
        precondition(!other.complete(api.calls[0], with: alice))
        precondition(!other.complete(other.pendingReads[0], with: .value(.string("Wrong shape"))))
        precondition(other.complete(other.pendingReads[0], with: alice))
        precondition(other.pendingReads.count == 2)

        api.answer(0, fault)
        await until { session.root.first { $0.text == "Offline" } != nil }
        let retry = session.root.first { $0.text == "Retry profile" }!
        precondition(session.press(retry))
        precondition(!session.press(retry))
        await until { api.calls.count == 2 }
        api.answer(1, alice)
        await until { api.calls.count == 4 }
        let fields = api.calls.suffix(2)
        precondition(Set(fields.map(\.resource)) == Set(["account.notifications", "account.activity"]))
        precondition(fields.allSatisfy { $0.arguments == [.string("a")] })
        let note = session.root.first { $0.field == 0 }!
        precondition(session.edit(note.id, value: .string("A draft")))
        let hide = session.root.first { $0.text == "Hide activity" }!
        precondition(session.press(hide))
        let activity = api.calls.firstIndex { $0.resource == "account.activity" }!
        api.answer(activity, .value(.array([])))
        await until { api.cancelled.contains(api.calls[activity].id) }
        api.answer(activity == 2 ? 3 : 2, .value(.array([])))
        await until { session.pendingReads.isEmpty }
        precondition(api.calls.count == 4)
        precondition(session.refresh("account.user"))
        precondition(session.refresh("account.user"))
        await until { api.calls.count == 5 }
        api.answer(4, alex)
        await until { session.root.first { $0.text == "Hello, Alex" } != nil }
        precondition(session.pendingReads.isEmpty)
        precondition(session.root.first { $0.id == note.id }?.attrs["value"] == .string("A draft"))

        precondition(session.refresh("account.user"))
        await until { api.calls.count == 6 }
        api.interrupt(5)
        await until { session.loadFailed }
        precondition(session.message == nil)
        session.retryLoads()
        session.retryLoads()
        await until { api.calls.count == 7 }
        precondition(!session.loadFailed)
        precondition(session.changeSession(active: true))
        await until { api.calls.count == 8 }
        api.answer(6, alex)
        await until { api.cancelled.contains(api.calls[6].id) }
        precondition(session.pendingReads.count == 1 && session.root.first { $0.id == note.id } == nil)
        precondition(session.changeSession(active: false))
        api.answer(7, alice)
        await until { api.cancelled.contains(api.calls[7].id) }
        precondition(session.pendingReads.isEmpty && session.root.first { $0.text == "Sign in to continue." } != nil)
        print("Swift ↔ Rust · typed loader, conditional cancellation, retry, draft, refresh and account replacement passed")
    }
}
