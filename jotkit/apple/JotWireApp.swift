import SwiftUI

@main
struct JotWireApp: App {
    var body: some Scene {
        WindowGroup { JotWireRoot().tint(Color(uiColor: .systemTeal)) }
    }
}

private struct JotWireRoot: View {
    @State private var client: JotWireClient?
    @State private var navigation: JotNavigation?
    @State private var failed = false

    var body: some View {
        Group {
            if let client {
                if let screen = client.screen {
                    JotWireWorkspace(client: client, screen: screen, navigation: navigation)
                        .id(ObjectIdentifier(screen))
                } else {
                    JotWireProfiles(client: client)
                }
            } else if failed {
                ContentUnavailableView("Couldn’t open this app", systemImage: "exclamationmark.triangle",
                    description: Text("Check the bundled JotWire and navigation settings."))
            } else {
                ProgressView()
            }
        }
        .task {
            guard client == nil else { return }
            do {
                navigation = try JotNavigation.bundled()
                client = try JotWireClient(config: JotWireConfiguration.load())
            } catch { failed = true }
        }
    }
}

private struct JotWireProfiles: View {
    let client: JotWireClient
    @State private var selected: JotWireConfiguration.Account?
    @State private var password = ""
    @FocusState private var typing: Bool

    private func signIn() {
        guard let selected, !client.joining, !password.isEmpty else { return }
        let submitted = password
        password = ""
        typing = false
        Task { await client.join(selected.id, password: submitted) }
    }

    var body: some View {
        let config = client.config
        ScrollView {
            VStack(alignment: .leading, spacing: 18) {
                Label(config.title, systemImage: config.symbol).font(.title.bold())
                VStack(alignment: .leading, spacing: 12) {
                    Text(config.subtitle).tracking(1.1).font(.caption.bold()).foregroundStyle(.orange)
                    Text(config.headline).font(.system(size: 44, weight: .medium, design: .serif))
                    Text(config.detail).font(.callout)
                }.padding(24).frame(maxWidth: .infinity, alignment: .leading)
                    .foregroundStyle(.white).background(Color(red: 0.08, green: 0.23, blue: 0.19), in: .rect(cornerRadius: 22))
                Text(selected?.name ?? (config.requiresPassword ? "Choose your profile" : "Choose your role"))
                    .font(.title2.bold())
                if !client.notice.isEmpty { Text(client.notice).foregroundStyle(.red) }
                if selected != nil {
                    SecureField("Password", text: $password)
                        .textContentType(.password).focused($typing)
                        .accessibilityLabel("Password")
                        .submitLabel(.go).onSubmit(signIn)
                        .padding(16).background(.quaternary, in: .rect(cornerRadius: 16))
                    Button(action: signIn) {
                        Text(client.joining ? "Signing in…" : "Sign in").frame(maxWidth: .infinity)
                    }.buttonStyle(.borderedProminent).controlSize(.large).disabled(password.isEmpty)
                    Button("Choose another profile") { password = ""; selected = nil }
                } else {
                    ForEach(config.accounts, id: \.id) { account in
                        profile(account)
                    }
                }
                if let origin = config.origin {
                    Label { Text(verbatim: origin) } icon: { Image(systemName: "lock") }
                        .font(.footnote).foregroundStyle(.secondary)
                } else {
                    Text("Local demo · Use sample details only. Anyone on this device can choose a profile.")
                        .font(.footnote).foregroundStyle(.secondary)
                }
            }.disabled(client.joining).padding(22)
        }
    }

    @ViewBuilder
    private func profile(_ account: JotWireConfiguration.Account) -> some View {
        Button {
            if client.config.requiresPassword { selected = account }
            else { Task { await client.join(account.id) } }
        } label: {
            HStack(spacing: 14) {
                Image(systemName: account.organizer ? "person.badge.key" : "person").frame(width: 30)
                Text(account.name).font(.headline)
                Spacer()
                Text(account.label).font(.footnote)
                Image(systemName: "chevron.right").font(.caption)
            }.padding(16).background(.quaternary, in: .rect(cornerRadius: 16))
        }
        .accessibilityLabel(Text(verbatim: "\(account.name), \(account.label)"))
        if account.organizer && client.savedEvent(account.id) != nil {
            Button("Open offline · " + account.name) {
                Task { await client.join(account.id, offline: true) }
            }.font(.subheadline.bold())
        }
    }
}

private struct JotWireWorkspace: View {
    let client: JotWireClient
    let screen: JotSession
    let navigation: JotNavigation?
    @State private var confirmRemoval = false
    @State private var builtIn = false

    var body: some View {
        Group {
            if let remote = client.remote, !builtIn, !client.paused, !client.hasWork {
                JotRemoteWorkspace(session: remote, fallback: {
                    remote.dirty = false
                    builtIn = true
                }, signOut: {
                    if client.screen === screen { client.signOut() }
                })
            } else {
                bundled
            }
        }
        .onAppear { if client.hasWork || client.paused { builtIn = true } }
    }

    private var bundled: some View {
        VStack(spacing: 0) {
            Group {
                if let navigation {
                    JotNavigationHost(session: screen, navigation: navigation) {
                        Section(client.name) { signOut }
                    }
                } else {
                    signOut
                    JotScreen(session: screen)
                }
            }
            .environment(\.jotDecorations, JotDecorations(symbols: client.config.symbols))
            .confirmationDialog("Remove unsynced edits and drafts from this device?", isPresented: $confirmRemoval) {
                Button("Sign out and remove drafts", role: .destructive) {
                    if client.screen === screen { client.signOut() }
                }
            }
            if !client.notice.isEmpty {
                Text(client.notice).font(.callout).foregroundStyle(.orange).padding(8)
            }
            HStack(spacing: 12) {
                if let session = client.remote, !client.paused, !client.hasWork {
                    Button("Live view", systemImage: "globe") {
                        builtIn = false
                        if session.page != nil { Task { await session.load() } }
                    }.labelStyle(.iconOnly).disabled(client.sending)
                }
                Label(client.name, systemImage: "person.crop.circle").font(.subheadline.bold())
                Spacer(minLength: 1)
                HStack(spacing: 5) {
                    Circle().fill(client.connected ? Color.green : .orange).frame(width: 7, height: 7)
                    Text(client.status).font(.caption)
                }
                if client.organizer || !client.connected {
                    Button(client.connected ? "Work offline" : "Reconnect") {
                        guard client.screen === screen else { return }
                        if client.connected { client.pause() } else { client.resume() }
                    }
                    .buttonStyle(.bordered).controlSize(.small)
                    .disabled(client.sending || client.status == "Connecting" || client.status == "Checking")
                }
            }
            .padding(.horizontal).padding(.vertical, 8)
            .background(.bar)
        }
    }

    private var signOut: some View {
        Button("Sign out", systemImage: "rectangle.portrait.and.arrow.right", role: .destructive) {
            guard client.screen === screen else { return }
            if client.hasWork { confirmRemoval = true }
            else { client.signOut() }
        }.disabled(client.sending)
    }
}
