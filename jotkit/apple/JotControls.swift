import SwiftUI
import UniformTypeIdentifiers

extension JotMove: Transferable {
    static var transferRepresentation: some TransferRepresentation {
        CodableRepresentation(contentType: UTType(exportedAs: "dev.jotkit.local-move"))
            .visibility(.ownProcess)
    }
}

private struct JotCommit: EnvironmentKey {
    static let defaultValue: @MainActor @Sendable () -> Void = {}
}

extension EnvironmentValues {
    var jotCommit: @MainActor @Sendable () -> Void {
        get { self[JotCommit.self] }
        set { self[JotCommit.self] = newValue }
    }
}

extension JotButton {
    init(_ name: String = "", small: Bool = false, selected: Bool = false, style: JotStyle = JotStyle()) {
        self.init(variant: name, tile: false, selected: selected, compact: small, large: false, captioned: false, style: style)
    }
}

struct JotTooltip: ViewModifier {
    let node: JotNode
    let width: CGFloat

    @State private var open = false
    @Environment(\.jotPalette) private var luma
    @Environment(\.isEnabled) private var enabled
    @Environment(\.dynamicTypeSize) private var typeSize
    private var text: String { node.attrs["tooltip"].text }
    private var title: String { node.attrs["tooltip.title"].text }
    private var description: String { title.isEmpty ? text : title + "\n" + text }
    private var edge: Edge {
        switch node.attrs["tooltip.placement"].text {
        case "bottom": .top
        case "start": .trailing
        case "end": .leading
        default: .bottom
        }
    }

    @ViewBuilder func body(content: Content) -> some View {
        if text.isEmpty {
            content
        } else {
            let button = content
                .help(Text(verbatim: description))
                .accessibilityHint(Text(verbatim: description))
            if node.attrs["tooltip.help"] == .bool(true) {
                HStack(spacing: 10) {
                    button
                    Button { open.toggle() } label: {
                        Image(systemName: "questionmark.circle")
                            .font(.title3.weight(.medium))
                            .frame(minWidth: 24, minHeight: 30)
                    }
                    .buttonStyle(JotButton(small: true, selected: open, style: node.piece("help", width)))
                    .accessibilityLabel(Text("Help for ") + Text(verbatim: node.label))
                    .accessibilityIdentifier("jot.help." + (node.event.map(String.init) ?? node.id))
                    .popover(isPresented: $open, arrowEdge: edge) { hint.dynamicTypeSize(typeSize) }
                }
                .onChange(of: enabled) { if !enabled { open = false } }
                .onChange(of: node.revision) { open = false }
            } else { button }
        }
    }

    private var hint: some View {
        let style = node.piece("tooltip", width)
        let palette = luma
        let paper = style.color("bg", palette) ?? palette.color(0x1b324b, 0xcde4fb)
        let ink = style.color("color", palette) ?? palette.color(0xffffff, 0x172c42)
        let contents = VStack(alignment: .leading, spacing: style.gap(5)) {
            if !title.isEmpty {
                Text(verbatim: title).font(.headline).accessibilityAddTraits(.isHeader)
            }
            Text(verbatim: text).font(.subheadline)
        }
        .modifier(JotPiece(style: style, pad: 18, color: ink))
        .frame(maxWidth: .infinity, alignment: .leading)
        return ViewThatFits(in: .vertical) {
            contents.fixedSize(horizontal: false, vertical: true)
            ScrollView { contents }.scrollBounceBehavior(.basedOnSize)
        }
        .frame(width: min(286, max(230, width - 76)))
        .presentationBackground(paper)
        .presentationCompactAdaptation(.popover)
    }
}

struct JotDropZone: ViewModifier {
    let session: JotSession
    let node: JotNode
    @State private var targeted = false
    @Environment(\.jotPalette) private var luma

    @ViewBuilder func body(content: Content) -> some View {
        if node.drop != nil && !node.disabled {
            content
                .contentShape(Rectangle())
                .overlay {
                    if targeted {
                        RoundedRectangle(cornerRadius: 18)
                            .strokeBorder(luma.focus, style: StrokeStyle(lineWidth: 3, dash: [8,4]))
                            .allowsHitTesting(false)
                    }
                }
                .dropDestination(for: JotMove.self) { items, _ in
                    guard items.count == 1, let move = items.first else { return false }
                    return session.drop(move, onto: node)
                } isTargeted: { targeted = $0 }
        } else {
            content
        }
    }
}

/// The grip is a keyboard/tap alternative. The whole authored item can
/// supply the same local transfer without taking away its children's taps.
struct JotDragItem: ViewModifier {
    let session: JotSession
    let node: JotNode
    @ViewBuilder func body(content: Content) -> some View {
        if node.drag != nil, let move = session.transfer(node) {
            content
                .contentShape(Rectangle())
                .contentShape(.dragPreview, RoundedRectangle(cornerRadius: 13))
                .draggable(move) { JotMovePreview(title: node.label) }
        } else {
            content
        }
    }
}

