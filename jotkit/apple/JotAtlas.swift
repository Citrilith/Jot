import Foundation

/// Rectangles use the drawing's top-left coordinate space. A remote document
/// may name an asset and existing logical routes only.
struct JotAtlas: Equatable, Sendable {
    struct Point: Identifiable, Equatable, Sendable {
        let id, label, url: String
        let x, y, w, h: Int
        let selected: Bool
    }
    let asset, label: String
    let width, height: Int
    let points: [Point]

    init?(_ raw: JotValue, root: String) {
        func slug(_ value: JotValue) -> String? {
            guard case .string(let s) = value, (1...64).contains(s.utf8.count),
                  s.utf8.allSatisfy({ (48...57).contains($0) || (65...90).contains($0)
                      || (97...122).contains($0) || $0 == 45 || $0 == 95 })
            else { return nil }
            return s
        }
        func title(_ value: JotValue) -> String? {
            guard case .string(let s) = value, s.utf8.count <= 256,
                  !s.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty,
                  s.rangeOfCharacter(from: .controlCharacters) == nil
            else { return nil }
            return s
        }
        guard let asset = slug(raw["asset"]), let label = title(raw["label"]),
              let width = raw["width"].integer, let height = raw["height"].integer,
              (1...16384).contains(width), (1...16384).contains(height),
              max(width, height) <= 4 * min(width, height),
              case .array(let entries) = raw["points"], (1...256).contains(entries.count)
        else { return nil }
        var ids = Set<String>(), selection = false
        var points: [Point] = []
        for item in entries {
            guard let id = slug(item["id"]), ids.insert(id).inserted,
                  let label = title(item["label"]), case .string(let url) = item["url"],
                  (try? JotRemotePage.query(url, root: root)) != nil,
                  case .bool(let selected) = item["selected"], !selected || !selection,
                  let w = item["w"].integer, (1...width).contains(w),
                  let h = item["h"].integer, (1...height).contains(h),
                  let x = item["x"].integer, (0...(width - w)).contains(x),
                  let y = item["y"].integer, (0...(height - h)).contains(y),
                  !points.contains(where: { x < $0.x + $0.w && $0.x < x + w
                        && y < $0.y + $0.h && $0.y < y + h })
            else { return nil }
            selection = selection || selected
            points.append(Point(id: id, label: label, url: url, x: x, y: y, w: w, h: h, selected: selected))
        }
        self.asset = asset
        self.label = label
        self.width = width
        self.height = height
        self.points = points
    }
}

#if canImport(ImageIO)
import ImageIO
import UniformTypeIdentifiers

extension JotAtlas {
    /// Inspect the header and coordinate space before allocating a raster.
    /// A different image aspect would send taps to the wrong locations.
    func decodePNG(_ data: Data) -> CGImage? {
        let options = [kCGImageSourceShouldCache: false] as CFDictionary
        guard data.count <= 4 * 1024 * 1024,
              let source = CGImageSourceCreateWithData(data as CFData, options),
              CGImageSourceGetType(source) as String? == UTType.png.identifier,
              CGImageSourceGetCount(source) == 1,
              let info = CGImageSourceCopyPropertiesAtIndex(source, 0, options) as? [CFString: Any],
              let w = info[kCGImagePropertyPixelWidth] as? Int, (1...4096).contains(w),
              let h = info[kCGImagePropertyPixelHeight] as? Int, (1...4096).contains(h),
              w * h <= 8_000_000, w * height == h * width,
              let image = CGImageSourceCreateImageAtIndex(source, 0, options),
              image.width == w, image.height == h,
              CGImageSourceGetStatusAtIndex(source, 0) == .statusComplete
        else { return nil }
        return image
    }
}
#endif

#if os(iOS)
import SwiftUI
import UIKit

struct JotAtlasView: View {
    let atlas: JotAtlas
    let navigate: (String) -> Void
    var artwork: Data? = nil
    var details: JotPlace? = nil
    @State private var expanded = false
    @State private var image: UIImage?
    @State private var loaded: Source?

    private struct Source: Equatable {
        let name: String
        let width, height: Int
        let bytes: Data?

        func data() -> Data? {
            if let bytes { return bytes }
            guard let url = Bundle.main.url(forResource: name, withExtension: "png", subdirectory: "JotAssets")
            else { return nil }
            return try? Data(contentsOf: url, options: .mappedIfSafe)
        }
    }

