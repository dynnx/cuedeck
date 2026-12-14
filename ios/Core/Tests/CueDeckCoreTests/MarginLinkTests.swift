import XCTest
@testable import CueDeckCore

// The link with Margin (docs/MARGIN.md). The two files in Fixtures are the contract's own examples;
// Margin's tests read the same ones.
final class MarginLinkTests: XCTestCase {
    let rec = "6f1c2a52-8e0b-4b7e-9d1a-3c5f0e7a9b21"
    let fKey = "f-0b9d7c1e-52f4-4a0e-8a53-1f2e3d4c5b6a", qKey = "q-7e1f0a2b-3c4d-4e5f-8a9b-0c1d2e3f4a5b"
    let newKey = "f-11111111-2222-4333-8444-555555555555"
    let sent = 1_797_206_400_000.0
    var now: Double { sent + 60_000 }
    var id: String { "ios-margin-\(rec)" }
    var fId: String { "\(id)-\(fKey)" }
    var qId: String { "\(id)-\(qKey)" }

    func fixture(_ name: String) throws -> Data {
        try Data(contentsOf: Bundle.module.resourceURL!.appendingPathComponent("Fixtures/\(name).json"))
    }

    func object(_ d: Data) throws -> [String: Any] { try JSONSerialization.jsonObject(with: d) as! [String: Any] }

    /// The example package as JSON, changed.
    func raw(_ change: (inout [String: Any]) -> Void = { _ in }) throws -> Data {
        var o = try object(fixture("margin-package"))
        change(&o)
        return try JSONSerialization.data(withJSONObject: o)
    }

    func read(_ change: (inout [String: Any]) -> Void = { _ in }) throws -> MarginLink.Package {
        try MarginLink.read(raw(change), fileName: rec + ".json", now: now)
    }

    /// The example package with its cards changed, sent a minute later.
    func later(_ minutes: Double = 1, _ change: (inout [[String: Any]]) -> Void = { _ in }) throws -> MarginLink.Package {
        try read { o in
            o["sent"] = sent + minutes * 60_000
            var cards = o["cards"] as! [[String: Any]]
            change(&cards)
            o["cards"] = cards
        }
    }

    /// Through JSON, as phone-decks.json and the sync file carry it.
    func saved(_ o: [String: Any]) throws -> [String: Any] { try object(JSONSerialization.data(withJSONObject: o)) }

    func made() throws -> [String: Any] { try saved(MarginLink.merge(read(), into: nil, studied: [], now: now)) }

    func cards(_ o: [String: Any]) -> [[String: Any]] { o["cards"] as? [[String: Any]] ?? [] }
    func card(_ o: [String: Any], _ id: String) -> [String: Any]? { cards(o).first { $0["id"] as? String == id } }
    func base(_ o: [String: Any]) -> [String: Any] { (o["margin"] as? [String: Any])?["base"] as? [String: Any] ?? [:] }

    func assertInvalid(_ data: Data, _ message: String = "", file: StaticString = #filePath, line: UInt = #line) {
        XCTAssertThrowsError(try MarginLink.read(data, fileName: rec + ".json", now: now), message, file: file, line: line) {
            XCTAssertEqual($0 as? MarginLink.ReadError, .invalid, message, file: file, line: line)
        }
    }

    // MARK: Reading (2.3)

    func testReadsTheExample() throws {
        let p = try MarginLink.read(fixture("margin-package"), fileName: rec + ".json", now: now)
        XCTAssertEqual(p.recording, rec)
        XCTAssertEqual(p.title, "Cell Biology, Lecture 4")
        XCTAssertEqual(p.sent, sent)
        XCTAssertEqual(p.cards.map(\.key), [fKey, qKey])
        XCTAssertEqual(p.cards[0].back, "Stores energy when a<b & c", "still plain text")
        XCTAssertEqual(p.cards.map(\.t), [222.5, nil])
        XCTAssertEqual(p.cards[1].wrong, ["In the nucleus", "In the cytoplasm", "Outside the cell"])
        XCTAssertEqual(p.exam?.day, "2026-12-18")
        XCTAssertEqual(p.exam?.said, "The exam is on Friday.")
        XCTAssertEqual(p.exam?.t, 2530)
    }

