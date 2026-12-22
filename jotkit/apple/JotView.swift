import SwiftUI

private struct JotNativeParts: EnvironmentKey {
    static let defaultValue: Set<String> = []
}

private extension EnvironmentValues {
    var jotNativeParts: Set<String> {
        get { self[JotNativeParts.self] }
        set { self[JotNativeParts.self] = newValue }
    }
}

#if os(iOS)
/// An opt-in host for a single session whose Jot model owns the route.
/// IDs identify stack levels. Titles and actions can change without a push.
struct JotDestination {
    let id: String
    let title: String
    let back: String
}

/// Both renderer paths use the system path and pop gesture. A binding
/// callback can arrive after another navigation completed.
struct JotNativeStack<Screen: View>: View {
    let path: [String]
    let pop: ([String], [String]) -> Void
    @ViewBuilder let screen: (String?) -> Screen

    var body: some View {
        NavigationStack(path: Binding(get: { path }, set: { target in
            guard target.count < path.count, path.starts(with: target) else { return }
            pop(path, target)
        })) {
            screen(nil).navigationDestination(for: String.self) { screen($0) }
        }
    }
}

struct JotNavigationStack<Controls: View>: View {
    let session: JotSession
    let title: String
    var replacing: Set<String> = []
    let destinations: (JotNode) -> [JotDestination]
    @ViewBuilder let controls: () -> Controls

    private var steps: [JotDestination] { destinations(session.root) }

    // A completed native Back, swipe, or long-press jump must go through
    // every Jot action in order. Ignore a callback from an obsolete path.
    private func pop(from path: [String], to target: [String]) {
        for count in (target.count + 1 ... path.count).reversed() {
            let current = steps
            guard current.map(\.id).elementsEqual(path.prefix(count)),
                  let last = current.last, let button = session.navigationButton(last.back),
                  session.press(button) else { return }
        }
    }

    private func page(_ id: String?) -> some View {
        let stack = steps
        let step = stack.first { $0.id == id }
        let active = stack.last?.id == id
        let blocked = active && id != nil && step.flatMap { session.navigationButton($0.back) }?.disabled != false
        return JotNavigationPage(session: session, active: active)
            .navigationTitle(step?.title ?? title)
            .navigationBarTitleDisplayMode(.inline)
            .navigationBarBackButtonHidden(blocked)
            .toolbar {
                ToolbarItemGroup(placement: .topBarTrailing) {
                    if active { controls() }
                }
            }
    }

    var body: some View {
        let path = steps.map(\.id)
        JotNativeStack(path: path, pop: pop, screen: page)
        .environment(\.jotNativeParts, replacing)
        .id(ObjectIdentifier(session))
    }
}

// Keep a noninteractive preview of the previous level during interactive
// transitions. Only the top screen owns focus, drawers and live notices.
private struct JotNavigationPage: View {
    let session: JotSession
    let active: Bool
    @State private var preview: JotNode?
    @FocusState private var focus: String?

    var body: some View {
        Group {
            if active {
                JotScreen(session: session)
            } else if let preview {
                GeometryReader { proxy in
                    ScrollView {
                        VStack(alignment: .leading, spacing: 18) {
                            JotItems(node: preview, session: session, focus: $focus, width: proxy.size.width)
                        }.padding(proxy.size.width < 360 ? 16 : 24)
                    }
                }.allowsHitTesting(false).accessibilityHidden(true)
            } else {
                Color.clear
            }
        }
        .onChange(of: session.root.revision, initial: true) {
            if active { preview = session.root }
        }
    }
}
#endif

private extension JotNode {
    // Keep page navigation in place as short and long content replace one
    // another. A stand-alone control such as a counter can still center.
    var pinsContent: Bool {
        hasPageHeader || items.contains { ["tabs", "accordion", "drawer", "disclosure"].contains($0.tag) }
    }

    var hasPageHeader: Bool {
        guard let first = children.first else { return false }
        if first.tag == "header" || first.tag == "nav" { return true }
        return first.tag == "flex" && first.attrs["dir"].text == "row"
            && first.children.contains { $0.tag == "heading" }
    }
}

/// Optional SwiftUI host. Adopt Citrilith Luma colors with native fonts and controls.
struct JotScreen: View {
    let session: JotSession
    @FocusState private var focused: String?
    @Environment(\.colorScheme) private var appearance
    @Environment(\.jotDecorations) private var decorations
    private var theme: String { decorations.theme(for: session.root) }

    var body: some View {
        GeometryReader { proxy in
            ScrollViewReader { scroll in
                ScrollView {
                    JotContent(session: session, focus: $focused, width: proxy.size.width)
                        .frame(maxWidth: .infinity)
                        .frame(minHeight: proxy.size.height, alignment: session.root.pinsContent ? .top : .center)
                        .id("jot.screen.top")
                }
                .onChange(of: session.root.first { $0.tag == "form" }?.id) {
                    if session.focusRequest == nil { scroll.scrollTo("jot.screen.top", anchor: .top) }
                }
                .overlayPreferenceValue(JotNotices.self, alignment: .bottom) { ids in
                    VStack(spacing: 10) {
                        ForEach(ids, id: \.self) { id in
                            if let notice = session.root.first({ $0.id == id }) {
                                JotToast(node: notice, session: session, focus: $focused, width: proxy.size.width)
                                    .id(notice.items.map(\.text) + [notice.attrs["duration"].text])
                            }
                        }
                    }
                    .padding().frame(maxWidth: 510)
                }
                .scrollDismissesKeyboard(.interactively)
                .onChange(of: session.root.revision) {
                    if let id = session.focusRequest {
                        scroll.scrollTo(id, anchor: .center)
                        focused = id
                    }
                }
                .onChange(of: focused) { old, new in
                    if let old { session.focus(old, active: false) }
                    if let new { session.focus(new, active: true) }
                }
            }
        }
        .modifier(JotDrawerHost(session: session, focus: $focused))
        .background(JotLuma(appearance, theme).paper.ignoresSafeArea())
        .environment(\.jotTheme, theme)
        .id(session.root.id)
        .onChange(of: session.root.id) { focused = nil }
    }
}

