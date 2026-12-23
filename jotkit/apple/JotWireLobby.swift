import SwiftUI

/// One identity per window. Only an authenticated screen from the primary
/// service can mount the chooser. Event selection never routes to a login.
struct JotWireLobby: View {
    let issuer: JotWireClient
    let peer: JotWireClient
    let catalog: [BundledEvent]
    let faces: [String:JotTypefaces]
    @Environment(\.scenePhase) private var phase

    var body: some View {
        Group {
            if let identity = issuer.screen {
                EventHub(issuer: issuer, peer: peer, identity: identity, catalog: catalog, faces: faces)
                    .id(ObjectIdentifier(identity))
            } else {
                AppSignIn(client: issuer)
            }
        }
        .task(id: phase == .active) {
            guard phase == .active else { return }
            issuer.retireEventSignIn()
            peer.retireEventSignIn()
            if !issuer.checkAppSession() && issuer.canRestore { await issuer.restore() }
        }
    }
}

private struct EventHub: View {
    let issuer: JotWireClient
    let peer: JotWireClient
    let identity: JotSession
    let catalog: [BundledEvent]
    let faces: [String:JotTypefaces]
    @Environment(\.colorScheme) private var scheme
    @State private var current: JotWireClient?
    @State private var opening: String?
    @State private var message: String?
    @State private var confirmDiscard = false

    private var events: [BundledEvent] {
        catalog.filter { event in
            event.config.storage == issuer.config.storage ||
                issuer.config.sharesGuestSignIn(with: event.config, account: issuer.account)
        }
    }

    private func choose(_ event: BundledEvent, from source: JotWireClient?) {
        let key = event.config.storage
        guard opening == nil, current === source, source?.canSwitchEvent != false,
              issuer.screen === identity, issuer.checkAppSession(),
              events.contains(where: { $0.config.storage == key }) else { return }
        let target = key == issuer.config.storage ? issuer : peer
        guard source !== target else { return }
        opening = key
        message = nil
        Task {
            defer { opening = nil }
            // Keep the current workspace mounted until the other service has
            // authorized the same person. Failed opens leave its inputs intact.
            if target === peer, !(await issuer.openPartner(peer)) {
                message = "Couldn’t open \(event.config.title). Try again or choose another event."
                return
            }
            guard issuer.screen === identity, issuer.checkAppSession(), current === source,
                  target.screen != nil, target.account == issuer.account else { return }
            target.prepareForDisplay()
            guard target.screen != nil else { return }
            guard source?.suspendForEventSwitch() != false else {
                target.suspendForEventSwitch()
                message = "Finish the pending change before switching events."
                return
            }
            current = target
            await target.activateEvent()
        }
    }

    private func signOut() {
        guard issuer.screen === identity, opening == nil else { return }
        if !issuer.endAppSession() {
            message = "Finish the pending change before signing out."
        }
    }

    private func requestSignOut() {
        // The visible editor handles its own confirmation. Include parked
        // edits from a different event in the app-wide sign-out decision.
        if [issuer, peer].contains(where: { (other: JotWireClient) in
            other !== current && (other.remote?.dirty == true || other.hasWork)
        }) {
            confirmDiscard = true
        } else { signOut() }
    }

