import Foundation

/// Edits belong to a document, and use the complete node path. Two forms can
/// have fields with the same name. Only the submitted form contributes values.
extension JotRemoteDrafts {
    var isDirty: Bool { !edits.isEmpty }

    private func initial(_ field: JotNode) -> String {
        let attrs = field.attrs
        if attrs["type"].text == "select", attrs["value"].text.isEmpty,
           let first = attrs["options"].values.first {
            return first.optionValue
        }
        return attrs["value"].text
    }

    func value(_ field: JotNode) -> String { edits[field.id] ?? initial(field) }

    mutating func set(_ value: String, for field: JotNode) {
        guard !field.disabled, field.attrs["readonly"] != .bool(true) else { return }
        edits[field.id] = value == initial(field) ? nil : value
    }

    private func fields(_ node: JotNode) -> [JotNode] {
        guard !node.disabled else { return [] }
        if node.tag == "field" { return [node] }
        return node.children.filter { $0.tag != "form" }.flatMap(fields)
    }

    func values(in form: JotNode) -> [String: String] {
        fields(form).reduce(into: [:]) { result, field in
            let name = field.attrs["name"].text
            if !name.isEmpty { result[name] = value(field) }
        }
    }

    func issues(in form: JotNode) -> [String: String] {
        fields(form).reduce(into: [:]) { $0[$1.id] = issue($1) }
    }

    func issue(_ field: JotNode) -> String? {
        let attrs = field.attrs
        let text = value(field)
        // JotKit counts grapheme clusters, including for composed characters.
        if let limit = attrs["maxLength"].integer, text.count > limit {
            return "Use at most \(limit) characters."
        }
        let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
        if trimmed.isEmpty { return attrs["required"] == .bool(true) ? "This field is required." : nil }
        switch attrs["type"].text {
        case "email":
            let parts = trimmed.split(separator: "@", omittingEmptySubsequences: false)
            guard parts.count == 2, !parts[0].isEmpty,
                  !trimmed.unicodeScalars.contains(where: {
                      CharacterSet.whitespacesAndNewlines.contains($0) || CharacterSet.controlCharacters.contains($0)
                  }),
                  parts[1].split(separator: ".", omittingEmptySubsequences: false).allSatisfy({
                      !$0.isEmpty && $0.first != "-" && $0.last != "-"
                  }) else {
                return "Enter an email address."
            }
        case "select":
            if !attrs["options"].values.contains(where: { $0.optionValue == text }) {
                return "Choose an available option."
            }
        default: break
        }
        return nil
    }
}

private extension JotValue {
    var optionValue: String { self["value"] == .null ? text : self["value"].text }
    var optionTitle: String { self["label"] == .null ? optionValue : self["label"].text }
}

#if os(iOS)
import SwiftUI

/// The host owns navigation, network and session state. Mount a new view for a
/// replacement document. A failed request leaves this view and its drafts intact.
struct JotRemoteView: View {
    let page: JotRemotePage
    let navigate: (String) -> Void
    let submit: (String, Int, Int, [String: String]) -> Void
    let dirty: (Bool) -> Void
    var replacing: Set<String> = []
    var pickers: Set<String> = []
    var formState = JotRemoteForm()
    @FocusState private var focus: String?
    @Environment(\.jotPalette) private var palette
    @Environment(\.colorScheme) private var scheme
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    var body: some View {
        let root = JotNode(page.document, revision: 0)
        let style = RemoteStyle(page.styles["page"])
        ScrollViewReader { proxy in
            ScrollView {
                let context = RemoteContext(page: page, styles: page.styles, replacing: replacing, pickers: pickers, focus: $focus, errors: formState.errors,
                    value: value, navigate: navigate, send: { send($0, proxy: proxy) },
                    revealAtlas: {
                        withAnimation(reduceMotion ? nil : .easeInOut(duration: 0.35)) {
                            proxy.scrollTo("jot.remote.atlas", anchor: .top)
                        }
                    })
                RemoteGroup(node: root, style: style, context: context, form: nil)
                    .padding(.horizontal, style.padding ?? 16)
                    .padding(.vertical, style.padding ?? 20)
                    .frame(maxWidth: 760, alignment: .leading)
                    .frame(maxWidth: .infinity)
            }
            .scrollDismissesKeyboard(.interactively)
            .foregroundStyle(style.paint.color("foreground", palette) ?? Color.primary)
            .background {
                let base = style.paint.color("background", palette) ?? Color(uiColor: .systemBackground)
                ZStack {
                    base
                    if let glow = style.paint.color("glow", palette) {
                        RadialGradient(colors: [glow.opacity(0.38), .clear], center: .topLeading, startRadius: 0, endRadius: 530)
                        RadialGradient(colors: [glow.opacity(0.22), .clear], center: .bottomTrailing, startRadius: 0, endRadius: 380)
                    }
                }.ignoresSafeArea()
            }
            .environment(\.colorScheme, style.scheme ?? scheme)
        }
    }