// BEGIN CITRILITH PALETTES
private struct JotColors: Sendable {
    let paper: Int, ink: Int, muted: Int, action: Int
    let input: Int, line: Int, brand: Int, onBrand: Int
    let tone: Int, pressed: Int, stroke: Int, well: Int
    let focus: Int, accent: Int, shade: Int

    static func named(_ name: String, dark: Bool) -> Self? {
        switch (name, dark) {
        case ("ocean", false):
            Self(
                paper: 0xe2f2fc, ink: 0x122e50, muted: 0x385f7d, action: 0x124d88,
                input: 0xf4fbff, line: 0x83a8c4, brand: 0x175395, onBrand: 0xffffff,
                tone: 0xc9e8ff, pressed: 0x9ed4fa, stroke: 0xc5dded, well: 0xccdfea,
                focus: 0x125489, accent: 0xc0e3fa, shade: 0x164668)
        case ("ocean", true):
            Self(
                paper: 0x091d31, ink: 0xe8f6ff, muted: 0xabcbe5, action: 0x8edbff,
                input: 0x102f49, line: 0x5486a8, brand: 0x80d5ff, onBrand: 0x09273c,
                tone: 0x164364, pressed: 0x1a537b, stroke: 0x214360, well: 0x07192a,
                focus: 0x87dbff, accent: 0x173f60, shade: 0x19465c)
        case ("juniper", false):
            Self(
                paper: 0xe4f0e9, ink: 0x193b31, muted: 0x435f55, action: 0x115c4a,
                input: 0xf6fcf8, line: 0x89ab9b, brand: 0xd4eee6, onBrand: 0x115646,
                tone: 0xd6f0e3, pressed: 0xbce4d2, stroke: 0xc1d9cc, well: 0xcfdfd4,
                focus: 0x12634b, accent: 0xd4eee6, shade: 0x1a4337)
        case ("juniper", true):
            Self(
                paper: 0x0e241f, ink: 0xe4f8ee, muted: 0xa9cebd, action: 0x94eac0,
                input: 0x19382f, line: 0x557f6f, brand: 0x285747, onBrand: 0xc4ffe2,
                tone: 0x204638, pressed: 0x29513e, stroke: 0x2d5545, well: 0x0c1c19,
                focus: 0x8ae7b5, accent: 0x25483a, shade: 0x285344)
        case ("sunset", false):
            Self(
                paper: 0xf8ebe4, ink: 0x4b2927, muted: 0x7f5145, action: 0x903617,
                input: 0xfff9f3, line: 0xbe8e7f, brand: 0xffe2ce, onBrand: 0x833818,
                tone: 0xffe4d0, pressed: 0xf7c6a7, stroke: 0xe7cabc, well: 0xf3dacf,
                focus: 0xa84322, accent: 0xffe4d0, shade: 0x66332e)
        case ("sunset", true):
            Self(
                paper: 0x2a181e, ink: 0xfff3e9, muted: 0xe0beb1, action: 0xffbb95,
                input: 0x43262a, line: 0xa17162, brand: 0x773e28, onBrand: 0xffe1cc,
                tone: 0x593129, pressed: 0x6a392e, stroke: 0x633938, well: 0x231317,
                focus: 0xffb489, accent: 0x6a392e, shade: 0x693c38)
        case ("iris", false):
            Self(
                paper: 0xeeebfa, ink: 0x312950, muted: 0x605785, action: 0x5638a7,
                input: 0xfaf9ff, line: 0xa39bc5, brand: 0x6035be, onBrand: 0xffffff,
                tone: 0xe7dcff, pressed: 0xd5c2ff, stroke: 0xdad3ee, well: 0xdfdcf2,
                focus: 0x5a34b6, accent: 0xe5dcff, shade: 0x40336a)
        case ("iris", true):
            Self(
                paper: 0x1a172d, ink: 0xf4efff, muted: 0xcdc2e8, action: 0xcbb1ff,
                input: 0x2b2647, line: 0x776aa1, brand: 0xcdb8ff, onBrand: 0x271a48,
                tone: 0x423466, pressed: 0x503784, stroke: 0x473d6c, well: 0x161228,
                focus: 0xcbb5ff, accent: 0x4b3971, shade: 0x4e3e7c)
        case ("graphite", false):
            Self(
                paper: 0xf2f3f4, ink: 0x191b1d, muted: 0x525961, action: 0x21252b,
                input: 0xffffff, line: 0x818992, brand: 0x22272c, onBrand: 0xffffff,
                tone: 0xeeeeef, pressed: 0xe1e3e6, stroke: 0xd2d6da, well: 0xe5e8ea,
                focus: 0x24282e, accent: 0xe4e6e9, shade: 0x262b30)
        case ("graphite", true):
            Self(
                paper: 0x151618, ink: 0xf7f8f9, muted: 0xc4c8ce, action: 0xeff1f4,
                input: 0x24272b, line: 0x797f86, brand: 0xf3f4f5, onBrand: 0x131416,
                tone: 0x34373b, pressed: 0x464b50, stroke: 0x44484f, well: 0x0e0f10,
                focus: 0xedf2ff, accent: 0x43474c, shade: 0x42464e)
        default: nil
        }
    }
}
// END CITRILITH PALETTES

