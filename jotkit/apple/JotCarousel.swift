import SwiftUI
#if os(iOS)
import UIKit
#elseif os(macOS)
import AppKit
#endif

enum JotViewerLayout: String {
    case full, lightbox, filmstrip, details

    static func read(_ node: JotNode) -> Self? {
        guard node.attrs["fullscreen"] != .bool(false) else { return nil }
        if let choice = Self(rawValue: node.attrs["viewer"].text) { return choice }
        guard node.attrs["fullscreen"] == .bool(true) else { return nil }
        switch node.variant {
        case "snap": return .lightbox
        case "gallery": return .filmstrip
        case "spotlight": return .details
        default: return .full
        }
    }
}

/// A picture references an installed asset. A URL, path or user-provided
/// slide title can never initiate a download or gain local filesystem access.
struct JotSlidePhoto: Identifiable {
    let id: String
    let name: String
    let title: String
    let alt: String
    let ratio: CGFloat
    let kicker: String
    let details: [String]

    @MainActor static func asset(_ name: String) -> CGFloat? {
        guard !name.isEmpty, !name.hasPrefix("."), !name.contains("/"), !name.contains(":"),
              !name.contains("\\") else { return nil }
        #if os(iOS)
        let size = UIImage(named: name, in: .main, compatibleWith: nil)?.size
        #else
        let size = Bundle.main.image(forResource: NSImage.Name(name))?.size
        #endif
        guard let size, size.width > 0, size.height > 0 else { return nil }
        return size.width / size.height
    }

    @MainActor init?(_ slide: JotNode, decorations: JotDecorations) {
        let node = slide.first { $0.tag == "image" }
        let cover = decorations.covers[slide.attrs["part"].text]
        let asset = node?.attrs["src"].text ?? cover ?? ""
        guard let aspect = Self.asset(asset) else { return nil }
        let heading = slide.first { $0.tag == "heading" }?.text ?? ""
        let detail = node?.attrs["alt"].text ?? ""
        id = slide.id
        name = asset
        title = [slide.aria["label"].text, heading, detail].first { !$0.isEmpty } ?? ""
        alt = detail.isEmpty ? title : detail
        ratio = aspect
        // Read only static display text. Never recreate controls inside the viewer.
        var above = "", facts = [String](), seenTitle = heading.isEmpty
        func read(_ node: JotNode) {
            guard node.aria["hidden"] != .bool(true), node.event == nil,
                  !["button", "field", "link", "form", "dialog", "popover", "drawer"].contains(node.tag)
            else { return }
            if node.tag == "heading" { seenTitle = true }
            else if node.tag == "text" {
                guard node.first({ $0.event != nil || $0.tag == "link" || $0.aria["hidden"] == .bool(true) }) == nil else { return }
                let line = node.text.trimmingCharacters(in: .whitespacesAndNewlines)
                if !line.isEmpty && line != heading {
                    if !seenTitle && above.isEmpty { above = line }
                    else { facts.append(line) }
                }
            } else { node.items.forEach(read) }
        }
        read(slide)
        kicker = above
        details = facts
    }
}

/// Use the same selected item for the main rail and its image-only viewer.
struct JotCarousel: View {
    let session: JotSession
    let node: JotNode
    let focus: FocusState<String?>.Binding
    let width: CGFloat
    @Environment(\.accessibilityReduceMotion) private var reducedMotion
    @Environment(\.scenePhase) private var phase
    @Environment(\.jotPalette) private var luma
    @Environment(\.jotDecorations) private var decorations
    @Environment(\.dynamicTypeSize) private var typeSize
    @State private var anchor: String?
    @State private var manual: Bool?
    @State private var hovering = false
    @State private var viewing = false
    @AccessibilityFocusState private var expandFocused: Bool

    private var slides: [JotNode] { node.items }
    private var index: Int { slides.firstIndex { $0.id == anchor } ?? 0 }
    private var looping: Bool { node.attrs["loop"] == .bool(true) }
    private var automatic: Bool { node.attrs["auto"] == .bool(true) }
    private var playing: Bool { automatic && (manual ?? !reducedMotion) }
    private var run: Bool { playing && !node.disabled && !viewing && !hovering && phase == .active && slides.count > 1 }
    private var delay: Int { max(1000, node.attrs["interval"].integer ?? 5000) }
    private var viewer: JotViewerLayout? { JotViewerLayout.read(node) }
    private var gallery: Bool { node.variant == "gallery" }
    private var spotlight: Bool { node.variant == "spotlight" }
    private var fullWidth: Bool { gallery || spotlight || node.variant == "slideshow" }
    private var showArrows: Bool { enabled("controls") }
    private var showPosition: Bool { enabled("indicators") }
    private func enabled(_ name: String) -> Bool {
        node.attrs[name] == .null ? gallery || spotlight : node.attrs[name] == .bool(true)
    }

