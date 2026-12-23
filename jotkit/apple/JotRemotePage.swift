import Foundation
import Observation

/// An opt-in, data-only profile of Jot 0.6. Routes are logical paths.
/// A path is never used as a network origin, file name or URL to open.
struct JotRemotePage: Equatable, Sendable {
    typealias Policy = JotWireConfiguration.ServerViews
    let document, styles: JotValue
    let path, revision: String
    let scenes: [String:JotScene]
    let atlas: JotAtlas?
    let exhibits: [Int:[JotFootprint]]
    let submitHere: Bool
    let sectionRoot: Bool
    let tabs: JotRemoteTabs?
    let selections: Set<String>
    let containsFields: Bool
    var artwork: Data?
    private static let invalid = JotFailure.invalidResponse

    static func revision(_ raw: JotValue) throws -> String {
        guard case .string(let text) = raw, text.utf8.count == 64,
              text.utf8.allSatisfy({ (48...57).contains($0) || (97...102).contains($0) })
        else { throw invalid }
        return text
    }

    static func query(_ path: String, root: String) throws -> String {
        if path == root { return "" }
        guard path.hasPrefix(root + "?"), path.utf8.count <= 512 else { throw invalid }
        let suffix = path.dropFirst(root.count + 1)
        var names = Set<String>()
        for pair in suffix.split(separator: "&", omittingEmptySubsequences: false) {
            let parts = pair.split(separator: "=", omittingEmptySubsequences: false)
            guard parts.count == 2, parts.allSatisfy({ !$0.isEmpty && $0.utf8.allSatisfy {
                (48...57).contains($0) || (65...90).contains($0) || (97...122).contains($0) || $0 == 45 || $0 == 95
            }}), names.insert(String(parts[0])).inserted else { throw invalid }
        }
        return "?" + suffix
    }

