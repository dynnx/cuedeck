import XCTest
@testable import CueDeckCore

// `imageSide: "front"` (docs/SYNC.md): the question needs the picture, so it's shown with it.
final class ImageSideTests: XCTestCase {
    let img = "data:image/jpeg;base64,AAAA"

    func card(_ o: [String: Any]) -> Card? {
        Card(json: ["id": "c1", "type": "basic", "front": "What does the diagram show?", "back": "A cell"].merging(o) { $1 })
    }

    func testReadsImageSideAndIgnoresItWhenMissingOrOdd() throws {
        XCTAssertTrue(try XCTUnwrap(card(["image": img, "imageSide": "front"])).imageFront)
        XCTAssertFalse(try XCTUnwrap(card(["image": img])).imageFront, "older files have no imageSide")
        XCTAssertFalse(try XCTUnwrap(card(["image": img, "imageSide": "back"])).imageFront)
        XCTAssertFalse(try XCTUnwrap(card(["image": img, "imageSide": 1])).imageFront)
        // Chrome sends imageSide even when the image stayed behind (over the file's image budget).
        let noImage = try XCTUnwrap(card(["imageSide": "front"]))
        XCTAssertFalse(noImage.imageFront)
        XCTAssertNil(noImage.image)
    }

    func testPhoneDeckRoundTrip() throws {
        let cards = [DraftCard(type: .basic, front: "Label A in the diagram?", back: "Nucleus", page: 2, image: img, imageFront: true),
                     DraftCard(type: .basic, front: "What is ATP?", back: "Energy carrier", image: img, imageFront: false),
                     DraftCard(type: .basic, front: "No picture", back: "x", imageFront: true)]
        let entry = PhoneDecks.entry(id: "ios-x", title: "Cells", cards: cards, updated: 5)
        let json = try JSONSerialization.data(withJSONObject: entry)
        let back = try XCTUnwrap(try JSONSerialization.jsonObject(with: json) as? [String: Any])
        let raw = try XCTUnwrap(back["cards"] as? [[String: Any]])
        XCTAssertEqual(raw[0]["imageSide"] as? String, "front")
        XCTAssertNil(raw[1]["imageSide"])
        XCTAssertNil(raw[2]["imageSide"], "no imageSide without a picture")
        XCTAssertNil(raw[2]["image"])
        let deck = try XCTUnwrap(Deck(json: back))
        XCTAssertEqual(deck.cards.map(\.imageFront), [true, false, false])
        XCTAssertEqual(deck.cards[0].image, img)

        // Editing a card's text in place keeps its picture and side.
        let edited = PhoneDecks.editCard(back, card: "ios-x-1", front: "Which part is labeled A?", back: "Nucleus", hint: "", extra: "", updated: 9)
        let e = try XCTUnwrap(Deck(json: edited)).cards[0]
        XCTAssertEqual(e.front, "Which part is labeled A?")
        XCTAssertTrue(e.imageFront)
        XCTAssertEqual(e.image, img)
    }

    func testOverlayKeepsPictureSide() throws {
        let c = try XCTUnwrap(card(["image": img, "imageSide": "front"]))
        let deck = Deck(id: "set-1", title: "T", deckName: "CueDeck::T", source: Source(title: "", url: "", videoId: "", channel: ""),
                        updated: 10, cards: [c])
        let edits = ["set-1/c1": ["deck": "set-1", "card": "c1", "updated": 20.0, "back": "An animal cell"] as [String: Any]]
        let shown = CardEdits.overlay(deck, edits).cards[0]
        XCTAssertEqual(shown.back, "An animal cell")
        XCTAssertTrue(shown.imageFront)
        XCTAssertEqual(shown.image, img)
    }

    func testPageShowsPictureWithQuestion() throws {
        let design = Design()
        let front = try XCTUnwrap(card(["image": img, "imageSide": "front"]))
        let frontHTML = CardPage.html(StudyCard(card: front, ord: 0, deckId: "d"), side: .front, deck: nil, design: design)
        XCTAssertTrue(frontHTML.contains(img))
        XCTAssertTrue(frontHTML.contains("alt=\"Picture for the question\""))

        let backOnly = try XCTUnwrap(card(["image": img]))
        XCTAssertFalse(CardPage.html(StudyCard(card: backOnly, ord: 0, deckId: "d"), side: .front, deck: nil, design: design).contains(img))
        XCTAssertTrue(CardPage.html(StudyCard(card: backOnly, ord: 0, deckId: "d"), side: .back, deck: nil, design: design).contains(img))

        // Never on a cloze's front, as in Chrome.
        let cloze = try XCTUnwrap(Card(json: ["id": "c2", "type": "cloze", "front": "The {{c1::nucleus}} is labeled A.", "image": img, "imageSide": "front"]))
        XCTAssertFalse(CardPage.html(StudyCard(card: cloze, ord: 0, deckId: "d"), side: .front, deck: nil, design: design).contains(img))
        XCTAssertTrue(CardPage.html(StudyCard(card: cloze, ord: 0, deckId: "d"), side: .back, deck: nil, design: design).contains(img))
    }

    func testPageTextToleratesMissingNumbers() {
        let fig = FoundFigure(box: Box(x: 0.1, y: 0.1, w: 0.5, h: 0.3), labels: ["A"])
        let text = Figures.pageText(lines: [TextLine(box: Box(x: 0.1, y: 0.6, w: 0.5, h: 0.05), text: "Label the cell.")],
                                    figures: [fig, fig], numbers: [3])
        XCTAssertTrue(text.contains("[Figure 3: A]"))
        XCTAssertTrue(text.contains("[Figure 2: A]"))
    }
}