    func testBrokenFilesAreInvalid() throws {
        assertInvalid(Data())
        assertInvalid(Data("{\"format\": \"margin-deck\", ".utf8), "cut off")
        assertInvalid(Data("[1]".utf8))
        assertInvalid(try raw { $0["format"] = "cuedeck-sync" })
        assertInvalid(try raw { $0["version"] = nil })
        assertInvalid(try raw { $0["version"] = "1" })
        assertInvalid(try raw { $0["recording"] = nil })
        assertInvalid(try raw { $0["recording"] = rec.uppercased() })
        assertInvalid(try raw { $0["recording"] = rec + "\n" })
        assertInvalid(try raw { $0["recording"] = "../../" + rec.dropFirst(6) })
        assertInvalid(try raw { $0["cards"] = [] as [Any] })
        assertInvalid(try raw { $0["cards"] = "none" })
        assertInvalid(try raw { $0["cards"] = [["key": fKey, "front": "Q", "back": " \n"]] }, "no valid card")
        assertInvalid(try raw { $0["pad"] = String(repeating: "x", count: MarginLink.maxBytes) }, "too big")
        XCTAssertThrowsError(try MarginLink.read(raw(), fileName: "other.json", now: now), "the file's name is another recording")
        XCTAssertThrowsError(try MarginLink.read(raw(), fileName: rec, now: now))
    }

    func testANewerVersionIsLeftAlone() throws {
        XCTAssertThrowsError(try read { $0["version"] = 2; $0["cards"] = nil }) { XCTAssertEqual($0 as? MarginLink.ReadError, .newerVersion) }
    }

    func testUnknownFieldsAreIgnored() throws {
        let p = try read { o in
            o["later"] = ["a": 1]
            var c = o["cards"] as! [[String: Any]]
            c[0]["color"] = "red"
            o["cards"] = c
        }
        XCTAssertEqual(p, try read())
    }

    func testCardRules() throws {
        func one(_ o: [String: Any]) throws -> MarginLink.Package.Card? {
            try read { $0["cards"] = [["key": self.newKey, "front": "keep", "back": "keep"], o] }.cards.dropFirst().first
        }
        let ok: [String: Any] = ["key": fKey, "front": "Q", "back": "A"]
        func with(_ k: String, _ v: Any) -> [String: Any] { ok.merging([k: v]) { $1 } }

        XCTAssertEqual(try one(ok), .init(key: fKey, front: "Q", back: "A", extra: "", context: "", t: nil, wrong: []))
        for bad in ["x-" + rec, rec, "f-", "f-\(rec.uppercased())", "f-\(rec)\n", "f-\(rec)-1", "f-\(rec)/..", "ff-\(rec)"] {
            XCTAssertNil(try one(with("key", bad)), bad)
        }
        XCTAssertNil(try one(with("key", 5)))
        for side in ["front", "back"] {
            XCTAssertNil(try one(with(side, " \n\t")))
            XCTAssertNil(try one(with(side, 5)), "not text")
            XCTAssertNil(try one(with(side, NSNull())))
        }
        let long = String(repeating: "x", count: 5000)
        XCTAssertEqual(try one(with("front", long))?.front.count, 4000)
        XCTAssertEqual(try one(with("back", long))?.back.count, 4000)
        XCTAssertEqual(try one(with("extra", long))?.extra.count, 4000)
        XCTAssertEqual(try one(with("context", long))?.context.count, 600)

        let wrong = try one(with("wrong", [long, "", 3, "b", "c", "d", "e", "f", "g"] as [Any]))?.wrong
        XCTAssertEqual(wrong?.map(\.count), [500, 1, 1, 1, 1, 1], "at most 6, of text, cut to 500")
        XCTAssertEqual(try one(with("wrong", "b"))?.wrong, [])

        for (t, expected) in [(0, 0), (360_000, 360_000), (12.5, 12.5), (-1, nil), (360_001, nil)] as [(Double, Double?)] {
            XCTAssertEqual(try one(with("t", t))?.t, expected, "\(t)")
        }
        XCTAssertNil(try XCTUnwrap(one(with("t", "12"))).t)
        XCTAssertNil(try XCTUnwrap(one(with("t", true))).t)
    }

    func testAtMost300CardsAndTheFirstOfADuplicateKey() throws {
        let many = (0..<400).map { i in ["key": String(format: "f-00000000-0000-4000-8000-%012d", i), "front": "Q\(i)", "back": "A"] }
        let p = try read { $0["cards"] = [many[0], ["key": many[0]["key"]!, "front": "second", "back": "A"]] + many }
        XCTAssertEqual(p.cards.count, 300)
        XCTAssertEqual(p.cards[0].front, "Q0")
        XCTAssertEqual(p.cards[1].front, "Q1")
        XCTAssertEqual(p.cards.last?.front, "Q299")
    }

    func testTitle() throws {
        XCTAssertEqual(try read { $0["title"] = " <b>Cells</b>::Two\n" }.title, "Cells Two")
        XCTAssertEqual(try read { $0["title"] = "  " }.title, "Recording")
        XCTAssertEqual(try read { $0["title"] = nil }.title, "Recording")
    }

