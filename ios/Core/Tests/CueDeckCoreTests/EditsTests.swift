import XCTest
@testable import CueDeckCore

// Card edits from the iPhone (`edits` in the sync file) and browser tombstones for phone decks.
extension SyncTests {
    static let deckId = "set-photosynthesis"
    static let deckUpdated = 1796644740000.0

    func sampleDeck() throws -> Deck {
        try XCTUnwrap(try SyncDoc(data: Data(try sampleDoc().utf8)).decks.first { $0.id == Self.deckId })
    }

    func testEditCarriesOnlyChangedFields() throws {
        let deck = try sampleDeck()
        let card = deck.cards[0]
        let e = CardEdits.edit(deck: deck.id, original: card, front: card.front + " (fixed)", back: card.back,
                               hint: "A nudge", extra: card.extra, updated: 5)
        XCTAssertEqual(e["deck"] as? String, deck.id)
        XCTAssertEqual(e["card"] as? String, card.id)
        XCTAssertEqual(e["front"] as? String, card.front + " (fixed)")
        XCTAssertEqual(e["hint"] as? String, "A nudge")
        XCTAssertNil(e["back"])
        XCTAssertNil(e["extra"])
        XCTAssertNil(e["deleted"])
        XCTAssertEqual(CardEdits.key(deck: deck.id, card: card.id), "\(deck.id)/\(card.id)")
    }

    func testMergeKeepsNewerPerKey() {
        let a: [String: [String: Any]] = ["d/1": ["deck": "d", "card": "1", "updated": 10, "front": "old"],
                                          "d/2": ["deck": "d", "card": "2", "updated": 30, "front": "file"]]
        let b: [String: [String: Any]] = ["d/1": ["deck": "d", "card": "1", "updated": 20, "front": "new"],
                                          "d/2": ["deck": "d", "card": "2", "updated": 25, "front": "phone"],
                                          "d/3": ["deck": "d", "card": "3", "updated": 1, "deleted": true]]
        let m = CardEdits.merge(a, b)
        XCTAssertEqual(m["d/1"]?["front"] as? String, "new")
        XCTAssertEqual(m["d/2"]?["front"] as? String, "file")
        XCTAssertEqual(m["d/3"]?["deleted"] as? Bool, true)
    }

    func testOverlayAppliesOnlyNewerEdits() throws {
        let deck = try sampleDeck()
        let c0 = deck.cards[0], c1 = deck.cards[1], c2 = deck.cards[2]
        let edits: [String: [String: Any]] = [
            CardEdits.key(deck: deck.id, card: c0.id): ["deck": deck.id, "card": c0.id, "updated": Self.deckUpdated + 1, "back": "Edited"],
            CardEdits.key(deck: deck.id, card: c1.id): CardEdits.deletion(deck: deck.id, card: c1.id, updated: Self.deckUpdated + 2),
            // Older than the deck: the browser's version wins.
            CardEdits.key(deck: deck.id, card: c2.id): ["deck": deck.id, "card": c2.id, "updated": Self.deckUpdated - 1, "front": "Stale"],
        ]
        let shown = CardEdits.overlay(deck, edits)
        XCTAssertEqual(shown.cards.count, deck.cards.count - 1)
        XCTAssertFalse(shown.cards.contains { $0.id == c1.id })
        let e0 = try XCTUnwrap(shown.cards.first { $0.id == c0.id })
        XCTAssertEqual(e0.back, "Edited")
        XCTAssertEqual(e0.front, c0.front, "unchanged fields stay")
        XCTAssertEqual(e0.hint, c0.hint)
        XCTAssertEqual(shown.cards.first { $0.id == c2.id }?.front, c2.front)
        XCTAssertEqual(CardEdits.overlay(deck, [:]), deck)
    }

    func testVisibleShowsFileAndPendingEdits() throws {
        var doc = try SyncDoc(data: Data(try sampleDoc().utf8))
        let deck = try sampleDeck()
        let c0 = deck.cards[0], c1 = deck.cards[1]
        doc.raw["edits"] = [CardEdits.key(deck: deck.id, card: c0.id):
                                ["deck": deck.id, "card": c0.id, "updated": Self.deckUpdated + 1, "front": "From the file"]]
        let pending = [CardEdits.key(deck: deck.id, card: c1.id): CardEdits.deletion(deck: deck.id, card: c1.id, updated: Self.deckUpdated + 5)]
        let shown = try XCTUnwrap(PhoneDecks.visible(doc: doc, phone: [:], pending: pending).first { $0.id == deck.id })
        XCTAssertEqual(shown.cards.first { $0.id == c0.id }?.front, "From the file")
        XCTAssertFalse(shown.cards.contains { $0.id == c1.id })
    }

