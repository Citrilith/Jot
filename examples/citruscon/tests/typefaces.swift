import CoreText
import SwiftUI

/// Exercise the production loader against the iOS bundle, without installing fonts.
@main struct TypefaceTests {
    static func main() throws {
        let path = CommandLine.arguments[1]
        let bundle = Bundle(path: path)!
        let raw = try Data(contentsOf: bundle.url(forResource: "JotEvents", withExtension: "json")!)
        let entries = try JSONSerialization.jsonObject(with: raw) as! [[String:Any]]
        let cfg = entries[0]["config"] as! [String:Any]
        let fonts = JotTypefaces(cfg["typefaces"] as? [String:String], bundle: bundle)
        let missing = JotTypefaces(["body": "../elsewhere", "control": "absent"], bundle: bundle)
        precondition(missing.face("body", size: 15, weight: .regular) == nil)
        precondition(missing.face("control", size: 15, weight: .regular) == nil)
        precondition(fonts.face("unknown", size: 15, weight: .regular) == nil)
        for (role, part, family, weight, axis) in [
            ("body", "", "Text", Font.Weight.regular, 400),
            ("brand", "", "Orbit", .bold, 700),
            ("control", "", "Sprint", .semibold, 600),
            ("heading", "", "Sprint", .bold, 700),
            ("heading", "wordmark", "Orbit", .bold, 700),
            ("heading", "vendorName", "ValeDisplay", .bold, 700)
        ] {
            let face = fonts.face(role, size: 23, weight: weight, part: part)!
            let name = CTFontCopyPostScriptName(face) as String
            let coords = CTFontCopyVariation(face) as? [NSNumber:NSNumber]
            print(role, part, name, coords?[0x77676874]?.intValue ?? -1)
            precondition(name.hasPrefix("Citrilith" + family))
            precondition(CTFontGetSize(face) == 23 && coords?[0x77676874]?.intValue == axis)
        }
        print("PASS Bundled faces, variable weights, size and missing-font fallback.")
    }
}
