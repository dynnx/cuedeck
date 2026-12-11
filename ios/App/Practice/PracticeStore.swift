import Foundation
import Observation
import CueDeckCore

/// What practice keeps per deck: Learn mastery, starred items, best Match time and best Sprint
/// score (docs/PRACTICE.md). Kept in its own file and synced as `practice` (per deck the newer
/// record wins, best scores combined); practice never changes a card's reviews.
@MainActor @Observable
final class PracticeStore {
    private(set) var records: [String: PracticeRecord] = [:]
    private let url: URL
    /// Called after a change made on this phone (AppModel marks it for the next sync).
    var onChange: (() -> Void)?

    init() {
        let dir = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
            .appendingPathComponent("CueDeck", isDirectory: true)
        try? FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        url = dir.appendingPathComponent("practice.json")
        if let d = try? Data(contentsOf: url), let r = try? JSONDecoder().decode([String: PracticeRecord].self, from: d) {
            records = r
        }
    }

    func record(_ deckId: String) -> PracticeRecord { records[deckId] ?? PracticeRecord() }

    func update(_ deckId: String, _ change: (inout PracticeRecord) -> Void) {
        var r = record(deckId)
        change(&r)
        r.updated = nowMs()
        records[deckId] = r
        save()
        onChange?()
    }

    /// After a sync: the merged records, plus anything changed here while it ran (newer wins).
    func takeSynced(_ merged: [String: PracticeRecord]) {
        let next = PracticeRecord.merge(merged, records).merging(records.filter { $0.key == "all" }) { a, _ in a }
        guard next != records else { return }
        records = next
        save()
    }

    /// A deleted deck's practice goes with it.
    func remove(_ deckId: String) {
        guard records.removeValue(forKey: deckId) != nil else { return }
        save()
    }

    func isStarred(_ deckId: String, _ itemId: String) -> Bool { record(deckId).starred.contains(itemId) }

    func toggleStar(_ deckId: String, _ itemId: String) {
        update(deckId) { r in
            if let i = r.starred.firstIndex(of: itemId) { r.starred.remove(at: i) } else { r.starred.append(itemId) }
        }
    }

    /// Keeps a session's mastery for its items (an item back at 0 is dropped).
    func saveMastery(_ deckId: String, _ session: LearnSession) {
        update(deckId) { r in
            for it in session.items {
                let m = session.mastery[it.id] ?? 0
                r.learn[it.id] = m > 0 ? m : nil
            }
        }
    }

    private func save() {
        if let d = try? JSONEncoder().encode(records) { try? d.write(to: url, options: .atomic) }
    }
}