private struct JotThemeKey: EnvironmentKey {
    static let defaultValue = "luma"
}

extension EnvironmentValues {
    var jotTheme: String {
        get { self[JotThemeKey.self] }
        set { self[JotThemeKey.self] = newValue }
    }
    var jotPalette: JotLuma { JotLuma(colorScheme, jotTheme) }
}

/// Resolve the screen's semantic colors against the current appearance.
/// A system color-scheme change never recreates the Jot session.
struct JotLuma: Sendable {
    private let dark: Bool
    private let colors: JotColors?
    let flat: Bool

    init(_ scheme: ColorScheme, _ name: String = "luma") {
        dark = scheme == .dark
        colors = JotColors.named(name, dark: dark)
        flat = name == "graphite"
    }

    func color(_ light: Int, _ night: Int) -> Color { rgb(dark ? night : light) }

    private func rgb(_ code: Int) -> Color {
        Color(
            .sRGB, red: Double((code >> 16) & 255) / 255,
            green: Double((code >> 8) & 255) / 255, blue: Double(code & 255) / 255)
    }

    var paper: Color { colors.map { rgb($0.paper) } ?? color(0xe8eef4, 0x162333) }
    var ink: Color { colors.map { rgb($0.ink) } ?? color(0x253b51, 0xf0f6fb) }
    var muted: Color { colors.map { rgb($0.muted) } ?? color(0x52687d, 0xb9cce0) }
    var action: Color { colors.map { rgb($0.action) } ?? color(0x175395, 0xa9d6ff) }
    var brand: Color { colors.map { rgb($0.brand) } ?? action }
    var onBrand: Color { colors.map { rgb($0.onBrand) } ?? color(0xffffff, 0x142334) }
    var input: Color { colors.map { rgb($0.input) } ?? color(0xf5f8fb, 0x203348) }
    var line: Color { colors.map { rgb($0.line) } ?? color(0xa1b3c3, 0x617c96) }
    var border: Color { colors.map { rgb($0.line) } ?? color(0x7ea9d3, 0x5a88b5) }
    var stroke: Color { colors.map { rgb($0.stroke) } ?? color(0xc8d5e0, 0x354e67) }
    var well: Color { colors.map { rgb($0.well) } ?? color(0xdce6ef, 0x132132) }
    var accent: Color { colors.map { rgb($0.accent) } ?? color(0xd7eafa, 0x233f5c) }
    var focus: Color { colors.map { rgb($0.focus) } ?? color(0x245cb0, 0xa4d6ff) }
    var warning: Color { color(0xa12632, 0xff9c89) }
    var highlight: Color {
        if flat { return stroke }
        if colors != nil { return line.opacity(0.43) }
        return color(0xffffff, 0x34495f).opacity(dark ? 0.46 : 0.85)
    }
    var shade: Color {
        if flat { return .clear }
        if let colors { return rgb(colors.shade).opacity(0.25) }
        return color(0x9eafc0, 0x081425).opacity(dark ? 0.72 : 0.55)
    }

    func surface(primary: Bool, pressed: Bool) -> LinearGradient {
        let start: Color
        let end: Color
        if let colors {
            start = primary ? rgb(colors.tone) : input
            end = primary ? rgb(colors.pressed) : paper
        } else {
            start = primary ? color(0xdbeefb, 0x2b4b6a) : color(0xf1f6fa, 0x27394d)
            end = primary ? color(0xbfdef4, 0x1a3550) : color(0xdfe7ee, 0x1b2b3c)
        }
        let fill = pressed ? end : start
        return LinearGradient(
            colors: flat ? [fill,fill] : pressed ? [end, start] : [start, end],
            startPoint: UnitPoint(x: 0.37, y: 0), endPoint: UnitPoint(x: 0.63, y: 1))
    }
}

struct JotContent: View {
    let session: JotSession
    let focus: FocusState<String?>.Binding
    let width: CGFloat
    @Environment(\.jotPalette) private var luma

    private var preferredWidth: CGFloat {
        let grid = session.root.first { $0.tag == "grid" && $0.effective(width: width)["cols"]["mode"].text == "fit" }
        return session.root.hasPageHeader || grid != nil ? 1160 : 560
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 18) {
            JotItems(node: session.root, session: session, focus: focus, width: width)
            if let message = session.message {
                Label(message, systemImage: "exclamationmark.circle")
                    .foregroundStyle(luma.warning).accessibilityIdentifier("jot.error")
            }
            if session.loadFailed {
                Button("Try loading again") { session.retryLoads() }
                    .buttonStyle(JotButton("secondary"))
                    .accessibilityIdentifier("jot.retryLoad")
            }
            if let notice = session.storageNotice {
                Label(notice, systemImage: "externaldrive.badge.exclamationmark")
                    .font(.footnote).foregroundStyle(.secondary)
            }
        }
        .foregroundStyle(luma.ink)
        .tint(luma.action)
        .padding(width < 360 ? 16 : 24)
        .frame(maxWidth: preferredWidth, alignment: .leading)
    }
}

struct JotItems: View {
    let node: JotNode
    let session: JotSession
    let focus: FocusState<String?>.Binding
    let width: CGFloat
    var between = false
    @Environment(\.jotNativeParts) private var nativeParts

    var body: some View {
        let content = nativeParts.isEmpty ? node.items : node.items.filter {
            let part = $0.attrs["part"].text
            return part.isEmpty || !nativeParts.contains(part)
        }
        ForEach(content) { child in
            if between && child.id != content.first?.id { Spacer(minLength: 0) }
            JotElement(node: child, session: session, focus: focus, width: width, tile: node.tag == "grid")
                .id(child.id)
        }
    }
}