    func testHeardExamNeedsARealDay() throws {
        for bad in ["2026-02-30", "2026-13-01", "12/18/2026", "2026-12-8", "+026-12-18", "", "Friday"] {
            XCTAssertNil(try read { $0["exam"] = ["day": bad, "said": "x", "t": 1] as [String: Any] }.exam, bad)
        }
        XCTAssertNil(try read { $0["exam"] = nil }.exam)
        let e = try XCTUnwrap(read { $0["exam"] = ["day": "2028-02-29", "said": String(repeating: "x", count: 900), "t": -4] as [String: Any] }.exam)
        XCTAssertEqual(e.day, "2028-02-29")
        XCTAssertEqual(e.said.count, 600)
        XCTAssertNil(e.t)
    }

    func testSentFromAClockFarAheadCountsAsNow() throws {
        XCTAssertEqual(try read { $0["sent"] = now + 40 * 86_400_000 }.sent, now)
        XCTAssertEqual(try read { $0["sent"] = now + 3_600_000 }.sent, now + 3_600_000, "an hour ahead is taken as it is")
        XCTAssertEqual(try read { $0["sent"] = nil }.sent, 0)
    }

    // MARK: Plain text → HTML

    func testHTML() {
        XCTAssertEqual(MarginLink.html("Stores energy when a<b & c > d"), "Stores energy when a&lt;b &amp; c &gt; d")
        XCTAssertEqual(MarginLink.html("&lt;"), "&amp;lt;", "text that looks escaped stays what the person sees")
        XCTAssertEqual(MarginLink.html("one\ntwo\r\nthree"), "one<br>two<br>three")
        XCTAssertEqual(MarginLink.html("{{c1::gap}} {{{c2::x}}"), "{ {c1::gap}} {{ {c2::x}}")
        XCTAssertEqual(MarginLink.html("say \"it's\" é 日本 👩‍🔬"), "say \"it's\" é 日本 👩‍🔬")
    }

    func testMarkupInAPackageIsShownAsText() throws {
        let p = try read { $0["cards"] = [["key": fKey, "front": "<img src=x onerror=alert(1)> {{c1::gap}}", "back": "<a href=\"dynnx-margin://recording/\(rec)\">x</a>"]] }
        let d = try XCTUnwrap(Deck(json: MarginLink.merge(p, into: nil, studied: [], now: now)))
        XCTAssertEqual(d.cards[0].ords, [0])
        XCTAssertEqual(Practice.items(d.studyCards)[0].cloze, false)
        let page = CardPage.html(d.studyCards[0], side: .back, deck: d, design: Design())
        XCTAssertFalse(page.contains("<img"))
        XCTAssertFalse(page.contains("<a "))
        XCTAssertTrue(page.contains("&lt;img src=x onerror=alert(1)&gt;"))
    }

    // MARK: The deck (2.4)

    func testMakesTheDeckInTheContract() throws {
        let o = try made()
        XCTAssertEqual(Set(o.keys), ["id", "title", "deck", "origin", "source", "updated", "cards", "margin"])
        XCTAssertEqual(o["id"] as? String, id)
        XCTAssertEqual(o["title"] as? String, "Cell Biology, Lecture 4")
        XCTAssertEqual(o["deck"] as? String, "CueDeck::Cell Biology, Lecture 4")
        XCTAssertEqual(o["origin"] as? String, "iphone")
        XCTAssertEqual(o["source"] as? [String: String], ["title": "Cell Biology, Lecture 4", "url": "", "videoId": "", "channel": "Margin", "kind": "recording"])
        XCTAssertEqual(o["updated"] as? Double, now)
        let first = try XCTUnwrap(card(o, fId))
        XCTAssertEqual(Set(first.keys), ["id", "type", "front", "back", "hint", "extra", "context", "t", "tags", "wrong"])
        XCTAssertEqual(first["type"] as? String, "basic")
        XCTAssertEqual(first["back"] as? String, "Stores energy when a&lt;b &amp; c")
        XCTAssertEqual(first["context"] as? String, "ATP is the molecule that stores energy.")
        XCTAssertEqual(first["t"] as? Double, 222.5)
        XCTAssertTrue(card(o, qId)?["t"] is NSNull)
        let margin = try XCTUnwrap(o["margin"] as? [String: Any])
        XCTAssertEqual(margin["v"] as? Int, 1)
        XCTAssertEqual(margin["sent"] as? Double, sent)
        XCTAssertEqual(Set(base(o).keys), [fKey, qKey])
        XCTAssertEqual(base(o)[fKey] as? UInt32, Practice.hash32("What does ATP do?\u{1F}Stores energy when a&lt;b &amp; c\u{1F}\u{1F}"))
        XCTAssertEqual((margin["exam"] as? [String: Any])?["day"] as? String, "2026-12-18")

        let d = try XCTUnwrap(Deck(json: o))
        XCTAssertTrue(d.isPhoneDeck)
        XCTAssertEqual(d.heard?.said, "The exam is on Friday.")
        XCTAssertEqual(d.cards[1].wrong, ["In the nucleus", "In the cytoplasm", "Outside the cell"])
        XCTAssertEqual(d.studyCards.count, 2)
    }

