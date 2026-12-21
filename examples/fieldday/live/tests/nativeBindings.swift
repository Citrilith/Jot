import Foundation

// Use the compiled Fieldday form, including the model's conditional notice
// and the real nested props callback that follows an accepted edit.
@main @MainActor
enum NativeBindings {
    static func main() throws {
        for field in ["title", "venue", "description"] {
            try exercise(field)
        }
        print("PASS  Named SwiftUI bindings survive the draft notice and subsequent keystrokes")
    }

    static func exercise(_ name: String) throws {
        let group = try JotSessionGroup()
        let screen = group["fieldday"]!
        let board = JotValue.object([
            "id": .string("desk"), "name": .string("Organizer"), "organizer": .bool(true), "tickets": .array([]),
            "events": .array([.object([
                "id": .int(1), "title": .string("Event"), "kind": .string("Outdoors"), "place": .string("Park"),
                "seats": .int(12), "open": .bool(true), "version": .int(1), "taken": .int(0),
                "arrived": .int(0), "detail": .string("Description"), "time": .string("9:00 AM"),
            ])]),
        ])
        var props: [String:JotValue] = [
            "connected": .bool(true), "durable": .bool(true), "saved": .array([]),
            "deliveries": .array([]), "cached": .array([]), "received": .null,
        ]
        func part(_ label: String) -> JotNode? { screen.root.first { $0.attrs["part"].text == label } }
        func field() -> JotNode { screen.root.first { $0.attrs["name"].text == name }! }
        group.onResponse = { request, _ in
            guard request["message"]["op"].text == "edit",
                  let row = part("draftBack")?.raw["on"]["press"]["args"].values.first else { return }
            props["saved"] = .array([row])
            precondition(screen.replaceProps(props))
        }
        precondition(group.changeSession(active: true))
        precondition(screen.replaceProps(props))
        precondition(group.observe(group.pendingReads[0], scope: "test", layout: "festival-v1", cursor: 1, value: board))
        precondition(screen.press(part("organize")!))
        precondition(screen.press(part("editSession")!))
        let binding = field().id
        precondition(part("localDraft") == nil)
        precondition(screen.edit(binding, value: .string("F"), fromTextField: true))
        precondition(part("localDraft") != nil && field().id == binding)
        precondition(screen.edit(binding, value: .string("Fieldday"), fromTextField: true))
        precondition(field().attrs["value"].text == "Fieldday")
    }
}
