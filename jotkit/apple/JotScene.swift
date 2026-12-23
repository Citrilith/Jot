import Foundation

/// Closed, data-only model format. The host validates all geometry, motion and
/// materials before accepting a page. No scripts, file names or asset loaders.
struct JotScene: Equatable, Sendable {
    fileprivate enum Action: String { case none, increment, flip }
    fileprivate struct Object: Equatable, Sendable {
        let center, angles, motion, impulse: [Double]
        let faces: [Face]
    }
    fileprivate struct Face: Equatable, Sendable {
        let origin: [Double]
        let side: String
        let slope: Double
        let marks: [Mark]
    }
    fileprivate struct Mark: Equatable, Sendable {
        let kind: String
        let coordinates: [Double]
        let text: String
        let fill: [UInt32]
        let gradient: String
        let stroke: UInt32?
        let radius, size, rise: Double
    }
    fileprivate let width, height: Double
    fileprivate let label, reverseLabel: String
    fileprivate let action: Action
    fileprivate let step: Int
    fileprivate let objects: [Object]
    fileprivate let animated: Bool

    init?(_ value: JotValue) {
        guard value.keysWithin(["label", "width", "height", "action", "reverseLabel", "step", "objects"]),
              let label = value["label"].sceneText,
              let width = value["width"].integer, (32...2048).contains(width),
              let height = value["height"].integer, (32...2048).contains(height),
              width <= height * 5, height <= width * 2,
              let action = value["action"] == .null ? Action.none : Action(rawValue: value["action"].text),
              let step = value["step"] == .null ? 1 : value["step"].integer,
              (1...1000).contains(step),
              (1...24).contains(value["objects"].values.count) else { return nil }
        if action == .flip && value["reverseLabel"].sceneText == nil { return nil }
        if action != .flip && value["reverseLabel"] != .null { return nil }
        if action != .increment && value["step"] != .null { return nil }
        var objects = [Object]()
        var faceBudget = 96, markBudget = 420, vertexBudget = 2048
        for item in value["objects"].values {
            guard item.keysWithin(["center", "angles", "motion", "impulse", "faces"]),
                  let center = item["center"].vector(2),
                  let angles = item["angles"].vector(3, limit: 360, optional: true),
                  let motion = item["motion"].vector(3, limit: 90, optional: true),
                  let impulse = item["impulse"].vector(2, limit: 360, optional: true),
                  !item["faces"].values.isEmpty, item["faces"].values.count <= faceBudget else { return nil }
            var faces = [Face]()
            for surface in item["faces"].values {
                let side = surface["side"] == .null ? "front" : surface["side"].text
                guard surface.keysWithin(["origin", "side", "slope", "marks"]),
                      let origin = surface["origin"].vector(3, optional: true),
                      ["front", "back", "left", "right", "top", "bottom"].contains(side),
                      let slope = surface["slope"].scalar(0, in: -90...90),
                      side == "front" || slope == 0,
                      !surface["marks"].values.isEmpty, surface["marks"].values.count <= markBudget else { return nil }
                var marks = [Mark]()
                for mark in surface["marks"].values {
                    guard let shape = Mark(mark, budget: &vertexBudget) else { return nil }
                    marks.append(shape)
                }
                markBudget -= marks.count
                faces.append(Face(origin: origin, side: side, slope: slope, marks: marks))
            }
            faceBudget -= faces.count
            objects.append(Object(center: center, angles: angles, motion: motion, impulse: impulse, faces: faces))
        }
        self.width = Double(width)
        self.height = Double(height)
        self.label = label
        self.action = action
        self.reverseLabel = value["reverseLabel"].text
        self.step = step
        self.objects = objects
        animated = action == .increment || objects.contains { $0.motion.contains { $0 != 0 } }
    }
}