// The IR uses the same inline item nodes for list entries and table cells.
// Keep the original keyed paths when a row moves or the headers change.
struct JotTableRows {
    struct Cell: Identifiable {
        let item: JotNode
        let heading: String?
        var id: String { item.id }
    }
    struct Row: Identifiable {
        let id: String
        let cells: [Cell]
    }
    let headers: [JotNode]
    let entries: [Row]

    init(_ table: JotNode) {
        let columns = table.items.first { $0.tag == "headers" }?.items ?? []
        headers = columns
        entries = table.items.filter { $0.tag == "entry" }.map { row in
            Row(id: row.id, cells: row.items.enumerated().map { index, item in
                Cell(item: item, heading: columns.indices.contains(index) ? columns[index].text : nil)
            })
        }
    }
}

private struct JotTable: View {
    let node: JotNode
    let session: JotSession
    let focus: FocusState<String?>.Binding
    let width: CGFloat
    @Environment(\.jotPalette) private var luma

    private func cell(_ item: JotNode) -> some View {
        JotElement(node: item, session: session, focus: focus, width: width, tile: false)
    }

    var body: some View {
        let rows = JotTableRows(node)
        ViewThatFits(in: .horizontal) {
            Grid(alignment: .topLeading, horizontalSpacing: 18, verticalSpacing: 10) {
                if !rows.headers.isEmpty {
                    GridRow {
                        ForEach(rows.headers) { item in
                            cell(item).font(.subheadline.bold()).foregroundStyle(luma.muted)
                                .accessibilityAddTraits(.isHeader)
                        }
                    }
                }
                ForEach(rows.entries) { row in
                    GridRow {
                        ForEach(row.cells) { entry in
                            cell(entry.item)
                                .accessibilityLabel(Text(verbatim: [entry.heading, entry.item.label]
                                    .compactMap { $0 }.joined(separator: ", ")))
                        }
                    }
                }
            }
            // On narrow displays, repeat column labels so every value keeps
            // its meaning without requiring a second scrolling direction.
            VStack(alignment: .leading, spacing: 12) {
                if rows.entries.isEmpty {
                    ForEach(rows.headers) { item in cell(item).accessibilityAddTraits(.isHeader) }
                }
                ForEach(rows.entries) { row in
                    if row.id != rows.entries.first?.id { Divider() }
                    JotFlow(gap: 14) {
                        ForEach(row.cells) { entry in
                            VStack(alignment: .leading, spacing: 3) {
                                if let heading = entry.heading {
                                    Text(verbatim: heading).font(.caption.weight(.medium)).foregroundStyle(luma.muted)
                                }
                                cell(entry.item)
                            }
                            .accessibilityElement(children: .combine)
                        }
                    }
                }
            }
        }
        .monospacedDigit()
        .accessibilityElement(children: .contain)
        .accessibilityLabel(Text(verbatim: node.label))
    }
}

struct JotElement: View {
    let node: JotNode
    let session: JotSession
    let focus: FocusState<String?>.Binding
    let width: CGFloat
    let tile: Bool
    var breadcrumb = false
    @Environment(\.jotCommit) private var commit
    @Environment(\.dynamicTypeSize) private var typeSize
    @Environment(\.jotPalette) private var luma

    @Environment(\.jotLabel) private var labelContent
    @Environment(\.jotDecorations) private var decorations
    private var part: String { node.attrs["part"].text }
    private var attrs: JotValue { node.effective(width: width) }
    private var style: JotStyle { JotStyle(attrs) }
    private var isButton: Bool { node.tag == "button" || node.event != nil }
    private var items: JotItems {
        JotItems(node: node, session: session, focus: focus, width: width)
    }
    private var row: JotItems {
        JotItems(node: node, session: session, focus: focus, width: width, between: attrs["justify"].text == "between")
    }
    private var spacing: CGFloat { Self.length(attrs["gap"], fallback: node.drop == nil ? 14 : 10) }
    private var defaultInset: CGFloat {
        if node.tag == "card" {
            if node.variant == "flat" { return 0 }
            return node.drop == nil ? 16 : 10
        }
        return simpleDrag ? 10 : 0
    }
    private var simpleDrag: Bool {
        node.drag != nil && ["flex", "section"].contains(node.tag) && !node.items.isEmpty && node.items.allSatisfy { item in
            item.tag == "text" || item.tag == "heading" || item.tag == "badge" || item.tag == ""
        }
    }
    private var grow: Bool { (attrs["grow"].number ?? 0) > 0 }
    private var compact: Bool { attrs["size"].text == "sm" && !grow && !tile }
    // A ghost button led by strong text with only spans after it can use
    // the platform's stacked title and secondary label treatment.
    private var captioned: Bool {
        guard node.tag == "button", node.variant == "ghost", node.children.first?.tag == "strong" else { return false }
        let tail = node.children.dropFirst()
        return tail.contains { $0.tag == "span" } && tail.allSatisfy {
            $0.tag == "span" || $0.tag.isEmpty && $0.text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
        }
    }
    private var inline: Bool { node.children.contains { !$0.tag.isEmpty } }