    func testOnlyAMarginDeckOffersAHeardDate() throws {
        var o = try made()
        o["id"] = "ios-" + rec
        XCTAssertNil(Deck(json: o)?.heard)
    }

    // MARK: Merge rules (2.5)

    func testMergingTheSamePackageTwiceChangesNothing() throws {
        let o = try made()
        guard case .discard = MarginLink.step(try read(), entry: o, moved: false, current: true, studied: [], now: now + 5) else { return XCTFail("already in") }
        var again = try saved(MarginLink.merge(read(), into: o, studied: [fId], now: now + 5))
        again["updated"] = o["updated"]
        XCTAssertTrue(PhoneDecks.same(again, o))
    }

    func testAnUntouchedCardTakesMarginsText() throws {
        let o = try made()
        let p = try later { $0[0]["back"] = "Carries energy"; $0[0]["t"] = 300; $0[0]["context"] = "New words"; $0[0]["wrong"] = ["x<y"] }
        let m = try saved(MarginLink.merge(p, into: o, studied: [fId], now: now + 60_000))
        let c = try XCTUnwrap(card(m, fId))
        XCTAssertEqual(c["back"] as? String, "Carries energy")
        XCTAssertEqual(c["t"] as? Double, 300)
        XCTAssertEqual(c["context"] as? String, "New words")
        XCTAssertEqual(c["wrong"] as? [String], ["x&lt;y"])
        XCTAssertNotEqual(base(m)[fKey] as? Double, base(o)[fKey] as? Double)
        XCTAssertEqual((m["margin"] as? [String: Any])?["sent"] as? Double, p.sent)
    }

    func testAnEditedCardKeepsItsTextAndItsBase() throws {
        let o = try made()
        let e = PhoneDecks.editCard(o, card: fId, front: "What does ATP do?", back: "My <b>own</b> words", hint: "energy", extra: "", updated: now + 1)
        let p = try later { $0[0]["back"] = "Carries energy"; $0[0]["t"] = 300; $0[0]["context"] = "New words"; $0[0]["wrong"] = ["no"] }
        let m = try saved(MarginLink.merge(p, into: saved(e), studied: [], now: now + 60_000))
        let c = try XCTUnwrap(card(m, fId))
        XCTAssertEqual(c["back"] as? String, "My <b>own</b> words")
        XCTAssertEqual(c["hint"] as? String, "energy")
        XCTAssertEqual(c["t"] as? Double, 300, "where it is in the audio is always Margin's")
        XCTAssertEqual(c["context"] as? String, "New words")
        XCTAssertEqual(c["wrong"] as? [String], ["no"])
        XCTAssertEqual(base(m)[fKey] as? Double, base(o)[fKey] as? Double)
        // And still at the package after that.
        let m2 = MarginLink.merge(try later(2) { $0[0]["back"] = "Third" }, into: m, studied: [], now: now + 120_000)
        XCTAssertEqual(card(m2, fId)?["back"] as? String, "My <b>own</b> words")
    }

    func testACardWithoutABaseCountsAsEditedUnlessItSaysTheSame() throws {
        var o = try made()
        o["margin"] = nil
        let p = try later { $0[0]["back"] = "Carries energy" }
        let m = try saved(MarginLink.merge(p, into: o, studied: [], now: now + 60_000))
        XCTAssertEqual(card(m, fId)?["back"] as? String, "Stores energy when a&lt;b &amp; c", "kept")
        XCTAssertEqual(Set(base(m).keys), [fKey, qKey], "both get a base, so a later delete is noticed")
        let gone = PhoneDecks.deleteCard(m, card: fId, updated: now + 61_000)
        XCTAssertNil(card(MarginLink.merge(try later(3), into: gone, studied: [], now: now + 200_000), fId))
    }

    func testADeletedCardStaysDeleted() throws {
        let gone = PhoneDecks.deleteCard(try made(), card: fId, updated: now + 1)
        let m = try saved(MarginLink.merge(later { $0[0]["back"] = "Carries energy" }, into: gone, studied: [fId], now: now + 60_000))
        XCTAssertEqual(cards(m).map { $0["id"] as? String }, [qId])
        XCTAssertNotNil(base(m)[fKey], "still known as deleted")
        XCTAssertNil(card(MarginLink.merge(try later(2), into: m, studied: [], now: now + 120_000), fId))
    }

    func testANewCardIsAddedInMarginsOrder() throws {
        let p = try later { $0.insert(["key": self.newKey, "front": "New", "back": "Card"], at: 0) }
        let m = MarginLink.merge(p, into: try made(), studied: [], now: now + 60_000)
        XCTAssertEqual(cards(m).map { $0["id"] as? String }, ["\(id)-\(newKey)", fId, qId])
        XCTAssertNotNil(base(m)[newKey])
    }

