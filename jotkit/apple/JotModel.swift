import Foundation
import Observation

/// The bridge preserves Booleans, numbers and strings as distinct JSON scalars.
enum JotValue: Codable, Equatable, Sendable {
    case null
    case bool(Bool)
    case int(Int)
    case decimal(Double)
    case string(String)
    case array([JotValue])
    case object([String: JotValue])

    init(from decoder: Decoder) throws {
        let c = try decoder.singleValueContainer()
        if c.decodeNil() {
            self = .null
        } else if let b = try? c.decode(Bool.self) {
            self = .bool(b)
        } else if let i = try? c.decode(Int.self) {
            self = .int(i)
        } else if let n = try? c.decode(Double.self) {
            self = .decimal(n)
        } else if let s = try? c.decode(String.self) {
            self = .string(s)
        } else if let a = try? c.decode([JotValue].self) {
            self = .array(a)
        } else {
            self = .object(try c.decode([String: JotValue].self))
        }
    }

    func encode(to encoder: Encoder) throws {
        var c = encoder.singleValueContainer()
        switch self {
        case .null: try c.encodeNil()
        case .bool(let b): try c.encode(b)
        case .int(let i): try c.encode(i)
        case .decimal(let n): try c.encode(n)
        case .string(let s): try c.encode(s)
        case .array(let a): try c.encode(a)
        case .object(let o): try c.encode(o)
        }
    }

    var number: Double? {
        switch self {
        case .int(let n): Double(n)
        case .decimal(let n): n
        default: nil
        }
    }
    var integer: Int? {
        if case .int(let i) = self { return i }
        return nil
    }
    var values: [JotValue] {
        if case .array(let a) = self { return a }
        return []
    }
    var object: [String: JotValue] {
        if case .object(let o) = self { return o }
        return [:]
    }
    subscript(key: String) -> JotValue { object[key] ?? .null }

    var text: String {
        switch self {
        case .int(let n): String(n)
        case .decimal(let n): String(n)
        case .bool(let b): String(b)
        case .string(let s): s
        default: ""
        }
    }

    var issue: String? {
        guard self != .null else { return nil }
        if self["code"] == .string("reconcile") { return "Check the latest data before trying again." }
        if self["code"] == .string("write-busy") { return "A save is already in progress." }
        let detail = self["detail"]
        if case .string(let s) = detail, !s.isEmpty { return s }
        if case .string(let s) = detail["message"], !s.isEmpty { return s }
        if self["code"] == .string("action-failed") { return "This action failed." }
        return self["code"] == .string("custom") ? "Check this value." : self["code"].text
    }
}

enum JotFailure: LocalizedError {
    case incompatibleABI, unavailable, invalidResponse
    var errorDescription: String? {
        switch self {
        case .incompatibleABI: "This app needs a compatible JotKit runtime."
        case .unavailable: "JotKit could not send this request."
        case .invalidResponse: "JotKit returned an incompatible view."
        }
    }
}

/// A handle stays on the main actor. Copy both buffers before another call can invalidate them.
@MainActor
final class JotModel {
    private let handle: UInt32

    init() throws {
        guard jot_abi() == JOTKIT_ABI else { throw JotFailure.incompatibleABI }
        handle = jot_open()
        guard handle != 0 else { throw JotFailure.unavailable }
    }

    deinit { jot_close(handle) }

    func send(_ op: String, _ arguments: [String: JotValue] = [:]) throws -> JotValue {
        var input = arguments
        input["op"] = .string(op)
        let bytes = try JSONEncoder().encode(input)
        guard let size = UInt32(exactly: bytes.count), let dest = jot_prepare(handle, size) else {
            throw JotFailure.unavailable
        }
        bytes.copyBytes(to: dest, count: bytes.count)
        guard let reply = jot_send(handle) else { throw JotFailure.unavailable }
        let data = Data(bytes: reply, count: Int(jot_size(handle)))
        return try JSONDecoder().decode(JotValue.self, from: data)
    }
}

/// A stable path is independent of transient field and event indices. UTF-8 keys stay
/// distinct even if Swift would treat two Unicode spellings as equivalent strings.
/// Only local Jot inputs may request credential suggestions. A clear text
/// control must never be assigned a password content type by a data hint.
enum JotFieldPurpose: Equatable {
    case username, password, newPassword, email, phone, url

    static func resolve(type: String, autocomplete: String) -> Self? {
        let hint = autocomplete.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        if type == "password" {
            switch hint {
            case "new-password": return .newPassword
            case "", "on", "current-password": return .password
            default: return nil
            }
        }
        guard ["", "text", "email", "tel", "url"].contains(type) else { return nil }
        switch hint.isEmpty || hint == "on" ? type : hint {
        case "username": return .username
        case "email": return .email
        case "tel": return .phone
        case "url": return .url
        default: return nil
        }
    }
}

struct JotNode: Identifiable {
    let id: String
    let raw: JotValue
    let revision: Int
    let form: Int?
    let disabled: Bool
    let children: [JotNode]

