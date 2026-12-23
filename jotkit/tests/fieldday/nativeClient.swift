import Foundation
import os

/// A script of local responses for the real Swift transport. No process-wide
/// URL handler, network listener, credentials, standard defaults or user files.
private final class Authority: URLProtocol, @unchecked Sendable {
    static let token = String(repeating: "a", count: 48)
    static let event = String(repeating: "b", count: 48)
    static let password = "test-credential 12345"
    static let expectedOrigin = OSAllocatedUnfairLock(initialState: String?(nil))
    static let polls = OSAllocatedUnfairLock(initialState: 0)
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
                      event: String = event, token: String = token, idle: Int? = nil, lifetime: Int = 43200) {
        var payload: [String: JotValue] = [
            "id": .string(id), "organizer": .bool(organizer),
            "event": .string(event), "token": .string(token)
        ]
        if let idle {
            payload["expiresInSeconds"] = .int(lifetime)
            payload["idleSeconds"] = .int(idle)
        }
        reply("/login", .object(payload))
    }

    static func board(_ cursor: Int = 1) -> JotValue {
        .object(["cursor": .int(cursor), "value": .object([
            "id": .string("desk"), "name": .string("Organizer"), "organizer": .bool(true),
            "tickets": .array([]), "events": .array([.object([
                "id": .int(1), "title": .string("Event"), "kind": .string("Outdoors"), "place": .string("Park"),
                "seats": .int(12), "open": .bool(true), "version": .int(1), "taken": .int(0),
                "arrived": .int(0), "detail": .string("Description"), "time": .string("9:00 AM")
            ])])
        ])])
    }

    private func loginBody() -> JotValue {
        var bytes = request.httpBody ?? Data()
        if bytes.isEmpty, let stream = request.httpBodyStream {
            stream.open()
            defer { stream.close() }
            var chunk = [UInt8](repeating: 0, count: 512)
            while true {
                let count = stream.read(&chunk, maxLength: chunk.count)
                precondition(count >= 0 && bytes.count + count < 2048)
                if count == 0 { break }
                bytes.append(contentsOf: chunk.prefix(count))
            }
        }
        return try! JSONDecoder().decode(JotValue.self, from: bytes)
    }

    override class func canInit(with request: URLRequest) -> Bool { true }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }
    override func stopLoading() {}
    override func startLoading() {
        let url = request.url!
        let origin = Self.expectedOrigin.withLock { $0 }
        if let origin { precondition(url.absoluteString.hasPrefix(origin + "/")) }
        else { precondition(url.scheme == "http" && url.host == "127.0.0.1") }
        let step = Self.replies.withLock { sequence -> Response in
            if url.path == "/snapshot", let query = url.query {
                let first = Self.polls.withLock { count in count += 1; return count == 1 }
                precondition(query == (first ? "after=1" : "after=2"))
                if first {
                    return Response(path: url.path, code: 200, body: try! JSONEncoder().encode(Self.board(2)))
                }
                return Response(path: url.path, code: 204, body: Data())
            }
            precondition(!sequence.isEmpty, "Unexpected request \(url.path)")
            return sequence.removeFirst()
        }
        precondition(url.path == step.path, "Expected \(step.path), received \(url.path)")
        precondition(request.httpMethod == (step.path == "/snapshot" ? "GET" : "POST"))
        if step.path == "/login" {
            let body = loginBody()
            var fields = ["account": body["account"]]
            precondition(["desk", "rowan", "studio"].contains(body["account"].text))
            if origin != nil { fields["password"] = .string(Self.password) }
            precondition(url.query == nil && body == .object(fields))
        }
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
        let path = ProcessInfo.processInfo.environment["JOT_WIRE_CONFIG"]!
        let fixture = try JSONDecoder().decode(JotValue.self, from: Data(contentsOf: URL(fileURLWithPath: path)))
        func configuration(_ origin: String? = nil, ca: String? = nil,
                           demo: Bool = false) throws -> JotWireConfiguration {
            var fields = fixture.object
            fields["transport"] = .string(demo ? "loopback-demo-v1" : "https-v1")
            fields["origin"] = origin.map(JotValue.string)
            fields["caCertificate"] = ca.map(JotValue.string)
            fields["port"] = .int(demo ? 4388 : 0)
            fields["portVariable"] = .string(demo ? "FIELDDAY_PORT" : "")
            return try JSONDecoder().decode(JotWireConfiguration.self, from: JSONEncoder().encode(fields))
        }
        let config = try configuration(demo: true)
        let suite = UUID().uuidString
        let directory = FileManager.default.temporaryDirectory.appending(path: suite)
        let defaults = UserDefaults(suiteName: suite)!
        defer {
            defaults.removePersistentDomain(forName: suite)
            try? FileManager.default.removeItem(at: directory)
        }
        let client = try JotWireClient(config: config, directory: directory, defaults: defaults,
                                   protocolClass: Authority.self)
        await client.join("desk", password: Authority.password)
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

        let origin = "https://fieldday.test:8443"
        for good in ["https://fieldday.test", "https://192.168.1.5:8443", "https://[::1]:4433"] {
            let server = try configuration(good).connection()
            precondition(server.origin.absoluteString == good && server.authority == nil)
        }
        for bad in ["http://host", "https://", "https://user@a.test", "https://user:password@host:443",
                    "https://host/", "https://host?secret", "https://host#x", "https://host:0",
                    "https://host:099", "https://host:65536", "https://A.test", "https://127.1",
                    "https://0x7f000001", "https://host%2fother", "https://bad_host", "https://host.",
                    "https://a.test\\@b.test"] {
            precondition((try? configuration(bad).connection()) == nil, bad)
        }
        precondition((try? configuration().connection()) == nil)
        precondition((try? configuration(origin, demo: true).connection()) == nil)
        precondition((try? configuration(origin, ca: "bm90IGEgcHJpdmF0ZSBDQQ==").connection()) == nil)
        print("PASS  Native HTTPS rejects ambiguous origins, invalid private anchors and demo downgrade")

        func remote(_ target: String) throws -> JotWireClient {
            Authority.expectedOrigin.withLock { $0 = target }
            return try JotWireClient(config: configuration(target), directory: directory, defaults: defaults,
                                     protocolClass: Authority.self)
        }
        let secure = try remote(origin)
        await secure.join("desk")
        await secure.join("desk", password: Authority.password, offline: true)
        precondition(secure.group == nil && secure.account.isEmpty)
        for (status, message) in [(401, "Sign-in failed"), (429, "Too many attempts")] {
            Authority.reply("/login", code: status)
            await secure.join("desk", password: Authority.password)
            precondition(secure.group == nil && secure.notice.hasPrefix(message))
        }
        for (idle, lifetime) in [(nil, 43200), (1801, 43200), (10, 43201), (11, 10), (0, 1)] as [(Int?, Int)] {
            Authority.login(idle: idle, lifetime: lifetime)
            Authority.reply("/logout", code: 204)
            await secure.join("desk", password: Authority.password)
            precondition(secure.group == nil && Authority.done)
        }
        print("PASS  HTTPS requires a password and expiry data, handles 401 and 429 without retrying")

        Authority.login(idle: 2)
        Authority.reply("/snapshot", Authority.board())
        Authority.reply("/logout", code: 204)
        await secure.join("desk", password: Authority.password)
        try await settle { secure.group == nil }
        precondition(Authority.polls.withLock { $0 } > 1)
        print("PASS  Conditional polling with and without new data cannot keep an idle session alive")

        Authority.login(idle: 1)
        Authority.reply("/snapshot", Authority.board())
        await secure.join("desk", password: Authority.password)
        try await settle { secure.connected }
        secure.pause()
        let previous = secure.group!
        let screen = secure.screen!
        precondition(screen.press(screen.navigationButton("organize")!))
        precondition(screen.press(screen.navigationButton("editSession")!))
        let field = screen.root.first { $0.attrs["name"].text == "venue" }!
        precondition(screen.edit(field.id, value: .string("Grove"), fromTextField: true))
        precondition(secure.hasWork && secure.savedEvent("desk") == nil)
        Authority.reply("/logout", code: 204)
        try await settle { secure.group == nil }
        precondition(!previous.sessionActive && secure.account.isEmpty && !secure.hasWork)
        await secure.join("desk", offline: true)
        precondition(secure.group == nil)
        print("PASS  HTTPS expiry closes the offline editor without enabling passwordless reopen")

        for (host, id, event, hasWork) in [
            ("https://other.test:8443", "desk", Authority.event, false),
            (origin, "studio", Authority.event, false),
            (origin, "desk", String(repeating: "d", count: 48), false),
            (origin, "desk", Authority.event, true)
        ] {
            let reopened = try remote(host)
            Authority.login(id: id, event: event, idle: 1800)
            Authority.reply("/snapshot", code: 401)
            Authority.reply("/logout", code: 204)
            await reopened.join(id, password: Authority.password)
            precondition(reopened.group != nil && reopened.hasWork == hasWork)
            try await settle { reopened.group == nil }
        }
        try checkFiles(directory)
        print("PASS  HTTPS drafts survive reauthentication only at their origin, account and event, without credentials")
    }

    static func checkFiles(_ directory: URL) throws {
        let files = FileManager.default.enumerator(at: directory, includingPropertiesForKeys: nil)!
        var found = false
        for case let url as URL in files where url.pathExtension == "json" {
            let bytes = try Data(contentsOf: url)
            if bytes.range(of: Data("Grove".utf8)) != nil { found = true }
            for secret in [Authority.password, Authority.token] {
                precondition(bytes.range(of: Data(secret.utf8)) == nil)
            }
        }
        precondition(found)
    }
}
