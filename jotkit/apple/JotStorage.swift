import Foundation

/// One bounded snapshot in an app-owned directory. The host chooses the
/// file and validates its schema and owner. Only approved bytes go to disk.
final class JotStorage {
    enum Failure: Error { case invalid, changed, full }

    // Serialize compare-and-replace across windows in this process. Shared
    // containers with other processes require separate coordination.
    private static let lock = NSLock()
    private let file: URL
    private let limit: Int
    private(set) var bytes: Data?

    init(file: URL, limit: Int) throws {
        guard file.isFileURL, limit > 0 else { throw Failure.invalid }
        self.file = file
        self.limit = limit
        bytes = try Self.lock.withLock { try read() }
    }

    private func read() throws -> Data? {
        let info: [FileAttributeKey: Any]
        do { info = try FileManager.default.attributesOfItem(atPath: file.path) }
        catch let error as CocoaError where error.code == .fileReadNoSuchFile || error.code == .fileNoSuchFile {
            return nil
        }
        guard info[.type] as? FileAttributeType == .typeRegular,
              let count = info[.size] as? Int, count <= limit else { throw Failure.invalid }
        let data = try Data(contentsOf: file)
        guard data.count <= limit else { throw Failure.invalid }
        return data
    }

    /// Recheck before acting on an earlier snapshot after suspension.
    func checkCurrent() throws {
        try Self.lock.withLock {
            guard try read() == bytes else { throw Failure.changed }
        }
    }

    /// A nil replacement removes only the previously observed file.
    func replace(with value: Data?) throws {
        guard (value?.count ?? 0) <= limit else { throw Failure.full }
        try Self.lock.withLock {
            guard try read() == bytes else { throw Failure.changed }
            if let value {
                #if os(iOS)
                try value.write(to: file, options: [.atomic, .completeFileProtection])
                #else
                try value.write(to: file, options: .atomic)
                #endif
            } else if bytes != nil {
                try FileManager.default.removeItem(at: file)
            }
            bytes = value
        }
    }
}