    private struct Clock: Equatable {
        let enabled: Bool
        let slide: String?
        let delay: Int
    }

    private func show(_ position: Int, user: Bool = true) {
        guard !slides.isEmpty, !node.disabled else { return }
        if user { manual = false }
        let to = looping ? (position + slides.count) % slides.count : min(max(0,position), slides.count - 1)
        withAnimation(reducedMotion ? nil : .easeInOut(duration: 0.28)) { anchor = slides[to].id }
    }

    private func arrow(_ name: String, forward: Bool) -> some View {
        Button { show(index + (forward ? 1 : -1)) } label: {
            if let slot = node.slot(name) {
                JotItems(node: slot, session: session, focus: focus, width: width)
            } else {
                Image(systemName: forward ? "arrow.forward" : "arrow.backward")
                    .font(.system(size: 18, weight: .semibold)).frame(width: 22, height: 22)
            }
        }
        .buttonStyle(JotButton(forward ? "primary" : "", small: true, style: node.piece(name, width)))
        .accessibilityLabel(forward ? "Next slide" : "Previous slide")
        .disabled(!looping && (forward ? index >= slides.count - 1 : index == 0))
    }

    private func indicator(_ i: Int, photo: JotSlidePhoto?) -> some View {
        let active = i == index
        return Button { show(i) } label: {
            Group {
                if gallery {
                    let shape = RoundedRectangle(cornerRadius: 10)
                    Group {
                        if let photo {
                            Color.clear.overlay { Image(photo.name).resizable().scaledToFill() }
                        } else {
                            Text(String(i+1)).font(.subheadline.bold()).foregroundStyle(luma.action)
                        }
                    }
                    .frame(width: width < 380 ? 44 : 52, height: 38)
                    .background(luma.well).clipShape(shape)
                    .overlay { shape.strokeBorder(active ? luma.action : luma.stroke, lineWidth: active ? 2 : 1) }
                    .padding(.horizontal, 3)
                } else {
                    Capsule().fill(active ? luma.action : luma.line).frame(width: active ? 20 : 8, height: 8)
                }
            }
            .frame(minWidth:44, minHeight:44)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityLabel("Go to slide \(i + 1)")
        .accessibilityValue(Text(verbatim: photo?.title ?? ""))
        .accessibilityAddTraits(active ? .isSelected : [])
    }

    private func controls(_ photos: [JotSlidePhoto]) -> some View {
        HStack(spacing: 6) {
            if showArrows { arrow("previous", forward: false) }
            if showPosition {
                ViewThatFits(in: .horizontal) {
                    if !spotlight && slides.count <= 7 {
                        HStack(spacing: 0) {
                            ForEach(slides.indices, id: \.self) { i in
                                indicator(i, photo: photos.first { $0.id == slides[i].id })
                            }
                        }.fixedSize()
                    }
                    Text("\(index + 1) / \(slides.count)").monospacedDigit().font(.subheadline.bold())
                        .foregroundStyle(luma.muted)
                        .accessibilityIdentifier("jot.carousel.position")
                }.frame(maxWidth: .infinity)
            }
            if showArrows { arrow("next", forward: true) }
            if automatic {
                Button {
                    if !playing && !looping && index == slides.count - 1 { show(0, user: false) }
                    manual = !playing
                } label: { Image(systemName: playing ? "pause" : "play") }
                .buttonStyle(JotButton(small: true))
                .accessibilityLabel(playing ? "Pause slideshow" : "Play slideshow")
            }
        }
    }

    private func open(_ photo: JotSlidePhoto) {
        guard !node.disabled else { return }
        manual = false
        anchor = photo.id
        viewing = true
    }

    @ViewBuilder private func picture(_ slide: JotNode, _ photo: JotSlidePhoto?) -> some View {
        if spotlight, let photo, slide.tag == "card", slide.event == nil, slide.drag == nil,
           slide.first({ $0.tag == "image" }) == nil {
            // Host-provided covers are decorative. Keep every authored child,
            // including its events, in front of the image.
            let style = JotStyle(slide.effective(width: width))
            VStack(alignment: .leading, spacing: style.gap(9)) {
                Color.clear.frame(height: typeSize.isAccessibilitySize ? 85 : 134)
                    .modifier(JotPhotoTap(name: photo.name))
                JotItems(node: slide, session: session, focus: focus, width: width)
            }
            .modifier(JotType(style: style, color: .white))
            .environment(\.colorScheme, .dark)
            .environment(\.jotTheme, "luma")
            .padding(style.padding(18))
            .frame(maxWidth: .infinity, alignment: .bottomLeading)
            .background {
                GeometryReader { proxy in
                    Image(photo.name).resizable().scaledToFill()
                        .frame(width: proxy.size.width, height: proxy.size.height)
                        .overlay {
                            LinearGradient(colors: [.clear, Color(red: 0.04, green: 0.08, blue: 0.14).opacity(0.96)],
                                           startPoint: UnitPoint(x: 0.5, y: 0.14),
                                           endPoint: UnitPoint(x: 0.5, y: 0.73))
                        }.accessibilityHidden(true)
                }
                .allowsHitTesting(false)
            }
            .contentShape(Rectangle())
            .clipShape(.rect(cornerRadius: style.radius(21)))
            .disabled(slide.disabled)
        } else {
            JotElement(node: slide, session: session, focus: focus, width: width, tile: false)
        }
    }

    @ViewBuilder private func page(_ slide: JotNode, _ photo: JotSlidePhoto?) -> some View {
        if let photo, let viewer, !slide.disabled {
            picture(slide, photo)
                .environment(\.jotOpenPhoto, JotOpenPhoto(name: photo.name) { open(photo) })
                .overlay(alignment: .topTrailing) {
                    if slide.id == slides[index].id {
                        Button { open(photo) } label: {
                            Image(systemName: "arrow.up.left.and.arrow.down.right")
                                .font(.system(size: 16, weight: .semibold))
                                .frame(width: 40, height: 40)
                                .modifier(JotPiece(style: node.piece("expand", width), radius: 20,
                                                   color: .white, background: .black.opacity(0.58)))
                                .frame(minWidth: 44, minHeight: 44)
                                .contentShape(Circle())
                        }
                        .buttonStyle(.plain)
                        .accessibilityLabel(viewer == .lightbox ? "Open image in lightbox" : "View image full screen")
                        .accessibilityHint(Text(verbatim: photo.alt))
                        .accessibilityFocused($expandFocused)
                        .padding(spotlight || slide.tag == "image" ? 9 : 21)
                    }
                }
        } else { picture(slide, photo) }
    }

    private func rail(_ photos: [JotSlidePhoto]) -> some View {
        ScrollView(.horizontal) {
            HStack(alignment: .top, spacing: JotStyle(node.effective(width: width)).gap(12)) {
                ForEach(slides) { slide in
                    page(slide, photos.first { $0.id == slide.id })
                        .padding(.horizontal, fullWidth && !spotlight ? 7 : 1)
                        .containerRelativeFrame(.horizontal) { size, _ in
                            let requested = node.attrs["item-width"].number.map { CGFloat($0) } ?? size * 0.84
                            return fullWidth ? size : max(1, min(size, requested))
                        }
                        .id(slide.id)
                }
            }.scrollTargetLayout().padding(.vertical, 8)
        }
        .scrollPosition(id: $anchor, anchor: fullWidth ? .center : .leading)
        .scrollTargetBehavior(.viewAligned)
        .scrollIndicators(.hidden)
        .scrollDisabled(node.disabled)
        .simultaneousGesture(DragGesture().onChanged { _ in manual = false })
    }

    var body: some View {
        let photos = slides.compactMap { JotSlidePhoto($0, decorations: decorations) }
        VStack(spacing: 10) {
            rail(photos)
            if slides.count > 1 && (showArrows || showPosition || automatic) { controls(photos) }
        }
        .accessibilityElement(children: .contain)
        .accessibilityLabel(Text(verbatim: node.label.isEmpty ? "Slides" : node.label))
        .onHover { hovering = $0 }
        .onChange(of: reducedMotion) { if reducedMotion { manual = false } }
        .onChange(of: slides.map(\.id)) { _, ids in
            if let anchor, !ids.contains(anchor) { self.anchor = ids.first }
        }
        .onChange(of: photos.map(\.id)) {
            if photos.isEmpty { viewing = false }
        }
        .onChange(of: viewing) { if !viewing { expandFocused = true } }
        .onChange(of: viewer) { if viewer == nil { viewing = false } }
        .onChange(of: node.disabled) { if node.disabled { viewing = false } }
        .modifier(JotViewerPresentation(open: $viewing, photos: photos, anchor: $anchor, looping: looping, mode: viewer ?? .full))
        .task(id: Clock(enabled: run, slide: anchor, delay: delay)) {
            guard run else { return }
            do { try await Task.sleep(for: .milliseconds(delay)) } catch { return }
            guard !Task.isCancelled else { return }
            if !looping && index == slides.count - 1 { manual = false }
            else { show(index + 1, user: false) }
        }
    }
}

/// Scope the tap gesture to the active slide's own image. Other slide content
/// (links, captions and buttons) keeps its original hit testing.
struct JotOpenPhoto: Sendable {
    let name: String
    let action: @MainActor @Sendable () -> Void
}

private struct JotPhotoKey: EnvironmentKey {
    static let defaultValue: JotOpenPhoto? = nil
}

extension EnvironmentValues {
    var jotOpenPhoto: JotOpenPhoto? {
        get { self[JotPhotoKey.self] }
        set { self[JotPhotoKey.self] = newValue }
    }
}

struct JotPhotoTap: ViewModifier {
    let name: String
    @Environment(\.jotOpenPhoto) private var opener
    @Environment(\.isEnabled) private var enabled

