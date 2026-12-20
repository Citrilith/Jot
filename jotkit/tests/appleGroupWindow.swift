import AppKit
import SwiftUI

/// Exercise a real AppKit field editor while all three SwiftUI trees render
/// one confirmed mutation. The window is private, with no global input.
@MainActor @main
struct AppleGroupWindowTest {
    static func main() throws {
        NSApplication.shared.setActivationPolicy(.prohibited)
        let frame = NSRect(x: 0, y: 0, width: 1152, height: 650)
        let window = NSWindow(contentRect: frame, styleMask: .borderless, backing: .buffered, defer: false)
        window.alphaValue = 0
        window.ignoresMouseEvents = true
        defer { window.orderOut(nil) }

        let group = try JotSessionGroup()
        let home = group["home"]!, edit = group["profile"]!, settings = group["settings"]!
        let host = NSHostingView(rootView: HStack(spacing: 0) {
            JotScreen(session: home)
            JotScreen(session: edit)
            JotScreen(session: settings)
        })
        host.frame = frame
        window.contentView = host
        window.orderBack(nil)

        func settle() {
            host.layoutSubtreeIfNeeded()
            RunLoop.main.run(until: Date().addingTimeInterval(0.1))
            host.layoutSubtreeIfNeeded()
        }
        func inputs(_ view: NSView) -> [NSTextField] {
            if let field = view as? NSTextField, field.isEditable { return [field] }
            return view.subviews.flatMap { inputs($0) }
        }
        func fields() -> [NSTextField] {
            inputs(host).sorted { $0.convert(.zero, to: host).minX < $1.convert(.zero, to: host).minX }
        }
        func profile(_ name: String) -> JotValue {
            .object(["id": .string("a"), "name": .string(name)])
        }
        func login(_ name: String) {
            precondition(group.changeSession(active: true))
            precondition(group.pendingReads.count == 1)
            precondition(group.complete(group.pendingReads[0], with: .value(profile(name))))
            precondition(group.pendingReads.count == 2)
            for item in group.pendingReads { precondition(group.complete(item, with: .value(.array([])))) }
            settle()
        }
        let current = NSRange(location: NSNotFound, length: 0)
        func editor(_ field: NSTextField) -> NSTextView {
            precondition(window.makeFirstResponder(field))
            settle()
            guard let client = field.currentEditor() as? NSTextView else { fatalError("No field editor") }
            client.selectAll(nil)
            return client
        }
        login("Sam")
        precondition(fields().count == 2)
        let note = fields()[0], name = fields()[1]
        editor(note).insertText("Personal", replacementRange: current)
        settle()
        let client = editor(name)
        client.insertText("Ada", replacementRange: current)
        settle()
        precondition(edit.press(edit.root.first { $0.label == "Save name" && $0.event != nil }!))
        settle()
        precondition(group.pendingWrites.count == 1 && group.pendingReads.isEmpty)
        client.insertText(" draft", replacementRange: current)
        settle()
        client.setSelectedRange(NSRange(location: 4, length: 5))
        precondition(group.complete(group.pendingWrites[0], with: .value(profile("Ada L."))))
        settle()
        precondition(name.currentEditor() === client && client.string == "Ada draft")
        precondition(client.selectedRange() == NSRange(location: 4, length: 5))
        precondition(note.stringValue == "Personal" && group.pendingReads.isEmpty)
        precondition(home.root.first { $0.text == "Welcome, Ada L." } != nil)
        precondition(edit.root.first { $0.text == "Hello, Ada L." } != nil)
        precondition(settings.root.first { $0.text == "Settings for Ada L." } != nil)
        login("Bea")
        precondition(fields().count == 2 && fields().allSatisfy { $0.stringValue.isEmpty })
        precondition(group.changeSession(active: false))
        settle()
        precondition(fields().isEmpty)
        print("SwiftUI · two private text fields, live selection, three simultaneous views and account cleanup passed")
    }
}
