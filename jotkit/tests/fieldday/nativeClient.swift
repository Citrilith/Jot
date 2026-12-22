import Foundation
import os

/// A script of local responses for the real Swift transport. No process-wide
/// URL handler, network listener, credentials, standard defaults or user files.
private final class Authority: URLProtocol, @unchecked Sendable {
    static let token = String(repeating: "a", count: 48)
    static let event = String(repeating: "b", count: 48)
    struct Response: Sendable {
        let path: String
        let code: Int
        let body: Data
    }
    private static let replies = OSAllocatedUnfairLock(initialState: [Response]())
    static var done: Bool { replies.withLock { $0.isEmpty } }

    static func reply(_ path: String, _ body: JotValue? = nil, code: Int = 200) {
        let data = body.map { try! JSONEncoder().encode($0) } ?? Data()
        replies.withLock { $0.append(Response(path: path, code: code, body: data)) }
    }

    static func login(id: String = "desk", organizer: Bool = true,
                      event: String = event, token: String = token) {
        reply("/login", .object([
            "id": .string(id), "organizer": .bool(organizer),
            "event": .string(event), "token": .string(token)
        ]))
    }

    override class func canInit(with request: URLRequest) -> Bool { true }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }
    override func stopLoading() {}
    override func startLoading() {
        let url = request.url!
        precondition(url.scheme == "http" && url.host == "127.0.0.1")
        let step = Self.replies.withLock { sequence in
            precondition(!sequence.isEmpty, "Unexpected request \(url.path)")
            return sequence.removeFirst()
        }
        precondition(url.path == step.path, "Expected \(step.path), received \(url.path)")
        precondition(request.httpMethod == (step.path == "/snapshot" ? "GET" : "POST"))
        let auth = request.value(forHTTPHeaderField: "Authorization")
        precondition(auth == (step.path == "/login" ? nil : "Bearer " + Self.token))
        precondition(request.value(forHTTPHeaderField: "Cookie") == nil)
        let response = HTTPURLResponse(url: url, statusCode: step.code, httpVersion: nil,
            headerFields: step.body.isEmpty ? [:] : ["Content-Type": "application/json"])!
        client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
        if !step.body.isEmpty { client?.urlProtocol(self, didLoad: step.body) }
        client?.urlProtocolDidFinishLoading(self)
    }
}

@main @MainActor
private enum NativeClient {
    static func settle(_ condition: () -> Bool) async throws {
        for _ in 0..<250 {
            if Authority.done && condition() { return }
            try await Task.sleep(for: .milliseconds(20))
        }
        preconditionFailure("Timed out waiting for local requests to finish")
    }

    static func main() async throws {
        let config = try JotWireConfiguration.load()
        let suite = UUID().uuidString
        let directory = FileManager.default.temporaryDirectory.appending(path: suite)
        let defaults = UserDefaults(suiteName: suite)!
        defer {
            defaults.removePersistentDomain(forName: suite)
            try? FileManager.default.removeItem(at: directory)
        }
        let client = JotWireClient(config: config, directory: directory, defaults: defaults,
                                   protocolClass: Authority.self)
        await client.join("unknown")
        await client.join("rowan", offline: true)
        precondition(client.group == nil && client.account.isEmpty)

        for (id, role) in [("studio", true), ("desk", false)] {
            Authority.login(id: id, organizer: role)
            Authority.reply("/logout", code: 204)
            await client.join("desk")
            precondition(client.group == nil && Authority.done)
        }
        Authority.login(token: "bad\r\nheader")
        await client.join("desk")
        precondition(client.group == nil && client.savedEvent("desk") == nil && Authority.done)
        precondition(!FileManager.default.fileExists(atPath: directory.path))
        print("PASS  Wrong login owner, role and malformed credential are rejected before storage")

        Authority.login()
        Authority.reply("/snapshot", code: 401)
        Authority.reply("/logout", code: 204)
        await client.join("desk")
        let retired = client.group!
        try await settle { client.group == nil }
        precondition(!retired.sessionActive && !client.connected && client.account.isEmpty)
        precondition(client.savedEvent("desk") == Authority.event)
        precondition(client.savedEvent("studio") == nil)
        await client.join("desk", offline: true)
        let offline = client.group!
        precondition(offline !== retired && client.paused && !client.connected)
        Authority.login(event: String(repeating: "c", count: 48))
        Authority.reply("/logout", code: 204)
        client.resume()
        try await settle { client.paused }
        precondition(client.group === offline && client.event == Authority.event && !client.connected)
        client.signOut()
        precondition(!offline.sessionActive && client.group == nil && client.savedEvent("desk") == nil)
        print("PASS  Empty 401 retires the session, offline reopen stays scoped and another event cannot sync")

        Authority.login(id: "rowan", organizer: false)
        Authority.reply("/snapshot", .object(["cursor": .int(1), "value": .object([
            "id": .string("mira"), "organizer": .bool(false), "tickets": .array([]), "events": .array([])
        ])]))
        Authority.reply("/logout", code: 204)
        await client.join("rowan")
        let guest = client.group!
        try await settle { client.group == nil }
        precondition(!guest.sessionActive && client.screen == nil && !client.connected)
        print("PASS  A snapshot for a different guest fails closed without installing their data")
    }
}