    func testSyncWritesEditsAndKeepsUnknownKeys() async throws {
        let gh = MockGitHub()
        var o = try JSONSerialization.jsonObject(with: Data(try sampleDoc().utf8)) as! [String: Any]
        let deck = try sampleDeck()
        let c0 = deck.cards[0], c1 = deck.cards[1]
        let k0 = CardEdits.key(deck: deck.id, card: c0.id), k1 = CardEdits.key(deck: deck.id, card: c1.id)
        // The file already has a newer edit for c1 (from another phone) and a key from a future app.
        o["edits"] = [k1: ["deck": deck.id, "card": c1.id, "updated": Self.deckUpdated + 50, "front": "Other phone", "future": 1],
                      "keep/me": ["deck": "keep", "card": "me", "updated": 1]]
        let content = String(decoding: try JSONSerialization.data(withJSONObject: o), as: UTF8.self)
        gh.gists = [["id": "g", "files": [GistClient.file: ["content": content]]]]
        let client = GistClient(token: "t", http: gh)
        let before = o["decks"] as! [String: Any]

        let pending: [String: [String: Any]] = [
            k0: CardEdits.edit(deck: deck.id, original: c0, front: "Fixed", back: c0.back, hint: c0.hint, extra: c0.extra, updated: Self.deckUpdated + 10),
            k1: CardEdits.deletion(deck: deck.id, card: c1.id, updated: Self.deckUpdated + 20),
        ]
        var res = try await SyncEngine.sync(client: client, gistId: "g", local: [:], phone: [:], edits: pending, now: Self.deckUpdated + 30)
        XCTAssertTrue(res.wrote)
        XCTAssertTrue(res.editsSent)
        let doc = try written(gh)
        let edits = doc.raw["edits"] as! [String: Any]
        XCTAssertEqual((edits[k0] as? [String: Any])?["front"] as? String, "Fixed")
        XCTAssertEqual((edits[k1] as? [String: Any])?["front"] as? String, "Other phone", "newer file edit wins")
        XCTAssertEqual((edits[k1] as? [String: Any])?["future"] as? Int, 1)
        XCTAssertNotNil(edits["keep/me"])
        XCTAssertNotNil(doc.raw["somethingNew"], "unknown top-level keys survive")
        let decks = doc.raw["decks"] as! [String: Any]
        for (k, v) in before { XCTAssertEqual(decks[k] as? NSDictionary, v as? NSDictionary, "browser deck \(k) untouched") }

        // Sent once: the same edits again change nothing.
        let writes = gh.requests.filter { $0.httpMethod == "PATCH" }.count
        res = try await SyncEngine.sync(client: client, gistId: "g", local: [:], phone: [:], edits: pending, now: Self.deckUpdated + 40)
        XCTAssertFalse(res.wrote)
        XCTAssertEqual(gh.requests.filter { $0.httpMethod == "PATCH" }.count, writes)
    }

    func testPhoneDeckEditInPlace() throws {
        var entry = phoneDeck("ios-1", 50)
        entry = PhoneDecks.editCard(entry, card: "ios-1-1", front: "What is a limit, exactly?", back: "A value approached",
                                    hint: "", extra: "", updated: 60)
        XCTAssertEqual(PhoneDecks.updated(entry), 60)
        let deck = try XCTUnwrap(Deck(json: entry))
        XCTAssertEqual(deck.cards[0].front, "What is a limit, exactly?")
        XCTAssertEqual(deck.cards[0].page, 3, "other fields kept")
        // A clock behind the deck still makes the entry newer.
        entry = PhoneDecks.deleteCard(entry, card: "ios-1-1", updated: 10)
        XCTAssertEqual(PhoneDecks.updated(entry), 61)
        XCTAssertEqual(PhoneDecks.cardCount(entry), 0)
    }

    func testBrowserTombstoneRemovesPhoneDeck() async throws {
        // Chrome moved ios-1 to its library: the file has a newer tombstone for it.
        let gh = MockGitHub()
        var o = try JSONSerialization.jsonObject(with: Data(try sampleDoc().utf8)) as! [String: Any]
        var decks = o["decks"] as! [String: Any]
        decks["ios-1"] = PhoneDecks.tombstone(id: "ios-1", updated: 100)
        decks["mv-ios-1"] = ["id": "mv-ios-1", "title": "Calc notes", "updated": 100,
                             "cards": [["id": "ios-1-1", "type": "basic", "front": "What is a limit?", "back": "A value"]]]
        o["decks"] = decks
        gh.gists = [["id": "g", "files": [GistClient.file: ["content": String(decoding: try JSONSerialization.data(withJSONObject: o), as: UTF8.self)]]]]
        let local = ["ios-1": phoneDeck("ios-1", 50), "ios-2": phoneDeck("ios-2", 50)]
        let res = try await SyncEngine.sync(client: GistClient(token: "t", http: gh), gistId: "g", local: [:], phone: local, now: 200)
        XCTAssertTrue(PhoneDecks.deleted(try XCTUnwrap(res.phone["ios-1"])), "the phone's copy becomes the tombstone")
        XCTAssertFalse(PhoneDecks.deleted(try XCTUnwrap(res.phone["ios-2"])))
        let shown = PhoneDecks.visible(doc: try XCTUnwrap(res.doc), phone: res.phone).map(\.id)
        XCTAssertFalse(shown.contains("ios-1"))
        XCTAssertTrue(shown.contains("mv-ios-1"))
        XCTAssertTrue(shown.contains("ios-2"))
        // The tombstone stays in the file (only ios-2 was added).
        let doc = try written(gh)
        XCTAssertTrue(PhoneDecks.deleted((doc.raw["decks"] as! [String: Any])["ios-1"] as! [String: Any]))

        // A local edit made before the move doesn't bring the deck back.
        let edited = PhoneDecks.editCard(phoneDeck("ios-1", 50), card: "ios-1-1", front: "x", back: "y", hint: "", extra: "", updated: 90)
        let m = PhoneDecks.merge(local: ["ios-1": edited], remoteDecks: doc.raw["decks"] as! [String: Any], now: 200)
        XCTAssertTrue(PhoneDecks.deleted(m.phone["ios-1"]!))
    }
}