    var tag: String { raw["tag"].text }
    var variant: String { raw["variant"].text }
    var attrs: JotValue { raw["attrs"] }
    var aria: JotValue { raw["aria"] }
    var field: Int? { raw["field"].integer }
    var drag: Int? { raw["drag"]["id"].integer }
    var drop: Int? { raw["drop"]["id"].integer }
    var pager: Int? { raw["pager"].integer }
    var dismiss: Int? { raw["on"]["dismiss"]["event"].integer }
    var items: [JotNode] { children.filter { $0.tag != "slot" } }
    func slot(_ name: String) -> JotNode? { children.first { $0.tag == "slot" && $0.variant == name } }
    var event: Int? { raw["on"]["press"]["event"].integer }
    var label: String {
        [aria["label"], attrs["label"], attrs["name"]].map(\.text).first { !$0.isEmpty } ?? text
    }
    var text: String { Self.inlineText(raw) }

    private static func inlineText(_ n: JotValue) -> String {
        if case .string(let s) = n { return s }
        return n["content"].values.map(Self.inlineText).joined()
    }

    private static func pathKey(_ text: String) -> String {
        Data(text.utf8).base64EncodedString().replacingOccurrences(of: "/", with: "_")
    }

    // A draft notice can move a whole layout group between two edits.
    // Anchor its path to the first ordinary field within it. Stop at keyed
    // rows so reordering a list cannot change the identity of its container.
    private static func fieldAnchor(_ node: JotValue) -> String? {
        guard node["attrs"]["key"] == .null else { return nil }
        if node["tag"] == .string("field") {
            let name = node["attrs"]["name"].text
            return name.isEmpty || name.hasSuffix("[]") ? nil : name
        }
        for child in node["children"].values {
            if let name = fieldAnchor(child) { return name }
        }
        return nil
    }

    init(
        _ raw: JotValue, revision: Int, path: String = "", index: Int = 0,
        owner: Int? = nil, blocked: Bool = false, anchor: String? = nil
    ) {
        let attrs = raw["attrs"]
        let part =
            switch attrs["key"] {
            case .int(let key): "n\(key)"
            case .string(let key): "s" + Self.pathKey(key)
            case .null: if let anchor { "f" + Self.pathKey(anchor) } else { "i\(index)" }
            default: "i\(index)"
            }
        let kind = raw["tag"].text
        let fieldName = kind == "field" ? ":" + attrs["type"].text + ":" + attrs["name"].text : ""
        let id = path + "/" + part + ":" + kind + fieldName
        let form = raw["form"].integer ?? owner
        let disabled = blocked || attrs["disabled"] == .bool(true)
        self.id = id
        self.raw = raw
        self.revision = revision
        self.form = form
        self.disabled = disabled
        let items = (raw["children"] == .null ? raw["content"] : raw["children"]).values
        // A shared name cannot identify a particular sibling.
        var anchors: [Int: String] = [:]
        var names: [String: Int] = [:]
        if form != nil {
            for (i, child) in items.enumerated() {
                guard let name = Self.fieldAnchor(child) else { continue }
                anchors[i] = name
                names[name, default: 0] += 1
            }
        }
        children = items.enumerated().map { i, child in
            let anchor = anchors[i].flatMap { names[$0] == 1 ? $0 : nil }
            return JotNode(child, revision: revision, path: id, index: i, owner: form, blocked: disabled, anchor: anchor)
        }
    }

    func first(_ match: (JotNode) -> Bool) -> JotNode? {
        if match(self) { return self }
        for child in children {
            if let found = child.first(match) { return found }
        }
        return nil
    }

    func destinations(for source: JotNode) -> [JotNode] {
        let kind = source.raw["drag"]["kind"]
        var result: [JotNode] = []
        func collect(_ item: JotNode) {
            guard !item.disabled, item.id != source.id else { return }
            if item.drop != nil && item.raw["drop"]["kind"] == kind && !source.id.hasPrefix(item.id + "/") {
                result.append(item)
            }
            for child in item.items { collect(child) }
        }
        collect(self)
        return result
    }

    func effective(width: CGFloat) -> JotValue { raw.effective(width: width) }
}

extension JotValue {
    func effective(width: CGFloat) -> JotValue {
        var result = self["attrs"].object
        for (key, overrides) in self["responsive"].object {
            for item in overrides.values {
                if let min = item["min"].number, CGFloat(min) <= width { result[key] = item["value"] }
            }
        }
        return .object(result)
    }
}

// A native drag carries only an instance nonce and a frame handle.
// The typed application payload never enters the system pasteboard.
struct JotMove: Codable, Equatable, Sendable {
    let owner: UUID
    let revision: Int
    let source: Int
}

/// A service request is scoped to this session handle and operation.
struct JotServiceCall<Reply: Sendable>: Identifiable, Sendable {
    let id: String
    let resource: String
    let method: String
    let arguments: [JotValue]
    fileprivate let owner: UUID

    fileprivate init(_ item: JotValue, owner: UUID) {
        id = item["request"].text
        resource = item["resource"].text
        method = item["method"].text
        arguments = item["args"].values
        self.owner = owner
    }
}

typealias JotRead = JotServiceCall<JotReply>
typealias JotWrite = JotServiceCall<JotWriteReply>

enum JotReply: Sendable {
    case value(JotValue)
    case error(JotValue)
}

enum JotWriteReply: Sendable {
    case value(JotValue)
    case error(JotValue)
    case uncertain
}

/// Map declared methods to trusted app services. Return typed errors for
/// ordinary failures. Throwing reports an unexpected adapter failure.
typealias JotLoader = @MainActor (JotRead) async throws -> JotReply
typealias JotWriter = @MainActor (JotWrite) async throws -> JotWriteReply