    func testACardGoneFromMarginIsRemovedUnlessStudiedOrEdited() throws {
        let o = try made()
        let onlyNew = try later { $0 = [["key": self.newKey, "front": "New", "back": "Card"]] }
        let ids = { (m: [String: Any]) in self.cards(m).map { $0["id"] as? String } }
        let plain = MarginLink.merge(onlyNew, into: o, studied: [], now: now + 60_000)
        XCTAssertEqual(ids(plain), ["\(id)-\(newKey)"])
        XCTAssertEqual(Set(base(plain).keys), [newKey], "pruned")

        let studied = try saved(MarginLink.merge(onlyNew, into: o, studied: [qId], now: now + 60_000))
        XCTAssertEqual(ids(studied), ["\(id)-\(newKey)", qId], "kept, after the others")
        XCTAssertEqual(Set(base(studied).keys), [newKey, qKey])

        let e = PhoneDecks.editCard(o, card: fId, front: "Mine", back: "b", hint: "", extra: "", updated: now + 1)
        XCTAssertEqual(ids(MarginLink.merge(onlyNew, into: e, studied: [], now: now + 60_000)), ["\(id)-\(newKey)", fId])
    }

    func testTheTitleFollowsMarginUntilTheDeckIsRenamed() throws {
        let o = try made()
        let p = try read { $0["title"] = "Enzymes"; $0["sent"] = sent + 60_000 }
        let follows = MarginLink.merge(p, into: o, studied: [], now: now + 60_000)
        XCTAssertEqual(follows["title"] as? String, "Enzymes")
        XCTAssertEqual(follows["deck"] as? String, "CueDeck::Enzymes")

        let named = PhoneDecks.rename(o, title: "Bio final", updated: now + 1)
        let kept = MarginLink.merge(p, into: named, studied: [], now: now + 60_000)
        XCTAssertEqual(kept["title"] as? String, "Bio final")
        XCTAssertEqual(kept["deck"] as? String, "CueDeck::Bio final")
        XCTAssertEqual((kept["source"] as? [String: Any])?["title"] as? String, "Enzymes")
        // An empty name goes back to the recording's title, as for any phone deck.
        XCTAssertEqual(PhoneDecks.rename(kept, title: "", updated: now + 70_000)["title"] as? String, "Enzymes")
    }

    func testUpdatedIsAlwaysNewer() throws {
        var o = try made()
        o["updated"] = now + 5000
        XCTAssertEqual(MarginLink.merge(try later(), into: o, studied: [], now: now)["updated"] as? Double, now + 5001)
    }

    func testUnknownKeysAndForeignCardsStay() throws {
        var o = try made()
        o["later"] = "kept"
        var m = o["margin"] as! [String: Any]
        m["next"] = 7
        o["margin"] = m
        o["cards"] = cards(o) + [["id": "someone-elses", "type": "cloze", "front": "{{c1::x}}"]]
        let out = MarginLink.merge(try later(), into: o, studied: [], now: now + 60_000)
        XCTAssertEqual(out["later"] as? String, "kept")
        XCTAssertEqual((out["margin"] as? [String: Any])?["next"] as? Int, 7)
        XCTAssertNotNil(card(out, "someone-elses"))
    }

    func testAMapOfCardsIsNotAnEmptyDeck() throws {
        var o = try made()
        o["cards"] = Dictionary(uniqueKeysWithValues: cards(o).map { ($0["id"] as! String, $0) })
        XCTAssertEqual(cards(MarginLink.merge(try later(), into: o, studied: [], now: now + 60_000)).count, 2)
    }

    func testAPackageWithoutAnExamTakesTheOfferAway() throws {
        let p = try read { $0["exam"] = nil; $0["sent"] = sent + 60_000 }
        XCTAssertNil((MarginLink.merge(p, into: try made(), studied: [], now: now + 60_000)["margin"] as? [String: Any])?["exam"])
    }

    // MARK: When a package may come in (2.5)

    enum Outcome: String { case wait, discard, save }
    func step(_ p: MarginLink.Package, _ entry: [String: Any]?, moved: Bool = false, current: Bool = true) -> Outcome {
        switch MarginLink.step(p, entry: entry, moved: moved, current: current, studied: [], now: now + 600_000) {
        case .wait: .wait
        case .discard: .discard
        case .save: .save
        }
    }

    func testStepForANewDeck() throws {
        XCTAssertEqual(step(try read(), nil), .save)
        XCTAssertEqual(step(try read(), nil, current: false), .save, "even offline")
    }

    func testStepForADeckThatIsHere() throws {
        let o = try made()
        XCTAssertEqual(step(try read(), o), .discard, "already in")
        XCTAssertEqual(step(try later(-5), o), .discard, "older than the one that is in")
        XCTAssertEqual(step(try later(), o), .save)
        XCTAssertEqual(step(try later(), o, current: false), .wait, "Chrome may have moved or deleted it")
        XCTAssertEqual(step(try read(), o, current: false), .wait)
    }

