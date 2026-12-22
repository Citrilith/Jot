import SwiftUI

/// Host chrome stays reachable even when the service is unavailable.
/// The bundled JotScript app continues to own the existing offline queue.
struct JotRemoteWorkspace: View {
    let session: JotRemoteSession
    let fallback: () -> Void
    let signOut: () -> Void
    @Environment(\.scenePhase) private var phase
    @Environment(\.colorScheme) private var scheme
    @Environment(\.accessibilityVoiceOverEnabled) private var voiceOver
    @Environment(\.dynamicTypeSize) private var textSize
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

    private func install(_ offer: JotRemoteSession.Update) {
        let discard = session.dirty
        leaving { Task { await session.applyUpdate(offer, discard: discard) } }
    }

    private func toast(_ offer: JotRemoteSession.Update) -> some View {
        let stack = textSize.isAccessibilitySize
            ? AnyLayout(VStackLayout(alignment: .leading, spacing: 0))
            : AnyLayout(HStackLayout(spacing: 12))
        return stack {
            Label("Update available", systemImage: "arrow.down.circle")
                .font(.subheadline.weight(.medium)).fixedSize(horizontal: false, vertical: true)
            HStack(spacing: 2) {
                Button("Update") { install(offer) }
                    .font(.subheadline.bold()).padding(.horizontal, 8).frame(minHeight: 44)
                    .foregroundStyle(Color.mint)
                Button { session.dismiss(offer) } label: {
                    Image(systemName: "xmark").font(.footnote.bold())
                        .frame(width: 44, height: 44).contentShape(Rectangle())
                }.accessibilityLabel("Dismiss update")
            }
        }
        .buttonStyle(.plain).foregroundStyle(.white)
        .padding(.leading, 16).padding(.trailing, 4).padding(.vertical, 4)
        .background(Color(red: 0.11, green: 0.12, blue: 0.17), in: .rect(cornerRadius: 18))
        .shadow(color: .black.opacity(0.17), radius: 9, y: 4)
        .padding(.horizontal, 12).padding(.bottom, 10)
        .disabled(session.busy)
        .task(id: offer) {
            guard !voiceOver else { return }
            do { try await Task.sleep(for: .seconds(10)) } catch { return }
            session.dismiss(offer)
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
                .overlay(alignment: .bottom) {
                    if phase == .active, let offer = session.toast { toast(offer) }
                }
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
                    if let offer = session.update {
                        Button("Update", systemImage: "arrow.down.circle") { install(offer) }
                            .disabled(session.retryBody != nil)
                    }
                    Button("Use built-in app", systemImage: "iphone") { leaving(fallback) }
                    Button("Sign out", systemImage: "rectangle.portrait.and.arrow.right", role: .destructive) {
                        leaving(signOut)
                    }
                } label: {
                    Label("Live view", systemImage: "ellipsis.circle").labelStyle(.iconOnly)
                        .overlay(alignment: .topTrailing) {
                            if session.update != nil {
                                Circle().fill(.tint).frame(width: 7, height: 7).offset(x: 3, y: -2)
                            }
                        }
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
