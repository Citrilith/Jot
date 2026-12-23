import CryptoKit
import Foundation
import Observation
import Security

/// Only this opaque resume credential belongs on disk. Access tokens and
/// passwords never enter the vault, defaults, Jot state or the draft store.
private struct WireGrant: Codable, Sendable {
    let account, event, sessionId, resumeToken: String
    let organizer: Bool

    static func valid(_ id: String) -> Bool {
        id.utf8.count == 48 && id.utf8.allSatisfy { (48...57).contains($0) || (97...102).contains($0) }
    }

    static func decode(_ data: Data?, id: String) -> Self? {
        guard let data, let grant = try? JSONDecoder().decode(Self.self, from: data),
              grant.sessionId == id, valid(id), valid(grant.event), valid(grant.resumeToken),
              grant.resumeToken != id, grant.resumeToken != grant.event else { return nil }
        return grant
    }

    var body: JotValue {
        .object(["sessionId": .string(sessionId), "account": .string(account), "event": .string(event)])
    }
}

/// The host tests substitute a disposable actor. Keychain calls can block
/// and must run away from the main actor.
protocol JotWireVault: Actor {
    func read(service: String, id: String) throws -> Data?
    func save(_ data: Data, service: String, id: String) throws
    func remove(service: String, id: String)
}

private actor WireKeychain: JotWireVault {
    private struct Unavailable: Error {}

    private func query(_ service: String, _ id: String) -> [String: Any] {
        [kSecClass as String: kSecClassGenericPassword,
         kSecUseDataProtectionKeychain as String: true,
         kSecAttrService as String: service, kSecAttrAccount as String: id,
         kSecAttrSynchronizable as String: false]
    }

    func read(service: String, id: String) throws -> Data? {
        var attributes = query(service, id)
        attributes[kSecReturnData as String] = true
        var result: CFTypeRef?
        let status = SecItemCopyMatching(attributes as CFDictionary, &result)
        if status == errSecItemNotFound { return nil }
        guard status == errSecSuccess, let data = result as? Data else { throw Unavailable() }
        return data
    }

    func save(_ data: Data, service: String, id: String) throws {
        var attributes = query(service, id)
        attributes[kSecAttrAccessible as String] = kSecAttrAccessibleWhenUnlockedThisDeviceOnly
        attributes[kSecValueData as String] = data
        guard SecItemAdd(attributes as CFDictionary, nil) == errSecSuccess else { throw Unavailable() }
    }

    func remove(service: String, id: String) {
        SecItemDelete(query(service, id) as CFDictionary)
    }
}

/// A single ephemeral URL session owns one immutable trust configuration.
/// Leave standard HTTPS to the system. An optional private CA is scoped
/// only to this exact host and the original TLS hostname policy is retained.
private final class WireTrust: NSObject, URLSessionTaskDelegate {
    private let host: String
    private let authority: Data?

    init(_ server: JotWireConfiguration.Connection) {
        host = server.origin.host() ?? ""
        authority = server.authority
    }

    func urlSession(_ session: URLSession, didReceive challenge: URLAuthenticationChallenge,
                    completionHandler: @escaping @Sendable (URLSession.AuthChallengeDisposition, URLCredential?) -> Void) {
        let space = challenge.protectionSpace
        guard space.authenticationMethod == NSURLAuthenticationMethodServerTrust,
              space.host == host || (host.contains(":") && space.host == "[\(host)]")
        else { return completionHandler(.cancelAuthenticationChallenge, nil) }
        guard let authority else { return completionHandler(.performDefaultHandling, nil) }
        guard let trust = space.serverTrust,
              let anchor = SecCertificateCreateWithData(nil, authority as CFData),
              SecTrustSetAnchorCertificates(trust, [anchor] as CFArray) == errSecSuccess,
              SecTrustSetAnchorCertificatesOnly(trust, true) == errSecSuccess,
              SecTrustSetNetworkFetchAllowed(trust, false) == errSecSuccess,
              SecTrustEvaluateWithError(trust, nil)
        else { return completionHandler(.cancelAuthenticationChallenge, nil) }
        completionHandler(.useCredential, URLCredential(trust: trust))
    }

    func urlSession(_ session: URLSession, task: URLSessionTask, didReceive challenge: URLAuthenticationChallenge,
                    completionHandler: @escaping @Sendable (URLSession.AuthChallengeDisposition, URLCredential?) -> Void) {
        urlSession(session, didReceive: challenge, completionHandler: completionHandler)
    }

    func urlSession(_ session: URLSession, task: URLSessionTask,
                    willPerformHTTPRedirection response: HTTPURLResponse,
                    newRequest request: URLRequest) async -> URLRequest? { nil }
}

/// Only the configured service and these fixed operations are reachable.
private final class WireHTTP: Sendable {
    enum Failure: Error { case expired, invalid, differentEvent, wrongOwner, throttled, vault, unavailable }
    enum Endpoint {
        case login(remember: Bool, partner: String?)
        case appLogin, appResume, appForget, appPartner, appActivity
        case exchange, resume, forget, logout, snapshot(after: Int?), commit, receipt
        case view(query: String, poll: Bool, revision: String?), viewReceipt

        var path: String {
            switch self {
            case .login: "login"
            case .appLogin: "app/login"
            case .appResume: "app/resume"
            case .appForget: "app/forget"
            case .appPartner: "app/partner"
            case .appActivity: "app/activity"
            case .exchange: "session/exchange"
            case .resume: "session/resume"
            case .forget: "session/forget"
            case .logout: "logout"
            case .snapshot(let after): after.map { "snapshot?after=\($0)" } ?? "snapshot"
            case .commit: "commit"
            case .receipt: "receipt"
            case .viewReceipt: "view/receipt"
            case .view(let query, _, _): "view" + query
            }
        }
    }

    private let origin: URL
    private let session: URLSession
    private let trust: WireTrust
    init(server: JotWireConfiguration.Connection, protocolClass: URLProtocol.Type?) {
        origin = server.origin
        let config = URLSessionConfiguration.ephemeral
        if let protocolClass { config.protocolClasses = [protocolClass] }
        config.timeoutIntervalForRequest = 7
        config.timeoutIntervalForResource = 10
        config.httpShouldSetCookies = false
        config.httpCookieStorage = nil
        config.urlCache = nil
        config.urlCredentialStorage = nil
        config.tlsMinimumSupportedProtocolVersion = .TLSv12
        trust = WireTrust(server)
        session = URLSession(configuration: config, delegate: trust, delegateQueue: nil)
    }

