import Foundation

/// Public, build-time settings for the loopback demo adapter. No secrets
/// or server-supplied URLs are read from the manifest.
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
    let lists, edits: [String]
    let symbols: [String: String]
    let accounts: [Account]
    let fields: [String: Field]

    static func load() throws -> Self {
        #if os(macOS)
        let url = ProcessInfo.processInfo.environment["JOT_WIRE_CONFIG"].map { URL(fileURLWithPath: $0) }
        #else
        let url = Bundle.main.url(forResource: "JotWire", withExtension: "json")
        #endif
        guard let url else { throw JotFailure.invalidResponse }
        let config = try JSONDecoder().decode(Self.self, from: Data(contentsOf: url))
        guard config.transport == "loopback-demo-v1", config.port != 0,
              !config.accounts.isEmpty, Set(config.accounts.map(\.id)).count == config.accounts.count
        else { throw JotFailure.invalidResponse }
        return config
    }
}
