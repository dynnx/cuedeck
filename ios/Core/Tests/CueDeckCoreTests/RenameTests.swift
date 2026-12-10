import XCTest
@testable import CueDeckCore

// Renaming a deck on the iPhone: a browser deck's new name goes into `edits` under
// "<deckId>/#title"; a phone deck's entry changes in place (docs/SYNC.md).
extension SyncTests {
    var titleKey: String { CardEdits.titleKey(deck: Self.deckId) }

    /// The sample file with the browser deck's name (`title`) different from its source's title.
    func renamedSampleDoc(title: String = "Plants and light", updated: Double = SyncTests.deckUpdated) throws -> [String: Any] {
        var o = try JSONSerialization.jsonObject(with: Data(try sampleDoc().utf8)) as! [String: Any]
        var decks = o["decks"] as! [String: Any]
        var d = decks[Self.deckId] as! [String: Any]
        d["title"] = title
        d["updated"] = updated
        decks[Self.deckId] = d
        o["decks"] = decks
        return o
    }

    func doc(_ o: [String: Any]) throws -> SyncDoc { try SyncDoc(data: JSONSerialization.data(withJSONObject: o)) }

    func testRenameEntryEncodesAndDecodes() throws {
        XCTAssertEqual(titleKey, "\(Self.deckId)/#title")
        XCTAssertEqual(CardEdits.titleDeck(titleKey), Self.deckId)
        XCTAssertNil(CardEdits.titleDeck("#title"))
        XCTAssertNil(CardEdits.titleDeck("/#title"))
        XCTAssertNil(CardEdits.titleDeck("\(Self.deckId)/card-1"))

        let e = CardEdits.rename(title: "  Light and leaves ", updated: 7)
        XCTAssertEqual(Set(e.keys), ["title", "updated"], "no deck or card fields")
        XCTAssertEqual(e["title"] as? String, "Light and leaves")
        XCTAssertEqual(e["updated"] as? Double, 7)

        // Through JSON, as the file carries it, and read back with card edits beside it.
        let json = try JSONSerialization.data(withJSONObject: [titleKey: e, "d/1": ["deck": "d", "card": "1", "updated": 3, "front": "x"],
                                                               "d/#title": ["updated": 4], "e/#title": ["title": 5, "updated": 4],
                                                               "bad/1": ["updated": 1]])
        let read = CardEdits.read(try JSONSerialization.jsonObject(with: json))
        XCTAssertEqual(Set(read.keys), [titleKey, "d/1"], "a rename needs a text title; a card edit needs deck and card")
        XCTAssertEqual(read[titleKey]?["title"] as? String, "Light and leaves")
        XCTAssertEqual(CardEdits.updated(read[titleKey]!), 7)
    }

    func testCleanTitle() {
        XCTAssertEqual(CardEdits.cleanTitle("  Cells\n\tand\u{0}  more  "), "Cells and more")
        XCTAssertEqual(CardEdits.cleanTitle("<b>Bold</b> <script>x</script>name"), "Bold x name")
        XCTAssertEqual(CardEdits.cleanTitle("a < b and c > d"), "a < b and c > d", "a lone < is text")
        XCTAssertEqual(CardEdits.cleanTitle("Biology::Cells"), "Biology Cells", "no Anki subdecks")
        XCTAssertEqual(CardEdits.cleanTitle(String(repeating: "x", count: 250)).count, 200)
        // 200 UTF-16 units, without splitting an emoji (2 units each).
        let cut = CardEdits.cleanTitle("a" + String(repeating: "😀", count: 150))
        XCTAssertEqual(cut.utf16.count, 199)
        XCTAssertTrue(cut.hasSuffix("😀"))
        XCTAssertEqual(CardEdits.cleanTitle("   "), "")
    }

