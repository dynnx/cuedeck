import Foundation

// The decks a browser put in cuedeck-sync.json (docs/SYNC.md), read leniently: a missing or
// odd field never drops a deck or a card.

public enum CardType: String, Sendable {
    case basic, reversed, cloze
}

public struct Card: Identifiable, Hashable, Sendable {
    public let id: String
    public let type: CardType
    public let front: String
    public let back: String
    public let hint: String
    public let extra: String
    public let context: String
    public let t: Double?
    public let tags: [String]
    public let diagram: String
    public let image: String?
    /// The picture goes with the question (`imageSide: "front"`): it's needed to answer.
    public let imageFront: Bool
    /// The PDF page the card comes from (decks made on the iPhone), else nil.
    public let page: Int?
    /// Wrong answers for quiz games (the other choices of a multiple-choice question on a scanned
    /// assignment), under `wrong`: phone decks, and browser decks moved there from the phone (Chrome's
    /// Move to library keeps them). Empty when there are none.
    public let wrong: [String]

    public init(id: String, type: CardType, front: String, back: String = "", hint: String = "", extra: String = "",
                context: String = "", t: Double? = nil, tags: [String] = [], diagram: String = "", image: String? = nil,
                page: Int? = nil, wrong: [String] = [], imageFront: Bool = false) {
        self.id = id; self.type = type; self.front = front; self.back = back; self.hint = hint; self.extra = extra
        self.context = context; self.t = t; self.tags = tags; self.diagram = diagram; self.image = image; self.page = page
        self.wrong = wrong; self.imageFront = imageFront && image != nil
    }

    /// The cards this note makes, as in Anki: basic 1, both ways 2, cloze one per deletion number.
    public var ords: [Int] {
        switch type {
        case .basic: return [0]
        case .reversed: return [0, 1]
        case .cloze:
            let nums = Cloze.numbers(in: front)
            return nums.isEmpty ? [0] : nums.map { $0 - 1 }
        }
    }
}

public struct Source: Hashable, Sendable {
    public let title: String
    public let url: String
    public let videoId: String
    public let channel: String
    /// "pdf" for decks made from a PDF on the iPhone, "recording" for Margin's (MarginLink); "" for
    /// videos and web pages.
    public let kind: String

    public init(title: String, url: String, videoId: String, channel: String, kind: String = "") {
        self.title = title; self.url = url; self.videoId = videoId; self.channel = channel; self.kind = kind
    }
}

public struct Deck: Identifiable, Hashable, Sendable {
    public let id: String
    public let title: String
    public let deckName: String
    public let source: Source
    public let updated: Double
    public let cards: [Card]
    /// "iphone" for decks made on the phone (id prefix `ios-`); "" for decks from a browser.
    public let origin: String
    /// A test date heard in the recording a Margin deck comes from (`margin.exam`): an offer only.
    public let heard: MarginLink.HeardExam?

    public init(id: String, title: String, deckName: String, source: Source, updated: Double, cards: [Card], origin: String = "",
                heard: MarginLink.HeardExam? = nil) {
        self.id = id; self.title = title; self.deckName = deckName; self.source = source; self.updated = updated
        self.cards = cards; self.origin = origin; self.heard = heard
    }

    /// Made on this or another iPhone: the phone owns it and may delete it.
    public var isPhoneDeck: Bool { PhoneDecks.isPhoneId(id) }

    /// The last part of the Anki deck name ("CueDeck::Biology::Cells" → "Cells"), else the title.
    public var displayName: String {
        let t = title.trimmingCharacters(in: .whitespacesAndNewlines)
        if !t.isEmpty { return t }
        return deckName.components(separatedBy: "::").last ?? "Deck"
    }

    /// Decks as the list shows them: newest first, decks without cards after the rest.
    public static func listOrder(_ decks: [Deck]) -> [Deck] {
        decks.sorted { a, b in
            if a.cards.isEmpty != b.cards.isEmpty { return !a.cards.isEmpty }
            return a.updated > b.updated
        }
    }

    public var studyCards: [StudyCard] {
        cards.flatMap { c in c.ords.map { StudyCard(card: c, ord: $0, deckId: id) } }
    }
}

/// One thing to study: a note's card number `ord`.
public struct StudyCard: Identifiable, Hashable, Sendable {
    public let card: Card
    public let ord: Int
    public let deckId: String
    public var id: String { ReviewKey.make(card.id, ord) }
}

public enum ReviewKey {
    public static func make(_ cardId: String, _ ord: Int) -> String { "\(cardId)|\(ord)" }
}

public struct Design: Hashable, Sendable {
    public var accent: String = "#0a84ff"
    public var fontSize: String = "medium"
    public var align: String = "center"
    public var context: Bool = true
    public var showTags: Bool = true
    public var showDeck: Bool = true
    public var hintButton: Bool = true
    public init() {}
}

// MARK: - Reading the JSON

enum J {
    /// JSON true/false (a decoded 1 or 0 also passes `is Bool`, so check the CF type).
    static func isBool(_ v: Any?) -> Bool {
        guard let n = v as? NSNumber else { return false }
        return CFGetTypeID(n) == CFBooleanGetTypeID()
    }
    static func str(_ v: Any?) -> String {
        if let s = v as? String { return s }
        if let n = v as? NSNumber, !isBool(v) { return n.stringValue }
        return ""
    }
    static func num(_ v: Any?) -> Double? {
        if isBool(v) { return nil }
        if let n = v as? NSNumber { return n.doubleValue }
        if let s = v as? String { return Double(s) }
        return nil
    }
    static func bool(_ v: Any?, _ fallback: Bool) -> Bool { isBool(v) ? (v as! NSNumber).boolValue : fallback }
}