    deinit { session.invalidateAndCancel() }

    // A document may name a content digest, never an origin or arbitrary path.
    func artwork(_ id: String, token: String) async throws -> Data {
        _ = try JotRemotePage.revision(.string(id))
        let url = origin.appending(path: "artwork").appending(path: id)
        var request = URLRequest(url: url)
        request.setValue("Bearer " + token, forHTTPHeaderField: "Authorization")
        let (stream, response) = try await session.bytes(for: request)
        defer { stream.task.cancel() }
        let maxSize = 4 * 1024 * 1024
        guard let http = response as? HTTPURLResponse, response.url == url, http.statusCode == 200,
              http.mimeType == "image/png", response.expectedContentLength <= maxSize else { throw Failure.invalid }
        var data = Data()
        for try await byte in stream {
            guard data.count < maxSize else { throw Failure.invalid }
            data.append(byte)
        }
        guard SHA256.hash(data: data).map({ String(format: "%02x", $0) }).joined() == id else { throw Failure.invalid }
        return data
    }

    func call(_ endpoint: Endpoint, token: String? = nil, body: JotValue? = nil) async throws -> JotValue {
        try Task.checkCancellation()
        guard let url = URL(string: origin.absoluteString + "/" + endpoint.path) else { throw Failure.invalid }
        var request = URLRequest(url: url)
        switch endpoint {
        case .login(let remember, let partner):
            guard (!remember && partner == nil) || url.scheme == "https" else { throw Failure.invalid }
            if remember { request.setValue("native-v1", forHTTPHeaderField: "X-JotWire-Session") }
            if let partner { request.setValue(partner, forHTTPHeaderField: "X-JotWire-Partner") }
        case .exchange, .resume, .forget, .appLogin, .appResume, .appForget, .appPartner, .appActivity:
            guard url.scheme == "https" else { throw Failure.invalid }
            request.setValue("native-v1", forHTTPHeaderField: "X-JotWire-Session")
        default: break
        }
        if case .view(_, let poll, let revision) = endpoint {
            request.setValue("0.6", forHTTPHeaderField: "JOTL-Accept")
            request.setValue("1", forHTTPHeaderField: "JotKit-Visuals")
            request.setValue("1", forHTTPHeaderField: "JotKit-Presentations")
            if poll { request.setValue("1", forHTTPHeaderField: "JotWire-Poll") }
            if let revision { request.setValue(revision, forHTTPHeaderField: "JotWire-Layout") }
        }
        if let token { request.setValue("Bearer " + token, forHTTPHeaderField: "Authorization") }
        if let body {
            request.httpMethod = "POST"
            request.setValue("application/json", forHTTPHeaderField: "Content-Type")
            request.httpBody = try JSONEncoder().encode(body)
        }
        let (bytes, response) = try await session.bytes(for: request, delegate: trust)
        try Task.checkCancellation()
        defer { bytes.task.cancel() }
        guard let http = response as? HTTPURLResponse, response.url == url else { throw Failure.invalid }
        // Revocation also applies to empty and non-JSON responses.
        if http.statusCode == 401 { throw Failure.expired }
        if http.statusCode == 429 { throw Failure.throttled }
        if (500...599).contains(http.statusCode) {
            switch endpoint {
            case .login, .exchange, .resume, .appLogin, .appResume, .appPartner: throw Failure.unavailable
            default: break
            }
        }
        if http.statusCode == 204 { return .null }
        if case .appActivity = endpoint { throw Failure.invalid }
        let limit: Int
        if case .view = endpoint {
            guard http.statusCode == 409 || (http.statusCode == 200 &&
                http.value(forHTTPHeaderField: "JOTL-Version") == "0.6") else {
                throw Failure.invalid
            }
            limit = 512 * 1024
        } else { limit = 66560 }
        guard http.mimeType == "application/json", http.expectedContentLength <= limit else {
            throw Failure.invalid
        }
        var data = Data()
        for try await byte in bytes {
            guard data.count < limit else { throw Failure.invalid }
            data.append(byte)
        }
        try Task.checkCancellation()
        let payload = try JSONDecoder().decode(JotValue.self, from: data)
        if http.statusCode == 200 { return payload }
        if case .view(_, _, .some) = endpoint, http.statusCode == 409,
           payload["code"] == .string("layout-expired") {
            throw JotRemoteSession.VersionExpired()
        }
        if ["commit","receipt"].contains(endpoint.path), [400,403,404,409,422,507].contains(http.statusCode),
           !payload["code"].text.isEmpty, !payload["message"].text.isEmpty {
            return .object(["error": payload])
        }
        throw Failure.invalid
    }
}

@MainActor @Observable
final class JotWireClient {
    let config: JotWireConfiguration
    private var resource: String { config.resource }
    private let folder: URL
    private let defaults: UserDefaults
    private let port: Int
    private let api: WireHTTP
    private let vault: any JotWireVault
    private let service: String
    private let eventService: String
    private var forgetEndpoint: WireHTTP.Endpoint { config.appLogin == true ? .appForget : .forget }
    @ObservationIgnored private weak var companion: JotWireClient?
    @ObservationIgnored private weak var issuer: JotWireClient?
    @ObservationIgnored private var openingPartner = false
    @ObservationIgnored private var activity: Task<Void, Never>?
    @ObservationIgnored private var nextActivity: ContinuousClock.Instant?
    private var sessionID: String?
    var canRestore: Bool { sessionID != nil && group == nil }
    private var scope = UUID().uuidString
    @ObservationIgnored private var token: String?
    @ObservationIgnored private var expiry: Task<Void, Never>?
    @ObservationIgnored private var sessionDeadline: ContinuousClock.Instant?
    @ObservationIgnored private var idleDeadline: ContinuousClock.Instant?
    @ObservationIgnored private var idleSeconds = 0
    private var store: JotWireStore?
    @ObservationIgnored private var worker: Task<Void, Never>?
    @ObservationIgnored private var suspended = false
    @ObservationIgnored private var activation = UUID()
    @ObservationIgnored private var failures = 0
    @ObservationIgnored private var retryAfter: ContinuousClock.Instant?
    @ObservationIgnored private var lastProps: [String: JotValue] = [:]
    @ObservationIgnored private var lastStatus: JotWireStatus?
    @ObservationIgnored private var syncIssue = ""
    @ObservationIgnored private var uncertain: (request:String, write:JotWrite)?
    private(set) var account = ""
    private(set) var event = ""
    private(set) var group: JotSessionGroup?
    private(set) var remote: JotRemoteSession?
    private(set) var status = "Connecting"
    private(set) var notice = ""
    private(set) var rememberUnavailable = false
    private(set) var partnerNotice: String?
    private(set) var joining = false
    private var connection = JotWireStatus.State.connecting
    var connected: Bool { connection == .live || connection == .saving }
    private(set) var paused = false
    private(set) var sending = false
    private(set) var hasWork = false
    var screen: JotSession? { group?[config.screen] }
    var organizer: Bool { config.accounts.first { $0.id == account }?.organizer == true }
    var name: String { config.accounts.first { $0.id == account }?.name ?? "" }
    private func key(_ id: String) -> String { "event.\(port).\(id)" }
    func savedEvent(_ id: String) -> String? {
        config.requiresPassword ? nil : defaults.string(forKey: key(id))
    }