    @ViewBuilder func body(content: Content) -> some View {
        if let opener, enabled, opener.name == name {
            content.contentShape(Rectangle()).onTapGesture { opener.action() }
        } else { content }
    }
}

private struct JotViewerPresentation: ViewModifier {
    @Binding var open: Bool
    let photos: [JotSlidePhoto]
    @Binding var anchor: String?
    let looping: Bool
    let mode: JotViewerLayout

    func body(content: Content) -> some View {
        #if os(iOS)
        content.fullScreenCover(isPresented: $open) {
            JotPhotoViewer(photos: photos, anchor: $anchor, looping: looping, mode: mode) { open = false }
                .statusBarHidden(mode != .lightbox)
                .presentationBackground(.clear)
        }
        #else
        content.background {
            JotImageWindow(open: $open, photos: photos, anchor: $anchor, looping: looping, mode: mode)
        }
        #endif
    }
}

/// Full-size, uncropped artwork. Browsing updates the same identifier used by
/// the underlying scroll view. Recompute zoom bounds when the window rotates.
struct JotPhotoViewer: View {
    let photos: [JotSlidePhoto]
    @Binding var anchor: String?
    let looping: Bool
    var mode: JotViewerLayout = .full
    let close: () -> Void
    @State private var promoted = false
    @Environment(\.accessibilityReduceMotion) private var reducedMotion
    @Environment(\.accessibilityVoiceOverEnabled) private var voiceOver
    @Environment(\.layoutDirection) private var direction
    @State private var showControls = true
    @State private var scale: CGFloat = 1
    @GestureState private var magnification: CGFloat = 1
    @State private var pan: CGSize = .zero
    @GestureState private var translation: CGSize = .zero
    @AccessibilityFocusState private var closeFocused: Bool