private struct JotMovePreview: View {
    let title: String
    var body: some View {
        Label(title, systemImage: "arrow.up.and.down.and.arrow.left.and.right")
            .font(.headline).padding(.vertical, 12).padding(.horizontal, 16)
            .background(.regularMaterial, in: .rect(cornerRadius: 14))
    }
}

#if os(iOS)
/// Fit the presented content, including larger type and custom actions.
/// When it exceeds the available height, the sheet can grow and scroll.
private struct JotSheet<Content: View>: View {
    let paper: Color
    @State var height: CGFloat
    @ViewBuilder var content: () -> Content

    var body: some View {
        ScrollView {
            content()
                .onGeometryChange(for: CGFloat.self) { $0.size.height.rounded(.up) } action: { newHeight in
                    if newHeight > 0 { height = max(160, newHeight) }
                }
        }
        .scrollBounceBehavior(.basedOnSize)
        .presentationBackground(paper)
        .presentationDragIndicator(.visible)
        .presentationDetents([.height(height), .large])
    }
}
#endif

struct JotMoveGrip: View {
    let session: JotSession
    let node: JotNode
    let focus: FocusState<String?>.Binding
    let width: CGFloat
    @State private var open = false
    @Environment(\.jotPalette) private var luma
    @Environment(\.dynamicTypeSize) private var typeSize

    var body: some View {
        if let move = session.transfer(node) {
            let palette = luma
            let dot: CGFloat = typeSize.isAccessibilitySize ? 4 : 3.2
            Button { open = true } label: {
                Grid(horizontalSpacing: dot, verticalSpacing: dot) {
                    ForEach(0..<3) { _ in
                        GridRow {
                            Circle().frame(width: dot, height: dot)
                            Circle().frame(width: dot, height: dot)
                        }
                    }
                }
                .frame(width: 26, height: 32)
                .modifier(JotPiece(style: node.piece("handle", width), radius: 9, color: palette.muted))
                .frame(width: 44, height: 44)
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .accessibilityLabel(Text("Move ") + Text(verbatim: node.label))
            .accessibilityIdentifier("jot.drag." + String(move.source))
            .help("Drag the card or choose a destination")
            .draggable(move) { JotMovePreview(title: node.label) }
            .popover(isPresented: $open) { menu(move, palette).dynamicTypeSize(typeSize) }
            .onChange(of: node.revision) { open = false }
        }
    }

    private func menu(_ move: JotMove, _ palette: JotLuma) -> some View {
        let destinations = session.root.destinations(for: node)
        let more = node.slot("actions")
        let body = VStack(alignment: .leading, spacing: 12) {
            Text(verbatim: node.label).font(.title3.bold()).fixedSize(horizontal: false, vertical: true)
            Text("Move to").font(.subheadline.weight(.medium)).foregroundStyle(palette.muted)
            ForEach(destinations) { target in
                Button {
                    if session.drop(move, onto: target) { open = false }
                } label: {
                    HStack(spacing: 10) {
                        Image(systemName: "arrow.turn.down.right").accessibilityHidden(true)
                        Text(verbatim: target.label)
                        Spacer(minLength: 0)
                    }
                }
                .buttonStyle(JotButton("primary"))
                .accessibilityIdentifier("jot.destination." + String(target.drop ?? 0))
            }
            if let more {
                Divider()
                JotItems(node: more, session: session, focus: focus, width: min(320, width))
            }
            Button("Cancel", role: .cancel) { open = false }.buttonStyle(JotButton("ghost"))
        }
        .environment(\.jotCommit, { open = false })
        .padding(.horizontal, 20).padding(.vertical, 22)
        .foregroundStyle(palette.ink)
        #if os(iOS)
        return JotSheet(paper: palette.paper, height: typeSize.isAccessibilitySize ? 360 : 220) { body }
            .presentationCompactAdaptation(.sheet)
        #else
        return body.frame(minWidth: 255, maxWidth: 340).background(palette.paper.ignoresSafeArea())
        #endif
    }
}

// On macOS the system disclosure triangle is clickable by default, but
// the title isn't. Keep the native triangle and its keyboard semantics.
private struct JotDisclosureLabel: ViewModifier {
    @Binding var expanded: Bool
    @Environment(\.accessibilityReduceMotion) private var reducedMotion

    func body(content: Content) -> some View {
        #if os(macOS)
            content.contentShape(Rectangle())
                .onTapGesture {
                    withAnimation(reducedMotion ? nil : .easeInOut(duration: 0.18)) { expanded.toggle() }
                }
        #else
            content
        #endif
    }
}

private struct JotDrawerKey: EnvironmentKey {
    static let defaultValue: Binding<String?>? = nil
}

private extension EnvironmentValues {
    var jotDrawer: Binding<String?>? {
        get { self[JotDrawerKey.self] }
        set { self[JotDrawerKey.self] = newValue }
    }
}

/// The drawer belongs to this Jot screen, outside its scroll content. Retain
/// only its element ID so actions always redraw from the current Rust model.
struct JotDrawerHost: ViewModifier {
    let session: JotSession
    let focus: FocusState<String?>.Binding
    @State private var selected: String?
    @Environment(\.accessibilityReduceMotion) private var reducedMotion