    func testStepForADeletedDeck() throws {
        let dead = PhoneDecks.tombstone(id: id, updated: sent + 30_000)
        XCTAssertEqual(step(try read(), dead), .discard, "it was deleted after it was sent")
        XCTAssertEqual(step(try later(0.5), dead), .discard, "on a tie it stays deleted")
        XCTAssertEqual(step(try later(), dead), .save, "sent again")
        XCTAssertEqual(step(try later(), dead, current: false), .wait)
        let o = MarginLink.merge(try later(), into: dead, studied: [], now: now + 60_000)
        XCTAssertNil(o["deleted"])
        XCTAssertEqual(Deck(json: o)?.cards.count, 2)
        XCTAssertGreaterThan(PhoneDecks.updated(o), sent + 30_000)
        XCTAssertFalse(PhoneDecks.deleted(PhoneDecks.merge(local: [id: o], remoteDecks: [id: dead], now: now + 60_000).phone[id]!))
    }

    func testStepForADeckChromeMoved() throws {
        let dead = PhoneDecks.tombstone(id: id, updated: sent + 30_000)
        XCTAssertEqual(step(try later(), dead, moved: true), .discard)
        XCTAssertEqual(step(try later(), nil, moved: true), .discard)
        XCTAssertEqual(step(try later(), nil, moved: true, current: false), .wait)
    }

    // MARK: The merged entry is a normal phone deck

    func testTheDeckStillWorksAsAPhoneDeck() throws {
        let o = MarginLink.merge(try later(), into: try made(), studied: [], now: now + 60_000)
        let renamed = PhoneDecks.rename(o, title: "Mine", updated: now + 61_000)
        let edited = PhoneDecks.editCard(renamed, card: qId, front: "Where?", back: "There", hint: "", extra: "", updated: now + 62_000)
        let left = PhoneDecks.deleteCard(edited, card: fId, updated: now + 63_000)
        XCTAssertTrue(PhoneDecks.same(left["margin"] as! [String: Any], o["margin"] as! [String: Any]), "edits carry the margin key")
        let d = try XCTUnwrap(Deck(json: saved(left)))
        XCTAssertEqual(d.displayName, "Mine")
        XCTAssertEqual(d.cards.map(\.front), ["Where?"])
    }

    func testAnImportLeavesEveryOtherDeckAlone() throws {
        let other = PhoneDecks.entry(id: "ios-" + rec, title: "PDF", cards: [DraftCard(type: .basic, front: "a", back: "b")], updated: now)
        let browser: [String: Any] = ["id": "set1", "title": "Video", "updated": now, "cards": [["id": "c", "front": "x", "back": "y"]]]
        let m = PhoneDecks.merge(local: ["ios-" + rec: other, id: try made()], remoteDecks: ["set1": browser], now: now)
        XCTAssertTrue(PhoneDecks.same(m.decks["set1"] as! [String: Any], browser))
        XCTAssertTrue(PhoneDecks.same(m.decks["ios-" + rec] as! [String: Any], other))
        XCTAssertNotNil(m.decks[id])
    }

    // MARK: Card page

    func testHearItInMargin() throws {
        let d = try XCTUnwrap(Deck(json: made()))
        let atp = d.studyCards[0], krebs = d.studyCards[1]
        let on = CardPage.html(atp, side: .back, deck: d, design: Design(), marginInstalled: true)
        XCTAssertTrue(on.contains("<a class=\"source\" href=\"dynnx-margin://recording/\(rec)?t=222\">Hear it in Margin · 3:42</a>"))
        XCTAssertTrue(on.contains("From the recording</div>ATP is the molecule"))
        XCTAssertFalse(on.contains("From the video"))
        let off = CardPage.html(atp, side: .back, deck: d, design: Design())
        XCTAssertFalse(off.contains("dynnx-margin"))
        XCTAssertTrue(off.contains("From Cell Biology, Lecture 4 at 3:42</div>"))
        let noTime = CardPage.html(krebs, side: .back, deck: d, design: Design(), marginInstalled: true)
        XCTAssertFalse(noTime.contains("dynnx-margin"))
        XCTAssertTrue(noTime.contains("From Cell Biology, Lecture 4</div>"))
        XCTAssertFalse(CardPage.html(atp, side: .front, deck: d, design: Design(), marginInstalled: true).contains("Margin"))
    }