    func testPendingRenameShowsOverBrowserDeck() throws {
        let d = try doc(try renamedSampleDoc())
        let pending = [titleKey: CardEdits.rename(title: "Light reactions", updated: Self.deckUpdated + 5)]
        let shown = try XCTUnwrap(PhoneDecks.visible(doc: d, phone: [:], pending: pending, now: Self.deckUpdated + 10).first { $0.id == Self.deckId })
        XCTAssertEqual(shown.displayName, "Light reactions")
        XCTAssertEqual(shown.cards.count, try sampleDeck().cards.count, "cards untouched")
        XCTAssertEqual(shown.deckName, "CueDeck::Photosynthesis, explained", "the file's Anki name stays until Chrome writes one")

        // From the file (another phone's rename, not applied by Chrome yet) as well.
        var o = try renamedSampleDoc()
        o["edits"] = [titleKey: CardEdits.rename(title: "From the file", updated: Self.deckUpdated + 1)]
        let fromFile = try XCTUnwrap(PhoneDecks.visible(doc: try doc(o), phone: [:], now: Self.deckUpdated + 10).first { $0.id == Self.deckId })
        XCTAssertEqual(fromFile.title, "From the file")

        // Untrusted text in the file is cut down to a plain name.
        o["edits"] = [titleKey: ["title": "<img src=x onerror=alert(1)>Evil\nname", "updated": Self.deckUpdated + 1]]
        let cleaned = try XCTUnwrap(PhoneDecks.visible(doc: try doc(o), phone: [:], now: Self.deckUpdated + 10).first { $0.id == Self.deckId })
        XCTAssertEqual(cleaned.title, "Evil name")
    }

    func testRenameNewerAndOlderRules() throws {
        let deck = try XCTUnwrap(try doc(try renamedSampleDoc()).decks.first { $0.id == Self.deckId })
        // Older than the deck (Chrome renamed or changed it later): Chrome's name stays.
        let stale = CardEdits.overlay(deck, [titleKey: CardEdits.rename(title: "Old idea", updated: Self.deckUpdated - 1)])
        XCTAssertEqual(stale.title, "Plants and light")
        XCTAssertEqual(CardEdits.overlay(deck, [titleKey: CardEdits.rename(title: "Same time", updated: Self.deckUpdated)]).title,
                       "Plants and light", "a tie goes to the browser's deck")
        XCTAssertEqual(CardEdits.overlay(deck, [titleKey: CardEdits.rename(title: "Newer", updated: Self.deckUpdated + 1)]).title, "Newer")

        // Per key the newer rename wins; on a tie the file's.
        let file = [titleKey: CardEdits.rename(title: "File", updated: 20)]
        XCTAssertEqual(CardEdits.merge(file, [titleKey: CardEdits.rename(title: "Phone", updated: 30)])[titleKey]?["title"] as? String, "Phone")
        XCTAssertEqual(CardEdits.merge(file, [titleKey: CardEdits.rename(title: "Phone", updated: 10)])[titleKey]?["title"] as? String, "File")
        XCTAssertEqual(CardEdits.merge(file, [titleKey: CardEdits.rename(title: "Phone", updated: 20)])[titleKey]?["title"] as? String, "File")

        // A rename from a clock far ahead counts, and is written, as now.
        let now = Self.deckUpdated + 1000
        let ahead = [titleKey: CardEdits.rename(title: "Future", updated: now + 5 * 86_400_000)]
        let m = CardEdits.merge(file, ahead, now: now)
        XCTAssertEqual(m[titleKey]?["title"] as? String, "Future")
        XCTAssertEqual(CardEdits.updated(m[titleKey]!), now)
        // ...so the next real rename wins over it.
        let next = CardEdits.merge(m, [titleKey: CardEdits.rename(title: "Later", updated: now + 1)], now: now + 1)
        XCTAssertEqual(next[titleKey]?["title"] as? String, "Later")
    }