    var body: some View {
        let source = Source(name: atlas.asset, width: atlas.width, height: atlas.height, bytes: artwork)
        if source != loaded {
            Color.clear
                .aspectRatio(CGFloat(atlas.width) / CGFloat(atlas.height), contentMode: .fit)
                .overlay { ProgressView() }
                .task(id: source) {
                    image = source.data().flatMap(atlas.decodePNG).map { UIImage(cgImage: $0) }
                    loaded = source
                }
        } else if let image {
            AtlasPanel(atlas: atlas, image: image, fullscreen: false, toggle: { expanded = true }, navigate: navigate, details: details)
                .fullScreenCover(isPresented: $expanded) {
                    AtlasPanel(atlas: atlas, image: image, fullscreen: true,
                               toggle: { expanded = false }, navigate: navigate, details: details)
                    .padding(.horizontal, 8)
                    .foregroundStyle(.white)
                    .background(Color.black.ignoresSafeArea())
                    .environment(\.colorScheme, .dark)
                }
        } else {
            VStack(alignment: .leading) {
                Label("Map image unavailable", systemImage: "map")
                    .font(.headline)
                ForEach(atlas.points) { point in
                    Button(point.label) { navigate(point.url) }
                        .frame(minHeight: 44)
                }
            }
        }
    }
}

@MainActor
private final class AtlasControls {
    weak var scroll: AtlasScroll?
}

/// A read-only summary. The underlying Jot section stays available when
/// no artwork was delivered, or when the host cannot show a sheet.
struct JotPlace {
    let heading: String
    let lines: [String]

    init?(_ node: JotNode?) {
        guard let node, (1...8).contains(node.children.count),
              node.children.allSatisfy({ ["text","heading"].contains($0.tag) }),
              let title = node.children.first(where: { $0.tag == "heading" }) else { return nil }
        heading = title.remoteText
        lines = node.children.filter { $0.id != title.id }.map(\.remoteText)
    }
}

private struct AtlasLookup: View {
    let atlas: JotAtlas
    let select: (String) -> Void
    @Environment(\.dismiss) private var dismiss
    @State private var query = ""

    var body: some View {
        let matches = atlas.points.filter { query.isEmpty || $0.label.localizedStandardContains(query) }
        NavigationStack {
            List(matches) { point in
                Button {
                    dismiss()
                    select(point.url)
                } label: {
                    HStack {
                        Text(verbatim: point.label).foregroundStyle(.primary)
                        Spacer()
                        if point.selected { Image(systemName: "checkmark").foregroundStyle(.mint) }
                    }.frame(minHeight: 42).contentShape(Rectangle())
                }.buttonStyle(.plain).accessibilityAddTraits(point.selected ? .isSelected : [])
            }
            .overlay { if matches.isEmpty { ContentUnavailableView.search(text: query) } }
            .navigationTitle(atlas.label).navigationBarTitleDisplayMode(.inline)
            .searchable(text: $query, placement: .navigationBarDrawer(displayMode: .always), prompt: "Search by name or number")
            .toolbar { ToolbarItem(placement: .confirmationAction) { Button("Done") { dismiss() } } }
        }
    }
}

private struct AtlasPanel: View {
    let atlas: JotAtlas
    let image: UIImage
    let fullscreen: Bool
    let toggle: () -> Void
    let navigate: (String) -> Void
    let details: JotPlace?
    @State private var controls = AtlasControls()
    @State private var directory = false
    @State private var info = false

    private func icon(_ name: String) -> some View {
        Image(systemName: name)
            .font(.system(size: 17, weight: .semibold))
            .frame(minWidth: 44, minHeight: 44)
            .contentShape(Rectangle())
    }

