import XCTest
@testable import CueDeckCore

// A browser sends a set whose last card was deleted as a deck with `cards: []` (the set stays in
// Chrome's library, empty). The phone shows it, empty, and nothing that reads decks may fail on it.
// Also: a browser deck's cards may carry `wrong` (Chrome's Move to library keeps a phone card's own
// wrong answers); the phone keeps them.
extension SyncTests {
    func browserDeck(_ id: String, updated: Double, cards: [[String: Any]]) -> [String: Any] {
        ["id": id, "title": id, "deck": "CueDeck::\(id)", "updated": updated,
         "source": ["title": id, "url": "https://example.com/v", "videoId": "", "channel": "Bio"], "cards": cards]
    }

    func file(_ decks: [String: Any], edits: [String: Any]? = nil) -> SyncDoc {
        var raw: [String: Any] = ["format": "cuedeck-sync", "version": 1, "updated": 1, "decks": decks, "reviews": [String: Any]()]
        if let edits { raw["edits"] = edits }
        return SyncDoc(raw: raw)
    }

    func testEmptyDeckIsShownAfterTheOthers() {
        let doc = file([
            "full": browserDeck("full", updated: 5, cards: [["id": "c1", "type": "basic", "front": "Q", "back": "A"]]),
            "emptied": browserDeck("emptied", updated: 9, cards: []),
            "gone": ["id": "gone", "updated": 9, "deleted": true],
        ])
        let decks = PhoneDecks.visible(doc: doc, phone: [:])
        XCTAssertEqual(decks.map(\.id), ["full", "emptied"], "the emptied deck stays, after the decks with cards")
        XCTAssertEqual(doc.decks.map(\.id), ["full", "emptied"])
        let empty = decks[1]
        XCTAssertTrue(empty.cards.isEmpty)
        XCTAssertTrue(empty.studyCards.isEmpty)
        XCTAssertEqual(empty.displayName, "emptied")
    }

    func testEmptyDeckStudiesAndExportsNothing() throws {
        let empty = try XCTUnwrap(Deck(json: browserDeck("e", updated: 1, cards: [])))
        let plan = StudyQueue.plan(decks: [empty], reviews: [:], log: DayLog(), limits: Limits(newPerDay: 20, reviewsPerDay: 200), now: 1000)
        XCTAssertEqual(plan.counts.total, 0)
        let (items, skipped) = QuizItems.make(empty.cards, limits: .kahoot)
        XCTAssertTrue(items.isEmpty)
        XCTAssertTrue(skipped.isEmpty)
        XCTAssertEqual(QuizExport.csv(items), "Question,Answer,Wrong answer 1,Wrong answer 2,Wrong answer 3\r\n")
        XCTAssertEqual(QuizExport.gimkit(items).components(separatedBy: "\r\n").count, 3)
        XCTAssertFalse(QuizExport.blooket(items).components(separatedBy: "\n").contains { $0.hasPrefix("1,") }, "headers only")
        XCTAssertEqual(QuizExport.quizlet(items), "\n")
        XCTAssertFalse(QuizExport.kahoot(items).isEmpty)
        XCTAssertEqual(QuizExport.anki(empty.cards, deckName: "E").components(separatedBy: "\n").count, 6, "only the header")
    }

    func testPhoneDeletingEveryCardLeavesTheDeckEmpty() throws {
        // The phone deleted the browser deck's only card: shown empty until Chrome applies it, and after.
        let doc = file(["d": browserDeck("d", updated: 5, cards: [["id": "c1", "type": "basic", "front": "Q", "back": "A"]])],
                       edits: ["d/c1": CardEdits.deletion(deck: "d", card: "c1", updated: 10)])
        let shown = PhoneDecks.visible(doc: doc, phone: [:])
        XCTAssertEqual(shown.map(\.id), ["d"])
        XCTAssertTrue(shown[0].cards.isEmpty)
        // Editing or deleting in an empty deck has nothing to change and doesn't fail.
        let none = CardEdits.overlay(shown[0], ["d/zz": CardEdits.deletion(deck: "d", card: "zz", updated: 20)])
        XCTAssertTrue(none.cards.isEmpty)
    }