    private var index: Int { photos.firstIndex { $0.id == anchor } ?? 0 }
    private var zoom: CGFloat { min(4, max(1, scale * magnification)) }
    private var motion: Animation? { reducedMotion ? nil : .easeOut(duration: 0.18) }

    private func setZoom(_ factor: CGFloat) {
        scale = min(4, max(1, factor))
        if scale == 1 { pan = .zero }
    }

    private func move(_ step: Int) {
        let target = index + step
        guard photos.count > 1, looping || photos.indices.contains(target) else { return }
        setZoom(1)
        anchor = photos[(target + photos.count) % photos.count].id
    }

    private func limit(_ offset: CGSize, in size: CGSize, ratio: CGFloat, factor: CGFloat) -> CGSize {
        let x = max(0, min(size.width, size.height * ratio) * factor - size.width) / 2
        let y = max(0, min(size.height, size.width / ratio) * factor - size.height) / 2
        return CGSize(width: min(x, max(-x, offset.width)), height: min(y, max(-y, offset.height)))
    }

    private func shifted(_ offset: CGSize) -> CGSize {
        CGSize(width: pan.width + offset.width, height: pan.height + offset.height)
    }

    private func drag(in size: CGSize, ratio: CGFloat) -> some Gesture {
        DragGesture(minimumDistance: 12)
            .updating($translation) { value, drag, _ in drag = value.translation }
            .onEnded { value in
                let dx = value.translation.width, dy = value.translation.height
                if scale > 1 {
                    pan = limit(shifted(value.translation), in: size, ratio: ratio, factor: scale)
                } else if abs(dx) > 40 && abs(dx) > abs(dy) * 1.25 {
                    move((dx < 0) == (direction == .leftToRight) ? 1 : -1)
                } else if dy > min(size.height * 0.22, 95) && dy > abs(dx) * 1.25 {
                    close()
                }
            }
    }