public extension Card {
    init?(json o: [String: Any]) {
        let id = J.str(o["id"])
        guard !id.isEmpty else { return nil }
        let type = CardType(rawValue: J.str(o["type"])) ?? .basic
        let front = J.str(o["front"])
        let back = J.str(o["back"])
        if front.isEmpty && back.isEmpty { return nil }
        let image = J.str(o["image"])
        self.init(id: id, type: type, front: front, back: back, hint: J.str(o["hint"]), extra: J.str(o["extra"]),
                  context: J.str(o["context"]), t: J.num(o["t"]), tags: (o["tags"] as? [Any])?.map(J.str).filter { !$0.isEmpty } ?? [],
                  diagram: J.str(o["diagram"]), image: image.hasPrefix("data:image/") ? image : nil,
                  page: J.num(o["page"]).map { Int($0) }.flatMap { $0 > 0 ? $0 : nil },
                  wrong: (o["wrong"] as? [Any])?.map(J.str).filter { !$0.isEmpty } ?? [],
                  imageFront: J.str(o["imageSide"]) == "front")
    }
}

public extension Deck {
    init?(json o: [String: Any]) {
        guard !J.bool(o["deleted"], false) else { return nil }
        let id = J.str(o["id"])
        guard !id.isEmpty else { return nil }
        let src = o["source"] as? [String: Any] ?? [:]
        var cards: [Card] = []
        if let list = o["cards"] as? [Any] {
            cards = list.compactMap { ($0 as? [String: Any]).flatMap(Card.init(json:)) }
        } else if let map = o["cards"] as? [String: Any] {
            cards = map.values.compactMap { ($0 as? [String: Any]).flatMap(Card.init(json:)) }
        }
        self.init(id: id, title: J.str(o["title"]).isEmpty ? J.str(src["title"]) : J.str(o["title"]),
                  deckName: J.str(o["deck"]),
                  source: Source(title: J.str(src["title"]), url: J.str(src["url"]), videoId: J.str(src["videoId"]),
                                 channel: J.str(src["channel"]), kind: J.str(src["kind"])),
                  updated: J.num(o["updated"]) ?? 0, cards: cards, origin: J.str(o["origin"]),
                  heard: MarginLink.recording(deckId: id) == nil ? nil : MarginLink.HeardExam(json: (o["margin"] as? [String: Any])?["exam"]))
    }
}

public extension Design {
    init(json o: [String: Any]?) {
        self.init()
        guard let o else { return }
        let a = J.str(o["accent"])
        if a.range(of: #"^#[0-9a-fA-F]{6}$"#, options: .regularExpression) != nil { accent = a }
        if ["small", "medium", "large"].contains(J.str(o["fontSize"])) { fontSize = J.str(o["fontSize"]) }
        if ["center", "left"].contains(J.str(o["align"])) { align = J.str(o["align"]) }
        context = J.bool(o["context"], true)
        showTags = J.bool(o["showTags"], true)
        showDeck = J.bool(o["showDeck"], true)
        hintButton = J.bool(o["hintButton"], true)
    }
}

/// The whole sync file as the app last saw it. Kept as raw JSON so a write carries every field
/// a browser put there, even ones this app doesn't know.
public struct SyncDoc: @unchecked Sendable {
    public var raw: [String: Any]

    public init(raw: [String: Any]) { self.raw = raw }

    public static func empty() -> SyncDoc {
        SyncDoc(raw: ["format": "cuedeck-sync", "version": 1, "updated": 0, "decks": [String: Any](), "reviews": [String: Any]()])
    }

    public init(data: Data) throws {
        guard let o = try JSONSerialization.jsonObject(with: data) as? [String: Any] else { throw SyncError.badFile }
        guard (o["format"] as? String) == "cuedeck-sync" else { throw SyncError.badFile }
        raw = o
    }

    public func data() throws -> Data {
        try JSONSerialization.data(withJSONObject: raw, options: [.sortedKeys])
    }

    /// The file's decks (not deleted), emptied ones (`cards: []`) included, in list order.
    public var decks: [Deck] {
        let d = raw["decks"] as? [String: Any] ?? [:]
        return Deck.listOrder(d.values.compactMap { ($0 as? [String: Any]).flatMap(Deck.init(json:)) })
    }

    public var design: Design { Design(json: raw["design"] as? [String: Any]) }

    public var reviews: [String: Review] {
        get {
            let r = raw["reviews"] as? [String: Any] ?? [:]
            var out: [String: Review] = [:]
            for (k, v) in r { if let o = v as? [String: Any], let rv = Review(json: o) { out[k] = rv } }
            return out
        }
        set { raw["reviews"] = newValue.mapValues { $0.json } }
    }

    public var updated: Double { J.num(raw["updated"]) ?? 0 }
}

public enum SyncError: LocalizedError, Equatable {
    case badFile, noToken, badToken, noGistAccess, rateLimited(String), http(Int, String), offline

    public var errorDescription: String? {
        switch self {
        case .badFile: return "The sync file in your gist isn't a CueDeck file."
        case .noToken: return "Add a GitHub token in Settings to sync."
        case .badToken: return "GitHub didn't accept the token. It may have expired: make a new one."
        case .noGistAccess: return "The token can't use gists. Give it Account permissions → Gists: Read and write."
        case .rateLimited(let when): return "GitHub's rate limit was reached. Try again \(when)."
        case .http(let code, let msg): return msg.isEmpty ? "GitHub answered \(code)." : "GitHub answered \(code): \(msg)"
        case .offline: return "Can't reach GitHub. Check the connection."
        }
    }
}
