import XCTest
@testable import CueDeckCore

final class PDFTextTests: XCTestCase {
    func testStripsRunningHeadersFootersAndPageNumbers() {
        let topics = ["Limits", "Continuity", "Derivatives", "Integrals"]
        let pages = (1...4).map { n in
            PageText(number: n, text: """
            MATH 151 · Calculus I · Week \(n)
            \(topics[n - 1])
            For \(topics[n - 1].lowercased()), the derivative measures the instan-
            taneous rate of change of a function.
            A second line about \(topics[n - 1].lowercased()).

            Prof. Rivera — Fall 2026
            \(n)
            """)
        }
        let out = PDFText.clean(pages)
        XCTAssertEqual(out.map(\.number), [1, 2, 3, 4], "page numbers kept for cards")
        for (i, p) in out.enumerated() {
            XCTAssertFalse(p.text.contains("MATH 151"), p.text)
            XCTAssertFalse(p.text.contains("Prof. Rivera"), p.text)
            XCTAssertFalse(p.text.hasSuffix("\(i + 1)"), p.text)
            XCTAssertTrue(p.text.hasPrefix(topics[i]), "a heading that changes per page is kept: \(p.text)")
            XCTAssertTrue(p.text.contains("instantaneous rate of change"), "hyphenation joined: \(p.text)")
            XCTAssertTrue(p.text.contains("of a function. A second line about"), "wrapped lines join into a paragraph")
        }
    }

    func testPageNumberShapesAndKeepsRealText() {
        for l in ["12", "- 12 -", "Page 3", "page 3 of 10", "3 / 10", "iv", "p. 7"] { XCTAssertTrue(PDFText.isPageNumber(l), l) }
        for l in ["12 apples", "Theorem 3", "x = 4", "Chapter 2: Limits"] { XCTAssertFalse(PDFText.isPageNumber(l), l) }
        // A single page: nothing counts as running, only the page number goes.
        let one = PDFText.clean([PageText(number: 1, text: "Limits\nA limit is the value a function approaches.\n1")])
        XCTAssertEqual(one[0].text, "Limits\n\nA limit is the value a function approaches.")
        // List items stay on their own lines; a dash between words is not hyphenation.
        let list = PDFText.clean([PageText(number: 1, text: "Rules:\n• power rule\n• chain rule\nwell-\nKnown")])
        XCTAssertEqual(list[0].text, "Rules:\n\n• power rule\n\n• chain rule well- Known")
    }

    func testTitle() {
        XCTAssertEqual(PDFText.title(metadata: "Calculus I: Limits", fileName: "x.pdf"), "Calculus I: Limits")
        XCTAssertEqual(PDFText.title(metadata: "Microsoft Word - notes.docx", fileName: "calc_notes-week3.pdf"), "calc notes week3")
        XCTAssertEqual(PDFText.title(metadata: nil, fileName: ".pdf"), "PDF notes")
    }

    func testChunksKeepPagesAndFit() {
        let para = String(repeating: "The chain rule differentiates a composition of functions. ", count: 30)
        let pages = (1...5).map { PageText(number: $0, text: para + "\n\n" + para) }
        let chunks = Chunker.chunks(pages, maxChars: 2500)
        XCTAssertGreaterThan(chunks.count, 1)
        for c in chunks {
            XCTAssertLessThanOrEqual(c.text.count, 2500)
            XCTAssertTrue(c.text.hasPrefix("[Page \(c.pages.lowerBound)]"))
        }
        XCTAssertEqual(chunks.first?.pages.lowerBound, 1)
        XCTAssertEqual(chunks.last?.pages.upperBound, 5)
        // Small pages share a chunk.
        let small = Chunker.chunks((1...3).map { PageText(number: $0, text: "Short page \($0).") }, maxChars: 2000)
        XCTAssertEqual(small.count, 1)
        XCTAssertEqual(small[0].pages, 1...3)
        XCTAssertTrue(small[0].text.contains("[Page 2]\nShort page 2."))
    }

    func testAmount() {
        XCTAssertLessThan(CardAmount.fewer.target(words: 600), CardAmount.normal.target(words: 600))
        XCTAssertLessThan(CardAmount.normal.target(words: 600), CardAmount.more.target(words: 600))
        XCTAssertEqual(CardAmount.normal.target(words: 10), 1)
    }
}