/// A standalone screen and a group both have exactly one owner of service work.
/// Keep transport identity separate from screen-local drag and field bindings.
@MainActor @Observable
fileprivate final class JotOperations {
    let owner = UUID()
    private let loader: JotLoader?
    private let writer: JotWriter?
    @ObservationIgnored private var writeTasks: [String: Task<Void, Never>] = [:]
    private(set) var pendingWrites: [JotWrite] = []
    @ObservationIgnored private var tasks: [String: Task<Void, Never>] = [:]
    private(set) var pendingReads: [JotRead] = []
    private var failures = Set<String>()
    var loadFailed: Bool { !failures.isEmpty }
    @ObservationIgnored var dispatch: ((String, [String: JotValue]) -> Bool)?

    init(_ loader: JotLoader?, _ writer: JotWriter?) {
        self.loader = loader
        self.writer = writer
    }

    func sync(_ frame: JotValue) {
        syncReads(frame)
        syncWrites(frame)
    }

    private func apply(_ op: String, _ arguments: [String: JotValue]) -> Bool {
        dispatch?(op, arguments) ?? false
    }

    deinit {
        for task in tasks.values { task.cancel() }
        for task in writeTasks.values { task.cancel() }
    }

    private func syncReads(_ frame: JotValue) {
        if frame["reads"] == .null && pendingReads.isEmpty { return }
        pendingReads = frame["reads"].values.map { JotRead($0, owner: owner) }
        let live = Set(pendingReads.map(\.id))
        failures.formIntersection(live)
        for id in Array(tasks.keys) where !live.contains(id) {
            tasks.removeValue(forKey: id)?.cancel()
        }
        startReads()
    }

    private func startReads() {
        guard let loader else { return }
        for read in pendingReads where tasks[read.id] == nil {
            tasks[read.id] = Task { [weak self] in
                guard !Task.isCancelled else { return }
                do {
                    let result = try await loader(read)
                    guard !Task.isCancelled, let self else { return }
                    if !self.complete(read, with: result) { self.failures.insert(read.id) }
                } catch {
                    if !Task.isCancelled { self?.failures.insert(read.id) }
                }
            }
        }
    }

    private func syncWrites(_ frame: JotValue) {
        if frame["writes"] == .null && pendingWrites.isEmpty { return }
        pendingWrites = frame["writes"].values.map { JotWrite($0, owner: owner) }
        let live = Set(pendingWrites.map(\.id))
        for id in Array(writeTasks.keys) where !live.contains(id) {
            writeTasks.removeValue(forKey: id)?.cancel()
        }
        guard let writer else { return }
        for write in pendingWrites where writeTasks[write.id] == nil {
            writeTasks[write.id] = Task { [weak self] in
                guard !Task.isCancelled else { return }
                let result: JotWriteReply
                do { result = try await writer(write) }
                catch { result = .uncertain }
                guard !Task.isCancelled, let self else { return }
                if !self.complete(write, with: result) {
                    // The service might have committed even if we cannot
                    // validate its response. Never issue a duplicate write.
                    self.complete(write, with: .uncertain)
                }
            }
        }
    }

    @discardableResult
    func complete(_ write: JotWrite, with result: JotWriteReply) -> Bool {
        guard write.owner == owner, pendingWrites.contains(where: { $0.id == write.id }) else { return false }
        let request = JotValue.string(write.id)
        switch result {
        case .value(let value): return apply("confirm", ["request": request, "value": value])
        case .error(let error): return apply("decline", ["request": request, "error": error])
        case .uncertain: return apply("uncertain", ["request": request])
        }
    }

    func retryLoads() {
        guard loadFailed else { return }
        for id in failures { tasks.removeValue(forKey: id)?.cancel() }
        failures.removeAll()
        startReads()
    }

    @discardableResult
    func complete(_ read: JotRead, with result: JotReply) -> Bool {
        guard contains(read) else { return false }
        let request = JotValue.string(read.id)
        switch result {
        case .value(let value): return apply("resolve", ["request": request, "value": value])
        case .error(let error): return apply("reject", ["request": request, "error": error])
        }
    }

    func contains(_ read: JotRead) -> Bool {
        read.owner == owner && pendingReads.contains { $0.id == read.id }
    }
}

@MainActor @Observable
final class JotSession {
    private let model: JotModel?
    private var saveFile: URL?
    fileprivate let owner = UUID()
    private let onEffect: ((JotValue) -> Void)?
    private let ownServices: JotOperations?
    private let key: String?
    @ObservationIgnored fileprivate weak var group: JotSessionGroup?
    private var services: JotOperations? { ownServices ?? group?.services }
    private(set) var root: JotNode
    @ObservationIgnored private var uncertainRequest: String?
    private(set) var message: String? {
        didSet { uncertainRequest = nil }
    }
    private(set) var storageNotice: String?
    private(set) var focusRequest: String?
    private(set) var sessionActive: Bool?