    func testRenameStamp() {
        // Now, normally.
        XCTAssertEqual(CardEdits.renameStamp(now: 1000, deckUpdated: 500), 1000)
        // After a deck stamped a little ahead (another device's clock), so the rename still shows.
        XCTAssertEqual(CardEdits.renameStamp(now: 1000, deckUpdated: 4000), 4001)
        // After the rename it replaces.
        XCTAssertEqual(CardEdits.renameStamp(now: 1000, deckUpdated: 500, previous: [["title": "x", "updated": 2000]]), 2001)
        // A stamp more than a day ahead counts as now: never written into the future.
        let far = 1000 + 3 * Stamp.maxAhead
        XCTAssertEqual(CardEdits.renameStamp(now: 1000, deckUpdated: far, previous: [["title": "x", "updated": far]]), 1001)
    }

    func testEmptyRenameShowsSourceTitle() throws {
        let deck = try XCTUnwrap(try doc(try renamedSampleDoc()).decks.first { $0.id == Self.deckId })
        let e = CardEdits.rename(title: "   ", updated: Self.deckUpdated + 1)
        XCTAssertEqual(e["title"] as? String, "")
        let shown = CardEdits.overlay(deck, [titleKey: e])
        XCTAssertEqual(shown.title, "Photosynthesis, explained", "back to the source's title until Chrome confirms")
        XCTAssertEqual(shown.displayName, "Photosynthesis, explained")
    }

    func testPhoneDeckRenameInPlace() throws {
        var entry = phoneDeck("ios-1", 50)
        entry = PhoneDecks.rename(entry, title: "  Limits:: and <i>continuity</i> ", updated: 60)
        XCTAssertEqual(entry["title"] as? String, "Limits and continuity")
        XCTAssertEqual(entry["deck"] as? String, "CueDeck::Limits and continuity")
        XCTAssertEqual(PhoneDecks.updated(entry), 60)
        let deck = try XCTUnwrap(Deck(json: entry))
        XCTAssertEqual(deck.displayName, "Limits and continuity")
        XCTAssertEqual(deck.source.title, "Calc notes", "the source stays")
        XCTAssertEqual(deck.cards.count, 1)
        // A clock behind the deck still makes the entry newer.
        entry = PhoneDecks.rename(entry, title: "Limits", updated: 10)
        XCTAssertEqual(PhoneDecks.updated(entry), 61)
        // Empty: back to the source's title.
        entry = PhoneDecks.rename(entry, title: "", updated: 70)
        XCTAssertEqual(entry["title"] as? String, "Calc notes")
        XCTAssertEqual(entry["deck"] as? String, "CueDeck::Calc notes")
        // Pending edits never rename a phone deck.
        let shown = CardEdits.overlay(deck, [CardEdits.titleKey(deck: "ios-1"): CardEdits.rename(title: "Nope", updated: 1e15)])
        XCTAssertEqual(shown.title, "Limits and continuity")
    }