private extension JotScene.Mark {
    init?(_ mark: JotValue, budget: inout Int) {
        let keys = ["rect", "oval", "polygon", "at"].filter { mark[$0] != .null }
        guard let kind = keys.first, keys.count == 1,
              mark.keysWithin([kind, "fill", "gradient", "stroke", "radius", "rise", "text", "size"]),
              let radius = mark["radius"].scalar(0, in: 0...256),
              let size = mark["size"].scalar(1, in: 1...96),
              let rise = mark["rise"].scalar(0, in: -128...128) else { return nil }
        let gradient = mark["gradient"] == .null ? "vertical" : mark["gradient"].text
        guard ["vertical", "diagonal", "radial", "horizontal"].contains(gradient) else { return nil }
        let colors = mark["fill"].values.isEmpty ? [mark["fill"]] : mark["fill"].values
        guard (1...6).contains(colors.count) else { return nil }
        let fill = colors.compactMap(\.sceneColor)
        guard fill.count == colors.count else { return nil }
        let stroke = mark["stroke"].sceneColor
        if mark["stroke"] != .null && stroke == nil { return nil }
        let count = mark[kind].values.count
        guard count <= 128, let coordinates = mark[kind].vector(count) else { return nil }
        switch kind {
        case "rect", "oval":
            guard count == 4, coordinates[2] > 0, coordinates[3] > 0 else { return nil }
        case "polygon":
            guard count >= 6, count.isMultiple(of: 2) else { return nil }
        default:
            guard count == 2, mark["text"].sceneText != nil, fill.count == 1,
                  size >= 5, stroke == nil else { return nil }
        }
        if kind != "at" && mark["text"] != .null { return nil }
        budget -= count / 2
        guard budget >= 0 else { return nil }
        self.init(kind: kind, coordinates: coordinates, text: mark["text"].text, fill: fill,
                  gradient: gradient, stroke: stroke, radius: radius, size: size, rise: rise)
    }
}

private extension JotValue {
    func keysWithin(_ allowed: Set<String>) -> Bool {
        if case .object(let fields) = self { return fields.keys.allSatisfy(allowed.contains) }
        return false
    }
    var sceneText: String? {
        guard case .string(let string) = self, !string.isEmpty, string.utf8.count <= 180,
              !string.unicodeScalars.contains(where: CharacterSet.controlCharacters.contains)
        else { return nil }
        return string
    }
    var sceneColor: UInt32? {
        guard case .string(let text) = self, text.first == "#",
              text.utf8.count == 7 || text.utf8.count == 9, text.dropFirst().allSatisfy(\.isHexDigit),
              let rgb = UInt32(text.dropFirst(), radix: 16) else { return nil }
        return text.utf8.count == 7 ? rgb << 8 | 255 : rgb
    }
    func scalar(_ fallback: Int, in bounds: ClosedRange<Int>) -> Double? {
        guard let value = self == .null ? fallback : integer, bounds.contains(value) else { return nil }
        return Double(value)
    }
    func vector(_ count: Int, limit: Int = 2048, optional: Bool = false) -> [Double]? {
        if optional, self == .null { return Array(repeating: 0, count: count) }
        guard case .array(let items) = self, items.count == count else { return nil }
        let result = items.compactMap(\.integer)
        guard result.count == count, result.allSatisfy({ (-limit...limit).contains($0) }) else { return nil }
        return result.map(Double.init)
    }
}

#if canImport(SwiftUI)
import SwiftUI

private extension Color {
    init(sceneRGBA rgba: UInt32, light: Double) {
        self.init(.sRGB, red: Double(rgba >> 24) / 255 * light, green: Double((rgba >> 16) & 255) / 255 * light,
                  blue: Double((rgba >> 8) & 255) / 255 * light, opacity: Double(rgba & 255) / 255)
    }
}

/// A model's faces are local planes in XYZ. Orthographic projection keeps the
/// artwork on a face affine, so text and paths need no intermediate bitmaps.
private struct SceneCamera {
    let yaw, pitch: Double
    func project(_ x: Double, _ y: Double, _ z: Double) -> CGPoint {
        CGPoint(x: x * cos(yaw) - z * sin(yaw),
                y: y * cos(pitch) + sin(pitch) * (x * sin(yaw) + z * cos(yaw)))
    }

    func transform(_ face: JotScene.Face) -> CGAffineTransform {
        let origin = project(face.origin[0], face.origin[1], face.origin[2])
        let u, v: CGPoint
        switch face.side {
        case "left", "right":
            u = project(0, 0, face.side == "left" ? 1 : -1)
            v = project(0, 1, 0)
        case "top", "bottom":
            u = project(1, 0, 0)
            v = project(0, 0, face.side == "top" ? 1 : -1)
        case "back":
            u = project(-1, 0, 0)
            v = project(0, 1, 0)
        default:
            let slope = face.slope * .pi / 180
            u = project(1, 0, 0)
            v = project(0, cos(slope), sin(slope))
        }
        return CGAffineTransform(a: u.x, b: u.y, c: v.x, d: v.y, tx: origin.x, ty: origin.y)
    }
}