    var body: some View {
        movable
            .disabled(node.disabled)
            .accessibilityHidden(node.aria["hidden"] == .bool(true))
            .modifier(JotType(style: isButton ? JotStyle() : style))
            .padding(isButton ? 0 : style.padding(defaultInset))
            .frame(maxWidth: grow || node.tag == "card" || node.drop != nil ? .infinity : nil,
                   maxHeight: tile && node.drop != nil ? .infinity : nil, alignment: .topLeading)
            .background {
                if !isButton {
                    let palette = luma
                    let card = node.tag == "card" && node.variant != "flat"
                    let raised = card && node.variant != "bordered"
                    let shape = RoundedRectangle(cornerRadius: style.radius(card ? 18 : simpleDrag ? 12 : 0), style: .continuous)
                    let fill = style.color("bg", palette).map(AnyShapeStyle.init)
                    if simpleDrag && fill == nil {
                        shape.fill(palette.input)
                            .shadow(color: palette.shade.opacity(0.55), radius: 2, y: 2)
                            .overlay(shape.strokeBorder(palette.highlight, lineWidth: 1))
                    } else if card || fill != nil {
                        shape.fill(fill ?? AnyShapeStyle(palette.surface(primary: false, pressed: false)))
                            .shadow(color: raised ? palette.highlight : .clear, radius: 4, x: -3, y: -3)
                            .shadow(color: raised ? palette.shade : .clear, radius: 5, x: 4, y: 5)
                    }
                    if let line = style.color("borderColor", palette) ?? (card ? raised ? palette.highlight : palette.line : nil) {
                        shape.strokeBorder(line)
                    }
                }
            }
            .modifier(JotDragItem(session: session, node: node))
            .modifier(JotDropZone(session: session, node: node))
    }

    @ViewBuilder private var movable: some View {
        // A two-line summary places the grip beside the text. Custom rows
        // and interactive children keep their authored layout.
        if simpleDrag, node.items.count == 2, attrs["dir"].text != "row", attrs["gap"] == .null,
           node.items.allSatisfy({ $0.tag == "text" && $0.event == nil }) {
            HStack(alignment: .center, spacing: 0) {
                JotMoveGrip(session: session, node: node, focus: focus, width: width)
                    .padding(.leading, -16)
                VStack(alignment: .leading, spacing: 6) {
                    JotElement(node: node.items[0], session: session, focus: focus, width: width, tile: false)
                        .environment(\.jotLabel, true)
                        .font(.caption.bold()).foregroundStyle(luma.action)
                        .padding(.horizontal, 7).padding(.vertical, 4)
                        .background(luma.action.opacity(0.09), in: .rect(cornerRadius: 6))
                    JotElement(node: node.items[1], session: session, focus: focus, width: width, tile: false)
                        .environment(\.jotLabel, true)
                        .font(.subheadline.weight(.semibold)).foregroundStyle(luma.ink)
                        .fixedSize(horizontal: false, vertical: true)
                }
                .frame(maxWidth: .infinity, minHeight: 53, alignment: .leading)
            }
        } else if node.drag != nil {
            HStack(alignment: .center, spacing: 4) {
                element.frame(maxWidth: .infinity, alignment: .leading)
                JotMoveGrip(session: session, node: node, focus: focus, width: width)
            }
        } else { element }
    }

    // Button captions and their selection state remain one accessible target.
    @ViewBuilder private var captionedLabel: some View {
        let palette = luma
        let selected = node.aria["pressed"] == .bool(true)
        let thumb = decorations.thumbnails[part] ?? decorations.covers[part]
        let symbol = decorations.symbols[part]
        HStack(alignment: .center, spacing: 12) {
            if let thumb {
                JotArtwork(name: thumb, ratio: 1.25).frame(width: 54)
            } else if symbol != nil {
                JotSymbol(name: symbol)
                    .font(.title3.weight(.medium))
                    .frame(width: 54, height: 43)
                    .background(palette.action.opacity(0.09), in: .rect(cornerRadius: 12))
            }
            VStack(alignment: .leading, spacing: 3) {
                Text(verbatim: node.children.first?.text ?? "").font(.headline)
                JotFlow(gap: 7) {
                    ForEach(node.children.dropFirst().filter { $0.tag == "span" && !$0.text.isEmpty }) { caption in
                        Text(verbatim: caption.text)
                            .font(.subheadline).foregroundStyle(palette.muted)
                    }
                }
            }
            .fixedSize(horizontal: false, vertical: true)
            if node.aria["pressed"] != .null {
                Spacer(minLength: 0)
                Image(systemName: selected ? "checkmark.circle.fill" : "circle")
                    .font(.title3).foregroundStyle(selected ? palette.action : palette.border)
                    .accessibilityHidden(true)
            } else if thumb != nil {
                Spacer(minLength: 0)
                Image(systemName: "chevron.forward").font(.subheadline.weight(.semibold))
                    .foregroundStyle(palette.muted).accessibilityHidden(true)
            }
        }
    }

