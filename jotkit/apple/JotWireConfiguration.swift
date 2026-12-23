import Foundation
import Network
import Security

/// Public settings supplied at build time. No server response can change
/// the origin, trust anchors or authentication mode.
struct JotWireConfiguration: Decodable, Sendable {
    struct Account: Decodable, Sendable {
        let id, name, label: String
        let organizer: Bool
    }

    struct Field: Decodable, Sendable {
        let values: [JotValue]?
        let maxLength: Int?
    }

    let transport, title, subtitle, headline, detail, symbol: String
    let screen, resource, layout, storage, collection, portVariable: String
    let port: UInt16
    let origin, caCertificate: String?
    let lists, edits: [String]
    let symbols: [String: String]
    let accounts: [Account]
    let fields: [String: Field]
    struct ServerViews: Decodable, Sendable {
        enum Updates: String, Decodable, Sendable { case automatic, notify }
        let root: String
        let actions, inputs: [String]
        let updates: Updates?
        struct TabBar: Decodable, Sendable {
            let part: String
            let icons: [String:String]
            let shortcuts: [String:String]?
            var sectionParts: Set<String>?
        }
        var tabBar: TabBar?
        var selectionParts: Set<String>?
    }
    let serverViews: ServerViews?
    var appearance: String?
    var typefaces: [String:String]?
    var signInPartner: String?
    // An opt-in pair with a single app identity. Only the issuer can own
    // a saved sign-in. The companion obtains temporary guest access.
    var appLogin: Bool?
    var appGuest: Bool?

    // Only a reciprocal pair in the signed catalog can exchange a ticket.
    // Sharing a hostname, password verifier or display name is insufficient.
    func sharesGuestSignIn(with peer: Self, account: String) -> Bool {
        guard signInPartner == peer.storage, peer.signInPartner == storage, storage != peer.storage,
              requiresPassword, peer.requiresPassword, caCertificate == peer.caCertificate,
              let local = try? connection().origin, let remote = try? peer.connection().origin,
              local.host() == remote.host(), (local.port ?? 443) != (remote.port ?? 443) else { return false }
        return [self, peer].allSatisfy { service in
            (1...64).contains(service.storage.utf8.count) &&
            service.storage.utf8.allSatisfy { (97...122).contains($0) || (48...57).contains($0) || $0 == 45 } &&
            service.accounts.contains { $0.id == account && !$0.organizer }
        }
    }

    static func load() throws -> Self {
        #if os(macOS)
        let url = ProcessInfo.processInfo.environment["JOT_WIRE_CONFIG"].map { URL(fileURLWithPath: $0) }
        #else
        let url = Bundle.main.url(forResource: "JotWire", withExtension: "json")
        #endif
        guard let url else { throw JotFailure.invalidResponse }
        let config = try JSONDecoder().decode(Self.self, from: Data(contentsOf: url))
        _ = try config.connection()
        return config
    }

    var requiresPassword: Bool { transport == "https-v1" }

    struct Connection {
        let origin: URL
        let authority: Data?
    }

    func connection() throws -> Connection {
        guard !accounts.isEmpty, Set(accounts.map { $0.id.lowercased() }).count == accounts.count
        else { throw JotFailure.invalidResponse }
        if transport == "loopback-demo-v1" {
            let localPort = ProcessInfo.processInfo.environment[portVariable].flatMap(UInt16.init) ?? port
            guard origin == nil, caCertificate == nil, port != 0, localPort != 0,
                  let url = URL(string: "http://127.0.0.1:\(localPort)") else { throw JotFailure.invalidResponse }
            return Connection(origin: url, authority: nil)
        }
        // Require the literal canonical origin. URL parsing alone accepts
        // escaped authority separators, omitted hosts and alternate IP spellings.
        guard requiresPassword, let origin, let url = URL(string: origin, encodingInvalidCharacters: false),
              let host = url.host(), validHost(host), (1...65535).contains(url.port ?? 443),
              origin == "https://" + (host.contains(":") ? "[\(host)]" : host) + (url.port.map { ":\($0)" } ?? "")
        else { throw JotFailure.invalidResponse }
        guard let caCertificate else { return Connection(origin: url, authority: nil) }
        guard caCertificate.utf8.count <= 65536,
              let bytes = Data(base64Encoded: caCertificate),
              let certificate = SecCertificateCreateWithData(nil, bytes as CFData),
              SecCertificateCopyData(certificate) as Data == bytes
        else { throw JotFailure.invalidResponse }
        return Connection(origin: url, authority: bytes)
    }

    private func validHost(_ host: String) -> Bool {
        if let address = IPv4Address(host) {
            return address.rawValue.map { String($0) }.joined(separator: ".") == host
        }
        if host.contains(":") {
            return !host.contains("%") && IPv6Address(host)?.debugDescription == host
        }
        let labels = host.split(separator: ".", omittingEmptySubsequences: false)
        guard host.utf8.count <= 253, let last = labels.last,
              !last.utf8.allSatisfy({ (48...57).contains($0) }),
              !(last.hasPrefix("0x") && last.dropFirst(2).allSatisfy(\.isHexDigit)) else { return false }
        return labels.allSatisfy { part in
            (1...63).contains(part.utf8.count) && !part.hasPrefix("-") && !part.hasSuffix("-") &&
                part.utf8.allSatisfy { (97...122).contains($0) || (48...57).contains($0) || $0 == 45 }
        }
    }
}