    init(saveFile: URL? = nil, scopeBySchema: Bool = false, upgrade: ((JotValue) -> JotValue)? = nil,
         load: JotLoader? = nil, write: JotWriter? = nil, onEffect: ((JotValue) -> Void)? = nil) throws {
        let model = try JotModel()
        self.model = model
        self.saveFile = saveFile
        self.onEffect = onEffect
        key = nil
        let operations = JotOperations(load, write)
        ownServices = operations
        var initial = try model.send("view")
        root = try Self.decode(initial, owner: owner)
        if case .bool(let active) = initial["session"]["active"] {
            sessionActive = active
            self.saveFile = nil
            if saveFile != nil { storageNotice = "This account screen uses in-memory storage." }
        } else if scopeBySchema, let saveFile {
            // Preview builds use exact source schemas. A new build can save
            // independently without deleting or rewriting another version.
            if let snapshot = try? model.send("save"),
               case .string(let schema) = snapshot["saved"]["schema"], !schema.isEmpty {
                let key = Data(schema.utf8).base64EncodedString().replacingOccurrences(of: "/", with: "_")
                self.saveFile = saveFile.deletingLastPathComponent()
                    .appending(path: "session-" + key + ".json")
            } else {
                self.saveFile = nil
                storageNotice = "Couldn’t open local storage. Changes stay in memory."
            }
        }
        if let file = self.saveFile, FileManager.default.fileExists(atPath: file.path) {
            do {
                let snapshot = try JSONDecoder().decode(JotValue.self, from: Data(contentsOf: file))
                let restored = try model.send("restore", ["saved": upgrade?(snapshot) ?? snapshot])
                root = try Self.decode(restored, owner: owner)
                initial = restored
            } catch {
                self.saveFile = nil
                storageNotice = "Couldn’t restore your last session. The saved file is unchanged. New edits stay in memory."
            }
        }
        operations.dispatch = { [weak self] in self?.apply($0, $1) ?? false }
        operations.sync(initial)
    }

    fileprivate init(_ page: JotValue, key: String) throws {
        self.key = key
        model = nil
        ownServices = nil
        onEffect = nil
        root = try Self.decode(page, owner: owner)
        if case .bool(let active) = page["session"]["active"] { sessionActive = active }
    }

    var pendingReads: [JotRead] { services?.pendingReads ?? [] }
    var pendingWrites: [JotWrite] { services?.pendingWrites ?? [] }
    var loadFailed: Bool { services?.loadFailed ?? false }

    func retryLoads() { services?.retryLoads() }

    @discardableResult
    func complete(_ read: JotRead, with result: JotReply) -> Bool {
        services?.complete(read, with: result) ?? false
    }

    @discardableResult
    func complete(_ write: JotWrite, with result: JotWriteReply) -> Bool {
        services?.complete(write, with: result) ?? false
    }

    @discardableResult
    func refresh(_ resource: String) -> Bool {
        apply("refresh", ["resource": .string(resource)])
    }

    fileprivate static func decode(_ reply: JotValue, owner: UUID) throws -> JotNode {
        guard reply["ok"] == .bool(true) || reply["error"]["code"] == .string("validation")
            || reply["error"]["code"] == .string("session-start-failed"),
            let revision = reply["revision"].integer, reply["view"]["jotl"] == .string("0.6"),
            case .array = reply["view"]["children"]
        else { throw JotFailure.invalidResponse }
        // Retired SwiftUI bindings must never resolve to an editor in the next account.
        // Two windows can have equal keys, generations and event revisions.
        let screen = "/screen/" + owner.uuidString
        let prefix = reply["session"]["generation"].integer.map { "/session/\($0)" } ?? ""
        return JotNode(reply["view"], revision: revision, path: screen + prefix)
    }

    private func save(to url: URL) {
        guard let model else { return }
        do {
            let reply = try model.send("save")
            guard reply["ok"] == .bool(true) else { throw JotFailure.invalidResponse }
            let data = try JSONEncoder().encode(reply["saved"])
            try FileManager.default.createDirectory(
                at: url.deletingLastPathComponent(), withIntermediateDirectories: true)
            try data.write(to: url, options: .atomic)
            storageNotice = nil
        } catch {
            saveFile = nil
            storageNotice = "Couldn’t save on this device. Changes stay in memory."
        }
    }

    @discardableResult
    private func apply(_ op: String, _ args: [String: JotValue]) -> Bool {
        do {
            if let key { return group?.send(key: key, op: op, args: args) ?? false }
            guard let model else { return false }
            let revision = root.revision
            var request = args
            let replyToRead = op == "resolve" || op == "reject"
            let replyToWrite = op == "confirm" || op == "decline" || op == "uncertain"
            if !replyToRead && !replyToWrite { request["revision"] = .int(revision) }
            let reply = try model.send(op, request)
            let ok = reply["ok"] == .bool(true)
            focusRequest = nil
            let locked = reply["error"]["code"] == .string("session-start-failed")
            guard ok || locked || reply["error"]["code"] == .string("validation") else {
                if !replyToRead && !replyToWrite { message = reply["error"].issue }
                return false
            }
            let updated = try Self.decode(reply, owner: owner)
            ownServices?.sync(reply)
            receive(reply, root: updated, op: op)
            if ok, !replyToRead, pendingWrites.isEmpty, op != "refresh", op != "props", revision != root.revision, let saveFile {
                save(to: saveFile)
            }
            effect(reply, using: onEffect)
            return ok
        } catch {
            message = error.localizedDescription
            return false
        }
    }

    fileprivate func fail(_ reason: String?) {
        focusRequest = nil
        message = reason
    }