    private func pinch(in size: CGSize, ratio: CGFloat) -> some Gesture {
        MagnifyGesture()
            .updating($magnification) { value, factor, _ in factor = value.magnification }
            .onEnded { value in
                setZoom(scale * value.magnification)
                pan = limit(pan, in: size, ratio: ratio, factor: scale)
            }
    }

    private func artwork(_ photo: JotSlidePhoto) -> some View {
        GeometryReader { proxy in
            let size = proxy.size
            ZStack {
                Color.black
                Image(photo.name).resizable().scaledToFill()
                    .frame(width: size.width, height: size.height)
                    .clipped().compositingGroup().blur(radius: 38).opacity(0.27).accessibilityHidden(true)
                Image(photo.name).resizable().scaledToFit()
                    .frame(width: size.width, height: size.height)
                    .scaleEffect(zoom)
                    .offset(limit(shifted(translation), in: size, ratio: photo.ratio, factor: zoom))
                    .accessibilityLabel(Text(verbatim: photo.alt.isEmpty ? "Image \(index + 1)" : photo.alt))
                    .accessibilityValue(Text("\(Int(zoom * 100)) percent"))
                    .accessibilityIdentifier("jot.photo")
            }
            .frame(width: size.width, height: size.height)
            .clipped()
            .contentShape(Rectangle())
            .gesture(drag(in: size, ratio: photo.ratio))
            .simultaneousGesture(pinch(in: size, ratio: photo.ratio))
            .onTapGesture(count: 2) { withAnimation(motion) { setZoom(scale > 1 ? 1 : 2) } }
            .onTapGesture { withAnimation(motion) { showControls.toggle() } }
            .onChange(of: size) { pan = limit(pan, in: size, ratio: photo.ratio, factor: scale) }
        }
    }

    private var lightbox: Bool { mode == .lightbox && !promoted }
    private var visible: Bool { showControls || voiceOver }

    private func tool(_ symbol: String, _ name: String, size: CGFloat = 46, _ action: @escaping () -> Void) -> some View {
        Button(action: action) {
            Image(systemName: symbol)
                .font(.system(size: size > 52 ? 24 : 18, weight: .semibold))
                .frame(width: size, height: size)
                .background(.black.opacity(lightbox ? 0.56 : 0.48), in: Circle())
                .overlay { Circle().strokeBorder(.white.opacity(0.32)) }
                .contentShape(Circle())
        }
        .buttonStyle(.plain)
        .accessibilityLabel(Text(verbatim: name))
        .help(Text(verbatim: name))
    }

    private var topBar: some View {
        HStack(spacing: 8) {
            Text("\(index + 1) / \(photos.count)").font(.subheadline.bold().monospacedDigit())
                .lineLimit(1).minimumScaleFactor(0.7)
                .padding(.horizontal, 12).frame(minHeight: 36)
                .background(.black.opacity(0.52), in: Capsule())
                .accessibilityIdentifier("jot.photo.position")
            Spacer(minLength: 2)
            tool(scale > 1 ? "minus.magnifyingglass" : "plus.magnifyingglass", scale > 1 ? "Zoom out" : "Zoom in") {
                withAnimation(motion) { setZoom(scale > 1 ? 1 : 2) }
            }
            if mode == .lightbox {
                tool(promoted ? "arrow.down.right.and.arrow.up.left" : "arrow.up.left.and.arrow.down.right",
                     promoted ? "Return to lightbox" : "Expand lightbox") {
                    setZoom(1)
                    promoted.toggle()
                }
            }
            tool("xmark", "Close image viewer", close)
                .keyboardShortcut(.cancelAction)
                .accessibilityFocused($closeFocused)
        }
        .padding(lightbox ? 10 : 16)
        .background(LinearGradient(colors: [.black.opacity(0.52), .clear], startPoint: .top, endPoint: .bottom))
    }

