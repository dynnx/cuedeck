import Foundation
import CueDeckCore

/// Lessons the model wrote, kept per card (Lessons.key: the card id and a hash of its text, so an
/// edited card gets a new lesson) in Application Support/CueDeck/lessons.json, the newest 300.
/// On this iPhone only: lessons never sync and never change when a card is due. Offline lessons
/// aren't kept: they're made from the card in no time, and a lesson from the model replaces them
/// once Apple Intelligence is on.
@MainActor
final class LessonStore {
    static let shared = LessonStore()
    static let cap = 300

    struct Entry: Codable {
        var at: Double
        var lesson: Lesson
    }

    private var entries: [String: Entry] = [:]
    private var loaded = false
    private let url: URL

    init() {
        let dir = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
            .appendingPathComponent("CueDeck", isDirectory: true)
        try? FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        url = dir.appendingPathComponent("lessons.json")
    }

    private func load() {
        guard !loaded else { return }
        loaded = true
        if let d = try? Data(contentsOf: url), let e = try? JSONDecoder().decode([String: Entry].self, from: d) { entries = e }
    }

    func lesson(for card: Card) -> Lesson? {
        load()
        return entries[Lessons.key(card)]?.lesson
    }

    func has(_ card: Card) -> Bool { lesson(for: card) != nil }

    func save(_ lesson: Lesson, for card: Card) {
        guard !lesson.offline else { return }
        load()
        entries[Lessons.key(card)] = Entry(at: nowMs(), lesson: lesson)
        if entries.count > Self.cap {
            let keep = entries.sorted { $0.value.at > $1.value.at }.prefix(Self.cap)
            entries = Dictionary(uniqueKeysWithValues: keep.map { ($0.key, $0.value) })
        }
        if let d = try? JSONEncoder().encode(entries) { try? d.write(to: url, options: .atomic) }
    }

    func remove(_ card: Card) {
        load()
        guard entries.removeValue(forKey: Lessons.key(card)) != nil else { return }
        if let d = try? JSONEncoder().encode(entries) { try? d.write(to: url, options: .atomic) }
    }
}