    private var drawer: JotNode? {
        guard let selected else { return nil }
        return session.root.first { $0.id == selected && $0.tag == "drawer" && !$0.disabled }
    }

    func body(content: Content) -> some View {
        let panel = drawer
        let motion: Animation? = reducedMotion ? nil : .easeOut(duration: 0.22)
        let selection = $selected.animation(motion)
        content
            .environment(\.jotDrawer, selection)
            .disabled(panel != nil)
            .accessibilityHidden(panel != nil)
            .overlay {
                if let panel {
                    GeometryReader { proxy in
                        let edge = panel.attrs["edge"].text
                        let full = panel.attrs["presentation"].text == "full"
                        let origin: Edge = full || edge == "bottom" ? .bottom : edge == "start" ? .leading : .trailing
                        ZStack {
                            Color.black.opacity(0.38)
                                .ignoresSafeArea()
                                .onTapGesture { selection.wrappedValue = nil }
                                .accessibilityHidden(true)
                                .transition(.opacity)
                            JotSurface(session: session, node: panel, focus: focus, width: proxy.size.width,
                                       drawerSelection: selection)
                                .transition(.move(edge: origin))
                                .accessibilityAddTraits(.isModal)
                                .accessibilityAction(.escape) { selection.wrappedValue = nil }
                        }
                        .frame(width: proxy.size.width, height: proxy.size.height)
                    }
                    .transition(.identity)
                }
            }
            .onChange(of: panel?.id) { if panel == nil { selected = nil } }
    }
}

struct JotSurface: View {
    let session: JotSession
    let node: JotNode
    let focus: FocusState<String?>.Binding
    let width: CGFloat
    var drawerSelection: Binding<String?>?
    @Environment(\.jotDrawer) private var drawerHost
    @State private var open = false
    @State private var expanded: Bool?
    @State private var presentAbove = false
    #if os(iOS)
    @Environment(\.verticalSizeClass) private var verticalSize
    private var shortPanel: Bool { node.tag == "popover" && verticalSize == .compact }
    #else
    private let shortPanel = false
    #endif
    @ScaledMetric(relativeTo: .body) private var menuRow: CGFloat = 50
    @Environment(\.jotDecorations) private var decorations
    @FocusState private var dismissFocused: Bool
    @Environment(\.dynamicTypeSize) private var typeSize
    @Environment(\.jotPalette) private var luma

    private var dismissal: String {
        let label = node.attrs["cancel"].text
        return label.isEmpty ? (node.tag == "dialog" ? "Cancel" : "Close") : label
    }

    @ViewBuilder var body: some View {
        switch node.tag {
        case "disclosure":
            let isOpen = Binding(get: { expanded ?? (node.attrs["open"] == .bool(true)) }, set: { expanded = $0 })
            DisclosureGroup(isExpanded: isOpen) {
                let content = node.piece("content", width)
                VStack(alignment: .leading, spacing: content.gap(10)) { bodyItems }
                    .modifier(JotPiece(style: content))
            } label: {
                HStack(spacing: 8) {
                    JotSymbol(name: decorations.symbols[node.attrs["part"].text])
                    label.environment(\.jotLabel, true)
                }
                    .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading)
                    .modifier(JotPiece(style: node.piece("trigger", width), font: .headline, color: luma.action))
                    .accessibilityLabel(Text(verbatim: node.label))
                    .modifier(JotDisclosureLabel(expanded: isOpen))
            }
        case "drawer" where drawerSelection != nil:
            drawer
        case "drawer" where useDrawerHost:
            trigger
        case "popover":
            // Prefer a panel below the control so earlier content remains
            // visible. Flip when the expected rows won't fit on that side.
            let minimum = max(2, CGFloat(node.items.count) + 2) * menuRow
            trigger
                .onGeometryChange(for: Bool.self) { proxy in
                    guard let viewport = proxy.bounds(of: .scrollView) else { return false }
                    let below = viewport.maxY - proxy.size.height
                    let above = -viewport.minY
                    return below < minimum && above > below
                } action: { presentAbove = $0 }
                .popover(isPresented: $open, arrowEdge: presentAbove ? .bottom : .top) {
                    panel.dynamicTypeSize(typeSize)
                }
        default:
            trigger.sheet(isPresented: $open) { panel.dynamicTypeSize(typeSize) }
        }
    }


    private var useDrawerHost: Bool {
        guard drawerHost != nil else { return false }
        #if os(iOS)
        // Retain the resizable, swipe-dismissable system sheet for bottom drawers.
        return node.attrs["edge"].text != "bottom" || !node.attrs["presentation"].text.isEmpty
        #else
        return true
        #endif
    }

    private func dismissPanel() {
        if let drawerSelection { drawerSelection.wrappedValue = nil }
        else { open = false }
    }

    private func commitAction() {
        if node.tag != "drawer" || node.attrs["keepOpen"] != .bool(true) { dismissPanel() }
    }