    private func value(_ field: JotNode) -> Binding<String> {
        Binding {
            formState.drafts.value(field)
        } set: { text in
            let wasDirty = formState.drafts.isDirty
            formState.drafts.set(text, for: field)
            if formState.errors[field.id] != nil { formState.errors[field.id] = formState.drafts.issue(field) }
            if formState.drafts.isDirty != wasDirty { dirty(formState.drafts.isDirty) }
        }
    }

    private func send(_ form: JotNode, proxy: ScrollViewProxy) {
        let action = form.raw["on"]["submit"]
        let args = action["args"].values
        guard !form.disabled, action["action"].text == "post", args.count == 3,
              let id = args[1].integer, let version = args[2].integer else { return }
        formState.errors = formState.drafts.issues(in: form)
        if let first = form.first({ formState.errors[$0.id] != nil }) {
            proxy.scrollTo(first.id, anchor: .center)
            focus = first.id
            return
        }
        focus = nil
        submit(args[0].text, id, version, formState.drafts.values(in: form))
    }
}

private struct RemoteContext {
    let page: JotRemotePage
    let styles: JotValue
    let replacing: Set<String>
    let pickers: Set<String>
    let focus: FocusState<String?>.Binding
    let errors: [String: String]
    let value: (JotNode) -> Binding<String>
    let navigate: (String) -> Void
    let send: (JotNode) -> Void
    let revealAtlas: () -> Void
}

/// Inherit typography through container boundaries. Color inherits through
/// SwiftUI's foreground style. Insets, spacing and fills stay on their owner.
struct RemoteStyle {
    let paint: JotStyle
    let size: CGFloat?
    let weight: Font.Weight?
    let design: Font.Design
    let padding: CGFloat?
    let radius: CGFloat

    // Keep system controls legible when a page's canvas differs from the
    // device appearance. Scope this to the document, leaving host chrome alone.
    var scheme: ColorScheme? {
        let background = paint.attrs["background"].text
        guard let rgb = Int(background.dropFirst(), radix: 16) else { return nil }
        let red = (rgb >> 16) & 255, green = (rgb >> 8) & 255, blue = rgb & 255
        return 299 * red + 587 * green + 114 * blue < 128000 ? .dark : .light
    }

    init(_ rules: JotValue, parent: RemoteStyle? = nil) {
        paint = JotStyle(rules)
        size = rules["size"].integer.map { CGFloat($0) } ?? parent?.size
        weight = switch rules["weight"].text {
        case "regular": .regular
        case "medium": .medium
        case "bold": .bold
        case "heavy": .heavy
        default: parent?.weight
        }
        design = switch rules["design"].text {
        case "rounded": .rounded
        case "serif": .serif
        case "monospaced": .monospaced
        case "default": .default
        default: parent?.design ?? .default
        }
        padding = rules["padding"].integer.map { CGFloat($0) }
        radius = paint.radius(0)
    }

