import Foundation

// Decks made on the iPhone (docs/SYNC.md, "Decks made on the iPhone"). They live in the sync
// file's `decks` beside the browsers' decks, under ids that start with `ios-`, and the phone owns
// them: per id the newer `updated` wins, a tie goes to the tombstone, like the browsers' rule.
// Browsers carry them through untouched (mergeDocs keeps decks that exist only on the remote).

/// One card the phone made, before it is saved.
public struct DraftCard: Identifiable, Hashable, Sendable {
    public var id = UUID()
    public var type: CardType
    public var front: String
    public var back: String
    public var hint: String
    public var extra: String
    public var page: Int?
    public var tags: [String]
    /// Wrong answers for quiz games (a multiple-choice question's other choices).
    public var wrong: [String]
    /// A picture from the page (a JPEG data URL), e.g. the diagram a question is about.
    public var image: String?
    /// Show the picture with the question (it's needed to answer), not only with the answer.
    public var imageFront: Bool

    public init(type: CardType, front: String, back: String = "", hint: String = "", extra: String = "", page: Int? = nil,
                tags: [String] = [], wrong: [String] = [], image: String? = nil, imageFront: Bool = false) {
        self.type = type; self.front = front; self.back = back; self.hint = hint; self.extra = extra; self.page = page; self.tags = tags
        self.wrong = wrong; self.image = image; self.imageFront = imageFront
    }
}

public enum PhoneDecks {
    public static let prefix = "ios-"
    public static let origin = "iphone"
    /// Tombstones older than this are dropped, as the browsers do.
    public static let keepTombstones = 30.0 * 86_400_000

    public static func isPhoneId(_ id: String) -> Bool { id.hasPrefix(prefix) }

    public static func newId() -> String { prefix + UUID().uuidString.lowercased() }

    /// A deck entry in the browsers' shape, with `origin: "iphone"`, a PDF source and cards with
    /// `t: null` and `page`.
    public static func entry(id: String, title: String, cards: [DraftCard], updated: Double) -> [String: Any] {
        let name = title.trimmingCharacters(in: .whitespacesAndNewlines)
        let clean = name.replacingOccurrences(of: "::", with: " ")
        var out: [[String: Any]] = []
        for (i, c) in cards.enumerated() {
            var o: [String: Any] = ["id": "\(id)-\(i + 1)", "type": c.type.rawValue, "front": c.front, "back": c.back,
                                    "hint": c.hint, "extra": c.extra, "context": "", "t": NSNull(), "tags": c.tags]
            if let p = c.page { o["page"] = p }
            if !c.wrong.isEmpty { o["wrong"] = c.wrong }
            if let img = c.image, img.hasPrefix("data:image/") {
                o["image"] = img
                if c.imageFront { o["imageSide"] = "front" }
            }
            out.append(o)
        }
        return ["id": id, "title": name, "deck": "CueDeck::" + (clean.isEmpty ? "PDF" : clean), "origin": origin,
                "source": ["title": name, "url": "", "videoId": "", "channel": "", "kind": "pdf"],
                "updated": updated, "cards": out]
    }

    public static func tombstone(id: String, updated: Double) -> [String: Any] {
        ["id": id, "updated": updated, "deleted": true]
    }

    public static func updated(_ o: [String: Any]) -> Double { J.num(o["updated"]) ?? 0 }
    public static func deleted(_ o: [String: Any]) -> Bool { J.bool(o["deleted"], false) }

    /// Same rule as the extension's pickDeck: larger `updated` wins; on a tie the tombstone wins.
    /// A stamp more than a day after `now` counts, and is written, as now (`Stamp`).
    static func pick(_ a: [String: Any]?, _ b: [String: Any]?, now: Double) -> [String: Any]? {
        guard let a else { return b.map { settle($0, nil, now: now) } }
        guard let b else { return settle(a, nil, now: now) }
        let ta = Stamp.seen(updated(a), now: now), tb = Stamp.seen(updated(b), now: now)
        let bWins = ta != tb ? tb > ta : (!deleted(a) && deleted(b))
        return bWins ? settle(b, a, now: now) : settle(a, b, now: now)
    }

    /// The winner as it is kept: a stamp from the future becomes now, unless the other side is the
    /// same entry already brought back to an earlier now (then that side is kept and nothing changes).
    static func settle(_ win: [String: Any], _ lose: [String: Any]?, now: Double) -> [String: Any] {
        guard Stamp.ahead(updated(win), now: now) else { return win }
        if let l = lose, !Stamp.ahead(updated(l), now: now) {
            var w = win, x = l
            w["updated"] = 0; x["updated"] = 0
            if same(w, x) { return l }
        }
        var w = win
        w["updated"] = now
        return w
    }

