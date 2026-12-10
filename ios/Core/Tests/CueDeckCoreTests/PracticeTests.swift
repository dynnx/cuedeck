import XCTest
@testable import CueDeckCore

// The cases of tests/practice.test.js, on the same deck: the iPhone's Practice.swift must grade,
// ask and score exactly like the extension's lib/practice.js.
final class PracticeTests: XCTestCase {
    static let deck = Deck(id: "d1", title: "Practice", deckName: "", source: Source(title: "", url: "", videoId: "", channel: ""),
                           updated: 0, cards: [
        Card(id: "a", type: .basic, front: "Capital of France?", back: "Paris"),
        Card(id: "b", type: .basic, front: "Capital of Spain?", back: "Madrid"),
        Card(id: "c", type: .basic, front: "Capital of Italy?", back: "Rome"),
        Card(id: "d", type: .basic, front: "Capital of Germany?", back: "Berlin"),
        Card(id: "e", type: .reversed, front: "mitochondria", back: "powerhouse of the cell"),
        Card(id: "f", type: .cloze, front: "The {{c1::heart}} pumps {{c2::blood}}.", back: ""),
        Card(id: "g", type: .basic, front: "Boiling point of water at sea level (°C)?", back: "100"),
        Card(id: "h", type: .basic, front: "Why do seasons happen?",
             back: "Because the axis of the Earth is tilted about 23.4 degrees relative to its orbital plane around the Sun."),
        Card(id: "i", type: .basic, front: "Q with own wrong", back: "Right one", wrong: ["Wrong one", "Other wrong"]),
    ])
    let items = Practice.items(PracticeTests.deck.studyCards)
    func byId(_ id: String) -> PracticeItem { items.first { $0.id == id }! }

    func testStudyCardsBecomePlainItems() {
        XCTAssertEqual(items.count, 11) // e both ways, f two gaps
        XCTAssertEqual(byId("a|0").prompt, "Capital of France?")
        XCTAssertEqual(byId("a|0").answer, "Paris")
        XCTAssertEqual(byId("e|1").prompt, "powerhouse of the cell")
        XCTAssertEqual(byId("e|1").answer, "mitochondria")
        XCTAssertEqual(byId("f|0").prompt, "The ___ pumps blood.")
        XCTAssertEqual(byId("f|0").answer, "heart")
        XCTAssertEqual(byId("f|1").prompt, "The heart pumps ___.")
        XCTAssertEqual(byId("f|1").answer, "blood")
        XCTAssertEqual(byId("i|0").wrong, ["Wrong one", "Other wrong"])
        XCTAssertEqual(byId("g|0").kind, .number)
    }

    func testFlippedSwapsSidesButNotCloze() {
        let f = Practice.flipped(byId("a|0"))
        XCTAssertEqual(f.prompt, "Paris")
        XCTAssertEqual(f.answer, "Capital of France?")
        XCTAssertTrue(f.flipped)
        XCTAssertEqual(Practice.flipped(byId("f|0")), byId("f|0"))
        // Drawn with its sides swapped; a two-way card's second side flips back to the first.
        XCTAssertEqual(f.displayCard.card.front, "Paris")
        XCTAssertEqual(Practice.flipped(byId("e|1")).displayCard.card.front, "mitochondria")
        XCTAssertEqual(byId("a|0").displayCard, byId("a|0").studyCard)
    }

    func testMultipleChoiceHasTheAnswerOnceAndNoRepeats() {
        for seed in 1..<30 {
            let r = Practice.rng(UInt64(seed))
            for it in items {
                let (options, correct) = Practice.choices(it, items, rand: r)
                XCTAssertTrue((2...4).contains(options.count), it.id)
                XCTAssertEqual(options[correct], it.answer)
                XCTAssertEqual(Set(options.map { $0.lowercased() }).count, options.count)
            }
        }
    }