    var body: some View {
        Group {
            if let client = current, let screen = client.screen {
                JotWireWorkspace(client: client, screen: screen,
                    navigation: events.first { $0.config.storage == client.config.storage }?.navigation,
                    events: events, appSignOut: requestSignOut) { event in
                        if client.screen === screen { choose(event, from: client) }
                    }
                    .environment(\.jotTypefaces, faces[client.config.storage] ?? JotTypefaces())
                    .id(ObjectIdentifier(screen))
                    .disabled(opening != nil)
                    .overlay { if opening != nil { ProgressView().padding().background(.regularMaterial, in: Circle()) } }
                    .safeAreaInset(edge: .bottom) {
                        if let message { SignInNotice(message: message).id(message) }
                    }
            } else {
                ScrollView {
                    VStack(alignment: .leading, spacing: 20) {
                        HStack {
                            Label(issuer.name, systemImage: "person.crop.circle.fill").font(.headline)
                            Spacer()
                            Button("Sign out", action: requestSignOut).frame(minHeight: 44)
                                .tint(scheme == .dark ? .mint : Color(red: 0.02, green: 0.35, blue: 0.30))
                        }
                        Text("Choose event").font(.largeTitle.bold()).accessibilityAddTraits(.isHeader)
                        if let message {
                            Label(message, systemImage: "exclamationmark.circle")
                                .font(.callout).fixedSize(horizontal: false, vertical: true)
                        }
                        ForEach(events, id: \.config.storage) { event in
                            let key = event.config.storage
                            Button { choose(event, from: nil) } label: {
                                EventCover(config: event.config, faces: faces[key] ?? JotTypefaces(),
                                           opening: key == opening)
                            }
                            .buttonStyle(.plain)
                            .accessibilityIdentifier("event." + key)
                            .accessibilityLabel(Text(verbatim: event.config.title))
                            .accessibilityHint(Text(verbatim: event.config.subtitle))
                        }
                    }
                    .frame(maxWidth: 520).padding(22)
                }
                .frame(maxWidth: .infinity)
                .background(Color(uiColor: .systemGroupedBackground))
                .disabled(opening != nil)
            }
        }
        .safeAreaInset(edge: .bottom) {
            if issuer.rememberUnavailable { SignInNotice(message: "Sign in again next time. This sign-in couldn’t be saved.") }
        }
        .alert("Discard unsaved changes?", isPresented: $confirmDiscard) {
            Button("Discard changes and sign out", role: .destructive, action: signOut)
            Button("Cancel", role: .cancel) {}
        } message: {
            Text("Signing out closes all events and removes unsaved edits.")
        }
        .onChange(of: current?.screen.map(ObjectIdentifier.init)) { old, new in
            if old != nil && new == nil { current = nil; message = "Session ended. Choose an event to reconnect." }
        }
    }
}

private struct AppSignIn: View {
    let client: JotWireClient
    @State private var username = ""
    @State private var password = ""
    @State private var remember = true
    @State private var unknownUser = false
    private enum Entry { case username, password }
    @FocusState private var focus: Entry?
    @Environment(\.colorScheme) private var scheme

    private var login: String { username.trimmingCharacters(in: .whitespacesAndNewlines).lowercased() }
    private var ready: Bool { !login.isEmpty && !password.isEmpty && !client.joining }
    private var accent: Color { scheme == .dark ? .mint : Color(red: 0.02, green: 0.35, blue: 0.30) }

    private func submit() {
        guard ready else { return }
        let secret = password
        password = ""
        focus = nil
        guard let id = client.config.accounts.first(where: { $0.id.lowercased() == login })?.id else {
            unknownUser = true
            return
        }
        unknownUser = false
        Task { [remember] in await client.join(id, password: secret, remember: remember) }
    }

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 20) {
                Label(client.config.title, systemImage: client.config.symbol)
                    .font(.title2.bold()).foregroundStyle(accent)
                    .padding(.top, 24)
                VStack(alignment: .leading, spacing: 8) {
                    Text("Welcome back").font(.largeTitle.bold()).accessibilityAddTraits(.isHeader)
                    Text("Sign in to see your events.").foregroundStyle(.secondary)
                }
                if unknownUser || !client.notice.isEmpty {
                    Text(unknownUser ? "Sign-in failed. Check your username and password." : client.notice)
                        .font(.callout).foregroundStyle(.red)
                }
                if client.canRestore {
                    if client.joining { ProgressView("Checking saved sign-in…") }
                    else {
                        Button(client.notice.isEmpty ? "Continue" : "Retry") {
                            Task { await client.restore() }
                        }.buttonStyle(.borderedProminent).controlSize(.large)
                        Button("Forget saved sign-in", role: .destructive) { client.forget() }
                    }
                } else {
                    VStack(spacing: 0) {
                        HStack(spacing: 12) {
                            Image(systemName: "person").frame(width: 22).accessibilityHidden(true)
                            TextField("Username", text: $username)
                                .textContentType(.username).textInputAutocapitalization(.never)
                                .autocorrectionDisabled().focused($focus, equals: .username)
                                .accessibilityLabel("Username").accessibilityIdentifier("jot.login.username")
                                .submitLabel(.next).onSubmit { focus = .password }
                        }.frame(minHeight: 56)
                        Divider()
                        HStack(spacing: 12) {
                            Image(systemName: "key").frame(width: 22).accessibilityHidden(true)
                            SecureField("Password", text: $password)
                                .textContentType(.password).focused($focus, equals: .password)
                                .accessibilityLabel("Password").accessibilityIdentifier("jot.login.password")
                                .submitLabel(.go).onSubmit(submit)
                        }.frame(minHeight: 56)
                    }
                    .textFieldStyle(.plain).padding(.horizontal, 16)
                    .background(Color(uiColor: .secondarySystemGroupedBackground), in: .rect(cornerRadius: 18))
                    .overlay { RoundedRectangle(cornerRadius: 18).strokeBorder(.secondary.opacity(0.2)) }
                    Toggle("Keep me signed in for 30 days", isOn: $remember)
                        .accessibilityIdentifier("jot.login.remember")
                    Button(action: submit) {
                        Text(client.joining ? "Signing in…" : "Sign in").fontWeight(.semibold)
                            .frame(maxWidth: .infinity, minHeight: 26)
                    }
                    .buttonStyle(.borderedProminent).controlSize(.large)
                    .foregroundStyle(ready ? (scheme == .dark ? Color.black : Color.white) : Color.secondary)
                    .disabled(!ready)
                }
            }
            .frame(maxWidth: 480).padding(24)
            .disabled(client.joining)
        }
        .frame(maxWidth: .infinity)
        .scrollDismissesKeyboard(.interactively)
        .background(Color(uiColor: .systemGroupedBackground))
        .tint(accent)
    }
}