    @ViewBuilder private var element: some View {
        if node.tag == "button" || node.event != nil {
            Button {
                if session.press(node) { commit() }
            } label: {
                if !node.raw["children"].values.isEmpty {
                    VStack(alignment: .leading, spacing: spacing) { items }
                } else if captioned {
                    captionedLabel
                } else if node.variant == "ghost", node.aria["pressed"] != .null {
                    HStack(spacing: 10) {
                        JotSymbol(name: decorations.symbols[part])
                        Text(verbatim: node.text).multilineTextAlignment(.leading)
                        Spacer(minLength: 4)
                        Image(systemName: "checkmark").font(.headline).accessibilityHidden(true)
                            .opacity(node.aria["pressed"] == .bool(true) ? 1 : 0)
                    }
                } else {
                    Text(verbatim: node.text)
                }
            }
            .buttonStyle(
                JotButton(variant: breadcrumb ? "breadcrumb" : node.variant, tile: tile, selected: node.aria["pressed"] == .bool(true),
                          compact: compact || breadcrumb, large: attrs["size"].text == "lg", captioned: captioned, style: style)
            )
            .disabled(node.event == nil)
            .accessibilityLabel(Text(verbatim: node.label))
            .accessibilityAddTraits(node.aria["pressed"] == .bool(true) ? .isSelected : [])
            .accessibilityValue(Text(verbatim: captioned && node.aria["label"] != .null
                ? node.children.filter { $0.tag == "span" }.map(\.text).joined(separator: ", ") : ""))
            .accessibilityIdentifier("jot.button." + (node.event.map(String.init) ?? node.id))
            .modifier(JotTooltip(node: node, width: width))
        } else {
            switch node.tag {
            case "popover", "drawer", "dialog", "disclosure":
                JotSurface(session: session, node: node, focus: focus, width: width)
            case "accordion", "tabs", "breadcrumbs", "pagination", "toast", "carousel":
                JotControls(session: session, node: node, focus: focus, width: width)
            case "card":
                if let thumb = decorations.thumbnails[part] {
                    HStack(alignment: .center, spacing: 14) {
                        JotArtwork(name: thumb, ratio: 1.25).frame(width: 78)
                        VStack(alignment: .leading, spacing: style.gap(5)) { items }
                    }
                } else {
                    VStack(alignment: .leading, spacing: node.variant == "flat" ? style.gap(9) : spacing) {
                        if let cover = decorations.covers[part] { JotArtwork(name: cover) }
                        items
                    }
                }
            case "heading":
                let header: Font = switch node.variant {
                case "1": .largeTitle.bold()
                case "2": .title2.bold()
                case "3": .title3.bold()
                default: .headline
                }
                Group {
                    if let mark = decorations.marks[part] {
                        HStack(spacing: 5) {
                            Image(mark).resizable().scaledToFit()
                                .frame(width: 28, height: 28)
                                .accessibilityHidden(true)
                            prose
                        }
                    } else { prose }
                }
                .modifier(JotType(style: style, font: header))
                .tracking(-0.75)
                .accessibilityAddTraits(.isHeader)
            case "text" where decorations.dropHints.contains(part):
                HStack(spacing: 6) {
                    JotSymbol(name: decorations.symbols[part])
                    prose
                }
                .font(.subheadline.weight(.medium))
                .foregroundStyle(luma.muted)
                .padding(.horizontal, 6)
                .frame(maxWidth: .infinity, minHeight: 66)
                .overlay {
                    RoundedRectangle(cornerRadius: 12)
                        .strokeBorder(luma.line, style: StrokeStyle(lineWidth: 1.5, dash: [5, 4]))
                        .allowsHitTesting(false)
                }
            case "text":
                Group {
                    if let icon = decorations.symbols[part] {
                        HStack(spacing: 6) {
                            JotSymbol(name: icon)
                            prose
                        }
                    } else { prose }
                }
                .modifier(JotType(style: style, font: labelContent ? nil : node.variant == "lead" ? .headline : .body,
                                  color: labelContent ? nil : node.variant == "lead" ? luma.action : luma.muted))
            case "link":
                if let url = URL(string: attrs["url"].text),
                    ["https", "http", "mailto", "tel"].contains(url.scheme?.lowercased() ?? "")
                {
                    if breadcrumb {
                        Link(destination: url) { Text(verbatim: node.text) }
                            .buttonStyle(JotButton("breadcrumb", small: true, style: style))
                            .accessibilityLabel(Text(verbatim: node.label))
                    } else {
                        Link(destination: url) { Text(verbatim: node.text).underline() }
                            .accessibilityLabel(Text(verbatim: node.label))
                    }
                } else {
                    Text(verbatim: node.text)
                }
            case "progress":
                if let amount = attrs["value"].number, let total = attrs["max"].number, total > 0 {
                    ProgressView(value: amount, total: total)
                        .progressViewStyle(JotProgress())
                        .accessibilityLabel(Text(verbatim: node.label))
                        .accessibilityValue(Text((amount / total).formatted(.percent.precision(.fractionLength(0)))))
                }
            case "field":
                JotField(node: node, session: session, focus: focus)
            case "grid":
                if attrs["cols"]["mode"].text == "fit", node.items.allSatisfy({ $0.drop != nil }) {
                    // A fit grid cannot leave an unoccupied lane. Its actual
                    // proposed width can be smaller than the device viewport.
                    JotBoardLayout(
                        rule: attrs["cols"], columnGap: Self.length(attrs["gap-col"], fallback: spacing),
                        rowGap: Self.length(attrs["gap-row"], fallback: spacing),
                        accessible: typeSize.isAccessibilitySize
                    ) { items }
                } else {
                    LazyVGrid(columns: columns, spacing: Self.length(attrs["gap-row"], fallback: spacing)) { items }
                }
            case "flex" where attrs["dir"].text == "row":
                if typeSize.isAccessibilitySize {
                    VStack(alignment: .leading, spacing: spacing) { items }
                } else if attrs["wrap"] == .bool(true) {
                    JotFlow(gap: spacing, justify: attrs["justify"].text, align: attrs["align"].text) { items }
                } else if node.children.contains(where: { ($0.effective(width: width)["grow"].number ?? 0) > 0 }) {
                    HStack(alignment: .center, spacing: spacing) { row }
                } else {
                    ViewThatFits(in: .horizontal) {
                        HStack(alignment: .center, spacing: spacing) { row }
                        VStack(alignment: .leading, spacing: spacing) { items }
                    }
                }
            case "strong": prose.bold()
            case "em": prose.italic()
            case "code", "codeblock": prose.font(.system(.body, design: .monospaced))
            case "span" where decorations.badges.contains(part):
                prose.font(.caption.bold().monospacedDigit()).foregroundStyle(luma.action)
                    .padding(.horizontal, 7).frame(minWidth: 24, minHeight: 24)
                    .background(luma.action.opacity(0.1), in: Capsule())
            case "span", "": prose
            case "image":
                if JotSlidePhoto.asset(attrs["src"].text) != nil {
                    Image(attrs["src"].text).resizable().scaledToFit()
                        .accessibilityLabel(Text(verbatim: attrs["alt"].text))
                        .accessibilityHidden(attrs["decorative"] == .bool(true))
                        .modifier(JotPhotoTap(name: attrs["src"].text))
                } else if attrs["decorative"] != .bool(true) {
                    Label(attrs["alt"].text, systemImage: "photo")
                }
            case "table":
                JotTable(node: node, session: session, focus: focus, width: width)
            case "list":
                VStack(alignment: .leading, spacing: spacing) {
                    ForEach(Array(node.items.enumerated()), id: \.element.id) { index, item in
                        HStack(alignment: .firstTextBaseline) {
                            if node.variant == "number" { Text(verbatim: "\(index + 1).").monospacedDigit() }
                            else if node.variant != "none" { Text("•").accessibilityHidden(true) }
                            JotElement(node: item, session: session, focus: focus, width: width, tile: false)
                        }
                    }
                }
            case "item": prose
            default:
                VStack(alignment: .leading, spacing: spacing) { items }
            }
        }
    }