    fileprivate func receive(_ reply: JotValue, root: JotNode, op: String, uncertain: String? = nil) {
        self.root = root
        focusRequest = nil
        if case .bool(let active) = reply["session"]["active"] { sessionActive = active }
        if reply["error"]["code"] == .string("session-start-failed") {
            message = reply["error"].issue
            return
        }
        let hidden = reply["error"]["detail"].values.filter { $0["field"] == .null }
        if let issue = reply["actionError"].issue {
            message = issue
            if reply["actionError"]["code"] == .string("write-uncertain") { uncertainRequest = uncertain }
        } else if !hidden.isEmpty {
            message = hidden.map {
                $0["name"].text + " — " + ($0["error"].issue ?? "Check this value.")
            }.joined(separator: " ")
        } else if ["edit", "press", "submit", "page", "drop", "session"].contains(op) {
            message = nil
        }
        if let field = reply["focus"].integer { focusRequest = root.first { $0.field == field }?.id }
    }

    fileprivate func acknowledge(_ write: JotWrite) -> Bool {
        guard uncertainRequest == write.id else { return false }
        message = nil
        return true
    }

    fileprivate func effect(_ reply: JotValue, using handle: ((JotValue) -> Void)?) {
        guard reply["effect"] != .null else { return }
        if let handle { handle(reply["effect"]) }
        else { message = "This action needs a host adapter." }
    }

    /// Use the revision captured at the start of a delayed operation.
    @discardableResult
    func replaceProps(_ values: [String: JotValue], revision: Int? = nil) -> Bool {
        if let revision, revision != root.revision { return false }
        return apply("props", ["values": .object(values)])
    }

    /// The authenticated host owns this signal. A new active session replaces the previous one.
    @discardableResult
    func changeSession(active: Bool) -> Bool {
        apply("session", ["active": .bool(active)])
    }

    // Native chrome can outlive the revision that supplied a button. Resolve
    // its part again at dispatch time, and never guess between repeated rows.
    func navigationButton(_ part: String) -> JotNode? {
        guard !part.isEmpty else { return nil }
        var match: JotNode?
        func visit(_ node: JotNode) -> Bool {
            if node.tag == "button", node.attrs["part"].text == part {
                guard match == nil else { return false }
                match = node
            }
            return node.items.allSatisfy(visit)
        }
        guard visit(root), match?.event != nil else { return nil }
        return match
    }

    @discardableResult
    func press(_ node: JotNode) -> Bool {
        guard node.revision == root.revision, !node.disabled, let event = node.event,
            root.first({ $0.id == node.id })?.event == event
        else { return false }
        return apply("press", ["event": .int(event)])
    }

    func transfer(_ node: JotNode) -> JotMove? {
        guard root.revision == node.revision, !node.disabled, let source = node.drag,
              root.first({ $0.id == node.id })?.drag == source else { return nil }
        return JotMove(owner: owner, revision: root.revision, source: source)
    }

    @discardableResult
    func drop(_ move: JotMove, onto destination: JotNode) -> Bool {
        guard move.owner == owner, move.revision == root.revision, destination.revision == root.revision,
              let target = destination.drop, !destination.disabled,
              let source = root.first({ $0.drag == move.source }), !source.disabled,
              root.destinations(for: source).contains(where: { $0.id == destination.id && $0.drop == target })
        else { return false }
        return apply("drop", ["source": .int(move.source), "target": .int(target)])
    }

    @discardableResult
    func page(_ node: JotNode, to page: Int) -> Bool {
        guard node.revision == root.revision, !node.disabled, let pager = node.pager,
              let count = node.attrs["pages"].integer, page > 0, page <= count,
              root.first({ $0.id == node.id })?.pager == pager else { return false }
        return apply("page", ["pager": .int(pager), "page": .int(page)])
    }

    @discardableResult
    func dismissToast(_ node: JotNode) -> Bool {
        guard node.tag == "toast", !node.disabled, node.revision == root.revision,
              let current = root.first({ $0.id == node.id }), current.dismiss == node.dismiss
        else { return false }
        guard let event = current.dismiss else { return true }
        return apply("press", ["event": .int(event)])
    }

    /// Resolve by path on every edit. A binding can receive several keystrokes before the
    /// next SwiftUI update. A previously used numeric handle might now belong to another row.
    @discardableResult
    func edit(_ id: String, value: JotValue, fromTextField: Bool = false) -> Bool {
        guard let n = root.first({ $0.id == id }), let field = n.field, !n.disabled,
            n.attrs["readonly"] != .bool(true)
        else { return false }
        // SwiftUI can echo the last committed value on focus, marking text and
        // resigning the field. Compare against the live row, even before a redraw.
        if fromTextField {
            let previous = n.attrs["value"]
            if case .string(let text) = value {
                if previous.text.utf8.elementsEqual(text.utf8) { return true }
            } else if previous == value { return true }
        }
        return apply("edit", ["field": .int(field), "value": value])
    }

    func focus(_ id: String, active: Bool) {
        guard let n = root.first({ $0.id == id }), let field = n.field, !n.disabled,
            !active || n.raw["on"]["focus"] != .null
        else { return }
        apply(active ? "focus" : "blur", ["field": .int(field)])
    }

    func submit(from id: String) {
        guard let n = root.first({ $0.id == id }), !n.disabled, let form = n.form else { return }
        apply("submit", ["form": .int(form)])
    }
}

/// Capture before starting a poll. A fresh watch on the same resource must
/// never receive an old reply, even if two windows use identical labels.
struct JotWatch: Equatable, Sendable {
    fileprivate let owner: UUID
    fileprivate let ticket: JotValue
    let resource: String
}

