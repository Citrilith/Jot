import Foundation
import os

// Disposable substitutes for the device's Keychain and the HTTPS authority.
private actor Vault: JotWireVault {
    private var items: [String: Data] = [:]
    private var locked = false
    private var interrupt = false
    func lock(_ value: Bool) { locked = value }
    func cancelNextSave() { interrupt = true }
    func read(service: String, id: String) throws -> Data? {
        guard !locked else { throw CocoaError(.fileReadNoPermission) }
        return items[service + id]
    }
    func save(_ data: Data, service: String, id: String) throws {
        guard !locked else { throw CocoaError(.fileWriteNoPermission) }
        items[service + id] = data
        if interrupt {
            interrupt = false
            withUnsafeCurrentTask { $0?.cancel() }
        }
    }
    func remove(service: String, id: String) {
        if !locked { items.removeValue(forKey: service + id) }
    }
    func check(saved: Bool) {
        precondition(items.count == (saved ? 1 : 0))
        guard let data = items.values.first else { return }
        let item = try! JSONDecoder().decode(JotValue.self, from: data)
        var expected = Authority.owner.object
        expected["resumeToken"] = .string(Authority.secret)
        expected["organizer"] = .bool(true)
        precondition(item == .object(expected))
    }
}

private final class Authority: URLProtocol, @unchecked Sendable {
    static let access = String(repeating: "a", count: 48)
    static let event = String(repeating: "b", count: 48)
    static let session = String(repeating: "c", count: 48)
    static let secret = String(repeating: "d", count: 48)
    static let fresh = String(repeating: "e", count: 48)
    static let password = "fixture only"
    static let owner = JotValue.object(["sessionId": .string(session), "account": .string("desk"), "event": .string(event)])
    struct Plan: Sendable {
        var remember = true
        var legacy = false
        var idle = 1800
        var loginFields: [String: JotValue] = [:]
        var resumedFields: [String: JotValue] = [:]
        var network: URLError.Code?
        var loginStatus = 200
        var status = 200
        var delayed = false
        var offlineLogout = false
        var resumes = 0, logouts = 0, forgets = 0
    }
    static let plan = OSAllocatedUnfairLock(initialState: Plan())
    static var state: Plan { plan.withLock { $0 } }
    static func reset(_ next: Plan = Plan()) { plan.withLock { $0 = next } }

    private func body() -> JotValue {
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
        let url = request.url!, path = url.path
        precondition(url.scheme == "https" && url.host == "fieldday.test")
        precondition(request.value(forHTTPHeaderField: "Cookie") == nil)
        let auth = request.value(forHTTPHeaderField: "Authorization")
        let plan = Self.state
        let wantsHeader = path.hasPrefix("/session/") || (path == "/login" && plan.remember)
        precondition(request.value(forHTTPHeaderField: "X-JotWire-Session") == (wantsHeader ? "native-v1" : nil))
        precondition(request.httpMethod == (path == "/snapshot" ? "GET" : "POST"))
        precondition(url.query == nil || (path == "/snapshot" && url.query == "after=1"))
        switch path {
        case "/login":
            precondition(auth == nil && body() == .object(["account": .string("desk"), "password": .string(Self.password)]))
        case "/session/resume", "/session/forget":
            precondition(auth == "Bearer " + Self.secret && body() == Self.owner)
            if path == "/session/forget" {
                Self.plan.withLock { $0.forgets += 1 }
                return send(plan.offlineLogout ? 0 : 204)
            }
            Self.plan.withLock { $0.resumes += 1 }
        case "/logout", "/snapshot":
            let expected = (plan.resumes == 0 || path == "/logout") ? Self.access : Self.fresh
            precondition(auth == "Bearer " + expected || (path == "/logout" && auth == "Bearer " + Self.fresh))
            if path == "/logout" {
                precondition(body() == .object([:]))
                Self.plan.withLock { $0.logouts += 1 }
                return send(plan.offlineLogout ? 0 : 204)
            }
            if url.query != nil { return send(204) }
            return send(200, .object(["cursor": .int(1), "value": .object([
                "id": .string("desk"), "name": .string("Organizer"), "organizer": .bool(true), "tickets": .array([]),
                "events": .array([.object([
                    "id": .int(1), "title": .string("Event"), "kind": .string("Outdoors"), "place": .string("Park"),
                    "seats": .int(12), "open": .bool(true), "version": .int(1), "taken": .int(0),
                    "arrived": .int(0), "detail": .string("Description"), "time": .string("9:00 AM")
                ])])
            ])]))
        default: preconditionFailure("Unexpected JotWire request")
        }
        let login = path == "/login"
        if let code = plan.network {
            let failure = URLError(code, userInfo: [NSLocalizedDescriptionKey: Self.password + Self.secret])
            return client!.urlProtocol(self, didFailWithError: failure)
        }
        let status = login ? plan.loginStatus : plan.status
        if status != 200 { return send(status, .object(["message": .string(Self.secret)])) }
        var reply: [String: JotValue] = [
            "token": .string(login ? Self.access : Self.fresh), "id": .string("desk"),
            "event": .string(Self.event), "organizer": .bool(true),
            "expiresInSeconds": .int(43200), "idleSeconds": .int(login ? plan.idle : 1800)
        ]
        if wantsHeader && !plan.legacy {
            reply["sessionId"] = .string(Self.session)
            reply["resumeSeconds"] = .int(login ? 2592000 : 2591900)
            if login { reply["resumeToken"] = .string(Self.secret) }
        }
        let value = JotValue.object(reply.merging(login ? plan.loginFields : plan.resumedFields) { _, new in new })
        if !login && plan.delayed {
            DispatchQueue.global().asyncAfter(deadline: .now() + 0.2) { self.send(200, value) }
        } else { send(200, value) }
    }