    init(config: JotWireConfiguration, directory: URL = .applicationSupportDirectory,
         defaults: UserDefaults = .standard, protocolClass: URLProtocol.Type? = nil,
         vault: any JotWireVault = WireKeychain()) throws {
        let server = try config.connection()
        if config.appLogin == true || config.appGuest == true {
            guard config.requiresPassword, config.signInPartner != nil, config.appLogin != config.appGuest
            else { throw JotFailure.invalidResponse }
        }
        self.config = config
        self.defaults = defaults
        self.vault = vault
        // Only a non-secret pointer survives in defaults. Reinstall, sign-out
        // or changing service/trust settings must never revive an orphaned item.
        let namespace = [Bundle.main.bundleIdentifier ?? "", config.storage,
                         server.origin.absoluteString, config.caCertificate ?? ""]
        let digest = SHA256.hash(data: try JSONEncoder().encode(namespace))
        let key = digest.map { String(format: "%02x", $0) }.joined()
        eventService = "JotWire.session.v1." + key
        service = config.appLogin == true || config.appGuest == true ? "JotWire.app.v1." + key : eventService
        if config.requiresPassword, config.appGuest != true,
           let id = defaults.string(forKey: service), WireGrant.valid(id) {
            sessionID = id
        }
        port = server.origin.port ?? 443
        // Never carry a draft to an unrelated API on the same port.
        // The store further partitions by application, profile and event.
        if config.requiresPassword {
            let digest = SHA256.hash(data: Data(server.origin.absoluteString.utf8))
            let key = digest.map { String(format: "%02x", $0) }.joined()
            folder = directory.appending(path: "JotWire-" + key)
        } else {
            let storage = config.storage.prefix(1).uppercased() + config.storage.dropFirst()
            folder = directory.appending(path: "\(storage)-\(port)")
        }
        api = WireHTTP(server: server, protocolClass: protocolClass)
    }

    // Identify the event from the signed configuration. Never display URLs,
    // server messages or localized errors that may contain credentials.
    private func connectionNotice(_ error: URLError) -> String {
        switch error.code {
        case .cannotFindHost, .cannotConnectToHost, .dnsLookupFailed, .timedOut:
            return "Couldn’t reach the \(config.title) server. Check that it’s running and try again."
        case .notConnectedToInternet, .networkConnectionLost, .dataNotAllowed, .internationalRoamingOff, .callIsActive:
            return "Network access to \(config.title) is unavailable. Check your connection and try again."
        case .secureConnectionFailed, .serverCertificateHasBadDate, .serverCertificateNotYetValid,
             .serverCertificateUntrusted, .serverCertificateHasUnknownRoot, .clientCertificateRejected,
             .clientCertificateRequired, .appTransportSecurityRequiresSecureConnection:
            return "Couldn’t verify a secure connection to \(config.title). Contact the event organizer."
        default:
            return "Couldn’t connect to \(config.title). Please try again."
        }
    }

    private var unavailableNotice: String {
        "\(config.title) sign-in is temporarily unavailable. Try again later."
    }

    private var availableForPartner: Bool {
        !joining && group == nil && sessionID == nil &&
            (config.appGuest == true || defaults.string(forKey: service) == nil)
    }

    func canShareSignIn(_ id: String, with peer: JotWireClient) -> Bool {
        config.appLogin != true && config.appGuest != true &&
            peer.config.appLogin != true && peer.config.appGuest != true &&
            config.sharesGuestSignIn(with: peer.config, account: id) && peer.availableForPartner
    }

    func join(_ id: String, password: String? = nil, offline: Bool = false, remember: Bool = false,
              partner: JotWireClient? = nil) async {
        guard config.appGuest != true, !suspended, !joining, group == nil, !canRestore,
              config.accounts.contains(where: { $0.id == id }) else { return }
        if config.requiresPassword {
            guard !offline, let password, !password.isEmpty, password.unicodeScalars.count <= 128 else {
                notice = "Enter your password to sign in."
                return
            }
        } else if password != nil {
            notice = "This demo does not accept passwords."
            return
        }
        joining = true
        notice = ""
        partnerNotice = nil
        defer { joining = false }
        do {
            scope = UUID().uuidString
            account = id
            let peer = partner.flatMap { canShareSignIn(id, with: $0) ? $0 : nil }
            let ticket: String?
            if offline {
                guard organizer, let cached = savedEvent(id) else { throw WireHTTP.Failure.invalid }
                event = cached
                ticket = nil
            } else {
                ticket = try await login(password: password, remember: config.requiresPassword && remember,
                                         partner: peer?.config.storage)
            }
            rememberUnavailable = config.requiresPassword && remember && sessionID == nil
            try open(offline: offline)
            if let peer {
                partnerNotice = "Signing in to \(peer.config.title)…"
                if let ticket, await peer.exchange(ticket, id: id, remember: remember) {
                    partnerNotice = nil
                } else {
                    partnerNotice = "Signed in to \(config.title) only. Open \(peer.config.title) to sign in separately."
                }
            }
        } catch {
            close()
            if !config.requiresPassword {
                notice = "Couldn’t open \(config.title). Check the local server and saved data."
            } else {
                switch error {
                case WireHTTP.Failure.expired:
                    notice = config.appLogin == true ? "Sign-in failed. Check your username and password." :
                        "Sign-in failed. Check your profile and password."
                case WireHTTP.Failure.throttled: notice = "Too many attempts. Wait a moment and try again."
                case WireHTTP.Failure.vault: notice = "Couldn’t save this sign-in securely. Retry or turn off Keep me signed in."
                case WireHTTP.Failure.unavailable: notice = unavailableNotice
                case let error as URLError: notice = connectionNotice(error)
                default: notice = "Couldn’t open \(config.title). Check the server and saved data."
                }
            }
        }
    }