/// Capture before delayed work. A different screen revision, session or
/// window cannot accept this target's status, even under the same account.
struct JotWireTarget: Equatable, Sendable {
    fileprivate let owner: UUID
    fileprivate let generation: Int
    fileprivate let revision: Int
    let screen: String
    let resource: String
}

/// Publish only user-facing errors and the state of each outstanding edit.
/// Credentials, request IDs and command payloads stay in the host.
struct JotWireStatus: Equatable, Sendable {
    enum State: String, Sendable { case connecting, offline, live, saving, error }
    enum ID: Equatable, Sendable {
        case int(Int), string(String)
        fileprivate var value: JotValue {
            switch self {
            case .int(let id): .int(id)
            case .string(let id): .string(id)
            }
        }
    }
    enum Change: Equatable, Sendable {
        case queued(ID), blocked(ID, reason: String), confirming(ID)
        fileprivate var value: JotValue {
            let (id, state, reason) = switch self {
            case .queued(let id): (id, "queued", "")
            case .blocked(let id, let reason): (id, "blocked", reason)
            case .confirming(let id): (id, "confirming", "")
            }
            return .object(["id": id.value, "state": .string(state), "reason": .string(reason)])
        }
    }

    var status: State
    var error: String = ""
    var changes: [Change] = []

    fileprivate var value: JotValue {
        .object(["status": .string(status.rawValue), "error": .string(error),
                 "changes": .array(changes.map(\.value))])
    }
}

/// One committed local JotScript action. The bound store validates the
/// application-specific draft schema and decides what may reach disk.
enum JotWireIntent: Equatable, Sendable {
    case draft(JotValue)
    case enqueue(JotValue)
    case discard(JotValue)
    case leave

    static func validResource(_ name: String) -> Bool {
        name.range(of: #"\A[A-Za-z_][A-Za-z0-9_]*\.[A-Za-z_][A-Za-z0-9_]*\z"#, options: .regularExpression) != nil
    }

    init?(_ value: JotValue) {
        guard case .string(let resource) = value["resource"], Self.validResource(resource),
              case .string(let action) = value["action"],
              value.object.count == (action == "leave" ? 2 : 3) else { return nil }
        if action == "leave" { self = .leave; return }
        let row = value["draft"]
        let id = action == "discard" ? value["id"] : row["id"]
        switch id {
        case .int(let key) where Int32(exactly: key) != nil: break
        case .string(let key) where !key.isEmpty: break
        default: return nil
        }
        switch action {
        case "draft": self = .draft(row)
        case "enqueue": self = .enqueue(row)
        case "discard": self = .discard(id)
        default: return nil
        }
    }
}

/// Hold one group for the lifetime of the authenticated workspace. A screen
/// borrows its group weakly. Logging out invalidates every retained binding.
@MainActor @Observable
final class JotSessionGroup {
    private let model: JotModel
    fileprivate let services: JotOperations
    private let onEffect: ((String, JotValue) -> Void)?
    private let owner = UUID()
    private var generation: Int?
    private var observations: [JotValue] = []
    /// Runs after an accepted operation while its committed frame is current.
    /// A wire callback may replace inputs or switch sessions first.
    @ObservationIgnored var onResponse: ((JotValue, JotValue) -> Void)?
    @ObservationIgnored private var wireHandlers: [String: [String: (JotWireIntent) -> Void]] = [:]
    let screens: [String: JotSession]
    // A parked workspace keeps its model, but no longer accepts UI input.
    var inputSuspended = false
    private(set) var sessionActive: Bool
    private(set) var revision: Int
    private(set) var message: String?

    init(load: JotLoader? = nil, write: JotWriter? = nil,
         onEffect: ((String, JotValue) -> Void)? = nil) throws {
        let model = try JotModel()
        let initial = try model.send("view")
        let (revision, active, pages) = try Self.decode(initial)
        guard initial["ok"] == .bool(true) else { throw JotFailure.invalidResponse }
        self.model = model
        self.revision = revision
        self.sessionActive = active
        generation = initial["session"]["generation"].integer
        observations = initial["observations"].values
        self.onEffect = onEffect
        services = JotOperations(load, write)
        var children: [String: JotSession] = [:]
        for (key, page) in pages { children[key] = try JotSession(page, key: key) }
        screens = children
        for screen in screens.values { screen.group = self }
        services.dispatch = { [weak self] in self?.perform($0, $1) ?? false }
        services.sync(initial)
    }

    subscript(key: String) -> JotSession? { screens[key] }

    var pendingReads: [JotRead] { services.pendingReads }
    var pendingWrites: [JotWrite] { services.pendingWrites }
    var loadFailed: Bool { services.loadFailed }

    func retryLoads() { services.retryLoads() }

    /// Bind once per active session. Session replacement revokes all bindings,
    /// even when the new account uses the same screen and resource names.
    func bindWire(screen: String, resource: String, _ receive: @escaping (JotWireIntent) -> Void) throws {
        guard sessionActive, generation != nil, screens[screen] != nil, JotWireIntent.validResource(resource),
              wireHandlers[screen]?[resource] == nil else { throw JotFailure.unavailable }
        wireHandlers[screen, default: [:]][resource] = receive
    }

    func wireTarget(screen: String, resource: String) -> JotWireTarget? {
        guard sessionActive, let generation, let revision = screens[screen]?.root.revision,
              JotWireIntent.validResource(resource) else { return nil }
        return JotWireTarget(owner: owner, generation: generation, revision: revision,
                             screen: screen, resource: resource)
    }