    /// Chrome drops `kind` (and `margin`) when a moved deck goes out again; the id still tells.
    func testADeckChromeMovedStillLinks() throws {
        var o = try made()
        o["id"] = "mv-" + id
        o["source"] = ["title": "Cell Biology, Lecture 4", "channel": "Margin"]
        o["margin"] = nil
        let d = try XCTUnwrap(Deck(json: o))
        let page = CardPage.html(d.studyCards[0], side: .back, deck: d, design: Design(), marginInstalled: true)
        XCTAssertTrue(page.contains("dynnx-margin://recording/\(rec)?t=222"))
        XCTAssertTrue(page.contains("From the recording"))
    }

    func testAnAbsurdTimeInTheSyncFileIsNoTime() throws {
        var o = try made()
        var c = cards(o)
        c[0]["t"] = 1e300
        o["cards"] = c
        let d = try XCTUnwrap(Deck(json: o))
        XCTAssertFalse(CardPage.html(d.studyCards[0], side: .back, deck: d, design: Design(), marginInstalled: true).contains("dynnx-margin"))
    }

    func testOnlyTheCardPagesOwnLinkOpensMargin() throws {
        let ok = URL(string: "dynnx-margin://recording/\(rec)?t=222")!
        XCTAssertEqual(CardPage.navigation(to: ok, linkActivated: true), .openOutside(ok))
        XCTAssertEqual(CardPage.navigation(to: ok, linkActivated: false), .cancel, "a tap only")
        XCTAssertTrue(MarginLink.isRecordingURL(try XCTUnwrap(MarginLink.recordingURL(deckId: id, t: nil))))
        for bad in ["dynnx-margin://recording/\(rec)?t=", "dynnx-margin://recording/\(rec)?t=1&x=2", "dynnx-margin://recording/\(rec)?t=1234567",
                    "dynnx-margin://recording/\(rec)/x", "dynnx-margin://recording/\(rec.uppercased())", "dynnx-margin://delete/\(rec)",
                    "dynnx-margin://recording/", "dynnx-margin:recording/\(rec)", "margin://recording/\(rec)", "dynnx-margin://recording/\(rec)#x",
                    "dynnx-margin://recording/\(rec)?t=1?t=2", "dynnx-cuedeck://deck/\(rec)"] {
            XCTAssertEqual(CardPage.navigation(to: URL(string: bad), linkActivated: true), .cancel, bad)
        }
    }

    func testAMarginLinkInCardTextLosesItsAddress() {
        let c = Card(id: "c", type: .basic, front: "q", back: "<a href=\"dynnx-margin://recording/\(rec)?t=1\">tap</a>")
        let page = CardPage.html(StudyCard(card: c, ord: 0, deckId: "set1"), side: .back, deck: nil, design: Design(), marginInstalled: true)
        XCTAssertTrue(page.contains("<a>tap</a>"))
        XCTAssertFalse(page.contains("dynnx-margin"))
    }

    // MARK: Ids and URLs

    func testRecordingFromADeckId() {
        XCTAssertEqual(MarginLink.recording(deckId: id), rec)
        XCTAssertEqual(MarginLink.recording(deckId: "mv-" + id), rec)
        for other in ["ios-" + rec, "ios-margin-", "ios-margin-x", id + "-1", "mv-ios-" + rec, "mv-mv-" + id, rec, ""] {
            XCTAssertNil(MarginLink.recording(deckId: other), other)
        }
        XCTAssertNil(MarginLink.recordingURL(deckId: "ios-" + rec, t: 1))
    }

    func testDeckLink() {
        XCTAssertEqual(MarginLink.deckLink(URL(string: "dynnx-cuedeck://deck/\(rec)")!), rec)
        for bad in ["dynnx-cuedeck://deck/", "dynnx-cuedeck://deck", "dynnx-cuedeck://deck/\(rec)/x", "dynnx-cuedeck://deck/x/\(rec)", "dynnx-cuedeck://other/\(rec)",
                    "dynnx-cuedeck:\(rec)", "dynnx-margin://deck/\(rec)", "https://deck/\(rec)", "dynnx-cuedeck://deck/%2e%2e", "dynnx-cuedeck://deck/\(rec.uppercased())"] {
            XCTAssertNil(MarginLink.deckLink(URL(string: bad)!), bad)
        }
    }

    // MARK: Status (2.6)

    func status(_ decks: [Deck], _ reviews: [String: Review] = [:], _ exams: [String: Exam] = [:], now: Double? = nil) throws -> [String: Any] {
        try object(XCTUnwrap(MarginLink.status(decks: decks, reviews: reviews, exams: exams, app: "1.9.0", now: now ?? sent + 100_000)))
    }

    func review(_ state: CardState, due: Double = 0, s: Double = 5, lapses: Int = 0, last: Double = 0) -> Review {
        var r = Review()
        r.state = state; r.due = due; r.s = s; r.lapses = lapses; r.last = last
        return r
    }

    func deckStatus(_ o: [String: Any]) -> [String: Any]? { (o["decks"] as? [String: Any])?[rec] as? [String: Any] }
    func cardStatus(_ o: [String: Any], _ key: String) -> [String: Any]? { (deckStatus(o)?["cards"] as? [String: Any])?[key] as? [String: Any] }

