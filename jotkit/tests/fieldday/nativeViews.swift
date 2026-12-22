import Foundation

/// No network, UI, disk storage or user defaults. This drives the actual Apple
/// document validator and navigation controller, including delayed responses.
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
        let valid = make(form(field))
        _ = try JotRemotePage(valid, policy: policy)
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
        print("Remote screen restrictions, late responses, editing, retry and session changes passed.")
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
