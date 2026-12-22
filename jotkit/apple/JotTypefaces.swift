import CoreText
import SwiftUI

/// Typography belongs to a signed app or event. A server document supplies
/// semantic elements and parts, never a font URL or an arbitrary file name.
struct JotTypefaces {
    private let descriptors: [String: CTFontDescriptor]

    init(_ names: [String:String]? = nil, bundle: Bundle = .main) {
        var loaded = [String: CTFontDescriptor]()
        var roles = [String: CTFontDescriptor]()
        for (role, name) in names ?? [:] {
            guard (1...96).contains(name.utf8.count), name.utf8.allSatisfy({
                (48...57).contains($0) || (65...90).contains($0) || (97...122).contains($0) ||
                $0 == 45 || $0 == 95
            }) else { continue }
            if loaded[name] == nil, let url = bundle.url(forResource: name, withExtension: "ttf"),
               let faces = CTFontManagerCreateFontDescriptorsFromURL(url as CFURL) as? [CTFontDescriptor] {
                loaded[name] = faces.first
            }
            roles[role] = loaded[name]
        }
        descriptors = roles
    }

    // Use Core Text descriptors directly so no font registration or typographic
    // settings leak into other events, system dialogs or navigation controls.
    func face(_ role: String, size: CGFloat, weight: Font.Weight, part: String = "") -> CTFont? {
        let override = part.isEmpty ? nil : descriptors["part." + part]
        guard let source = override ?? descriptors[role] else { return nil }
        let axisWeight: CGFloat = switch weight {
        case .medium: 500
        case .semibold: 600
        case .bold: 700
        case .heavy: 800
        default: 400
        }
        // OpenType 'wght'. The font clamps the value to its supported range.
        let descriptor = CTFontDescriptorCreateCopyWithVariation(source, 0x77676874 as NSNumber, axisWeight)
        return CTFontCreateWithFontDescriptor(descriptor, size, nil)
    }

    func font(_ role: String, size: CGFloat, weight: Font.Weight, part: String = "") -> Font? {
        face(role, size: size, weight: weight, part: part).map { Font($0) }
    }
}

private struct JotTypefacesKey: EnvironmentKey {
    static var defaultValue: JotTypefaces { JotTypefaces() }
}

extension EnvironmentValues {
    var jotTypefaces: JotTypefaces {
        get { self[JotTypefacesKey.self] }
        set { self[JotTypefacesKey.self] = newValue }
    }
}
