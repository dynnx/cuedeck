import Foundation

// The link with Margin, the app that records lectures and makes cards from them (docs/MARGIN.md).
//
// Margin leaves one JSON file per recording in a folder both apps can open. CueDeck turns it into a
// phone deck, `ios-margin-<recording>`, and writes back which cards are due and which keep slipping.
// This file is the pure part: checking a package, merging it into the deck, the status, the URLs.
//
// Two rules protect the decks that are already here. Only ids that start with `ios-margin-` are ever
// written, and what the person did in CueDeck (edits, deleted cards, a name, reviews) always stays.

public enum MarginLink {
    public static let channel = "Margin"
    public static let kind = "recording"
    static let prefix = PhoneDecks.prefix + "margin-"
    /// Chrome's "Move to library" puts this before a phone deck's id (MOVED_PREFIX in phone-decks.js).
    static let movedPrefix = "mv-"

    /// The newest package this version reads.
    static let version = 1
    public static let maxBytes = 1 << 20
    static let maxCards = 300
    static let maxText = 4000, maxContext = 600, maxWrong = 6, maxWrongText = 500
    /// 100 hours: past any recording, and small enough to turn into an Int.
    static let maxTime = 360_000.0
    /// Margin doesn't read a bigger status.
    static let maxStatusBytes = 2_000_000

    // MARK: Package

    /// A checked package, still plain text.
    public struct Package: Equatable, Sendable {
        public struct Card: Equatable, Sendable {
            public let key, front, back, extra, context: String
            public let t: Double?
            public let wrong: [String]
        }
        public let recording, title: String
        public let sent: Double
        public let cards: [Card]
        public let exam: HeardExam?
    }

    /// A test date heard in the recording: only offered, never set without a tap.
    public struct HeardExam: Hashable, Sendable {
        public let day, said: String
        public let t: Double?

        public init?(json v: Any?) {
            guard let o = v as? [String: Any], let day = o["day"] as? String, MarginLink.isRealDay(day) else { return nil }
            self.day = day
            said = MarginLink.cut(o["said"], maxContext)
            t = MarginLink.time(o["t"])
        }

        var json: [String: Any] { ["day": day, "said": said, "t": t ?? NSNull()] as [String: Any] }
    }

    public enum ReadError: Error { case invalid, newerVersion }

    /// Reads a package file. `invalid`: delete it. `newerVersion`: leave it for a newer CueDeck.
    /// A `sent` from a clock far ahead counts as `now` (`Stamp`); otherwise every later package would
    /// look older than this one.
    public static func read(_ data: Data, fileName: String, now: Double) throws -> Package {
        guard data.count <= maxBytes, let o = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any],
              o["format"] as? String == "margin-deck", let v = number(o["version"]), v >= 1 else { throw ReadError.invalid }
        guard v <= Double(version) else { throw ReadError.newerVersion }
        guard let recording = o["recording"] as? String, isUUID(recording), fileName == recording + ".json" else { throw ReadError.invalid }

