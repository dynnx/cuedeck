import XCTest
@testable import CueDeckCore

/// Card text and diagrams from the sync file (other devices write it) can't load, run or
/// navigate anything in the card web view.
final class CardHTMLTests: XCTestCase {
    static let evil = [
        "<img src=x onerror=alert(1) ",
        "<scr<script>ipt>alert(1)</script>",
        "<<img src=x onerror=alert(1)>",
        "<a href=\"javascript:alert(1)\">x</a>",
        "<a href=\"https://ok.example/\"onmouseover=\"alert(1)\">x</a>",
        "<meta http-equiv=\"refresh\" content=\"0;url=https://evil.example/\">",
        "<form action=\"https://evil.example/\"><input name=key></form>",
        "<style>body{background:url(https://evil.example/)}</style>",
        "<img src=\"https://evil.example/pixel.gif\">",
        "<iframe src=\"https://evil.example/\"></iframe>",
        "<svg><foreignObject><img src=x onerror=alert(1)></foreignObject></svg>",
        "<link rel=stylesheet href=\"https://evil.example/x.css\">",
    ]

    /// A tag with an event handler, a meta/form/link/style/iframe, or an address outside the card.
    func assertInert(_ html: String, _ what: String, file: StaticString = #filePath, line: UInt = #line) {
        for bad in [#"<[a-zA-Z][^>]*\son[a-z]+\s*="#, #"<(meta|form|input|link|style|iframe|object|embed|foreignobject|script|base)\b"#,
                    #"<[a-zA-Z][^>]*(javascript:|evil\.example|url\()"#] {
            XCTAssertNil(html.range(of: bad, options: [.regularExpression, .caseInsensitive]), "\(what): \(html)", file: file, line: line)
        }
    }

    func testSanitizeMatchesTheExtension() {
        XCTAssertEqual(CardHTML.sanitize("<b onclick=\"x()\">bold</b><script>x</script><a href=\"https://a.b\" onclick=\"y\">l</a><a href=\"javascript:z\">j</a>"),
                       "<b>bold</b><a href=\"https://a.b\">l</a><a>j</a>")
        XCTAssertEqual(CardHTML.sanitize("<img src=\"data:image/png;base64,AA\" onerror=\"x\">"), "<img src=\"data:image/png;base64,AA\">")
        XCTAssertEqual(CardHTML.sanitize("<img src=x onerror=alert(1) "), "&lt;img src=x onerror=alert(1) ")
        XCTAssertEqual(CardHTML.sanitize("a < b and <b>bold</b>"), "a &lt; b and <b>bold</b>")
        let ok = "<b>x</b> <i>y</i><br><table><tr><td>1</td></tr></table> {{c1::a::h}} \\(x^2\\)"
        XCTAssertEqual(CardHTML.sanitize(ok), ok)
        for s in Self.evil {
            let out = CardHTML.sanitize(s)
            assertInert(out, s)
            assertInert(out + "</span></div>", s) // joined with what the page puts after it
            XCTAssertEqual(CardHTML.sanitize(out), out, "idempotent: \(s)")
        }
    }

