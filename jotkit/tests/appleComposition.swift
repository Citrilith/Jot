import AppKit
import SwiftUI

/// Use AppKit's text input client in an unshown window. No global keyboard
/// events, system input source changes or screen access are needed.
@MainActor @main
struct AppleCompositionTest {
    static func main() throws {
        NSApplication.shared.setActivationPolicy(.prohibited)
        let frame = NSRect(x: 0, y: 0, width: 405, height: 650)
        let window = NSWindow(contentRect: frame, styleMask: .borderless, backing: .buffered, defer: false)
        window.alphaValue = 0
        window.ignoresMouseEvents = true
        defer { window.orderOut(nil) }

        func inputs(_ view: NSView) -> [NSTextField] {
            if let field = view as? NSTextField, field.isEditable { return [field] }
            return view.subviews.flatMap { inputs($0) }
        }

        for name in ["Ben", "Ada"] {
            let session = try JotSession()
            let host = NSHostingView(rootView: JotScreen(session: session))
            host.frame = frame
            window.contentView = host
            window.orderBack(nil)
            func settle() {
                host.layoutSubtreeIfNeeded()
                RunLoop.main.run(until: Date().addingTimeInterval(0.1))
                host.layoutSubtreeIfNeeded()
            }
            func press(_ label: String) {
                guard let button = session.root.first({ $0.tag == "button" && $0.label == label }),
                      session.press(button) else { fatalError("Couldn’t press " + label) }
                settle()
            }
            settle()
            let start = session.root.revision
            guard let row = session.root.first({ $0.field != nil && $0.attrs["value"].text == name }),
                  let field = inputs(host).first(where: { $0.stringValue == name }),
                  window.makeFirstResponder(field) else { fatalError("Couldn’t focus " + name) }
            settle()
            guard let editor = field.currentEditor() as? NSTextView else { fatalError("Missing field editor") }
            let current = NSRange(location: NSNotFound, length: 0)
            func expect(_ text: String, marked: Bool, commits: Int) {
                precondition(field.currentEditor() === editor && editor.hasMarkedText() == marked)
                precondition(editor.string == text)
                precondition(editor.selectedRange() == NSRange(location: text.utf16.count, length: 0))
                precondition(session.root.revision == start + commits)
                let value = session.root.first { $0.id == row.id }?.attrs["value"].text
                precondition(value == (marked ? name : text))
            }
            func mark(_ text: String) {
                editor.setMarkedText(text, selectedRange: NSRange(location: text.utf16.count, length: 0),
                                     replacementRange: current)
                settle()
            }
            editor.selectAll(nil)
            mark("にほ")
            expect("にほ", marked: true, commits: 0)
            press("Reverse")
            expect("にほ", marked: true, commits: 1)
            precondition(session.root.first { $0.id == row.id }?.field == (name == "Ben" ? 0 : 1))
            mark("にほん")
            expect("にほん", marked: true, commits: 1)
            editor.insertText("日本", replacementRange: current)
            settle()
            expect("日本", marked: false, commits: 2)
            press("Save list")
            expect("日本", marked: false, commits: 3)
            let report = name == "Ben" ? "日本, Ada" : "Ben, 日本"
            precondition(session.root.first { $0.text == report } != nil)
            window.makeFirstResponder(nil)
            window.contentView = nil
        }
        print("SwiftUI · keyed text composition in both directions, one committed edit per row")
    }
}
