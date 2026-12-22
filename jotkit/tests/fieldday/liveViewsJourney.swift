// Test target only. Exercise a real app session on a disposable HTTPS event.
// Never add this source or test credentials to the generated shipping target.
import Foundation
#if os(iOS)
import SwiftUI
import UIKit
#endif

@MainActor
enum LiveViewsJourney {
    private enum Step: Error {
        case fixture, login, fetch, heading, layout, program, roster, editor, action, update, restore
    }

    private static func run(_ id: UUID) async throws -> String {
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
        guard client.account == "studio", client.organizer, client.event == event, let session = client.remote
        else { throw Step.login }

        func current(_ step: Step) throws -> JotNode {
            guard session.issue.isEmpty, let page = session.page, client.remote === session else { throw step }
            return JotNode(page.document, revision: session.epoch)
        }
        func display(_ expected: String, _ step: Step) throws -> String {
            guard let page = session.page, session.issue.isEmpty else { throw Step.fetch }
            guard try current(step).first({ $0.tag == "heading" && $0.remoteText == expected }) != nil
            else { throw Step.heading }
            #if os(iOS)
            // Exercise the actual SwiftUI view without taking the foreground.
            let host = UIHostingController(rootView: JotRemoteView(page: page, navigate: { _ in },
                submit: { _, _, _, _ in }, dirty: { _ in }))
            let frame = CGRect(x: 0, y: 0, width: 390, height: 844)
            host.view.frame = frame
            host.view.setNeedsLayout()
            host.view.layoutIfNeeded()
            // SwiftUI can flatten several elements into a single drawing layer.
            // Exercise the layout pass without assuming a UIKit view per node.
            let size = host.sizeThatFits(in: frame.size)
            guard size.height > 0, size.width > 0, size.height.isFinite, size.width.isFinite,
                  size.width <= frame.width + 1 else { throw Step.layout }
            #endif
            return page.revision
        }
        func poll(until revision: String, equal: Bool, step: Step) async throws {
            let end = ContinuousClock.now + .seconds(7)
            let currentRevision = session.page?.revision
            repeat {
                try await Task.sleep(for: .milliseconds(300))
                await session.load(poll: true)
                guard session.page?.revision == currentRevision else { throw step }
                if let offer = session.toast { await session.applyUpdate(offer) }
                if session.issue.isEmpty, (session.page?.revision == revision) == equal { return }
            } while ContinuousClock.now < end
            throw step
        }
        func guestAction(_ op: String) async throws {
            let roster = try current(.roster)
            guard let guest = roster.first({ $0.attrs["part"].text == "guest" && $0.remoteText.contains("Riley Park") }),
                  let form = guest.first({ $0.tag == "form" }),
                  form.raw["on"]["submit"]["args"].values.count == 3 else { throw Step.roster }
            let args = form.raw["on"]["submit"]["args"].values
            guard args[0].text == "/desk/" + op, let ticket = args[1].integer, let version = args[2].integer
            else { throw Step.action }
            await session.submit(path: args[0].text, id: ticket, version: version, fields: [:])
            guard session.issue.isEmpty else { throw Step.action }
        }
        await session.load()
        let day = try display("Common Ground", .program)
        let first = try current(.program)
        guard let manage = first.first({ $0.tag == "link" && $0.remoteText.contains("Manage") }),
              manage.attrs["url"].text == "/desk?page=organizer&id=1" else { throw Step.program }
        let rosterPath = manage.attrs["url"].text
        await session.load(rosterPath)
        await session.load("/desk?page=edit&id=1")
        let editor = try current(.editor)
        guard let form = editor.first({ $0.attrs["part"].text == "editor" }),
              JotRemoteDrafts().values(in: form)["title"] == "Riverfront photo walk" else { throw Step.editor }
        await session.back()
        try await guestAction("checkin")
        await session.load("/desk")
        try await poll(until: day, equal: false, step: .update)
        let night = try display("After Hours", .update)
        let changed = try current(.update)
        guard let next = changed.first({ $0.tag == "link" && $0.remoteText.contains("Manage") }),
              next.attrs["url"].text != rosterPath, day != night else { throw Step.update }
        await session.load(rosterPath)
        try await guestAction("undo")
        await session.load("/desk")
        try await poll(until: day, equal: true, step: .restore)
        guard try display("Common Ground", .restore) == day else { throw Step.restore }
        return "PASS \(day.prefix(12)) → \(night.prefix(12)) → \(day.prefix(12)) in one session, check-in and undo"
    }

    static func result(_ id: UUID) async -> String {
        do { return try await run(id) }
        catch let error as Step { return "FAIL \(error)" }
        catch { return "FAIL runtime" }
    }

    #if os(iOS)
    static func start() {
        guard let id = UUID(uuidString: ProcessInfo.processInfo.environment["FIELDDAY_TEST_ID"] ?? "") else { return }
        let task = UIApplication.shared.beginBackgroundTask(withName: "Fieldday live views")
        Task {
            defer { UIApplication.shared.endBackgroundTask(task) }
            let status = await result(id)
            let file = URL.documentsDirectory.appending(path: id.uuidString + ".txt")
            try status.write(to: file, atomically: true, encoding: .utf8)
        }
    }
    #endif
}
#if os(macOS)
@main private enum Runner {
    static func main() async {
        let status = await LiveViewsJourney.result(UUID())
        print(status)
        if !status.hasPrefix("PASS") { exit(1) }
    }
}
#endif