    func font(_ node: JotNode, scale: CGFloat, faces: JotTypefaces) -> Font {
        let heading = node.tag == "heading"
        let control = node.tag == "button" || node.tag == "link"
        let base: CGFloat = heading ? ["1": 34, "2": 26, "3": 20][node.variant] ?? 17 : 17
        let emphasis: Font.Weight = heading ? .bold : control ? .semibold : .regular
        let points = (size ?? base) * scale
        let role = heading ? "heading" : control ? "control" : "body"
        let part = node.attrs["part"].text
        // Keep codes and fixed-width diagrams intact.
        if design != .monospaced,
           let face = faces.font(role, size: points, weight: weight ?? emphasis, part: part) { return face }
        return .system(size: points, weight: weight ?? emphasis, design: design)
    }
}

/// Layer platform material, a tinted gradient and a light-catching rim.
/// Reduce Transparency keeps the authored solid background and outline.
private struct RemoteSurface: ViewModifier {
    let style: RemoteStyle
    @Environment(\.accessibilityReduceTransparency) private var opaque
    @Environment(\.jotPalette) private var palette
    private var material: Material? {
        switch style.paint.attrs["material"].text {
        case "thin": .ultraThin
        case "regular": .regular
        case "thick": .thick
        default: nil
        }
    }

    @ViewBuilder func body(content: Content) -> some View {
        let shape = RoundedRectangle(cornerRadius: style.radius, style: .continuous)
        let base = style.paint.color("background", palette)
        let glow = style.paint.color("glow", palette)
        let edge = style.paint.color("edge", palette)
        if let material {
            content.background {
                let fill = base ?? Color(uiColor: .systemBackground)
                ZStack {
                    if !opaque { shape.fill(material) }
                    if !opaque && style.paint.attrs["presentation"].text == "billboard" {
                        ZStack {
                            RadialGradient(colors: [Color.mint.opacity(0.60), .clear],
                                           center: .bottomLeading, startRadius: 0, endRadius: 250)
                            RadialGradient(colors: [Color.orange.opacity(0.50), .clear],
                                           center: .trailing, startRadius: 0, endRadius: 160)
                        }.clipShape(shape)
                    }
                    shape.fill(fill.opacity(opaque ? 1 : 0.68))
                    if !opaque {
                        shape.fill(LinearGradient(colors: [(glow ?? .white).opacity(glow == nil ? 0.08 : 0.28),
                            .clear, (glow ?? .white).opacity(0.05)], startPoint: .topLeading, endPoint: .bottomTrailing))
                    }
                    let rim = edge ?? Color.white
                    shape.strokeBorder(LinearGradient(colors: [rim.opacity(0.46),rim.opacity(0.13),rim.opacity(0.27)],
                        startPoint: .topLeading, endPoint: .bottomTrailing), lineWidth: 1)
                }.allowsHitTesting(false)
            }.shadow(color: .black.opacity(0.09), radius: 8, y: 4)
        } else {
            content.background(base ?? .clear, in: shape)
                .overlay { if let edge { shape.strokeBorder(edge, lineWidth: 1).allowsHitTesting(false) } }
        }
    }
}

private struct RemoteMotion: ViewModifier {
    let name: String
    @Environment(\.accessibilityReduceMotion) private var reduced
    @State private var entered = false

    @ViewBuilder func body(content: Content) -> some View {
        if reduced || name.isEmpty {
            content
        } else {
            content.opacity(entered ? 1 : 0.35)
                .offset(y: !entered && name == "rise" ? 10 : 0)
                .scaleEffect(!entered && name == "spring" ? 0.94 : 1)
                .onAppear {
                    withAnimation(name == "spring" ? .spring(duration: 0.42, bounce: 0.25) : .easeOut(duration: 0.24)) {
                        entered = true
                    }
                }
        }
    }
}