    var body: some View {
        let selected = atlas.points.first(where: \.selected)
        VStack(spacing: 10) {
            if fullscreen {
                // Reserve a stable header height. Resizing the scroll view
                // after a long label wraps would reset its zoom transform.
                HStack {
                    if let selected {
                        Button { if details == nil { toggle() } else { info = true } } label: {
                            HStack {
                                Image(systemName: "mappin.circle.fill").foregroundStyle(.mint)
                                Text(verbatim: selected.label)
                                Image(systemName: details == nil ? "chevron.down" : "info.circle").imageScale(.small)
                            }
                            .frame(minHeight: 44)
                            .contentShape(Rectangle())
                        }
                        .buttonStyle(.plain)
                        .accessibilityLabel(Text(verbatim: selected.label))
                        .accessibilityHint(details == nil ? "Close full screen to see details" : "Show details")
                        .accessibilityIdentifier("atlas.selection")
                    } else {
                        Text(verbatim: atlas.label).accessibilityAddTraits(.isHeader)
                    }
                }
                .font(.headline).lineLimit(2, reservesSpace: true).frame(minHeight: 44)
            }
            let surface = AtlasSurface(atlas: atlas, image: image, controls: controls, navigate: navigate)
            if fullscreen {
                surface.frame(maxWidth: .infinity, maxHeight: .infinity)
            } else {
                Color.clear
                    .aspectRatio(CGFloat(atlas.width) / CGFloat(atlas.height), contentMode: .fit)
                    .overlay { surface }
                    .clipShape(RoundedRectangle(cornerRadius: 14, style: .continuous))
                if let selected {
                    Button { info = true } label: {
                        HStack {
                            Image(systemName: "mappin.circle.fill").foregroundStyle(.mint)
                            Text(verbatim: selected.label)
                            Spacer()
                            if details != nil { Image(systemName: "info.circle").foregroundStyle(.mint) }
                        }
                        .font(.subheadline.bold()).padding(.horizontal, 12)
                        .frame(minHeight: 44).background(.white.opacity(0.08), in: .rect(cornerRadius: 14))
                    }
                    .buttonStyle(.plain).disabled(details == nil)
                    .accessibilityLabel(Text(verbatim: selected.label))
                    .accessibilityHint(details == nil ? "" : "Show details")
                    .accessibilityIdentifier("atlas.inlineSelection")
                }
            }
            HStack(spacing: 0) {
                // The menu provides large targets for dense drawings at fit scale.
                Button { directory = true } label: { icon("list.bullet") }
                    .accessibilityLabel("Map locations")
                    .accessibilityValue(Text(verbatim: selected?.label ?? ""))
                Spacer(minLength: 0)
                Button { controls.scroll?.zoom(by: 0.5) } label: { icon("minus.magnifyingglass") }
                    .accessibilityLabel("Zoom out")
                Button { controls.scroll?.zoom(by: 0) } label: { icon("scope") }
                    .accessibilityLabel("Fit map")
                Button { controls.scroll?.zoom(by: 2) } label: { icon("plus.magnifyingglass") }
                    .accessibilityLabel("Zoom in")
                Spacer(minLength: 0)
                Button(action: toggle) {
                    icon(fullscreen ? "xmark" : "arrow.up.left.and.arrow.down.right")
                }
                .accessibilityLabel(fullscreen ? "Close map" : "Open full screen map")
            }
            .buttonStyle(.plain)
            .padding(.horizontal, 6)
            .modifier(AtlasGlass())
        }
        .sheet(isPresented: $directory) {
            AtlasLookup(atlas: atlas, select: navigate)
                .presentationDetents([.medium, .large])
                .presentationDragIndicator(.visible)
                .preferredColorScheme(.dark)
        }
        .sheet(isPresented: $info) {
            if let details {
                NavigationStack {
                    ScrollView {
                        VStack(alignment: .leading, spacing: 16) {
                            Text(verbatim: details.heading).font(.title.bold()).accessibilityAddTraits(.isHeader)
                            ForEach(details.lines.indices, id: \.self) { i in
                                Text(verbatim: details.lines[i])
                                    .font(i == 0 ? .subheadline.bold() : .body)
                                    .foregroundStyle(i == 0 ? Color.mint : Color.primary)
                                    .lineSpacing(3)
                            }
                        }.frame(maxWidth: .infinity, alignment: .leading).padding(22)
                    }.navigationTitle(atlas.label).navigationBarTitleDisplayMode(.inline)
                        .toolbar { ToolbarItem(placement: .confirmationAction) { Button("Done") { info = false } } }
                }
                .presentationDetents([.medium, .large])
                .presentationDragIndicator(.visible)
                .preferredColorScheme(.dark)
            }
        }
    }
}

private struct AtlasGlass: ViewModifier {
    @Environment(\.accessibilityReduceTransparency) private var solid
    @ViewBuilder func body(content: Content) -> some View {
        if solid {
            content.background(Color(uiColor: .secondarySystemBackground), in: Capsule())
        } else {
            #if compiler(>=6.2)
            if #available(iOS 26, *) {
                content.glassEffect(.regular, in: Capsule())
            } else {
                content.background(.thinMaterial, in: Capsule())
            }
            #else
            content.background(.thinMaterial, in: Capsule())
            #endif
        }
    }
}

private struct AtlasSurface: UIViewRepresentable {
    let atlas: JotAtlas
    let image: UIImage
    let controls: AtlasControls
    let navigate: (String) -> Void

    func makeUIView(context: Context) -> AtlasScroll {
        let scroll = AtlasScroll()
        controls.scroll = scroll
        return scroll
    }

    func updateUIView(_ scroll: AtlasScroll, context: Context) {
        scroll.navigate = navigate
        scroll.display(atlas, image: image)
    }
}

private final class AtlasPointButton: UIButton {
    override var isHighlighted: Bool {
        didSet {
            backgroundColor = isHighlighted ? UIColor.systemMint.withAlphaComponent(0.5)
                : isSelected ? UIColor.systemMint.withAlphaComponent(0.12) : .clear
        }
    }
}

