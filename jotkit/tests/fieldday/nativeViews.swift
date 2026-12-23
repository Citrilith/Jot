import Foundation

/// No network, UI or user defaults. Test the Apple document validator and
/// controller, including delayed responses and a disposable receipt file.
@main @MainActor
struct NativeViews {
    static let policy = JotRemotePage.Policy(root: "/desk", actions: ["book"], inputs: ["name"], updates: nil)
    static let title = #"{"tag":"heading","variant":"1","content":["Today"]}"#
    static let field = #"{"tag":"field","attrs":{"name":"name","label":"Name"}}"#
    static func form(_ contents: String, _ path: String = "/desk/book") -> String {
        #"{"tag":"form","on":{"submit":{"action":"post","args":["\#(path)",1,0]}},"children":[\#(contents)]}"#
    }

    static func make(_ node: String = title, path: String = "/desk", theme: String = "{}",
                     version: Int = 1, revision: String = "a") -> JotValue {
        let json = """
        {"path":"\(path)", "version":\(version),"revision":"\(String(repeating: revision,count:64))",
         "styles":\(theme),"document":{"jotl":"0.6","children":[\(node)]}}
        """
        return try! JSONDecoder().decode(JotValue.self, from: Data(json.utf8))
    }

    static func main() async throws {
        let purpose = JotFieldPurpose.resolve
        precondition(purpose("text", "username") == .username)
        precondition(purpose("email", "username") == .username)
        precondition(purpose("email", "") == .email)
        precondition(purpose("email", "off") == nil)
        precondition(purpose("password", "") == .password)
        precondition(purpose("password", "current-password") == .password)
        precondition(purpose("password", "new-password") == .newPassword)
        precondition(purpose("password", "off") == nil)
        precondition(purpose("text", "current-password") == nil)
        precondition(purpose("text", "new-password") == nil)
        let valid = make(form(field))
        let legacy = try JotRemotePage(valid, policy: policy)
        precondition(legacy.scenes.isEmpty && legacy.atlas == nil && legacy.artwork == nil)
        try await visuals()
        try await tabNavigation()
        try await presentations()
        await switchEvents()
        for bad in [
            make(path: "//elsewhere"), make(path: "/desk?x=1&x=2"), make(path: "/desk?next=..%2f"),
            make(version: 2), make(revision: "z"), make(theme: #"{"page":{"size":-1}}"#),
            make(theme: #"{"page":{"background":"url(external)"}}"#),
            make(#"{"tag":"script","content":["unsafe"]}"#),
            make(#"{"tag":"link","attrs":{"url":"https://elsewhere"},"content":["Open"]}"#),
            make(form(field, "/desk/delete")), make(form(field, "/desk/login")),
            make(field), make(form(field + "," + field)),
            make(form(#"{"tag":"field","attrs":{"name":"name","label":"Name","type":"password"}}"#)),
            make(form(form(field))),
            make(Array(repeating: #"{"tag":"text","attrs":{"key":3},"content":["Hi"]}"#, count:2).joined(separator:",")),
            make(Array(repeating:title,count:2049).joined(separator:",")),
            make((0..<33).reduce(title) { node,_ in #"{"tag":"flex","children":[\#(node)]}"# })
        ] {
            precondition((try? JotRemotePage(bad, policy: policy)) == nil)
        }

        var count = 0
        var writes: [JotValue] = []
        var delayed: CheckedContinuation<JotValue,Never>?
        let session = JotRemoteSession(policy:policy) { query, body, poll, revision in
            precondition(revision == nil)
            count += 1
            if let body {
                writes.append(body)
                if writes.count == 1 { throw URLError(.networkConnectionLost) }
            }
            if query == "?page=unsupported" { return make(version:2) }
            if poll { return await withCheckedContinuation { delayed = $0 } }
            return make(path:"/desk"+query)
        }
        await session.load()
        let original = session.page
        precondition(original != nil)
        let poll = Task { await session.load(poll:true) }
        while delayed == nil { await Task.yield() }
        session.dirty = true
        delayed?.resume(returning:make(revision:"b"))
        await poll.value
        await session.load(poll:true)
        precondition(session.page == original && count == 2 && session.dirty)
        session.dirty = false
        await session.load("/desk?page=unsupported")
        precondition(session.page == original && !session.issue.isEmpty)
        await session.load("/desk?page=tickets")
        precondition(session.history == ["/desk"])
        await session.back()
        precondition(session.history.isEmpty && session.page == original)
        // iOS can pop a single screen or jump several levels via a long press.
        let desk = "/desk?page=organizer", editor = "/desk?page=edit&id=1"
        await session.load(desk)
        await session.load(editor)
        precondition(session.navigationPath == [desk, editor])
        await session.back(to: 5)
        precondition(session.navigationPath == [desk, editor])
        await session.back(to: 0)
        precondition(session.navigationPath.isEmpty && session.page == original)
        await session.load(desk)
        await session.load(editor)
        await session.load(desk)
        precondition(session.navigationPath == [desk] && session.history == ["/desk"])
        await session.load("/desk")
        precondition(session.navigationPath.isEmpty)
        await session.submit(path:"/desk/delete", id:1, version:0, fields:[:])
        precondition(writes.isEmpty)
        await session.submit(path:"/desk/book", id:1, version:0, fields:["name":"Riley"])
        precondition(writes.count == 1 && session.retryBody != nil)
        await session.load()
        await session.retry()
        precondition(writes.count == 2 && writes[0] == writes[1] && writes[0]["request"].text.count == 48)
        precondition(session.retryBody == nil && session.issue.isEmpty)
        delayed = nil
        let late = Task { await session.load(poll:true) }
        while delayed == nil { await Task.yield() }
        session.retire()
        delayed?.resume(returning:make(revision:"e"))
        await late.value
        precondition(session.page == nil)
        await notifications()
        try await receipts()
        print("Remote screen restrictions, late responses, editing, retry and session changes passed.")
    }

    static func receipts() async throws {
        let folder = FileManager.default.temporaryDirectory.appending(path: UUID().uuidString)
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: false)
        defer { try? FileManager.default.removeItem(at: folder) }
        let file = folder.appending(path: "pending")
        let marker = try JotStorage(file: file, limit: 48)
        let policy = JotRemotePage.Policy(root: "/desk", actions: ["book", "find"], inputs: ["name"], updates: .notify)
        var reads = 0, writes = 0
        var request = ""
        var delayed: CheckedContinuation<Bool, Never>?
        let tracker = JotRemoteSession.Receipts(paths: ["/desk/book"], marker: marker) { id in
            precondition(id == request)
            reads += 1
            switch reads {
            case 1: return false // The original POST may still be in flight.
            case 2: throw URLError(.timedOut)
            case 3: return true
            default: return await withCheckedContinuation { delayed = $0 }
            }
        }
        let session = JotRemoteSession(policy: policy, receipts: tracker) { _, body, _, _ in
            guard let body else { return make(form(field)) }
            if body["path"] == .string("/desk/find") {
                precondition(marker.bytes == nil)
                return make(form(field))
            }
            writes += 1
            request = body["request"].text
            precondition(request.utf8.count == 48 && marker.bytes == Data(request.utf8))
            switch writes {
            case 1: throw URLError(.networkConnectionLost)
            case 2, 3: throw JotRemoteSession.VersionExpired()
            default: return make()
            }
        }
        await session.load()
        await session.submit(path: "/desk/find", id: 1, version: 0, fields: ["name":"Private"])
        session.dirty = true
        await session.submit(path: "/desk/book", id: 1, version: 0, fields: ["name":"Private"])
        let original = request
        await session.retry()
        precondition(writes == 2 && request == original && reads == 1)
        precondition(session.confirmation == .unconfirmed && session.canCheckConfirmation)
        precondition(session.dirty && session.retryBody == nil && session.update == .required)
        await session.checkConfirmation()
        precondition(reads == 2 && session.canCheckConfirmation && tracker.pending == original)
        await session.applyUpdate(.required, discard: true)
        session.dirty = true
        await session.submit(path: "/desk/book", id: 1, version: 0, fields: [:])
        precondition(writes == 2) // Don't overwrite a pending request.
        await session.checkConfirmation()
        precondition(session.confirmation == .applied && session.dirty && tracker.pending == nil)
        session.dismissConfirmation()
        // A first-attempt 409 never dispatched. Preserve the edit without
        // checking a receipt or allowing another POST to the expired page.
        await session.submit(path: "/desk/book", id: 1, version: 0, fields: [:])
        await session.submit(path: "/desk/book", id: 1, version: 0, fields: [:])
        precondition(writes == 3 && reads == 3 && tracker.pending == nil && session.dirty)
        await session.applyUpdate(.required, discard: true)
        await session.submit(path: "/desk/book", id: 1, version: 0, fields: [:])
        precondition(writes == 4 && tracker.pending == nil && session.confirmation == nil)
        session.retire()

        // A reply that arrives after session retirement must not affect
        // the next sign-in, even when both access the same scoped file.
        try tracker.begin(request)
        let resumed = JotRemoteSession(policy: policy, receipts: tracker) { _,_,_,_ in make() }
        let loading = Task { await resumed.load() }
        while delayed == nil { await Task.yield() }
        resumed.retire()
        delayed?.resume(returning: true)
        await loading.value
        precondition(tracker.pending == request && resumed.confirmation == nil)
        try resumed.forgetConfirmation()
        precondition(marker.bytes == nil && !FileManager.default.fileExists(atPath: file.path))
        print("PASS  Lost replies, late confirmation, expired layouts, storage and draft protection")
    }

    static func switchEvents() async {
        var requests = 0
        var delayed: CheckedContinuation<JotValue, Never>?
        let desk = JotRemoteSession(policy: policy) { query, _, poll, _ in
            requests += 1
            if poll { return await withCheckedContinuation { delayed = $0 } }
            return make(form(field), path: "/desk" + query)
        }
        let event = JotRemoteSession(policy: policy) { _, _, _, _ in
            var raw = make(form(field)).object
            raw["transient"] = .bool(true)
            return .object(raw)
        }
        await desk.load()
        await desk.load("/desk?page=edit")
        let original = desk.page
        let path = desk.navigationPath
        let old = desk.form
        old.drafts.edits["name"] = "Unsent"
        old.errors["name"] = "Check this name"
        desk.dirty = true
        desk.suspendForEventSwitch()
        old.drafts.edits["name"] = "Late input"
        await desk.load()
        await desk.submit(path: "/desk/book", id: 1, version: 0, fields: ["name": "Late submit"])
        precondition(requests == 2)
        await event.load()
        precondition(event.form.drafts.edits.isEmpty && event.form.errors.isEmpty)
        event.suspendForEventSwitch()
        precondition(event.page == nil && event.navigationPath.isEmpty)
        desk.resumeAfterEventSwitch()
        await desk.load(poll: true)
        precondition(requests == 2 && desk.page == original && desk.navigationPath == path)
        precondition(desk.dirty && desk.form.drafts.edits["name"] == "Unsent")
        precondition(desk.form.errors["name"] == "Check this name")
        await desk.load()
        precondition(!desk.dirty && desk.form.drafts.edits.isEmpty && desk.form.errors.isEmpty)
        let late = Task { await desk.load(poll: true) }
        while delayed == nil { await Task.yield() }
        desk.suspendForEventSwitch()
        desk.resumeAfterEventSwitch()
        delayed?.resume(returning: make(path: "/desk?page=edit", revision: "b"))
        await late.value
        precondition(desk.page == original && desk.issue.isEmpty)
        desk.form.drafts.edits["name"] = "Private"
        desk.retire()
        precondition(desk.form.drafts.edits.isEmpty && desk.page == nil)
    }

    static func presentations() async throws {
        func layout(_ plans: JotValue) -> JotValue {
            var data = make(theme: #"{"levels":{"presentation":"building"}}"#).object
            data["exhibits"] = plans
            return .object(data)
        }
        let footprint = JotValue.array([.int(1), .int(2), .int(20), .int(40)])
        let good = layout(.object(["3":.array([footprint]), "4":.array([footprint])]))
        let parsed = try JotRemotePage(good, policy: policy)
        precondition(parsed.exhibits[3]?.first?.w == 20 && parsed.exhibits[4]?.first?.y == 2)
        let rows: [JotValue] = (0...256).map { x in
            .array([.int(x), .int(0), .int(1), .int(1)])
        }
        let full = layout(.object(["4": .array(Array(rows.prefix(256)))]))
        let atLimit = try JotRemotePage(full, policy: policy)
        precondition(atLimit.exhibits[4]?.count == 256)
        for bad in [
            layout(.object(["4": .array(rows)])),
            make(theme: #"{"a":{"presentation":"external"}}"#),
            layout(.array([])), layout(.object(["0":.array([footprint])])),
            layout(.object(["3":.array([footprint,footprint])])),
            layout(.object(["4":.array([.array([.int(2),.int(3),.int(Int.max),.int(1)])])])),
            layout(.object(["4":.array([.array([.int(1199),.int(2),.int(3),.int(80)])])])),
            layout(.object(["3":.array([.string("booth")])]))
        ] { precondition((try? JotRemotePage(bad, policy: policy)) == nil) }

        let filter = "?day=2&track=Panels"
        var writes = 0
        let session = JotRemoteSession(policy: policy) { query, body, _, _ in
            precondition(query == filter)
            if body != nil {
                writes += 1
                if writes == 1 { throw URLError(.timedOut) }
            }
            var data = make(form(field), path:"/desk" + query).object
            data["submitHere"] = .bool(true)
            return .object(data)
        }
        await session.load("/desk" + filter)
        let initial = session.presentation
        await session.submit(path: "/desk/book", id: 1, version: 0, fields: [:])
        precondition(session.retryBody != nil)
        await session.retry()
        precondition(session.presentation == initial && session.history.isEmpty && writes == 2)
        print("Presentation validation, exhibit bounds and in-place action retries passed.")
    }

    static func tabNavigation() async throws {
        let home = "/desk", map = "/desk?page=map", guide = "/desk?page=guide"
        let hall = "/desk?room=hall", lobby = "/desk?room=lobby", floor = "/desk?floor=2"
        var config = policy
        config.tabBar = .init(part: "tabs", icons: [home: "calendar", map: "map.fill"],
                              shortcuts: [guide: "book.closed"])
        config.selectionParts = ["rooms"]
        func link(_ url: String, _ text: String, current: Bool = false, disabled: Bool = false) -> String {
            let aria = current ? #"{"current":"page"}"# : "{}"
            return #"{"tag":"link","attrs":{"url":"\#(url)","disabled":\#(disabled)},"aria":\#(aria),"content":["\#(text)"]}"#
        }
        func nav(_ links: [String], part: String = "tabs", label: String = "Convention") -> String {
            #"{"tag":"nav","attrs":{"part":"\#(part)"},"aria":{"label":"\#(label)"},"children":[\#(links.joined(separator:","))]}"#
        }
        let schedule = link(home, "Schedule", current: true), venue = link(map, "Venue")
        let tabs = nav([schedule, link(guide, "Guide"), venue])
        let parsed = try JotRemotePage(make(tabs), policy: config)
        precondition(parsed.tabs?.items.map(\.title) == ["Schedule", "Venue"])
        precondition(parsed.tabs?.items.map(\.icon) == ["calendar", "map.fill"])
        precondition(parsed.tabs?.shortcuts.map(\.path) == [guide] && parsed.tabs?.current == home)
        // Ambiguity, disabled actions and incomplete icon coverage must leave
        // the entire inline navigation intact rather than silently drop links.
        for fallback in [
            title, tabs + "," + tabs, nav([schedule]), nav([schedule, venue], label: ""),
            nav([schedule, venue, venue]), nav([schedule, venue, link("/desk?extra=yes", "Other")]),
            nav([schedule, link(map, "Venue", disabled: true)]), nav([schedule, venue, title]),
            nav([link(home, "Schedule"), venue]), nav([schedule, link(map, "Venue", current: true)])
        ] {
            let page = try JotRemotePage(make(fallback), policy: config)
            precondition(page.tabs == nil)
        }

        let rooms = nav([link(hall, "Hall"), link(lobby, "Lobby")], part: "rooms")
        let floorLinks = nav([link(floor, "Second floor")], part: "floors")
        let mapTabs = nav([link(home, "Schedule"), link(map, "Venue", current: true)])
        var failures = 0
        let session = JotRemoteSession(policy: config) { query, body, _, _ in
            if body != nil { throw URLError(.networkConnectionLost) }
            let path = home + query
            if path == map {
                failures += 1
                if failures == 1 { throw URLError(.timedOut) }
                return make(mapTabs, path: map)
            }
            return make([tabs, rooms, floorLinks].joined(separator: ","), path: path)
        }
        await session.load()
        precondition(session.activeTab == home && session.page?.selections == [hall, lobby])
        await session.load(floor)
        let presentation = session.presentation
        for room in [lobby, hall, lobby] {
            await session.load(room)
            precondition(session.page?.path == room && session.presentation == presentation)
            precondition(session.history == [home] && session.navigationPath == [floor])
        }
        await session.back()
        precondition(session.page?.path == home && session.navigationPath.isEmpty)
        await session.load(guide)
        await session.load(map)
        precondition(!session.issue.isEmpty && session.activeTab == home && session.page?.path == guide)
        precondition(session.history == [home] && session.navigationPath == [guide])
        await session.load(map)
        precondition(session.issue.isEmpty && session.activeTab == map && session.page?.path == map)
        precondition(session.history.isEmpty && session.navigationPath.isEmpty)
        await session.submit(path: "/desk/book", id: 1, version: 0, fields: [:])
        await session.load(home)
        precondition(session.retryBody != nil && session.activeTab == map && session.page?.path == map)
        session.retire()
        precondition(session.activeTab == nil && session.navigationPath.isEmpty)
        print("Native tab coverage, rejected navigation, protected writes and in-place room changes passed.")
    }

    static func visuals() async throws {
        let card = #"{"tag":"section","attrs":{"part":"card"},"children":[]}"#
        let art = #"{"tag":"article","attrs":{"part":"art"},"children":[]}"#
        let digest = String(repeating: "a", count: 64)
        let point: JotValue = .object([
            "id": .string("A1"), "label": .string("Studio"), "url": .string("/desk?point=A1"),
            "x": .int(25), "y": .int(15), "w": .int(75), "h": .int(85), "selected": .bool(true)
        ])
        let map: JotValue = .object([
            "asset": .string(digest), "label": .string("Hall"), "width": .int(100),
            "height": .int(100), "points": .array([point])
        ])
        let mark: JotValue = .object(["rect": .array([.int(0), .int(0), .int(20), .int(16)]),
                                      "fill": .string("#80F4CF")])
        let face: JotValue = .object(["marks": .array([mark])])
        let object: JotValue = .object(["center": .array([.int(50), .int(50)]), "faces": .array([face])])
        let scene: JotValue = .object(["label": .string("Box"), "width": .int(100), "height": .int(100),
                                       "objects": .array([object])])
        func change(_ value: JotValue, _ key: String, _ item: JotValue) -> JotValue {
            .object(value.object.merging([key: item]) { _, new in new })
        }
        let style = ##"{"card":{"atlas":true,"material":"thin","glow":"#0088FF","edge":"#FFFFFF","motion":"rise"},"art":{"scene":"box","motion":"spring"}}"##
        func reply(_ nodes: String, theme: String = style) -> JotValue {
            var data = make(nodes, theme: theme).object
            data["atlas"] = map
            data["scenes"] = .object(["box": scene])
            return .object(data)
        }
        let good = reply(card + "," + art)
        let page = try JotRemotePage(good, policy: policy)
        precondition(page.atlas?.points.first?.id == "A1" && page.scenes["box"] != nil)
        for invalid in [
            make(card, theme: style), reply(card + "," + card),
            reply(Array(repeating: art, count: 4).joined(separator: ",")), reply(form(card)),
            reply(art, theme: #"{"art":{"scene":"other"}}"#),
            reply(card, theme: #"{"card":{"material":"custom"}}"#),
            reply(card, theme: #"{"card":{"motion":"spin"}}"#),
            reply(card, theme: #"{"card":{"glow":"invalid"}}"#),
            reply(card, theme: #"{"card":{"symbol":"../external"}}"#),
            change(good, "atlas", change(map, "asset", .string("../file"))),
            change(good, "atlas", change(map, "points", .array([point, point]))),
            change(good, "scenes", .object(["box": change(scene, "action", .string("eval"))]))
        ] {
            precondition((try? JotRemotePage(invalid, policy: policy)) == nil)
        }
        for (key, value): (String, JotValue) in [
            ("url", .string("https://elsewhere")), ("x", .int(-1)), ("y", .int(16)),
            ("w", .int(Int.max)), ("h", .int(0)), ("label", .string("")), ("selected", .int(1))
        ] {
            let invalid = change(map, "points", .array([change(point, key, value)]))
            precondition(JotAtlas(invalid, root: policy.root) == nil)
        }
        let dense: [JotValue] = (0...256).map { id in
            .object([
                "id": .string(String(id)), "label": .string("Studio"), "url": .string("/desk?id=" + String(id)),
                "x": .int(id % 20), "y": .int(id / 20), "w": .int(1), "h": .int(1), "selected": .bool(false)
            ])
        }
        let fullMap = change(map, "points", .array(Array(dense.prefix(256))))
        precondition(JotAtlas(fullMap, root: policy.root)?.points.count == 256)
        precondition(JotAtlas(change(map, "points", .array(dense)), root: policy.root) == nil)
        // Hitting a budget exactly and then adding one more item must reject
        // the model without constructing an invalid 1...0 range.
        let allFaces = change(object, "faces", .array(Array(repeating: face, count: 96)))
        let allMarks = change(face, "marks", .array(Array(repeating: mark, count: 420)))
        precondition(JotScene(change(scene, "objects", .array([allFaces]))) != nil)
        precondition(JotScene(change(scene, "objects", .array([allFaces, object]))) == nil)
        precondition(JotScene(change(scene, "objects", .array([
            change(object, "faces", .array([allMarks, face]))
        ]))) == nil)

        let pixel = Data(base64Encoded: "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=")!
        #if canImport(ImageIO)
        precondition(page.atlas?.decodePNG(pixel)?.width == 1)
        precondition(page.atlas?.decodePNG(Data(repeating: 0, count: 4_194_305)) == nil)
        let wide = JotAtlas(change(map, "width", .int(200)), root: policy.root)!
        precondition(wide.decodePNG(pixel) == nil)
        #endif
        var downloads = 0
        let client = JotRemoteSession(policy: policy, image: { id in
            precondition(id == digest)
            downloads += 1
            if downloads == 1 { throw URLError(.timedOut) }
            return pixel
        }) { _, _, _, _ in good }
        await client.load()
        precondition(client.page?.atlas == page.atlas && client.page?.artwork == nil)
        await client.load(poll: true)
        let epoch = client.epoch
        await client.load(poll: true)
        precondition(client.page?.artwork == pixel && downloads == 2 && client.epoch == epoch)
        let atlas = JotRemoteSession(policy: policy) { query, _, _, _ in
            if query.isEmpty { return make() }
            return change(good, "path", .string("/desk" + query))
        }
        await atlas.load()
        await atlas.load("/desk?page=expo")
        let presentation = atlas.presentation
        await atlas.load("/desk?point=A1")
        precondition(atlas.page?.path == "/desk?point=A1" && atlas.presentation == presentation)
        precondition(atlas.history == ["/desk"] && atlas.navigationPath == ["/desk?page=expo"])
        await atlas.back()
        precondition(atlas.page?.path == "/desk" && atlas.navigationPath.isEmpty)
        print("Native materials, scene budgets, atlas geometry, artwork fallback and reuse passed.")
    }

    @MainActor final class Feed {
        var response = make()
        var expired = false
        var pins: [String?] = []
        func offer(_ symbol: String?, title: String = NativeViews.title) {
            var reply = NativeViews.make(title).object
            if let symbol { reply["availableRevision"] = .string(String(repeating: symbol, count: 64)) }
            response = .object(reply)
        }
    }

    static func notifications() async {
        let a = String(repeating: "a", count: 64)
        let b = String(repeating: "b", count: 64)
        let feed = Feed()
        let policy = JotRemotePage.Policy(root: "/desk", actions: ["book"], inputs: ["name"], updates: .notify)
        let session = JotRemoteSession(policy:policy) { _, _, _, revision in
            feed.pins.append(revision)
            if feed.expired { throw JotRemoteSession.VersionExpired() }
            return feed.response
        }
        await session.load()
        let epoch = session.epoch
        feed.offer("b")
        await session.load(poll:true)
        precondition(feed.pins == [nil,a] && session.epoch == epoch)
        precondition(session.toast == .version(b) && session.page?.revision == a)
        session.dismiss(.version(b))
        await session.load(poll:true)
        precondition(session.toast == nil && session.update != nil && session.epoch == epoch)
        feed.offer("b", title: #"{"tag":"text","content":["1 spot left"]}"#)
        await session.load(poll:true)
        precondition(session.epoch == epoch+1 && session.page?.revision == a && session.toast == nil)
        await session.submit(path:"/desk/book", id:1, version:0, fields:["name":"Riley"])
        precondition(feed.pins.last == a && session.page?.revision == a)
        feed.offer(nil)
        await session.load(poll:true)
        precondition(session.update == nil)
        feed.offer("b")
        await session.load(poll:true)
        precondition(session.toast == .version(b))
        session.dirty = true
        let sent = feed.pins.count
        await session.applyUpdate(.version(b))
        precondition(session.toast == nil && session.dirty && feed.pins.count == sent)
        session.dirty = false
        feed.response = make(version:9)
        await session.applyUpdate(.version(b))
        precondition(session.update == .version(b) && session.page?.revision == a && !session.issue.isEmpty)
        // A second deployment superseded the version the user tapped.
        feed.response = make(revision:"c")
        await session.applyUpdate(.version(b))
        let latest = JotRemoteSession.Update.version(String(repeating:"c", count:64))
        precondition(session.page?.revision == a && session.toast == latest)
        await session.applyUpdate(.version(b))
        precondition(session.page?.revision == a && session.toast == latest)
        await session.applyUpdate(latest)
        precondition(session.page?.revision == String(repeating:"c",count:64) && session.update == nil)
        precondition(feed.pins.last! == nil)
        feed.expired = true
        await session.load(poll:true)
        precondition(session.update == .required && session.page != nil)
        session.retire()
        precondition(session.update == nil && session.page == nil)

        let legacy = JotRemoteSession(policy:self.policy) { _, _, _, revision in
            precondition(revision == nil)
            return feed.response
        }
        feed.response = make()
        await legacy.load()
        feed.response = make(revision:"b")
        await legacy.load(poll:true)
        precondition(legacy.page?.revision == b && legacy.update == nil)
        print("PASS Update toast, dismissal, fresh data, safe acceptance, rollback, expiry and automatic mode")
    }
}
