import SwiftUI

/// Host chrome stays reachable even when the service is unavailable.
/// The bundled JotScript app continues to own the existing offline queue.
struct JotRemoteWorkspace<EventMenu: View>: View {
    let session: JotRemoteSession
    let navigation: JotNavigation?
    let account: String
    let editingOffline: Bool
    let workOffline: (() -> Void)?
    let signOut: () -> Void
    @ViewBuilder var eventMenu: () -> EventMenu
    @Environment(\.scenePhase) private var phase
    @Environment(\.colorScheme) private var scheme
    @Environment(\.accessibilityVoiceOverEnabled) private var voiceOver
    @Environment(\.dynamicTypeSize) private var textSize
    @State private var sceneState = JotSceneState()
    @State private var returning: [String]?
    @State private var pending: (() -> Void)?

    private func leaving(_ action: @escaping () -> Void) {
        if session.dirty { pending = action } else { action() }
    }

    private func navigate(_ path: String, replace: Bool = false) {
        leaving { Task { await session.load(path, replace: replace) } }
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

    // SwiftUI completes a back gesture synchronously. Keep the previous
    // level visible while its current, authorized data is fetched.
    private func pop(from path: [String], to target: [String]) {
        guard path == session.navigationPath, returning == nil, !session.dirty,
              !session.busy, session.retryBody == nil else { return }
        returning = target
        Task {
            await session.back(to: target.count)
            returning = nil
        }
    }

    private func command(_ link: RemoteNavigation.Link, epoch: Int) -> some View {
        Button {
            if session.epoch == epoch { navigate(link.path) }
        } label: {
            if let icon = link.item.icon {
                Label(link.item.title, systemImage: icon)
            } else {
                Text(verbatim: link.item.title)
            }
        }
        .disabled(link.disabled || session.retryBody != nil)
    }

    private func menu(_ links: [RemoteNavigation.Link], epoch: Int) -> some View {
        Menu {
            if let offer = session.update {
                Button("Update", systemImage: "arrow.down.circle") { install(offer) }
                    .disabled(session.retryBody != nil)
            }
            if !links.isEmpty {
                Section(navigation?.menuTitle ?? "Navigate") {
                    ForEach(links, id: \.item.part) { command($0, epoch: epoch) }
                }
            }
            eventMenu().disabled(returning != nil || pending != nil || editingOffline)
            Section(account) {
                Button("Reload", systemImage: "arrow.clockwise") {
                    leaving { Task { await session.load() } }
                }.disabled(session.retryBody != nil)
                if let workOffline {
                    Button("Work offline", systemImage: "externaldrive", action: workOffline)
                        .disabled(session.retryBody != nil || session.dirty)
                }
                Button("Sign out", systemImage: "rectangle.portrait.and.arrow.right", role: .destructive) {
                    leaving(signOut)
                }
            }
        } label: {
            Image(systemName: "ellipsis.circle")
                .overlay(alignment: .topTrailing) {
                    if session.update != nil { Circle().fill(.tint).frame(width: 7, height: 7).offset(x: 3, y: -2) }
                }
        }
        .accessibilityLabel("Navigation menu")
        .accessibilityHint(session.update == nil ? "" : "Update available")
    }

    private func level(_ id: String?) -> some View {
        let active = id == session.navigationPath.last
        let epoch = session.epoch
        let page = active ? session.page : nil
        let chrome = RemoteNavigation(page, navigation: navigation, root: session.policy.root, nested: id != nil)
        let blocked = id != nil && active && (session.dirty || session.busy || session.retryBody != nil)
        return RemoteLevel(page: page, epoch: epoch, presentation: session.presentation, form: session.form, chrome: chrome, active: active,
            navigate: { path in
                if session.epoch == epoch { navigate(path, replace: chrome.selections.contains(path)) }
            },
            submit: { path, id, version, fields in
                if session.epoch == epoch { submit(path, id, version, fields) }
            }, dirty: { value in if session.epoch == epoch { session.dirty = value } })
            .disabled(!active || session.busy || session.retryBody != nil)
            .navigationBarBackButtonHidden(blocked)
            .toolbar {
                if blocked && session.dirty {
                    ToolbarItem(placement: .topBarLeading) {
                        Button("Back", systemImage: "chevron.backward") {
                            leaving { Task { await session.back() } }
                        }.disabled(session.busy || session.retryBody != nil)
                    }
                }
                ToolbarItemGroup(placement: .topBarTrailing) {
                    if active {
                        if id == nil {
                            ForEach(chrome.links.filter(\.item.shortcut), id: \.item.part) { link in
                                command(link, epoch: epoch).disabled(session.busy)
                            }
                        }
                        ForEach(page?.tabs?.shortcuts.filter { $0.path != page?.path } ?? [], id: \.path) { item in
                            Button {
                                if session.epoch == epoch { navigate(item.path) }
                            } label: {
                                Label(item.title, systemImage: item.icon)
                            }
                            .disabled(session.busy || session.retryBody != nil || page?.path == item.path)
                        }
                        menu(chrome.links, epoch: epoch).disabled(session.busy)
                    }
                }
            }
    }

    private var stack: some View {
        JotNativeStack(path: returning ?? session.navigationPath, pop: pop, screen: level)
    }

    @ViewBuilder private var destinations: some View {
        if let tabs = session.page?.tabs, let selected = session.activeTab {
            // There is one authorized, live document. Inactive tabs never
            // submit requests or retain stale forms from previous destinations.
            TabView(selection: Binding(get: { selected }, set: { path in
                guard !session.busy, session.retryBody == nil, returning == nil,
                      path != session.activeTab || !session.history.isEmpty,
                      session.page?.tabs?.items.contains(where: { $0.path == path }) == true else { return }
                navigate(path)
            })) {
                ForEach(tabs.items, id: \.path) { item in
                    Group {
                        if selected == item.path { stack }
                        else { Color.clear }
                    }
                    .tabItem { Label(item.title, systemImage: item.icon) }
                    .tag(item.path)
                }
            }
        } else { stack }
    }

    @ViewBuilder private var confirmationBar: some View {
        if let status = session.confirmation {
            VStack(alignment: .leading, spacing: 8) {
                if status == .applied {
                    Label("Your previous submission was saved.", systemImage: "checkmark.circle")
                } else {
                    Text("No confirmation yet. Check your event before submitting again.")
                }
                HStack {
                    if session.canCheckConfirmation {
                        Button("Check again") { Task { await session.checkConfirmation() } }
                    }
                    Spacer()
                    Button("Dismiss") { session.dismissConfirmation() }
                }
            }
            .disabled(session.busy)
            .padding().background(.bar)
        }
    }

    var body: some View {
        destinations
            .environment(\.jotSceneState, sceneState)
            .environment(\.colorScheme, session.page.flatMap { RemoteStyle($0.styles["page"]).scheme } ?? scheme)
            .overlay(alignment: .bottom) {
                if phase == .active, !editingOffline, let offer = session.toast { toast(offer) }
            }
            .safeAreaInset(edge: .bottom) {
                VStack(spacing: 0) {
                    confirmationBar
                    if session.update == .required && session.toast == nil {
                        HStack {
                            Text("This version is no longer available.").font(.footnote)
                            Spacer()
                            Button("Update") { install(.required) }.disabled(session.busy)
                        }.padding().background(.bar)
                    }
                    if !session.issue.isEmpty {
                        HStack {
                            Text(session.issue).font(.footnote)
                            Button("Retry") {
                                if session.retryBody != nil { Task { await session.retry() } }
                                else { leaving { Task { await session.load() } } }
                            }.disabled(session.busy)
                        }.padding().background(.bar)
                    }
                }
            }
            .confirmationDialog("Discard unsaved changes?", isPresented: Binding(
                get: { pending != nil }, set: { if !$0 { pending = nil } })) {
                Button("Discard changes", role: .destructive) { pending?() }
                Button("Keep editing", role: .cancel) { pending = nil }
            }
            .task(id: phase == .active && !editingOffline) {
                guard phase == .active, !editingOffline else { return }
                await session.load(poll: session.page != nil)
                while !Task.isCancelled {
                    do { try await Task.sleep(for: .seconds(3)) } catch { return }
                    guard !Task.isCancelled else { return }
                    await session.load(poll: true)
                }
            }
    }
}

/// Only links actually present in this account's document can become
/// shortcuts. Keep unmatched or ambiguous navigation in the Jot content.
private struct RemoteNavigation {
    struct Link {
        let item: JotNavigation.Item
        let path: String
        let disabled: Bool
    }
    var links: [Link] = []
    var replacing = Set<String>()
    var pickers = Set<String>()
    var selections = Set<String>()
    var title: String

