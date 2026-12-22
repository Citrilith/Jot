import Foundation

/// No network, UI, disk storage or user defaults. This drives the actual Apple
/// document validator and navigation controller, including delayed responses.
@main @MainActor
struct NativeViews {
    static let policy = JotRemotePage.Policy(root: "/desk", actions: ["book"], inputs: ["name"])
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
        let session = JotRemoteSession(policy:policy) { query, body, poll in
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
        print("Remote screen restrictions, late responses, editing, retry and session changes passed.")
    }
}
