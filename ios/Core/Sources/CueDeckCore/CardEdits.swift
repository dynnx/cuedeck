import Foundation

// Card changes made on the iPhone (docs/PLAN-1.4-easier.md, "Contracts" → `edits`).
//
// Decks a browser owns are never rewritten by the phone. An edit or delete of one of their cards
// goes into the sync file's top-level `edits`, keyed "<deckId>/<cardId>":
//   { "deck", "card", "updated", "front"?, "back"?, "hint"?, "extra"?, "deleted"? }
// Only changed fields are sent. Per key the newer `updated` wins. A browser applies an entry whose
// `updated` is newer than its set and then drops the key; until then the phone shows the entry
// over the browser's deck itself. Decks made on the phone (`ios-`) are edited in place instead.

public enum CardEdits {
    /// The fields an edit may carry.
    public static let fields = ["front", "back", "hint", "extra"]

    public static func key(deck: String, card: String) -> String { "\(deck)/\(card)" }

    public static func updated(_ o: [String: Any]) -> Double { J.num(o["updated"]) ?? 0 }

    /// Reads a map of edits leniently: entries that aren't objects or lack deck/card are skipped.
    public static func read(_ v: Any?) -> [String: [String: Any]] {
        guard let o = v as? [String: Any] else { return [:] }
        var out: [String: [String: Any]] = [:]
        for (k, e) in o {
            guard let e = e as? [String: Any], !J.str(e["deck"]).isEmpty, !J.str(e["card"]).isEmpty else { continue }
            out[k] = e
        }
        return out
    }

    /// Per key the newer `updated` wins; on a tie `a` (the file) is kept. A stamp more than a day
    /// after `now` counts, and is written, as now (`Stamp`), so an edit from a clock far ahead
    /// doesn't beat every later edit of the card until that date.
    public static func merge(_ a: [String: [String: Any]], _ b: [String: [String: Any]],
                             now: Double = Date().timeIntervalSince1970 * 1000) -> [String: [String: Any]] {
        var out = a.mapValues { settle($0, nil, now: now) }
        for (k, v) in b {
            if let x = out[k], Stamp.seen(updated(x), now: now) >= Stamp.seen(updated(v), now: now) { continue }
            out[k] = settle(v, out[k], now: now)
        }
        return out
    }

    /// The winner as it is kept: a stamp from the future becomes now, unless the other side is the
    /// same edit already brought back to an earlier now (then that side is kept).
    static func settle(_ win: [String: Any], _ lose: [String: Any]?, now: Double) -> [String: Any] {
        guard Stamp.ahead(updated(win), now: now) else { return win }
        if let l = lose, !Stamp.ahead(updated(l), now: now) {
            var w = win, x = l
            w["updated"] = 0; x["updated"] = 0
            if PhoneDecks.same(w, x) { return l }
        }
        var w = win
        w["updated"] = now
        return w
    }

    /// An edit of a browser deck's card: the fields that differ from the browser's own card
    /// (`original`, not an edited copy), so a later edit of another field still carries the first.
    public static func edit(deck: String, original: Card, front: String, back: String, hint: String, extra: String,
                            updated: Double) -> [String: Any] {
        var e: [String: Any] = ["deck": deck, "card": original.id, "updated": updated]
        if front != original.front { e["front"] = front }
        if back != original.back { e["back"] = back }
        if hint != original.hint { e["hint"] = hint }
        if extra != original.extra { e["extra"] = extra }
        return e
    }

    public static func deletion(deck: String, card: String, updated: Double) -> [String: Any] {
        ["deck": deck, "card": card, "updated": updated, "deleted": true]
    }

    /// The deck as it looks with the edits that still apply: those for this deck that are newer
    /// than the deck (an older one lost to the browser's version). Phone decks are left alone.
    public static func overlay(_ deck: Deck, _ edits: [String: [String: Any]]) -> Deck {
        guard !deck.isPhoneDeck, !edits.isEmpty else { return deck }
        var touched = false
        var cards: [Card] = []
        for c in deck.cards {
            guard let e = edits[key(deck: deck.id, card: c.id)], J.str(e["deck"]) == deck.id, updated(e) > deck.updated else {
                cards.append(c); continue
            }
            touched = true
            if J.bool(e["deleted"], false) { continue }
            let f = { (name: String, old: String) in e[name] is String ? J.str(e[name]) : old }
            cards.append(Card(id: c.id, type: c.type, front: f("front", c.front), back: f("back", c.back),
                              hint: f("hint", c.hint), extra: f("extra", c.extra), context: c.context, t: c.t,
                              tags: c.tags, diagram: c.diagram, image: c.image, page: c.page, wrong: c.wrong, imageFront: c.imageFront))
        }
        guard touched else { return deck }
        return Deck(id: deck.id, title: deck.title, deckName: deck.deckName, source: deck.source, updated: deck.updated,
                    cards: cards, origin: deck.origin)
    }
}

public extension PhoneDecks {
    /// A phone deck entry with one card's fields changed and a newer `updated`.
    static func editCard(_ entry: [String: Any], card: String, front: String, back: String, hint: String, extra: String,
                         updated: Double) -> [String: Any] {
        var out = entry
        let cards = (entry["cards"] as? [Any] ?? []).map { item -> Any in
            guard var c = item as? [String: Any], J.str(c["id"]) == card else { return item }
            c["front"] = front; c["back"] = back; c["hint"] = hint; c["extra"] = extra
            return c
        }
        out["cards"] = cards
        out["updated"] = max(updated, Self.updated(entry) + 1)
        return out
    }

    /// A phone deck entry without one card and with a newer `updated`.
    static func deleteCard(_ entry: [String: Any], card: String, updated: Double) -> [String: Any] {
        var out = entry
        out["cards"] = (entry["cards"] as? [Any] ?? []).filter { (($0 as? [String: Any]).map { J.str($0["id"]) }) != card }
        out["updated"] = max(updated, Self.updated(entry) + 1)
        return out
    }

    /// Cards left in a phone deck entry.
    static func cardCount(_ entry: [String: Any]) -> Int { (entry["cards"] as? [Any])?.count ?? 0 }
}
