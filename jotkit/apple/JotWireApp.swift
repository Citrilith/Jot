import SwiftUI

@main
struct JotWireApp: App {
    var body: some Scene {
        WindowGroup { JotWireRoot().tint(Color(uiColor: .systemTeal)) }
    }
}

// Additional services come only from the signed app bundle. Switching
// before sign-in starts a fresh client and clears account and password fields.
private struct BundledEvent: Decodable {
    let config: JotWireConfiguration
    let navigation: JotNavigation?

    static func catalog() throws -> [Self] {
        let primary = try Self(config: JotWireConfiguration.load(), navigation: JotNavigation.bundled())
        guard let url = Bundle.main.url(forResource: "JotEvents", withExtension: "json") else { return [primary] }
        let extras = try JSONDecoder().decode([Self].self, from: Data(contentsOf: url))
        let all = [primary] + extras
        guard all.count <= 12, Set(all.map { $0.config.storage }).count == all.count else { throw JotFailure.invalidResponse }
        for entry in extras {
            _ = try entry.config.connection()
            guard entry.config.transport == primary.config.transport,
                  entry.config.screen == primary.config.screen,
                  entry.config.resource == primary.config.resource,
                  entry.config.layout == primary.config.layout,
                  entry.config.serverViews != nil else { throw JotFailure.invalidResponse }
        }
        return all
    }
}

private struct JotWireRoot: View {
    private static let lastEventKey = "JotWire.lastEvent"
    @State private var events: [BundledEvent] = []
    @State private var faces: [String:JotTypefaces] = [:]
    @State private var client: JotWireClient?
    @State private var navigation: JotNavigation?
    @State private var failed = false

    private func select(_ event: BundledEvent, remember: Bool) {
        guard client?.screen == nil, client?.joining != true else { return }
        do {
            if client?.config.storage != event.config.storage {
                client = try JotWireClient(config: event.config)
                navigation = event.navigation
            }
            // Only remember a signed catalog key. Each sign-in starts with blank credentials.
            if remember { UserDefaults.standard.set(event.config.storage, forKey: Self.lastEventKey) }
            failed = false
        } catch { failed = true; client = nil }
    }

    var body: some View {
        Group {
            if let client {
                if let screen = client.screen {
                    JotWireWorkspace(client: client, screen: screen, navigation: navigation)
                        .environment(\.jotTypefaces, faces[client.config.storage] ?? JotTypefaces())
                        .id(ObjectIdentifier(screen))
                } else {
                    JotWireProfiles(client: client, events: events, faces: faces) { event in
                        select(event, remember: true)
                    }.id(client.config.storage)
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
                let catalog = try BundledEvent.catalog()
                events = catalog
                faces = Dictionary(uniqueKeysWithValues: catalog.map {
                    ($0.config.storage, JotTypefaces($0.config.typefaces))
                })
                let preferred = UserDefaults.standard.string(forKey: Self.lastEventKey)
                let initial = catalog.first { $0.config.storage == preferred } ?? catalog[0]
                select(initial, remember: false)
            } catch { failed = true }
        }
    }
}

private struct EventChooser: View {
    let events: [BundledEvent]
    let faces: [String:JotTypefaces]
    @ScaledMetric(relativeTo: .body) private var scale: CGFloat = 1
    let selected: String
    let choose: (BundledEvent) -> Void
    @Environment(\.dynamicTypeSize) private var textSize

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            Text("Choose event").font(.title.bold()).accessibilityAddTraits(.isHeader)
            LazyVGrid(columns: Array(repeating: GridItem(.flexible(), spacing: 12),
                                     count: textSize >= .xxLarge ? 1 : 2), spacing: 12) {
                ForEach(events, id: \.config.storage) { event in
                    card(event)
                }
            }
        }
    }

    private func card(_ event: BundledEvent) -> some View {
        let config = event.config
        let active = config.storage == selected
        let mint = Color(red: 0.52, green: 0.97, blue: 0.82)
        let forest = Color(red: 0.04, green: 0.26, blue: 0.23)
        let shape = RoundedRectangle(cornerRadius: 18, style: .continuous)
        return Button {
            choose(event)
        } label: {
            VStack(alignment: .leading, spacing: 12) {
                HStack {
                    Image(systemName: config.symbol).font(.title2)
                    Spacer(minLength: 4)
                    Image(systemName: active ? "checkmark.circle.fill" : "circle").font(.title3)
                }
                .foregroundStyle(active ? mint : Color.secondary)
                Text(verbatim: config.title)
                    .font(faces[config.storage]?.font("brand", size: 17 * scale, weight: .bold) ?? .headline)
                    .foregroundStyle(active ? Color.white : Color.primary)
                    .fixedSize(horizontal: false, vertical: true)
            }
            .padding(14)
            .background((active ? forest : Color(uiColor: .secondarySystemBackground)).gradient, in: shape)
            .overlay { shape.strokeBorder(active ? mint.opacity(0.65) : Color.secondary.opacity(0.25)) }
            .contentShape(shape)
        }
        .buttonStyle(.plain)
        .accessibilityIdentifier("event." + config.storage)
        .accessibilityLabel(Text(verbatim: config.title))
        .accessibilityAddTraits(active ? .isSelected : [])
    }
}