    private var drawer: some View {
        let presentation = node.attrs["presentation"].text
        let full = presentation == "full"
        let floating = presentation == "floating"
        let side = node.attrs["edge"].text
        let bottom = side == "bottom"
        let start = side == "start"
        let margin: CGFloat = floating ? 12 : 0
        let style = node.piece("panel", width)
        let pad = style.padding(width < 370 ? 15 : 19)
        let gap = style.gap(12)
        let ink = style.color("color", luma) ?? luma.ink
        let surface = style.color("bg", luma) ?? luma.paper
        let request = CGFloat(node.attrs["width"].number ?? (bottom ? 520 : 356))
        let available = max(1, width - (full ? 0 : bottom || floating ? 2 * margin : 34))
        let size = full ? width : min(available, max(180, request))
        let alignment: Alignment = full ? .center : bottom ? .bottom : start ? .leading : .trailing
        let radius = style.radius(luma.flat ? 12 : 24)
        let shape = UnevenRoundedRectangle(
            topLeadingRadius: full || (!floating && start && !bottom) ? 0 : radius,
            bottomLeadingRadius: full || (!floating && (start || bottom)) ? 0 : radius,
            bottomTrailingRadius: full || (!floating && (!start || bottom)) ? 0 : radius,
            topTrailingRadius: full || (!floating && !start && !bottom) ? 0 : radius)
        let header = HStack(spacing: 8) {
            if !node.attrs["title"].text.isEmpty { title }
            Spacer(minLength: 0)
            if node.attrs["cancel"].text.isEmpty { close }
        }
        let options = VStack(alignment: .leading, spacing: 8) {
            JotItems(node: node, session: session, focus: focus, width: size)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .environment(\.jotCommit, { commitAction() })

        return Group {
            if full && !typeSize.isAccessibilitySize {
                VStack(alignment: .leading, spacing: gap) {
                    header
                    Divider()
                    ScrollView { options }.scrollBounceBehavior(.basedOnSize)
                    if !node.attrs["cancel"].text.isEmpty { cancel }
                }
            } else {
                let stack = VStack(alignment: .leading, spacing: gap) {
                    header
                    Divider()
                    options
                    if !node.attrs["cancel"].text.isEmpty { cancel }
                }
                ViewThatFits(in: .vertical) {
                    stack.fixedSize(horizontal: false, vertical: true)
                    ScrollView { stack }.scrollBounceBehavior(.basedOnSize)
                }
            }
        }
        .modifier(JotType(style: style, color: ink))
        .tint(luma.action)
        .padding(pad)
        .frame(maxWidth: full ? min(600, size) : size)
        .frame(width: size, alignment: .top)
        .frame(maxHeight: floating || (bottom && !full) ? nil : .infinity, alignment: .top)
        .background {
            shape.fill(surface)
                .overlay { shape.strokeBorder(style.color("borderColor", luma) ?? luma.stroke) }
                .shadow(color: .black.opacity(0.18), radius: 20, y: 8)
                .ignoresSafeArea(.container, edges: floating ? [] : bottom && !full ? .bottom : .all)
        }
        .accessibilityIdentifier("jot.drawer.panel")
        .padding(margin)
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: alignment)
    }

    @ViewBuilder private var label: some View {
        if let slot = node.slot("trigger") {
            JotItems(node: slot, session: session, focus: focus, width: width)
        } else {
            Text(verbatim: node.attrs["label"].text)
        }
    }

    private var trigger: some View {
        Button {
            if node.tag == "drawer", useDrawerHost { drawerHost?.wrappedValue = node.id }
            else { open.toggle() }
        } label: {
            if let icon = decorations.triggers[node.tag] {
                HStack(spacing: 8) {
                    JotSymbol(name: icon)
                    label
                }
            } else { label }
        }
            .buttonStyle(JotButton(node.variant, small: node.attrs["size"].text == "sm", style: node.piece("trigger", width)))
            .accessibilityLabel(Text(verbatim: node.label))
            .accessibilityIdentifier("jot." + node.tag + "." + node.id)
            .onChange(of: node.disabled) { if node.disabled { open = false } }
    }

    private var bodyItems: some View {
        JotItems(node: node, session: session, focus: focus, width: min(420, width))
    }

    // Only a simple confirmation gets a two-action footer. A form or a
    // custom body keeps its authored controls and reading order intact.
    private var confirmation: Bool {
        node.tag == "dialog" && node.items.count == 2 && node.items[0].tag == "text"
            && node.items[1].tag == "button" && node.items[1].event != nil
    }

    private var title: some View {
        Text(verbatim: node.attrs["title"].text)
            .modifier(JotPiece(style: node.piece("title", width), font: node.tag == "popover" ? .headline : .title2.bold()))
            .accessibilityAddTraits(.isHeader)
            .fixedSize(horizontal: false, vertical: true)
    }

    private var cancel: some View {
        Button(dismissal, role: .cancel) { dismissPanel() }
            .keyboardShortcut(.cancelAction)
            .buttonStyle(JotButton(style: node.piece("dismiss", width)))
            .focused($dismissFocused)
    }