    init(_ raw: JotValue, policy: Policy) throws {
        let invalid = Self.invalid
        guard raw["version"] == .int(1), case .string(let path) = raw["path"],
              raw["document"]["jotl"] == .string("0.6"),
              case .array(let items) = raw["document"]["children"], !items.isEmpty,
              case .object(let styles) = raw["styles"], styles.count <= 128 else { throw invalid }
        _ = try Self.query(path, root: policy.root)
        var models: [String:JotScene] = [:]
        if raw["scenes"] != .null {
            guard case .object(let catalog) = raw["scenes"], catalog.count <= 4 else { throw invalid }
            for (key, entry) in catalog {
                guard (1...64).contains(key.utf8.count), let model = JotScene(entry) else { throw invalid }
                models[key] = model
            }
        }
        scenes = models
        if raw["atlas"] != .null {
            guard let atlas = JotAtlas(raw["atlas"], root: policy.root) else { throw invalid }
            self.atlas = atlas
        } else { atlas = nil }
        var footprints = [Int:[JotFootprint]]()
        if raw["exhibits"] != .null {
            guard case .object(let levels) = raw["exhibits"], !levels.isEmpty else { throw invalid }
            for (id, value) in levels {
                guard let level = Int(id), (3...4).contains(level), String(level) == id,
                      case .array(let rows) = value, (1...256).contains(rows.count) else { throw invalid }
                var items = [JotFootprint]()
                for row in rows {
                    guard case .array(let rect) = row, rect.count == 4,
                          case .int(let x) = rect[0], case .int(let y) = rect[1],
                          case .int(let w) = rect[2], case .int(let h) = rect[3],
                          (1...1200).contains(w), (1...1440).contains(h),
                          (0...1200-w).contains(x), (0...1440-h).contains(y),
                          !items.contains(where: {
                              x < $0.x + $0.w && $0.x < x + w && y < $0.y + $0.h && $0.y < y + h
                          }) else { throw invalid }
                    items.append(JotFootprint(x: x, y: y, w: w, h: h))
                }
                footprints[level] = items
            }
        }
        exhibits = footprints
        submitHere = raw["submitHere"] == .bool(true)
        for (part, style) in styles {
            guard part.utf8.count <= 64, case .object(let properties) = style else { throw invalid }
            guard properties["atlas"] == nil || properties["scene"] == nil else { throw invalid }
            for (key, value) in properties {
                let ok: Bool
                switch key {
                case "background", "foreground", "glow", "edge":
                    ok = value.text.utf8.count == 7 && value.text.first == "#" && value.text.dropFirst().allSatisfy(\.isHexDigit)
                case "padding", "radius", "gap": ok = (0...40).contains(value.integer ?? -1)
                case "size": ok = (10...54).contains(value.integer ?? -1)
                case "weight": ok = ["regular","medium","bold","heavy"].contains(value.text)
                case "design": ok = ["default","rounded","serif","monospaced"].contains(value.text)
                case "scene": ok = models[value.text] != nil && value == .string(value.text)
                case "atlas": ok = value == .bool(true) && atlas != nil
                case "material": ok = ["thin", "regular", "thick"].contains(value.text)
                case "motion": ok = ["fade", "rise", "spring"].contains(value.text)
                case "alignment": ok = ["leading", "center", "trailing"].contains(value.text)
                case "decoration": ok = ["none","underline"].contains(value.text)
                case "symbol": ok = (1...48).contains(value.text.utf8.count) && value == .string(value.text) &&
                    value.text.utf8.allSatisfy { (97...122).contains($0) || (48...57).contains($0) || $0 == 46 }
                case "presentation":
                    ok = ["building","zones","segments","chips","pair","wide","row","icon","search",
                          "directory","stub","billboard","place"].contains(value.text) && value == .string(value.text)
                case "axis": ok = ["row","column"].contains(value.text)
                default: ok = false
                }
                guard ok else { throw invalid }
            }
        }
        var remaining = 2048, mountedScenes = 0, mountedMaps = 0
        var fields = Set<String>()
        func validate(_ nodes: [JotValue], depth: Int, inForm: Bool, inline: Bool) throws {
            guard depth < 32 else { throw invalid }
            var keys = Set<String>()
            for node in nodes {
                remaining -= 1
                guard remaining >= 0 else { throw invalid }
                if case .string = node {
                    guard inline else { throw invalid }
                    continue
                }
                let tag = node["tag"].text, attrs = node["attrs"], on = node["on"]
                if let decoration = styles[attrs["part"].text],
                   decoration["scene"] != .null || decoration["atlas"] != .null {
                    guard ["section","article","aside","flex","bare","header"].contains(tag), !inline, !inForm else { throw invalid }
                    if decoration["scene"] != .null { mountedScenes += 1 }
                    if decoration["atlas"] != .null { mountedMaps += 1 }
                    guard mountedScenes <= 3, mountedMaps <= 1 else { throw invalid }
                }
                if inline && !["span", "text"].contains(tag) { throw invalid }
                if on != .null && tag != "form" && tag != "button" { throw invalid }
                if attrs["key"] != .null {
                    guard !attrs["key"].text.isEmpty, attrs["key"].text.utf8.count <= 128,
                          keys.insert(attrs["key"].text).inserted else { throw invalid }
                }
                for flag in ["disabled", "required"] where attrs[flag] != .null {
                    guard case .bool = attrs[flag] else { throw invalid }
                }
                switch tag {
                case "header", "footer", "nav", "main", "section", "aside", "article", "flex", "grid", "bare",
                     "heading", "span", "text": break
                case "link":
                    guard case .string(let link) = attrs["url"] else { throw invalid }
                    _ = try Self.query(link, root: policy.root)
                case "form":
                    fields.removeAll()
                    let args = on["submit"]["args"].values
                    guard !inForm, on.object.count == 1, on["submit"]["action"] == .string("post"),
                          args.count == 3, case .string(let target) = args[0],
                          (policy.actions + ["logout"]).contains(where: { target == policy.root + "/" + $0 }),
                          args.dropFirst().allSatisfy({ (0...Int(UInt32.max)).contains($0.integer ?? -1) })
                    else { throw invalid }
                case "button":
                    guard inForm, on.object.count == 1, on["press"]["action"] == .string("form.submit"),
                          on["press"]["args"] == .null || on["press"]["args"] == .array([]) else { throw invalid }
                case "field":
                    guard inForm, case .string(let name) = attrs["name"], policy.inputs.contains(name),
                          fields.insert(name).inserted, !attrs["label"].text.isEmpty,
                          node["children"] == .null, node["content"] == .null,
                          attrs["value"] == .null || attrs["value"] == .string(attrs["value"].text),
                          attrs["maxLength"] == .null || (1...8192).contains(attrs["maxLength"].integer ?? 0)
                    else { throw invalid }
                    switch attrs["type"] {
                    case .null, .string("text"), .string("textarea"), .string("email"): break
                    case .string("select"):
                        let choices = attrs["options"].values
                        var seen = Set<String>()
                        guard (1...256).contains(choices.count) else { throw invalid }
                        for option in choices {
                            let key = option["value"] == .null ? option : option["value"]
                            guard case .string(let value) = key, !value.isEmpty, seen.insert(value).inserted else { throw invalid }
                        }
                        guard attrs["value"].text.isEmpty || seen.contains(attrs["value"].text) else { throw invalid }
                    default: throw invalid
                    }
                    continue
                default: throw invalid
                }
                guard node["content"] == .null || node["children"] == .null,
                      case .array(let children) = node["content"] == .null ? node["children"] : node["content"]
                else { throw invalid }
                try validate(children, depth: depth+1, inForm: inForm || tag == "form",
                             inline: inline || ["button","link","span","text","heading"].contains(tag))
            }
        }
        try validate(items, depth: 0, inForm: false, inline: false)
        document = raw["document"]
        let tree = JotNode(raw["document"], revision: 0)
        containsFields = tree.first { $0.tag == "field" } != nil
        tabs = policy.tabBar.flatMap { JotRemoteTabs(tree, config: $0) }
        // A signed section selector can open a different tab on a nondefault
        // floor. Ordinary links within that tab retain their Back destination.
        let sections = policy.tabBar?.sectionParts ?? []
        let tab = tabs?.current
        sectionRoot = !sections.isEmpty && tree.first { n in
            n.tag == "nav" && !n.disabled && sections.contains(n.attrs["part"].text)
                && n.children.allSatisfy { $0.tag == "link" && !$0.disabled }
                && n.children.contains { $0.attrs["url"].text == tab }
                && n.children.contains { $0.attrs["url"].text == path && $0.aria["current"].text == "page" }
        } != nil
        var paths = Set(atlas?.points.map(\.url) ?? [])
        // Inline nav groups may select content without adding a Back destination.
        if let names = policy.selectionParts {
            func collect(_ node: JotNode) {
                if node.tag == "nav", names.contains(node.attrs["part"].text),
                   node.children.allSatisfy({ $0.tag == "link" && !$0.disabled }) {
                    paths.formUnion(node.children.map { $0.attrs["url"].text })
                }
                for child in node.children { collect(child) }
            }
            collect(tree)
        }
        selections = paths
        self.styles = raw["styles"]
        self.revision = try Self.revision(raw["revision"])
        self.path = path
    }
}