    func testRenameRoundTripThroughSync() async throws {
        let gh = MockGitHub()
        var o = try renamedSampleDoc()
        o["edits"] = ["keep/me": ["deck": "keep", "card": "me", "updated": 1]]
        gh.gists = [["id": "g", "files": [GistClient.file: ["content": String(decoding: try JSONSerialization.data(withJSONObject: o), as: UTF8.self)]]]]
        let client = GistClient(token: "t", http: gh)
        let before = o["decks"] as! [String: Any]

        // The phone renames the browser deck and a phone deck, then syncs.
        let pending = [titleKey: CardEdits.rename(title: "Light reactions", updated: Self.deckUpdated + 10)]
        let phone = ["ios-1": PhoneDecks.rename(phoneDeck("ios-1", 50), title: "Limits", updated: 60)]
        let res = try await SyncEngine.sync(client: client, gistId: "g", local: [:], phone: phone, edits: pending, now: Self.deckUpdated + 20)
        XCTAssertTrue(res.wrote)
        XCTAssertTrue(res.editsSent)
        XCTAssertTrue(SyncReconcile.pendingEdits(sent: pending, current: pending, editsSent: true).isEmpty, "sent: forgotten")
        var file = try written(gh)
        let edits = file.raw["edits"] as! [String: Any]
        XCTAssertEqual(edits[titleKey] as? NSDictionary, ["title": "Light reactions", "updated": Self.deckUpdated + 10] as NSDictionary)
        XCTAssertNotNil(edits["keep/me"])
        let decks = file.raw["decks"] as! [String: Any]
        for (k, v) in before { XCTAssertEqual(decks[k] as? NSDictionary, v as? NSDictionary, "browser deck \(k) untouched") }
        XCTAssertEqual((decks["ios-1"] as? [String: Any])?["title"] as? String, "Limits")
        // Shown from the file alone (pending forgotten): both names, before Chrome syncs.
        var shown = PhoneDecks.visible(doc: file, phone: res.phone, now: Self.deckUpdated + 20)
        XCTAssertEqual(shown.first { $0.id == Self.deckId }?.displayName, "Light reactions")
        XCTAssertEqual(shown.first { $0.id == "ios-1" }?.displayName, "Limits")

        // Chrome applies it: the set's name changes, the deck goes out newer and the key is dropped.
        var applied = file.raw
        var ad = applied["decks"] as! [String: Any]
        var d = ad[Self.deckId] as! [String: Any]
        d["title"] = "Light reactions"; d["updated"] = Self.deckUpdated + 30
        ad[Self.deckId] = d
        applied["decks"] = ad
        applied["edits"] = ["keep/me": ["deck": "keep", "card": "me", "updated": 1]]
        file = try doc(applied)
        shown = PhoneDecks.visible(doc: file, phone: res.phone, now: Self.deckUpdated + 40)
        let renamed = try XCTUnwrap(shown.first { $0.id == Self.deckId })
        XCTAssertEqual(renamed.displayName, "Light reactions")
        XCTAssertEqual(renamed.updated, Self.deckUpdated + 30)

        // A later rename in Chrome is a normal deck update; an older phone rename left in the file loses.
        d["title"] = "Chrome's name"; d["updated"] = Self.deckUpdated + 50
        ad[Self.deckId] = d
        applied["decks"] = ad
        applied["edits"] = [titleKey: CardEdits.rename(title: "Stale", updated: Self.deckUpdated + 40)]
        shown = PhoneDecks.visible(doc: try doc(applied), phone: res.phone, now: Self.deckUpdated + 60)
        XCTAssertEqual(shown.first { $0.id == Self.deckId }?.displayName, "Chrome's name")
    }

    func testAnkiDeckNameAfterRename() throws {
        let deck = try XCTUnwrap(try doc(try renamedSampleDoc()).decks.first { $0.id == Self.deckId })
        let shown = CardEdits.overlay(deck, [titleKey: CardEdits.rename(title: "Light: reactions", updated: Self.deckUpdated + 1)])
        let anki = QuizExport.anki(shown.cards, deckName: shown.displayName)
        let rows = anki.split(separator: "\n").filter { !$0.hasPrefix("#") }
        XCTAssertFalse(rows.isEmpty)
        for r in rows { XCTAssertEqual(r.split(separator: "\t", omittingEmptySubsequences: false)[1], "CueDeck::Light: reactions") }
        XCTAssertEqual(QuizExport.fileName(shown.displayName + " (Anki)", ext: "txt"), "Light reactions Anki.txt")

        // A title from Chrome with "::", quotes or line breaks stays one level under CueDeck, as cleanDeckName leaves it.
        XCTAssertEqual(QuizExport.ankiDeck("Biology::Cells"), "CueDeck::Biology Cells")
        XCTAssertEqual(QuizExport.ankiDeck("The \"cell\"\nwall"), "CueDeck::The cell wall")
        XCTAssertEqual(QuizExport.ankiDeck("  "), "CueDeck")
        XCTAssertEqual(QuizExport.ankiDeck(String(repeating: "y", count: 300)).count, "CueDeck::".count + 120)
        // A phone deck renamed: its own Anki name in the file matches the export's.
        let entry = PhoneDecks.rename(phoneDeck("ios-1", 50), title: "Limits::Continuity", updated: 60)
        XCTAssertEqual(entry["deck"] as? String, QuizExport.ankiDeck(try XCTUnwrap(Deck(json: entry)).displayName))
    }
}
