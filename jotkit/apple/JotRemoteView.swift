import Foundation

extension JotNode {
    /// A block link can contain text nodes under children. A button typically
    /// has inline content instead. Both hold already-expanded, literal text.
    var remoteText: String {
        if case .string(let value) = raw { return value }
        return children.map(\.remoteText).joined()
    }

    var remoteLabel: String {
        [aria["label"], attrs["label"], attrs["name"]].map(\.text).first { !$0.isEmpty } ?? remoteText
    }
}

/// Edits belong to a document, and use the complete node path. Two forms can
/// have fields with the same name. Only the submitted form contributes values.
struct JotRemoteDrafts {
    private var edits: [String: String] = [:]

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
    @State private var drafts = JotRemoteDrafts()
    @State private var errors: [String: String] = [:]
    @FocusState private var focus: String?
    @Environment(\.jotPalette) private var palette
    @Environment(\.colorScheme) private var scheme

    var body: some View {
        let root = JotNode(page.document, revision: 0)
        let style = RemoteStyle(page.styles["page"])
        ScrollViewReader { proxy in
            ScrollView {
                let context = RemoteContext(styles: page.styles, replacing: replacing, pickers: pickers, focus: $focus, errors: errors,
                    value: value, navigate: navigate, send: { send($0, proxy: proxy) })
                RemoteGroup(node: root, style: style, context: context, form: nil)
                    .padding(.horizontal, style.padding ?? 16)
                    .padding(.vertical, style.padding ?? 20)
                    .frame(maxWidth: 760, alignment: .leading)
                    .frame(maxWidth: .infinity)
            }
            .scrollDismissesKeyboard(.interactively)
            .foregroundStyle(style.paint.color("foreground", palette) ?? Color.primary)
            .background(style.paint.color("background", palette) ?? Color(uiColor: .systemBackground))
            .environment(\.colorScheme, style.scheme ?? scheme)
        }
    }

    private func value(_ field: JotNode) -> Binding<String> {
        Binding {
            drafts.value(field)
        } set: { text in
            let wasDirty = drafts.isDirty
            drafts.set(text, for: field)
            if errors[field.id] != nil { errors[field.id] = drafts.issue(field) }
            if drafts.isDirty != wasDirty { dirty(drafts.isDirty) }
        }
    }

    private func send(_ form: JotNode, proxy: ScrollViewProxy) {
        let action = form.raw["on"]["submit"]
        let args = action["args"].values
        guard !form.disabled, action["action"].text == "post", args.count == 3,
              let id = args[1].integer, let version = args[2].integer else { return }
        errors = drafts.issues(in: form)
        if let first = form.first({ errors[$0.id] != nil }) {
            proxy.scrollTo(first.id, anchor: .center)
            focus = first.id
            return
        }
        focus = nil
        submit(args[0].text, id, version, drafts.values(in: form))
    }
}

private struct RemoteContext {
    let styles: JotValue
    let replacing: Set<String>
    let pickers: Set<String>
    let focus: FocusState<String?>.Binding
    let errors: [String: String]
    let value: (JotNode) -> Binding<String>
    let navigate: (String) -> Void
    let send: (JotNode) -> Void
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