private extension JotScene.Mark {
    func draw(in context: inout GraphicsContext, amount: Int, impulse: Double, light: Double) {
        let xy = coordinates
        let y = xy[1] - rise * impulse
        let colors = fill.map { Color(sceneRGBA: $0, light: light) }
        if kind == "at" {
            let label = text.replacingOccurrences(of: "{value}", with: String(amount))
            let txt = Text(verbatim: label).font(.system(size: size, weight: .heavy, design: .rounded))
                .foregroundColor(colors[0])
            context.draw(txt, at: CGPoint(x: xy[0], y: y))
            return
        }
        let path: Path
        if kind == "polygon" {
            var polygon = Path()
            polygon.move(to: CGPoint(x: xy[0], y: y))
            for i in stride(from: 2, to: xy.count, by: 2) {
                polygon.addLine(to: CGPoint(x: xy[i], y: xy[i+1] - rise * impulse))
            }
            polygon.closeSubpath()
            path = polygon
        } else {
            let rect = CGRect(x: xy[0], y: y, width: xy[2], height: xy[3])
            path = kind == "oval" ? Path(ellipseIn: rect) : Path(roundedRect: rect, cornerRadius: radius)
        }
        let material: GraphicsContext.Shading
        if colors.count == 1 {
            material = .color(colors[0])
        } else {
            let box = path.boundingRect
            let gradient = Gradient(colors: colors)
            if self.gradient == "radial" {
                material = .radialGradient(gradient, center: CGPoint(x: box.midX, y: box.midY),
                                            startRadius: 0, endRadius: max(1, max(box.width, box.height)/2))
            } else {
                let from = CGPoint(x: box.minX, y: box.minY)
                let to = CGPoint(x: self.gradient == "vertical" ? box.minX : box.maxX,
                                 y: self.gradient == "horizontal" ? box.minY : box.maxY)
                material = .linearGradient(gradient, startPoint: from, endPoint: to)
            }
        }
        context.fill(path, with: material)
        if let stroke {
            context.stroke(path, with: .color(Color(sceneRGBA: stroke, light: light)),
                           style: StrokeStyle(lineWidth: size, lineJoin: .round))
        }
    }
}

private struct SceneCanvas: View, Animatable {
    let scene: JotScene
    let seconds, impulse, tilt: Double
    let amount: Int
    nonisolated var flip: Double

    nonisolated var animatableData: Double {
        get { flip }
        set { flip = newValue }
    }

    var body: some View {
        Canvas(rendersAsynchronously: true) { context, size in
            context.scaleBy(x: size.width / scene.width, y: size.height / scene.height)
            for model in scene.objects {
                var local = context
                let wave = sin(seconds * model.motion[2] * .pi / 90)
                local.translateBy(x: model.center[0], y: model.center[1] + model.motion[0] * wave - model.impulse[0] * impulse)
                local.rotate(by: .degrees(model.angles[2]))
                let yaw = model.angles[0] + model.motion[1] * wave + model.impulse[1] * impulse + tilt
                let camera = SceneCamera(yaw: (yaw + flip * 180) * .pi / 180,
                                         pitch: model.angles[1] * .pi / 180)
                for face in model.faces {
                    let matrix = camera.transform(face)
                    // Projected area is the dot product of the unit normal and view direction.
                    let facing = matrix.a * matrix.d - matrix.b * matrix.c
                    guard facing > 0.001 else { continue }
                    var plane = local
                    plane.concatenate(matrix)
                    // A soft headlight darkens surfaces as they turn away.
                    let light = 0.84 + 0.16 * min(1, facing)
                    for mark in face.marks {
                        mark.draw(in: &plane, amount: amount, impulse: impulse, light: light)
                    }
                }
            }
        }
    }
}

/// Each workspace supplies its own store. Never shared across accounts or written
/// to disk. Only explicit identities retain counters and playback preferences.
@MainActor final class JotSceneState {
    fileprivate struct Snapshot {
        let amount: Int
        let paused: Bool
    }
    private var entries: [String: Snapshot] = [:]
    private var order: [String] = []

    fileprivate func read(_ id: String) -> Snapshot? { entries[id] }

    fileprivate func write(_ id: String, amount: Int, paused: Bool) {
        guard !id.isEmpty, id.utf8.count <= 256 else { return }
        order.removeAll { $0 == id }
        if order.count == 32 { entries.removeValue(forKey: order.removeFirst()) }
        order.append(id)
        entries[id] = Snapshot(amount: amount, paused: paused)
    }
}