final class OfflineCardTests: XCTestCase {
    func testDefinitionSentencesBecomeClozes() {
        let pages = [
            PageText(number: 2, text: "A limit is the value that a function approaches as the input approaches some value. It is easy to see this on a graph. We start with examples."),
            PageText(number: 3, text: "The derivative of f at a is the slope of the tangent line at that point. Continuity means that the graph has no breaks or jumps. A point where the slope is zero is called a critical point."),
            PageText(number: 4, text: "A limit is the value approached again, repeated on this page. This is not a definition at all, really."),
        ]
        let cards = DefinitionCards.make(pages)
        let fronts = cards.map(\.front)
        XCTAssertTrue(fronts.contains("A {{c1::limit}} is the value that a function approaches as the input approaches some value."), "\(fronts)")
        XCTAssertTrue(fronts.contains("The {{c1::derivative of f at a}} is the slope of the tangent line at that point."), "\(fronts)")
        XCTAssertTrue(fronts.contains("{{c1::Continuity}} means that the graph has no breaks or jumps."), "\(fronts)")
        XCTAssertTrue(fronts.contains("A point where the slope is zero is called a {{c1::critical point}}."), "\(fronts)")
        XCTAssertEqual(cards.count, 4, "no pronoun subjects, no duplicate term: \(fronts)")
        XCTAssertTrue(cards.allSatisfy { $0.type == .cloze })
        XCTAssertEqual(cards.first { $0.front.contains("Continuity") }?.page, 3)
        XCTAssertEqual(Card(id: "x", type: .cloze, front: cards[0].front).ords, [0])
    }

    func testHeadingsStaySeparate() {
        let pages = PDFText.clean([PageText(number: 1, text: "MATH 151\n1. Limits\nA limit is the value that a function approaches as x approaches a.\nPage 1 of 2"),
                                   PageText(number: 2, text: "MATH 151\n2. Continuity\nContinuity means that the graph has no breaks or\njumps at a point.\nPage 2 of 2")])
        XCTAssertEqual(pages[0].text, "1. Limits\n\nA limit is the value that a function approaches as x approaches a.")
        XCTAssertEqual(pages[1].text, "2. Continuity\n\nContinuity means that the graph has no breaks or jumps at a point.")
        XCTAssertEqual(DefinitionCards.make(pages).map(\.front), ["A {{c1::limit}} is the value that a function approaches as x approaches a.",
                                                                   "{{c1::Continuity}} means that the graph has no breaks or jumps at a point."])
    }

    func testEscapesHTML() {
        let c = DefinitionCards.make([PageText(number: 1, text: "An inequality is a statement that a < b or a > b for two numbers.")])
        XCTAssertEqual(c.first?.front, "An {{c1::inequality}} is a statement that a &lt; b or a &gt; b for two numbers.")
    }
}

final class CleanupTests: XCTestCase {
    func testTidyAndDedup() {
        XCTAssertNil(CardCleanup.tidy(DraftCard(type: .basic, front: "Calculus is about change.", back: "Yes")), "statement front dropped")
        XCTAssertNil(CardCleanup.tidy(DraftCard(type: .basic, front: "What is a limit?", back: "")))
        XCTAssertNil(CardCleanup.tidy(DraftCard(type: .basic, front: "What does the document say about limits?", back: "x")))
        let ok = CardCleanup.tidy(DraftCard(type: .basic, front: "Front: What is \\(\\frac{d}{dx} x^n\\)?", back: "\\(n x^{n-1}\\)",
                                            hint: "a power rule", extra: "0", tags: ["Power Rule", "calc"]))!
        XCTAssertEqual(ok.front, "What is \\(\\frac{d}{dx} x^n\\)?")
        XCTAssertEqual(ok.extra, "")
        XCTAssertEqual(ok.tags, ["power-rule", "calc"])
        let leak = CardCleanup.tidy(DraftCard(type: .cloze, front: "The {{c1::chain rule}} handles compositions.", hint: "the chain rule"))!
        XCTAssertEqual(leak.hint, "", "a hint that contains the answer is removed")
        XCTAssertEqual(CardCleanup.tidy(DraftCard(type: .basic, front: "Find \\(\\lim_{x\\to 2} x^2\\)", back: "4"))?.type, .basic)

        let cards = [DraftCard(type: .basic, front: "What is the power rule?", back: "a"),
                     DraftCard(type: .basic, front: "What is the power rule ?", back: "b"),
                     DraftCard(type: .basic, front: "What is the chain rule?", back: "c")]
        XCTAssertEqual(CardDedup.unique(cards).map(\.back), ["a", "c"])
    }
}

final class PhoneDeckTests: XCTestCase {
    let day = 86_400_000.0

