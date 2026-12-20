import AppKit
import SwiftUI

/// Dispatch mouse events to this test's own unshown SwiftUI window. No global event
/// injection, screen recording or interaction with other processes is required.
@MainActor @main
struct AppleWindowTest {
    static func main() throws {
        NSApplication.shared.setActivationPolicy(.prohibited)
        let frame = NSRect(x: 0, y: 0, width: 405, height: 650)
        let window = NSWindow(contentRect: frame, styleMask: .borderless, backing: .buffered, defer: false)
        window.alphaValue = 0
        window.ignoresMouseEvents = true
        let folder = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: folder) }
        let file = folder.appendingPathComponent("saved.json")
        var session = try JotSession(saveFile: file)
        let host = NSHostingView(rootView: JotScreen(session: session))
        host.frame = frame
        window.contentView = host
        window.orderBack(nil)
        defer { window.orderOut(nil) }

        func settle() {
            host.layoutSubtreeIfNeeded()
            RunLoop.main.run(until: Date().addingTimeInterval(0.1))
            host.layoutSubtreeIfNeeded()
        }

        func click(_ x: CGFloat, _ y: CGFloat) {
            for type: NSEvent.EventType in [.leftMouseDown, .leftMouseUp] {
                let point = NSPoint(x: x, y: frame.height - y)
                let event = NSEvent.mouseEvent(
                    with: type, location: point, modifierFlags: [],
                    timestamp: ProcessInfo.processInfo.systemUptime,
                    windowNumber: window.windowNumber, context: nil, eventNumber: 1, clickCount: 1, pressure: 1
                )
                guard let event else { fatalError("Couldn’t create an in-process click") }
                window.sendEvent(event)
            }
            settle()
        }

        func screenshot(_ name: String) throws {
            guard let path = ProcessInfo.processInfo.environment["JOTKIT_SCREENSHOTS"] else { return }
            guard let image = host.bitmapImageRepForCachingDisplay(in: host.bounds) else { fatalError("No view") }
            host.cacheDisplay(in: host.bounds, to: image)
            let url = URL(fileURLWithPath: path).appendingPathComponent(name + ".png")
            try image.representation(using: .png, properties: [:])?.write(to: url)
        }

        settle()
        click(62, 246)  // Select 6
        precondition(session.root.revision == 1)
        try screenshot("selected")
        click(248, 317)  // Match 4
        precondition(session.root.first { $0.text == "Pairs left 5" } != nil)
        try screenshot("matched")
        click(248, 317)  // A cleared control cannot send an event.
        precondition(session.root.revision == 2)
        session = try JotSession(saveFile: file)
        host.rootView = JotScreen(session: session)
        settle()
        precondition(session.root.first { $0.text == "Pairs left 5" } != nil)
        click(115, 500)  // Undo the saved move
        precondition(session.root.first { $0.text == "Pairs left 6" } != nil)
        try screenshot("undone")
        print("SwiftUI · select, match, disabled tile, restore and Undo passed")
    }
}