extension JotNode {
    /// A block link can contain text nodes under children. A button typically
    /// has inline content instead. Both hold already-expanded, literal text.
    var remoteText: String {
        if case .string(let value) = raw { return value }
        return children.map(\.remoteText).joined()
    }

    var remoteLabel: String {
        [aria["label"], attrs["label"], attrs["name"]].map(\.text).first { !$0.isEmpty } ?? remoteText
    }
}

/// Use only the live navigation links and labels. The signed policy provides
/// their icons and placement. If coverage is ambiguous, leave the Jot nav intact.
struct JotRemoteTabs: Equatable, Sendable {
    struct Item: Equatable, Sendable {
        let path, title, icon: String
    }
    let nodeID: String
    let items, shortcuts: [Item]
    let current: String

    init?(_ tree: JotNode, config: JotWireConfiguration.ServerViews.TabBar) {
        var matches: [JotNode] = []
        func collect(_ node: JotNode) {
            if node.attrs["part"].text == config.part { matches.append(node) }
            for child in node.children { collect(child) }
        }
        collect(tree)
        guard !config.part.isEmpty, matches.count == 1, let nav = matches.first,
              nav.tag == "nav", !nav.disabled, !nav.aria["label"].text.isEmpty,
              nav.children.filter({ $0.aria["current"].text == "page" }).count == 1 else { return nil }
        var tabs = [Item](), actions = [Item](), seen = Set<String>(), selected = ""
        for node in nav.children {
            let path = node.attrs["url"].text
            let label = node.remoteLabel.trimmingCharacters(in: .whitespacesAndNewlines)
            guard node.tag == "link", !node.disabled, !label.isEmpty, seen.insert(path).inserted,
                  let icon = config.icons[path] ?? config.shortcuts?[path], !icon.isEmpty else { return nil }
            let item = Item(path: path, title: label, icon: icon)
            if config.icons[path] != nil { tabs.append(item) } else { actions.append(item) }
            if node.aria["current"].text == "page" { selected = path }
        }
        guard (2...5).contains(tabs.count), actions.count <= 2 else { return nil }
        nodeID = nav.id
        items = tabs
        shortcuts = actions
        current = selected
    }
}