    /// Rust checks both the status and any accompanying typed inputs before
    /// committing a single screen update. A status refresh emits no intent.
    @discardableResult
    func updateWire(_ target: JotWireTarget, status: JotWireStatus, props: [String: JotValue]? = nil) -> Bool {
        guard wireTarget(screen: target.screen, resource: target.resource) == target else { return false }
        var args: [String: JotValue] = [
            "generation": .int(target.generation), "resource": .string(target.resource), "values": status.value,
        ]
        if let props { args["props"] = .object(props) }
        return send(key: target.screen, op: "wireStatus", args: args)
    }

    /// Opt into an authorized read continuation on a request_observed endpoint.
    /// The trusted host supplies values only. Rust validates the schema and
    /// advances the cursor atomically with every subscribing screen.
    @discardableResult
    func observe(_ read: JotRead, scope: String, layout: String, cursor: Int, value: JotValue) -> Bool {
        guard sessionActive, let generation, services.contains(read) else { return false }
        return perform("observe", ["request": .string(read.id), "generation": .int(generation),
                                   "scope": .string(scope), "layout": .string(layout),
                                   "cursor": .int(cursor), "value": value])
    }

    /// A resource alone can address a continuation only when unambiguous.
    private func observation(resource: String) -> JotValue? {
        guard sessionActive, let generation else { return nil }
        let rows = observations.filter { $0["resource"].text == resource }
        guard rows.count == 1, rows[0]["watch"]["generation"].integer == generation else { return nil }
        return rows[0]
    }

    func cursor(resource: String) -> Int? {
        observation(resource: resource)?["cursor"].integer
    }

    func watch(resource: String) -> JotWatch? {
        guard let row = observation(resource: resource) else { return nil }
        return JotWatch(owner: owner, ticket: row["watch"], resource: resource)
    }

    @discardableResult
    func update(_ watch: JotWatch, cursor: Int, value: JotValue) -> Bool {
        guard self.watch(resource: watch.resource) == watch else { return false }
        return perform("update", ["watch": watch.ticket, "cursor": .int(cursor), "value": value])
    }

    /// For synchronous updates only. Retain the watch across an await.
    @discardableResult
    func update(resource: String, cursor: Int, value: JotValue) -> Bool {
        guard let watch = watch(resource: resource) else { return false }
        return update(watch, cursor: cursor, value: value)
    }

    /// After checking the server receipt and installing its snapshot, clear
    /// only the matching warning. This never confirms a pending write.
    @discardableResult
    func acknowledgeWrite(_ write: JotWrite) -> Bool {
        guard write.owner == services.owner else { return false }
        return screens.values.contains { $0.acknowledge(write) }
    }

    @discardableResult
    func complete(_ read: JotRead, with result: JotReply) -> Bool {
        services.complete(read, with: result)
    }

    @discardableResult
    func complete(_ write: JotWrite, with result: JotWriteReply) -> Bool {
        services.complete(write, with: result)
    }

    @discardableResult
    func changeSession(active: Bool) -> Bool {
        perform("session", ["active": .bool(active), "revision": .int(revision)])
    }

    fileprivate func send(key: String, op: String, args: [String: JotValue]) -> Bool {
        guard !inputSuspended, let screen = screens[key] else { return false }
        if op == "session" { return changeSession(active: args["active"] == .bool(true)) }
        var request = args
        request["op"] = .string(op)
        request["revision"] = .int(screen.root.revision)
        return perform("screen", ["screen": .string(key), "message": .object(request)], target: key, action: op)
    }

    private static func decode(_ frame: JotValue) throws -> (Int, Bool, [String: JotValue]) {
        guard let revision = frame["revision"].integer, case .bool(let active) = frame["session"]["active"],
              case .array = frame["reads"], case .array = frame["writes"],
              case .object(let pages) = frame["screens"], !pages.isEmpty,
              pages.values.allSatisfy({ $0["session"]["active"] == .bool(active) })
        else { throw JotFailure.invalidResponse }
        return (revision, active, pages)
    }

