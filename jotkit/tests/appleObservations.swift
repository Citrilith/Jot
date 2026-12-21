// Link the observed three-screen Rust fixture without creating any windows.
import Foundation

@main @MainActor
struct AppleObservationTests {
    // Fieldday inserts a draft notice above its fields after the first edit.
    // SwiftUI can deliver the next keystroke before rebuilding its bindings.
    static func checkFieldBindings() {
        let notice = JotValue.object(["tag": .string("text")])
        func input(_ name: String, _ field: Int = 0, type: String = "text", key: JotValue = .null) -> JotValue {
            .object(["tag": .string("field"), "field": .int(field), "attrs": .object([
                "name": .string(name), "type": .string(type), "key": key,
            ])])
        }
        func form(_ children: [JotValue]) -> [JotNode] {
            let node = JotValue.object(["tag": .string("form"), "form": .int(0), "children": .array(children)])
            return JotNode(node, revision: 1).children
        }
        let original = form([input("venue")])[0].id
        let shifted = form([notice, input("title"), input("venue", 1)])
        precondition(original == shifted[2].id && shifted[2].field == 1)
        precondition(original != shifted[1].id)
        precondition(original != form([input("venue", type: "textarea")])[0].id)
        let keyed = form([input("venue", key: .int(1)), input("venue", key: .string("1"))])
        precondition(keyed[0].id != keyed[1].id && keyed[0].id != original)
        precondition(keyed[0].id == form([notice, input("venue", key: .int(1))])[1].id)
        for name in ["", "guests[]", "duplicate"] {
            let repeated = form([input(name), input(name, 1)])
            precondition(repeated[0].id != repeated[1].id)
        }
        precondition(form([input("guests[]")])[0].id != form([notice, input("guests[]")])[1].id)
    }