private struct RemotePress: ButtonStyle {
    let animated: Bool
    @Environment(\.accessibilityReduceMotion) private var reduced
    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .scaleEffect(configuration.isPressed && animated && !reduced ? 0.95 : 1)
            .opacity(configuration.isPressed ? 0.72 : 1)
            .animation(animated && !reduced ? .spring(duration: 0.24, bounce: 0.2) : nil, value: configuration.isPressed)
    }
}


private struct RemoteSearch: View {
    let form: JotNode
    let field: JotNode
    let submit: JotNode
    let context: RemoteContext
    @Environment(\.jotTypefaces) private var faces
    @ScaledMetric(relativeTo: .body) private var scale: CGFloat = 1

    var body: some View {
        let query = context.value(field)
        let active = context.focus.wrappedValue == field.id
        VStack(alignment: .leading, spacing: 4) {
            HStack(spacing: 6) {
                Image(systemName: "magnifyingglass").foregroundStyle(.secondary).accessibilityHidden(true)
                TextField("", text: query)
                    .background(alignment: .leading) {
                        if query.wrappedValue.isEmpty {
                            Text(verbatim: field.label).foregroundStyle(.primary.opacity(0.73))
                                .lineLimit(1).accessibilityHidden(true).allowsHitTesting(false)
                        }
                    }
                    .font(faces.font("body", size: 16 * scale, weight: .regular) ?? .body)
                    .textFieldStyle(.plain)
                    .textInputAutocapitalization(.never)
                    .autocorrectionDisabled()
                    .accessibilityLabel(Text(verbatim: field.label))
                    .accessibilityIdentifier("jot.remote.field." + field.attrs["name"].text)
                    .focused(context.focus, equals: field.id)
                    .submitLabel(.search)
                    .onSubmit { if !submit.disabled { context.send(form) } }
                if !query.wrappedValue.isEmpty {
                    Button { query.wrappedValue = "" } label: {
                        Image(systemName: "xmark.circle.fill").foregroundStyle(.secondary)
                            .frame(width: 44, height: 44).contentShape(Rectangle())
                    }.accessibilityLabel("Clear text")
                }
                Button { context.send(form) } label: {
                    Image(systemName: "arrow.up.circle.fill")
                        .font(.system(size: 26, weight: .semibold))
                        .foregroundStyle(active || !query.wrappedValue.isEmpty ? Color.mint : Color.secondary)
                        .frame(width: 44, height: 44).contentShape(Rectangle())
                }.accessibilityLabel(Text(verbatim: submit.remoteLabel)).disabled(submit.disabled)
            }
            .buttonStyle(.plain).padding(.leading, 14).padding(.trailing, 2)
            .background(.white.opacity(0.085), in: Capsule())
            .overlay { Capsule().strokeBorder(active ? Color.mint : .white.opacity(0.15)) }
            .id(field.id)
            if let error = context.errors[field.id] {
                Label(error, systemImage: "exclamationmark.circle").font(.footnote.bold())
            }
        }
    }
}

/// A short horizontal group uses the document's links, including their
/// accessibility labels. Keep the active item visible after a server response.
private struct RemoteChoices: View {
    let node: JotNode
    let navigate: (String) -> Void
    @Environment(\.dynamicTypeSize) private var textSize
    @Environment(\.jotTypefaces) private var faces
    @ScaledMetric(relativeTo: .subheadline) private var scale: CGFloat = 1
    private var selected: JotNode? { node.children.first { $0.aria["current"].text == "page" } }

    var body: some View {
        if textSize.isAccessibilitySize {
            VStack(alignment: .leading) { choices }
        } else {
            ScrollViewReader { proxy in
                ScrollView(.horizontal) {
                    HStack(spacing: 6) { choices }
                        .scrollTargetLayout()
                }
                .scrollIndicators(.hidden)
                .onChange(of: selected?.id, initial: true) {
                    if let id = selected?.id { proxy.scrollTo(id, anchor: .center) }
                }
            }
        }
    }

