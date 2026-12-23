import Foundation

/// Exercise the native surface's data and labels without launching UI.
@main
struct NativeDrafts {
    static func main() throws {
        let raw = try JSONDecoder().decode(JotValue.self, from: Data("""
        {"children":[
          {"tag":"link","attrs":{"url":"/desk"},"aria":{"current":"page"},
           "children":[{"tag":"text","variant":"body","content":["Program"]}]},
          {"tag":"button","aria":{"label":"Reserve a seat"},"content":["Reserve ↗"]},
          {"tag":"form","children":[
            {"tag":"field","attrs":{"name":"email","type":"email","required":true}},
            {"tag":"flex","children":[
              {"tag":"field","attrs":{"name":"title","type":"text","value":"Café","maxLength":5}},
              {"tag":"field","attrs":{"name":"kind","type":"select","options":[{"value":"option1","label":"Workshop"},"Music"]}}
            ]},
            {"tag":"field","attrs":{"name":"foo","disabled":true,"required":true}},
            {"tag":"field","attrs":{"name":"staff","readonly":true,"value":"Mira"}}
          ]},
          {"tag":"form","children":[{"tag":"field","attrs":{"name":"title","value":"River"}}]},
          {"tag":"form","attrs":{"disabled":true},"children":[{"tag":"field","attrs":{"name":"title","required":true}}]}
        ]}
        """.utf8))
        let nodes = JotNode(raw, revision: 0).children
        // Fieldday's page.jot compiles link labels as block text.
        precondition(nodes[0].remoteText == "Program" && nodes[0].remoteLabel == "Program")
        precondition(nodes[1].remoteText == "Reserve ↗" && nodes[1].remoteLabel == "Reserve a seat")
        let book = nodes[2], find = nodes[3], disabled = nodes[4]
        let email = book.children[0], title = book.children[1].children[0], kind = book.children[1].children[1]
        let otherTitle = find.children[0]
        var state = JotRemoteDrafts()
        precondition(!state.isDirty && state.issues(in: book).count == 1)
        precondition(state.issues(in: find).isEmpty && state.values(in: disabled).isEmpty)
        precondition(state.issues(in: disabled).isEmpty)
        state.set("changed", for: book.children[2])
        state.set("changed", for: book.children[3])
        precondition(!state.isDirty)
        precondition(state.values(in: book) == ["title": "Café", "kind": "option1", "email": "", "staff": "Mira"])
        state.set("Lake", for: otherTitle)
        precondition(state.isDirty)
        precondition(state.values(in: find) == ["title": "Lake"] && state.value(title) == "Café")
        for bad in [" ", "@example.com", "one@@site", "a @site", "a@", "a@.org", "a@-bad.example"] {
            state.set(bad, for: email)
            precondition(state.issues(in: book)[email.id] != nil)
        }
        state.set("a@example.org", for: email)
        state.set("🦝ridge", for: title)
        state.set("unknown", for: kind)
        precondition(state.issues(in: book).count == 2)
        state.set("🦝walk", for: title)
        state.set("Music", for: kind)
        precondition(state.values(in: book) == ["title": "🦝walk", "kind": "Music", "email": "a@example.org", "staff": "Mira"])
        precondition(state.issues(in: book).isEmpty)
        state.set("Café", for: title)
        state.set("option1", for: kind)
        state.set("", for: email)
        precondition(state.isDirty)
        state.set("River", for: otherTitle)
        precondition(!state.isDirty)
        print("Native remote labels, form isolation, validation, disabled fields and draft reversion passed.")
    }
}
