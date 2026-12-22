/// Validated top-left rectangles from the same plan as the vendor directory.
struct JotFootprint: Equatable, Sendable {
    let x, y, w, h: Int
}

#if os(iOS) || JOT_BUILDING_TEST
import SwiftUI

/// The host controls the level and room. Camera changes stay on device and never
/// change the navigation stack. The five-storey exhibit is drawn on demand.
struct JotBuildingView: View {
    let level: Int
    let room: Int
    let exhibits: [Int: [JotFootprint]]
    let select: (Int) -> Void

    @State private var bearing = 0.49
    @GestureState private var turn = 0.0
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.accessibilityReduceTransparency) private var solid
    @Environment(\.accessibilityDifferentiateWithoutColor) private var distinguish

    private static let shelf: CGFloat = 44
    private static let midpoint: CGFloat = 161
    private let mint = Color(red: 0.46, green: 0.96, blue: 0.81)
    private let lime = Color(red: 0.86, green: 1, blue: 0.44)
    private let ink = Color(red: 0.02, green: 0.14, blue: 0.16)

    var body: some View {
        GeometryReader { proxy in
            let width = max(1, proxy.size.width - 48)
            let angle = bearing + turn
            ZStack(alignment: .topLeading) {
                backdrop
                ZStack {
                    ForEach(1...5, id: \.self) { floor in
                        let selected = floor == level
                        let y = Self.midpoint + CGFloat(3 - floor) * Self.shelf
                        let lift: CGFloat = selected ? 0 : floor > level ? -5 : 5
                        Canvas { context, size in
                            let camera = CutawayCamera(width: width, angle: angle)
                            context.translateBy(x: width / 2, y: size.height / 2)
                            camera.draw(&context, floor: floor, focus: selected ? room : nil,
                                        rail: -lift, exhibits: exhibits[floor] ?? [])
                        }
                        .frame(width: width, height: 166)
                        .opacity(selected ? 1 : ghostOpacity(floor))
                        .zIndex(selected ? 6 : Double(floor))
                        .position(x: width / 2, y: y + lift)
                    }
                }
                .frame(width: width, height: 314)
                .contentShape(Rectangle())
                .simultaneousGesture(rotation)
                .onTapGesture { point in
                    // A schematic is exploded vertically. Pick the visible
                    // shelf nearest the tap, using the same projection as the art.
                    let camera = CutawayCamera(width: width, angle: angle)
                    guard let hit = camera.hit(point, selected: level,
                                               center: Self.midpoint, step: Self.shelf) else { return }
                    if hit != level { select(hit) }
                }
                .accessibilityHidden(true)
                VStack(spacing: 0) {
                    ForEach((1...5).reversed(), id: \.self) { floor in
                        levelButton(floor)
                    }
                }
                .position(x: width + 20, y: Self.midpoint)
                Label("Drag to rotate", systemImage: "rotate.3d")
                    .font(.caption2.weight(.medium))
                    .foregroundStyle(.white.opacity(0.77))
                    .lineLimit(1).minimumScaleFactor(0.7)
                    .frame(maxWidth: .infinity)
                    .position(x: proxy.size.width / 2, y: 321)
                    .accessibilityHidden(true)
            }
            .animation(reduceMotion ? nil : .easeInOut(duration: 0.34), value: level)
        }
        .frame(height: 342)
        .clipShape(.rect(cornerRadius: 24))
        .overlay { RoundedRectangle(cornerRadius: 24).strokeBorder(mint.opacity(0.20), lineWidth: 1) }
        .environment(\.layoutDirection, .leftToRight)
    }

    private var rotation: some Gesture {
        DragGesture(minimumDistance: 12)
            .updating($turn) { value, state, _ in
                let d = value.translation
                if abs(d.width) > abs(d.height) { state = d.width * 0.013 }
            }
            .onEnded { value in
                let d = value.translation
                if abs(d.width) > abs(d.height) {
                    bearing = (bearing + d.width * 0.013).truncatingRemainder(dividingBy: 2 * .pi)
                }
            }
    }

    private func ghostOpacity(_ floor: Int) -> Double {
        if solid || distinguish { return 0.38 }
        return 0.34 - Double(abs(floor - level)) * 0.032
    }

    private func levelButton(_ floor: Int) -> some View {
        let active = floor == level
        return Button {
            if !active { select(floor) }
        } label: {
            Text(verbatim: "L\(floor)")
                .font(.system(size: 13, weight: .bold, design: .rounded))
                .foregroundStyle(active ? ink : Color.white)
                .frame(width: 34, height: 29)
                .background(active ? lime : ink, in: Capsule())
                .overlay { Capsule().strokeBorder(active ? Color.white : mint.opacity(0.42), lineWidth: 0.8) }
                .shadow(color: active ? lime.opacity(0.35) : .clear, radius: 9)
                .frame(width: 46, height: Self.shelf).contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityLabel("Show level \(floor)")
        .accessibilityIdentifier("building.level.\(floor)")
        .accessibilityAddTraits(active ? .isSelected : [])
    }

    private var backdrop: some View {
        Canvas { context, size in
            var lattice = Path()
            for i in -15...15 {
                for rise: CGFloat in [-0.36, 0.36] {
                    let y = size.height / 2 + CGFloat(i) * 22
                    lattice.move(to: .init(x: 0, y: y))
                    lattice.addLine(to: .init(x: size.width, y: y + rise * size.width))
                }
            }
            context.stroke(lattice, with: .color(mint.opacity(0.10)), lineWidth: 0.6)
        }
        .background(RadialGradient(colors: [Color(red: 0.06, green: 0.34, blue: 0.33), ink,
                                            Color(red: 0.02, green: 0.10, blue: 0.14)],
                                    center: .center, startRadius: 12, endRadius: 232))
        .accessibilityHidden(true)
    }
}