    func testStatusIsTheExample() throws {
        let o = PhoneDecks.deleteCard(try made(), card: qId, updated: now)
        let made = try status([XCTUnwrap(Deck(json: o))], [fId + "|0": review(.review, due: 1_797_300_000_000, lapses: 3, last: sent)],
                              [id: Exam(day: "2026-12-18", updated: now)])
        XCTAssertTrue(PhoneDecks.same(made, try object(fixture("margin-status"))), "\(made)")
    }

    func testStatusListsEveryCardAndWhichAreWeak() throws {
        let d = try XCTUnwrap(Deck(json: made()))
        func weak(_ r: Review) throws -> Bool? { cardStatus(try status([d], [fId + "|0": r]), fKey)?["weak"] as? Bool }
        let new = try XCTUnwrap(cardStatus(try status([d]), qKey))
        XCTAssertTrue(PhoneDecks.same(new, ["state": 0, "due": 0, "lapses": 0, "weak": false]))
        XCTAssertEqual(try weak(review(.review, s: 20.9, lapses: 1)), true)
        XCTAssertEqual(try weak(review(.review, s: 21, lapses: 1)), false)
        XCTAssertEqual(try weak(review(.relearning, s: 40, lapses: 1)), true)
        XCTAssertEqual(try weak(review(.review, s: 5)), false, "never missed")
    }

    func testStatusBringsReviewsForwardForATest() throws {
        let d = try XCTUnwrap(Deck(json: made()))
        let far = review(.review, due: sent + 60 * 86_400_000, last: sent)
        let exam = Exam(day: Exam.dayString(Date(timeIntervalSince1970: sent / 1000 + 10 * 86_400)), updated: now)
        let due = try XCTUnwrap(cardStatus(status([d], [fId + "|0": far], [id: exam]), fKey)?["due"] as? Double)
        XCTAssertEqual(due, exam.dueForTest([fId + "|0": far], ids: [fId + "|0"], now: sent)[fId + "|0"]?.due)
        XCTAssertLessThan(due, far.due)
        // A date that has passed or was removed changes nothing.
        for day in ["2020-01-01", ""] {
            let o = try status([d], [fId + "|0": far], [id: Exam(day: day, updated: now)])
            XCTAssertEqual(deckStatus(o)?["exam"] as? String, "")
            XCTAssertEqual(cardStatus(o, fKey)?["due"] as? Double, far.due)
        }
    }

    func testStatusOfMovedAndOtherDecks() throws {
        let live = try made()
        var moved = live
        moved["id"] = "mv-" + id
        moved["title"] = "In Chrome"
        moved["cards"] = cards(live) + [["id": "added-in-chrome", "front": "x", "back": "y"]]
        let l = try XCTUnwrap(Deck(json: live)), m = try XCTUnwrap(Deck(json: moved))
        let other = try XCTUnwrap(Deck(json: PhoneDecks.entry(id: "ios-" + rec, title: "Private", cards: [DraftCard(type: .basic, front: "a", back: "b")], updated: 1)))
        let o = try status([m, other])
        XCTAssertEqual(Array((o["decks"] as! [String: Any]).keys), [rec], "nothing about decks that aren't Margin's")
        XCTAssertEqual(deckStatus(o)?["state"] as? String, "moved")
        XCTAssertEqual(Set((deckStatus(o)?["cards"] as! [String: Any]).keys), [fKey, qKey])
        for both in [[m, l], [l, m]] { XCTAssertEqual(deckStatus(try status(both))?["state"] as? String, "live") }
        XCTAssertEqual((try status([other])["decks"] as? [String: Any])?.count, 0)
    }

    func testAStatusTooBigForMarginLeavesOutTheOldestDecks() throws {
        let many = (0..<100).map { i -> Deck in
            let r = String(format: "00000000-0000-4000-8000-%012d", i)
            let cards = (0..<300).map { Card(id: "ios-margin-\(r)-f-" + String(format: "00000000-0000-4000-8000-%012d", $0), type: .basic, front: "q", back: "a") }
            return Deck(id: "ios-margin-" + r, title: "L\(i)", deckName: "", source: Source(title: "", url: "", videoId: "", channel: ""), updated: Double(i), cards: cards)
        }
        let data = try XCTUnwrap(MarginLink.status(decks: many, reviews: [:], exams: [:], app: "1.9.0", now: now))
        XCTAssertLessThanOrEqual(data.count, 2_000_000)
        let left = try XCTUnwrap(object(data)["decks"] as? [String: Any])
        XCTAssertLessThan(left.count, 100)
        XCTAssertNotNil(left["00000000-0000-4000-8000-000000000099"])
        XCTAssertNil(left["00000000-0000-4000-8000-000000000000"])
    }
}
