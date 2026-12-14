import CueDeckCore
import Foundation
import Security

/// What CueDeck and Margin leave for each other (docs/MARGIN.md), as items in a keychain group both
/// apps can open: Margin leaves packages under to-cuedeck, CueDeck answers in from-cuedeck/status.json.
/// Each item has one writer, so there are no locks.
struct MarginShare {
    /// Nil when this build was signed without the shared group: the link is off then.
    static let shared = MarginShare()

    private static let inbox = "to-cuedeck/"
    private static let status = "from-cuedeck/status.json"
    private let all: [CFString: Any]

    private init?() {
        guard let group = Bundle.main.object(forInfoDictionaryKey: "SharedGroup") as? String else { return nil }
        all = [kSecClass: kSecClassGenericPassword, kSecAttrService: "StudyLink", kSecAttrAccessGroup: group]
        if SecItemCopyMatching(all as CFDictionary, nil) == errSecMissingEntitlement { return nil }
    }

    private func item(_ name: String) -> [CFString: Any] { all.merging([kSecAttrAccount: name]) { $1 } }

    private func read(_ name: String) -> Data? {
        var found: CFTypeRef?
        let query = item(name).merging([kSecReturnData: true]) { $1 }
        return SecItemCopyMatching(query as CFDictionary, &found) == errSecSuccess ? found as? Data : nil
    }

    struct Waiting {
        /// `<recording>.json`
        let fileName: String
        /// Nil: bigger than any package.
        let data: Data?
    }

    /// The packages. One that can't be read now is left out and stays for the next time.
    func waiting() -> [Waiting] {
        var found: CFTypeRef?
        let query = all.merging([kSecMatchLimit: kSecMatchLimitAll, kSecReturnAttributes: true]) { $1 }
        guard SecItemCopyMatching(query as CFDictionary, &found) == errSecSuccess else { return [] }
        return (found as? [[CFString: Any]] ?? []).compactMap { attributes in
            guard let name = attributes[kSecAttrAccount] as? String, name.hasPrefix(Self.inbox), name.hasSuffix(".json"),
                  let data = read(name) else { return nil }
            return Waiting(fileName: String(name.dropFirst(Self.inbox.count)), data: data.count > MarginLink.maxBytes ? nil : data)
        }
    }

    /// Deletes a package CueDeck is done with, unless Margin has replaced it since it was read.
    func remove(_ w: Waiting) {
        let name = Self.inbox + w.fileName
        if let data = w.data, read(name) != data { return }
        SecItemDelete(item(name) as CFDictionary)
    }

    var hasStatus: Bool { read(Self.status) != nil }

    func write(status data: Data) {
        if SecItemUpdate(item(Self.status) as CFDictionary, [kSecValueData: data] as CFDictionary) == errSecItemNotFound {
            let new = item(Self.status).merging([kSecValueData: data, kSecAttrAccessible: kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly]) { $1 }
            SecItemAdd(new as CFDictionary, nil)
        }
    }
}