    // Redeem once, before the user switches. No password, access token or
    // saved credential from the first event is passed to the other origin.
    private func exchange(_ ticket: String, id: String, remember: Bool) async -> Bool {
        guard availableForPartner, !Task.isCancelled else { return false }
        joining = true
        defer { joining = false }
        suspended = true
        scope = UUID().uuidString
        account = id
        notice = ""
        do {
            try await login(remember: remember, ticket: ticket)
            rememberUnavailable = remember && sessionID == nil
            try open(offline: false)
            group?.inputSuspended = true
            remote?.suspendForEventSwitch()
            return true
        } catch {
            close()
            return false
        }
    }

    // A chooser can hold a parked app workspace. Validate it without
    // activating its renderer or renewing access by polling.
    @discardableResult
    func checkAppSession() -> Bool {
        guard config.appLogin == true else { return false }
        checkAccess()
        return group != nil && token != nil
    }

    // A grant belongs exclusively to the app issuer. The companion receives
    // only a one-use ticket. Its access never outlives the local app session.
    @discardableResult
    func openPartner(_ peer: JotWireClient) async -> Bool {
        guard checkAppSession(), canSwitchEvent, !openingPartner, !Task.isCancelled,
              peer.config.appGuest == true, config.sharesGuestSignIn(with: peer.config, account: account),
              let source = group, let token else { return false }
        peer.checkAccess()
        if let companion {
            return companion === peer && peer.account == account && peer.screen != nil
        }
        guard peer.availableForPartner else { return false }
        openingPartner = true
        defer { openingPartner = false }
        let generation = activation
        do {
            let reply = try await call(.appPartner, .object([
                "account": .string(account), "partner": .string(peer.config.storage)
            ]))
            guard checkAppSession(), group === source, generation == activation,
                  case .string(let ticket) = reply["partnerTicket"], WireGrant.valid(ticket),
                  ticket != token, ticket != sessionID, ticket != event,
                  await peer.exchange(ticket, id: account, remember: false) else { return false }
            guard !Task.isCancelled, group === source, generation == activation, checkAppSession(),
                  peer.account == account else {
                peer.close()
                return false
            }
            companion = peer
            peer.issuer = self
            return true
        } catch WireHTTP.Failure.expired {
            if group === source && generation == activation { expire() }
        } catch {
            // An offline companion cannot invalidate a working app sign-in.
        }
        return false
    }

    var canSwitchEvent: Bool {
        !joining && !sending && group?.pendingWrites.isEmpty != false &&
            remote?.busy != true && remote?.retryBody == nil
    }

    // Switching events is separate from the organizer's Work Offline choice.
    // Keep the same group, editor, outbox, expiry timer and retry deadline.
    @discardableResult
    func suspendForEventSwitch() -> Bool {
        guard canSwitchEvent else { return false }
        partnerNotice = nil
        suspended = true
        activation = UUID()
        group?.inputSuspended = true
        remote?.suspendForEventSwitch()
        worker?.cancel()
        worker = nil
        return true
    }

    private func checkAccess() {
        if let sessionID, defaults.string(forKey: service) != sessionID {
            self.sessionID = nil
            close()
            notice = "Saved sign-in ended. Sign in again to resume saved changes."
        } else if let idleDeadline, ContinuousClock.now >= idleDeadline {
            expire()
        }
    }

    // Run synchronously before assigning a cached client to the visible view.
    // The expiry task may still be waiting for the main actor after sleep.
    func prepareForDisplay() {
        checkAccess()
        if suspended {
            suspended = false
            group?.inputSuspended = false
            remote?.resumeAfterEventSwitch()
        }
    }

    func activateEvent() async {
        guard !joining, !Task.isCancelled else { return }
        prepareForDisplay()
        if let group {
            // Keep an existing watch conditional. A return to the event is
            // not permission to refresh its idle deadline with a full read.
            if worker == nil && !paused { startWorker(group) }
        } else {
            await restore()
        }
    }

    // Called only by launch, foreground entry or an explicit retry. Background
    // polling and idle expiry must not turn a saved grant into perpetual access.
    func restore() async {
        guard !suspended else { return }
        if let idleDeadline, ContinuousClock.now >= idleDeadline { expire() }
        guard !joining, group == nil, let id = sessionID, !Task.isCancelled else { return }
        joining = true
        notice = ""
        defer { joining = false }
        do {
            let data = try await vault.read(service: service, id: id)
            try checkCurrent(id)
            guard let grant = WireGrant.decode(data, id: id),
                  config.accounts.contains(where: { $0.id == grant.account && $0.organizer == grant.organizer })
            else { throw WireHTTP.Failure.wrongOwner }
            scope = UUID().uuidString
            try await login(saved: grant)
            try open(offline: false)
        } catch {
            close()
            switch error {
            case WireHTTP.Failure.expired, WireHTTP.Failure.wrongOwner, WireHTTP.Failure.differentEvent:
                forget()
                notice = "Saved sign-in ended. Sign in again to resume saved changes."
            case WireHTTP.Failure.throttled:
                notice = "Too many attempts. Wait a moment and try again."
            case WireHTTP.Failure.unavailable:
                notice = unavailableNotice + " Your drafts are still saved."
            case let error as URLError:
                notice = connectionNotice(error) + " Your drafts are still saved."
            case is CancellationError: break
            default:
                notice = "Couldn’t verify this sign-in. Check your connection and retry. Your drafts are still saved."
            }
        }
    }

    private func checkCurrent(_ id: String) throws {
        try Task.checkCancellation()
        guard sessionID == id, defaults.string(forKey: service) == id else {
            sessionID = nil
            throw CancellationError()
        }
    }

    func forget() {
        guard !suspended, let id = sessionID else { return }
        sessionID = nil
        notice = ""
        removeGrant(id, service: service, endpoint: forgetEndpoint)
    }

    // A move to unified sign-in must never import an older event identity.
    // Retire the old credential separately, preserving the event's draft store.
    func retireEventSignIn() {
        guard config.appLogin == true || config.appGuest == true,
              let id = defaults.string(forKey: eventService), WireGrant.valid(id) else { return }
        removeGrant(id, service: eventService, endpoint: .forget)
    }