    static func main() throws {
        checkFieldBindings()
        let group = try JotSessionGroup()
        let other = try JotSessionGroup()
        let home = group["home"]!, editor = group["profile"]!, settings = group["settings"]!
        let resource = "account.user"
        func user(_ name: String, _ id: String = "a") -> JotValue {
            .object(["name": .string(name), "id": .string(id)])
        }
        func headings(_ name: String) {
            precondition(home.root.first { $0.text == "Welcome, " + name } != nil)
            precondition(editor.root.first { $0.text == "Hello, " + name } != nil)
            precondition(settings.root.first { $0.text == "Settings for " + name } != nil)
        }
        func field() -> JotNode { editor.root.first { $0.field == 0 }! }
        func button() -> JotNode { editor.root.first { $0.event != nil }! }
        func observe(_ read: JotRead, _ cursor: Int, _ value: JotValue) -> Bool {
            group.observe(read, scope: "test", layout: "v1", cursor: cursor, value: value)
        }
        var messages: [JotValue] = []
        group.onResponse = { [weak group] message, frame in
            guard let group else { preconditionFailure("Missing owner") }
            precondition(frame["ok"] == .bool(true))
            precondition(frame["revision"].integer == group.revision)
            for (key, screen) in group.screens {
                precondition(frame["screens"][key]["revision"].integer == screen.root.revision)
            }
            precondition(frame["reads"].values.map { $0["request"].text } == group.pendingReads.map(\.id))
            precondition(frame["writes"].values.map { $0["request"].text } == group.pendingWrites.map(\.id))
            let cursor = frame["observations"].values.first { $0["resource"].text == resource }?["cursor"].integer
            precondition(group.cursor(resource: resource) == cursor)
            messages.append(message)
        }
        precondition(group.changeSession(active: true) && other.changeSession(active: true))
        precondition(messages.map { $0["op"].text } == ["session"])
        let read = group.pendingReads[0]
        precondition(!observe(other.pendingReads[0], 1, user("Foreign")))
        precondition(!group.observe(read, scope: "", layout: "v1", cursor: 1, value: user("Bad label")))
        precondition(!observe(read, -1, user("Invalid cursor")))
        precondition(!observe(read, 1, .null))
        precondition(messages.count == 1 && group.pendingReads[0].id == read.id)
        precondition(observe(read, 5, user("Sam")))
        precondition(messages.last?["op"] == .string("observe"))
        precondition(messages.last?["request"] == .string(read.id))
        headings("Sam")
        let watch = group.watch(resource: resource)!
        precondition(group.cursor(resource: resource) == 5)
        precondition(!observe(read, 6, user("Retired read")))
        precondition(other.observe(other.pendingReads[0], scope: "test", layout: "v1", cursor: 5, value: user("Sam")))
        precondition(!other.update(watch, cursor: 6, value: user("Other window")))
        for child in group.pendingReads { precondition(group.complete(child, with: .value(.array([])))) }

        let binding = field().id
        let beforeValidation = messages.count
        precondition(!editor.press(button()))
        precondition(editor.focusRequest == binding && messages.count == beforeValidation)
        precondition(editor.edit(binding, value: .string("Private draft"), fromTextField: true))
        let edit = messages.last!
        precondition(edit["op"] == .string("screen") && edit["screen"] == .string("profile"))
        precondition(edit["message"]["op"] == .string("edit") && edit["message"]["field"] == .int(0))
        precondition(edit["message"]["value"] == .string("Private draft"))
        let count = messages.count
        let stale = button()
        precondition(!group.update(watch, cursor: 5, value: user("Duplicate")))
        precondition(!group.update(resource: resource, cursor: 4, value: user("Older")))
        precondition(!group.update(watch, cursor: 7, value: user("Wrong subject", "b")))
        precondition(!group.update(resource: "missing", cursor: 7, value: user("Unknown")))
        precondition(messages.count == count && group.cursor(resource: resource) == 5)
        headings("Sam")
        precondition(group.update(watch, cursor: 7, value: user("Kim")))
        precondition(messages.last?["op"] == .string("update"))
        headings("Kim")
        precondition(field().id == binding && field().attrs["value"] == .string("Private draft"))
        precondition(!editor.press(stale))
        precondition(editor.press(button()))
        precondition(messages.last?["message"]["op"] == .string("press"))
        let write = group.pendingWrites[0]
        precondition(group.watch(resource: resource) == nil)
        precondition(!group.update(watch, cursor: 8, value: user("Late poll")))
        precondition(group.complete(write, with: .value(user("Saved"))))
        precondition(messages.last?["request"] == .string(write.id) && messages.last?["op"] == .string("confirm"))
        headings("Saved")

        precondition(home.refresh(resource))
        precondition(observe(group.pendingReads[0], 10, user("Refresh")))
        precondition(!group.update(watch, cursor: 11, value: user("Late after refresh")))
        precondition(group.update(resource: resource, cursor: 11, value: user("Latest")))
        headings("Latest")

        // A lost response stays visible across a re-read. Only a verified
        // receipt for this exact operation and owner may clear the warning.
        func interrupt(_ name: String, cursor: Int) -> JotWrite {
            precondition(editor.edit(field().id, value: .string(name)))
            precondition(editor.press(button()))
            let pending = group.pendingWrites[0]
            precondition(!group.acknowledgeWrite(pending))
            precondition(group.complete(pending, with: .uncertain))
            precondition(observe(group.pendingReads.first { $0.resource == resource }!, cursor, user(name)))
            precondition(editor.message?.contains("Could not confirm the save") == true)
            return pending
        }
        let lost = interrupt("First try", cursor: 12)
        precondition(!group.acknowledgeWrite(write) && !other.acknowledgeWrite(lost))
        precondition(group.acknowledgeWrite(lost) && editor.message == nil)
        precondition(!group.acknowledgeWrite(lost))
        let superseded = interrupt("Second try", cursor: 13)
        precondition(editor.edit(field().id, value: .string("New draft")))
        precondition(!group.acknowledgeWrite(superseded))
        let retired = interrupt("Third try", cursor: 14)
        let prior = group.watch(resource: resource)!
        precondition(group.changeSession(active: false))
        precondition(group.cursor(resource: resource) == nil)
        precondition(group.changeSession(active: true))
        precondition(observe(group.pendingReads[0], 1, user("Next")))
        precondition(!group.update(prior, cursor: 15, value: user("Late after logout")))
        precondition(!group.acknowledgeWrite(retired))
        precondition(!editor.edit(binding, value: .string("Old binding")))
        precondition(field().attrs["value"].text.isEmpty)
        headings("Next")
        print("Apple observations passed. Three screens, watch isolation, drafts, callbacks, writes and logout.")
    }
}
