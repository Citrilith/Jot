// Command-line peer for examples/fieldday/live/tests/recovery.cjs.
// Each invocation is a fresh app process. Only the test event directory survives.
import Foundation

private actor NoVault: JotWireVault {
    func read(service: String, id: String) throws -> Data? { preconditionFailure("Unexpected vault read") }
    func save(_ data: Data, service: String, id: String) throws { preconditionFailure("Unexpected vault save") }
    func remove(service: String, id: String) { preconditionFailure("Unexpected vault removal") }
}

@main @MainActor
private enum NativeRecovery {
    enum Failure: Error { case setup, login, initial, lostReply, interrupted, expired, confirmation, update, tickets }

    static func main() async {
        do { try await run() }
        catch { print("FAIL native recovery", error); exit(1) }
    }

    static func run() async throws {
        let env = ProcessInfo.processInfo.environment
        let config = try JotWireConfiguration.load()
        let suite = "JotRecovery-" + UUID().uuidString
        guard config.transport == "loopback-demo-v1", config.storage == "fieldday",
              config.serverViews?.updates == .notify, env[config.portVariable] != nil,
              let path = env["FIELDDAY_TEST_ROOT"], let defaults = UserDefaults(suiteName: suite)
        else { throw Failure.setup }
        defer { defaults.removePersistentDomain(forName: suite) }
        let client = try JotWireClient(config: config, directory: URL(fileURLWithPath: path),
                                       defaults: defaults, vault: NoVault())
        await client.join("mira")
        guard client.account == "mira", let session = client.remote else { throw Failure.login }
        await session.load()
        guard let initial = session.page?.revision, session.issue.isEmpty else { throw Failure.initial }
        if !CommandLine.arguments.contains("--reopen") {
            await session.submit(path: "/desk/book", id: 1, version: 0,
                                 fields: ["name":"Guest", "email":"reader@example.test"])
            guard session.retryBody != nil, !session.issue.isEmpty else { throw Failure.lostReply }
            // The driver either kills this process or resumes it after eight releases.
            FileHandle.standardOutput.write(Data("DROPPED\n".utf8))
            guard readLine() == "retry" else { throw Failure.interrupted }
            await session.retry()
            guard session.update == .required, session.page?.revision == initial,
                  session.confirmation == .applied else { throw Failure.expired }
            await session.applyUpdate(.required)
            guard let revision = session.page?.revision, revision != initial else { throw Failure.update }
        }
        guard session.confirmation == .applied, session.retryBody == nil,
              session.issue.isEmpty, session.update == nil else { throw Failure.confirmation }
        await session.load("/desk?page=tickets")
        guard session.issue.isEmpty, let page = session.page, page.path == "/desk?page=tickets",
              JotNode(page.document, revision: session.epoch).remoteText.contains("reader@example.test")
        else { throw Failure.tickets }
        print("CONFIRMED")
    }
}
