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
    /// Test dates by deck id (Exam; removed ones have day ""), synced as `exams`.
    private(set) var exams: [String: Exam] = [:]
    private(set) var log = DayLog()
    private(set) var gistId: String?
    private(set) var lastSync: Date?
    private(set) var syncError: String?
    private(set) var syncing = false
    /// Connected, but the gist has no CueDeck file yet.
    private(set) var gistHasNoDecks = false
    private(set) var hasToken = false
    /// Decks made on this phone (and other iPhones, after a sync): `ios-` id → deck entry or tombstone.
    private(set) var phoneDecks: [String: [String: Any]] = [:]
    /// Edits of browser decks' cards, and their renames, not yet in the gist ("<deckId>/<cardId>"
    /// or "<deckId>/#title" → entry, see CardEdits).
    private(set) var pendingEdits: [String: [String: Any]] = [:]
    /// Practice records (stars, Learn mastery, best scores): sent and merged with each sync.
    var practiceStore: PracticeStore? {
        didSet { practiceStore?.onChange = { [weak self] in self?.changed() } }
    }
    /// A PDF handed to the app ("Open in CueDeck"), waiting for the import screen.
    var openedPDF: URL?
    /// The deck to show (Margin's "open in CueDeck"), waiting for the deck list.
    var openedDeck: String?
    /// Whether cards can link to their recording: checked when the app comes to the front.
    private(set) var marginInstalled = false
    /// A recording whose deck was asked for before it was here; it opens if the sync brings it.
    private var wantedRecording: String?
    /// Bumped once a minute so due counts move on their own.
    var tick = 0

    var newPerDay: Int { didSet { defaults.set(newPerDay, forKey: "newPerDay") } }
    var reviewsPerDay: Int { didSet { defaults.set(reviewsPerDay, forKey: "reviewsPerDay") } }
    var retention: Double { didSet { defaults.set(retention, forKey: "retention") } }

    private var undoStack: [(key: String, before: Review?, log: DayLog)] = []
    private var dirty = false
    /// Bumped on every change made on the phone, so a sync knows whether anything changed while it ran.
    private var changes = 0
    /// A sync was asked for while one was running: run another when it ends.
    private var syncAgain = false
    /// False when a file of ours is there but couldn't be read. Nothing is imported then: saving
    /// would replace decks this launch doesn't know about.
    private var filesRead = true
    private let defaults = UserDefaults.standard
    private let dir: URL

    var scheduler: Scheduler { Scheduler(retention: retention) }
    var limits: Limits {
        let now = nowMs()
        var per: [String: Int] = [:]
        for d in decks { if let ex = exam(d.id, now: now) { per[d.id] = newLimit(d, ex, now: now) } }
        return Limits(newPerDay: newPerDay, reviewsPerDay: reviewsPerDay, perDeckNew: per)
    }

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
    private var phoneURL: URL { dir.appendingPathComponent("phone-decks.json") }
    private var editsURL: URL { dir.appendingPathComponent("pending-edits.json") }

    private func load() {
        filesRead = [phoneURL, progressURL, docURL].allSatisfy { url in
            !FileManager.default.fileExists(atPath: url.path)
                || (try? JSONSerialization.jsonObject(with: Data(contentsOf: url))) is [String: Any]
        }
        if let d = try? Data(contentsOf: phoneURL), let o = try? JSONSerialization.jsonObject(with: d) as? [String: Any] {
            phoneDecks = o.compactMapValues { $0 as? [String: Any] }
        }
        if let d = try? Data(contentsOf: editsURL), let o = try? JSONSerialization.jsonObject(with: d) {
            pendingEdits = CardEdits.read(o)
        }
        if let d = try? Data(contentsOf: docURL), let doc = try? SyncDoc(data: d) { apply(doc) } else { apply(doc) }
        guard let d = try? Data(contentsOf: progressURL),
              let o = try? JSONSerialization.jsonObject(with: d) as? [String: Any] else { return }
        gistId = o["gistId"] as? String
        if let t = o["lastSync"] as? Double { lastSync = Date(timeIntervalSince1970: t) }
        dirty = (o["dirty"] as? Bool) ?? false
        if let r = o["reviews"] as? [String: Any] {
            for (k, v) in r { if let x = v as? [String: Any], let rv = Review(json: x) { reviews[k] = rv } }
        }
        if let l = o["log"] as? String, let log = try? JSONDecoder().decode(DayLog.self, from: Data(l.utf8)) { self.log = log }
        exams = Exam.merge(Exam.read(o["exams"]), exams, now: nowMs())
    }

    private func saveProgress() {
        var o: [String: Any] = ["reviews": reviews.mapValues { $0.json }, "dirty": dirty, "exams": exams.mapValues { $0.json }]
        if let gistId { o["gistId"] = gistId }
        if let lastSync { o["lastSync"] = lastSync.timeIntervalSince1970 }
        if let l = try? JSONEncoder().encode(log) { o["log"] = String(decoding: l, as: UTF8.self) }
        if let d = try? JSONSerialization.data(withJSONObject: o) { try? d.write(to: progressURL, options: .atomic) }
    }

    /// Whether the decks are on disk now.
    @discardableResult
    private func savePhoneDecks() -> Bool {
        guard let d = try? JSONSerialization.data(withJSONObject: phoneDecks) else { return false }
        return (try? d.write(to: phoneURL, options: .atomic)) != nil
    }

    private func savePendingEdits() {
        if let d = try? JSONSerialization.data(withJSONObject: pendingEdits) { try? d.write(to: editsURL, options: .atomic) }
    }

    private func apply(_ doc: SyncDoc) {
        self.doc = doc
        decks = PhoneDecks.visible(doc: doc, phone: phoneDecks, pending: pendingEdits)
        design = doc.design
        // Progress made on another device (or before a reinstall) comes back with the file.
        reviews = Merge.reviews(doc.reviews, reviews, now: nowMs())
        exams = Exam.merge(Exam.read(doc.raw["exams"]), exams, now: nowMs())
    }

    // MARK: Studying

    func deck(_ id: String) -> Deck? { decks.first { $0.id == id } }

    // MARK: Decks made on the phone

    /// Saves a deck made from a PDF; it syncs with the others when a token is set.
    @discardableResult
    func addPhoneDeck(title: String, cards: [DraftCard]) -> String {
        let id = PhoneDecks.newId()
        phoneDecks[id] = PhoneDecks.entry(id: id, title: title, cards: cards, updated: nowMs())
        savePhoneDecks()
        apply(doc)
        changed()
        Task { await sync() }
        return id
    }

    /// Deletes a deck made on an iPhone (browser decks can't be deleted here). Writes a tombstone
    /// so the deletion reaches the gist and other phones.
    func deletePhoneDeck(_ id: String) {
        guard PhoneDecks.isPhoneId(id) else { return }
        phoneDecks[id] = PhoneDecks.tombstone(id: id, updated: nowMs())
        savePhoneDecks()
        practiceStore?.remove(id)
        exams[id] = nil
        apply(doc)
        changed()
        Task { await sync() }
    }

    // MARK: Margin (docs/MARGIN.md)

    /// Takes in the decks Margin has sent; true if one changed. `synced`: a sync has just succeeded,
    /// or there is none to wait for. With a token and no sync, only decks that are new here come in
    /// (MarginLink.step), and none at all until the first sync: after a reinstall the gist has the
    /// person's edits, and a fresh copy would replace them. Never syncs itself: `sync()` calls it.
    @discardableResult
    private func takeFromMargin(synced: Bool) -> Bool {
        guard let share = MarginShare.shared, filesRead else { return false }
        let current = synced || !hasToken
        guard current || lastSync != nil else { return false }
        let now = nowMs()
        let studied = Set(reviews.filter { $0.value.state != .new }.map { String($0.key.prefix { $0 != "|" }) })
        let before = phoneDecks
        var done: [MarginShare.Waiting] = []
        var imported = false
        for w in share.waiting() {
            let p: MarginLink.Package
            do {
                p = try MarginLink.read(w.data ?? Data(), fileName: w.url.lastPathComponent, now: now)
            } catch MarginLink.ReadError.newerVersion {
                continue
            } catch {
                share.remove(w)
                continue
            }
            let id = MarginLink.deckId(p.recording)
            let moved = MarginLink.deck(p.recording, in: decks).map { $0.id != id } ?? false
            switch MarginLink.step(p, entry: phoneDecks[id], moved: moved, current: current, studied: studied, now: now) {
            case .wait: continue
            case .discard: break
            case .save(let entry): phoneDecks[id] = entry; imported = true
            }
            done.append(w)
        }
        guard !done.isEmpty else { return false }
        // Only a deck that is on disk may lose its package; otherwise all of it waits for next time.
        guard savePhoneDecks() else { phoneDecks = before; return false }
        done.forEach(share.remove)
        if imported { apply(doc); changed() }
        return imported
    }

    /// Tells Margin which of its cards are due and which keep slipping.
    func publishToMargin() {
        guard let share = MarginShare.shared, share.hasStatus || decks.contains(where: { MarginLink.recording(deckId: $0.id) != nil }) else { return }
        let app = Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String ?? ""
        if let data = MarginLink.status(decks: decks, reviews: reviews, exams: exams, app: app, now: nowMs()) { share.write(status: data) }
    }

    /// "dynnx-cuedeck://deck/<recording>": brings in what is waiting and shows that deck.
    func openMarginDeck(_ recording: String) {
        takeFromMargin(synced: false)
        wantedRecording = recording
        showWantedDeck()
        Task { await sync() }
    }

    private func showWantedDeck() {
        guard let r = wantedRecording, let deck = MarginLink.deck(r, in: decks) else { return }
        wantedRecording = nil
        openedDeck = deck.id
    }

    func checkForMargin() {
        marginInstalled = URL(string: "dynnx-margin://recording").map(UIApplication.shared.canOpenURL) ?? false
    }

    // MARK: Renaming decks

    /// Renames a deck; an empty name goes back to the source's title. A phone deck changes in
    /// place. A browser deck's new name goes to the gist under `edits` ("<deckId>/#title"), shows
    /// here straight away, and Chrome saves it into the set on its next sync.
    func renameDeck(_ id: String, to title: String) {
        let now = nowMs().rounded()  // whole ms, as the browsers write
        if PhoneDecks.isPhoneId(id) {
            guard let entry = phoneDecks[id], !PhoneDecks.deleted(entry) else { return }
            phoneDecks[id] = PhoneDecks.rename(entry, title: title, updated: now)
            savePhoneDecks()
        } else {
            guard let deck = doc.decks.first(where: { $0.id == id }) else { return }
            let key = CardEdits.titleKey(deck: id)
            let previous = [pendingEdits[key], CardEdits.read(doc.raw["edits"])[key]].compactMap { $0 }
            let stamp = CardEdits.renameStamp(now: now, deckUpdated: deck.updated, previous: previous)
            pendingEdits[key] = CardEdits.rename(title: title, updated: stamp)
            savePendingEdits()
        }
        changedCards()
    }

    // MARK: Editing cards

    /// The card as its owner wrote it: a phone deck's card, or a browser deck's card without the
    /// phone's edits. Edits of browser cards are compared with this.
    private func originalCard(deck: String, card: String) -> Card? {
        if PhoneDecks.isPhoneId(deck) {
            return phoneDecks[deck].flatMap(Deck.init(json:))?.cards.first { $0.id == card }
        }
        return doc.decks.first { $0.id == deck }?.cards.first { $0.id == card }
    }

    /// Saves a changed card. Phone decks are changed in place; for a browser deck the change goes
    /// to the gist under `edits`, and Chrome applies it on its next sync.
    func editCard(deck: String, card: String, front: String, back: String, hint: String, extra: String) {
        let now = nowMs().rounded()  // whole ms, as the browsers write
        if PhoneDecks.isPhoneId(deck) {
            guard let entry = phoneDecks[deck], !PhoneDecks.deleted(entry) else { return }
            phoneDecks[deck] = PhoneDecks.editCard(entry, card: card, front: front, back: back, hint: hint, extra: extra, updated: now)
            savePhoneDecks()
        } else {
            guard let original = originalCard(deck: deck, card: card) else { return }
            pendingEdits[CardEdits.key(deck: deck, card: card)] =
                CardEdits.edit(deck: deck, original: original, front: front, back: back, hint: hint, extra: extra, updated: now)
            savePendingEdits()
        }
        changedCards()
    }

    /// Deletes a card. Deleting the last card of a phone deck deletes the deck.
    func deleteCard(deck: String, card: String) {
        let now = nowMs().rounded()  // whole ms, as the browsers write
        if PhoneDecks.isPhoneId(deck) {
            guard let entry = phoneDecks[deck], !PhoneDecks.deleted(entry) else { return }
            let left = PhoneDecks.deleteCard(entry, card: card, updated: now)
            phoneDecks[deck] = PhoneDecks.cardCount(left) == 0 ? PhoneDecks.tombstone(id: deck, updated: PhoneDecks.updated(left)) : left
            savePhoneDecks()
        } else {
            pendingEdits[CardEdits.key(deck: deck, card: card)] = CardEdits.deletion(deck: deck, card: card, updated: now)
            savePendingEdits()
        }
        changedCards()
    }

    /// Whether this card is the last one in its deck.
    func isLastCard(deck: String) -> Bool { (self.deck(deck)?.cards.count ?? 0) <= 1 }

    private func changedCards() {
        apply(doc)
        changed()
        Task { await sync() }
    }

    /// Something on the phone changed that the gist doesn't have yet.
    private func changed() {
        dirty = true
        changes += 1
        saveProgress()
    }

    func plan(_ subset: [Deck]) -> StudyQueue.Plan {
        _ = tick
        let now = nowMs()
        // With a test date, cards scheduled past it come due the day before (Exam.dueForTest).
        var rs = reviews
        for d in subset { if let ex = exam(d.id, now: now) { rs = ex.dueForTest(rs, ids: d.studyCards.map(\.id), now: now) } }
        return StudyQueue.plan(decks: subset, reviews: rs, log: log, limits: limits, now: now)
    }

    // MARK: Test dates

    /// The deck's test date when it is today or later.
    func exam(_ deckId: String, now: Double = nowMs()) -> Exam? {
        guard let e = exams[deckId], e.isActive(now: now) else { return nil }
        return e
    }

    /// The deck's set test date, even if it has passed (nil when none).
    func examDate(_ deckId: String) -> Exam? { exams[deckId].flatMap { $0.day.isEmpty ? nil : $0 } }

    /// Today's new-card limit for a deck with a test date.
    func newLimit(_ deck: Deck, _ ex: Exam, now: Double) -> Int {
        let unseen = deck.studyCards.filter { (reviews[$0.id]?.state ?? .new) == .new }.count
        let seen = log.current(now).newSeen[deck.id] ?? 0
        return ex.newLimit(unseen: unseen, seenToday: seen, base: newPerDay, now: now)
    }

    func newPerDay(for deck: Deck) -> Int {
        let now = nowMs()
        return exam(deck.id, now: now).map { newLimit(deck, $0, now: now) } ?? newPerDay
    }

    /// Set a deck's test date (nil removes it). Syncs.
    func setExam(_ deckId: String, day: Date?) {
        let now = nowMs()
        exams[deckId] = Exam(day: day.map { Exam.dayString($0) } ?? "", updated: max(now, (exams[deckId]?.updated ?? 0) + 1))
        changed()
        Task { await sync() }
    }

    func counts(_ subset: [Deck]) -> Counts { plan(subset).counts }

    func answer(_ card: StudyCard, _ rating: Rating) {
        let now = nowMs()
        let before = reviews[card.id]
        undoStack.append((card.id, before, log))
        if undoStack.count > 50 { undoStack.removeFirst() }
        let after = scheduler.answer(before, rating, now: now)
        // With a test date, no card is put past the day before the test.
        reviews[card.id] = exam(card.deckId, now: now)?.clamp(after, now: now) ?? after
        log.record(card, before: before, now: now)
        changed()
    }

    var canUndo: Bool { !undoStack.isEmpty }

    /// Takes back the last answer; returns the card's key so it can be shown again.
    @discardableResult
    func undo() -> String? {
        guard let u = undoStack.popLast() else { return nil }
        // Newer than the answer it takes back (even after the clock was set back), so the undo
        // also wins over the synced copy.
        reviews[u.key] = Review.undone(u.before, current: reviews[u.key], now: nowMs())
        log = u.log
        changed()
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
        lastSync = nil // none with this token yet
        syncError = nil
        saveProgress()
        if hasToken { await sync() }
    }

    func disconnect() {
        Keychain.token = nil
        hasToken = false
        gistId = nil
        lastSync = nil
        syncError = nil
        gistHasNoDecks = false
        saveProgress()
    }

    func sync() async {
        guard !syncing else { syncAgain = true; return }
        let saved = Keychain.token
        if saved == nil { syncError = nil }
        // Testing: `-CueDeckNoSync YES` at launch keeps a simulator off the real gist.
        guard let token = saved, !defaults.bool(forKey: "CueDeckNoSync") else {
            takeFromMargin(synced: true)
            showWantedDeck()
            wantedRecording = nil
            publishToMargin()
            return
        }
        takeFromMargin(synced: false)
        syncing = true
        await syncOnce(token: token)
        syncing = false
        // The decks are up to date now: what waited for that comes in, and goes out with another sync.
        if syncError == nil, Keychain.token == token, takeFromMargin(synced: true) { syncAgain = true }
        showWantedDeck()
        if !syncAgain { wantedRecording = nil }
        publishToMargin()
        // A deck or card changed while that sync was out: send it now rather than at the next launch.
        if syncAgain {
            syncAgain = false
            await sync()
        }
    }

    private func syncOnce(token: String) async {
        do {
            let sentPhone = phoneDecks
            let sentEdits = pendingEdits
            let startChanges = changes
            let res = try await SyncEngine.sync(client: GistClient(token: token), gistId: gistId, local: reviews,
                                                phone: sentPhone, edits: sentEdits, exams: exams,
                                                practice: practiceStore?.records ?? [:], now: nowMs())
            gistId = res.gistId
            // Anything changed while the request was out (answers, decks, edits) is kept.
            phoneDecks = SyncReconcile.phone(result: res.phone, sent: sentPhone, current: phoneDecks)
            savePhoneDecks()
            if res.editsSent {
                pendingEdits = SyncReconcile.pendingEdits(sent: sentEdits, current: pendingEdits, editsSent: true)
                savePendingEdits()
            }
            if let doc = res.doc {
                reviews = SyncReconcile.reviews(result: res.reviews, current: reviews, now: nowMs())
                exams = Exam.merge(res.exams, exams, now: nowMs())
                practiceStore?.takeSynced(res.practice)
                apply(doc)
                gistHasNoDecks = false
                if let d = try? doc.data() { try? d.write(to: docURL, options: .atomic) }
            } else {
                gistHasNoDecks = true
                apply(doc)
            }
            dirty = changes != startChanges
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