    private func perform(_ op: String, _ args: [String: JotValue], target: String? = nil,
                         action: String = "view") -> Bool {
        do {
            let frame = try model.send(op, args)
            let (revision, active, pages) = try Self.decode(frame)
            let ok = frame["ok"] == .bool(true)
            guard ok || (!active && frame["error"]["code"] == .string("session-start-failed")) else {
                // A rejected status is a host error. Replacing the editor's
                // warning here would retire an unrelated outstanding receipt.
                if let target, action != "wireStatus" { screens[target]?.fail(frame["error"].issue) }
                if op == "session" { message = frame["error"].issue }
                return false
            }
            // Validate every page before touching published state. There is
            // no suspension or host callback between the first and last view.
            guard pages.keys.count == screens.count else { throw JotFailure.invalidResponse }
            var updates: [(String, JotSession, JotValue, JotNode, String)] = []
            for (key, page) in pages {
                guard let screen = screens[key] else { throw JotFailure.invalidResponse }
                let root = try JotSession.decode(page, owner: screen.owner)
                if target == key || op == "session" || root.revision != screen.root.revision ||
                    root.id != screen.root.id || page["actionError"] != .null ||
                    page["error"] != .null || page["effect"] != .null {
                    let event = op == "session" ? op : target == key ? action : "view"
                    updates.append((key, screen, page, root, event))
                }
            }
            self.revision = revision
            sessionActive = active
            if !active || generation != frame["session"]["generation"].integer { wireHandlers.removeAll() }
            generation = frame["session"]["generation"].integer
            observations = frame["observations"].values
            message = frame["error"].issue
            for (_, screen, page, root, action) in updates {
                screen.receive(page, root: root, op: action, uncertain: op == "uncertain" ? args["request"]?.text : nil)
                if !ok { screen.fail(message) }
            }
            services.sync(frame)
            let accepted = ok && (target.map { pages[$0]?["ok"] == .bool(true) } ?? true)
            // Only the initiating screen may emit an intent. Never infer one
            // from a sibling's rendered view, a refresh or a server reply.
            if accepted, op == "screen", sessionActive, self.revision == revision,
               let target, let page = pages[target], page["error"] == .null, page["actionError"] == .null,
               case .string(let resource) = page["wire"]["resource"],
               let receive = wireHandlers[target]?[resource], let intent = JotWireIntent(page["wire"]) {
                receive(intent)
            }
            if accepted, self.revision == revision, let onResponse {
                var request = args
                request["op"] = .string(op)
                onResponse(.object(request), frame)
            }
            // The host may have switched sessions or replaced screen inputs.
            for (key, screen, page, _, _) in updates where self.revision == revision && page["effect"] != .null {
                screen.effect(page, using: onEffect.map { handler in { handler(key, $0) } })
            }
            return accepted
        } catch {
            message = error.localizedDescription
            if let target, action != "wireStatus" { screens[target]?.fail(message) }
            return false
        }
    }
}

/// A single local JotWire decision against an owner's durable outbox.
/// Build a fresh value after each await. Only the host chooses operations.
/// Never pass a server message as the operation or persist its whole response.
@MainActor
struct JotWireOutbox {
    struct Pending {
        let request: String
        let draft: JotValue
    }

    struct Rejection: LocalizedError {
        let message: String
        var errorDescription: String? { message }
    }

    enum Recovery: Equatable {
        case refresh(Int), wait, done, refused
    }

    let model: JotModel
    let scope: String
    let items: [JotValue]
    let pending: Pending?

    func step(_ action: String, _ fields: [String: JotValue] = [:]) throws -> JotValue {
        var input = fields
        input["scope"] = .string(scope)
        input["items"] = .array(items)
        input["action"] = .string(action)
        if let pending {
            input["pending"] = .object(["request": .string(pending.request), "draft": pending.draft])
        }
        let result = try model.send("outbox", input)
        if result["ok"] == .bool(false), case .string(let message) = result["error"] {
            throw Rejection(message: message)
        }
        guard result["ok"] == .bool(true), case .array = result["items"] else {
            throw JotFailure.invalidResponse
        }
        return result
    }

    func retryDelay(failures: Int) throws -> Int {
        guard let ms = try step("retry", ["failures": .int(failures)])["delayMs"].integer else {
            throw JotFailure.invalidResponse
        }
        return ms
    }

    /// Save the returned request ID and original draft before sending this body.
    /// Rust checks the projection and chooses whether to reuse an interrupted ID.
    func stage(draft: JotValue, command: JotValue) throws -> JotValue {
        let result = try step("stage", ["draft": draft, "command": command,
                                       "request": .string(UUID().uuidString)])
        guard result["status"] == .string("staged"), result["manual"]["command"] == command,
              !result["manual"]["request"].text.isEmpty else { throw JotFailure.invalidResponse }
        return result["manual"]
    }

    /// Use only to check a receipt. Automatic delivery requires a separate enqueue.
    func receiptBody() throws -> JotValue {
        guard let pending else { throw JotFailure.invalidResponse }
        let body = try step("pending")["manual"]
        guard body["request"] == .string(pending.request), case .object = body["command"] else {
            throw JotFailure.invalidResponse
        }
        return body
    }

    /// Only a matching result or a definitive refusal can settle this save.
    /// An ambiguous reply must be recovered using the original receipt.
    func verify(request: String, reply: JotValue) throws {
        let result = try step("verify", ["request": .string(request), "reply": reply])
        guard result["status"] == .string(reply["error"] == .null ? "done" : "refused")
        else { throw JotFailure.invalidResponse }
    }

    /// On refresh, install an authorized snapshot then call again with its cursor.
    func recover(request: String, receipt: JotValue, observed: Int?) throws -> Recovery {
        let result = try step("recover", ["request": .string(request), "receipt": receipt,
                                         "observed": observed.map(JotValue.int) ?? .null])
        switch result["status"] {
        case .string("done"): return .done
        case .string("wait"): return .wait
        case .string("refused"): return .refused
        case .string("refresh"):
            guard let cursor = result["cursor"].integer else { throw JotFailure.invalidResponse }
            return .refresh(cursor)
        default: throw JotFailure.invalidResponse
        }
    }

    /// Clear a draft only if Rust confirms it still represents this exact save.
    func shouldClearDraft(request: String, applied: Bool, draft: JotValue?) throws -> Bool {
        let result = try step("settle", ["request": .string(request), "applied": .bool(applied),
                                        "draft": draft ?? .null])
        guard case .bool(let clear) = result["clearDraft"] else { throw JotFailure.invalidResponse }
        return clear
    }
}
