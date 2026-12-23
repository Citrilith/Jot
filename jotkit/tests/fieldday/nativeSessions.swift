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
    static let studio = String(repeating: "f", count: 48)
    static let handoff = String(repeating: "7", count: 48)
    static let guest = String(repeating: "8", count: 48)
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
        var holdPoll = false
        var paired = false
        var partnerStatus = 200
        var companionStatus = 503
        var activityStatus = 204
        var activities = 0
        var appTickets = 0
        var appForgets = 0
        var exchanges = 0
        var logins = 0, snapshots = 0, polls = 0, stoppedPolls = 0, commits = 0
        var views = 0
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
    override func stopLoading() {
        if request.url?.host == "fieldday.test", request.url?.query != nil {
            Self.plan.withLock { $0.stoppedPolls += 1 }
        }
    }
    override func startLoading() {
        let url = request.url!, path = url.path
        let studio = url.host == "studio.test"
        let plan = Self.state
        let id = plan.paired ? "rowan" : studio ? "studio" : "desk"
        precondition(url.scheme == "https" && (studio || url.host == "fieldday.test"))
        precondition(request.value(forHTTPHeaderField: "Cookie") == nil)
        let auth = request.value(forHTTPHeaderField: "Authorization")
        let partner = request.value(forHTTPHeaderField: "X-JotWire-Partner")
        precondition(partner == (plan.paired && path == "/login" ? "citruscon" : nil))
        let wantsHeader = path.hasPrefix("/session/") || path.hasPrefix("/app/") || (path == "/login" && plan.remember)
        precondition(request.value(forHTTPHeaderField: "X-JotWire-Session") == (wantsHeader ? "native-v1" : nil))
        let read = path == "/snapshot" || (path == "/view" && request.httpBody == nil && request.httpBodyStream == nil)
        precondition(request.httpMethod == (read ? "GET" : "POST"))
        precondition(url.query == nil || (path == "/snapshot" && url.query == "after=1"))
        switch path {
        case "/app/login":
            precondition(auth == nil && url.port == nil)
            precondition(body() == .object(["account": .string(id), "password": .string(Self.password),
                                            "remember": .bool(plan.remember)]))
            Self.plan.withLock { $0.logins += 1 }
        case "/app/partner":
            precondition(url.port == nil && auth == "Bearer " + (plan.resumes == 0 ? Self.access : Self.fresh))
            precondition(body() == .object(["account": .string("rowan"), "partner": .string("citruscon")]))
            Self.plan.withLock { $0.appTickets += 1 }
            return send(plan.partnerStatus, .object(["partnerTicket": .string(Self.handoff)]))
        case "/app/activity":
            precondition(url.port == nil && auth == "Bearer " + Self.access)
            precondition(body() == .object(["account": .string("rowan"), "partner": .string("citruscon")]))
            Self.plan.withLock { $0.activities += 1 }
            return send(plan.activityStatus)
        case "/app/resume", "/app/forget":
            var proof = Self.owner.object
            proof["account"] = .string(id)
            precondition(url.port == nil && auth == "Bearer " + Self.secret && body() == .object(proof))
            if path == "/app/forget" {
                Self.plan.withLock { $0.appForgets += 1 }
                return send(204)
            }
            Self.plan.withLock { $0.resumes += 1 }
        case "/login":
            precondition(auth == nil && body() == .object(["account": .string(id), "password": .string(Self.password)]))
            Self.plan.withLock { $0.logins += 1 }
        case "/session/exchange":
            precondition(plan.paired && url.port == 48444 && auth == "Bearer " + Self.handoff)
            precondition(body() == .object(["account": .string("rowan"), "remember": .bool(false)]))
            Self.plan.withLock { $0.exchanges += 1 }
            let response = JotValue.object(["id": .string("rowan"), "organizer": .bool(false), "serverViews": .int(1),
                "token": .string(Self.guest), "event": .string(Self.event),
                "expiresInSeconds": .int(43200), "idleSeconds": .int(1800)])
            if plan.delayed {
                DispatchQueue.global().asyncAfter(deadline: .now() + 0.2) { self.send(plan.companionStatus, response) }
                return
            }
            return send(plan.companionStatus, response)
        case "/session/resume", "/session/forget":
            precondition(auth == "Bearer " + Self.secret && body() == Self.owner)
            if path == "/session/forget" {
                Self.plan.withLock { $0.forgets += 1 }
                return send(plan.offlineLogout ? 0 : 204)
            }
            Self.plan.withLock { $0.resumes += 1 }
        case "/view":
            precondition(auth == "Bearer " + (url.port == 48444 ? Self.guest : Self.access) && !studio)
            Self.plan.withLock { $0.views += 1 }
            if !read && plan.views == 1 {
                DispatchQueue.global().asyncAfter(deadline: .now() + 0.2) { self.send(503) }
                return
            }
            return send(200, .object(["path": .string("/desk"), "version": .int(1),
                "revision": .string(String(repeating: "a", count: 64)), "styles": .object([:]),
                "document": .object(["jotl": .string("0.6"), "children": .array([
                    .object(["tag": .string("heading"), "variant": .string("1"), "content": .array([.string("Today")])])
                ])])]))
        case "/logout", "/snapshot", "/commit":
            let expected = url.port == 48444 ? Self.guest :
                studio ? Self.studio : (plan.resumes == 0 || path == "/logout") ? Self.access : Self.fresh
            precondition(auth == "Bearer " + expected ||
                (url.port == nil && path == "/logout" && auth == "Bearer " + Self.fresh))
            if path == "/commit" {
                precondition(!studio)
                Self.plan.withLock { $0.commits += 1 }
                DispatchQueue.global().asyncAfter(deadline: .now() + 0.2) {
                    self.send(409, .object(["code": .string("conflict"), "message": .string("Review your draft.")]))
                }
                return
            }
            if path == "/logout" {
                precondition(body() == .object([:]))
                Self.plan.withLock { $0.logouts += 1 }
                return send(plan.offlineLogout ? 0 : 204)
            }
            if url.query != nil {
                if !studio {
                    Self.plan.withLock { $0.polls += 1 }
                    if plan.holdPoll { return }
                }
                return send(204)
            }
            Self.plan.withLock { $0.snapshots += 1 }
            return send(200, .object(["cursor": .int(1), "value": .object([
                "id": .string(id), "name": .string("Organizer"), "organizer": .bool(!plan.paired), "tickets": .array([]),
                "events": .array([.object([
                    "id": .int(1), "title": .string("Event"), "kind": .string("Outdoors"), "place": .string("Park"),
                    "seats": .int(12), "open": .bool(true), "version": .int(1), "taken": .int(0),
                    "arrived": .int(0), "detail": .string("Description"), "time": .string("9:00 AM")
                ])])
            ])]))
        default: preconditionFailure("Unexpected JotWire request")
        }
        let login = path == "/login" || path == "/app/login"
        if let code = plan.network {
            let failure = URLError(code, userInfo: [NSLocalizedDescriptionKey: Self.password + Self.secret])
            return client!.urlProtocol(self, didFailWithError: failure)
        }
        let status = login ? plan.loginStatus : plan.status
        if status != 200 { return send(status, .object(["message": .string(Self.secret)])) }
        var reply: [String: JotValue] = [
            "token": .string(studio ? Self.studio : login ? Self.access : Self.fresh), "id": .string(id),
            "event": .string(Self.event), "organizer": .bool(!plan.paired),
            "expiresInSeconds": .int(43200), "idleSeconds": .int(login ? plan.idle : 1800)
        ]
        if path.hasPrefix("/app/") { reply["appLogin"] = .int(1) }
        if wantsHeader && !plan.legacy && (path != "/app/login" || plan.remember) {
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
        var headers = ["Content-Type": "application/json"]
        if request.url?.path == "/view" { headers["JOTL-Version"] = "0.6" }
        let response = HTTPURLResponse(url: request.url!, statusCode: code, httpVersion: nil, headerFields: headers)!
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
        func client(host: String = "fieldday.test", storage: String = "fieldday",
                    partner: String? = nil, app: Bool = false) throws -> JotWireClient {
            var fields = fixture.object
            fields["title"] = .string("CitrusCon")
            fields["serverViews"] = .object(["root": .string("/desk"), "actions": .array([.string("book")]),
                                              "inputs": .array([.string("name")])])
            fields["origin"] = .string("https://" + host)
            fields["transport"] = .string("https-v1")
            fields["storage"] = .string(storage)
            if let partner { fields["signInPartner"] = .string(partner) }
            if app { fields[storage == "fieldday" ? "appLogin" : "appGuest"] = .bool(true) }
            let config = try JSONDecoder().decode(JotWireConfiguration.self, from: JSONEncoder().encode(fields))
            return try JotWireClient(config: config, directory: directory, defaults: defaults,
                                     protocolClass: Authority.self, vault: vault)
        }
        let paired = try client(partner: "citruscon")
        let recipient = try client(host: "fieldday.test:48444", storage: "citruscon", partner: "fieldday")
        let unpaired = try client(host: "fieldday.test:48444", storage: "citruscon")
        let foreign = try client(host: "another.test:48444", storage: "citruscon", partner: "fieldday")
        let same = try client(storage: "citruscon", partner: "fieldday")
        precondition(paired.canShareSignIn("rowan", with: recipient))
        precondition(!paired.canShareSignIn("desk", with: recipient))
        for invalid in [foreign, unpaired, same] {
            precondition(!paired.canShareSignIn("rowan", with: invalid))
        }
        // No fallback password forwarding, including when the companion is offline
        // or a malformed login response puts an access token in the ticket field.
        for handoff in [nil, Authority.access, Authority.handoff] {
            let fields: [String: JotValue] = handoff.map { ["partnerTicket": .string($0)] } ?? [:]
            Authority.reset(.init(remember: false, loginFields: fields, paired: true))
            await paired.join("rowan", password: Authority.password, partner: recipient)
            try await settle { paired.connected }
            precondition(paired.account == "rowan" && paired.partnerNotice != nil && recipient.screen == nil)
            precondition(Authority.state.logins == 1 && Authority.state.exchanges == (handoff == Authority.handoff ? 1 : 0))
            precondition(paired.suspendForEventSwitch() && paired.partnerNotice == nil)
            await paired.activateEvent()
            paired.signOut()
            try await settle { Authority.state.logouts == 1 }
            await vault.check(saved: false)
        }
        print("PASS  Only paired guest services exchange tickets. Missing, invalid or offline handoff preserves the first sign-in.")

        func signIn(remember: Bool = true) async throws -> JotWireClient {
            let app = try client()
            await app.join("desk", password: Authority.password, remember: remember)
            return app
        }

        func issuer() throws -> JotWireClient {
            try client(partner: "citruscon", app: true)
        }
        let companion = try client(host: "fieldday.test:48444", storage: "citruscon", partner: "fieldday", app: true)
        await companion.join("rowan", password: Authority.password, remember: true)
        precondition(companion.screen == nil && !companion.canRestore)

        // The old event and new issuer can have the same host and storage
        // name. A saved event login must never be used to enter the app.
        Authority.reset()
        let legacyEvent = try await signIn()
        try await settle { legacyEvent.connected }
        let unified = try issuer()
        await unified.restore()
        precondition(!unified.canRestore && unified.screen == nil && Authority.state.resumes == 0)
        unified.retireEventSignIn()
        unified.retireEventSignIn()
        legacyEvent.prepareForDisplay()
        try await settle { Authority.state.forgets == 1 && Authority.state.logouts == 1 }
        await vault.check(saved: false)
        print("PASS  Old event logins use another namespace and retire once without signing in to the app.")

        Authority.reset(.init(remember: false, loginFields: ["appLogin": .int(0)]))
        await unified.join("desk", password: Authority.password)
        precondition(unified.screen == nil && !unified.canRestore && Authority.state.logouts == 1)
        Authority.reset(.init(remember: false))
        await unified.join("desk", password: Authority.password)
        let staffAccess = await unified.openPartner(companion)
        precondition(!staffAccess && unified.screen != nil && Authority.state.appTickets == 0)
        precondition(unified.endAppSession())
        try await settle { Authority.state.logouts == 1 }

        Authority.reset(.init(paired: true))
        await unified.join("rowan", password: Authority.password, remember: true)
        precondition(unified.checkAppSession() && !unified.connected && Authority.state.snapshots == 0)
        let failedOpen = await unified.openPartner(companion)
        precondition(!failedOpen && unified.checkAppSession() && companion.screen == nil)
        Authority.plan.withLock { $0.companionStatus = 200 }
        let worked = await unified.openPartner(companion)
        precondition(worked && companion.account == "rowan" && companion.screen != nil)
        precondition(Authority.state.snapshots == 0 && Authority.state.logins == 1)
        let legacyCheck = try client()
        precondition(!legacyCheck.canRestore)
        await companion.activateEvent()
        try await settle { companion.connected }
        let sameScreen = companion.screen
        precondition(companion.suspendForEventSwitch())
        let warm = await unified.openPartner(companion)
        precondition(warm && companion.screen === sameScreen && Authority.state.appTickets == 2)
        precondition(Authority.state.exchanges == 2 && !companion.canRestore)
        let relaunched = try issuer()
        await relaunched.restore()
        precondition(relaunched.checkAppSession() && !relaunched.connected && Authority.state.resumes == 1)
        precondition(relaunched.endAppSession())
        precondition(!unified.checkAppSession() && companion.screen == nil && !unified.canRestore)
        try await settle { Authority.state.appForgets == 1 && Authority.state.logouts == 3 }
        await vault.check(saved: false)
        print("PASS  App login stays parked until selection. Only the issuer saves a grant. Offline recovery, role filtering and global sign-out passed.")

        Authority.reset(.init(remember: false, delayed: true, paired: true, companionStatus: 200))
        await unified.join("rowan", password: Authority.password)
        let exchange = Task { await unified.openPartner(companion) }
        try await settle { Authority.state.exchanges == 1 }
        precondition(unified.endAppSession())
        let accepted = await exchange.value
        precondition(!accepted && unified.screen == nil && companion.screen == nil)
        try await settle { Authority.state.logouts == 2 }
        Authority.reset(.init(remember: false, paired: true, partnerStatus: 401))
        await unified.join("rowan", password: Authority.password)
        let unauthorized = await unified.openPartner(companion)
        precondition(!unauthorized && unified.screen == nil && Authority.state.exchanges == 0)
        try await settle { Authority.state.logouts == 1 }
        print("PASS  Expired app access or logout during a late exchange cannot open an event.")

        // One simulated second for idle access, a third of that for the
        // throttle. Automatic loading must never send a keep-alive.
        for status in [204, 503, 401] {
            Authority.reset(.init(remember: false, idle: 1, paired: true,
                                  companionStatus: 200, activityStatus: status))
            await unified.join("rowan", password: Authority.password)
            let opened = await unified.openPartner(companion)
            precondition(opened)
            await companion.activateEvent()
            let page = companion.remote!
            await page.load()
            await page.load("/desk")
            try await Task.sleep(for: .milliseconds(500))
            await page.load(poll: true)
            precondition(Authority.state.activities == 0)
            await page.load("/desk")
            try await settle { Authority.state.activities == 1 }
            if status == 401 {
                try await settle { unified.screen == nil && companion.screen == nil }
            } else {
                await page.load("/desk")
                try await Task.sleep(for: .milliseconds(600))
                precondition(unified.checkAppSession() == (status == 204))
                await page.load(poll: true)
                try await settle { unified.screen == nil && companion.screen == nil }
            }
            try await settle { Authority.state.logouts == 2 }
            precondition(Authority.state.activities == 1 && Authority.state.appTickets == 1)
        }
        print("PASS  Guest navigation renews app access only after acknowledgement. Polls, errors and rapid taps do not. Revocation locks both.")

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

        Authority.reset(.init(remember: false, holdPoll: true))
        let first = try await signIn(remember: false)
        try await settle { first.connected && Authority.state.polls == 1 }
        let retained = first.screen!
        let organize = retained.navigationButton("organize")!
        precondition(first.canSwitchEvent && first.suspendForEventSwitch())
        try await settle { Authority.state.stoppedPolls > 0 }
        precondition(!retained.press(organize))
        first.resume()
        first.signOut()
        let second = try client(host: "studio.test", storage: "second")
        await second.join("studio", password: Authority.password)
        try await settle { second.connected }
        try await Task.sleep(for: .milliseconds(550))
        precondition(second.account == "studio" && first.account == "desk" && first.screen !== second.screen)
        precondition(Authority.state.logouts == 0 && Authority.state.polls == 1 && Authority.state.snapshots == 2)
        precondition(second.suspendForEventSwitch())
        Authority.plan.withLock { $0.holdPoll = false }
        first.prepareForDisplay()
        precondition(first.screen === retained && first.account == "desk")
        await first.activateEvent()
        try await settle { Authority.state.polls == 2 }
        precondition(Authority.state.logins == 2 && Authority.state.snapshots == 2 && Authority.state.resumes == 0)
        precondition(retained.press(organize))
        precondition(retained.press(retained.navigationButton("editSession")!))
        let venue = retained.root.first { $0.attrs["name"].text == "venue" }!
        precondition(retained.edit(venue.id, value: .string("Terrace"), fromTextField: true))
        precondition(retained.press(retained.navigationButton("publish")!))
        precondition(first.group?.pendingWrites.isEmpty == false && !first.suspendForEventSwitch())
        try await settle { first.sending && Authority.state.commits == 1 }
        precondition(!first.canSwitchEvent && !first.suspendForEventSwitch())
        try await settle { !first.sending && first.canSwitchEvent }
        first.signOut()
        await second.activateEvent()
        precondition(second.account == "studio" && !second.hasWork)
        second.signOut()
        try await settle { Authority.state.logouts == 2 }
        print("PASS  Switching cancels polling and freezes input. Independent one-time logins retain their own screen. Pending and active writes block switching.")

        Authority.reset(.init(remember: false, loginFields: ["serverViews": .int(1)]))
        let online = try await signIn(remember: false)
        try await settle { online.connected }
        let remote = online.remote!
        await remote.load()
        precondition(remote.page != nil)
        let posting = Task { await remote.submit(path: "/desk/book", id: 1, version: 0, fields: ["name":"Desk"]) }
        try await settle { remote.busy && Authority.state.views == 2 }
        precondition(!online.suspendForEventSwitch())
        await posting.value
        precondition(remote.retryBody != nil && !online.suspendForEventSwitch())
        await remote.retry()
        precondition(remote.retryBody == nil && online.suspendForEventSwitch())
        await remote.load()
        await remote.submit(path: "/desk/book", id: 1, version: 0, fields: ["name":"Stale"])
        precondition(Authority.state.views == 3 && remote.retryBody == nil)
        await online.activateEvent()
        await remote.load(poll: true)
        precondition(online.remote === remote && Authority.state.views == 4)
        online.signOut()
        try await settle { Authority.state.logouts == 1 }
        print("PASS  A busy or unconfirmed remote submission blocks switching. Inactive event requests do not dispatch.")

        Authority.reset()
        let stale = try await signIn()
        try await settle { stale.connected }
        precondition(stale.suspendForEventSwitch())
        let sibling = try client()
        sibling.forget()
        stale.prepareForDisplay()
        precondition(stale.screen == nil && stale.account.isEmpty && !stale.canRestore)
        await stale.activateEvent()
        try await settle { Authority.state.logouts == 1 && Authority.state.forgets == 1 }
        precondition(Authority.state.resumes == 0)
        await vault.check(saved: false)
        print("PASS  A removed sign-in is retired synchronously before the cached event can reappear.")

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
        precondition(original.suspendForEventSwitch())
        precondition(!screen.edit(field.id, value: .string("Stale edit"), fromTextField: true))
        original.resume()
        original.forget()
        await original.activateEvent()
        precondition(original.paused && original.screen === screen && original.hasWork)
        precondition(Authority.state.logins == 1 && Authority.state.resumes == 0 && Authority.state.forgets == 0)
        precondition(original.suspendForEventSwitch())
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

        await vault.lock(true)
        await original.activateEvent()
        precondition(original.group == nil && original.canRestore && Authority.state.resumes == 0)
        let reopened = try client()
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
        precondition(!reopened.suspendForEventSwitch())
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