struct JotRemoteDrafts {
    var edits: [String: String] = [:]
}

/// Kept in memory only, scoped to one signed-in document. A remounted
/// workspace can resume editing without sharing inputs with another event.
@MainActor @Observable
final class JotRemoteForm {
    var drafts = JotRemoteDrafts()
    var errors: [String: String] = [:]

    init(resuming previous: JotRemoteForm? = nil) {
        if let previous {
            drafts = previous.drafts
            errors = previous.errors
        }
    }
}

/// One controller per sign-in. Never persist a guest list, bearer credential
/// or submitted form here. A dropped POST reply can be retried verbatim.
@MainActor @Observable
final class JotRemoteSession {
    typealias Policy = JotRemotePage.Policy
    typealias Fetch = @MainActor (String, JotValue?, Bool, String?) async throws -> JotValue
    struct VersionExpired: Error {}
    enum Update: Equatable { case version(String), required }
    enum Confirmation { case applied, unconfirmed }
    /// Only the random request ID survives a process exit. The app has
    /// already scoped the file to the service, account and verified event.
    struct Receipts {
        let paths: Set<String>
        let marker: JotStorage
        let lookup: @MainActor (String) async throws -> Bool

        var pending: String? { marker.bytes.map { String(decoding: $0, as: UTF8.self) } }

        func begin(_ request: String) throws {
            guard pending == nil else { throw JotStorage.Failure.changed }
            try marker.replace(with: Data(request.utf8))
        }

        func finish(_ request: String) throws {
            guard pending == request else { throw JotStorage.Failure.changed }
            try marker.replace(with: nil)
        }
    }
    private let receipts: Receipts?
    private(set) var confirmation: Confirmation?
    var canCheckConfirmation: Bool { confirmation == .unconfirmed && receipts?.pending != nil }
    let policy: Policy
    private let fetch: Fetch
    typealias ImageFetch = @MainActor (String) async throws -> Data
    private let image: ImageFetch?
    private(set) var page: JotRemotePage?
    private(set) var history: [String] = []
    // A selection can change a level's canonical URL without changing
    // the identity of the native NavigationStack destination or its scroll view.
    private(set) var navigationPath: [String] = []
    private(set) var activeTab: String?
    private(set) var presentation = 0
    private(set) var form = JotRemoteForm()
    private(set) var busy = false
    private(set) var issue = ""
    private(set) var epoch = 0
    private(set) var retryBody: JotValue?
    // Keep availability separate from the page so a notice never remounts
    // a view, changes its scroll position, or invalidates a focused field.
    private(set) var update: Update?
    private var dismissed: Update?
    var toast: Update? {
        guard !dirty, !hold, retryBody == nil, confirmation == nil, update != dismissed else { return nil }
        return update
    }

    func dismiss(_ notice: Update) {
        if update == notice { dismissed = notice }
    }

    func applyUpdate(_ offer: Update, discard: Bool = false) async {
        guard offer == update, (discard || !dirty), retryBody == nil else { return }
        await load(applying: true)
    }

    private var generation = 0
    private var stopped = false
    private var suspended = false
    private var hold = false
    var dirty = false {
        didSet { if dirty { generation += 1 } }
    }

    init(policy: Policy, image: ImageFetch? = nil, receipts: Receipts? = nil, fetch: @escaping Fetch) {
        self.image = image
        self.receipts = receipts
        self.policy = policy
        self.fetch = fetch
    }