    private var close: some View {
        Button(role: .cancel) { dismissPanel() } label: {
            Image(systemName: "xmark")
                .font(.body.weight(.semibold))
                .frame(width: 30, height: 30)
                .background(luma.muted.opacity(0.10), in: .circle)
                .frame(width: 44, height: 44)
                .contentShape(Rectangle())
        }
        .keyboardShortcut(.cancelAction)
        .buttonStyle(.plain)
        .modifier(JotPiece(style: node.piece("dismiss", width)))
        .accessibilityLabel(Text(verbatim: dismissal))
        .help(Text(verbatim: dismissal))
    }

    private func item(_ child: JotNode) -> some View {
        JotElement(node: child, session: session, focus: focus, width: min(width, 420), tile: false)
    }

    private var question: some View {
        let destructive = node.items[1].variant == "danger"
        let color = destructive ? luma.warning : luma.action
        let stack = typeSize.isAccessibilitySize || width < 365
            ? AnyLayout(VStackLayout(spacing: 10)) : AnyLayout(HStackLayout(spacing: 12))
        return VStack(spacing: 16) {
            Image(systemName: destructive ? "exclamationmark.triangle" : "questionmark.circle")
                .font(.title2.weight(.medium))
                .foregroundStyle(color)
                .frame(width: 52, height: 52)
                .background(color.opacity(0.09), in: .circle)
                .overlay { Circle().strokeBorder(color.opacity(0.22)) }
                .accessibilityHidden(true)
            if !node.attrs["title"].text.isEmpty { title }
            item(node.items[0])
            stack {
                cancel
                item(node.items[1])
            }.padding(.top, 4)
        }
        .multilineTextAlignment(.center)
        .defaultFocus($dismissFocused, true)
    }

    @ViewBuilder private var panelContents: some View {
        if confirmation {
            question
        } else {
            let closeInHeader = node.tag != "dialog" && node.attrs["cancel"].text.isEmpty
            HStack(spacing: 8) {
                if !node.attrs["title"].text.isEmpty { title }
                Spacer(minLength: 0)
                if closeInHeader { close }
            }
            if node.tag == "popover" && !node.attrs["title"].text.isEmpty { Divider() }
            VStack(alignment: .leading, spacing: shortPanel ? 0 : node.tag == "popover" ? 3 : 7) { bodyItems }
            if !closeInHeader {
                Divider()
                cancel
            }
        }
    }

    @ViewBuilder private var panel: some View {
        let style = node.piece("panel", width)
        let popover = node.tag == "popover"
        let spacing = style.gap(shortPanel ? 2 : popover ? 6 : 12)
        let palette = luma
        let paper = style.color("bg", palette) ?? (popover ? palette.input : palette.paper)
        let contents = VStack(alignment: .leading, spacing: spacing) { panelContents }
            .environment(\.jotCommit, { commitAction() })
            .environment(\.jotDrawer, nil)
            .modifier(JotPiece(style: style, pad: shortPanel ? 7 : popover ? 13 : 22, color: palette.ink))
            .frame(maxWidth: .infinity, alignment: .leading)
            .tint(palette.action)
        #if os(iOS)
        if !popover {
            JotSheet(paper: paper, height: 370) { contents }
        } else {
            ViewThatFits(in: .vertical) {
                contents.fixedSize(horizontal: false, vertical: true)
                ScrollView { contents }.scrollBounceBehavior(.basedOnSize)
            }
            .frame(width: min(316, max(248, width - 68)))
            .presentationBackground(paper)
            .presentationCompactAdaptation(.popover)
        }
        #else
        ViewThatFits(in: .vertical) {
            contents
            ScrollView { contents }
        }
        .frame(minWidth: 270, idealWidth: popover ? 306 : 380, maxWidth: 520)
        .background(paper.ignoresSafeArea())
        #endif
    }
}

struct JotControls: View {
    let session: JotSession
    let node: JotNode
    let focus: FocusState<String?>.Binding
    let width: CGFloat

    @State private var expanded: Set<String>?
    @State private var selection: String?
    @Environment(\.accessibilityReduceMotion) private var reducedMotion
    @Environment(\.jotDecorations) private var decorations
    @Environment(\.jotPalette) private var luma
    @Environment(\.dynamicTypeSize) private var typeSize

    @ViewBuilder var body: some View {
        switch node.tag {
        case "accordion": accordion
        case "tabs": tabs
        case "breadcrumbs": breadcrumbs
        case "pagination": pager
        case "toast": Color.clear.frame(height: 0).preference(key: JotNotices.self, value: [node.id])
        case "carousel": JotCarousel(session: session, node: node, focus: focus, width: width)
        default: EmptyView()
        }
    }

    private func children(_ parent: JotNode) -> JotItems {
        JotItems(node: parent, session: session, focus: focus, width: width)
    }

    private var openIDs: Set<String> {
        expanded ?? Set(node.items.filter { $0.attrs["open"] == .bool(true) }.map(\.id))
    }

    private func opened(_ id: String) -> Binding<Bool> {
        Binding(get: { openIDs.contains(id) }, set: { active in
            var next = openIDs
            if active {
                if node.attrs["multiple"] != .bool(true) { next.removeAll() }
                next.insert(id)
            } else { next.remove(id) }
            expanded = next
        })
    }