private struct SceneStateKey: EnvironmentKey {
    static let defaultValue: JotSceneState? = nil
}

extension EnvironmentValues {
    var jotSceneState: JotSceneState? {
        get { self[SceneStateKey.self] }
        set { self[SceneStateKey.self] = newValue }
    }
}

/// The server describes the scene, but interactions and frame updates stay
/// local. Pause conserves elapsed time. Reduced motion still exposes both sides.
struct JotSceneView: View {
    let scene: JotScene
    let identity: String
    @Environment(\.jotSceneState) private var store
    init(scene: JotScene, identity: String = "") {
        self.scene = scene
        self.identity = identity
    }
    @Environment(\.accessibilityReduceMotion) private var reduced
    @Environment(\.scenePhase) private var phase
    @State private var paused = false
    @State private var visible = false
    @State private var start = Date()
    @State private var elapsed: Double = 0
    @State private var lastTap: Double = -10
    @State private var amount = 0
    @State private var flipped = false
    @GestureState private var tilt: Double = 0

    private var running: Bool { visible && phase == .active && !paused && !reduced && scene.animated }
    private var label: String {
        (flipped ? scene.reverseLabel : scene.label).replacingOccurrences(of: "{value}", with: String(amount))
    }

    private func artwork(_ date: Date) -> some View {
        let time = elapsed + (running ? max(0, date.timeIntervalSince(start)) : 0)
        let pulse = min(1, max(0, (time - lastTap) / 0.64))
        return SceneCanvas(scene: scene, seconds: time, impulse: reduced ? 0 : sin(pulse * .pi),
                           tilt: reduced ? 0 : tilt, amount: amount, flip: flipped ? 1 : 0)
    }
    private func activate() {
        switch scene.action {
        case .none: break
        case .flip:
            withAnimation(reduced ? nil : .easeInOut(duration: 0.48)) { flipped.toggle() }
        case .increment:
            amount = (amount + scene.step) % 100_000
            store?.write(identity, amount: amount, paused: paused)
            if running { lastTap = elapsed + max(0, Date().timeIntervalSince(start)) }
        }
    }

    @ViewBuilder private var surface: some View {
        if scene.action == .none {
            artworkSurface.accessibilityElement().accessibilityLabel(Text(verbatim: label))
        } else {
            Button(action: activate) { artworkSurface.contentShape(Rectangle()) }
                .buttonStyle(.plain)
                .accessibilityLabel(Text(verbatim: label))
        }
    }

    private var artworkSurface: some View {
        // A bounded periodic timeline avoids keeping every display frame busy
        // when a large projected model is visible in a scrolling document.
        Group {
            if running {
                TimelineView(.periodic(from: start, by: 1.0 / 12)) { timeline in
                    artwork(timeline.date)
                }
            } else {
                artwork(.now)
            }
        }
        .aspectRatio(scene.width / scene.height, contentMode: .fit)
        .clipped()
    }

    var body: some View {
        surface
            .simultaneousGesture(DragGesture(minimumDistance: 12)
                .updating($tilt) { value, state, _ in
                    if abs(value.translation.width) > abs(value.translation.height) {
                        state = min(12, max(-12, value.translation.width / 8))
                    }
                })
            .overlay(alignment: .bottomTrailing) {
                if scene.animated && !reduced {
                    Button {
                        paused.toggle()
                        store?.write(identity, amount: amount, paused: paused)
                    } label: {
                        Image(systemName: paused ? "play.fill" : "pause.fill")
                            .foregroundStyle(.white).frame(width: 44, height: 44)
                            .background(.black.opacity(0.58), in: Circle())
                            .overlay(Circle().stroke(.white.opacity(0.24)))
                    }
                    .accessibilityLabel(paused ? "Resume animation" : "Pause animation")
                    .buttonStyle(.plain)
                }
            }
            .onChange(of: identity, initial: true) { _, id in
                let saved = store?.read(id)
                amount = saved?.amount ?? 0
                paused = saved?.paused ?? false
                start = Date()
                elapsed = 0
                lastTap = -10
                flipped = false
            }
            .onAppear { visible = true }
            .onDisappear { visible = false }
            .onChange(of: running) { before, after in
                if after { start = Date() }
                if before { elapsed += max(0, Date().timeIntervalSince(start)) }
            }
    }
}
#endif
