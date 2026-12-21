import Foundation

// The native table projection runs without launching an application or window.
@main
struct AppleTableChecks {
    static func main() {
        func item(_ parts: String...) -> JotValue {
            .object(["tag": .string("item"), "content": .array(parts.map(JotValue.string))])
        }
        func row(_ key: Int, _ name: String, _ booked: String) -> JotValue {
            .object(["tag": .string("entry"), "attrs": .object(["key": .int(key)]),
                     "children": .array([item(name), item(booked, " / ", "12")])])
        }
        func table(_ entries: [JotValue], labels: [String]) -> JotTableRows {
            var rows = entries
            if !labels.isEmpty {
                rows.insert(.object(["tag": .string("headers"),
                                     "children": .array(labels.map { item($0) })]), at: 0)
            }
            return JotTableRows(JotNode(.object(["tag": .string("table"), "children": .array(rows)]),
                                        revision: 1))
        }

        let labels = ["Session", "Booked"]
        let first = table([row(1, "Photo walk", "2")], labels: labels)
        precondition(first.headers.map(\.text) == labels)
        precondition(first.entries.count == 1)
        let cells = first.entries[0].cells
        precondition(cells.map(\.heading) == labels)
        precondition(cells.map(\.item.text) == ["Photo walk", "2 / 12"])

        let second = table([row(3, "Concert", "0"), row(1, "Photo walk", "4")], labels: labels)
        precondition(second.entries[1].id == first.entries[0].id)
        precondition(second.entries[1].cells[1].id == cells[1].id)
        precondition(second.entries[1].cells[1].item.text == "4 / 12")
        let plain = table([row(1, "Photo walk", "4")], labels: [])
        precondition(plain.headers.isEmpty && plain.entries[0].cells.allSatisfy { $0.heading == nil })
        precondition(plain.entries[0].id == first.entries[0].id)
        let empty = table([], labels: labels)
        precondition(empty.entries.isEmpty && empty.headers.map(\.text) == labels)
        print("Apple tables passed inline counts, labels, keyed updates, headerless and empty states")
    }
}