/// The full plan's coordinate space stays fixed when vendors change.
/// Room outlines, amenities and booths all use the same ground transform.
extension JotFootprint {
    static func ground(_ x: CGFloat, _ y: CGFloat) -> CGPoint {
        CGPoint(x: (x - 600) * (202 / 1200), y: (y - 720) * (114 / 1440) + 3)
    }

    var bounds: CGRect {
        let a = Self.ground(CGFloat(x), CGFloat(y))
        let b = Self.ground(CGFloat(x) + CGFloat(w), CGFloat(y) + CGFloat(h))
        return CGRect(x: a.x, y: a.y, width: b.x - a.x, height: b.y - a.y)
    }

    // A table's projected top should stay visible over the row in front.
    // A fixed minimum storey height would hide the smaller vendor stands.
    var height: CGFloat { min(11, sqrt(CGFloat(w) * CGFloat(h)) / 20) }
}

/// Orthographic orbit. X,Y run along the slab, Z is altitude. The visible
/// façades change with the viewing angle, including the sides of each booth.
struct CutawayCamera {
    let width, scale, c, s: CGFloat
    let pitch: CGFloat = 0.38

    init(width: CGFloat, angle: Double) {
        self.width = width
        scale = max(0.05, min(1.06, (width - 16) / 248))
        c = cos(angle)
        s = sin(angle)
    }

    func hit(_ point: CGPoint, selected: Int, center: CGFloat, step: CGFloat) -> Int? {
        let x = (point.x - width / 2) / scale
        let candidates = (1...5).compactMap { floor -> (Int, CGFloat)? in
            let lift: CGFloat = floor == selected ? 0 : floor > selected ? -5 : 5
            let y = (point.y - center - CGFloat(3 - floor) * step - lift + 5) / (scale * pitch)
            guard abs(x * c + y * s) <= 109, abs(y * c - x * s) <= 67 else { return nil }
            // Bias towards the opaque deck only in the overlap. A tap
            // near another level's center should always reach that level.
            return (floor, abs(y) * (floor == selected ? 0.55 : 1))
        }
        return candidates.min { $0.1 < $1.1 }?.0
    }

    private func project(_ x: CGFloat, _ y: CGFloat, _ z: CGFloat) -> CGPoint {
        CGPoint(x: scale * (x * c - y * s), y: scale * ((x * s + y * c) * pitch - z))
    }

    private func polygon(_ points: [CGPoint]) -> Path {
        var path = Path()
        path.addLines(points)
        path.closeSubpath()
        return path
    }

    private let white = Color(red: 0.89, green: 1, blue: 0.96)
    private let mint = Color(red: 0.46, green: 0.96, blue: 0.81)
    private let lime = Color(red: 0.86, green: 1, blue: 0.44)
    private let teal = Color(red: 0.07, green: 0.50, blue: 0.47)
    private let dark = Color(red: 0.02, green: 0.18, blue: 0.23)
    private let aqua = Color(red: 0.30, green: 0.78, blue: 0.78)
    private let amber = Color(red: 1, green: 0.68, blue: 0.28)

