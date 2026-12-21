import SwiftUI

@main
struct FielddayApp: App {
    @State private var client = FielddayClient()
    @State private var confirmRemoval = false

    var body: some Scene {
        WindowGroup {
            VStack(spacing: 0) {
                if let screen = client.screen {
                    JotNavigationStack(session: screen, title: "Fieldday", replacing: ["mast", "back"],
                                       destinations: destinations) {
                        if destinations(screen.root).isEmpty {
                            shortcut(screen, "organize", "Organizer", "calendar")
                            shortcut(screen, "tickets", "My tickets", "ticket")
                        }
                        Menu {
                            Section("Festival") {
                                shortcut(screen, screen.navigationButton("draftBack") == nil ? "program" : "brand",
                                         "Program", "sun.horizon")
                                shortcut(screen, "organize", "Organizer", "calendar")
                                shortcut(screen, "tickets", "My tickets", "ticket")
                            }
                            Section(client.name) {
                                Button("Sign out", systemImage: "rectangle.portrait.and.arrow.right", role: .destructive) {
                                    if client.hasWork { confirmRemoval = true }
                                    else { client.signOut() }
                                }.disabled(client.sending)
                            }
                        } label: {
                            Image(systemName: "ellipsis.circle")
                        }.accessibilityLabel("Navigation menu")
                    }
                    .environment(\.jotDecorations, JotDecorations(symbols: [
                        "pick":"calendar", "editSession":"pencil", "create":"plus",
                        "saveOffline":"tray.and.arrow.down", "resume":"doc.text", "checkin":"checkmark.circle"
                    ]))
                    .confirmationDialog("Remove unsynced edits and drafts from this iPhone?", isPresented: $confirmRemoval) {
                        Button("Sign out and remove drafts", role: .destructive) { client.signOut() }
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
                                if client.connected { client.pause() } else { client.resume() }
                            }
                            .buttonStyle(.bordered).controlSize(.small)
                            .disabled(client.sending || client.status == "Connecting" || client.status == "Checking")
                        }
                    }
                    .padding(.horizontal).padding(.vertical, 8)
                    .background(.bar)
                } else {
                    ScrollView {
                        VStack(alignment:.leading, spacing:18) {
                            Label("Fieldday",systemImage:"sun.horizon.fill").font(.title.bold())
                            VStack(alignment:.leading, spacing:12) {
                                Text("PORTLAND, OR    ·    JULY 17").tracking(1.1).font(.caption.bold()).foregroundStyle(.orange)
                                Text("Common Ground").font(.system(size:44,weight:.medium,design:.serif))
                                Text("A day of music, art and discovery along the Willamette River.").font(.callout)
                            }.padding(24).frame(maxWidth:.infinity,alignment:.leading)
                                .foregroundStyle(.white).background(Color(red:0.08,green:0.23,blue:0.19),in:.rect(cornerRadius:22))
                            Text("Choose your role").font(.title2.bold())
                            if !client.notice.isEmpty { Text(client.notice).foregroundStyle(.red) }
                            ForEach(["desk","studio","rowan","mira"],id:\.self) { id in
                                let organizer = id == "desk" || id == "studio"
                                Button { Task { await client.join(id) } } label: {
                                    HStack(spacing:14) {
                                        Image(systemName:organizer ? "calendar.badge.clock" : "ticket").frame(width:30)
                                        Text(FielddayClient.names[id] ?? id).font(.headline)
                                        Spacer()
                                        Text(organizer ? "Event desk" : "Guest").font(.footnote)
                                        Image(systemName:"chevron.right").font(.caption)
                                    }.padding(16).background(.quaternary,in:.rect(cornerRadius:16))
                                }
                                if organizer && client.savedEvent(id) != nil {
                                    Button("Open offline · " + (FielddayClient.names[id] ?? id)) {
                                        Task { await client.join(id,offline:true) }
                                    }.font(.subheadline.bold())
                                }
                            }
                            Text("Local demo · Use sample details only. Anyone on this device can choose a profile.")
                                .font(.footnote).foregroundStyle(.secondary)
                        }.disabled(client.joining).padding(22)
                    }
                }
            }.tint(Color(uiColor:.systemTeal))
        }
    }

    @ViewBuilder
    private func shortcut(_ screen: JotSession, _ part: String, _ title: String, _ icon: String) -> some View {
        if let button = screen.navigationButton(part) {
            Button(title, systemImage: icon) {
                if let current = screen.navigationButton(part) { screen.press(current) }
            }.disabled(button.disabled)
        }
    }

    private func destinations(_ root: JotNode) -> [JotDestination] {
        let desk = JotDestination(id: "desk", title: "Organizer", back: "program")
        let route = root.first { $0.tag == "main" }?.attrs["key"].text
        switch route {
        case "Desk": return [desk]
        case "Tickets": return [.init(id: "tickets", title: "My tickets", back: "program")]
        case "Reserve": return [.init(id: "reserve", title: "Reservation", back: "back")]
        case "Desk/Create", "Program/Create":
            let title = root.first { $0.tag == "heading" }?.text ?? "Session"
            return (route == "Desk/Create" ? [desk] : []) + [.init(id: "editor", title: title, back: "draftBack")]
        default: return []
        }
    }
}
