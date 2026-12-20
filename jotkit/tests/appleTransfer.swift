import AppKit
import SwiftUI

/// Exercise the same process-local representation used by the SwiftUI grip.
@main @MainActor
struct TransferTests {
    static func main() async throws {
        precondition(jotPageRange(1,24,window:3) == [1,2,3,-2,24])
        precondition(jotPageRange(1,24,window:1) == [1,-2,24])
        precondition(jotPageRange(12,24,window:3) == [1,-1,11,12,13,-2,24])
        precondition(jotPageRange(24,24,window:3) == [1,-1,22,23,24])
        precondition(jotPageRange(1,1,window:7) == [1])
        precondition(jotPageRange(Int.max,Int.max,window:1) == [1,-1,Int.max])
        let s = try JotSession()
        let other = try JotSession()
        let card = s.root.first { $0.drag == 0 }!
        let target = s.root.first { $0.drop != nil && $0.label == "Done" }!
        let move = s.transfer(card)!
        let provider = NSItemProvider()
        provider.register(move)
        precondition(!provider.hasItemConformingToTypeIdentifier("public.plain-text"))
        let decoded: JotMove = try await withCheckedThrowingContinuation { continuation in
            _ = provider.loadTransferable(type: JotMove.self) { result in
                continuation.resume(with: result)
            }
        }
        precondition(decoded == move)
        precondition(!other.drop(decoded, onto: target))
        precondition(s.drop(decoded, onto: target))
        precondition(!s.drop(decoded, onto: target))
        let done = s.root.first { $0.drop == target.drop }!
        precondition(done.first { $0.drag != nil && $0.label == card.label } != nil)
        print("SwiftUI · local provider round trip, typed drop, other session and stale drop passed")
    }
}
