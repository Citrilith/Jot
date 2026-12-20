import SwiftUI

@main
struct GroupCheck: App {
    var body: some Scene { WindowGroup { Host() } }
}

@MainActor @Observable
private final class LocalService {
    var account = "s"
    var name = "Sam"
    var plan = ""
    var profiles = 0
    var lists = 0
    var writes = 0
    private var held: CheckedContinuation<Void, Never>?
    var isHolding: Bool { held != nil }
    func release() { held?.resume(); held = nil }

    func load(_ request: JotRead) async throws -> JotReply {
        switch request.method {
        case "app/api.getCurrentUser":
            profiles += 1
            return .value(.object(["id": .string(account), "name": .string(name)]))
        case "app/api.notifications", "app/api.activity":
            lists += 1
            return .value(.array([]))
        default: throw JotFailure.unavailable
        }
    }

    func write(_ request: JotWrite) async throws -> JotWriteReply {
        guard request.method == "app/api.updateUser", let field = request.arguments.first else {
            throw JotFailure.unavailable
        }
        let submitted = field["name"].text
        let mode = plan
        plan = ""
        let owner = account
        writes += 1
        if mode == "reject" {
            return .error(.object(["code":.string("taken"),"message":.string("Name taken")]))
        }
        let confirmed = submitted + " L."
        name = confirmed
        if mode == "lost" { throw JotFailure.unavailable }
        if mode == "hold" { await withCheckedContinuation { held = $0 } }
        return .value(.object(["id":.string(owner),"name":.string(confirmed)]))
    }
}

private struct Host: View {
    @State private var service = LocalService()
    @State private var session: JotSessionGroup?
    @State private var page = "home"
    var body: some View {
        VStack {
            if let session {
                HStack {
                    Button("Reject") { service.plan = "reject" }
                    Button("Lose") { service.plan = "lost" }
                    if service.isHolding {
                        Button("Release") { service.release() }
                    } else {
                        Button("Hold") { service.plan = "hold" }
                    }
                    Button("Switch") {
                        service.account = "b"
                        service.name = "Bea"
                        session.changeSession(active: true)
                    }
                }
                .buttonStyle(.bordered).controlSize(.small)
                Text("Reads \(service.profiles) · Lists \(service.lists) · Saves \(service.writes)")
                Picker("Page", selection: $page) {
                    Text("Home").tag("home")
                    Text("Profile").tag("profile")
                    Text("Settings").tag("settings")
                }.pickerStyle(.segmented).padding(.horizontal)
                if let current = session[page] {
                    JotScreen(session: current).id(page)
                }
            }
        }
        .task {
            if session == nil {
                session = try? JotSessionGroup(load: service.load, write: service.write)
                session?.changeSession(active: true)
            }
        }
    }
}