    private func removeGrant(_ id: String, service: String, endpoint: WireHTTP.Endpoint) {
        if defaults.string(forKey: service) == id { defaults.removeObject(forKey: service) }
        // The local pointer is already gone even if the phone is locked,
        // offline or immediately terminated. Never remove a newer session.
        Task { [vault, service, api] in
            let bytes = try? await vault.read(service: service, id: id)
            await vault.remove(service: service, id: id)
            if let grant = WireGrant.decode(bytes, id: id) {
                _ = try? await api.call(endpoint, token: grant.resumeToken, body: grant.body)
            }
        }
    }

    private func open(offline: Bool) throws {
        if organizer {
            store = try JotWireStore(directory: folder, account: account, event: event, config: config)
        }
        let fresh = try JotSessionGroup()
        group = fresh
        guard fresh.changeSession(active:true), screen != nil else { throw JotFailure.invalidResponse }
        if organizer, let store {
            try fresh.bindWire(screen: config.screen, resource: resource) { [weak self, weak fresh, weak store] intent in
                guard let self, !self.suspended, let fresh, let store, self.group === fresh, self.store === store,
                      self.organizer, fresh.sessionActive else { return }
                self.record(intent, store: store)
            }
            if !config.requiresPassword { defaults.set(event, forKey: key(account)) }
        }
        paused = offline
        setConnection(offline ? .offline : .connecting, offline ? "Offline" : "Connecting")
        if config.appLogin == true {
            suspended = true
            fresh.inputSuspended = true
            remote?.suspendForEventSwitch()
        } else if !paused { resume() }
    }

    @discardableResult
    private func login(password: String? = nil, remember: Bool = false, saved: WireGrant? = nil,
                       partner: String? = nil, ticket: String? = nil) async throws -> String? {
        let start = ContinuousClock.now
        let reply: JotValue
        if let saved {
            reply = try await api.call(config.appLogin == true ? .appResume : .resume,
                                       token: saved.resumeToken, body: saved.body)
        } else if let ticket {
            reply = try await api.call(.exchange, token: ticket,
                body: .object(["account": .string(account), "remember": .bool(remember)]))
        } else {
            var body = ["account": JotValue.string(account)]
            if config.requiresPassword {
                guard let password else { throw WireHTTP.Failure.expired }
                body["password"] = .string(password)
            }
            if config.appLogin == true {
                body["remember"] = .bool(remember)
                reply = try await api.call(.appLogin, body: .object(body))
            } else {
                reply = try await api.call(.login(remember: remember, partner: partner), body: .object(body))
            }
        }
        guard case .string(let issued) = reply["token"], WireGrant.valid(issued),
              issued != ticket, issued != saved?.resumeToken, reply["resumeToken"] != .string(issued)
        else { throw WireHTTP.Failure.invalid }
        do {
            if config.appLogin == true {
                guard reply["appLogin"] == .int(1), reply.object["partnerTicket"] == nil,
                      saved != nil || remember ||
                        ["resumeToken","sessionId","resumeSeconds"].allSatisfy({ reply.object[$0] == nil })
                else { throw WireHTTP.Failure.invalid }
            }
            if let ticket {
                guard config.appGuest == true || defaults.string(forKey: service) == nil,
                      reply.object["partnerTicket"] == nil,
                      reply["resumeToken"] != .string(ticket),
                      remember || ["resumeToken","sessionId","resumeSeconds"].allSatisfy({ reply.object[$0] == nil })
                else { throw WireHTTP.Failure.invalid }
            }
            try await accept(reply, issued: issued, start: start, remember: remember,
                             saved: saved, exchanging: ticket != nil)
        } catch {
            _ = try? await api.call(.logout, token: issued, body: .object([:]))
            throw error
        }
        guard partner != nil, case .string(let handoff) = reply["partnerTicket"], WireGrant.valid(handoff),
              ["token", "event", "resumeToken", "sessionId"].allSatisfy({ reply[$0] != .string(handoff) })
        else { return nil }
        return handoff
    }

    private func accept(_ reply: JotValue, issued: String, start: ContinuousClock.Instant,
                        remember: Bool, saved: WireGrant?, exchanging: Bool) async throws {
        func identifier(_ value: JotValue) -> String? {
            guard case .string(let id) = value, WireGrant.valid(id) else { return nil }
            return id
        }
        try Task.checkCancellation()
        if let saved { try checkCurrent(saved.sessionId) }
        let expectedEvent = saved?.event ?? event
        guard let identity = identifier(reply["event"]), reply["id"] == .string(saved?.account ?? account),
              reply["organizer"] == .bool(saved?.organizer ?? organizer) else {
            throw WireHTTP.Failure.wrongOwner
        }
        guard expectedEvent.isEmpty || identity == expectedEvent else { throw WireHTTP.Failure.differentEvent }
        if config.requiresPassword {
            guard let absolute = reply["expiresInSeconds"].integer, (1...43200).contains(absolute),
                  let idle = reply["idleSeconds"].integer, (1...min(absolute, 1800)).contains(idle),
                  start.advanced(by: .seconds(idle)) > .now else {
                throw WireHTTP.Failure.invalid
            }
            if let saved {
                guard reply["sessionId"] == .string(saved.sessionId) else { throw WireHTTP.Failure.wrongOwner }
                guard reply.object["resumeToken"] == nil, issued != saved.sessionId, issued != identity,
                      let left = reply["resumeSeconds"].integer, (1...2_592_000).contains(left)
                else { throw WireHTTP.Failure.invalid }
            } else if remember && ["sessionId", "resumeToken", "resumeSeconds"].contains(where: { reply.object[$0] != nil }) {
                // Legacy servers omit the entire extension and keep their short login.
                guard let id = identifier(reply["sessionId"]), let secret = identifier(reply["resumeToken"]),
                      Set([id, secret, issued, identity]).count == 4,
                      let left = reply["resumeSeconds"].integer, (1...2_592_000).contains(left)
                else { throw WireHTTP.Failure.invalid }
                let grant = WireGrant(account: account, event: identity, sessionId: id,
                                      resumeToken: secret, organizer: organizer)
                let revoke = forgetEndpoint
                do {
                    try await vault.save(JSONEncoder().encode(grant), service: service, id: id)
                } catch {
                    Task { [api] in _ = try? await api.call(revoke, token: secret, body: grant.body) }
                    throw WireHTTP.Failure.vault
                }
                // Another window could have signed in while the Keychain was busy.
                guard !Task.isCancelled, start.advanced(by: .seconds(idle)) > .now,
                      !(exchanging || config.appLogin == true) || defaults.string(forKey: service) == nil else {
                    await vault.remove(service: service, id: id)
                    Task { [api] in _ = try? await api.call(revoke, token: secret, body: grant.body) }
                    throw CancellationError()
                }
                defaults.set(id, forKey: service)
                sessionID = id
            }
            sessionDeadline = start.advanced(by: .seconds(absolute))
            idleSeconds = idle
            refreshDeadline(since: start)
        }
        if let saved { account = saved.account }
        token = issued
        event = identity
        if let policy = config.serverViews, reply["serverViews"] == .int(1) {
            let receipts = try viewReceipts(reply["viewReceipts"], policy: policy, issued: issued)
            remote = JotRemoteSession(policy: policy, image: { [weak self] id in
                guard let self, self.token == issued, !self.paused, !self.suspended else { throw CancellationError() }
                let generation = self.activation
                let data = try await self.api.artwork(id, token: issued)
                guard self.activation == generation, self.token == issued, !self.paused else { throw CancellationError() }
                return data
            }, receipts: receipts) { [weak self] query, body, poll, revision in
                guard let self, self.token == issued, !self.paused, !self.suspended else { throw CancellationError() }
                let generation = self.activation
                do {
                    // Initial rendering and automatic refreshes aren't user activity.
                    let navigating = !poll && self.remote?.page != nil
                    let reply = try await self.call(.view(query: query, poll: poll, revision: revision), body)
                    if navigating { self.issuer?.recordActivity(from: self) }
                    return reply
                } catch WireHTTP.Failure.expired {
                    if self.activation == generation && self.token == issued { self.expire() }
                    throw CancellationError()
                }
            }
        }
    }