        var seen = Set<String>()
        var cards: [Package.Card] = []
        for item in o["cards"] as? [Any] ?? [] where cards.count < maxCards {
            guard let c = item as? [String: Any], let card = card(c), seen.insert(card.key).inserted else { continue }
            cards.append(card)
        }
        guard !cards.isEmpty else { throw ReadError.invalid }
        let title = CardEdits.cleanTitle(o["title"] as? String ?? "")
        return Package(recording: recording, title: title.isEmpty ? "Recording" : title,
                       sent: Stamp.seen(max(number(o["sent"]) ?? 0, 0), now: now), cards: cards, exam: HeardExam(json: o["exam"]))
    }

    private static func card(_ o: [String: Any]) -> Package.Card? {
        guard let key = o["key"] as? String, isKey(key) else { return nil }
        let front = cut(o["front"], maxText), back = cut(o["back"], maxText)
        guard !front.isEmpty, !back.isEmpty else { return nil }
        let wrong = (o["wrong"] as? [Any] ?? []).lazy.map { cut($0, maxWrongText) }.filter { !$0.isEmpty }.prefix(maxWrong)
        return Package.Card(key: key, front: front, back: back, extra: cut(o["extra"], maxText), context: cut(o["context"], maxContext),
                            t: time(o["t"]), wrong: Array(wrong))
    }

    /// Trimmed text of at most `n` characters; "" for anything that isn't text.
    static func cut(_ v: Any?, _ n: Int) -> String {
        let s = (v as? String ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        return String(s.prefix(n)).trimmingCharacters(in: .whitespacesAndNewlines)
    }

    /// A finite JSON number (J.num would also take "12").
    static func number(_ v: Any?) -> Double? { v is String ? nil : J.num(v).flatMap { $0.isFinite ? $0 : nil } }

    /// Seconds into a recording, or nil when it can't be one.
    static func time(_ v: Any?) -> Double? { number(v).flatMap { (0...maxTime).contains($0) ? $0 : nil } }

    /// A lowercase UUID and nothing else (a regex's `$` would let a final newline through).
    static func isUUID(_ s: String) -> Bool {
        let u = Array(s.utf8)
        guard u.count == 36 else { return false }
        return u.enumerated().allSatisfy { i, c in
            [8, 13, 18, 23].contains(i) ? c == 0x2D : (0x30...0x39).contains(c) || (0x61...0x66).contains(c)
        }
    }

    /// "f-<uuid>" (a flashcard) or "q-<uuid>" (a quiz question).
    static func isKey(_ s: String) -> Bool { (s.hasPrefix("f-") || s.hasPrefix("q-")) && isUUID(String(s.dropFirst(2))) }

    /// "YYYY-MM-DD" that is in the calendar: written back, it is the same text (not "2026-02-30").
    static func isRealDay(_ day: String) -> Bool {
        let cal = Calendar(identifier: .gregorian)
        guard let ms = Exam.midnight(day, calendar: cal) else { return false }
        return Exam.dayString(Date(timeIntervalSince1970: ms / 1000), calendar: cal) == day
    }

    /// Plain text as card HTML. Quotes stay as they are: the card editor shows this text as it is.
    public static func html(_ plain: String) -> String {
        var out = ""
        for c in plain.replacingOccurrences(of: "\r\n", with: "\n", options: .literal).unicodeScalars {
            switch c {
            case "&": out += "&amp;"
            case "<": out += "&lt;"
            case ">": out += "&gt;"
            default: out.unicodeScalars.append(c)
            }
        }
        // "{{c1::" would be a gap to fill, even on a basic card (Practice.items).
        return out.replacingOccurrences(of: "{{c", with: "{ {c", options: .literal)
            .replacingOccurrences(of: "\n", with: "<br>", options: .literal)
    }

    // MARK: Ids and links

    public static func deckId(_ recording: String) -> String { prefix + recording }

    /// The recording a deck was made from, also once Chrome moved it to its library.
    public static func recording(deckId: String) -> String? {
        let id = deckId.hasPrefix(movedPrefix) ? String(deckId.dropFirst(movedPrefix.count)) : deckId
        guard id.hasPrefix(prefix) else { return nil }
        let r = String(id.dropFirst(prefix.count))
        return isUUID(r) ? r : nil
    }

    /// The deck to open for a recording: the phone's own, else the one Chrome moved to its library.
    public static func deck(_ recording: String, in decks: [Deck]) -> Deck? {
        decks.first { $0.id == deckId(recording) } ?? decks.first { $0.id == movedPrefix + deckId(recording) }
    }

    /// Opens the recording in Margin; with `t` it plays from that second.
    public static func recordingURL(deckId: String, t: Double?) -> URL? {
        guard let r = recording(deckId: deckId) else { return nil }
        return URL(string: "dynnx-margin://recording/\(r)" + (time(t).map { "?t=\(Int($0))" } ?? ""))
    }

    /// Exactly what `recordingURL` makes. A card page may open nothing else of that scheme.
    public static func isRecordingURL(_ url: URL) -> Bool {
        let parts = url.absoluteString.components(separatedBy: "dynnx-margin://recording/")
        guard parts.count == 2, parts[0].isEmpty else { return false }
        let rest = parts[1].components(separatedBy: "?t=")
        guard isUUID(rest[0]) else { return false }
        if rest.count == 1 { return true }
        return rest.count == 2 && (1...6).contains(rest[1].utf8.count) && rest[1].utf8.allSatisfy { (0x30...0x39).contains($0) }
    }

    /// The recording in "dynnx-cuedeck://deck/<recording>".
    public static func deckLink(_ url: URL) -> String? {
        guard url.scheme?.lowercased() == "dynnx-cuedeck", url.host() == "deck" else { return nil }
        let r = String(url.path().dropFirst())
        return isUUID(r) ? r : nil
    }

    // MARK: Import

    /// What to do with a waiting package.
    public enum Step {
        /// Leave the file: the decks on this phone may be out of date.
        case wait
        /// Nothing to change: delete the file.
        case discard
        /// Save this deck entry, then delete the file.
        case save([String: Any])
    }

    /// `entry` is this phone's deck or tombstone. `moved`: Chrome has the deck in its library; a second
    /// one would share its card ids. `current`: there is no token, or a sync has just succeeded.
    /// Without that, only a deck that is new here may come in: another device may have changed, moved
    /// or deleted the one this phone knows.
    public static func step(_ p: Package, entry: [String: Any]?, moved: Bool, current: Bool, studied: Set<String>, now: Double) -> Step {
        if (entry != nil || moved) && !current { return .wait }
        if moved { return .discard }
        if let e = entry {
            let last = PhoneDecks.deleted(e) ? Stamp.seen(PhoneDecks.updated(e), now: now) : sent(e)
            if p.sent <= last { return .discard }
        }
        return .save(merge(p, into: entry, studied: studied, now: now))
    }

    /// When the package a deck was last made from was sent; 0 when it wasn't made from one.
    public static func sent(_ entry: [String: Any]) -> Double { J.num((entry["margin"] as? [String: Any])?["sent"]) ?? 0 }

    /// The deck entry with the package in it. `studied` are the ids of cards with progress. A
    /// tombstone counts as no deck. Every key of the entry this version doesn't know is kept.
    public static func merge(_ p: Package, into entry: [String: Any]?, studied: Set<String>, now: Double) -> [String: Any] {
        let id = deckId(p.recording)
        let old = entry.flatMap { PhoneDecks.deleted($0) ? nil : $0 } ?? [:]
        var margin = old["margin"] as? [String: Any] ?? [:]
        let oldBase = margin["base"] as? [String: Any] ?? [:]
        let oldCards = cardList(old["cards"])
        let here = Dictionary(oldCards.map { (J.str($0["id"]), $0) }, uniquingKeysWith: { a, _ in a })

        var cards: [[String: Any]] = []
        var base: [String: Any] = [:]
        var handled = Set<String>()
        for c in p.cards {
            let cardId = "\(id)-\(c.key)"
            handled.insert(cardId)
            let fresh = newCard(c, id: cardId)
            guard var card = here[cardId] else {
                // It was here and is gone: the person deleted it.
                if let known = oldBase[c.key] { base[c.key] = known } else { cards.append(fresh); base[c.key] = hash(fresh) }
                continue
            }
            let edited = isEdited(card, base: oldBase[c.key], fresh: fresh)
            for k in ["t", "context", "wrong"] + (edited ? [] : CardEdits.fields) { card[k] = fresh[k] }
            cards.append(card)
            // An edited card without a base gets one, so that deleting it later is noticed too.
            base[c.key] = edited ? oldBase[c.key] ?? hash(fresh) : hash(fresh)
        }
        // Cards Margin no longer has stay, after the others, once they were studied or edited.
        for card in oldCards where !handled.contains(J.str(card["id"])) {
            let cardId = J.str(card["id"])
            let key = cardId.hasPrefix(id + "-") ? String(cardId.dropFirst(id.count + 1)) : ""
            guard studied.contains(cardId) || isEdited(card, base: oldBase[key], fresh: nil) else { continue }
            cards.append(card)
            if let known = oldBase[key] { base[key] = known }
        }

        margin["v"] = version
        margin["sent"] = p.sent
        margin["base"] = base
        margin["exam"] = p.exam?.json

        var source = old["source"] as? [String: Any] ?? ["url": "", "videoId": ""]
        let title = J.str(old["title"])
        let named = !title.isEmpty && title != J.str(source["title"])
        source["title"] = p.title
        source["channel"] = channel
        source["kind"] = kind

        var out = old
        out["id"] = id
        if !named { out["title"] = p.title; out["deck"] = "CueDeck::" + p.title }
        out["origin"] = PhoneDecks.origin
        out["source"] = source
        out["updated"] = max(now.rounded(), (entry.map(PhoneDecks.updated) ?? 0) + 1)
        out["cards"] = cards
        out["margin"] = margin
        return out
    }

    private static func newCard(_ c: Package.Card, id: String) -> [String: Any] {
        ["id": id, "type": CardType.basic.rawValue, "front": html(c.front), "back": html(c.back), "hint": "", "extra": html(c.extra),
         "context": c.context, "t": c.t ?? NSNull(), "tags": [String](), "wrong": c.wrong.map(html)] as [String: Any]
    }

    /// An entry's cards. Deck(json:) also reads a map of cards, so one isn't taken for an empty deck.
    private static func cardList(_ v: Any?) -> [[String: Any]] {
        if let map = v as? [String: Any] { return map.keys.sorted().compactMap { map[$0] as? [String: Any] } }
        return (v as? [Any] ?? []).compactMap { $0 as? [String: Any] }
    }

    /// Whether the person changed a card's text since Margin wrote it. Without a base to tell, only a
    /// card that says the same as Margin's counts as unchanged.
    private static func isEdited(_ card: [String: Any], base: Any?, fresh: [String: Any]?) -> Bool {
        let now = Double(hash(card))
        if let b = J.num(base) { return now != b }
        return fresh.map { now != Double(hash($0)) } ?? true
    }

    static func hash(_ card: [String: Any]) -> UInt32 {
        Practice.hash32(CardEdits.fields.map { J.str(card[$0]) }.joined(separator: "\u{1F}"))
    }

    // MARK: Status

    /// What Margin shows about its recordings' decks. Deleted decks aren't in it.
    public static func status(decks: [Deck], reviews: [String: Review], exams: [String: Exam], app: String, now: Double) -> Data? {
        var found: [(recording: String, deck: Deck)] = []
        var seen = Set<String>()
        for d in decks {
            guard let r = recording(deckId: d.id), seen.insert(r).inserted, let shown = deck(r, in: decks) else { continue }
            found.append((r, shown))
        }
        found.sort { $0.deck.updated > $1.deck.updated }
        // Margin refuses a file that is too big: the decks changed longest ago go first.
        while true {
            let list = Dictionary(uniqueKeysWithValues: found.map { ($0.recording, deckStatus($0.deck, $0.recording, reviews: reviews, exams: exams, now: now)) })
            let data = try? JSONSerialization.data(withJSONObject: ["format": "cuedeck-status", "version": version, "app": app,
                                                                    "written": now.rounded(), "decks": list] as [String: Any], options: [.sortedKeys])
            guard let data, data.count > maxStatusBytes, found.count > 1 else { return data }
            found.removeLast(max(found.count / 10, 1))
        }
    }

    private static func deckStatus(_ deck: Deck, _ recording: String, reviews: [String: Review], exams: [String: Exam], now: Double) -> [String: Any] {
        let exam = exams[deck.id].flatMap { $0.isActive(now: now) ? $0 : nil }
        // The card's first side: Margin's cards have only that one.
        let sides = Dictionary(deck.cards.map { ($0.id, ReviewKey.make($0.id, $0.ords.first ?? 0)) }, uniquingKeysWith: { a, _ in a })
        let due = exam?.dueForTest(reviews, ids: Array(sides.values), now: now) ?? reviews
        var cards: [String: Any] = [:]
        let start = deckId(recording) + "-"
        for (id, side) in sides where id.hasPrefix(start) {
            let r = due[side] ?? Review()
            let key = String(id.dropFirst(start.count))
            guard isKey(key) else { continue } // a card added in Chrome
            let weak = r.lapses > 0 && (r.state == .relearning || r.s < 21)
            cards[key] = ["state": r.state.rawValue, "due": r.state == .new ? 0 : r.due.rounded(), "lapses": r.lapses, "weak": weak] as [String: Any]
        }
        return ["state": deck.id.hasPrefix(movedPrefix) ? "moved" : "live", "title": deck.displayName, "exam": exam?.day ?? "", "cards": cards]
    }
}
