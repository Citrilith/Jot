import Foundation

// Compile with JOT_BUILDING_TEST to exercise the iOS projection offscreen.
@main struct JotBuildingRegression {
    @MainActor static func main() throws {
        struct Vendor: Decodable { let zone: String; let x,y,w,h: Int }
        let source = try Data(contentsOf: URL(fileURLWithPath: CommandLine.arguments[1]))
        let vendors = try JSONDecoder().decode([Vendor].self, from: source)
        var exhibits = [Int:[JotFootprint]]()
        for v in vendors {
            let p = JotFootprint(x: v.x, y: v.y, w: v.w, h: v.h)
            let building = CGRect(x: -106, y: -63, width: 212, height: 126)
            precondition(building.contains(p.bounds) && !p.bounds.isEmpty)
            precondition(p.height > 0 && p.height <= 11)
            precondition(abs((p.bounds.minX + 101) * 1200 / 202 - Double(v.x)) < 0.001)
            precondition(abs((p.bounds.maxX + 101) * 1200 / 202 - Double(v.x + v.w)) < 0.001)
            precondition(abs((p.bounds.minY + 54) * 1440 / 114 - Double(v.y)) < 0.001)
            precondition(abs((p.bounds.maxY + 54) * 1440 / 114 - Double(v.y + v.h)) < 0.001)
            precondition(v.zone == "Expo Hall" || v.zone == "Artist Alley")
            let level = v.zone == "Artist Alley" ? 4 : 3
            for a in exhibits[level,default:[]] {
                let overlap = p.bounds.intersection(a.bounds)
                precondition(overlap.isEmpty || min(overlap.width, overlap.height) < 0.001)
                if p.w * p.h < a.w * a.h { precondition(p.height <= a.height) }
            }
            exhibits[level,default:[]].append(p)
        }
        precondition(exhibits[3]?.count == 216)
        precondition(exhibits[4]?.count == 240)
        var n = 0
        for width: CGFloat in [220,272,307,350,512] {
            for direction in 0..<32 {
                let camera = CutawayCamera(width: width, angle: Double.pi*Double(direction)/16)
                for current in 1...5 {
                    for floor in 1...5 {
                        let y = CGFloat(161+(3-floor)*44+(current==floor ? 0 : (floor > current ? -5 : 5)))
                        let point = CGPoint(x:width/2,y:y)
                        precondition(camera.hit(point, selected:current,center:161,step:44) == floor)
                        n += 1
                    }
                    precondition(camera.hit(CGPoint(x:1, y:1),selected:current,center:161,step:44) == nil)
                }
            }
        }
        print("PASS", n, "projected floor hits, 800 outside taps,", vendors.count, "booth footprints")
    }
}