    private var filmstrip: some View {
        ScrollViewReader { proxy in
            ScrollView(.horizontal) {
                HStack(spacing: 8) {
                    ForEach(photos.indices, id: \.self) { i in
                        let item = photos[i]
                        let shape = RoundedRectangle(cornerRadius: 10)
                        Button {
                            setZoom(1)
                            anchor = item.id
                        } label: {
                            Color.clear
                                .frame(width: 58, height: 44)
                                .overlay { Image(item.name).resizable().scaledToFill().allowsHitTesting(false) }
                                .clipShape(shape)
                                .overlay { shape.strokeBorder(.white, lineWidth: i == index ? 2.5 : 0) }
                                .opacity(i == index ? 1 : 0.7)
                                .contentShape(shape)
                        }
                        .buttonStyle(.plain)
                        .accessibilityLabel(Text(verbatim: "Show image \(i + 1), \(item.title)"))
                        .accessibilityAddTraits(i == index ? .isSelected : [])
                        .id(item.id)
                    }
                }
                .frame(minWidth: 0)
            }
            .scrollIndicators(.hidden)
            .scrollBounceBehavior(.basedOnSize, axes: .horizontal)
            .frame(maxWidth: CGFloat(photos.count * 66 - 8))
            .onChange(of: index, initial: true) { proxy.scrollTo(photos[index].id, anchor: .center) }
        }
        .frame(height: 46)
    }

    private func description(_ photo: JotSlidePhoto) -> some View {
        let info = mode == .details
        return VStack(alignment: info ? .leading : .center, spacing: 7) {
            if info && !photo.kicker.isEmpty {
                Text(verbatim: photo.kicker.uppercased()).font(.caption.bold())
                    .tracking(1.2).lineLimit(1)
            }
            Text(verbatim: photo.title).font(info ? .title.bold() : .headline)
                .multilineTextAlignment(info ? .leading : .center)
                .lineLimit(2).minimumScaleFactor(0.8)
                .accessibilityIdentifier("jot.photo.caption")
            if info && !photo.details.isEmpty {
                Text(verbatim: photo.details.joined(separator: "   ·   "))
                    .font(.subheadline.weight(.medium)).lineLimit(3)
                    .accessibilityIdentifier("jot.photo.details")
            }
            if mode == .filmstrip && photos.count > 1 { filmstrip }
        }
        .frame(maxWidth: .infinity, alignment: info ? .leading : .center)
    }

    private func arrows(_ photo: JotSlidePhoto, compact: Bool) -> some View {
        let size: CGFloat = mode == .full || promoted ? 60 : 46
        return HStack(spacing: 10) {
            if photos.count > 1 {
                tool("arrow.backward", "Previous image", size: size) { move(-1) }
                    .keyboardShortcut(.leftArrow, modifiers: [])
                    .disabled(!looping && index == 0)
            }
            if compact { Spacer(minLength: 0) } else { description(photo) }
            if photos.count > 1 {
                tool("arrow.forward", "Next image", size: size) { move(1) }
                    .keyboardShortcut(.rightArrow, modifiers: [])
                    .disabled(!looping && index == photos.count - 1)
            }
        }
    }