    /// Enqueue a prism for back-to-front drawing. Flat floor markings and
    /// glazed structural elements use the same coordinates as the exhibits.
    private struct Prism {
        var x, y, w, d, bottom, height: CGFloat
        var color: Color
    }

    private func box(_ context: inout GraphicsContext, _ prism: Prism) {
        let x0 = prism.x - prism.w/2, x1 = prism.x + prism.w/2
        let y0 = prism.y - prism.d/2, y1 = prism.y + prism.d/2
        let z = prism.bottom + prism.height
        let a = project(x0, y0, z), b = project(x1, y0, z)
        let d = project(x1, y1, z), e = project(x0, y1, z)
        let color = prism.color
        if prism.height > 0 {
            for (first, last, shade) in [(s > 0 ? b : a, s > 0 ? d : e, 0.40),
                                         (c > 0 ? d : b, c > 0 ? e : a, 0.19)] {
                let distance = prism.height * scale
                let wall = polygon([first, last, CGPoint(x: last.x, y: last.y + distance),
                                    CGPoint(x: first.x, y: first.y + distance)])
                context.fill(wall, with: .color(color))
                context.fill(wall, with: .color(dark.opacity(shade)))
            }
        }
        context.fill(polygon([a,b,d,e]), with: .color(color))
    }

    /// The shaded carpet follows the perimeter of the halls. The full
    /// structural deck and its lift shafts stay visible around the perimeter.
    private func carpet(_ context: inout GraphicsContext, level: Int) {
        let outline: [(CGFloat, CGFloat)] = level == 3 ? [
            (60,278),(160,278),(160,213),(300,213),(300,185),(765,185),(765,218),
            (864,218),(930,284),(930,423),(1008,423),(1008,660),(912,660),
            (912,690),(686,690),(686,792),(1140,792),(1140,1098),(1100,1098),
            (1100,1186),(1150,1186),(1150,1288),(997,1320),(764,1320),(735,1350),
            (485,1350),(460,1320),(140,1320),(140,1174),(178,1174),(178,948),
            (224,948),(224,792),(510,792),(510,690),(60,690)
        ] : [
            (115,192),(1085,192),(1135,242),(1135,1260),(1068,1327),
            (132,1327),(65,1260),(65,242)
        ]
        let path = polygon(outline.map { x, y in
            let point = JotFootprint.ground(x, y)
            return project(point.x, point.y, 0)
        })
        context.fill(path, with: .color(aqua.opacity(0.25)))
        context.stroke(path, with: .color(mint.opacity(0.85)), lineWidth: 0.8)
    }

