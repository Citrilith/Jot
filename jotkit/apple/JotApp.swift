import SwiftUI

@main
struct JotApp: App {
    var body: some Scene {
        #if os(macOS)
            Window(Bundle.main.object(forInfoDictionaryKey: "CFBundleName") as? String ?? "Jot", id: "main") {
                JotRoot().frame(minWidth: 320, minHeight: 400)
            }
            .defaultSize(width: 500, height: 620)
        #else
            WindowGroup { JotRoot() }
        #endif
    }
}

private struct JotRoot: View {
    @State private var session: JotSession?
    @State private var failure: String?
    #if os(iOS)
    @State private var navigation: JotNavigation?
    #endif

    var body: some View {
        Group {
            if let session {
                #if os(iOS)
                if let navigation {
                    JotNavigationHost(session: session, navigation: navigation) { EmptyView() }
                } else {
                    JotScreen(session: session)
                }
                #else
                JotScreen(session: session)
                #endif
            } else if let failure {
                ContentUnavailableView(
                    "Couldn’t open this screen", systemImage: "exclamationmark.triangle",
                    description: Text(verbatim: failure))
            } else {
                ProgressView()
            }
        }
        .task {
            guard session == nil else { return }
            do {
                #if os(iOS)
                navigation = try JotNavigation.bundled()
                #endif
                #if JOT_SCOPED_SAVES
                session = try JotSession(saveFile: Self.saveFile, scopeBySchema: true)
                #else
                session = try JotSession(saveFile: Self.saveFile)
                #endif
            } catch {
                failure = error.localizedDescription
            }
        }
    }

    private static var saveFile: URL? {
        #if JOT_PERSIST
            guard let id = Bundle.main.bundleIdentifier else { return nil }
            return URL.applicationSupportDirectory.appending(path: id).appending(path: "session.json")
        #else
            return nil
        #endif
    }
}

#if DEBUG
    #Preview("Local screen") { JotRoot() }
    #Preview("Dark") { JotRoot().preferredColorScheme(.dark) }
    #Preview("Accessible text") { JotRoot().dynamicTypeSize(.accessibility2) }
#endif