    private func content(_ photo: JotSlidePhoto, size: CGSize) -> some View {
        let wide = size.width > 600 && size.width > size.height
        let large = (mode == .full || promoted) && wide
        let picture = artwork(photo)
        return Group {
            if lightbox {
                let available = min(960, max(1, size.width - 28))
                let height = min(max(1, size.height - 126), max(155, available / photo.ratio))
                VStack(spacing: 0) {
                    picture.frame(height: height)
                        .overlay(alignment: .top) { topBar.opacity(visible ? 1 : 0).allowsHitTesting(visible) }
                    arrows(photo, compact: false)
                        .padding(.vertical, 12).padding(.horizontal, 14)
                        .background(Color(red: 0.09, green: 0.15, blue: 0.22))
                }
                .frame(width: min(available, max(276, height * photo.ratio)))
                .clipShape(.rect(cornerRadius: 20))
                .overlay { RoundedRectangle(cornerRadius: 20).strokeBorder(.white.opacity(0.26)) }
                .shadow(color: .black.opacity(0.36), radius: 26, y: 14)
            } else {
                ZStack {
                    picture.ignoresSafeArea()
                    ZStack {
                        if large { arrows(photo, compact: true).padding(.horizontal, 24) }
                        VStack(spacing: 0) {
                            topBar
                            Spacer(minLength: 4)
                            Group {
                                if large { description(photo) }
                                else if mode == .details {
                                    VStack(spacing: 15) {
                                        description(photo)
                                        if photos.count > 1 { arrows(photo, compact: true) }
                                    }
                                } else { arrows(photo, compact: false) }
                            }
                            .padding(.top, 20).padding(.horizontal, 16).padding(.bottom, 16)
                            .background(LinearGradient(colors: [.clear, .black.opacity(0.8)], startPoint: .top, endPoint: .bottom))
                        }
                    }
                    .opacity(visible ? 1 : 0).allowsHitTesting(visible)
                }
            }
        }
        .foregroundStyle(.white)
        .dynamicTypeSize(...DynamicTypeSize.accessibility1)
    }

    var body: some View {
        GeometryReader { proxy in
            ZStack {
                Color.black.opacity(lightbox ? 0.61 : 1).ignoresSafeArea()
                    .onTapGesture { if lightbox { close() } }
                if photos.indices.contains(index) {
                    content(photos[index], size: proxy.size)
                } else { Button("Close", action: close) }
            }
            .frame(width: proxy.size.width, height: proxy.size.height)
        }
        .onAppear { closeFocused = true }
        .accessibilityAction(.escape, close)
    }
}

#if os(macOS)
/// Present on the display containing the source window. The panel belongs
/// to that window only and is removed when its carousel disappears.
private struct JotImageWindow: NSViewRepresentable {
    @Binding var open: Bool
    let photos: [JotSlidePhoto]
    @Binding var anchor: String?
    let looping: Bool
    let mode: JotViewerLayout

    final class ViewerPanel: NSPanel {
        override var canBecomeKey: Bool { true }
        var dismiss: () -> Void = {}
        override func cancelOperation(_ sender: Any?) { dismiss() }
        override func performClose(_ sender: Any?) { dismiss() }
    }

    final class Owner: NSView {
        var panel: ViewerPanel?
        func hide() {
            guard let panel else { return }
            panel.parent?.removeChildWindow(panel)
            panel.orderOut(nil)
            panel.contentView = nil
            self.panel = nil
        }
    }

    func makeNSView(context: Context) -> Owner { Owner(frame: .zero) }

    func updateNSView(_ view: Owner, context: Context) {
        guard open else { view.hide(); return }
        guard let window = view.window, let screen = window.screen else { return }
        let content = JotPhotoViewer(photos: photos, anchor: $anchor, looping: looping, mode: mode) { open = false }
        if let panel = view.panel, let host = panel.contentView as? NSHostingView<JotPhotoViewer> {
            host.rootView = content
            return
        }
        let panel = ViewerPanel(contentRect: screen.frame, styleMask: .borderless, backing: .buffered, defer: false)
        panel.isReleasedWhenClosed = false
        panel.isFloatingPanel = false
        panel.isMovable = false
        panel.hidesOnDeactivate = true
        panel.collectionBehavior = [.fullScreenAuxiliary]
        panel.isOpaque = mode != .lightbox
        panel.backgroundColor = mode == .lightbox ? .clear : .black
        panel.dismiss = { open = false }
        let host = NSHostingView(rootView: content)
        host.sizingOptions = []
        panel.contentView = host
        view.panel = panel
        window.addChildWindow(panel, ordered: .above)
        panel.setFrame(screen.frame, display: true)
        panel.makeKeyAndOrderFront(nil)
    }

    static func dismantleNSView(_ view: Owner, coordinator: ()) { view.hide() }
}
#endif