    private var choices: some View {
        ForEach(node.children) { link in
            let current = link.aria["current"].text == "page"
            Button {
                if !current && !link.disabled { navigate(link.attrs["url"].text) }
            } label: {
                Text(verbatim: link.remoteText)
                    .font(faces.font("control", size: 13 * scale, weight: .semibold) ?? .subheadline.bold())
                    .padding(.vertical, 9).padding(.horizontal, 10)
                    .foregroundStyle(current ? Color(red: 0.03, green: 0.17, blue: 0.17) : Color.primary)
                    .background(current ? Color(red: 0.55, green: 0.96, blue: 0.8) : .white.opacity(0.08), in: Capsule())
                    .overlay { Capsule().strokeBorder(.white.opacity(current ? 0.35 : 0.12)) }
                    .frame(minHeight: 44).contentShape(Rectangle())
            }
            .buttonStyle(RemotePress(animated: true))
            .accessibilityLabel(Text(verbatim: link.remoteLabel))
            .accessibilityAddTraits(current ? [.isSelected, .isLink] : .isLink)
            .accessibilityRemoveTraits(.isButton)
            .disabled(link.disabled).id(link.id)
        }
    }
}

/// Filter an already authorized link list locally. This never requests data
/// from the server and has no effect on the form draft or URL.
private struct RemoteDirectory: View {
    let node: JotNode
    let context: RemoteContext
    let style: RemoteStyle
    @State private var query = ""
    @FocusState private var searching: Bool

    var body: some View {
        let links = node.children.dropFirst().filter {
            query.isEmpty || $0.remoteText.localizedStandardContains(query)
        }
        VStack(alignment: .leading, spacing: 10) {
            Text(verbatim: node.children[0].remoteText).font(.title3.bold()).accessibilityAddTraits(.isHeader)
            HStack {
                Image(systemName: "magnifyingglass").foregroundStyle(.secondary)
                TextField("Search directory", text: $query)
                    .textFieldStyle(.plain).focused($searching)
                    .textInputAutocapitalization(.never).autocorrectionDisabled()
                    .submitLabel(.done)
                if !query.isEmpty {
                    Button { query = "" } label: {
                        Image(systemName: "xmark.circle.fill").frame(width: 44, height: 44)
                    }.accessibilityLabel("Clear directory search")
                }
            }.padding(.leading, 14).frame(minHeight: 44)
                .background(.black.opacity(0.2), in: Capsule())
            if links.isEmpty {
                Text("No matches").foregroundStyle(.secondary).padding(.vertical)
            }
            LazyVStack(alignment: .leading, spacing: 0) {
                ForEach(links) { link in
                    RemoteElement(node: link, style: RemoteStyle(context.styles[link.attrs["part"].text], parent: style),
                                  context: context, form: nil)
                }
            }
        }
    }
}

private struct RemoteGroup: View {
    let node: JotNode
    let style: RemoteStyle
    let context: RemoteContext
    let form: JotNode?
    @Environment(\.dynamicTypeSize) private var typeSize

    var body: some View {
        let gap = style.paint.gap(node.tag.isEmpty ? 20 : node.tag == "main" ? 18 : 10)
        let axis = style.paint.attrs["axis"].text
        let row = axis == "row" || (axis.isEmpty && (node.tag == "nav" || node.attrs["dir"].text == "row"))
        let alignment: HorizontalAlignment = switch style.paint.attrs["alignment"].text {
        case "center": .center
        case "trailing": .trailing
        default: .leading
        }
        let paired = style.paint.attrs["presentation"].text == "pair" && node.children.count == 2 && typeSize < .xxLarge
        let layout: AnyLayout = if paired {
            AnyLayout(HStackLayout(alignment: .top, spacing: gap))
        } else if row && !typeSize.isAccessibilitySize {
            AnyLayout(JotFlow(gap: gap, align: "center"))
        } else {
            AnyLayout(VStackLayout(alignment: alignment, spacing: gap))
        }
        layout {
            ForEach(node.children.filter { !context.replacing.contains($0.id) }) { child in
                let part = child.attrs["part"].text
                RemoteElement(node: child, style: RemoteStyle(context.styles[part], parent: style),
                              context: context, form: node.tag == "form" ? node : form)
                    .fixedSize(horizontal: paired && node.children.last?.id == child.id, vertical: false)
            }
        }
    }
}

