import Foundation

@MainActor
extension JotSession {
    fileprivate func button(_ label: String) -> JotNode {
        guard let n = root.first({ $0.event != nil && $0.label == label }) else {
            fatalError("Missing button " + label)
        }
        return n
    }

    fileprivate func field(_ name: String) -> JotNode {
        guard let n = root.first({ $0.field != nil && $0.label == name }) else {
            fatalError("Missing field " + name)
        }
        return n
    }

    fileprivate func shows(_ text: String) -> Bool {
        root.first { $0.text == text } != nil
    }
}

@main @MainActor
struct AppleTests {
    static func exerciseDrag(_ s: JotSession, _ independent: JotSession) {
        let card = s.root.first { $0.drag == 0 }!
        let move = s.transfer(card)!
        let here = s.root.first { $0.drop == 0 }!
        let done = s.root.first { $0.drop != nil && $0.label == "Done" }!
        let other = independent.root.first { $0.drop != nil && $0.label == "Done" }!
        precondition(!s.drop(move, onto: here))
        precondition(!independent.drop(move, onto: other))
        precondition(s.drop(move, onto: done))
        precondition(!s.drop(move, onto: done))
        precondition(s.transfer(card) == nil)
        precondition(s.root.revision == 1)
        let lane = s.root.first { $0.drop != nil && $0.label == "Done" }!
        precondition(lane.first { $0.label == card.label && $0.drag != nil } != nil)
    }

