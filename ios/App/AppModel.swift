import Foundation
import Observation
import SwiftUI
import CueDeckCore

func nowMs() -> Double { Date().timeIntervalSince1970 * 1000 }

/// Everything the app shows: decks from the last sync, this phone's progress, settings.
@MainActor @Observable
final class AppModel {
    private(set) var doc = SyncDoc.empty()
    private(set) var decks: [Deck] = []
    private(set) var design = Design()
    private(set) var reviews: [String: Review] = [:]
    private(set) var log = DayLog()
    private(set) var gistId: String?
    private(set) var lastSync: Date?
    private(set) var syncError: String?
    private(set) var syncing = false
    /// Connected, but the gist has no CueDeck file yet.
    private(set) var gistHasNoDecks = false
    private(set) var hasToken = false
    /// Bumped once a minute so due counts move on their own.
    var tick = 0

    var newPerDay: Int { didSet { defaults.set(newPerDay, forKey: "newPerDay") } }
    var reviewsPerDay: Int { didSet { defaults.set(reviewsPerDay, forKey: "reviewsPerDay") } }
    var retention: Double { didSet { defaults.set(retention, forKey: "retention") } }

    private var undoStack: [(key: String, before: Review?, log: DayLog)] = []
    private var dirty = false
    private let defaults = UserDefaults.standard
    private let dir: URL

    var scheduler: Scheduler { Scheduler(retention: retention) }
    var limits: Limits { Limits(newPerDay: newPerDay, reviewsPerDay: reviewsPerDay) }

    init() {
        newPerDay = defaults.object(forKey: "newPerDay") as? Int ?? 20
        reviewsPerDay = defaults.object(forKey: "reviewsPerDay") as? Int ?? 200
        retention = defaults.object(forKey: "retention") as? Double ?? 0.9
        dir = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0].appendingPathComponent("CueDeck", isDirectory: true)
        try? FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        hasToken = Keychain.token != nil
        load()
    }

    // MARK: Files

    private var docURL: URL { dir.appendingPathComponent("sync.json") }
    private var progressURL: URL { dir.appendingPathComponent("progress.json") }

    private func load() {
        if let d = try? Data(contentsOf: docURL), let doc = try? SyncDoc(data: d) { apply(doc) }
        guard let d = try? Data(contentsOf: progressURL),
              let o = try? JSONSerialization.jsonObject(with: d) as? [String: Any] else { return }
        gistId = o["gistId"] as? String
        if let t = o["lastSync"] as? Double { lastSync = Date(timeIntervalSince1970: t) }
        dirty = (o["dirty"] as? Bool) ?? false
        if let r = o["reviews"] as? [String: Any] {
            for (k, v) in r { if let x = v as? [String: Any], let rv = Review(json: x) { reviews[k] = rv } }
        }
        if let l = o["log"] as? String, let log = try? JSONDecoder().decode(DayLog.self, from: Data(l.utf8)) { self.log = log }
    }

    private func saveProgress() {
        var o: [String: Any] = ["reviews": reviews.mapValues { $0.json }, "dirty": dirty]
        if let gistId { o["gistId"] = gistId }
        if let lastSync { o["lastSync"] = lastSync.timeIntervalSince1970 }
        if let l = try? JSONEncoder().encode(log) { o["log"] = String(decoding: l, as: UTF8.self) }
        if let d = try? JSONSerialization.data(withJSONObject: o) { try? d.write(to: progressURL, options: .atomic) }
    }

    private func apply(_ doc: SyncDoc) {
        self.doc = doc
        decks = doc.decks
        design = doc.design
        // Progress made on another device (or before a reinstall) comes back with the file.
        reviews = Merge.reviews(doc.reviews, reviews)
    }

    // MARK: Studying

    func deck(_ id: String) -> Deck? { decks.first { $0.id == id } }

    func plan(_ subset: [Deck]) -> StudyQueue.Plan {
        _ = tick
        return StudyQueue.plan(decks: subset, reviews: reviews, log: log, limits: limits, now: nowMs())
    }

    func counts(_ subset: [Deck]) -> Counts { plan(subset).counts }

    func answer(_ card: StudyCard, _ rating: Rating) {
        let now = nowMs()
        let before = reviews[card.id]
        undoStack.append((card.id, before, log))
        if undoStack.count > 50 { undoStack.removeFirst() }
        reviews[card.id] = scheduler.answer(before, rating, now: now)
        log.record(card, before: before, now: now)
        dirty = true
        saveProgress()
    }

    var canUndo: Bool { !undoStack.isEmpty }

    /// Takes back the last answer; returns the card's key so it can be shown again.
    @discardableResult
    func undo() -> String? {
        guard let u = undoStack.popLast() else { return nil }
        // Keep the newer time so the undo also wins over the synced copy.
        if var b = u.before { b.updated = nowMs(); reviews[u.key] = b } else {
            var fresh = Review(); fresh.updated = nowMs(); reviews[u.key] = fresh
        }
        log = u.log
        dirty = true
        saveProgress()
        return u.key
    }

    func review(for card: StudyCard) -> Review? { reviews[card.id] }

    /// When the next learning card in these decks comes due, if any is waiting today.
    func nextDue(_ subset: [Deck]) -> Date? {
        let ids = Set(subset.flatMap { $0.studyCards.map(\.id) })
        let soon = reviews.filter { ids.contains($0.key) && $0.value.state != .new }.map(\.value.due).filter { $0 > nowMs() }.min()
        return soon.map { Date(timeIntervalSince1970: $0 / 1000) }
    }

    // MARK: Sync

    func setToken(_ token: String) async {
        let t = token.trimmingCharacters(in: .whitespacesAndNewlines)
        Keychain.token = t.isEmpty ? nil : t
        hasToken = !t.isEmpty
        gistId = nil
        syncError = nil
        if hasToken { await sync() }
    }

    func disconnect() {
        Keychain.token = nil
        hasToken = false
        gistId = nil
        syncError = nil
        gistHasNoDecks = false
        saveProgress()
    }

    func sync() async {
        guard !syncing else { return }
        guard let token = Keychain.token else { syncError = nil; return }
        syncing = true
        defer { syncing = false }
        do {
            let res = try await SyncEngine.sync(client: GistClient(token: token), gistId: gistId, local: reviews, now: nowMs())
            gistId = res.gistId
            if let doc = res.doc {
                apply(doc)
                reviews = res.reviews
                gistHasNoDecks = false
                if let d = try? doc.data() { try? d.write(to: docURL, options: .atomic) }
            } else {
                gistHasNoDecks = true
            }
            dirty = false
            lastSync = Date()
            syncError = nil
        } catch {
            syncError = error.localizedDescription
        }
        saveProgress()
    }

    /// After studying: send progress if there is any to send.
    func syncIfDirty() async { if dirty { await sync() } }
}