    func font(_ node: JotNode, scale: CGFloat) -> Font {
        let heading = node.tag == "heading"
        let control = node.tag == "button" || node.tag == "link"
        let base: CGFloat = heading ? ["1": 34, "2": 26, "3": 20][node.variant] ?? 17 : 17
        let emphasis: Font.Weight = heading ? .bold : control ? .semibold : .regular
        return .system(size: (size ?? base) * scale, weight: weight ?? emphasis, design: design)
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
        let layout = row && !typeSize.isAccessibilitySize
            ? AnyLayout(JotFlow(gap: gap, align: "center"))
            : AnyLayout(VStackLayout(alignment: .leading, spacing: gap))
        layout {
            ForEach(node.children.filter { !context.replacing.contains($0.id) }) { child in
                let part = child.attrs["part"].text
                RemoteElement(node: child, style: RemoteStyle(context.styles[part], parent: style),
                              context: context, form: node.tag == "form" ? node : form)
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
    @ScaledMetric(relativeTo: .body) private var scale: CGFloat = 1

    var body: some View {
        Group {
            if let ink = style.paint.color("foreground", palette) { content.foregroundStyle(ink) }
            else { content }
        }
        .font(style.font(node, scale: scale))
        .disabled(node.disabled)
    }

    @ViewBuilder private var content: some View {
        let fill = style.paint.color("background", palette)
        let shape = RoundedRectangle(cornerRadius: style.radius, style: .continuous)
        if node.tag == "button" || node.tag == "link" {
            let current = !node.aria["current"].text.isEmpty && node.aria["current"] != .bool(false)
            Button {
                guard !node.disabled else { return }
                if node.tag == "link" { context.navigate(node.attrs["url"].text) }
                else if let form, node.raw["on"]["press"]["action"].text == "form.submit" { context.send(form) }
            } label: {
                Text(verbatim: node.remoteText)
                    .underline(fill == nil && !current)
                    .multilineTextAlignment(.leading)
                    .fixedSize(horizontal: false, vertical: true)
                    .padding(style.padding ?? 0)
                    .frame(minWidth: 44, minHeight: 44)
                    .background(fill ?? Color.clear, in: shape)
                    .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .accessibilityLabel(Text(verbatim: node.remoteLabel))
            .accessibilityAddTraits(current ? .isSelected : [])
            .accessibilityAddTraits(node.tag == "link" ? .isLink : [])
            .accessibilityRemoveTraits(node.tag == "link" ? .isButton : [])
        } else {
            block
                .padding(style.padding ?? 0)
                .background(fill ?? Color.clear, in: shape)
        }
    }

    @ViewBuilder private var block: some View {
        switch node.tag {
        case "nav" where context.pickers.contains(node.id):
            let active = node.children.first { $0.aria["current"].text == "page" }?.attrs["url"].text ?? ""
            let picker = Picker(selection: Binding(get: { active }, set: { path in
                if path != active { context.navigate(path) }
            })) {
                ForEach(node.children) { item in
                    Text(verbatim: item.remoteLabel).tag(item.attrs["url"].text)
                }
            } label: { Text(verbatim: node.aria["label"].text) }
            if !typeSize.isAccessibilitySize && node.children.count <= 4 &&
                node.children.allSatisfy({ $0.remoteLabel.count <= 9 }) {
                picker.pickerStyle(.segmented)
            } else {
                picker.pickerStyle(.menu).tint(.primary)
            }
        case "text", "heading", "span", "":
            Text(verbatim: node.remoteText)
                .fixedSize(horizontal: false, vertical: true)
                .accessibilityLabel(Text(verbatim: node.remoteLabel))
                .accessibilityAddTraits(node.tag == "heading" ? .isHeader : [])
        case "field":
            RemoteField(field: node, text: context.value(node), error: context.errors[node.id],
                        focus: context.focus)
                .id(node.id)
        default:
            RemoteGroup(node: node, style: style, context: context, form: form)
                .frame(maxWidth: .infinity, alignment: .leading)
        }
    }
}

private struct RemoteField: View {
    let field: JotNode
    @Binding var text: String
    let error: String?
    let focus: FocusState<String?>.Binding
    private var attrs: JotValue { field.attrs }
    private var kind: String { attrs["type"].text }
    private var label: String { field.label + (attrs["required"] == .bool(true) ? " *" : "") }

    var body: some View {
        let active = focus.wrappedValue == field.id
        let outline = error == nil ? (active ? Color.primary : .secondary) : Color.red
        VStack(alignment: .leading, spacing: 6) {
            Text(verbatim: label).font(.subheadline.weight(.semibold)).accessibilityHidden(true)
            editor
                .textFieldStyle(.plain)
                .font(.body)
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