    func testEmptyPhoneDeckEntryMergesAndEdits() {
        // An `ios-` deck with no cards (from another app version) merges like any other.
        var empty = phoneDeck("ios-e", 5)
        empty["cards"] = [Any]()
        let m = PhoneDecks.merge(local: ["ios-e": empty], remoteDecks: [:], now: 10)
        XCTAssertEqual(PhoneDecks.cardCount(m.phone["ios-e"]!), 0)
        let deck = Deck(json: m.decks["ios-e"] as! [String: Any])
        XCTAssertNotNil(deck)
        XCTAssertTrue(deck!.cards.isEmpty)
        let edited = PhoneDecks.editCard(empty, card: "nope", front: "x", back: "", hint: "", extra: "", updated: 7)
        XCTAssertEqual(PhoneDecks.cardCount(edited), 0)
        XCTAssertEqual(PhoneDecks.cardCount(PhoneDecks.deleteCard(empty, card: "nope", updated: 7)), 0)
        // Without a card list at all.
        var bare = empty
        bare["cards"] = nil
        XCTAssertEqual(PhoneDecks.cardCount(PhoneDecks.deleteCard(bare, card: "x", updated: 8)), 0)
        XCTAssertNotNil(Deck(json: bare))
    }

    func testEmptyDeckRoundTripsUntouched() async throws {
        let gh = MockGitHub()
        let decks: [String: Any] = ["emptied": browserDeck("emptied", updated: 9, cards: [])]
        let text = String(decoding: try file(decks).data(), as: UTF8.self)
        gh.gists = [["id": "g", "files": [GistClient.file: ["content": text]]]]
        var answer = Review(); answer.updated = 50; answer.reps = 1; answer.state = .learning
        let res = try await SyncEngine.sync(client: GistClient(token: "t", http: gh), gistId: "g", local: ["x|0": answer],
                                            phone: ["ios-1": phoneDeck("ios-1", 40)], now: 60)
        XCTAssertTrue(res.wrote)
        let out = try written(gh).raw["decks"] as! [String: Any]
        XCTAssertEqual(out["emptied"] as? NSDictionary, decks["emptied"] as? NSDictionary)
        XCTAssertEqual(PhoneDecks.visible(doc: try written(gh), phone: res.phone).map(\.id), ["ios-1", "emptied"])
    }

    // MARK: `wrong` on browser decks

    func testBrowserCardWrongAnswersAreReadAndKept() async throws {
        let card: [String: Any] = ["id": "c1", "type": "basic", "front": "Largest planet?", "back": "Jupiter",
                                   "wrong": ["Saturn", "", "Mars", 3]]
        let decks: [String: Any] = ["moved": browserDeck("moved", updated: 9, cards: [card])]
        let deck = try XCTUnwrap(Deck(json: decks["moved"] as! [String: Any]))
        XCTAssertEqual(deck.cards[0].wrong, ["Saturn", "Mars", "3"], "read leniently")
        // An edit from the phone keeps them.
        let e = CardEdits.edit(deck: "moved", original: deck.cards[0], front: "Largest planet in the solar system?", back: "Jupiter",
                               hint: "", extra: "", updated: 20)
        XCTAssertEqual(CardEdits.overlay(deck, ["moved/c1": e]).cards[0].wrong, ["Saturn", "Mars", "3"])
        // The quiz uses them before the deck's other answers.
        let (items, _) = QuizItems.make(deck.cards)
        XCTAssertEqual(items[0].from, .card)
        XCTAssertEqual(Array(items[0].wrong.prefix(2)), ["Saturn", "Mars"])

        // A sync that writes (a new review) carries the browser deck, `wrong` included, as it was.
        let gh = MockGitHub()
        let text = String(decoding: try file(decks).data(), as: UTF8.self)
        gh.gists = [["id": "g", "files": [GistClient.file: ["content": text]]]]
        var answer = Review(); answer.updated = 50; answer.reps = 1; answer.state = .learning
        let res = try await SyncEngine.sync(client: GistClient(token: "t", http: gh), gistId: "g", local: ["c1|0": answer],
                                            edits: ["moved/c1": e], now: 60)
        XCTAssertTrue(res.wrote)
        let out = try written(gh)
        let sent = ((out.raw["decks"] as! [String: Any])["moved"] as! [String: Any])["cards"] as! [[String: Any]]
        XCTAssertEqual(sent[0]["wrong"] as? NSArray, ["Saturn", "", "Mars", 3] as NSArray)
        XCTAssertEqual(PhoneDecks.visible(doc: out, phone: [:]).first?.cards.first?.wrong, ["Saturn", "Mars", "3"])
    }

    func testPhoneDeckEditKeepsWrong() throws {
        let entry = PhoneDecks.entry(id: "ios-q", title: "Quiz", cards: [DraftCard(type: .basic, front: "Q?", back: "A", wrong: ["B", "C"])],
                                     updated: 1)
        let edited = PhoneDecks.editCard(entry, card: "ios-q-1", front: "Q, fixed?", back: "A", hint: "", extra: "", updated: 2)
        let deck = try XCTUnwrap(Deck(json: edited))
        XCTAssertEqual(deck.cards[0].front, "Q, fixed?")
        XCTAssertEqual(deck.cards[0].wrong, ["B", "C"])
    }
}