    func suspendForEventSwitch() {
        suspended = true
        generation += 1
        epoch += 1
        // Private search results can't be refreshed by GET. Reopen at
        // the authorized root, except when retaining a live form edit.
        if hold && !dirty {
            clearPage()
        } else {
            // A keyboard callback can arrive after the old view disappears.
            // Detach those bindings from the returning workspace.
            form = JotRemoteForm(resuming: form)
        }
    }

    func resumeAfterEventSwitch() {
        suspended = false
    }

    func retire() {
        stopped = true
        generation += 1
        clearPage()
    }

    private func clearPage() {
        form = JotRemoteForm()
        hold = false
        dirty = false
        page = nil
        update = nil
        dismissed = nil
        retryBody = nil
        confirmation = nil
        history.removeAll()
        navigationPath.removeAll()
        activeTab = nil
    }

    func submit(path: String, id: Int, version: Int, fields: [String:String]) async {
        guard !busy, retryBody == nil, !stopped, !suspended, page != nil, update != .required,
              confirmation != .unconfirmed,
              policy.actions.contains(where: { path == policy.root + "/" + $0 }),
              fields.keys.allSatisfy(policy.inputs.contains) else { return }
        let request = (0..<24).map { _ in String(format: "%02x", UInt8.random(in: 0...255)) }.joined()
        if let receipts, receipts.paths.contains(path) {
            do { try receipts.begin(request) }
            catch {
                issue = "Couldn’t save the request ID. Check device storage and reopen the event before submitting."
                return
            }
        }
        confirmation = nil
        let body = JotValue.object(["path": .string(path), "request": .string(request), "id": .int(id),
                                    "version": .int(version), "fields": .object(fields.mapValues(JotValue.string))])
        await load(body: body)
    }

    func retry() async {
        guard let retryBody else { return }
        await load(body: retryBody)
    }

    func checkConfirmation() async {
        guard !busy, !stopped, !suspended, confirmation == .unconfirmed else { return }
        busy = true
        generation += 1
        await recover(generation)
        busy = false
    }

    func dismissConfirmation() {
        guard !busy, confirmation != nil else { return }
        do { try forgetConfirmation() }
        catch { issue = "Couldn’t clear the request ID. Reopen the event to check it again."; return }
        confirmation = nil
    }

    func forgetConfirmation() throws {
        if let receipts, let pending = receipts.pending { try receipts.finish(pending) }
    }

    // A missing receipt is inconclusive. The original write might still
    // arrive, so never submit a replacement to resolve an uncertain result.
    private func recover(_ attempt: Int, submittedForm: Bool = false) async {
        confirmation = .unconfirmed
        guard let receipts, let request = receipts.pending else { return }
        guard (try? await receipts.lookup(request)) == true,
              generation == attempt, !stopped, !suspended, !Task.isCancelled else { return }
        do { try receipts.finish(request) }
        catch { return }
        confirmation = .applied
        // A later manual check may be viewing an unrelated draft.
        if submittedForm {
            dirty = false
            hold = false
        }
    }

    func back(to depth: Int? = nil) async {
        let index = depth ?? history.count - 1
        guard history.indices.contains(index) else { return }
        await load(history[index], returningTo: index)
    }