    static func main() throws {
        let example = CommandLine.arguments[1]
        let folder = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        let file = folder.appendingPathComponent("snapshot.json")
        defer { try? FileManager.default.removeItem(at: folder) }
        let s = try JotSession()
        let independent = try JotSession()

        switch example {
        case "board":
            precondition(s.shows("Waiting for data."))
            let round = s.root.revision
            let amber: JotValue = .object(["id": .int(1), "name": .string("Amber"), "score": .int(10)])
            let first: [String: JotValue] = ["round": .int(1), "players": .array([amber]), "winner": amber]
            precondition(s.replaceProps(first, revision: round))
            let old = s.button("Remember")
            precondition(s.shows("Points 10 · Amber") && s.press(old))
            let draft = s.field("Draft").id
            precondition(s.edit(draft, value: .string("Keep this")))
            precondition(!s.replaceProps(["round": .string("wrong")]))
            precondition(s.shows("Round 1") && s.shows("Saved 1"))
            precondition(s.replaceProps(["round": .int(2), "players": .array([])]))
            precondition(!s.replaceProps(first, revision: round))
            precondition(!s.press(old))
            precondition(s.shows("Round 2") && s.shows("Points 0 · Open") && s.shows("Saved 1"))
            precondition(s.field("Draft").id == draft && s.field("Draft").attrs["value"] == .string("Keep this"))
            precondition(independent.shows("Waiting for data."))
        case "owner":
            let privateScreen = try JotSession(saveFile: file)
            precondition(privateScreen.sessionActive == false)
            precondition(privateScreen.shows("Sign in to continue."))
            precondition(privateScreen.changeSession(active: true))
            precondition(privateScreen.sessionActive == true)
            precondition(privateScreen.press(privateScreen.button("Earn")))
            precondition(privateScreen.press(privateScreen.button("Theme")))
            let previous = privateScreen.field("Draft").id
            precondition(privateScreen.edit(previous, value: .string("private")))
            let oldButton = privateScreen.button("Earn")
            precondition(privateScreen.shows("Points 10"))
            precondition(privateScreen.changeSession(active: true))
            precondition(privateScreen.field("Draft").attrs["value"] == .string(""))
            precondition(privateScreen.shows("Points 0") && privateScreen.shows("Dark true · Open false"))
            precondition(!privateScreen.edit(previous, value: .string("late")))
            precondition(!privateScreen.press(oldButton))
            precondition(privateScreen.changeSession(active: false))
            precondition(privateScreen.sessionActive == false && privateScreen.shows("Sign in to continue."))
            precondition(!FileManager.default.fileExists(atPath: file.path))
        case "dialog":
            let a = try JotSession(saveFile: file)
            let el = a.root.first { $0.tag == "dialog" }!
            precondition(el.attrs["cancel"].text == "Keep walk")
            let remove = a.button("Remove")
            precondition(remove.variant == "danger" && a.press(remove))
            precondition(a.shows("No saved walks.") && !a.press(remove))
            let b = try JotSession(saveFile: file)
            precondition(b.press(b.button("Restore walk")) && b.shows("Opal Cove"))
        case "drawer":
            precondition(s.button("Any distance").aria["pressed"] == .bool(true))
            precondition(s.press(s.button("Under 3 km")))
            precondition(s.shows("Opal Cove") && !s.shows("Amber Dunes") && !s.shows("Juniper Ridge"))
            precondition(s.root.first { $0.tag == "drawer" }?.slot("trigger")?.items.first?.text == "Filters · Under 3 km")
            precondition(s.press(s.button("Any distance")))
            precondition(s.shows("Amber Dunes") && s.shows("Juniper Ridge"))
        case "popover":
            let previous = s.button("Friends")
            precondition(previous.aria["pressed"] == .bool(true))
            precondition(s.press(s.button("Only me")))
            precondition(s.button("Only me").aria["pressed"] == .bool(true))
            precondition(s.button("Friends").aria["pressed"] == .bool(false) && !s.press(previous))
        case "tabs":
            let a = try JotSession(saveFile: file)
            precondition(a.root.first { $0.tag == "tabs" }?.items.map(\.label) == ["Route", "Packing", "Transit"])
            precondition(a.edit(a.field("Sun hat").id, value: .bool(true)))
            let b = try JotSession(saveFile: file)
            precondition(b.field("Sun hat").attrs["value"] == .bool(true))
            precondition(b.field("Light jacket").attrs["value"] == .bool(false))
        case "carousel":
            let el = s.root.first { $0.tag == "carousel" }!
            precondition(el.items.map { $0.attrs["part"].text } == ["cove", "ridge", "dunes"])
            precondition(el.attrs["loop"] == .bool(true) && el.attrs["auto"] != .bool(true))
            precondition(el.attrs["fullscreen"] == .bool(true))
            precondition(el.raw["parts"]["next"]["attrs"]["radius"].text == "xl")
        case "accordion":
            let items = s.root.first { $0.tag == "accordion" }!.items
            precondition(items.map { $0.attrs["part"].text } == ["meeting", "distance", "dogs"])
            precondition(items.filter { $0.attrs["open"] == .bool(true) }.map(\.label) == ["Where do we meet?"])
        case "disclosure":
            let el = s.root.first { $0.tag == "disclosure" }!
            precondition(el.label == "Route details" && el.attrs["open"] != .bool(true))
        case "breadcrumbs":
            precondition(s.press(s.button("Walks")) && s.shows("Walks"))
            precondition(s.press(s.button("Explore the coast")) && s.shows("Coast"))
            precondition(s.press(s.button("Open Opal Cove")) && s.shows("Opal Cove"))
            precondition(s.press(s.button("Coast")) && s.press(s.button("Open Amber Dunes")))
            precondition(s.shows("A boardwalk through the beach grass."))
            precondition(s.press(s.button("Walks")) && s.press(s.button("Explore the hills")))
            precondition(s.press(s.button("Open Juniper Ridge")) && s.press(s.button("Hills")))
        case "tooltip":
            let el = s.button("Follow Opal Cove")
            precondition(el.attrs["tooltip"].text.hasPrefix("Get new trail notes") && el.attrs["tooltip.help"] == .bool(true))
            precondition(el.attrs["tooltip.delay"] == .int(300) && el.attrs["tooltip.title"] == .string("Trail updates"))
            precondition(s.press(el))
            precondition(s.button("Following Opal Cove").attrs["tooltip"].text.hasPrefix("Unfollow"))
            precondition(s.button("Following Opal Cove").aria["pressed"] == .bool(true))
        case "trails":
            let a = try JotSession(saveFile: file)
            func check(_ app: JotSession, _ value: String) {
                let score = app.root.first { $0.attrs["part"] == .string("distance") }!
                precondition(score.text == value && score.attrs["color"] == .string("accent"))
                precondition(score.effective(width: 639)["fontSize"] == .string("xl"))
                precondition(score.effective(width: 640)["fontSize"] == .string("xxl"))
            }
            check(a, "2.4 km")
            precondition(a.press(a.button("Choose Juniper Ridge")))
            check(a, "5.8 km")
            let b = try JotSession(saveFile: file)
            check(b, "5.8 km")
            precondition(b.press(b.button("Undo")))
            check(b, "2.4 km")
        case "pairs":
            let a = try JotSession(saveFile: file)
            precondition(a.shows("Pairs left 6"))
            a.press(a.button("Undo"))
            precondition(a.root.revision == 0)
            let stale = a.button("4")
            a.press(a.button("6"))
            a.press(stale)
            precondition(a.root.revision == 1 && a.button("6").aria["pressed"] == .bool(true))
            a.press(a.button("4"))
            precondition(a.root.revision == 2 && a.shows("Pairs left 5"))
            let b = try JotSession(saveFile: file)
            precondition(b.shows("Pairs left 5") && b.storageNotice == nil)
            b.press(b.button("Undo"))
            precondition(b.shows("Pairs left 6") && b.button("Undo").disabled)
            let afterUndo = try JotSession(saveFile: file)
            precondition(afterUndo.shows("Pairs left 6") && afterUndo.button("Undo").disabled)
            precondition(!afterUndo.button("6").disabled && !afterUndo.button("4").disabled)
            precondition(a.shows("Pairs left 5") && independent.root.revision == 0)
            for (x, y) in [("6", "4"), ("3", "7"), ("9", "1"), ("5", "5"), ("8", "2"), ("2", "8")] {
                b.press(b.button(x))
                let next = b.root.first { $0.event != nil && $0.label == y && $0.aria["pressed"] != .bool(true) }!
                b.press(next)
            }
            precondition(b.shows("Board cleared.") && b.shows("Pairs left 0"))
            let c = try JotSession(saveFile: file)
            precondition(c.shows("Board cleared."))
            // The generated iOS preview scopes state by the exact source
            // schema. It may save without changing the previous host's file.
            let oldBytes = try Data(contentsOf: file)
            let scoped = try JotSession(saveFile: file, scopeBySchema: true)
            precondition(scoped.shows("Pairs left 6") && scoped.storageNotice == nil)
            scoped.press(scoped.button("6"))
            scoped.press(scoped.button("4"))
            let reopened = try JotSession(saveFile: file, scopeBySchema: true)
            precondition(reopened.shows("Pairs left 5") && reopened.storageNotice == nil)
            let unchanged = try Data(contentsOf: file)
            precondition(unchanged == oldBytes)
            let files = try FileManager.default.contentsOfDirectory(at: folder, includingPropertiesForKeys: nil)
            let current = files.first { $0.lastPathComponent.hasPrefix("session-") }!
            try Data("broken".utf8).write(to: current)
            let damaged = try JotSession(saveFile: file, scopeBySchema: true)
            precondition(damaged.storageNotice != nil)
            damaged.press(damaged.button("6"))
            let afterPress = try Data(contentsOf: current)
            precondition(afterPress == Data("broken".utf8))
            c.press(c.button("Restart"))
            precondition(c.shows("Pairs left 6"))
            try Data("broken".utf8).write(to: file)
            let d = try JotSession(saveFile: file)
            precondition(d.shows("Pairs left 6") && d.storageNotice != nil)
            let original = try Data(contentsOf: file)
            precondition(original == Data("broken".utf8))
            d.press(d.button("6"))
            let stillOriginal = try Data(contentsOf: file)
            precondition(stillOriginal == original && d.storageNotice != nil)
            let newer = Data(#"{"schema":"pairs-future","model":{}}"#.utf8)
            try newer.write(to: file)
            let future = try JotSession(saveFile: file)
            precondition(future.storageNotice != nil)
            future.press(future.button("6"))
            let preserved = try Data(contentsOf: file)
            precondition(preserved == newer)
            let e = try JotSession(saveFile: file.appendingPathComponent("unwritable"))
            e.press(e.button("6"))
            precondition(e.storageNotice != nil && e.root.revision == 1)
        case "market":
            func total(_ value: String) {
                precondition(s.root.first { $0.tag == "strong" && $0.text == value } != nil)
            }
            total("$11.50")
            s.press(s.button("Add Apples"))
            total("$13.50")
            s.press(s.button("Remove Apples"))
            total("$11.50")
            precondition(s.button("Remove Honey").disabled)
        case "drag":
            exerciseDrag(s, independent)
        case "launch":
            exerciseDrag(s, independent)
            let a = try JotSession(saveFile: file)
            func points(_ session: JotSession, _ name: String, _ value: Int, _ max: Int) {
                guard let bar = session.root.first({ $0.tag == "progress" && $0.label == name })
                else { fatalError(name) }
                precondition(bar.attrs["value"] == .int(value) && bar.attrs["max"] == .int(max))
            }
            points(a, "Launch progress", 9, 20)
            a.press(a.button("Complete Polish the board"))
            a.press(a.button("Team"))
            points(a, "Maya", 8, 9)
            let b = try JotSession(saveFile: file)
            points(b, "Maya", 8, 9)
            b.press(b.button("Activity"))
            precondition(b.shows("Finished Polish the board"))
            b.press(b.button("Undo"))
            points(b, "Launch progress", 9, 20)
            b.press(b.button("Add task"))
            let id = b.field("Task").id
            b.press(b.button("Save task"))
            precondition(b.focusRequest == id && b.field("Task").raw["error"]["code"] == .string("required"))
            precondition(b.edit(id, value: .string(" TEST offline SAVES ")))
            b.submit(from: id)
            precondition(b.field("Task").raw["error"]["code"] == .string("custom"))
            precondition(b.edit(id, value: .string("Publish the build")))
            b.submit(from: id)
            points(b, "Launch progress", 9, 22)
            b.press(b.button("Undo"))
            points(b, "Launch progress", 9, 20)
        case "pagination":
            let pager = s.root.first { $0.pager != nil }!
            precondition(pager.attrs["window"] == .int(3) && pager.attrs["pages"] == .int(24))
            precondition(!s.page(pager, to: 0) && !s.page(pager, to: 25))
            precondition(s.page(pager, to: 2))
            precondition(!s.page(pager, to: 3))
            precondition(s.root.first { $0.pager == 0 }?.attrs["value"] == .int(2))
        case "toast":
            s.press(s.button("Save walk"))
            let notice = s.root.first { $0.tag == "toast" }!
            precondition(s.dismissToast(notice))
            precondition(s.root.first { $0.tag == "toast" } == nil)
            precondition(!s.dismissToast(notice))
            s.press(s.button("Show notification"))
            s.press(s.button("Undo"))
            precondition(s.button("Save walk").event != nil)
        case "registration":
            let email = s.field("Email").id
            s.press(s.button("Continue"))
            precondition(s.focusRequest == email && s.field("Email").raw["error"].issue != nil)
            precondition(s.edit(email, value: .string("Jo@example.com")))
            s.submit(from: email)
            let name = s.field("Team name").id
            precondition(!s.edit(email, value: .string("stale")))
            precondition(s.edit(name, value: .string("Team name")))
            s.press(s.button("Join"))
            precondition(s.focusRequest == name)
            precondition(s.field("Team name").raw["error"].issue == "Use a name without spaces.")
            s.press(s.button("Back"))
            precondition(s.field("Email").attrs["value"] == .string("Jo@example.com"))
            s.submit(from: email)
            precondition(s.edit(name, value: .string("reserved")))
            s.press(s.button("Join"))
            precondition(s.message == "That name is taken.")
            precondition(s.edit(name, value: .string("Jot")))
            precondition(s.edit(s.field("Region").id, value: .int(2)))
            precondition(s.edit(s.field("Send team updates").id, value: .bool(true)))
            s.press(s.button("Join"))
            precondition(s.shows("Welcome, Jot") && s.shows("Your email is jo@example.com"))
            precondition(s.shows("South region") && s.shows("Updates enabled"))
        case "preferences":
            let code = s.field("Code").id
            precondition(s.edit(code, value: .string("A")))
            precondition(s.field("Code").raw["error"].issue != nil)
            precondition(s.edit(code, value: .string("CA")))
            precondition(s.edit(s.field("Size").id, value: .string("Small")))
            precondition(s.edit(s.field("Player").id, value: .int(10)))
            let seats = s.field("Seats").id
            precondition(s.edit(seats, value: .int(0)))
            s.focus(seats, active: false)
            precondition(s.field("Seats").raw["error"].issue == nil)
            s.press(s.button("Save"))
            precondition(s.focusRequest == seats && s.field("Seats").raw["error"].issue != nil)
            precondition(s.edit(seats, value: .int(4)))
            s.press(s.button("Save"))
            precondition(s.shows("CA / Small / 10 / 4"))
        case "guests":
            let ada = s.field("Guest").id
            let start = s.root.revision
            precondition(s.edit(ada, value: .string("Ada"), fromTextField: true))
            precondition(s.root.revision == start)
            precondition(s.edit(ada, value: .string("é"), fromTextField: true))
            precondition(s.edit(ada, value: .string("e\u{0301}"), fromTextField: true))
            precondition(s.root.revision == start + 2)
            precondition(s.field("Guest").attrs["value"].text.utf8.elementsEqual("e\u{0301}".utf8))
            precondition(s.edit(ada, value: .string("Jo")))
            s.press(s.button("Reverse"))
            precondition(s.field("Guest").id != ada)
            precondition(s.edit(ada, value: .string("Jot")))
            s.press(s.button("Save list"))
            precondition(s.shows("Ben, Jot"))
            s.press(s.button("Lock"))
            precondition(!s.edit(ada, value: .string("Oops")))
        case "basket":
            precondition(s.shows("Total $8.60"))
            let add = s.button("Add Apple")
            s.press(s.button("Remove Honey"))
            precondition(s.root.revision == 0)
            s.press(add)
            precondition(s.shows("Total $9.65") && independent.shows("Total $8.60"))
            s.press(add)
            precondition(s.root.revision == 1 && s.shows("Total $9.65"))
            s.press(s.button("Remove Apple"))
            precondition(s.shows("Total $8.60"))
        case "studio":
            s.press(s.button("Edit"))
            let id = s.field("Workspace name").id
            precondition(s.edit(id, value: .string("X")))
            s.press(s.button("Save name"))
            precondition(s.message == "Enter at least two characters." && s.shows("Northstar"))
            precondition(s.edit(id, value: .string(" Ocean ")))
            let before = s.root.revision
            s.press(s.button("Save name"))
            precondition(s.root.revision == before + 1 && s.shows("Ocean") && s.shows("Welcome to Ocean"))
            s.press(s.button("Settings"))
            precondition(s.shows("Banner · OCEAN") && s.shows("Saved changes · 1"))
            precondition(independent.shows("Welcome to Northstar"))
        case "profile":
            let id = s.field("Your name").id
            precondition(s.edit(id, value: .string("👨‍👧‍👦")))
            s.press(s.button("Save"))
            precondition(s.message == "Enter at least two characters." && s.shows("Hello, Jacob"))
            precondition(s.edit(id, value: .string("👨‍👧‍👦é")))
            s.press(s.button("Save"))
            precondition(s.message == nil && s.shows("Hello, 👨‍👧‍👦é"))
        default: fatalError("Unknown fixture")
        }
        precondition(independent.root.revision == 0)
        print("Swift ↔ Rust · \(example) passed")
    }
}