    func testCardPageWithHostileCardLoadsAndRunsNothing() {
        let evil = Self.evil.joined(separator: " ")
        let card = Card(id: "c", type: .cloze, front: "What is {{c1::ATP}}? {{c2::<img src=x onerror=alert(1) }}",
                        back: evil, hint: evil, extra: evil, context: evil, tags: ["<b>t</b>"], diagram: evil + "<svg onload=alert(1)><image href=\"https://evil.example/a.png\"/></svg>")
        let basic = Card(id: "b", type: .basic, front: evil, back: evil, hint: evil, extra: evil, diagram: evil)
        for c in [StudyCard(card: card, ord: 0, deckId: "d"), StudyCard(card: card, ord: 1, deckId: "d"), StudyCard(card: basic, ord: 0, deckId: "d")] {
            for side in [CardPage.Side.front, .back] {
                let html = CardPage.html(c, side: side, deck: nil, design: Design(), hint: true)
                let body = String(html[html.range(of: "<body")!.lowerBound...])
                assertInert(body, "\(c.card.id) \(side)")
                XCTAssertTrue(html.contains("img-src data:;"), "pictures only from data URLs")
            }
        }
        // The card still reads.
        let front = CardPage.html(StudyCard(card: card, ord: 0, deckId: "d"), side: .front, deck: nil, design: Design())
        XCTAssertNil(CardPage.html(StudyCard(card: card, ord: 0, deckId: "d"), side: .front, deck: nil, design: Design())
            .range(of: #"<img src=x onerror"#), "the open tag before the gap stays text")
        XCTAssertTrue(front.contains("What is"))
        XCTAssertTrue(front.contains("&lt;img src=x onerror=alert(1) "))
    }

    func testRealDiagramsAreKeptAsDrawn() throws {
        let url = try XCTUnwrap(Bundle.module.url(forResource: "diagrams", withExtension: "json", subdirectory: "Fixtures"))
        let list = try XCTUnwrap(try JSONSerialization.jsonObject(with: Data(contentsOf: url)) as? [String])
        XCTAssertGreaterThanOrEqual(list.count, 9)
        for d in list { XCTAssertEqual(CardHTML.sanitizeDiagram(d), d) }
        // The diagram in the sync fixture, as a browser wrote it.
        let sample = try XCTUnwrap(Bundle.module.url(forResource: "sync-sample", withExtension: "json", subdirectory: "Fixtures"))
        let doc = try SyncDoc(data: Data(contentsOf: sample))
        let drawn = doc.decks.flatMap(\.cards).map(\.diagram).filter { !$0.isEmpty }
        XCTAssertFalse(drawn.isEmpty)
        for d in drawn { XCTAssertEqual(CardHTML.sanitizeDiagram(d), d) }
    }

    func testHostileDiagramsAreCleaned() {
        let cases = [
            "<svg onload=\"alert(1)\" viewBox=\"0 0 1 1\"><rect x=\"1\" fill=\"url(https://evil.example/p)\" style=\"background:url(https://evil.example/c)\"/></svg>",
            "<svg><foreignObject><div>hi</div></foreignObject><image href=\"https://evil.example/i.png\"/><use href=\"https://evil.example/s.svg#a\"/></svg>",
            "<svg><a href=\"javascript:alert(1)\"><text>t</text></a><script>alert(1)</script><style>@import 'https://evil.example/x.css';</style></svg>",
            "<svg><rect style=\"fill:re\\64\"/><path transform=\"rotate(1) url(x)\" d=\"M0,0\"/><text xmlns=\"https://evil.example/\">x</text></svg>",
            "<figure><meta http-equiv=\"refresh\" content=\"0;url=https://evil.example/\"><svg><rect x=\"0\" ",
        ]
        for c in cases {
            let out = CardHTML.sanitizeDiagram(c)
            assertInert(out, c)
            assertInert(out + "</div>", c)
            XCTAssertFalse(out.contains("\\64"), out)
        }
        XCTAssertEqual(CardHTML.sanitizeDiagram("<svg><rect x=\"1\" onclick=\"x\" fill=\"#0a84ff\"/><text x=\"2\">a &lt; b</text></svg>"),
                       "<svg><rect x=\"1\" fill=\"#0a84ff\"/><text x=\"2\">a &lt; b</text></svg>")
    }

    func testOnlyTheCardPageLoads() {
        XCTAssertEqual(CardPage.navigation(to: URL(string: "about:blank"), linkActivated: false), .load)
        // A <meta http-equiv="refresh"> or a script-less redirect: never.
        XCTAssertEqual(CardPage.navigation(to: URL(string: "https://evil.example/"), linkActivated: false), .cancel)
        XCTAssertEqual(CardPage.navigation(to: URL(string: "data:text/html,hi"), linkActivated: false), .cancel)
        XCTAssertEqual(CardPage.navigation(to: URL(string: "about:srcdoc"), linkActivated: false), .cancel)
        XCTAssertEqual(CardPage.navigation(to: nil, linkActivated: false), .cancel)
        // A tapped link opens in Safari when it is a web page.
        let yt = URL(string: "https://www.youtube.com/watch?v=x")!
        XCTAssertEqual(CardPage.navigation(to: yt, linkActivated: true), .openOutside(yt))
        XCTAssertEqual(CardPage.navigation(to: URL(string: "javascript:alert(1)"), linkActivated: true), .cancel)
        XCTAssertEqual(CardPage.navigation(to: URL(string: "tel:123"), linkActivated: true), .cancel)
    }
}
