#if os(iOS)
import SwiftUI

/// Validated by the compiler and bundled as data, never as generated Swift.
struct JotNavigation: Decodable {
    struct Route: Decodable {
        let id: String
        let title: String
        let parent: String?
        let back: String
    }
    struct Item: Decodable {
        let part: String
        let title: String
        let icon: String?
        let shortcut: Bool
    }
    let title: String
    let root: String
    let replace: Set<String>
    let routes: [Route]
    let menu: [Item]
    let menuTitle: String?

    static func bundled() throws -> Self? {
        guard let url = Bundle.main.url(forResource: "JotNavigation", withExtension: "json") else {
            return nil
        }
        return try JSONDecoder().decode(Self?.self, from: Data(contentsOf: url))
    }

    // A restored screen can start several levels deep. Build the entire
    // breadcrumb path from this frame, without replaying any actions.
    func path(_ document: JotNode) -> [JotDestination]? {
        guard case .string(var id) = document.first({ $0.tag == "main" })?.attrs["key"] else {
            return nil
        }
        var path: [JotDestination] = []
        while id != root {
            guard path.count < routes.count, let route = routes.first(where: { $0.id == id }) else {
                return nil
            }
            path.append(JotDestination(id: id, title: route.title, back: route.back))
            id = route.parent ?? root
        }
        return path.reversed()
    }
}

/// App actions live in the Jot document. A custom host may append account
/// actions to the menu without reimplementing navigation or gesture handling.
struct JotNavigationHost<Extras: View>: View {
    let session: JotSession
    let navigation: JotNavigation
    @ViewBuilder let extras: () -> Extras

    var body: some View {
        let path = navigation.path(session.root)
        let available = navigation.menu.filter { session.navigationButton($0.part) != nil }
        // Leave the inline controls usable for loading states, unknown keys
        // and routes whose Back action is missing or ambiguous.
        let canReplace = path != nil
            && (path?.last.map { session.navigationButton($0.back) != nil } ?? true)
            && (!available.isEmpty || navigation.menu.isEmpty)
        JotNavigationStack(session: session, title: navigation.title,
                           replacing: canReplace ? navigation.replace : [],
                           destinations: { navigation.path($0) ?? [] }) {
            if path?.isEmpty == true {
                ForEach(available.filter(\.shortcut), id: \.part) { item in
                    command(item)
                }
            }
            if !available.isEmpty || Extras.self != EmptyView.self {
                Menu {
                    if let title = navigation.menuTitle, !available.isEmpty {
                        Section(title) { commands(available) }
                    } else {
                        commands(available)
                    }
                    extras()
                } label: {
                    Image(systemName: "ellipsis.circle")
                }
                .accessibilityLabel("Navigation menu")
            }
        }
    }

    private func commands(_ items: [JotNavigation.Item]) -> some View {
        ForEach(items, id: \.part) { item in command(item) }
    }

    @ViewBuilder private func command(_ item: JotNavigation.Item) -> some View {
        if let button = session.navigationButton(item.part) {
            Button {
                // A live update may have arrived while the menu was open.
                if let current = session.navigationButton(item.part), current.id == button.id {
                    session.press(current)
                }
            } label: {
                if let icon = item.icon {
                    Label(item.title, systemImage: icon)
                } else {
                    Text(verbatim: item.title)
                }
            }
            .disabled(button.disabled)
        }
    }
}
#endif