private struct RemoteElement: View {
    let node: JotNode
    let style: RemoteStyle
    let context: RemoteContext
    let form: JotNode?
    @Environment(\.jotPalette) private var palette
    @Environment(\.dynamicTypeSize) private var typeSize
    @Environment(\.jotTypefaces) private var faces
    @ScaledMetric(relativeTo: .body) private var scale: CGFloat = 1

    var body: some View {
        Group {
            if let ink = style.paint.color("foreground", palette) { content.foregroundStyle(ink) }
            else { content }
        }
        .font(style.font(node, scale: scale, faces: faces))
        .disabled(node.disabled)
        .modifier(RemoteMotion(name: style.paint.attrs["motion"].text))
    }

    private var presentation: String { style.paint.attrs["presentation"].text }

    @ViewBuilder private var content: some View {
        let fill = style.paint.color("background", palette)
        let attrs = style.paint.attrs
        if node.tag == "button" || node.tag == "link" {
            let current = !node.aria["current"].text.isEmpty && node.aria["current"] != .bool(false)
            Button {
                guard !node.disabled else { return }
                if node.tag == "link" {
                    let url = node.attrs["url"].text
                    if presentation == "row", context.page.atlas?.points.contains(where: { $0.url == url }) == true {
                        context.revealAtlas()
                    }
                    context.navigate(url)
                }
                else if let form, node.raw["on"]["press"]["action"].text == "form.submit" { context.send(form) }
            } label: {
                let icon = presentation == "icon" && !attrs["symbol"].text.isEmpty && !typeSize.isAccessibilitySize
                HStack(spacing: 8) {
                    if case .string(let symbol) = attrs["symbol"] {
                        Image(systemName: symbol).imageScale(icon ? .medium : .small)
                    }
                    if !icon {
                        Text(verbatim: node.remoteText)
                            .underline(attrs["decoration"].text == "underline" ||
                                       (attrs["decoration"].text != "none" && fill == nil && !current))
                            .multilineTextAlignment(.leading)
                    }
                    if presentation == "row" {
                        Spacer(minLength: 4)
                        Image(systemName: "chevron.right").font(.caption.bold()).opacity(0.6)
                    }
                }
                .fixedSize(horizontal: false, vertical: true)
                .padding(style.padding ?? 0)
                .frame(minWidth: 44, maxWidth: presentation == "wide" ? .infinity : nil, minHeight: 44)
                .modifier(RemoteSurface(style: style))
                .overlay(alignment: .bottom) {
                    if presentation == "row" && fill == nil { Divider() }
                }
                .contentShape(Rectangle())
            }
            .buttonStyle(RemotePress(animated: !attrs["motion"].text.isEmpty))
            .accessibilityLabel(Text(verbatim: node.remoteLabel))
            .accessibilityAddTraits(current ? .isSelected : [])
            .accessibilityAddTraits(node.tag == "link" ? .isLink : [])
            .accessibilityRemoveTraits(node.tag == "link" ? .isButton : [])
        } else {
            block
                .padding(style.padding ?? 0)
                .modifier(RemoteSurface(style: style))
        }
    }

