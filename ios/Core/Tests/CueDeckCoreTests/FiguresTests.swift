import XCTest
@testable import CueDeckCore

/// A drawn page: paper with a soft shadow, dark bars where text lines are, and shapes.
private struct Page {
    let w = 300, h = 400
    var gray: [UInt8]
    var chroma: [UInt8]
    var lines: [TextLine] = []

    init() {
        gray = [UInt8](repeating: 0, count: 300 * 400)
        chroma = [UInt8](repeating: 0, count: 300 * 400)
        // Uneven light: brighter top left, darker bottom right.
        for y in 0..<h { for x in 0..<w { gray[y * w + x] = UInt8(235 - (x + y) / 14) } }
    }
    mutating func ink(_ x: Int, _ y: Int, _ v: UInt8 = 30) { if x >= 0, x < w, y >= 0, y < h { gray[y * w + x] = v } }
    /// A line of text: a dark bar, and Vision's line for it.
    mutating func text(_ s: String, x: Double, y: Double, width: Double) {
        let lh = 0.022
        for py in Int(y * Double(h))..<Int((y + lh) * Double(h)) {
            for px in Int(x * Double(w))..<Int((x + width) * Double(w)) where (px / 3) % 4 != 3 { ink(px, py) }
        }
        lines.append(TextLine(box: Box(x: x, y: y, w: width, h: lh), text: s))
    }
    mutating func rect(_ x0: Int, _ y0: Int, _ x1: Int, _ y1: Int) {
        for x in x0...x1 { ink(x, y0); ink(x, y0 + 1); ink(x, y1); ink(x, y1 - 1) }
        for y in y0...y1 { ink(x0, y); ink(x0 + 1, y); ink(x1, y); ink(x1 - 1, y) }
    }
    mutating func circle(_ cx: Int, _ cy: Int, _ r: Int) {
        for a in 0..<720 {
            let t = Double(a) * .pi / 360
            ink(cx + Int(Double(r) * cos(t)), cy + Int(Double(r) * sin(t)))
            ink(cx + Int(Double(r - 1) * cos(t)), cy + Int(Double(r - 1) * sin(t)))
        }
    }
    mutating func line(_ x0: Int, _ y0: Int, _ x1: Int, _ y1: Int) {
        let n = max(abs(x1 - x0), abs(y1 - y0))
        for i in 0...n { ink(x0 + (x1 - x0) * i / n, y0 + (y1 - y0) * i / n) }
    }
    func find() -> [FoundFigure] { Figures.find(width: w, height: h, gray: gray, chroma: chroma, text: lines) }
}

final class FiguresTests: XCTestCase {
    func testWorksheetWithADiagram() {
        var p = Page()
        p.text("Biology worksheet: the cell", x: 0.1, y: 0.06, width: 0.7)
        p.text("1. Name the structures labeled in the diagram below.", x: 0.1, y: 0.12, width: 0.8)
        // A cell: outline, nucleus, and label lines out to the words.
        p.circle(130, 200, 60)
        p.circle(130, 200, 18)
        p.line(148, 200, 215, 170)
        p.line(180, 230, 215, 250)
        p.text("nucleus", x: 0.72, y: 0.41, width: 0.17)
        p.text("membrane", x: 0.72, y: 0.61, width: 0.2)
        p.text("2. What does the nucleus contain?", x: 0.1, y: 0.80, width: 0.7)
        p.text("3. Why do plant cells have a wall?", x: 0.1, y: 0.86, width: 0.7)

        let figs = p.find()
        XCTAssertEqual(figs.count, 1)
        guard let f = figs.first else { return }
        XCTAssertEqual(f.labels, ["nucleus", "membrane"])
        XCTAssertLessThan(f.box.x, 0.27); XCTAssertGreaterThan(f.box.maxX, 0.85)
        XCTAssertLessThan(f.box.y, 0.36); XCTAssertGreaterThan(f.box.maxY, 0.64)
        XCTAssertGreaterThan(f.box.y, 0.15); XCTAssertLessThan(f.box.maxY, 0.79)

        let text = Figures.pageText(lines: p.lines, figures: figs, numbers: [3])
        XCTAssertEqual(text, """
        Biology worksheet: the cell
        1. Name the structures labeled in the diagram below.

        [Figure 3: nucleus, membrane]

        2. What does the nucleus contain?
        3. Why do plant cells have a wall?
        """)
    }

    func testTextOnlyPageHasNoFigures() {
        var p = Page()
        for i in 0..<14 { p.text("A line of notes about photosynthesis, number \(i)", x: 0.08, y: 0.05 + Double(i) * 0.06, width: 0.84) }
        XCTAssertEqual(p.find(), [])
    }

    func testRuledPaperWithHandwritingIsNotAFigure() {
        var p = Page()
        for i in 0..<12 {
            let y = 40 + i * 28
            p.line(10, y + 9, 290, y + 9)
            p.text("handwritten notes line \(i)", x: 0.06, y: Double(y) / 400, width: 0.7)
        }
        XCTAssertEqual(p.find(), [])
    }

    func testTwoGraphsAreTwoFigures() {
        var p = Page()
        p.text("Speed over time", x: 0.1, y: 0.04, width: 0.5)
        for (top, bottom) in [(50, 170), (230, 350)] {
            p.line(40, bottom, 260, bottom); p.line(40, top, 40, bottom)
            p.line(40, bottom, 250, top + 10)
        }
        let figs = p.find()
        XCTAssertEqual(figs.count, 2)
        XCTAssertLessThan(figs[0].box.y, figs[1].box.y)
    }

    func testAColouredPhotoWithNoText() {
        var p = Page()
        for y in 60..<340 { for x in 30..<270 { p.chroma[y * 300 + x] = 120; p.gray[y * 300 + x] = 140 } }
        let figs = p.find()
        XCTAssertEqual(figs.count, 1)
        XCTAssertGreaterThan(figs.first?.box.area ?? 0, 0.4)
    }

    func testMarkers() {
        let text = "Intro\n\n[Figure 1: A, B]\n\nMore text\n\n[Figure 2]\n\nEnd"
        XCTAssertEqual(Figures.numbers(in: text), [1, 2])
        XCTAssertEqual(Figures.strip(text), "Intro\n\nMore text\n\nEnd")
        XCTAssertEqual(Figures.unmark("What is labeled B in [Figure 1: A, B]?"), "What is labeled B in the figure?")
        XCTAssertEqual(Figures.unmark("In the diagram (Figure 2), what is A?"), "In the diagram (Figure 2), what is A?")
        XCTAssertTrue(Figures.mentionsFigure("Name the part labeled A."))
        XCTAssertTrue(Figures.mentionsFigure("Use the graph to find the speed."))
        XCTAssertFalse(Figures.mentionsFigure("What does the nucleus contain?"))
    }
}