    func testOwnWrongAnswersFirstAndNumberSlips() {
        XCTAssertEqual(Practice.wrongAnswers(byId("i|0"), items, n: 2), ["Wrong one", "Other wrong"])
        let w = Practice.wrongAnswers(byId("g|0"), items, n: 3)
        XCTAssertEqual(w.count, 3)
        for x in w { XCTAssertNotNil(x.range(of: #"^-?−?\d+$"#, options: .regularExpression), x) }
        // Capitals look like other capitals.
        let caps = Practice.wrongAnswers(byId("a|0"), items, n: 3)
        for x in caps { XCTAssertTrue(["Madrid", "Rome", "Berlin", "heart", "blood", "mitochondria", "Right one"].contains(x), x) }
    }

    func testTrueFalseIsHonest() {
        let r = Practice.rng(7)
        var t = 0, f = 0
        for _ in 0..<200 {
            let q = Practice.trueFalse(byId("a|0"), items, rand: r)
            if q.truth { t += 1; XCTAssertEqual(q.shown, "Paris") } else { f += 1; XCTAssertNotEqual(q.shown, "Paris") }
        }
        XCTAssertTrue(t > 60 && f > 60, "\(t)/\(f)")
    }

    func testGradingTypedAnswers() {
        func g(_ a: String, _ b: String) -> PracticeGrade.Result { Practice.grade(a, b).result }
        XCTAssertEqual(g("paris", "Paris"), .correct)
        XCTAssertEqual(g("  PARIS. ", "Paris"), .correct)
        XCTAssertEqual(g("Pariss", "Paris"), .almost)
        XCTAssertEqual(g("Pari", "Paris"), .almost)
        XCTAssertEqual(g("London", "Paris"), .wrong)
        XCTAssertEqual(g("", "Paris"), .wrong)
        XCTAssertEqual(g("the mitochondria", "mitochondria"), .correct)
        XCTAssertEqual(g("mitocondria", "mitochondria"), .almost)
        XCTAssertEqual(g("Sao Paulo", "São Paulo"), .correct)
        // Numbers must be exact.
        XCTAssertEqual(g("100", "100"), .correct)
        XCTAssertEqual(g("1,000", "1000"), .correct)
        XCTAssertEqual(g("101", "100"), .wrong)
        // Alternatives and asides.
        XCTAssertEqual(g("cat", "cat; feline"), .correct)
        XCTAssertEqual(g("feline", "cat / feline"), .correct)
        XCTAssertEqual(g("ATP", "ATP (adenosine triphosphate)"), .correct)
        // Short words: no typo tolerance below 4 letters.
        XCTAssertEqual(g("cot", "cat"), .wrong)
        // Long answers are checked by the person.
        XCTAssertEqual(g("the axis is tilted", byId("h|0").answer), .check)
        XCTAssertEqual(g(byId("h|0").answer, byId("h|0").answer), .correct)
        // "to" is folded away, accents too.
        XCTAssertEqual(g("go home", "to go home"), .correct)
        XCTAssertEqual(Practice.grade("Pariss", "Paris").matched, "Paris")
    }

    func testAcceptableAndDistance() {
        XCTAssertEqual(Practice.acceptable("x or y"), ["x or y", "x", "y"])
        XCTAssertEqual(Practice.distance("kitten", "sitting"), 3)
        XCTAssertEqual(Practice.distance("abc", "abc"), 0)
        XCTAssertGreaterThan(Practice.distance("aaaaaaaa", "bbbbbbbb", max: 2), 2)
        // A sentence with "or" in it is one answer.
        XCTAssertEqual(Practice.acceptable("one two three four five six seven eight or nine"), ["one two three four five six seven eight or nine"])
    }

    func testLearnChoiceThenWrittenMissesComeBackEndsMastered() {
        let small = items.filter { ["a|0", "b|0", "c|0", "d|0"].contains($0.id) }
        var s = LearnSession(items: small, roundSize: 3)
        XCTAssertTrue(s.startRound(Practice.rng(1)))
        XCTAssertEqual(s.queue.count, 3)
        let first = s.next!
        XCTAssertEqual(s.questionType(s.item(first)!), .mc)
        s.answer(first, right: false)
        XCTAssertTrue(s.queue.contains(first), "missed item comes back in the round")
        var guardN = 0
        while guardN < 200 {
            guardN += 1
            while let id = s.next {
                let t = s.questionType(s.item(id)!)
                if s.mastery[id] == 1 { XCTAssertEqual(t, .written) }
                s.answer(id, right: true)
            }
            if !s.startRound(Practice.rng(UInt64(guardN))) { break }
        }
        XCTAssertEqual(s.progress.mastered, 4)
        XCTAssertEqual(s.progress.fraction, 1)
        XCTAssertTrue(s.mastery.values.allSatisfy { $0 == Practice.mastered })
    }

    func testLearnMissedOnceOnlyAndMissedFirstNextRound() {
        let small = items.filter { ["a|0", "b|0", "c|0", "d|0"].contains($0.id) }
        var s = LearnSession(items: small, roundSize: 2)
        s.startRound(Practice.rng(3))
        let first = s.next!
        s.answer(first, right: false)
        let count = s.queue.filter { $0 == first }.count
        XCTAssertEqual(count, 1)
        s.answer(first, right: false)
        XCTAssertFalse(s.queue.contains(first), "asked again once only")
        while let id = s.next { s.answer(id, right: true) }
        s.startRound(Practice.rng(4))
        XCTAssertEqual(s.inRound.first, first, "missed last round comes first")
    }

    func testLearnLongAnswersAreRecalledSavedMasteryKept() {
        var s = LearnSession(items: items, saved: ["h|0": 1, "a|0": 5])
        XCTAssertEqual(s.mastery["a|0"], Practice.mastered)
        s.startRound(Practice.rng(2))
        XCTAssertEqual(s.questionType(byId("h|0")), .recall)
        XCTAssertEqual(s.summary.count, s.inRound.count)
        XCTAssertEqual(s.savedMastery["a|0"], 2)
        XCTAssertNil(s.savedMastery["b|0"])
    }

    func testLearnWithoutChoicesAsksWrittenOrRecall() {
        var s = LearnSession(items: items, types: LearnTypes(mc: false, tf: false, written: true))
        s.startRound(Practice.rng(1))
        XCTAssertEqual(s.questionType(byId("a|0")), .written)
        s = LearnSession(items: items, types: LearnTypes(mc: false, tf: true, written: false))
        XCTAssertEqual(s.questionType(byId("a|0")), .tf)
    }

    func testTestKindsInOrderCountsAddUpGrading() {
        let t = Practice.buildTest(items, count: 10, seed: 42)
        XCTAssertEqual(t.itemCount, 10)
        let order = t.questions.map(\.kind)
        let rank: [TestKind: Int] = [.tf: 0, .mc: 1, .written: 2, .match: 3]
        for i in 1..<order.count {
            XCTAssertTrue(rank[order[i]]! >= rank[order[i - 1]]! || order[i] == .written, "\(order)")
        }
        XCTAssertEqual(t.questions.map(\.n), Array(1...t.questions.count))
        // Same seed, same test.
        let key = { (q: TestQuestion) in q.items.map(\.id).joined(separator: ",") }
        XCTAssertEqual(Practice.buildTest(items, count: 10, seed: 42).questions.map(key), t.questions.map(key))
        // All right.
        let right: [TestResponse?] = t.questions.map { q in
            switch q.kind {
            case .mc: return .choice(q.correct)
            case .tf: return .truth(q.truth)
            case .match: return .match(q.items.map(\.answer))
            case .written: return .text(q.item.answer, mine: nil)
            }
        }
        let g = Practice.gradeTest(t, right)
        XCTAssertEqual(g.score, g.total)
        XCTAssertEqual(g.percent, 100)
        // All empty.
        XCTAssertEqual(Practice.gradeTest(t, []).score, 0)
    }

    func testTestOneKindAndCheckAndOverride() {
        let t = Practice.buildTest(items, count: 4, kinds: [.written], seed: 1)
        XCTAssertEqual(t.questions.count, 4)
        XCTAssertTrue(t.questions.allSatisfy { $0.kind == .written })
        let m = Practice.buildTest(items, count: 5, kinds: [.match], seed: 1)
        XCTAssertEqual(m.questions.count, 1)
        XCTAssertEqual(m.questions[0].items.count, 5)
        // A long answer graded by the person; a wrong one overridden.
        let long = Practice.buildTest([byId("h|0")], count: 1, kinds: [.written], seed: 1)
        XCTAssertEqual(Practice.gradeTest(long, [.text("tilted axis", mine: true)]).score, 1)
        XCTAssertEqual(Practice.gradeTest(long, [.text("tilted axis", mine: false)]).score, 0)
        let one = Practice.buildTest([byId("a|0")], count: 1, kinds: [.written], seed: 1)
        XCTAssertEqual(Practice.gradeTest(one, [.text("Lyon", mine: nil)]).score, 0)
        XCTAssertEqual(Practice.gradeTest(one, [.text("Lyon", mine: nil)], overrides: [0]).score, 1)
    }

    func testMatchBoard() {
        let tiles = Practice.matchBoard(items, rand: Practice.rng(3))
        XCTAssertEqual(tiles.count, 12)
        XCTAssertEqual(Set(tiles.map(\.id)).count, 6)
        let a = tiles[0]
        let b = tiles.first { $0.id == a.id && $0.side != a.side }
        XCTAssertTrue(Practice.isPair(a, b))
        XCTAssertFalse(Practice.isPair(a, a))
        XCTAssertEqual(Set(tiles.map(\.key)).count, 12)
    }

    func testSprintScoring() {
        XCTAssertEqual([0, 2, 3, 5, 6, 9, 10, 30].map(Practice.multiplier), [1, 1, 2, 2, 3, 3, 4, 4])
        XCTAssertEqual(Practice.sprintPoints(streak: 0, ms: 5000), 100)
        XCTAssertEqual(Practice.sprintPoints(streak: 0, ms: 0), 150)
        XCTAssertEqual(Practice.sprintPoints(streak: 10, ms: 5000), 400)
    }

    func testFlashcardsSortAndGoAgain() {
        let three = Array(items.prefix(3))
        var f = FlashSession(items: three)
        f.sort(three[0].id, know: true)
        f.sort(three[1].id, know: false)
        f.sort(three[2].id, know: false)
        XCTAssertEqual(f.pos, 3)
        XCTAssertTrue(f.nextPass())
        XCTAssertEqual(f.order, [three[1].id, three[2].id])
        XCTAssertEqual(f.pass, 2)
        f.sort(three[1].id, know: true)
        f.sort(three[2].id, know: true)
        XCTAssertFalse(f.nextPass())
    }

    func testSavedStateIsCleaned() throws {
        let json = #"{"learn":{"x":2,"y":0,"z":9},"starred":["a",3],"bestMatch":12000,"bestSprint":"x"}"#
        let p = try JSONDecoder().decode(PracticeRecord.self, from: Data(json.utf8))
        XCTAssertEqual(p.learn, ["x": 2, "z": 2])
        XCTAssertEqual(p.starred, ["a"])
        XCTAssertEqual(p.bestMatch, 12000)
        XCTAssertNil(p.bestSprint)
        let back = try JSONDecoder().decode(PracticeRecord.self, from: JSONEncoder().encode(p))
        XCTAssertEqual(back, p)
        XCTAssertTrue(Practice.keepBest(nil, 5, lowerIsBetter: true) == (5, false, true))
        XCTAssertTrue(Practice.keepBest(6, 5, lowerIsBetter: true) == (5, true, false))
        XCTAssertTrue(Practice.keepBest(6, 7, lowerIsBetter: false) == (7, true, false))
        XCTAssertTrue(Practice.keepBest(6, 5, lowerIsBetter: false) == (6, false, false))
    }

    /// The same seeds make the same test, board and Learn round as lib/practice.js (values printed by node).
    func testSeededOutputMatchesJavaScript() {
        let t = Practice.buildTest(items, count: 10, seed: 42)
        XCTAssertEqual(t.questions.map { "\($0.kind.rawValue) \($0.items.map(\.id).joined(separator: ","))" },
                       ["tf h|0", "tf a|0", "mc g|0", "mc c|0", "written i|0", "written d|0", "written b|0", "match e|1,f|1,e|0"])
        XCTAssertEqual(t.questions[0].shown, "powerhouse of the cell")
        XCTAssertFalse(t.questions[0].truth)
        XCTAssertEqual(t.questions[3].options, ["Madrid", "Paris", "Berlin", "Rome"])
        XCTAssertEqual(t.questions[3].correct, 3)
        XCTAssertEqual(t.questions[7].answers, ["powerhouse of the cell", "mitochondria", "blood"])
        XCTAssertEqual(Practice.matchBoard(items, rand: Practice.rng(3)).map(\.key),
                       ["c|0|p", "f|0|p", "c|0|a", "d|0|a", "b|0|a", "g|0|a", "f|0|a", "i|0|p", "d|0|p", "i|0|a", "g|0|p", "b|0|p"])
        var s = LearnSession(items: items)
        s.startRound(Practice.rng(11))
        XCTAssertEqual(s.queue, ["a|0", "b|0", "e|0", "c|0", "e|1", "f|0", "d|0"])
    }

    func testShuffleKeepsEveryItemAndRngMatchesJavaScript() {
        XCTAssertEqual(Practice.shuffle([1, 2, 3, 4, 5], Practice.rng(9)).sorted(), [1, 2, 3, 4, 5])
        // mulberry32(1) in JavaScript: 0.6270739405881613, 0.002735721180215478, 0.5274470399599522.
        let r = Practice.rng(1)
        XCTAssertEqual(r(), 0.6270739405881613, accuracy: 1e-15)
        XCTAssertEqual(r(), 0.002735721180215478, accuracy: 1e-15)
        XCTAssertEqual(r(), 0.5274470399599522, accuracy: 1e-15)
        // lib/util.js hash("abc") is "7aigaz" in base 36.
        XCTAssertEqual(String(Practice.hash32("abc"), radix: 36), "7aigaz")
    }
}