    @ViewBuilder private var prose: some View {
        if inline {
            JotFlow(gap: 0, align: "center") { items }
        } else {
            Text(verbatim: node.text)
                .fixedSize(horizontal: false, vertical: true)
                .accessibilityLabel(Text(verbatim: node.label))
        }
    }

    private var columns: [GridItem] {
        let tracks = attrs["cols"]
        let gap = Self.length(attrs["gap-col"], fallback: spacing)
        if !tracks.values.isEmpty {
            return tracks.values.prefix(64).map { track in
                if let fixed = track["size"].integer {
                    return GridItem(.fixed(CGFloat(max(0, fixed))), spacing: gap)
                }
                return GridItem(.flexible(minimum: CGFloat(max(0, track["min"].integer ?? 0))), spacing: gap)
            }
        }
        if tracks["mode"].text == "fit" {
            let largerTargets = typeSize.isAccessibilitySize && node.items.contains { $0.drop != nil }
            let minimum = max(largerTargets ? 192 : 44, tracks["min"].integer ?? 90)
            return [GridItem(.adaptive(minimum: CGFloat(minimum)), spacing: gap, alignment: .topLeading)]
        }
        let count = min(64, max(1, tracks["max"].integer ?? 1))
        return Array(repeating: GridItem(.flexible(minimum: 0), spacing: gap), count: count)
    }

    private static func length(_ v: JotValue, fallback: CGFloat) -> CGFloat {
        JotStyle.length(v, fallback: fallback)
    }
}

/// Use a native ProgressView for semantics with a Luma track that also reads
/// clearly when the window is inactive.
private struct JotProgress: ProgressViewStyle {
    @Environment(\.jotPalette) private var luma
    @ScaledMetric(relativeTo: .body) private var thickness: CGFloat = 8

    func makeBody(configuration: Configuration) -> some View {
        let palette = luma
        let fraction = CGFloat(min(1, max(0, configuration.fractionCompleted ?? 0)))
        GeometryReader { size in
            Capsule().fill(palette.line.opacity(0.42))
                .overlay(alignment: .leading) {
                    Capsule().fill(palette.action.gradient)
                        .frame(width: size.size.width * fraction)
                }
        }
        .frame(height: thickness)
    }
}

/// Lay out non-scrolling drop boards in rows. All targets in a row
/// share the tallest target's hit area, even when a column becomes empty.
struct JotBoardLayout: Layout {
    let rule: JotValue
    let columnGap: CGFloat
    let rowGap: CGFloat
    let accessible: Bool

    private func arrange(width: CGFloat?, subviews: Subviews, origin: CGPoint?) -> CGSize {
        guard !subviews.isEmpty else { return .zero }
        let minimum = max(accessible ? 204.0 : 44.0, CGFloat(rule["min"].number ?? 120))
        let available = width.flatMap { $0.isFinite ? max(0, $0) : nil } ?? minimum
        let limit = min(subviews.count, max(1, rule["maxCount"].integer ?? subviews.count))
        let columns = max(1, Int(min(CGFloat(limit), (available + columnGap) / (minimum + columnGap))))
        let fill = max(0, (available - CGFloat(columns - 1) * columnGap) / CGFloat(columns))
        let track = min(fill, CGFloat(rule["max"].number ?? Double(fill)))
        var height: CGFloat = 0
        for first in stride(from: 0, to: subviews.count, by: columns) {
            let range = first..<min(first + columns, subviews.count)
            let row = range.reduce(CGFloat.zero) { h, i in
                max(h, subviews[i].sizeThatFits(.init(width: track, height: nil)).height)
            }
            if first > 0 { height += rowGap }
            if let origin {
                for index in range {
                    let x = CGFloat(index - first) * (track + columnGap)
                    subviews[index].place(at: .init(x: origin.x + x, y: origin.y + height), anchor: .topLeading,
                                          proposal: .init(width: track, height: row))
                }
            }
            height += row
        }
        return CGSize(width: available, height: height)
    }

    func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
        arrange(width: proposal.width, subviews: subviews, origin: nil)
    }

    func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
        _ = arrange(width: bounds.width, subviews: subviews, origin: bounds.origin)
    }
}

