import SwiftUI

/// Host chrome stays reachable even when the service is unavailable.
/// The bundled JotScript app continues to own the existing offline queue.
struct JotRemoteWorkspace: View {
    let session: JotRemoteSession
    let fallback: () -> Void
    let signOut: () -> Void
    @Environment(\.scenePhase) private var phase
    @Environment(\.colorScheme) private var scheme
    @State private var pending: (() -> Void)?

    private func leaving(_ action: @escaping () -> Void) {
        if session.dirty { pending = action } else { action() }
    }

    private func navigate(_ path: String) {
        leaving { Task { await session.load(path) } }
    }

    private func submit(_ path: String, _ id: Int, _ version: Int, _ fields: [String:String]) {
        if path == session.policy.root + "/logout" {
            leaving(signOut)
        } else {
            Task { await session.submit(path: path, id: id, version: version, fields: fields) }
        }
    }

    var body: some View {
        VStack(spacing: 0) {
            if let page = session.page {
                let epoch = session.epoch
                JotRemoteView(page: page, navigate: { path in
                    if epoch == session.epoch { navigate(path) }
                }, submit: { path, id, version, fields in
                    if epoch == session.epoch { submit(path, id, version, fields) }
                }, dirty: { value in
                    if epoch == session.epoch { session.dirty = value }
                })
                .id(epoch)
                .disabled(session.busy || session.retryBody != nil)
            } else if session.issue.isEmpty {
                ProgressView("Opening live view…").frame(maxWidth: .infinity, maxHeight: .infinity)
            } else {
                ContentUnavailableView("Live view unavailable", systemImage: "wifi.exclamationmark")
            }
            if !session.issue.isEmpty {
                HStack {
                    Text(session.issue).font(.footnote)
                    Button("Retry") {
                        if session.retryBody != nil { Task { await session.retry() } }
                        else { leaving { Task { await session.load() } } }
                    }.disabled(session.busy)
                }.padding(.horizontal).padding(.vertical, 6)
            }
            HStack(spacing: 20) {
                Button("Back", systemImage: "chevron.left") {
                    leaving { Task { await session.back() } }
                }.disabled(session.history.isEmpty || session.retryBody != nil)
                Spacer()
                if session.busy { ProgressView() }
                Button("Reload", systemImage: "arrow.clockwise") {
                    leaving { Task { await session.load() } }
                }.labelStyle(.iconOnly).disabled(session.retryBody != nil)
                Menu {
                    Button("Use built-in app", systemImage: "iphone") { leaving(fallback) }
                    Button("Sign out", systemImage: "rectangle.portrait.and.arrow.right", role: .destructive) {
                        leaving(signOut)
                    }
                } label: {
                    Label("Live view", systemImage: "ellipsis.circle").labelStyle(.iconOnly)
                }
            }
            .frame(minHeight: 46).padding(.horizontal).background(.bar)
            .environment(\.colorScheme, session.page.flatMap { RemoteStyle($0.styles["page"]).scheme } ?? scheme)
            .disabled(session.busy)
        }
        .confirmationDialog("Discard unsaved changes?", isPresented: Binding(
            get: { pending != nil }, set: { if !$0 { pending = nil } })) {
            Button("Discard changes", role: .destructive) { pending?() }
            Button("Keep editing", role: .cancel) { pending = nil }
        }
        .task(id: phase) {
            guard phase == .active else { return }
            if session.page == nil { await session.load() }
            while !Task.isCancelled {
                do { try await Task.sleep(for: .seconds(3)) } catch { return }
                await session.load(poll: true)
            }
        }
    }
}