    init(_ page: JotRemotePage?, navigation: JotNavigation?, root: String, nested: Bool) {
        title = navigation?.title ?? ""
        guard let page else { return }
        let document = JotNode(page.document, revision: 0)
        if let tabs = page.tabs { replacing.insert(tabs.nodeID) }
        if nested || (page.tabs != nil && page.tabs?.current != root), let heading = document.first({ $0.tag == "heading" && $0.variant == "1" }) {
            title = String(heading.remoteText.prefix(80))
            if title.count <= 24 && heading.attrs["part"].text.isEmpty {
                replacing.insert(heading.id)
            }
        }
        guard let navigation else { return }
        var byPart = [String: [JotNode]]()
        func collect(_ node: JotNode) {
            let part = node.attrs["part"].text
            if !part.isEmpty { byPart[part, default: []].append(node) }
            for child in node.children { collect(child) }
        }
        collect(document)
        if let tabs = page.tabs {
            // Only collapse a header if it contains nothing but the tab links.
            for nodes in byPart.values where nodes.count == 1 {
                if let header = nodes.first, header.tag == "header", header.children.count == 1,
                   header.children.first?.id == tabs.nodeID { replacing.insert(header.id) }
            }
        }
        for item in navigation.menu {
            guard let nodes = byPart[item.part], nodes.count == 1, let node = nodes.first,
                  node.tag == "link" else { continue }
            links.append(Link(item: item, path: node.attrs["url"].text, disabled: node.disabled))
        }
        // A header can contain a logout form and the same links as a
        // separate nav element. Never hide a field or an unknown action.
        let mounted = Set(links.filter { !$0.disabled }.map(\.path))
        func covered(_ node: JotNode) -> Bool {
            switch node.tag {
            case "link": return mounted.contains(node.attrs["url"].text)
            case "form":
                return node.raw["on"]["submit"]["args"].values.first == .string(root + "/logout")
                    && node.first({ $0.tag == "field" }) == nil
            case "field", "button": return false
            default: return node.children.allSatisfy(covered)
            }
        }
        for part in navigation.replace {
            guard let nodes = byPart[part], nodes.count == 1, let node = nodes.first else { continue }
            if node.tag == "link", nested && part == "back" {
                replacing.insert(node.id)
            } else if ["header", "nav"].contains(node.tag), !links.isEmpty, covered(node) {
                replacing.insert(node.id)
            } else if node.tag == "nav", !node.aria["label"].text.isEmpty,
                      (2...64).contains(node.children.count),
                      node.children.allSatisfy({ $0.tag == "link" && !$0.disabled }),
                      node.children.filter({ $0.aria["current"].text == "page" }).count == 1 {
                let paths = Set(node.children.map { $0.attrs["url"].text })
                if paths.count == node.children.count {
                    pickers.insert(node.id)
                    selections.formUnion(paths)
                }
            }
        }
    }
}

/// The prior level is only a noninteractive transition preview. Back
/// resolves its route again under the session's active release.
private struct RemoteLevel: View {
    let page: JotRemotePage?
    let epoch: Int
    let presentation: Int
    let form: JotRemoteForm
    let chrome: RemoteNavigation
    let active: Bool
    let navigate: (String) -> Void
    let submit: (String, Int, Int, [String:String]) -> Void
    let dirty: (Bool) -> Void
    @State private var preview: JotRemotePage?
    @State private var previousChrome: RemoteNavigation?

    var body: some View {
        Group {
            if let page {
                JotRemoteView(page: page, navigate: navigate, submit: submit, dirty: dirty,
                              replacing: chrome.replacing, pickers: chrome.pickers, formState: form)
                    .id(presentation)
            } else if !active, let preview {
                JotRemoteView(page: preview, navigate: { _ in }, submit: { _,_,_,_ in }, dirty: { _ in },
                              replacing: previousChrome?.replacing ?? [], pickers: previousChrome?.pickers ?? [])
                    .allowsHitTesting(false).accessibilityHidden(true)
            } else {
                ProgressView("Opening…").frame(maxWidth: .infinity, maxHeight: .infinity)
            }
        }
        .navigationTitle(active ? chrome.title : previousChrome?.title ?? chrome.title)
        .navigationBarTitleDisplayMode(.inline)
        .onChange(of: epoch, initial: true) {
            if let page { preview = page; previousChrome = chrome }
        }
    }
}
