import Foundation

/// Run by nativeTLS.py against a temporary, loopback-only HTTPS service.
/// Unlike nativeClient.swift, this uses the platform's real TLS transport.
@main @MainActor
private enum NativeTLS {
    private enum Failure: Error { case fixture, login, snapshot }

    static func main() async throws {
        let config = try JotWireConfiguration.load()
        guard CommandLine.arguments.count == 2, config.requiresPassword,
              try config.connection().origin.host() == "127.0.0.1" else { throw Failure.fixture }
        let root = FileManager.default.temporaryDirectory.appending(path: UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: root) }
        let client = try JotWireClient(config: config, directory: root)
        await client.join("desk", password: "local transport fixture")

        if CommandLine.arguments[1] == "snapshot" {
            guard client.group != nil else { throw Failure.login }
            let end = ContinuousClock.now + .seconds(5)
            while client.status != "Offline" {
                guard !client.connected, ContinuousClock.now < end else { throw Failure.snapshot }
                try await Task.sleep(for: .milliseconds(20))
            }
            // Stop before the automatic retry so the server sees one attempt.
            client.pause()
            guard client.paused, client.group != nil else { throw Failure.snapshot }
        } else {
            guard client.group == nil, client.account.isEmpty, !client.notice.isEmpty else { throw Failure.login }
        }
    }
}