struct JotButton: ButtonStyle {
    let variant: String
    let tile: Bool
    let selected: Bool
    let compact: Bool
    let large: Bool
    let captioned: Bool
    var style = JotStyle()
    @Environment(\.isEnabled) private var enabled
    @Environment(\.jotPalette) private var luma
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.colorSchemeContrast) private var contrast
    @ScaledMetric(relativeTo: .title2) private var tileHeight: CGFloat = 66

    func makeBody(configuration: Configuration) -> some View {
        let action = selected || variant == "primary"
        let breadcrumb = variant == "breadcrumb"
        let inline = variant == "link" || breadcrumb
        let plain = inline || variant == "ghost"
        let palette = luma
        let inset = selected || configuration.isPressed || (tile && !enabled)
        let elevated = enabled && !inset && !plain
        let labelColor = variant == "danger" ? palette.warning : action || plain ? palette.action : palette.ink
        let ink = style.color("color", palette) ?? (breadcrumb ? (configuration.isPressed ? palette.ink : palette.muted) : labelColor)
        let line = style.color("borderColor", palette)
        let edge = variant == "danger" ? palette.warning.opacity(0.50) : action ? palette.border : palette.line
        let outline = selected || contrast == .increased ? ink : line ?? edge
        let tint: Color? = variant == "danger" ? palette.color(0xffe3e4, 0x492a35) : nil
        let fill = (style.color("bg", palette) ?? tint).map(AnyShapeStyle.init)
        let radius = style.radius(palette.flat ? 9 : 14)
        // Continuous corners overshoot on a fully circular 44-point button.
        let shape = RoundedRectangle(cornerRadius: radius, style: radius >= 20 ? .circular : .continuous)
        configuration.label
            .environment(\.jotLabel, true)
            .modifier(JotType(style: style, font: breadcrumb ? .body.weight(.medium) : tile ? .title2.bold() : large ? .title3.bold() : .headline))
            .underline(variant == "link")
            .monospacedDigit()
            .multilineTextAlignment(captioned ? .leading : .center)
            .foregroundStyle(ink)
            .padding(.horizontal, style.padding(inline ? 0 : 10))
            .padding(.vertical, style.padding(inline ? 0 : 6))
            .frame(minWidth: compact ? 44 : nil, maxWidth: compact || variant == "link" ? nil : .infinity,
                   minHeight: tile ? tileHeight : large ? 54 : compact ? 44 : 46,
                   alignment: captioned ? .leading : .center)
            .background {
                if !plain || selected || fill != nil || line != nil {
                    shape.fill(fill ?? (plain && !selected ? AnyShapeStyle(Color.clear) : AnyShapeStyle(palette.surface(primary: action, pressed: inset))))
                        .shadow(color: elevated ? palette.highlight : .clear, radius: 4, x: -3, y: -3)
                        .shadow(color: elevated ? palette.shade : .clear, radius: 4, x: 3, y: 4)
                        .overlay {
                            if !plain || line != nil || selected {
                                shape.strokeBorder(outline, lineWidth: selected && !plain ? 2 : 1)
                            }
                        }
                }
            }
            .overlay {
                if selected && !plain {
                    shape.inset(by: 4).stroke(ink.opacity(0.45), lineWidth: 1)
                        .allowsHitTesting(false)
                }
            }
            .contentShape(shape)
            .opacity(enabled ? 1 : 0.55)
            .scaleEffect(configuration.isPressed && !reduceMotion ? 0.97 : 1)
    }
}

/// A row wraps at item boundaries. Measure and place the same lines, including
/// the final line. A finite proposal is required before distributing free space.
struct JotFlow: Layout {
    let gap: CGFloat
    var justify = "start"
    var align = "start"

    private struct Line {
        var sizes: [(CGSize, ProposedViewSize)] = []
        var height: CGFloat = 0
        var width: CGFloat = 0
    }

    func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
        arrange(width: proposal.width ?? .infinity, subviews: subviews, origin: nil)
    }

    func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
        _ = arrange(width: bounds.width, subviews: subviews, origin: bounds.origin)
    }

    private func arrange(width: CGFloat, subviews: Subviews, origin: CGPoint?) -> CGSize {
        guard !subviews.isEmpty else { return .zero }
        var lines: [Line] = []
        var line = Line()
        for item in subviews {
            // Place using the same proposal as measurement. Proposing the
            // measured size again can compress a label by a fraction of a
            // point and wrap its last character onto a line we did not count.
            var proposal = ProposedViewSize.unspecified
            var size = item.sizeThatFits(proposal)
            if size.width > width {
                proposal = .init(width: width, height: nil)
                size = item.sizeThatFits(proposal)
            }
            // SwiftUI snaps the measured row to the display grid before
            // placement. A fractional point of rounding must not create
            // another line after the parent has reserved a single row.
            if !line.sizes.isEmpty && line.width + gap + size.width > width + 0.5 {
                lines.append(line)
                line = Line()
            }
            line.width += (line.sizes.isEmpty ? 0 : gap) + size.width
            line.height = max(line.height, size.height)
            line.sizes.append((size, proposal))
        }
        lines.append(line)
        let intrinsic = lines.map(\.width).max() ?? 0
        let stretch = ["center", "end", "between", "around", "evenly"].contains(justify)
        let available = stretch && width.isFinite ? width : intrinsic
        var index = 0
        var y: CGFloat = 0
        for line in lines {
            let free = max(0, available - line.width)
            let count = CGFloat(line.sizes.count)
            var x: CGFloat = 0
            var after = gap
            switch justify {
            case "between" where count > 1: after += free / (count - 1)
            case "around": x = free / (count * 2); after += free / count
            case "evenly": x = free / (count + 1); after += x
            case "center": x = free / 2
            case "end": x = free
            default: break
            }
            for (size, proposal) in line.sizes {
                let delta = line.height - size.height
                let offset: CGFloat = align == "center" ? delta / 2 : align == "end" ? delta : 0
                if let origin {
                    subviews[index].place(at: CGPoint(x: origin.x + x, y: origin.y + y + offset), proposal: proposal)
                }
                index += 1
                x += size.width + after
            }
            y += line.height + gap
        }
        return CGSize(width: available, height: y - gap)
    }
}