    // A receipt cannot grant access to a form or authorize a new action.
    // Bind lookups to this exact login and intersect with the bundled policy.
    private func viewReceipts(_ capability: JotValue, policy: JotRemotePage.Policy,
                              issued: String) throws -> JotRemoteSession.Receipts? {
        guard capability["version"] == .int(1) else { return nil }
        let paths = Set(policy.actions.filter { capability["actions"].values.contains(.string($0)) }
            .map { policy.root + "/" + $0 })
        guard !paths.isEmpty else { return nil }
        let board = event
        let scope = try JSONEncoder().encode([service, account, board])
        let name = SHA256.hash(data: scope).map { String(format: "%02x", $0) }.joined()
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        let marker = try JotStorage(file: folder.appending(path: "view-" + name), limit: 48)
        return JotRemoteSession.Receipts(paths: paths, marker: marker) { [weak self] request in
            guard let self, self.token == issued, !self.paused, !self.suspended,
                  self.event == board, WireGrant.valid(request) else { throw CancellationError() }
            let generation = self.activation
            do {
                let match = JotValue.object(["event": .string(board), "request": .string(request)])
                let reply = try await self.call(.viewReceipt, match)
                guard reply["event"] == match["event"], reply["request"] == match["request"],
                      case .bool(let applied) = reply["applied"] else { throw WireHTTP.Failure.invalid }
                return applied
            } catch WireHTTP.Failure.expired {
                if self.activation == generation && self.token == issued { self.expire() }
                throw CancellationError()
            }
        }
    }

    // The issuer may be parked while another event is in use. Report real
    // actions only, with no timer, background retry or wait on the UI.
    private var activityInterval: Duration {
        .milliseconds(min(60_000, idleSeconds * 1_000 / 3))
    }

    private func recordActivity(from peer: JotWireClient) {
        let now = ContinuousClock.now
        guard companion === peer, !peer.suspended, !peer.paused, peer.account == account,
              activity == nil, let nextActivity, now >= nextActivity,
              checkAppSession(), let token, let group else { return }
        self.nextActivity = now.advanced(by: activityInterval)
        let generation = activation, peerGeneration = peer.activation
        let body = JotValue.object(["account": .string(account), "partner": .string(peer.config.storage)])
        activity = Task { [weak self, weak peer, api] in
            defer { if self?.group === group { self?.activity = nil } }
            do {
                _ = try await api.call(.appActivity, token: token, body: body)
                guard let self, let peer, self.group === group, self.token == token,
                      self.activation == generation, self.companion === peer,
                      peer.activation == peerGeneration, self.checkAppSession() else { return }
                self.refreshDeadline(since: now)
            } catch WireHTTP.Failure.expired {
                if self?.group === group, self?.token == token { self?.expire() }
            } catch {
                // No acknowledgement means the old idle deadline still applies.
            }
        }
    }

    // Use monotonic time including sleep. An offline editor cannot outlive
    // either authorization deadline. Expiry keeps the scoped drafts intact.
    private func refreshDeadline(since start: ContinuousClock.Instant) {
        guard let sessionDeadline else { return }
        let deadline = min(sessionDeadline, start.advanced(by: .seconds(idleSeconds)))
        if config.appLogin == true { nextActivity = start.advanced(by: activityInterval) }
        idleDeadline = deadline
        expiry?.cancel()
        expiry = Task { [weak self] in
            do { try await Task.sleep(until: deadline, clock: .continuous) } catch { return }
            guard !Task.isCancelled, let self, self.idleDeadline == deadline else { return }
            self.expire()
        }
    }

    private func expire() {
        close()
        if !canRestore { notice = "Session ended. Sign back in to resume saved changes." }
    }

    // Global sign-out can start at the chooser, in the companion, or after
    // an idle timeout. Check both workspaces before changing either one.
    @discardableResult
    func endAppSession() -> Bool {
        if let issuer { return issuer.endAppSession() }
        guard config.appLogin == true || config.appGuest == true,
              canSwitchEvent, companion?.canSwitchEvent != false else { return false }
        suspended = false
        if group == nil { forget(); close() }
        else { signOut() }
        return true
    }

    func signOut() {
        guard !suspended, !joining, !sending, group != nil else { return }
        forget()
        do {
            try remote?.forgetConfirmation()
            try store?.clear()
            if !config.requiresPassword { defaults.removeObject(forKey:key(account)) }
            close()
        } catch {
            if config.requiresPassword {
                close()
                notice = "Signed out. Couldn’t remove local drafts. Sign back in to retry."
            } else { notice = "Couldn’t clear this device. Check storage and retry sign-out." }
        }
    }

