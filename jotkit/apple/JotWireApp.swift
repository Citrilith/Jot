import SwiftUI

@main
struct JotWireApp: App {
    var body: some Scene {
        WindowGroup { JotWireRoot().tint(Color(uiColor: .systemTeal)) }
    }
}

// Additional services come only from the signed app bundle. The unique
// storage key identifies one client per event within this window.
struct BundledEvent: Decodable {
    let config: JotWireConfiguration
    let navigation: JotNavigation?

    static func catalog() throws -> [Self] {
        let primary = try Self(config: JotWireConfiguration.load(), navigation: JotNavigation.bundled())
        let extras = try Bundle.main.url(forResource: "JotEvents", withExtension: "json").map {
            try JSONDecoder().decode([Self].self, from: Data(contentsOf: $0))
        } ?? []
        let all = [primary] + extras
        guard all.count <= 12, Set(all.map { $0.config.storage }).count == all.count else { throw JotFailure.invalidResponse }
        if all.contains(where: { $0.config.appLogin == true || $0.config.appGuest == true }) {
            guard primary.config.appLogin == true, primary.config.appGuest != true,
                  extras.count == 1, let peer = extras.first?.config,
                  peer.appGuest == true, peer.appLogin != true,
                  peer.accounts.allSatisfy({ primary.config.sharesGuestSignIn(with: peer, account: $0.id) })
            else { throw JotFailure.invalidResponse }
        }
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
    @Environment(\.scenePhase) private var phase
    @State private var events: [BundledEvent] = []
    @State private var faces: [String:JotTypefaces] = [:]
    @State private var clients: [String:JotWireClient] = [:]
    @State private var client: JotWireClient?
    @State private var navigation: JotNavigation?
    @State private var failed = false
    @State private var switchFailed = false

    private func select(_ event: BundledEvent, from source: JotWireClient? = nil) {
        let key = event.config.storage
        guard client === source, source?.config.storage != key, source?.canSwitchEvent != false else { return }
        do {
            // Resolve the destination before suspending a working event.
            let next = try clients[key] ?? JotWireClient(config: event.config)
            guard source?.suspendForEventSwitch() != false else { return }
            next.prepareForDisplay()
            clients[key] = next
            if let peer = next.config.signInPartner, clients[peer] == nil,
               let partner = events.first(where: { $0.config.storage == peer && $0.config.signInPartner == key }) {
                clients[peer] = try? JotWireClient(config: partner.config)
            }
            navigation = event.navigation
            client = next
            // Only remember a signed catalog key. Sign-ins are scoped separately.
            if source != nil { UserDefaults.standard.set(key, forKey: Self.lastEventKey) }
            failed = false
        } catch {
            if client == nil { failed = true }
            else { switchFailed = true }
        }
    }

    var body: some View {
        Group {
            if let client {
                if client.config.appLogin == true, let key = client.config.signInPartner, let peer = clients[key] {
                    JotWireLobby(issuer: client, peer: peer, catalog: events, faces: faces)
                } else if let screen = client.screen {
                    JotWireWorkspace(client: client, screen: screen, navigation: navigation, events: events) { event in
                        if client.screen === screen { select(event, from: client) }
                    }
                        .safeAreaInset(edge: .bottom, spacing: 0) {
                            if let message = client.partnerNotice {
                                SignInNotice(message: message).id(message)
                            }
                            if client.rememberUnavailable {
                                SignInNotice(message: "This server can’t save your sign-in. You’ll need to sign in again next time.")
                            }
                        }
                        .environment(\.jotTypefaces, faces[client.config.storage] ?? JotTypefaces())
                        .id(ObjectIdentifier(screen))
                } else {
                    JotWireProfiles(client: client, partner: client.config.signInPartner.flatMap { clients[$0] },
                                    events: events, faces: faces) { event in
                        if client.screen == nil { select(event, from: client) }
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
                if catalog[0].config.appLogin == true {
                    let issuer = try JotWireClient(config: catalog[0].config)
                    let peer = try JotWireClient(config: catalog[1].config)
                    clients = [issuer.config.storage: issuer, peer.config.storage: peer]
                    client = issuer
                    return
                }
                let preferred = UserDefaults.standard.string(forKey: Self.lastEventKey)
                let initial = catalog.first { $0.config.storage == preferred } ?? catalog[0]
                select(initial)
            } catch { failed = true }
        }
        .onChange(of: phase == .active ? client.map(ObjectIdentifier.init) : nil, initial: true) { _, active in
            guard let active, let client, client.config.appLogin != true, ObjectIdentifier(client) == active else { return }
            Task {
                guard self.client === client else { return }
                await client.activateEvent()
            }
        }
        .alert("Couldn’t switch events", isPresented: $switchFailed) {
            Button("OK") {}
        } message: {
            Text("Your current event is still open. Check the app’s event settings.")
        }
    }
}

struct SignInNotice: View {
    let message: String
    @State private var dismissed = false

    var body: some View {
        if !dismissed {
            HStack {
                Text(message)
                    .font(.footnote)
                Spacer()
                Button("Dismiss", systemImage: "xmark") { dismissed = true }
                    .labelStyle(.iconOnly).frame(minWidth: 44, minHeight: 44)
            }
            .padding(.horizontal).padding(.vertical, 6).background(.bar)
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
    let partner: JotWireClient?
    let events: [BundledEvent]
    let faces: [String:JotTypefaces]
    @ScaledMetric(relativeTo: .body) private var scale: CGFloat = 1
    let choose: (BundledEvent) -> Void
    @State private var selected: JotWireConfiguration.Account?
    private enum Entry { case username, password }
    @State private var username = ""
    @State private var password = ""
    @State private var remember = true
    @State private var shareSignIn = true
    @FocusState private var entry: Entry?
    @Environment(\.colorScheme) private var scheme

    private var themed: Bool { client.config.appearance == "lagoon" }
    @Environment(\.accessibilityReduceTransparency) private var solid

    private func welcome(_ config: JotWireConfiguration) -> some View {
        let shape = RoundedRectangle(cornerRadius: 26, style: .continuous)
        return VStack(alignment: .leading, spacing: 10) {
            Label(config.subtitle, systemImage: "calendar")
                .font(.caption.monospaced().bold()).foregroundStyle(Color.mint)
            Text(config.headline)
                .font(faces[config.storage]?.font("brand", size: 36 * scale, weight: .bold) ?? .largeTitle.bold())
                .accessibilityAddTraits(.isHeader)
            Text(config.detail)
                .font(faces[config.storage]?.font("body", size: 16 * scale, weight: .regular) ?? .callout)
                .lineSpacing(3).foregroundStyle(.white.opacity(0.9))
                .fixedSize(horizontal: false, vertical: true)
        }
        .padding(22).frame(maxWidth: .infinity, alignment: .leading)
        .background {
            ZStack(alignment: .topTrailing) {
                shape.fill(Color(red: 0.05, green: 0.25, blue: 0.24))
                if !solid {
                    RadialGradient(colors: [.mint.opacity(0.38), .clear], center: .topTrailing, startRadius: 0, endRadius: 210)
                    Image(systemName: config.symbol).resizable().scaledToFit()
                        .frame(width: 125, height: 92).rotationEffect(.degrees(-18))
                        .offset(x: 24, y: -8).foregroundStyle(.white.opacity(0.08))
                        .accessibilityHidden(true)
                }
            }.clipShape(shape)
        }
        .overlay { shape.strokeBorder(.mint.opacity(0.32), lineWidth: 1) }
    }

    // Keep the selected account authoritative, including after a credential
    // provider fills both fields. Do not send credentials for another profile.
    private var matchesProfile: Bool {
        guard let selected else { return false }
        return username.trimmingCharacters(in: .whitespacesAndNewlines).lowercased() == selected.id.lowercased()
    }

    private func signIn() {
        guard let selected, matchesProfile, !client.joining, !password.isEmpty else { return }
        let submitted = password
        password = ""
        entry = nil
        let peer = shareSignIn ? partner : nil
        Task { [remember] in
            await client.join(selected.id, password: submitted, remember: remember, partner: peer)
        }
    }

    var body: some View {
        let config = client.config
        ScrollView {
            VStack(alignment: .leading, spacing: 18) {
                if events.count > 1 {
                    EventChooser(events: events, faces: faces, selected: config.storage, choose: choose)
                    if themed && selected == nil {
                        welcome(config)
                    } else if selected == nil {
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
                if !client.canRestore {
                    Text(selected?.name ?? (config.requiresPassword ? "Choose your profile" : "Choose your role"))
                        .font(.title2.bold())
                }
                if !client.notice.isEmpty { Text(client.notice).foregroundStyle(.red) }
                if client.canRestore {
                    if client.joining {
                        ProgressView("Checking saved sign-in…")
                    } else {
                        Button {
                            Task { await client.restore() }
                        } label: {
                            Text(client.notice.isEmpty ? "Continue" : "Retry").frame(maxWidth: .infinity)
                        }.buttonStyle(.borderedProminent).controlSize(.large)
                            .accessibilityIdentifier("jot.login.resume")
                        Button("Forget saved sign-in", role: .destructive) { client.forget() }
                    }
                } else if let account = selected {
                    // Keep both native credential fields together for iOS AutoFill.
                    VStack(alignment: .leading, spacing: 0) {
                        HStack(spacing: 12) {
                            Image(systemName: "person").frame(width: 22).accessibilityHidden(true)
                            TextField("Username", text: $username)
                                .textContentType(.username).textInputAutocapitalization(.never)
                                .autocorrectionDisabled().focused($entry, equals: .username)
                                .accessibilityLabel("Username").accessibilityIdentifier("jot.login.username")
                                .submitLabel(.next).onSubmit { entry = .password }
                        }.frame(minHeight: 56)
                        Divider()
                        HStack(spacing: 12) {
                            Image(systemName: "key").frame(width: 22).accessibilityHidden(true)
                            SecureField("Password", text: $password)
                                .textContentType(.password).focused($entry, equals: .password)
                                .accessibilityLabel("Password").accessibilityIdentifier("jot.login.password")
                                .submitLabel(.go).onSubmit(signIn)
                        }.frame(minHeight: 56)
                    }
                    .textFieldStyle(.plain).padding(.horizontal, 16)
                    .background(.quaternary, in: .rect(cornerRadius: 18))
                    .overlay { RoundedRectangle(cornerRadius: 18).strokeBorder(.secondary.opacity(0.28)) }
                    .task(id: account.id) {
                        await Task.yield()
                        if !Task.isCancelled { entry = .password }
                    }
                    if !matchesProfile {
                        Label("Use \(account.id) for this profile or choose a different profile.",
                              systemImage: "person.crop.circle.badge.exclamationmark")
                            .font(.footnote).foregroundStyle(.orange)
                    }
                    Toggle("Keep me signed in for 30 days", isOn: $remember)
                        .accessibilityIdentifier("jot.login.remember")
                    if let partner, client.canShareSignIn(account.id, with: partner) {
                        Toggle("Sign in to both events", isOn: $shareSignIn)
                            .accessibilityIdentifier("jot.login.shared")
                            .accessibilityHint("Also sign in to \(partner.config.title) with this guest account.")
                    }
                    Button(action: signIn) {
                        Text(client.joining ? "Signing in…" : "Sign in").frame(maxWidth: .infinity)
                    }.buttonStyle(.borderedProminent).controlSize(.large)
                        .disabled(!matchesProfile || password.isEmpty)
                    Button("Choose another profile") {
                        entry = nil
                        password = ""
                        username = ""
                        selected = nil
                    }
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
            ? (themed || scheme == .dark ? Color.mint : Color(red: 0.02, green: 0.35, blue: 0.30))
            : Color(uiColor: .systemTeal))
        .background {
            if themed {
                ZStack {
                    Color(red: 0.025, green: 0.10, blue: 0.12)
                    if !solid {
                        RadialGradient(colors: [.mint.opacity(0.18), .clear], center: .topLeading, startRadius: 0, endRadius: 510)
                        RadialGradient(colors: [.teal.opacity(0.15), .clear], center: .bottomTrailing, startRadius: 0, endRadius: 400)
                    }
                }.ignoresSafeArea()
            }
        }
        .environment(\.colorScheme, themed ? .dark : scheme)
    }

    @ViewBuilder
    private func profile(_ account: JotWireConfiguration.Account) -> some View {
        Button {
            if client.config.requiresPassword {
                username = account.id
                password = ""
                selected = account
            }
            else { Task { await client.join(account.id) } }
        } label: {
            HStack(spacing: 14) {
                if themed {
                    Text(String(account.name.prefix(1))).font(.headline.bold())
                        .frame(width: 36, height: 36)
                        .foregroundStyle(Color(red: 0.03, green: 0.16, blue: 0.16))
                        .background(LinearGradient(colors: [.mint, .yellow.opacity(0.85)], startPoint: .topLeading, endPoint: .bottomTrailing), in: Circle())
                } else {
                    Image(systemName: account.organizer ? "person.badge.key" : "person").frame(width: 30)
                }
                Text(account.name).font(faces[client.config.storage]?.font("control", size: 17 * scale, weight: .semibold) ?? .headline)
                Spacer()
                Text(account.label).font(.footnote)
                Image(systemName: "chevron.right").font(.caption)
            }.padding(16)
                .background(.quaternary, in: .rect(cornerRadius: 19))
                .overlay { if themed { RoundedRectangle(cornerRadius: 19).strokeBorder(.mint.opacity(0.22)) } }
        }
        .accessibilityLabel(Text(verbatim: "\(account.name), \(account.label)"))
        if account.organizer && client.savedEvent(account.id) != nil {
            Button("Open offline · " + account.name) {
                Task { await client.join(account.id, offline: true) }
            }.font(.subheadline.bold())
        }
    }
}

struct JotWireWorkspace: View {
    let client: JotWireClient
    let screen: JotSession
    let navigation: JotNavigation?
    let events: [BundledEvent]
    var appSignOut: (() -> Void)? = nil
    let choose: (BundledEvent) -> Void
    @State private var confirmRemoval = false
    @State private var editingOffline = false

    // A signed-in workspace has one root. Keep its navigation, release pin
    // and field state mounted while the organizer works on local drafts.
    private var needsEditor: Bool { client.paused || client.hasWork }
    private var canFinish: Bool { !needsEditor && client.connected && !client.sending }
    private func endSession() {
        guard client.screen === screen else { return }
        if let appSignOut { appSignOut() }
        else { client.signOut() }
    }
    var body: some View {
        if let remote = client.remote {
            let editing = editingOffline || needsEditor
            JotRemoteWorkspace(session: remote, navigation: navigation, account: client.name, editingOffline: editing,
                               workOffline: client.organizer && !client.sending ? {
                if client.screen === screen { client.pause() }
            } : nil, signOut: endSession, eventMenu: { eventMenu })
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

    @ViewBuilder private var eventMenu: some View {
        if events.count > 1 {
            Section("Switch event") {
                ForEach(events, id: \.config.storage) { event in
                    let current = event.config.storage == client.config.storage
                    Button {
                        choose(event)
                    } label: {
                        Label(event.config.title, systemImage: current ? "checkmark" : event.config.symbol)
                    }
                    .accessibilityIdentifier("switch." + event.config.storage)
                    .disabled(current || !client.canSwitchEvent || confirmRemoval)
                }
            }
        }
    }

    private var bundled: some View {
        VStack(spacing: 0) {
            Group {
                if let navigation {
                    JotNavigationHost(session: screen, navigation: navigation) {
                        eventMenu
                        Section(client.name) { signOut }
                    }
                } else {
                    if events.count > 1 {
                        Menu("Switch event", systemImage: "calendar") { eventMenu }
                    }
                    signOut
                    JotScreen(session: screen)
                }
            }
            .environment(\.jotDecorations, JotDecorations(symbols: client.config.symbols))
            .confirmationDialog("Remove unsynced edits and drafts from this device?", isPresented: $confirmRemoval) {
                Button("Sign out and remove drafts", role: .destructive) {
                    endSession()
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
            else { endSession() }
        }.disabled(client.sending)
    }
}