    /// A deck entry without its pictures and stamps, to tell whether two copies differ only in those.
    static func bare(_ o: [String: Any]) -> [String: Any] {
        var x = o
        x["updated"] = 0
        x.removeValue(forKey: "imagesDropped")
        x["cards"] = (o["cards"] as? [Any] ?? []).map { item -> Any in
            guard var c = item as? [String: Any] else { return item }
            c.removeValue(forKey: "image")
            return c
        }
        return x
    }

    /// A browser keeping the file under its size limit leaves out the pictures of whole decks, this
    /// phone's included, and marks them `imagesDropped` (`fitDoc` in sync.js). While such a deck
    /// hasn't changed (same stamp, or only this phone's is from the future, and the same cards apart
    /// from pictures), the file keeps its copy and the phone keeps its own, pictures and all.
    /// Otherwise the phone would put the pictures back on every sync and the browser would take them
    /// out again.
    static func keepsDroppedImages(local a: [String: Any], remote b: [String: Any], now: Double) -> Bool {
        guard J.bool(b["imagesDropped"], false), !deleted(a), !deleted(b),
              a["cards"] is [Any], b["cards"] is [Any] else { return false }
        let sameTime = updated(a) == updated(b) || (Stamp.ahead(updated(a), now: now) && !Stamp.ahead(updated(b), now: now))
        return sameTime && same(bare(a), bare(b))
    }

    /// Merges this phone's decks with the `ios-` decks in the sync file's `decks`.
    /// Returns the merged phone decks (what the phone keeps) and the file's `decks` with them in;
    /// browser decks in the file are left exactly as they are. A deck whose pictures a browser left
    /// out of the file stays that way in the file until it changes (`keepsDroppedImages`).
    public static func merge(local: [String: [String: Any]], remoteDecks: [String: Any], now: Double)
        -> (phone: [String: [String: Any]], decks: [String: Any]) {
        var phone: [String: [String: Any]] = [:]
        var file: [String: [String: Any]] = [:]
        var ids = Set(local.keys.filter(isPhoneId))
        for (k, _) in remoteDecks where isPhoneId(k) { ids.insert(k) }
        for id in ids {
            let r = remoteDecks[id] as? [String: Any]
            if let l = local[id], let r, keepsDroppedImages(local: l, remote: r, now: now) {
                phone[id] = l
                file[id] = settle(r, l, now: now)
                continue
            }
            guard let d = pick(local[id], r, now: now) else { continue }
            if deleted(d) && updated(d) < now - keepTombstones { continue }
            phone[id] = d
            file[id] = d
        }
        var decks = remoteDecks.filter { !isPhoneId($0.key) }
        for (k, v) in file { decks[k] = v }
        return (phone, decks)
    }

    /// The decks to show: the browsers' decks from the file and this phone's own (not deleted),
    /// with the file's `edits` and this phone's unsent edits shown over the browsers' decks.
    /// A deck without cards (a set whose last card was deleted stays in Chrome's library, empty, and
    /// comes as `cards: []`) is shown too, after the decks that have cards.
    public static func visible(doc: SyncDoc, phone: [String: [String: Any]], pending: [String: [String: Any]] = [:],
                               now: Double = Date().timeIntervalSince1970 * 1000) -> [Deck] {
        let remote = doc.raw["decks"] as? [String: Any] ?? [:]
        let m = merge(local: phone, remoteDecks: remote, now: now)
        var merged = m.decks
        for (k, v) in m.phone { merged[k] = v } // the phone's own copy keeps pictures the file left out
        let edits = CardEdits.merge(CardEdits.read(doc.raw["edits"]), pending, now: now)
        return Deck.listOrder(merged.values.compactMap { ($0 as? [String: Any]).flatMap(Deck.init(json:)) }
            .map { CardEdits.overlay($0, edits) })
    }

    /// Whether two sets of phone decks differ (compared as sorted JSON).
    public static func same(_ a: [String: Any], _ b: [String: Any]) -> Bool {
        let opts: JSONSerialization.WritingOptions = [.sortedKeys]
        return (try? JSONSerialization.data(withJSONObject: a, options: opts)) == (try? JSONSerialization.data(withJSONObject: b, options: opts))
    }
}
