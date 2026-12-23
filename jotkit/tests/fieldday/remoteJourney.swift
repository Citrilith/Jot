// Test target only. Pair with remotePeer.cjs on a disposable HTTPS event.
// This file is never linked into a generated app by the CLI.
import Foundation
#if os(iOS)
import UIKit
#endif

@MainActor
enum RemoteJourney {
    private enum Step: Error {
        case fixture, authentication, initialProgram, editor, queued, delivery, reply, lostUpdate
    }

    private static func run(_ id: UUID) async throws {
        let env = ProcessInfo.processInfo.environment
        let config = try JotWireConfiguration.load()
        guard config.requiresPassword, config.origin == env["FIELDDAY_TEST_ORIGIN"],
              let event = env["FIELDDAY_TEST_EVENT"], event.count == 48,
              let password = env["FIELDDAY_TEST_PASSWORD"], !password.isEmpty else { throw Step.fixture }
        let root = FileManager.default.temporaryDirectory.appending(path: id.uuidString)
        try FileManager.default.createDirectory(at: root, withIntermediateDirectories: false)
        defer { try? FileManager.default.removeItem(at: root) }
        let client = try JotWireClient(config: config, directory: root)
        await client.join("studio", password: password)
        defer { client.signOut() }
        guard let screen = client.screen, client.account == "studio", client.organizer,
              client.event == event else { throw Step.authentication }
        func part(_ name: String) -> JotNode? { screen.root.first { $0.attrs["part"].text == name } }
        func press(_ name: String) throws {
            guard let button = part(name), screen.press(button) else { throw Step.editor }
        }
        func field(_ name: String) throws -> JotNode {
            guard let node = screen.root.first({ $0.attrs["name"].text == name && $0.field != nil })
            else { throw Step.editor }
            return node
        }
        func wait(_ step: Step, for condition: () -> Bool) async throws {
            let end = ContinuousClock.now + .seconds(14)
            while !condition() {
                guard ContinuousClock.now < end else { throw step }
                try await Task.sleep(for: .milliseconds(75))
            }
        }
        var cursor: Int { client.group?.cursor(resource: config.resource) ?? -1 }
        try await wait(.initialProgram) { client.connected && cursor > 0 && part("organize") != nil }
        let start = cursor
        let tag = id.uuidString.prefix(8)
        let venue = "Grove \(tag)", title = "River walk \(tag)"
        try press("organize")
        try press("editSession")
        client.pause()
        guard client.paused, !client.connected, part("offline") != nil,
              screen.edit(try field("venue").id, value: .string(venue), fromTextField: true),
              client.hasWork, part("queued") == nil else { throw Step.editor }
        try press("saveOffline")
        guard part("queued") != nil, cursor == start, try field("venue").disabled else { throw Step.queued }
        client.resume()
        try await wait(.delivery) {
            client.connected && !client.hasWork && cursor > start && part("applied") != nil
        }
        try press("done")
        try await wait(.reply) { cursor == start + 2 }
        try press("editSession")
        guard try field("title").attrs["value"] == .string(title),
              try field("venue").attrs["value"] == .string(venue),
              part("conflict") == nil, part("syncError") == nil else { throw Step.lostUpdate }
    }

    private static func result(_ id: UUID) async -> String {
        do { try await run(id); return "PASS Apple offline save, web reply, both fields preserved" }
        catch let error as Step { return "FAIL \(error)" }
        catch { return "FAIL runtime" }
    }

    #if os(iOS)
    static func start() {
        guard let id = UUID(uuidString: ProcessInfo.processInfo.environment["FIELDDAY_TEST_ID"] ?? "") else { return }
        let task = UIApplication.shared.beginBackgroundTask(withName: "JotWire integration")
        Task {
            defer { UIApplication.shared.endBackgroundTask(task) }
            let status = await result(id)
            let file = URL.documentsDirectory.appending(path: id.uuidString + ".txt")
            try status.write(to: file, atomically: true, encoding: .utf8)
        }
    }
    #else
    static func main() async {
        guard let id = UUID(uuidString: ProcessInfo.processInfo.environment["FIELDDAY_TEST_ID"] ?? "") else { exit(2) }
        let status = await result(id)
        print(status)
        if !status.hasPrefix("PASS") { exit(1) }
    }
    #endif
}

#if os(macOS)
@main private enum Driver {
    static func main() async { await RemoteJourney.main() }
}
#endif