    func deck(_ id: String, _ updated: Double, title: String = "Calc notes") -> [String: Any] {
        PhoneDecks.entry(id: id, title: title, cards: [DraftCard(type: .basic, front: "What is a limit?", back: "A value approached", page: 12)], updated: updated)
    }

    func testEntryShapeAndDisplay() throws {
        let e = deck("ios-1", 100)
        XCTAssertEqual(e["origin"] as? String, "iphone")
        XCTAssertEqual(e["deck"] as? String, "CueDeck::Calc notes")
        let src = e["source"] as! [String: Any]
        XCTAssertEqual(src as NSDictionary, ["title": "Calc notes", "url": "", "videoId": "", "channel": "", "kind": "pdf"] as NSDictionary)
        let card = (e["cards"] as! [[String: Any]])[0]
        XCTAssertTrue(card["t"] is NSNull)
        XCTAssertEqual(card["page"] as? Int, 12)
        XCTAssertEqual(card["id"] as? String, "ios-1-1")
        // Survives JSON and reads back as a deck with the page and source kind.
        let data = try JSONSerialization.data(withJSONObject: e)
        let d = try XCTUnwrap(Deck(json: try JSONSerialization.jsonObject(with: data) as! [String: Any]))
        XCTAssertTrue(d.isPhoneDeck)
        XCTAssertEqual(d.origin, "iphone")
        XCTAssertEqual(d.cards[0].page, 12)
        XCTAssertNil(d.cards[0].t)
        let back = CardPage.html(d.studyCards[0], side: .back, deck: d, design: Design())
        XCTAssertTrue(back.contains("From Calc notes, p. 12"), back)
        XCTAssertFalse(back.contains("<a class=\"source\""))
        XCTAssertNil(CardPage.momentURL(d.source, t: nil))
    }

    func testBrowserPDFDeck() throws {
        // The extension's PDF decks: source { title, kind: "pdf", pages }, no origin, cards with page and t: null.
        let o: [String: Any] = ["id": "set-pdf", "title": "Organic chemistry", "deck": "CueDeck::Organic chemistry", "updated": 1,
                                "source": ["title": "Organic chemistry", "kind": "pdf", "pages": 40],
                                "cards": [["id": "c1", "type": "basic", "front": "What is a chiral centre?", "back": "An atom with four different groups", "t": NSNull(), "page": 7]]]
        let d = try XCTUnwrap(Deck(json: o))
        XCTAssertFalse(d.isPhoneDeck, "browser PDF decks can't be deleted on the phone")
        XCTAssertEqual(d.origin, "")
        let back = CardPage.html(d.studyCards[0], side: .back, deck: d, design: Design())
        XCTAssertTrue(back.contains("From Organic chemistry, p. 7"), back)
        XCTAssertFalse(back.contains("href="))
        // Phone merges never touch it.
        let m = PhoneDecks.merge(local: [:], remoteDecks: ["set-pdf": o], now: 10)
        XCTAssertTrue(m.phone.isEmpty)
        XCTAssertEqual(m.decks["set-pdf"] as? NSDictionary, o as NSDictionary)
    }

    func testMergeNewerWinsAndBrowserDecksUntouched() {
        let browser: [String: Any] = ["set-1": ["id": "set-1", "updated": 1, "cards": [["id": "c", "front": "Q?", "back": "A"]]]]
        var remote = browser
        remote["ios-a"] = deck("ios-a", 200, title: "Remote newer")
        remote["ios-b"] = deck("ios-b", 50, title: "Remote older")
        remote["ios-c"] = deck("ios-c", 70, title: "Other phone")
        let local: [String: [String: Any]] = ["ios-a": deck("ios-a", 100, title: "Local older"),
                                              "ios-b": deck("ios-b", 150, title: "Local newer"),
                                              "ios-d": deck("ios-d", 10, title: "Only here")]
        let m = PhoneDecks.merge(local: local, remoteDecks: remote, now: 1000)
        XCTAssertEqual(m.phone["ios-a"]?["title"] as? String, "Remote newer")
        XCTAssertEqual(m.phone["ios-b"]?["title"] as? String, "Local newer")
        XCTAssertEqual(m.phone["ios-c"]?["title"] as? String, "Other phone", "decks from another iPhone come in")
        XCTAssertEqual(m.phone["ios-d"]?["title"] as? String, "Only here")
        XCTAssertEqual(Set(m.decks.keys), ["set-1", "ios-a", "ios-b", "ios-c", "ios-d"])
        XCTAssertEqual((m.decks["set-1"] as! NSDictionary), (browser["set-1"] as! NSDictionary))
        // A local deck that happens to use a browser id is never written over a browser deck.
        let m2 = PhoneDecks.merge(local: ["set-1": deck("set-1", 9999)], remoteDecks: browser, now: 1000)
        XCTAssertEqual((m2.decks["set-1"] as! NSDictionary), (browser["set-1"] as! NSDictionary))
    }