    private func close() {
        activity?.cancel()
        activity = nil
        nextActivity = nil
        if config.appLogin == true || config.appGuest == true {
            suspended = false
            if issuer?.companion === self { issuer?.companion = nil }
            issuer = nil
            companion?.close()
            companion = nil
        }
        rememberUnavailable = false
        partnerNotice = nil
        remote?.retire()
        remote = nil
        worker?.cancel()
        worker = nil
        failures = 0
        retryAfter = nil
        expiry?.cancel()
        expiry = nil
        sessionDeadline = nil
        idleDeadline = nil
        idleSeconds = 0
        if let token {
            Task { [api] in _ = try? await api.call(.logout,token:token,body:.object([:])) }
        }
        group?.changeSession(active:false)
        group = nil
        lastProps = [:]
        lastStatus = nil
        syncIssue = ""
        uncertain = nil
        store = nil
        account = ""
        event = ""
        token = nil
        paused = false
        connection = .offline
        status = "Offline"
        sending = false
        hasWork = false
        notice = ""
    }

    private func record(_ intent: JotWireIntent, store: JotWireStore) {
        do {
            try store.apply(intent, connected: connected)
            if intent != .leave { syncIssue = "" }
        } catch {
            switch intent {
            case .discard: syncIssue = "Couldn’t discard the draft. Check device storage and try again."
            case .draft: syncIssue = "Couldn’t save this draft. Keep the editor open and copy your changes."
            case .enqueue: syncIssue = "Couldn’t schedule this save. Check your previous save and device storage."
            case .leave: break
            }
        }
        publishStatus()
    }

    private func publishStatus() {
        guard let group, let target = group.wireTarget(screen: config.screen, resource: resource) else { return }
        var props = store?.props ?? ["saved":.array([]), "cached":.array([]),
                                     "received":.null, "durable":.bool(false)]
        if connected { props["cached"] = .array([]) }
        hasWork = !(props["saved"]?.values.isEmpty ?? true) || !(store?.changes.isEmpty ?? true)
        // Never pass arbitrary network or filesystem diagnostics to a screen.
        var issue = syncIssue
        if issue.isEmpty && store?.durable == false { issue = "Check device storage. Keep your unsaved edits open." }
        if issue.isEmpty && connection == .error { issue = "Sync interrupted. Retrying automatically." }
        let update = JotWireStatus(status: connection, error: issue, changes: store?.changes ?? [])
        guard update != lastStatus || props != lastProps else { return }
        if group.updateWire(target, status: update, props: props) {
            lastStatus = update
            lastProps = props
        } else { notice = "Couldn’t update the editor." }
    }

    func pause() {
        guard !suspended, !sending, group?.pendingWrites.isEmpty == true else { return }
        paused = true
        worker?.cancel()
        setConnection(.offline, "Offline")
    }

    private func setConnection(_ state: JotWireStatus.State, _ label: String) {
        connection = state
        status = label
        publishStatus()
    }

    func resume() {
        guard !suspended, !sending, let group else { return }
        worker?.cancel()
        paused = false
        notice = ""
        syncIssue = ""
        setConnection(.connecting, "Connecting")
        failures = 0
        retryAfter = nil
        startWorker(group)
    }

    private func startWorker(_ group: JotSessionGroup) {
        worker = Task { [weak self] in
            if let deadline = self?.retryAfter {
                do { try await Task.sleep(until: deadline, clock: .continuous) } catch { return }
            }
            while !Task.isCancelled, let self, !self.suspended, self.group === group {
                do {
                    if self.token == nil { try await self.login() }
                    try await self.cycle(group)
                    guard !Task.isCancelled, self.group === group else { return }
                    failures = 0
                } catch is CancellationError { return }
                catch WireHTTP.Failure.expired {
                    guard !Task.isCancelled, self.group === group else { return }
                    self.expire()
                    return
                } catch WireHTTP.Failure.wrongOwner {
                    guard !Task.isCancelled, self.group === group else { return }
                    self.forget()
                    self.expire()
                    return
                } catch WireHTTP.Failure.differentEvent {
                    guard !Task.isCancelled, self.group === group else { return }
                    self.pause()
                    self.notice = "This server has different data. Your drafts remain here."
                    return
                } catch {
                    guard !Task.isCancelled, self.group === group else { return }
                    self.setConnection(.error, "Offline")
                    failures = min(6, failures + 1)
                }
                // A successful poll has its own cadence. Failed deliveries use
                // the same bounded backoff as the web host.
                let delay: Int
                if failures == 0 { delay = 450 }
                else if let store = self.store { delay = (try? store.retryDelay(failures: failures - 1)) ?? 30000 }
                else { delay = min(15000, 500 * (1 << failures)) } // Guests only poll.
                retryAfter = failures == 0 ? nil : .now.advanced(by: .milliseconds(delay))
                try? await Task.sleep(for:.milliseconds(delay))
            }
        }
    }

    private func call(_ endpoint: WireHTTP.Endpoint, _ body: JotValue? = nil) async throws -> JotValue {
        if suspended {
            guard case .appPartner = endpoint else { throw CancellationError() }
        }
        if config.appGuest == true {
            guard let issuer, issuer.companion === self, issuer.checkAppSession() else { throw CancellationError() }
        }
        let generation = activation
        let start = ContinuousClock.now
        if let idleDeadline, start >= idleDeadline { throw WireHTTP.Failure.expired }
        guard let token else { throw WireHTTP.Failure.expired }
        let reply = try await api.call(endpoint,token:token,body:body)
        // A paused worker may already have received its HTTP response while
        // waiting to resume on the main actor. Retire it before UI or disk I/O.
        try Task.checkCancellation()
        guard self.token == token, activation == generation else { throw CancellationError() }
        if let idleDeadline, ContinuousClock.now >= idleDeadline { throw WireHTTP.Failure.expired }
        // Passive watch traffic never extends authorization, even if there
        // are new changes from another organizer.
        if case .snapshot(after: .some) = endpoint { return reply }
        if case .view(_, true, _) = endpoint { return reply }
        if case .viewReceipt = endpoint { return reply }
        if case .appPartner = endpoint { return reply }
        refreshDeadline(since: start)
        return reply
    }

