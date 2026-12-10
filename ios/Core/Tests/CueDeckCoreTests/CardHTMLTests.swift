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

    /// The cases extension/lib/util.js sanitizeHtml passes too (tests/card-text.test.js): both
    /// sanitizers give the same HTML for the same card text.
    func testSharedCardTextCases() throws {
        let url = try XCTUnwrap(Bundle.module.url(forResource: "card-text", withExtension: "json", subdirectory: "Fixtures"))
        let cases = try XCTUnwrap(try JSONSerialization.jsonObject(with: Data(contentsOf: url)) as? [[String: String]])
        XCTAssertGreaterThanOrEqual(cases.count, 50)
        for c in cases {
            let input = try XCTUnwrap(c["input"]), output = try XCTUnwrap(c["output"])
            let out = CardHTML.sanitize(input)
            XCTAssertEqual(out, output, input)
            XCTAssertEqual(CardHTML.sanitize(out), out, "idempotent: \(input)")
            assertInert(out + "</span></div>", input)
        }
    }

    static let mathText = [
        "If \\(a<b\\) and \\(b<c\\), then \\(a<c\\). So for every x>y the claim holds.",
        "The interval $$0<x<1$$ is open; $$|x-a|<\\delta \\implies |f(x)-L|<\\varepsilon$$",
        "\\[ \\sum_{i<n} a_i < \\sum_{i<n} b_i \\] whenever a<b termwise",
        "Solve $x^2<4$: the answer is $-2<x<2$.",
        "a<b and c>d",
        "x<y>z",
        "if n<i then n-i<0, and i>n",
        "p<q and q>r, so p<r",
        "For 0<b<1 the series converges; for b>1 it does not.",
        "Is 2<3? Yes, and 3>2. <b is not bold> here",
    ]

    func testMathCardTextSurvivesExactly() {
        for s in Self.mathText {
            let out = CardHTML.sanitize(s)
            XCTAssertFalse(out.contains("<") || out.contains(">"), "no tag made from: \(s) → \(out)")
            XCTAssertEqual(out.replacingOccurrences(of: "&lt;", with: "<").replacingOccurrences(of: "&gt;", with: ">"), s)
        }
        XCTAssertEqual(CardHTML.sanitize("<b>bold</b> and 2<3"), "<b>bold</b> and 2&lt;3")
    }

    func testMathGetsItsTeXAfterSanitizing() {
        var seen: [(String, Bool)] = []
        let tex: (String, Bool) -> String? = { t, d in seen.append((t, d)); return "<math>M</math>" }
        let html = MathText.render(CardHTML.sanitize("If \\(a<b\\) then x>y, and $$0<x<1$$ <b>always</b>"), tex: tex)
        XCTAssertEqual(html, "If <math>M</math> then x&gt;y, and <math>M</math> <b>always</b>")
        XCTAssertEqual(seen.map(\.0), ["a<b", "0<x<1"])
        XCTAssertEqual(seen.map(\.1), [false, true])
        // The card page: question and answer keep the LaTeX for the renderer.
        let card = Card(id: "m", type: .basic, front: "When is \\(a<b\\) and x>y?", back: "\\[0<i<n\\] for <i>each</i> i")
        let back = CardPage.html(StudyCard(card: card, ord: 0, deckId: "d"), side: .back, deck: nil, design: Design())
        XCTAssertTrue(back.contains("When is \\(a&lt;b\\) and x&gt;y?"), back)
        XCTAssertTrue(back.contains("\\[0&lt;i&lt;n\\] for <i>each</i> i"), back)
        let cloze = Card(id: "c", type: .cloze, front: "For {{c1::\\(0<x<1\\)}} it converges")
        let answer = CardPage.html(StudyCard(card: cloze, ord: 0, deckId: "d"), side: .back, deck: nil, design: Design())
        XCTAssertTrue(answer.contains("\\(0&lt;x&lt;1\\)"), answer)
        // Anki's text import keeps the LaTeX as written (Anki's MathJax reads &lt; as <).
        let tsv = QuizExport.anki([card], deckName: "D")
        XCTAssertTrue(tsv.contains("When is \\(a&lt;b\\) and x&gt;y?\t\\[0&lt;i&lt;n\\] for <i>each</i> i"), tsv)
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