    func draw(_ context: inout GraphicsContext, floor: Int, focus: Int?, rail: CGFloat, exhibits: [JotFootprint]) {
        let active = focus != nil
        let slab = polygon([project(-106,-63,0), project(106,-63,0), project(106,63,0), project(-106,63,0)])
        let accent = active ? lime : aqua
        if active {
            context.drawLayer { glow in
                glow.addFilter(.blur(radius: 8))
                glow.stroke(slab, with: .color(mint.opacity(0.82)), lineWidth: 12)
            }
        }
        box(&context, Prism(x: 0, y: 0, w: 212, d: 126, bottom: -7, height: 7, color: active ? mint : aqua))
        let surface = Gradient(colors: active ? [teal, dark, teal] : [dark, teal, dark])
        context.fill(slab, with: .linearGradient(surface, startPoint: project(-106,0,0),
                                                endPoint: project(106,0,0)))
        context.stroke(slab, with: .color(active ? white : aqua), lineWidth: 1.5)

        var items = [Prism]()
        items.reserveCapacity(240 + 2 * exhibits.count)
        func add(_ x: CGFloat, _ y: CGFloat, _ w: CGFloat, _ d: CGFloat, _ h: CGFloat, _ color: Color,
                 above bottom: CGFloat = 0) {
            items.append(Prism(x: x, y: y, w: w, d: d, bottom: bottom, height: h, color: color))
        }
        // Rear circulation spine, twin lift cores and a bank of stairs.
        for sign: CGFloat in [-1, 1] {
            add(sign * 88, -51, 24, 17, 17, teal)
            for j: CGFloat in [-6, 6] { add(sign * 88 + j, -42, 8, 1, 12, white) }
            add(sign * 88, -51, 19, 13, 1, mint, above: 17)
            for i in 0..<9 {
                add(sign * (36 + CGFloat(i) * 3), -51, 3, 14, 1 + CGFloat(i), i.isMultiple(of: 2) ? white : aqua)
            }
        }
        // Shared structural grid, glass mullions and a break at the entrance.
        for i in -8...8 {
            let x = CGFloat(i) * 13
            for y: CGFloat in [-61, 61] {
                if y > 0 && abs(i) <= 1 { continue }
                let height: CGFloat = y * c > 0 ? 5 : 14
                add(x, y, 1.5, 1.5, height, mint)
                if i < 8 && !(y > 0 && i == -2) {
                    add(x + 6.5, y, 13, 1, height, aqua.opacity(0.40))
                }
            }
        }
        for x: CGFloat in [-104, 104] {
            for j in -4...4 {
                let y = CGFloat(j) * 13
                let h: CGFloat = x * s > 0 ? 5 : 14
                add(x, y, 1.5, 1.5, h, white)
                add(x, y, 1, 13, h, aqua.opacity(0.32))
            }
        }

        var target: CGFloat?
        let count = floor == 2 ? 3 : 2
        if floor == 3 || floor == 4 {
            carpet(&context, level: floor)
            // The door, lift, service desks and stairs line up across both
            // southern lobbies. Keep their positions relative to the plans.
            func fixture(_ x: Int, _ y: Int, _ w: Int, _ d: Int, _ h: CGFloat, _ color: Color) {
                let rect = JotFootprint(x: x, y: y, w: w, h: d).bounds
                add(rect.midX, rect.midY, rect.width, rect.height, h, color)
            }
            fixture(131, 1200, 130, 90, 9, teal)
            fixture(152, 1288, 36, 5, 7, white)
            fixture(202, 1288, 36, 5, 7, white)
            for j in 0..<7 {
                fixture(934 + j * 19, 1200, 19, 90, CGFloat(j + 1), j.isMultiple(of: 2) ? aqua : white)
            }
            for x in [330, 750] { fixture(x, 1220, 120, 48, 4, white) }
            if floor == 3 {
                // Stage and video wall to the northwest, play tables and
                // cafe to the southeast. The bridge crosses the central gap.
                fixture(79, 299, 194, 105, 3, dark)
                fixture(79, 299, 194, 20, 12, active ? amber : aqua)
                for j in 0..<3 { fixture(90, 348 + 16 * j, 172, 10, 4, aqua) }
                fixture(177, 229, 106, 49, 5, aqua)
                fixture(782, 238, 70, 39, 5, white)
                fixture(786, 434, 203, 36, 4, mint)
                fixture(510, 690, 176, 102, 1, mint)
                for x in [510, 675] { fixture(x, 690, 11, 102, 3, white) }
                for x in stride(from: 930, through: 1078, by: 37) {
                    for y in [863, 899] { fixture(x, y, 31, 15, 3, white) }
                }
                for j in 0..<4 { fixture(919 + j * 50, 950, 50, 71, 5, j.isMultiple(of: 2) ? white : teal) }
                fixture(919, 1026, 202, 37, 3, aqua)
            } else {
                fixture(437, 205, 326, 48, 10, teal)
                for j in 0..<7 { fixture(442 + j * 46, 260, 38, 44, 6, j.isMultiple(of: 2) ? white : aqua) }
                for x in [108, 265, 795, 950] { fixture(x, 235, 142, 86, 6, aqua) }
            }
            // Extrude each server-provided footprint and preserve the aisles.
            // Low tables fit beneath the sightline to larger island exhibits.
            // The two color families follow the districts in the plan.
            // Small booths on ghost floors share a single roof path. Individual
            // faces would be subpixel at this opacity and expensive on rotation.
            let cool = [mint, aqua, white, aqua, mint]
            let warm = [Color(red: 1, green: 0.54, blue: 0.35), amber,
                        Color(red: 1, green: 0.88, blue: 0.65), amber, white]
            let sky = [Color(red: 0.54, green: 0.72, blue: 1), white,
                       Color(red: 0.69, green: 0.63, blue: 1), aqua, white]
            var distant = Path()
            for booth in exhibits {
                let pad = booth.bounds
                let h = booth.height
                if !active && h < 4 {
                    distant.move(to: project(pad.minX, pad.minY, h))
                    distant.addLine(to: project(pad.maxX, pad.minY, h))
                    distant.addLine(to: project(pad.maxX, pad.maxY, h))
                    distant.addLine(to: project(pad.minX, pad.maxY, h))
                    distant.closeSubpath()
                    continue
                }
                let colors = floor == 4 ? (pad.midX < 0 ? cool : warm) : (booth.y < 690 ? cool : sky)
                let index = (booth.x / 40 + booth.y / 40) % colors.count
                let color = !active ? aqua : h > 6 ? amber : h > 4.5 ? lime : colors[index]
                add(pad.midX, pad.midY, pad.width, pad.height, h, color)
                if active && h > 6 {
                    add(pad.midX, pad.midY, pad.width * 0.7, pad.height * 0.46, 1.5, white, above: h)
                } else if active && pad.height >= 5 {
                    let d = min(1.5, pad.height * 0.20)
                    add(pad.midX, pad.minY + d / 2, pad.width, d, h + 2, white)
                }
            }
            if !distant.isEmpty { context.fill(distant, with: .color(aqua)) }
            add(0, 58, 32, 6, 1, active ? lime : aqua)
        } else {
            let span = 198 / CGFloat(count)
            for i in 0..<count {
                let x = (CGFloat(i) + 0.5) * span - 99
                let selected = focus == i
                if selected { target = x }
                let border = selected ? lime : mint
                let w = span - 9
                box(&context, Prism(x: x, y: 4, w: w, d: 80, bottom: 0, height: 2, color: selected ? lime : teal))
                add(x, -35, w, 2, 10, border)
                for sign: CGFloat in [-1,1] {
                    add(x + sign * (w - 2)/2, 4, 2, 78, 7, border)
                }
                if floor == 5 && i == 1 {
                    // Pavilion trees and planters on the sky terrace.
                    for j in 0...4 {
                        let px = x - 30 + CGFloat(j) * 15
                        add(px, -22, 12, 10, 4, dark)
                        add(px, -22, 7, 7, 7, teal, above: 4)
                        add(px, -22, 11, 11, 8, mint, above: 10)
                    }
                    add(x, 16, w * 0.68, 7, 4, white)
                } else {
                    let columns = floor == 2 ? 3 : 4
                    let rows = floor == 5 ? 5 : 3
                    add(x, -24, w * 0.72, 12, 6, selected ? amber : aqua)
                    for j in 0..<columns {
                        for k in 0..<rows {
                            let px = x + ((CGFloat(j) + 0.5) / CGFloat(columns) - 0.5) * (w - 10)
                            let py = (CGFloat(k) + 0.5) * 54 / CGFloat(rows) - 15
                            let h: CGFloat = floor == 1 && i == 0 ? 8 : 5
                            let unit = w / CGFloat(columns) * 0.58
                            add(px, py, unit, 7, h, selected ? teal : aqua)
                            if h == 8 { add(px, py - 2, unit, 3, 5, dark, above: 8) }
                        }
                    }
                }
            }
        }

        // Resolve furnishing occlusion by camera depth.
        let sorted = items.sorted { a, b in
            return a.x * s + a.y * c < b.x * s + b.y * c
        }
        for item in sorted { box(&context, item) }
        if let target {
            let center = project(target, 3, 30)
            var stem = Path()
            stem.move(to: center)
            stem.addLine(to: project(target, 3, 4))
            context.stroke(stem, with: .color(dark), lineWidth: 4)
            context.stroke(stem, with: .color(lime), lineWidth: 2)
            let marker = Path(ellipseIn: CGRect(x: center.x - 9, y: center.y - 9, width: 18, height: 18))
            context.fill(marker, with: .color(dark))
            context.stroke(marker, with: .color(lime), lineWidth: 2)
            context.fill(Path(ellipseIn: CGRect(x: center.x - 4, y: center.y - 4, width: 8, height: 8)),
                         with: .color(lime))
        }
        // Keep the leader attached to the east edge as the building turns.
        let edge = min(106 / max(0.001, abs(c)), 63 / max(0.001, abs(s))) * scale
        let endpoint = CGPoint(x: width / 2, y: rail)
        var leader = Path()
        leader.move(to: CGPoint(x: edge, y: 0))
        leader.addLine(to: endpoint)
        context.stroke(leader, with: .color(accent), lineWidth: 1)
        context.fill(Path(ellipseIn: CGRect(x: edge - 2, y: -2, width: 4, height: 4)), with: .color(accent))
    }
}
#endif
