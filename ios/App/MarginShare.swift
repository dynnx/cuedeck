import Foundation
import CueDeckCore

/// The folder CueDeck and Margin both open (docs/MARGIN.md): Margin leaves packages in to-cuedeck,
/// CueDeck answers in from-cuedeck/status.json. Each file has one writer, so there are no locks.
struct MarginShare {
    /// Nil when this build has no App Group (signed without one): the link is off then.
    static let shared = MarginShare()

    private let inbox: URL
    private let status: URL

    private init?() {
        guard let group = Bundle.main.object(forInfoDictionaryKey: "SharedGroup") as? String,
              let container = FileManager.default.containerURL(forSecurityApplicationGroupIdentifier: group) else { return nil }
        let folder = container.appendingPathComponent("StudyLink", isDirectory: true)
        inbox = folder.appendingPathComponent("to-cuedeck", isDirectory: true)
        status = folder.appendingPathComponent("from-cuedeck/status.json")
    }

    struct Waiting {
        let url: URL
        /// Nil: bigger than any package, so it wasn't read.
        let data: Data?
    }

    /// The package files. One that can't be read now is left out and stays for the next time.
    func waiting() -> [Waiting] {
        let keys: Set<URLResourceKey> = [.isRegularFileKey, .fileSizeKey]
        let files = (try? FileManager.default.contentsOfDirectory(at: inbox, includingPropertiesForKeys: Array(keys))) ?? []
        return files.filter { $0.pathExtension == "json" }.compactMap { url in
            guard let v = try? url.resourceValues(forKeys: keys), v.isRegularFile == true else { return nil }
            if (v.fileSize ?? 0) > MarginLink.maxBytes { return Waiting(url: url, data: nil) }
            return (try? Data(contentsOf: url)).map { Waiting(url: url, data: $0) }
        }
    }

    /// Deletes a package CueDeck is done with, unless Margin has replaced it since it was read.
    func remove(_ w: Waiting) {
        if let data = w.data, (try? Data(contentsOf: w.url)) != data { return }
        try? FileManager.default.removeItem(at: w.url)
    }

    var hasStatus: Bool { FileManager.default.fileExists(atPath: status.path) }

    func write(status data: Data) {
        try? FileManager.default.createDirectory(at: status.deletingLastPathComponent(), withIntermediateDirectories: true)
        try? data.write(to: status, options: .atomic)
    }
}
