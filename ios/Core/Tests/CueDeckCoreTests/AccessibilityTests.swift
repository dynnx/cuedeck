import XCTest
@testable import CueDeckCore

// Card pages and labels for Dynamic Type and VoiceOver.
final class AccessibilityTests: XCTestCase {
    let min = 60_000.0, day = 86_400_000.0

    func testSpokenIntervals() {
        XCTAssertEqual(Scheduler.spokenLabel(ms: 30_000), "less than a minute")
        XCTAssertEqual(Scheduler.spokenLabel(ms: 1 * min), "1 minute")
        XCTAssertEqual(Scheduler.spokenLabel(ms: 10 * min), "10 minutes")
        XCTAssertEqual(Scheduler.spokenLabel(ms: 60 * min), "1 hour")
        XCTAssertEqual(Scheduler.spokenLabel(ms: 3 * day), "3 days")
        XCTAssertEqual(Scheduler.spokenLabel(ms: 45 * day), "1.5 months")
        XCTAssertEqual(Scheduler.spokenLabel(ms: 30 * day), "1 month")
        XCTAssertEqual(Scheduler.spokenLabel(ms: 730 * day), "2 years")
    }

    func testClozeGapIsSpokenOnTheCardOnly() {
        let text = "{{c1::Chlorophyll}} absorbs {{c2::red and blue::colours}} light"
        XCTAssertEqual(Cloze.render(text, n: 1, reveal: false, spoken: true),
                       "<span class=\"cloze gap\"><span class=\"sr\">blank</span><span aria-hidden=\"true\">…</span></span> absorbs red and blue light")
        XCTAssertEqual(Cloze.render(text, n: 2, reveal: false, spoken: true),
                       "Chlorophyll absorbs <span class=\"cloze gap\"><span class=\"sr\">blank, hint: </span>colours</span> light")
        let card = Card(id: "1", type: .cloze, front: text)
        let page = CardPage.html(StudyCard(card: card, ord: 0, deckId: "d"), side: .front, deck: nil, design: Design())
        XCTAssertTrue(page.contains("<span class=\"sr\">blank</span>"))
        XCTAssertTrue(page.contains(".sr {"))
        // Lists show the plain text, without the spoken word.
        XCTAssertEqual(CardPage.plain(Cloze.render(text, n: 1, reveal: false)), "… absorbs red and blue light")
    }

    func testPageFollowsTextSize() {
        let card = StudyCard(card: Card(id: "1", type: .basic, front: "Q", back: "A"), ord: 0, deckId: "d")
        let normal = CardPage.html(card, side: .back, deck: nil, design: Design())
        XCTAssertTrue(normal.contains("font-size: 21px"))
        XCTAssertTrue(normal.contains(".deck { font-size: 13px"))
        let big = CardPage.html(card, side: .back, deck: nil, design: Design(), textScale: 2)
        XCTAssertTrue(big.contains("font-size: 42px"))
        XCTAssertTrue(big.contains(".deck { font-size: 26px"))
        XCTAssertTrue(big.contains(".tags { margin-top: 14px; font-size: 24px"))
        let small = CardPage.html(card, side: .back, deck: nil, design: Design(), textScale: 0.9)
        XCTAssertTrue(small.contains("font-size: 18.9px"))
        XCTAssertEqual(CardPage.clampScale(10), 3.2)
        XCTAssertEqual(CardPage.clampScale(0.1), 0.8)
        XCTAssertEqual(CardPage.clampScale(.nan), 1)
    }
}