private struct JotWireProfiles: View {
    let client: JotWireClient
    let events: [BundledEvent]
    let faces: [String:JotTypefaces]
    @ScaledMetric(relativeTo: .body) private var scale: CGFloat = 1
    let choose: (BundledEvent) -> Void
    @State private var selected: JotWireConfiguration.Account?
    @State private var password = ""
    @FocusState private var typing: Bool
    @Environment(\.colorScheme) private var scheme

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
                if events.count > 1 {
                    EventChooser(events: events, faces: faces, selected: config.storage, choose: choose)
                    if selected == nil {
                        VStack(alignment: .leading, spacing: 6) {
                            Label(config.subtitle, systemImage: "calendar").font(.caption.bold()).foregroundStyle(.secondary)
                            Text(config.headline).font(faces[config.storage]?.font("brand", size: 22 * scale, weight: .bold) ?? .title2.bold())
                            Text(config.detail).font(faces[config.storage]?.font("body", size: 16 * scale, weight: .regular) ?? .callout).foregroundStyle(.secondary)
                        }
                        Divider()
                    }
                } else {
                    Label(config.title, systemImage: config.symbol).font(.title.bold())
                    VStack(alignment: .leading, spacing: 12) {
                        Text(config.subtitle).tracking(1.1).font(.caption.bold()).foregroundStyle(.orange)
                        Text(config.headline).font(.system(size: 44, weight: .medium, design: .serif))
                        Text(config.detail).font(.callout)
                    }.padding(24).frame(maxWidth: .infinity, alignment: .leading)
                        .foregroundStyle(.white).background(Color(red: 0.08, green: 0.23, blue: 0.19), in: .rect(cornerRadius: 22))
                }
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
        .tint(events.count > 1
            ? (scheme == .dark ? Color.mint : Color(red: 0.02, green: 0.35, blue: 0.30))
            : Color(uiColor: .systemTeal))
    }

    @ViewBuilder
    private func profile(_ account: JotWireConfiguration.Account) -> some View {
        Button {
            if client.config.requiresPassword { selected = account }
            else { Task { await client.join(account.id) } }
        } label: {
            HStack(spacing: 14) {
                Image(systemName: account.organizer ? "person.badge.key" : "person").frame(width: 30)
                Text(account.name).font(faces[client.config.storage]?.font("control", size: 17 * scale, weight: .semibold) ?? .headline)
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
    @State private var editingOffline = false

    // A signed-in workspace has one root. Keep its navigation, release pin
    // and field state mounted while the organizer works on local drafts.
    private var needsEditor: Bool { client.paused || client.hasWork }
    private var canFinish: Bool { !needsEditor && client.connected && !client.sending }
    var body: some View {
        if let remote = client.remote {
            let editing = editingOffline || needsEditor
            JotRemoteWorkspace(session: remote, navigation: navigation, account: client.name, editingOffline: editing,
                               workOffline: client.organizer && !client.sending ? {
                if client.screen === screen { client.pause() }
            } : nil, signOut: {
                if client.screen === screen { client.signOut() }
            })
            .sheet(isPresented: Binding(get: { editing }, set: { value in
                if value || canFinish { editingOffline = value }
            })) {
                VStack(spacing: 0) {
                    HStack {
                        Label("Offline editor", systemImage: "externaldrive").font(.headline)
                        Spacer()
                        Button("Done") { editingOffline = false }.disabled(!canFinish)
                    }.padding()
                    Divider()
                    bundled
                }
                .onAppear { editingOffline = true }
                .interactiveDismissDisabled(!canFinish)
            }
        } else {
            bundled
        }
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