/// UIKit owns the zoom transform for both the image and buttons. The outer
/// page keeps one-finger scrolling when the drawing is at its fitted scale.
private final class AtlasScroll: UIScrollView, UIScrollViewDelegate {
    var navigate: (String) -> Void = { _ in }
    private let drawing = UIImageView()
    private var atlas: JotAtlas?
    private var lastSize: CGSize = .zero

    override init(frame: CGRect) {
        super.init(frame: frame)
        delegate = self
        contentInsetAdjustmentBehavior = .never
        showsHorizontalScrollIndicator = false
        showsVerticalScrollIndicator = false
        bouncesZoom = false
        scrollsToTop = false
        drawing.isUserInteractionEnabled = true
        drawing.isAccessibilityElement = false
        addSubview(drawing)
    }

    required init?(coder: NSCoder) { nil }

    func display(_ model: JotAtlas, image: UIImage) {
        guard model != atlas else { return }
        let resized = model.width != atlas?.width || model.height != atlas?.height || model.asset != atlas?.asset
        atlas = model
        drawing.image = image
        accessibilityLabel = model.label
        drawing.subviews.forEach { $0.removeFromSuperview() }
        if resized {
            drawing.bounds = CGRect(x: 0, y: 0, width: model.width, height: model.height)
            lastSize = .zero
            setNeedsLayout()
        }
        for point in model.points {
            let button = AtlasPointButton(type: .custom)
            button.frame = CGRect(x: point.x, y: point.y, width: point.w, height: point.h)
            button.isSelected = point.selected
            button.isPointerInteractionEnabled = true
            button.accessibilityIdentifier = "atlas.\(point.id)"
            button.accessibilityLabel = point.label
            button.accessibilityTraits = point.selected ? [.button, .selected] : .button
            button.addAction(UIAction { [weak self] _ in self?.navigate(point.url) }, for: .touchUpInside)
            button.layer.cornerRadius = min(button.bounds.width, button.bounds.height) * 0.065
            if point.selected {
                let edge = min(CGFloat(model.width) * 0.005, button.layer.cornerRadius)
                let mint = UIColor(red: 0.42, green: 1, blue: 0.8, alpha: 1).cgColor
                button.backgroundColor = UIColor.systemMint.withAlphaComponent(0.12)
                button.layer.borderColor = mint
                button.layer.borderWidth = edge
                button.layer.shadowColor = mint
                button.layer.shadowOpacity = 0.9
                button.layer.shadowRadius = edge * 2
                button.layer.shadowOffset = .zero
                let stroke = CAShapeLayer()
                stroke.path = UIBezierPath(roundedRect: button.bounds,
                                           cornerRadius: button.layer.cornerRadius).cgPath
                stroke.fillColor = nil
                stroke.lineWidth = edge * 0.65
                stroke.strokeColor = UIColor(red: 0, green: 0.2, blue: 0.22, alpha: 1).cgColor
                button.layer.addSublayer(stroke)
            }
            drawing.addSubview(button)
        }
    }

    override func layoutSubviews() {
        super.layoutSubviews()
        let size = bounds.size
        guard atlas != nil, size != lastSize, size.width > 0, size.height > 0 else { return }
        lastSize = size
        let fit = min(size.width / drawing.bounds.width, size.height / drawing.bounds.height)
        maximumZoomScale = max(minimumZoomScale, fit * 12)
        minimumZoomScale = fit
        maximumZoomScale = fit * 12
        setZoomScale(fit, animated: false)
        contentSize = drawing.frame.size
        centerDrawing()
    }

    func viewForZooming(in scrollView: UIScrollView) -> UIView? { drawing }

    func scrollViewDidZoom(_ scrollView: UIScrollView) { centerDrawing() }

    private func centerDrawing() {
        drawing.center = CGPoint(x: max(bounds.width, drawing.frame.width) / 2,
                                 y: max(bounds.height, drawing.frame.height) / 2)
        panGestureRecognizer.isEnabled = zoomScale > minimumZoomScale + 0.0001
    }

    override func touchesShouldCancel(in view: UIView) -> Bool { true }

    func zoom(by factor: CGFloat) {
        let target = min(maximumZoomScale, max(minimumZoomScale, zoomScale * factor))
        let animated = !UIAccessibility.isReduceMotionEnabled
        if target > minimumZoomScale, zoomScale == minimumZoomScale,
           let point = atlas?.points.first(where: \.selected) {
            let w = bounds.width / target, h = bounds.height / target
            zoom(to: CGRect(x: CGFloat(point.x) + (CGFloat(point.w) - w) / 2,
                            y: CGFloat(point.y) + (CGFloat(point.h) - h) / 2,
                            width: w, height: h), animated: animated)
        } else {
            setZoomScale(target, animated: animated)
        }
    }
}
#endif