    private var place: JotPlace? {
        let tree = JotNode(context.page.document, revision: 0)
        return JotPlace(tree.first { item in
            item.tag == "section" && context.styles[item.attrs["part"].text]["presentation"].text == "place"
        })
    }

    private var selectedRoom: Int {
        let tree = JotNode(context.page.document, revision: 0)
        let nav = tree.first { item in
            item.tag == "nav" && context.styles[item.attrs["part"].text]["presentation"].text == "zones"
        }
        return nav?.children.firstIndex { $0.aria["current"].text == "page" } ?? 0
    }

    private var searchField: JotNode? {
        guard node.children.count == 2, let field = node.children.first, let button = node.children.last,
              field.tag == "field", !field.disabled, field.attrs["readonly"] != .bool(true),
              ["","text"].contains(field.attrs["type"].text), !field.label.isEmpty,
              button.tag == "button", button.raw["on"]["press"]["action"].text == "form.submit"
        else { return nil }
        return field
    }

    @ViewBuilder private var block: some View {
        switch node.tag {
        case "form" where presentation == "search" && searchField != nil:
            if let field = searchField, let button = node.children.last {
                RemoteSearch(form: node, field: field, submit: button, context: context)
            }
        case "section" where presentation == "directory" && node.children.first?.tag == "heading"
            && node.children.dropFirst().allSatisfy({ $0.tag == "link" }):
            RemoteDirectory(node: node, context: context, style: style)
        // A signed picker and five distinct links are required for the cutaway.
        case "nav" where presentation == "building" && context.pickers.contains(node.id) && node.children.count == 5:
            let active = node.children.firstIndex { $0.aria["current"].text == "page" } ?? 0
            JotBuildingView(level: active + 1, room: selectedRoom, exhibits: context.page.exhibits) { level in
                if node.children.indices.contains(level - 1), level != active + 1 {
                    context.navigate(node.children[level - 1].attrs["url"].text)
                }
            }
        case "nav" where ["chips","zones"].contains(presentation)
            && node.children.allSatisfy({ $0.tag == "link" })
            && node.children.filter({ $0.aria["current"].text == "page" }).count == 1:
            if node.children.count != 1 || presentation != "zones" {
                RemoteChoices(node: node, navigate: context.navigate)
            }
        case "nav" where context.pickers.contains(node.id):
            let active = node.children.first { $0.aria["current"].text == "page" }?.attrs["url"].text ?? ""
            let picker = Picker(selection: Binding(get: { active }, set: { path in
                if path != active { context.navigate(path) }
            })) {
                ForEach(node.children) { item in
                    Text(verbatim: item.remoteLabel).tag(item.attrs["url"].text)
                }
            } label: { Text(verbatim: node.aria["label"].text) }
            if (presentation == "segments" && typeSize < .xxLarge && node.children.count == 2 &&
                node.children.allSatisfy({ $0.remoteLabel.count <= 13 })) ||
                (!typeSize.isAccessibilitySize && node.children.count <= 4 &&
                node.children.allSatisfy({ $0.remoteLabel.count <= 9 })) {
                picker.pickerStyle(.segmented)
            } else {
                picker.pickerStyle(.menu).tint(.primary)
            }
        case "text", "heading", "span", "":
            let copy = Text(verbatim: node.remoteText)
                .fixedSize(horizontal: false, vertical: true)
                .accessibilityLabel(Text(verbatim: node.remoteLabel))
                .accessibilityAddTraits(node.tag == "heading" ? .isHeader : [])
            if presentation == "stub" {
                HStack {
                    Image(systemName: "ticket").accessibilityHidden(true)
                    copy
                    Spacer(minLength: 0)
                    if !typeSize.isAccessibilitySize {
                        Image(systemName: "barcode").imageScale(.large).accessibilityHidden(true)
                    }
                }.padding(14)
            } else if case .string(let symbol) = style.paint.attrs["symbol"] {
                HStack(spacing: 8) {
                    Image(systemName: symbol).imageScale(.small).accessibilityHidden(true)
                    copy
                }
            } else { copy }
        case "field":
            RemoteField(field: node, text: context.value(node), error: context.errors[node.id],
                        focus: context.focus)
                .id(node.id)
        default:
            let attrs = style.paint.attrs
            let centered = attrs["alignment"].text == "center"
            let layout = RemoteGroup(node: node, style: style, context: context, form: form)
                .frame(maxWidth: .infinity, alignment: centered ? .center : .leading)
            if let model = context.page.scenes[attrs["scene"].text] {
                VStack(spacing: 8) {
                    layout
                    JotSceneView(scene: model, identity: context.page.revision + ":" + attrs["scene"].text)
                        .frame(maxWidth: 500)
                }
            } else if attrs["atlas"] == .bool(true), let atlas = context.page.atlas {
                VStack(spacing: 10) {
                    JotAtlasView(atlas: atlas, navigate: context.navigate, artwork: context.page.artwork, details: place)
                        .id("jot.remote.atlas")
                    layout
                }
            } else { layout }
        }
    }
}