    func load(_ path: String? = nil, poll: Bool = false, returningTo: Int? = nil, body: JotValue? = nil,
              applying: Bool = false, replace: Bool = false) async {
        guard !stopped, !suspended, !busy, !poll || (!dirty && !hold && page != nil),
              retryBody == nil || retryBody == body else { return }
        let pinned = policy.updates == .notify && !applying ? page?.revision : nil
        let restoring = page == nil && receipts?.pending != nil
        let retrying = retryBody != nil
        generation += 1
        let attempt = generation
        if !poll { busy = true }
        defer { if !poll { busy = false } }
        do {
            let here = body == nil || page?.submitHere == true
            let query = try JotRemotePage.query(here ? (path ?? page?.path ?? policy.root) : policy.root,
                                                root: policy.root)
            let raw = try await fetch(query, body, poll, pinned)
            guard attempt == generation, !stopped, !Task.isCancelled else { return }
            var fresh = try JotRemotePage(raw, policy: policy)
            if (poll || applying) && page?.path != fresh.path { throw JotFailure.invalidResponse }
            if returningTo != nil && fresh.path != path { throw JotFailure.invalidResponse }
            if let pinned, fresh.revision != pinned {
                // A previous server may ignore the request header. Never
                // install a different revision without an explicit choice.
                if body != nil {
                    update = .required
                    retryBody = nil
                    issue = ""
                    await recover(attempt, submittedForm: true)
                } else {
                    update = .version(fresh.revision)
                    issue = poll ? "" : "Update to continue on this server."
                }
                return
            }
            if policy.updates == .notify {
                let offered = try raw.object["availableRevision"].map(JotRemotePage.revision)
                if applying, case .version(let expected) = update,
                   fresh.revision != expected && fresh.revision != page?.revision {
                    // The release changed while the toast was on screen.
                    update = .version(fresh.revision)
                    return
                }
                update = offered.flatMap { $0 == fresh.revision ? nil : .version($0) }
                if update != dismissed { dismissed = nil }
            }
            // The asset is optional. A directory remains usable if a download fails.
            if let id = fresh.atlas?.asset, (try? JotRemotePage.revision(.string(id))) != nil {
                if page?.atlas?.asset == id, let bytes = page?.artwork { fresh.artwork = bytes }
                else if let image {
                    fresh.artwork = try? await image(id)
                    guard attempt == generation, !stopped, !Task.isCancelled else { return }
                }
            }
            if let body, let receipts, receipts.pending == body["request"].text {
                try receipts.finish(body["request"].text)
            }
            issue = ""
            retryBody = nil
            if poll && page == fresh { return }
            let selection = body == nil && returningTo == nil && !applying &&
                path == fresh.path && (replace || page?.selections.contains(fresh.path) == true)
            let tabPaths = Set(fresh.tabs?.items.map(\.path) ?? [])
            if let old = page?.path, old != fresh.path {
                // A root destination (also after a successful POST) starts a
                // clean stack. A rejected request never switches the active tab.
                if tabPaths.contains(fresh.path) || fresh.sectionRoot || fresh.path == policy.root {
                    history.removeAll()
                    navigationPath.removeAll()
                } else if let index = history.firstIndex(of: fresh.path) {
                    history.removeSubrange(index...)
                    navigationPath.removeSubrange(index...)
                } else if !selection {
                    history = Array((history + [old]).suffix(32))
                    navigationPath = Array((navigationPath + [fresh.path]).suffix(32))
                }
            }
            if let tabs = fresh.tabs {
                if history.isEmpty || !tabPaths.contains(activeTab ?? "") {
                    activeTab = tabPaths.contains(tabs.current) ? tabs.current : tabs.items.first?.path
                }
            } else { activeTab = nil }
            // Keep the map's UIView, viewport and full-screen presentation
            // mounted. Never carry form state into another server response.
            let inlineChange = body != nil && page?.submitHere == true && fresh.submitHere &&
                !dirty && page?.path == fresh.path && body?["fields"].object.isEmpty == true
            let stable = inlineChange || selection || (poll && page?.path == fresh.path)
            if !stable || page?.revision != fresh.revision ||
                (!inlineChange && (fresh.containsFields || page?.containsFields == true)) ||
                page?.atlas?.asset != fresh.atlas?.asset {
                presentation += 1
                form = JotRemoteForm()
            }
            // Don't let a background refresh erase returned draft values
            // or the result of a private search that cannot be replayed by GET.
            hold = raw["keepInput"] == .bool(true) || raw["transient"] == .bool(true)
            dirty = raw["keepInput"] == .bool(true)
            epoch += 1
            page = fresh
            if restoring { await recover(attempt) }
        } catch is VersionExpired {
            guard attempt == generation, !stopped else { return }
            // This attempt was rejected before dispatch. A previous attempt
            // with the same ID might already have committed under the old pin.
            update = .required
            retryBody = nil
            issue = ""
            if let body, let receipts, receipts.pending == body["request"].text {
                if retrying { await recover(attempt, submittedForm: true) }
                else {
                    do { try receipts.finish(body["request"].text) }
                    catch { confirmation = .unconfirmed }
                }
            } else if retrying { confirmation = .unconfirmed }
        } catch {
            guard attempt == generation, !stopped else { return }
            if let body {
                retryBody = body
                issue = "Couldn’t confirm the submission. Retry to check the same request."
            } else {
                issue = "Couldn’t refresh this screen. Check your connection and try again."
            }
        }
    }
}