    @ViewBuilder private func accordionLabel(_ item: JotNode) -> some View {
        Group {
            if let slot = item.slot("trigger") { children(slot) }
            else {
                HStack(spacing: 9) {
                    if let symbol = decorations.symbols[item.attrs["part"].text] {
                        JotSymbol(name: symbol).frame(width: 22)
                    }
                    Text(verbatim: item.attrs["label"].text)
                }
            }
        }
        .environment(\.jotLabel, true)
        .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading)
        .modifier(JotPiece(style: item.piece("trigger", width), font: .headline,
                           color: openIDs.contains(item.id) ? luma.action : luma.ink))
        .accessibilityLabel(Text(verbatim: item.label))
    }

    private func accordionBody(_ item: JotNode) -> some View {
        let content = item.piece("content", width)
        return VStack(alignment: .leading, spacing: content.gap(9)) { children(item) }
            .modifier(JotPiece(style: content)).frame(maxWidth: .infinity, alignment: .leading)
    }

    private func card(_ item: JotNode, radius: CGFloat) -> some View {
        let active = openIDs.contains(item.id)
        let icon = item.slot("trigger") == nil && decorations.symbols[item.attrs["part"].text] != nil
        let shape = RoundedRectangle(cornerRadius: radius)
        return VStack(alignment: .leading, spacing: 0) {
            Button {
                withAnimation(reducedMotion ? nil : .easeOut(duration: 0.18)) {
                    opened(item.id).wrappedValue.toggle()
                }
            } label: {
                HStack(spacing: 8) {
                    accordionLabel(item)
                    Image(systemName: "chevron.down")
                        .font(.system(size: 14, weight: .semibold))
                        .foregroundStyle(active ? luma.action : luma.muted)
                        .rotationEffect(.degrees(active ? 180 : 0))
                        .accessibilityHidden(true)
                }
                .padding(.horizontal, 15).padding(.vertical, 7)
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .accessibilityLabel(Text(verbatim: item.label))
            .accessibilityValue(active ? "Expanded" : "Collapsed")
            if active {
                accordionBody(item)
                    .padding(.leading, icon && !typeSize.isAccessibilitySize ? 46 : 15)
                    .padding(.trailing, 18).padding(.bottom, 17)
            }
        }
        .background {
            shape.fill(luma.input)
                .shadow(color: luma.shade.opacity(0.5), radius: 3, y: 2)
                .overlay { shape.strokeBorder(active ? luma.action.opacity(0.6) : luma.stroke) }
        }
    }

    private var accordion: some View {
        let cards = node.variant == "cards"
        let grouped = node.variant != "plain" && !cards
        let radius: CGFloat = luma.flat ? 12 : 18
        return VStack(alignment: .leading, spacing: JotStyle(node.effective(width: width)).gap(cards ? 12 : 5)) {
            ForEach(node.items) { item in
                if cards {
                    card(item, radius: radius).disabled(item.disabled)
                } else {
                    if item.id != node.items.first?.id { Divider() }
                    DisclosureGroup(isExpanded: opened(item.id)) {
                        accordionBody(item).padding(.bottom, 12)
                    } label: {
                        accordionLabel(item).modifier(JotDisclosureLabel(expanded: opened(item.id)))
                    }
                    .disabled(item.disabled)
                }
            }
        }
        .padding(.horizontal, grouped ? 16 : 0).padding(.vertical, grouped ? 7 : 0)
        .background {
            if grouped {
                let shape = RoundedRectangle(cornerRadius: radius)
                shape.fill(luma.input).overlay { shape.strokeBorder(luma.highlight) }
            }
        }
        .onChange(of: node.items.map(\.id)) { _, ids in
            if let current = expanded { expanded = current.intersection(ids) }
        }
    }

    private var activeTab: JotNode? {
        let enabled = node.items.filter { !$0.disabled || node.disabled }
        return enabled.first { $0.id == selection }
            ?? enabled.first { $0.attrs["selected"] == .bool(true) }
            ?? enabled.first
    }

    private func tabButton(_ tab: JotNode, active: JotNode) -> some View {
        let picked = tab.id == active.id
        let tiles = node.variant == "tiles"
        let line = node.variant == "underline"
        let text = tab.attrs["label"].text
        let icon = decorations.symbols["tab-" + tab.attrs["part"].text]
        let part = node.piece("tab", width)
        let selectedInk = line || tiles ? luma.action : luma.onBrand
        let fill = line ? Color.clear : (picked ? (tiles ? luma.accent : luma.brand) : (tiles ? luma.input : luma.well))
        let shape = RoundedRectangle(cornerRadius: part.radius(tiles ? 14 : line ? 0 : 28))
        return Button { selection = tab.id } label: {
            VStack(spacing: 5) {
                if tiles, let icon { JotSymbol(name: icon) }
                Text(verbatim: text).multilineTextAlignment(.center).fixedSize(horizontal: false, vertical: true)
            }
            .padding(.horizontal, 5).padding(.vertical, tiles ? 10 : 8)
            .frame(maxWidth:.infinity, minHeight:44)
            .modifier(JotPiece(style: part, radius: tiles ? 14 : 28, font: .subheadline.weight(picked ? .bold : .medium),
                               color: picked ? selectedInk : luma.muted))
            .background { shape.fill(fill) }
            .overlay {
                if tiles { shape.strokeBorder(picked ? luma.action : luma.stroke, lineWidth: picked ? 1.5 : 1) }
            }
            .overlay(alignment: .bottom) {
                if line && picked { Capsule().fill(luma.action).frame(height: 3).padding(.horizontal, 8) }
            }
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .disabled(tab.disabled)
        .accessibilityLabel(Text(verbatim: text))
        .accessibilityAddTraits(picked ? .isSelected : [])
    }

    private var tabs: some View {
        VStack(alignment: .leading, spacing: 18) {
            if let item = activeTab {
                let value = Binding(get: { item.id }, set: { selection = $0 })
                let picker = Picker(node.label.isEmpty ? "Sections" : node.label, selection: value) {
                    ForEach(node.items) { tab in
                        Text(verbatim: tab.attrs["label"].text)
                            .modifier(JotPiece(style: node.piece("tab", width)))
                            .tag(tab.id).disabled(tab.disabled)
                    }
                }.labelsHidden()
                Group {
                    if typeSize.isAccessibilitySize || node.items.count > 4 {
                        let active = item.attrs["label"].text
                        Menu {
                            picker.pickerStyle(.inline)
                        } label: {
                            JotMenuLabel(title: active)
                        }
                        .buttonStyle(JotButton(style: node.piece("tab", width)))
                        .menuIndicator(.hidden)
                        .accessibilityLabel(Text(verbatim: node.label.isEmpty ? "Sections" : node.label))
                        .accessibilityValue(Text(verbatim: active))
                        .accessibilityIdentifier("jot.tabs.menu")
                    } else if ["tiles", "underline", "pills"].contains(node.variant) {
                        HStack(spacing: node.variant == "underline" ? 0 : 8) {
                            ForEach(node.items) { tab in tabButton(tab, active: item) }
                        }
                        .background(alignment: .bottom) {
                            if node.variant == "underline" { luma.stroke.frame(height: 1) }
                        }
                        .accessibilityElement(children: .contain)
                        .accessibilityLabel(Text(verbatim: node.label.isEmpty ? "Sections" : node.label))
                    } else { picker.pickerStyle(.segmented).controlSize(.large) }
                }
                .modifier(JotPiece(style: node.piece("tablist", width)))
                VStack(alignment: .leading, spacing: 12) {
                    if let art = decorations.covers[item.attrs["part"].text] { JotArtwork(name: art, ratio: 2.9) }
                    children(item)
                }.id(item.id).disabled(item.disabled)
            }
        }
    }

    private var breadcrumbs: some View {
        let palette = luma
        return JotFlow(gap: 8, align: "center") {
            ForEach(node.items) { item in
                let current = item.id == node.items.last?.id
                // Keep each separator attached to the following label on wrap.
                HStack(alignment: .center, spacing: 8) {
                    if item.id != node.items.first?.id {
                        Group {
                            if let slot = node.slot("separator") { children(slot) }
                            else if node.attrs["separator"] != .null { Text(verbatim: node.attrs["separator"].text) }
                            else { Image(systemName: "chevron.forward").font(.caption) }
                        }
                        .modifier(JotPiece(style: node.piece("separator", width), font: .headline, color: palette.muted))
                        .accessibilityHidden(true)
                    }
                    let label = JotElement(node: item, session: session, focus: focus, width: width, tile: false, breadcrumb: true)
                        .environment(\.jotLabel, true)
                        .font(current ? .headline : .body.weight(.medium))
                        .foregroundStyle(current ? palette.ink : palette.muted)
                    if current {
                        label.accessibilityAddTraits(.isSelected)
                            .accessibilityIdentifier("jot.breadcrumb.current")
                    } else {
                        label
                    }
                }.frame(minHeight: 44)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .accessibilityElement(children: .contain)
        .accessibilityLabel(Text(verbatim: node.label.isEmpty ? "Breadcrumbs" : node.label))
    }

    @ViewBuilder private var pager: some View {
        if let page = node.attrs["value"].integer, let count = node.attrs["pages"].integer, count > 0 {
            let size = node.attrs["window"].integer
            let indices = jotPageRange(page, count, window: size)
            let previous = Button(node.attrs["previous"] == .null ? "Previous" : node.attrs["previous"].text) {
                if page > 1 { session.page(node, to: page - 1) }
            }.buttonStyle(JotButton(small: size == nil, style: node.piece("previous", width))).disabled(page <= 1)
            let next = Button(node.attrs["next"] == .null ? "Next" : node.attrs["next"].text) {
                if page < count { session.page(node, to: page + 1) }
            }.buttonStyle(JotButton(small: size == nil, style: node.piece("next", width))).disabled(page >= count)
            let numbers = ForEach(indices, id: \.self) { number in
                if number < 1 {
                    Image(systemName: "ellipsis").font(.footnote)
                        .foregroundStyle(.secondary).frame(minWidth: 20, minHeight: 44)
                        .accessibilityHidden(true)
                } else {
                    Button(String(number)) { if page != number { session.page(node, to: number) } }
                        .buttonStyle(JotButton("ghost", small: true, selected: number == page, style: node.piece("number", width)))
                        .accessibilityLabel(Text(verbatim: "Page \(number)"))
                        .accessibilityAddTraits(number == page ? .isSelected : [])
                }
            }
            ViewThatFits(in: .horizontal) {
                // Leave room for both gaps up front so Next never moves mid-gesture.
                if node.variant != "compact" {
                    HStack(spacing: 8) {
                        previous
                        Spacer(minLength: 0)
                        HStack(spacing: 4) { numbers }.fixedSize()
                        Spacer(minLength: 0)
                        next
                    }.frame(minWidth: size == nil ? nil : 560)
                }
                if size != nil {
                    VStack(spacing: 8) {
                        JotFlow(gap: 3, justify: "center", align: "center") { numbers }
                        HStack(spacing: 10) { previous; next }
                    }
                } else {
                    JotFlow(gap: 8, justify: "between", align: "center") {
                        previous
                        Text("\(page) / \(count)").font(.subheadline).monospacedDigit()
                        next
                    }
                }
            }
            .accessibilityElement(children: .contain)
            .accessibilityLabel(Text(verbatim: node.label.isEmpty ? "Pages" : node.label))
        }
    }
}

// Keep the two gaps distinct for SwiftUI identity even as the page changes.
// Adding offsets to first instead of advancing past count also works at Int.max.
func jotPageRange(_ page: Int, _ count: Int, window: Int?) -> [Int] {
    guard count > 0, page >= 1, page <= count else { return [] }
    let size = min(count, min(7, max(1, window ?? 5)))
    let first = max(1, min(page - (size - 1) / 2, count - (size - 1)))
    let last = first + (size - 1)
    var result = (0..<size).map { first + $0 }
    if window != nil {
        if first > 2 { result.insert(-1, at: 0) }
        if first > 1 { result.insert(1, at: 0) }
        if last < count - 1 { result.append(-2) }
        if last < count { result.append(count) }
    }
    return result
}

// A preference contains only IDs. Resolve them in the current revision so a
// removed message cannot leave a timer or an action attached to another row.
struct JotNotices: PreferenceKey {
    static let defaultValue: [String] = []
    static func reduce(value: inout [String], nextValue: () -> [String]) { value += nextValue() }
}

struct JotToast: View {
    let node: JotNode
    let session: JotSession
    let focus: FocusState<String?>.Binding
    let width: CGFloat

    @State private var hidden = false
    @State private var hovering = false
    @FocusState private var focused: Bool
    @Environment(\.scenePhase) private var phase
    @Environment(\.jotPalette) private var luma

    private var duration: Int {
        node.attrs["duration"].integer ?? (node.first { $0.event != nil || $0.tag == "link" } == nil ? 5000 : 0)
    }
    private var playing: Bool {
        !hidden && !node.disabled && !focused && !hovering && phase == .active && duration > 0
    }

    private func dismiss() {
        guard let current = session.root.first({ $0.id == node.id }), current.tag == "toast",
            current.items.map(\.text) == node.items.map(\.text) else { return }
        if session.dismissToast(current) { hidden = true }
    }

    var body: some View {
        if !hidden {
            let style = node.piece("notice", width)
            HStack(spacing: style.gap(12)) {
                Image(systemName: node.variant == "success" ? "checkmark.circle.fill" :
                    (node.variant == "error" || node.variant == "warning" ? "exclamationmark.circle" : "info.circle"))
                    .foregroundStyle(node.variant == "error" ? luma.warning : luma.action)
                JotFlow(gap: 10, align: "center") { JotItems(node: node, session: session, focus: focus, width: width) }
                Button { dismiss() } label: { Image(systemName: "xmark").frame(width: 44, height: 44) }
                    .buttonStyle(.plain)
                    .modifier(JotPiece(style: node.piece("dismiss", width)))
                    .accessibilityLabel(Text(verbatim: node.attrs["dismiss"].text.isEmpty
                        ? "Dismiss notification" : node.attrs["dismiss"].text))
            }
            .accessibilityElement(children: .contain)
            .focused($focused)
            .padding(.leading, style.padding(16)).padding(.trailing, style.padding(5)).padding(.vertical, style.padding(6))
            .modifier(JotType(style: style))
            .background {
                let shape = RoundedRectangle(cornerRadius: style.radius(18))
                shape.fill(style.color("bg", luma).map(AnyShapeStyle.init) ?? AnyShapeStyle(.regularMaterial))
                if let line = style.color("borderColor", luma) { shape.strokeBorder(line) }
            }
            .shadow(color: luma.shade, radius: 8, y: 3)
            .disabled(node.disabled)
            .onHover { hovering = $0 }
            .task(id: playing) {
                guard playing else { return }
                do { try await Task.sleep(for: .milliseconds(duration)) } catch { return }
                guard !Task.isCancelled else { return }
                dismiss()
            }
            .onAppear {
                let text = node.items.filter { $0.tag == "text" }.map(\.text).joined(separator: " ")
                if !text.isEmpty { AccessibilityNotification.Announcement(text).post() }
            }
        }
    }
}