private struct RemoteField: View {
    let field: JotNode
    @Binding var text: String
    let error: String?
    let focus: FocusState<String?>.Binding
    @Environment(\.jotTypefaces) private var faces
    @ScaledMetric(relativeTo: .body) private var scale: CGFloat = 1
    private var attrs: JotValue { field.attrs }
    private var kind: String { attrs["type"].text }
    private var label: String { field.label + (attrs["required"] == .bool(true) ? " *" : "") }

    var body: some View {
        let active = focus.wrappedValue == field.id
        let outline = error == nil ? (active ? Color.primary : .secondary) : Color.red
        VStack(alignment: .leading, spacing: 6) {
            Text(verbatim: label).font(faces.font("control", size: 15 * scale, weight: .semibold) ?? .subheadline.weight(.semibold)).accessibilityHidden(true)
            editor
                .textFieldStyle(.plain)
                .font(faces.font("body", size: 17 * scale, weight: .regular) ?? .body)
                .foregroundStyle(Color(uiColor: .label))
                .tint(Color(uiColor: .label))
                .padding(.horizontal, 12).padding(.vertical, 8)
                .frame(maxWidth: .infinity, minHeight: 46, alignment: .leading)
                .background(Color(uiColor: .secondarySystemGroupedBackground), in: .rect(cornerRadius: 12))
                .overlay {
                    RoundedRectangle(cornerRadius: 12).strokeBorder(outline.opacity(active ? 1 : 0.6),
                                                                     lineWidth: active ? 2 : 1)
                        .allowsHitTesting(false)
                }
                .focused(focus, equals: field.id)
                .disabled(attrs["readonly"] == .bool(true))
                .accessibilityLabel(Text(verbatim: label))
                .accessibilityHint(Text(verbatim: error ?? attrs["help"].text))
                .accessibilityIdentifier("jot.remote.field." + attrs["name"].text)
            if let error {
                Label(error, systemImage: "exclamationmark.circle").font(.footnote.bold())
            }
        }
    }

    @ViewBuilder private var editor: some View {
        if kind == "select" {
            let options = attrs["options"].values
            Picker(label, selection: $text) {
                if !options.contains(where: { $0.optionValue == text }) { Text("Choose…").tag(text) }
                ForEach(options.indices, id: \.self) { index in
                    Text(verbatim: options[index].optionTitle).tag(options[index].optionValue)
                }
            }
            .labelsHidden().pickerStyle(.menu)
        } else if kind == "textarea" {
            TextField("", text: $text, axis: .vertical).lineLimit(3...10)
        } else {
            TextField("", text: $text)
                .keyboardType(kind == "email" ? .emailAddress : .default)
                .textInputAutocapitalization(kind == "email" ? .never : .sentences)
                .autocorrectionDisabled(kind == "email")
        }
    }
}
#endif
