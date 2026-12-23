import SwiftUI

/// Keep the selected label and menu affordance inside the same target.
struct JotMenuLabel: View {
    let title: String
    var singleLine = false

    var body: some View {
        HStack(spacing: 8) {
            Text(verbatim: title).multilineTextAlignment(.leading)
                .fixedSize(horizontal: singleLine, vertical: true)
            Spacer(minLength: 4)
            Image(systemName: "chevron.up.chevron.down")
                .font(.footnote.weight(.semibold)).accessibilityHidden(true)
        }
        .padding(.horizontal, 6)
    }
}

struct JotField: View {
    let node: JotNode
    let session: JotSession
    let focus: FocusState<String?>.Binding
    @State private var numericDraft: String?
    @Environment(\.jotPalette) private var luma
    @Environment(\.jotDecorations) private var decorations
    private var menuField: Bool { kind == "select" && decorations.menuFields.contains(attrs["part"].text) }
    private var palette: JotLuma { luma }
    private var attrs: JotValue { node.attrs }
    private var kind: String { attrs["type"].text }
    private var value: JotValue { attrs["value"] }
    private var issue: String? { node.raw["error"].issue }
    private var label: String { node.label + (attrs["required"] == .bool(true) ? " *" : "") }

    private var string: Binding<String> {
        Binding {
            numericDraft ?? value.text
        } set: { input in
            if kind == "number" {
                guard let next = Self.parse(input) else { return }
                numericDraft = session.edit(node.id, value: next, fromTextField: true) ? input : nil
            } else {
                session.edit(node.id, value: .string(input), fromTextField: true)
            }
        }
    }

    /// Keep intermediate decimal input while focused, but send only real numeric values or null.
    static func parse(_ input: String) -> JotValue? {
        let value = input.replacingOccurrences(of: ",", with: ".")
        if ["", "-", ".", "-."].contains(value) { return .null }
        if let i = Int(value) { return .int(i) }
        guard let n = Double(value), n.isFinite else { return nil }
        if let i = Int(exactly: n) { return .int(i) }
        return .decimal(n)
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            if kind != "checkbox" && !menuField { Text(verbatim: label).font(.subheadline.weight(.semibold)).foregroundStyle(palette.muted) }
            editor
                .disabled(attrs["readonly"] == .bool(true))
                .focused(focus, equals: node.id)
                .accessibilityLabel(Text(verbatim: label))
                .accessibilityHint(Text(verbatim: issue ?? attrs["help"].text))
                .accessibilityIdentifier("jot.field." + (node.field.map(String.init) ?? node.id))
            if !attrs["help"].text.isEmpty {
                Text(verbatim: attrs["help"].text).font(.footnote).foregroundStyle(.secondary)
            }
            if let issue {
                Label(issue, systemImage: "exclamationmark.circle")
                    .font(.footnote).foregroundStyle(palette.warning)
            }
        }
        .onChange(of: focus.wrappedValue) {
            if focus.wrappedValue != node.id { numericDraft = nil }
        }
        .onChange(of: value) {
            if let text = numericDraft, Self.parse(text) != value { numericDraft = nil }
        }
    }

    @ViewBuilder private var editor: some View {
        switch kind {
        case "checkbox":
            Toggle(
                isOn: Binding(
                    get: { value == .bool(true) },
                    set: { checked in
                        session.edit(node.id, value: .bool(checked))
                    })
            ) { Text(verbatim: label) }
        case "select", "radio":
            if menuField {
                let title = choices.first { $0.value == value }?.label ?? "Choose…"
                Menu {
                    picker.pickerStyle(.inline)
                } label: {
                    ViewThatFits(in: .horizontal) {
                        if let icon = decorations.symbols[attrs["part"].text] {
                            HStack(spacing: 3) {
                                JotSymbol(name: icon)
                                JotMenuLabel(title: title, singleLine: true)
                            }
                        }
                        JotMenuLabel(title: title)
                    }
                }
                .buttonStyle(JotButton(decorations.symbols[attrs["part"].text] == nil ? "primary" : ""))
                .menuIndicator(.hidden)
                .accessibilityValue(Text(verbatim: title))
            } else if kind == "radio" && choices.count > 1 && choices.count <= 4 {
                picker.pickerStyle(.segmented)
            } else {
                picker.pickerStyle(.menu)
            }
        default:
            input
                .textFieldStyle(.plain)
                .padding(.horizontal, 12)
                .padding(.vertical, 10)
                .frame(maxWidth: .infinity, minHeight: 46)
                .background(palette.input, in: RoundedRectangle(cornerRadius: 14))
                .overlay {
                    let active = focus.wrappedValue == node.id
                    let outline = issue != nil ? palette.warning : active ? palette.focus : palette.line
                    RoundedRectangle(cornerRadius: 14)
                        .strokeBorder(outline, lineWidth: active ? 2 : 1)
                        .allowsHitTesting(false)
                }
                .onSubmit { session.submit(from: node.id) }
        }
    }

    @ViewBuilder private var input: some View {
        let prompt = Text(verbatim: attrs["placeholder"].text)
        if kind == "password" {
            SecureField("", text: string, prompt: prompt)
                #if os(iOS)
                    .textContentType(contentType)
                #endif
        } else if kind == "textarea" {
            TextField("", text: string, prompt: prompt, axis: .vertical)
                .lineLimit(2...max(2, min(20, attrs["rows"].integer ?? 4)))
        } else {
            TextField("", text: string, prompt: prompt)
                .autocorrectionDisabled(purpose == .username || ["email", "url", "number", "date"].contains(kind))
                #if os(iOS)
                    .keyboardType(keyboard)
                    .textContentType(contentType)
                    .textInputAutocapitalization(purpose == .username || ["email", "url", "number"].contains(kind) ? .never : .sentences)
                #endif
        }
    }

    private var purpose: JotFieldPurpose? {
        JotFieldPurpose.resolve(type: kind, autocomplete: node.raw["data"]["autocomplete"].text)
    }

    #if os(iOS)
        private var contentType: UITextContentType? {
            switch purpose {
            case .username: .username
            case .password: .password
            case .newPassword: .newPassword
            case .email: .emailAddress
            case .phone: .telephoneNumber
            case .url: .URL
            case nil: nil
            }
        }

        private var keyboard: UIKeyboardType {
            switch kind {
            case "email": .emailAddress
            case "url": .URL
            case "tel": .phonePad
            case "number": .numbersAndPunctuation
            default: .default
            }
        }
    #endif

    private var choices: [(value: JotValue, label: String)] {
        attrs["options"].values.map { choice in
            if case .string(let s) = choice { return (choice, s) }
            return (choice["value"], choice["label"].text)
        }
    }

    private var picker: some View {
        let items = choices
        let selection = Binding<Int>(
            get: { items.firstIndex { $0.value == value } ?? -1 },
            set: { index in
                if items.indices.contains(index) { session.edit(node.id, value: items[index].value) }
            }
        )
        return Picker(label, selection: selection) {
            if selection.wrappedValue == -1 { Text("Choose…").tag(-1) }
            ForEach(items.indices, id: \.self) { i in
                Text(verbatim: items[i].label).tag(i)
            }
        }.labelsHidden()
    }
}