    private func version(_ reply: JotValue) throws -> Int {
        let value = reply["value"]
        guard value["id"] == .string(account), value["organizer"] == .bool(organizer) else {
            throw WireHTTP.Failure.wrongOwner
        }
        guard let cursor = reply["cursor"].integer, cursor > 0, case .array = value[config.collection]
        else { throw WireHTTP.Failure.invalid }
        for list in config.lists {
            guard case .array = value[list] else { throw WireHTTP.Failure.invalid }
        }
        return cursor
    }

    private func install(_ reply: JotValue, group: JotSessionGroup, watch: JotWatch?) throws {
        let cursor = try version(reply)
        let value = reply["value"]
        if let watch {
            guard group.watch(resource:resource) == watch, let last = group.cursor(resource:resource),
                  cursor >= last, cursor == last || group.update(watch,cursor:cursor,value:value)
            else { throw WireHTTP.Failure.invalid }
        } else {
            guard let read = group.pendingReads.first(where:{ $0.resource == resource }),
                  group.observe(read,scope:scope,layout:config.layout,cursor:cursor,value:value)
            else { throw WireHTTP.Failure.invalid }
        }
        store?.updateProgram(value[config.collection])
    }

    private func cycle(_ group: JotSessionGroup) async throws {
        if let write = group.pendingWrites.first {
            try await foreground(write,group)
            return
        }
        let watch = group.watch(resource:resource)
        if watch == nil && group.pendingReads.isEmpty { _ = screen?.refresh(resource) }
        let cursor = group.cursor(resource:resource)
        let queued = store?.next
        let full = queued != nil || !connected || watch == nil
        let snapshot = try await call(.snapshot(after: full ? nil : cursor))
        guard group.watch(resource:resource) == watch, group.pendingWrites.isEmpty else { return }
        if snapshot != .null { try install(snapshot,group:group,watch:watch) }
        else if full { throw WireHTTP.Failure.invalid }
        if let store, snapshot != .null, let manual = store.pending {
            guard let ticket = group.watch(resource: resource) else { return }
            let request = manual["request"].text
            func current() -> Bool {
                self.group === group && self.store === store && group.watch(resource: resource) == ticket
                    && group.pendingWrites.isEmpty && store.pending == manual
            }
            let receipt = try await call(.receipt,manual)
            guard current() else { return }
            func decision() throws -> JotWireOutbox.Recovery {
                try store.recover(request, receipt: receipt, observed: group.cursor(resource: resource))
            }
            var plan = try decision()
            if case .refresh = plan {
                let latest = try await call(.snapshot(after: nil))
                guard current() else { return }
                try install(latest, group: group, watch: ticket)
                plan = try decision()
            }
            switch plan {
            case .wait: break
            case .refresh: throw WireHTTP.Failure.invalid
            case .done, .refused:
                guard store.finish(request, applied: plan == .done, visible: store.visible) else {
                    throw WireHTTP.Failure.invalid
                }
                if let uncertain, uncertain.request == request {
                    if plan == .done { _ = group.acknowledgeWrite(uncertain.write) }
                    self.uncertain = nil
                }
                if plan == .refused { syncIssue = "A previous save was refused. Review your draft before retrying." }
                else { syncIssue = "" }
            }
        }
        setConnection(.live, "Live")
        guard let queued, let store, let ticket = group.watch(resource:resource) else { return }
        sending = true
        setConnection(.saving, "Syncing")
        defer { if self.group === group { sending = false } }
        try await deliver(queued, snapshot:snapshot, store:store, group:group, watch:ticket)
        guard self.group === group, !Task.isCancelled else { return }
        setConnection(.live, "Live")
    }

    private func deliver(_ item:JotValue, snapshot:JotValue, store:JotWireStore,
                         group:JotSessionGroup, watch:JotWatch) async throws {
        func current() -> Bool {
            !Task.isCancelled && self.group === group && group.watch(resource:resource) == watch
                && group.pendingWrites.isEmpty && store.next == item
        }
        guard current() else { return }
        let body = JotValue.object(["request":item["request"],"command":item["command"]])
        let answer = try await call(.receipt,body)
        guard current() else { return }
        var plan = try store.receipt(item, snapshot:snapshot, answer:answer)
        if plan.send {
            let reply = try await call(.commit,body)
            guard current() else { return }
            plan = try store.commit(plan, reply:reply)
            if plan.done { try install(reply,group:group,watch:watch) }
        }
        if plan.done, let head = plan.cursor, let seen = group.cursor(resource:resource), head > seen {
            let fresh = try await call(.snapshot(after: nil))
            guard current() else { return }
            guard try version(fresh) >= head else { throw WireHTTP.Failure.invalid }
            try install(fresh,group:group,watch:watch)
        }
        guard current(), let cursor = group.cursor(resource:resource) else { return }
        try store.persist(plan, observed:cursor, visible:store.visible)
    }

    private func foreground(_ write:JotWrite, _ group:JotSessionGroup) async throws {
        guard let command = write.arguments.first, write.resource == resource else { throw WireHTTP.Failure.invalid }
        sending = true
        syncIssue = ""
        defer { if self.group === group { sending = false } }
        let body: JotValue
        do {
            body = try store?.stage(command) ?? .object(["request": .string(UUID().uuidString), "command": command])
        } catch {
            syncIssue = "Couldn’t prepare this save. Check your previous save and device storage."
            group.complete(write,with:.error(.object(["code":.string("storage"),"message":.string(syncIssue)])))
            setConnection(.connecting, "Checking")
            return
        }
        setConnection(.saving, "Saving")
        let request = body["request"].text
        do {
            let result = try await call(.commit,body)
            if config.edits.contains(command["kind"].text) {
                try store?.verify(request,reply:result)
            }
            if result["error"] != .null {
                group.complete(write,with:.error(result["error"]))
                store?.finish(request,applied:false,visible:store?.visible)
            } else {
                _ = try version(result)
                guard group.complete(write,with:.value(result["value"])) else { throw WireHTTP.Failure.invalid }
                issuer?.recordActivity(from: self)
                if let store, config.edits.contains(command["kind"].text) {
                    store.leaveEditor()
                    if !store.finish(request, applied: true, visible: nil) {
                        syncIssue = "The server saved your change. Couldn’t clear the local draft yet."
                    }
                }
            }
            setConnection(.connecting, "Checking")
        } catch {
            if !Task.isCancelled, group.complete(write,with:.uncertain), store?.pending?["request"].text == request {
                uncertain = (request, write)
            }
            throw error
        }
    }
}