private struct EventCover: View {
    let config: JotWireConfiguration
    let faces: JotTypefaces
    let opening: Bool
    @ScaledMetric(relativeTo: .title) private var titleSize: CGFloat = 30

    var body: some View {
        VStack(alignment: .leading, spacing: 7) {
            HStack {
                Image(systemName: config.symbol).font(.title2)
                Spacer()
                if opening { ProgressView().tint(.white) }
                else { Image(systemName: "arrow.up.right").font(.headline) }
            }
            .frame(minHeight: 30).padding(.bottom, 30)
            Text(verbatim: config.title)
                .font(faces.font("brand", size: titleSize, weight: .bold) ?? .title.bold())
            if config.headline != config.title { Text(verbatim: config.headline).font(.headline) }
            Text(verbatim: config.subtitle).font(.caption.bold()).tracking(0.6)
        }
        .multilineTextAlignment(.leading).padding(22)
        .foregroundStyle(Color.white)
        .background { Horizon(night: config.appearance == "lagoon") }
        .clipShape(.rect(cornerRadius: 25))
        .contentShape(.rect(cornerRadius: 25))
    }
}

/// The illustration scales with the card and has no network dependencies.
private struct Horizon: View {
    let night: Bool

    var body: some View {
        Canvas { context, size in
            let w = size.width, h = size.height
            let sky: [Color] = night
                ? [Color(red: 0.07, green: 0.14, blue: 0.32), Color(red: 0.1, green: 0.6, blue: 0.62)]
                : [Color(red: 0.7, green: 0.27, blue: 0.18), Color(red: 1, green: 0.72, blue: 0.34)]
            let rect = CGRect(origin: .zero, size: size)
            context.fill(Path(rect), with: .linearGradient(Gradient(colors: sky), startPoint: .zero, endPoint: CGPoint(x: w, y: h * 0.42)))
            let diameter = min(w * 0.21, h * 0.48)
            context.fill(Path(ellipseIn: CGRect(x: w * 0.69 - diameter / 2, y: h * 0.12, width: diameter, height: diameter)),
                         with: .color(night ? .mint : Color(red: 1, green: 0.9, blue: 0.57)))
            if night {
                for (x,y) in [(0.28,0.21),(0.43,0.35),(0.55,0.12),(0.83,0.29),(0.20,0.31),(0.37,0.08)] {
                    context.fill(Path(ellipseIn: CGRect(x: x*w, y: y*h, width: 2, height: 2)), with: .color(.white))
                }
            }
            for level in 0..<3 {
                let base = h * (0.33 + 0.12 * CGFloat(level))
                var ridge = Path()
                ridge.move(to: CGPoint(x: 0, y: base))
                if night {
                    for (x,y) in [(0.14,0.04),(0.38,-0.16),(0.50,0.02),(0.6,-0.08),(0.74,0.11),(0.90,-0.14),(1.0,0.0)] {
                        ridge.addLine(to: CGPoint(x: w*x, y: base + h*(level == 1 ? -y : y)))
                    }
                } else {
                    ridge.addCurve(to: CGPoint(x: w, y: base), control1: CGPoint(x: w*0.42, y: base-h*0.32),
                                   control2: CGPoint(x: w*0.57, y: base+h*0.45))
                }
                ridge.addLine(to: CGPoint(x: w, y: h))
                ridge.addLine(to: CGPoint(x: 0, y: h))
                ridge.closeSubpath()
                let shade = night ? Color(red: 0.02, green: 0.12, blue: 0.21) : Color(red: 0.08, green: 0.18, blue: 0.15)
                context.fill(ridge, with: .color(shade.opacity(0.53 + 0.2 * Double(level))))
            }
        }.accessibilityHidden(true)
    }
}
