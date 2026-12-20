import SwiftUI

/// Shared properties map to native text styles and semantic colors at the point of use.
/// The application model stores tokens, never a platform font or a resolved color.
struct JotStyle {
    let attrs: JotValue
    init(_ attrs: JotValue = .null) { self.attrs = attrs }

    static func length(_ v: JotValue, fallback: CGFloat) -> CGFloat {
        if let size = v.number, size.isFinite { return CGFloat(max(0, size)) }
        return ["none": 0, "xs": 5, "sm": 10, "md": 16, "lg": 24, "xl": 32, "xxl": 48][v.text] ?? fallback
    }
    func padding(_ fallback: CGFloat) -> CGFloat { Self.length(attrs["pad"], fallback: fallback) }
    func gap(_ fallback: CGFloat) -> CGFloat { Self.length(attrs["gap"], fallback: fallback) }
    func radius(_ fallback: CGFloat) -> CGFloat {
        let v = attrs["radius"]
        if let size = v.number { return CGFloat(max(0, size)) }
        return ["none": 0, "xs": 4, "sm": 8, "md": 14, "lg": 20, "xl": 28, "xxl": 48][v.text] ?? fallback
    }
    var weight: Font.Weight? {
        switch attrs["fontWeight"].text {
        case "regular": .regular
        case "medium": .medium
        case "semibold": .semibold
        case "bold": .bold
        case "heavy": .heavy
        default: nil
        }
    }

    func font(_ fallback: Font?, scale: CGFloat) -> Font? {
        if let px = attrs["fontSize"].number, px.isFinite {
            return .system(size: CGFloat(px) * scale)
        }
        switch attrs["fontSize"].text {
        case "xs": return .caption
        case "sm": return .subheadline
        case "md": return .body
        case "lg": return .title3
        case "xl": return .title2
        case "xxl": return .largeTitle
        default: return fallback
        }
    }

    func color(_ key: String, _ palette: JotLuma) -> Color? {
        let token = attrs[key].text
        switch token {
        case "primary": return palette.ink
        case "muted": return palette.muted
        case "accent": return palette.action
        case "brand": return palette.brand
        case "onBrand": return palette.onBrand
        case "surface": return palette.input
        case "canvas": return palette.paper
        case "line": return palette.line
        case "success": return palette.color(0x12604e, 0x91e3cf)
        case "warning": return palette.color(0x8c4a08, 0xffc27e)
        case "danger": return palette.warning
        default:
            guard token.hasPrefix("#"), token.utf8.count == 7, let hex = Int(token.dropFirst(), radix: 16) else { return nil }
            return palette.color(hex, hex)
        }
    }
}

extension JotNode {
    func piece(_ name: String, _ width: CGFloat) -> JotStyle {
        JotStyle(raw["parts"][name].effective(width: width))
    }
}

private struct JotLabelContext: EnvironmentKey { static let defaultValue = false }

extension EnvironmentValues {
    var jotLabel: Bool {
        get { self[JotLabelContext.self] }
        set { self[JotLabelContext.self] = newValue }
    }
}

struct JotType: ViewModifier {
    let style: JotStyle
    var font: Font?
    var color: Color?
    @Environment(\.jotPalette) private var luma
    @ScaledMetric(relativeTo: .body) private var scale: CGFloat = 1

    @ViewBuilder private func text(_ content: Content) -> some View {
        if let value = style.font(font, scale: scale) { content.font(value) }
        else { content }
    }

    @ViewBuilder private func weighted(_ content: Content) -> some View {
        if let weight = style.weight { text(content).fontWeight(weight) }
        else { text(content) }
    }

    @ViewBuilder func body(content: Content) -> some View {
        if let ink = style.color("color", luma) ?? color { weighted(content).foregroundStyle(ink) }
        else { weighted(content) }
    }
}

struct JotPiece: ViewModifier {
    let style: JotStyle
    var pad: CGFloat = 0
    var radius: CGFloat = 0
    var font: Font?
    var color: Color?
    var background: Color?
    @Environment(\.jotPalette) private var luma

    func body(content: Content) -> some View {
        let palette = luma
        let shape = RoundedRectangle(cornerRadius: style.radius(radius), style: .continuous)
        content.modifier(JotType(style: style, font: font, color: color))
            .padding(style.padding(pad))
            .background {
                if let fill = style.color("bg", palette) ?? background { shape.fill(fill) }
            }
            .overlay {
                if let line = style.color("borderColor", palette) {
                    shape.strokeBorder(line).allowsHitTesting(false)
                }
            }
    }
}

/// The host opts into decorative, local asset-catalog images and SF Symbols.
/// Keys are public part names. Values never come from a resource URL or an
/// arbitrary label. These decorations add no accessible text of their own.
struct JotDecorations: Sendable {
    var marks: [String: String] = [:]
    var covers: [String: String] = [:]
    var thumbnails: [String: String] = [:]
    var symbols: [String: String] = [:]
    var triggers: [String: String] = [:]
    var badges: Set<String> = []
    var dropHints: Set<String> = []
    var menuFields: Set<String> = []
    var paletteField: String?

    func theme(for root: JotNode) -> String {
        if let paletteField, let menu = root.first({ $0.tag == "field" && $0.attrs["part"].text == paletteField }) {
            return menu.attrs["value"].text
        }
        return root.raw["meta"]["theme"].text
    }
}

private struct JotDecorationKey: EnvironmentKey {
    static let defaultValue = JotDecorations()
}

extension EnvironmentValues {
    var jotDecorations: JotDecorations {
        get { self[JotDecorationKey.self] }
        set { self[JotDecorationKey.self] = newValue }
    }
}

struct JotArtwork: View {
    let name: String
    var ratio: CGFloat = 2.25

    var body: some View {
        Color.clear
            .aspectRatio(ratio, contentMode: .fit)
            .overlay { Image(name).resizable().scaledToFill() }
            .clipShape(.rect(cornerRadius: 13))
            .accessibilityHidden(true)
            .modifier(JotPhotoTap(name: name))
    }
}

struct JotSymbol: View {
    let name: String?

    var body: some View {
        if let name {
            Image(systemName: name)
                .imageScale(.medium)
                .accessibilityHidden(true)
                .allowsHitTesting(false)
        }
    }
}