    func testTombstones() {
        let now = 100 * day
        // Deleting on the phone (newer) removes the remote deck; a tie goes to the tombstone.
        var m = PhoneDecks.merge(local: ["ios-a": PhoneDecks.tombstone(id: "ios-a", updated: now)],
                                 remoteDecks: ["ios-a": deck("ios-a", now - 1)], now: now)
        XCTAssertEqual(m.decks["ios-a"] as? NSDictionary, ["id": "ios-a", "updated": now, "deleted": true] as NSDictionary)
        m = PhoneDecks.merge(local: ["ios-a": deck("ios-a", now - 5)], remoteDecks: ["ios-a": PhoneDecks.tombstone(id: "ios-a", updated: now - 5)], now: now)
        XCTAssertEqual(m.phone["ios-a"]?["deleted"] as? Bool, true)
        // A deck edited after the deletion elsewhere comes back.
        m = PhoneDecks.merge(local: ["ios-a": deck("ios-a", now - 1)], remoteDecks: ["ios-a": PhoneDecks.tombstone(id: "ios-a", updated: now - 2)], now: now)
        XCTAssertNil(m.phone["ios-a"]?["deleted"])
        // Tombstones older than 30 days are dropped on both sides.
        m = PhoneDecks.merge(local: ["ios-old": PhoneDecks.tombstone(id: "ios-old", updated: now - 31 * day)],
                             remoteDecks: ["ios-old": PhoneDecks.tombstone(id: "ios-old", updated: now - 31 * day)], now: now)
        XCTAssertNil(m.phone["ios-old"])
        XCTAssertNil(m.decks["ios-old"])
        // Deleted decks don't show.
        let doc = SyncDoc(raw: ["format": "cuedeck-sync", "decks": ["ios-x": deck("ios-x", 1)]])
        XCTAssertEqual(PhoneDecks.visible(doc: doc, phone: [:]).map(\.id), ["ios-x"])
        XCTAssertEqual(PhoneDecks.visible(doc: doc, phone: ["ios-x": PhoneDecks.tombstone(id: "ios-x", updated: 2)]).map(\.id), [])
    }
}

final class SpokenMathTests: XCTestCase {
    func testSpokenMathBecomesSymbols() {
        XCTAssertEqual(SpokenMath.symbols("The limit of (x squared minus 4) over (x minus 2) as x approaches 2 equals 4."),
                       "The limit of (x^2 - 4)/(x - 2) as x approaches 2 equals 4.")
        XCTAssertEqual(SpokenMath.symbols("the derivative of x cubed is 3 x squared"), "the derivative of x^3 is 3 x^2")
        XCTAssertEqual(SpokenMath.symbols("x to the power n"), "x^n")
        XCTAssertEqual(SpokenMath.symbols("square root of x"), "√x")
        // Prose stays.
        let prose = "The area over the interval grows (as the economy grows, minus the cost)."
        XCTAssertEqual(SpokenMath.symbols(prose), prose)
    }

    func testLatexEscapesAreRepaired() {
        XCTAssertEqual(SpokenMath.repairLatexEscapes("\u{08}oxed{x} and \u{0C}rac{a}{b}, x \times y, x \to 1, a \neq b"),
                       "\\boxed{x} and \\frac{a}{b}, x \\times y, x \\to 1, a \\neq b")
        XCTAssertEqual(SpokenMath.repairLatexEscapes("line one\nline two"), "line one\nline two")
    }

    func testBrokenClozeIsDropped() {
        XCTAssertNil(CardCleanup.tidy(DraftCard(type: .cloze, front: "The derivative of x^n is {{c1::power}} times x to the {{c2::exponent} minus 1}}.")))
    }

    func testClozeEndingInBraceGetsASpace() {
        let c = CardCleanup.tidy(DraftCard(type: .cloze, front: "The power rule: the derivative of x^n is {{c1::nx^{n-1}}}."))
        XCTAssertEqual(c?.front, "The power rule: the derivative of x^n is {{c1::nx^{n-1} }}.")
    }
}
