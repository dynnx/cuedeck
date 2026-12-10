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

// A browser over the file's size limit leaves out the pictures of whole decks, phone decks included,
// and marks them `imagesDropped` (fitDoc in sync.js). The phone must not put them back on every sync.
extension SyncTests {
    func testPicturesABrowserLeftOutStayOutOfTheFileUntilTheDeckChanges() async throws {
        let pic = "data:image/jpeg;base64,AAAA"
        func deck(_ updated: Double, front: String = "Label part A") -> [String: Any] {
            PhoneDecks.entry(id: "ios-p", title: "Cells", cards: [DraftCard(type: .basic, front: front, back: "Nucleus", page: 2,
                                                                             image: pic, imageFront: true)], updated: updated)
        }
        var dropped = deck(50)
        dropped["cards"] = (dropped["cards"] as! [[String: Any]]).map { var c = $0; c.removeValue(forKey: "image"); return c }
        dropped["imagesDropped"] = true
        let gh = MockGitHub()
        let text = String(decoding: try file(["ios-p": dropped]).data(), as: UTF8.self)
        gh.gists = [["id": "g", "files": [GistClient.file: ["content": text]]]]
        let client = GistClient(token: "t", http: gh)

        // Same deck: the file keeps its copy, the phone keeps its pictures, nothing is written.
        for now in [60.0, 70] {
            let res = try await SyncEngine.sync(client: client, gistId: "g", local: [:], phone: ["ios-p": deck(50)], now: now)
            XCTAssertFalse(res.wrote)
            XCTAssertEqual(((res.phone["ios-p"]?["cards"] as? [[String: Any]])?.first)?["image"] as? String, pic)
            let shown = PhoneDecks.visible(doc: try XCTUnwrap(res.doc), phone: res.phone, now: now)
            XCTAssertEqual(shown.first?.cards.first?.image, pic, "the phone still shows its own picture")
            XCTAssertTrue(shown.first?.cards.first?.imageFront ?? false)
        }
        let m = PhoneDecks.merge(local: ["ios-p": deck(50)], remoteDecks: ["ios-p": dropped], now: 60)
        XCTAssertTrue(PhoneDecks.same(m.decks, ["ios-p": dropped]))

        // A deck that changed on the phone goes out whole again.
        let res = try await SyncEngine.sync(client: client, gistId: "g", local: [:], phone: ["ios-p": deck(80, front: "Label part B")], now: 90)
        XCTAssertTrue(res.wrote)
        let out = try XCTUnwrap((try written(gh).raw["decks"] as? [String: Any])?["ios-p"] as? [String: Any])
        XCTAssertNil(out["imagesDropped"])
        XCTAssertEqual(((out["cards"] as? [[String: Any]])?.first)?["image"] as? String, pic)
    }
}