    private func send(_ code: Int, _ value: JotValue? = nil) {
        if code == 0 { return client!.urlProtocol(self, didFailWithError: URLError(.notConnectedToInternet)) }
        let response = HTTPURLResponse(url: request.url!, statusCode: code, httpVersion: nil,
                                       headerFields: ["Content-Type": "application/json"])!
        client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
        if let value { client?.urlProtocol(self, didLoad: try! JSONEncoder().encode(value)) }
        client?.urlProtocolDidFinishLoading(self)
    }
}

@main @MainActor
private enum NativeSessions {
    static func settle(line: UInt = #line, _ ready: () -> Bool) async throws {
        for _ in 0..<200 {
            if ready() { return }
            try await Task.sleep(for: .milliseconds(20))
        }
        preconditionFailure("Timed out waiting for native session state at line \(line)")
    }

    static func main() async throws {
        let path = ProcessInfo.processInfo.environment["JOT_WIRE_CONFIG"]!
        let fixture = try JSONDecoder().decode(JotValue.self, from: Data(contentsOf: URL(fileURLWithPath: path)))
        let suite = UUID().uuidString
        let directory = FileManager.default.temporaryDirectory.appending(path: suite)
        let defaults = UserDefaults(suiteName: suite)!
        let vault = Vault()
        defer {
            defaults.removePersistentDomain(forName: suite)
            try? FileManager.default.removeItem(at: directory)
        }
        func client(host: String = "fieldday.test", storage: String = "fieldday") throws -> JotWireClient {
            var fields = fixture.object
            fields["title"] = .string("CitrusCon")
            fields["origin"] = .string("https://" + host)
            fields["transport"] = .string("https-v1")
            fields["storage"] = .string(storage)
            let config = try JSONDecoder().decode(JotWireConfiguration.self, from: JSONEncoder().encode(fields))
            return try JotWireClient(config: config, directory: directory, defaults: defaults,
                                     protocolClass: Authority.self, vault: vault)
        }
        func signIn(remember: Bool = true) async throws -> JotWireClient {
            let app = try client()
            await app.join("desk", password: Authority.password, remember: remember)
            return app
        }

        let unreachable = "Couldn’t reach the CitrusCon server. Check that it’s running and try again."
        let offline = "Network access to CitrusCon is unavailable. Check your connection and try again."
        let trust = "Couldn’t verify a secure connection to CitrusCon. Contact the event organizer."
        let unavailable = "CitrusCon sign-in is temporarily unavailable. Try again later."
        let failures: [(URLError.Code, String)] = [
            (.cannotConnectToHost, unreachable), (.cannotFindHost, unreachable), (.timedOut, unreachable),
            (.notConnectedToInternet, offline), (.networkConnectionLost, offline),
            (.secureConnectionFailed, trust), (.serverCertificateUntrusted, trust)
        ]
        for (code, message) in failures {
            Authority.reset(.init(network: code))
            let app = try await signIn()
            precondition(app.group == nil && !app.canRestore && app.notice == message)
        }
        for (status, message) in [(401, "Sign-in failed. Check your profile and password."), (503, unavailable)] {
            Authority.reset(.init(remember: false, loginStatus: status))
            let app = try await signIn(remember: false)
            precondition(app.group == nil && !app.canRestore && app.notice == message)
        }
        await vault.check(saved: false)
        print("PASS  CitrusCon distinguishes unreachable service, network, trust, outage and credentials without sharing error details.")

        for remember in [false, true] {
            Authority.reset(.init(remember: remember, legacy: true))
            let app = try await signIn(remember: remember)
            precondition(app.group != nil, app.notice)
            precondition(app.rememberUnavailable == remember)
            try await settle { app.connected }
            app.signOut()
            precondition(!app.rememberUnavailable)
            try await settle { Authority.state.logouts == 1 }
            precondition(!app.canRestore && Authority.state.forgets == 0)
            await vault.check(saved: false)
        }
        for fields in [["resumeToken": JotValue.string("malformed")], ["sessionId": .string(Authority.access)],
                       ["resumeSeconds": .int(0)], ["resumeSeconds": .int(2592001)]] {
            Authority.reset(.init(loginFields: fields))
            let app = try await signIn()
            precondition(app.group == nil && !app.canRestore && Authority.state.logouts == 1)
            await vault.check(saved: false)
        }
        Authority.reset()
        await vault.lock(true)
        let locked = try await signIn()
        try await settle { Authority.state.forgets == 1 && Authority.state.logouts == 1 }
        precondition(locked.group == nil && !locked.canRestore && locked.notice.contains("securely"))
        await vault.lock(false)
        Authority.reset()
        await vault.cancelNextSave()
        let interrupted = try await Task { try await signIn() }.value
        try await settle { Authority.state.forgets == 1 }
        precondition(interrupted.group == nil && !interrupted.canRestore)
        await vault.check(saved: false)
        print("PASS  Legacy and opt-out stay transient. Invalid grants, failed and interrupted saves fail closed.")

        Authority.reset(.init(idle: 1))
        let original = try await signIn()
        try await settle { original.connected }
        let screen = original.screen!
        original.pause()
        precondition(screen.press(screen.navigationButton("organize")!))
        precondition(screen.press(screen.navigationButton("editSession")!))
        let field = screen.root.first { $0.attrs["name"].text == "venue" }!
        precondition(screen.edit(field.id, value: .string("Grove"), fromTextField: true))
        precondition(original.hasWork)
        try await settle { original.group == nil && Authority.state.logouts == 1 }
        precondition(original.canRestore && Authority.state.resumes == 0)
        precondition(!original.rememberUnavailable)
        let pointers = defaults.persistentDomain(forName: suite) as! [String: String]
        precondition(pointers.count == 1 && pointers.values.first == Authority.session)
        await vault.check(saved: true)
        let other = try client(host: "other.test"), neighbor = try client(storage: "other")
        await other.restore()
        await neighbor.restore()
        precondition(!other.canRestore && !neighbor.canRestore && Authority.state.resumes == 0)
        print("PASS  Idle expiry locks the workspace. Only an opaque ID reaches defaults, scoped by service and storage.")

        let reopened = try client()
        await vault.lock(true)
        await reopened.restore()
        precondition(reopened.group == nil && reopened.canRestore && Authority.state.resumes == 0)
        await vault.lock(false)
        for (code, message) in failures {
            Authority.reset(.init(network: code))
            await reopened.restore()
            precondition(reopened.notice == message + " Your drafts are still saved.")
            precondition(reopened.group == nil && reopened.canRestore && !reopened.hasWork)
            precondition(Authority.state.resumes == 1 && Authority.state.forgets == 0)
            await vault.check(saved: true)
        }
        for status in [0, 429, 503] {
            Authority.reset(.init(status: status))
            await reopened.restore()
            if status == 503 { precondition(reopened.notice == unavailable + " Your drafts are still saved.") }
            precondition(reopened.group == nil && reopened.canRestore && !reopened.hasWork && !reopened.notice.isEmpty)
            precondition(Authority.state.resumes == 1 && Authority.state.forgets == 0)
        }
        Authority.reset(.init(delayed: true, offlineLogout: true))
        let request = Task { await reopened.restore() }
        try await settle { Authority.state.resumes == 1 }
        await reopened.restore()
        precondition(reopened.joining && reopened.group == nil && !reopened.hasWork)
        precondition(reopened.account.isEmpty && reopened.event.isEmpty)
        await request.value
        try await settle { reopened.connected }
        precondition(reopened.hasWork && reopened.account == "desk" && reopened.screen !== screen)
        precondition(Authority.state.resumes == 1)
        reopened.signOut()
        let again = try client()
        precondition(!again.canRestore && reopened.group == nil)
        try await settle { Authority.state.logouts == 1 && Authority.state.forgets == 1 }
        await vault.check(saved: false)
        print("PASS  Locked device, offline, 429 and 503 preserve drafts. One verified retry restores them. Offline logout sticks.")

        for changes in [["id": JotValue.string("studio")], ["organizer": .bool(false)], ["event": .string(Authority.access)],
                        ["sessionId": .string(Authority.fresh)], [:]] {
            Authority.reset(.init(resumedFields: changes, status: changes.isEmpty ? 401 : 200))
            let app = try await signIn()
            try await settle { app.connected }
            app.pause()
            let restart = try client()
            await restart.restore()
            try await settle { Authority.state.forgets == 1 }
            precondition(restart.group == nil && !restart.canRestore && restart.account.isEmpty)
            await vault.check(saved: false)
        }
        print("PASS  A changed account, role, event, session ID or revoked grant cannot reopen an existing workspace.")

        Authority.reset(.init(delayed: true))
        let app = try await signIn()
        try await settle { app.connected }
        app.pause()
        let restart = try client()
        let deferred = Task { await restart.restore() }
        try await settle { Authority.state.resumes == 1 }
        app.signOut()
        await deferred.value
        try await settle { Authority.state.forgets == 1 && Authority.state.logouts == 2 }
        precondition(restart.group == nil && !restart.canRestore)
        print("PASS  Late resume cannot undo sign-out or install its access token.")
    }
}
