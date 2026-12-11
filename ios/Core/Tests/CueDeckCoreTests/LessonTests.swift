import XCTest
@testable import CueDeckCore

// The same cases as tests/lesson.test.js (lesson.js is the source of truth), plus the iPhone's own:
// the card's drawn diagram in the offline lesson, the stage page, and voices with iOS quality.
final class LessonTests: XCTestCase {
    static let none: [String: Any] = ["kind": "none", "title": "", "x": "", "y": "", "expr": "", "range": "", "items": [Any]()]

    static func scene(_ o: [String: Any]) -> [String: Any] {
        var s: [String: Any] = ["kind": "explain", "title": "", "say": "", "show": "", "steps": [Any](), "visual": none,
                                "question": "", "choices": [Any](), "answer": "", "why": ""]
        for (k, v) in o { s[k] = v }
        return s
    }

    static let good: [String: Any] = [
        "title": "Solving 2x + 3 = 11",
        "scenes": [
            scene(["kind": "hook", "title": "A mystery number", "say": "Some number, doubled plus three, makes eleven. Which?", "show": "\\(2x + 3 = 11\\)"]),
            scene(["kind": "steps", "title": "Undo each step", "say": "Undo what was done, in reverse.", "steps": [
                ["show": "\\(2x + 3 = 11\\)", "say": "Start here."],
                ["show": "\\(2x = 11 - 3 = 8\\)", "say": "Take three from both sides."],
                ["show": "\\(x = \\frac{8}{2}\\)", "say": "Divide both sides by two."],
                ["show": "\\(x = 4\\)", "say": "So x is four."],
            ]]),
            scene(["kind": "visual", "title": "See it", "say": "The line crosses eleven at four.",
                   "visual": ["kind": "plot", "title": "", "x": "", "y": "", "expr": "2x+3", "range": "0 to 6",
                              "items": [["label": "", "value": "4", "group": "point"]]]]),
            scene(["kind": "mistake", "title": "Careful", "say": "Do the same to both sides, always.", "show": "Both sides!"]),
            scene(["kind": "check", "title": "Your turn", "say": "Try one.", "question": "Solve \\(3x = 12\\)", "choices": ["3", "4", "9"],
                   "answer": "4", "why": "Twelve divided by three is four."]),
            scene(["kind": "recap", "title": "Remember", "say": "Undo operations in reverse order."]),
        ],
    ]

    static func jsonString(_ o: Any) -> String {
        String(decoding: try! JSONSerialization.data(withJSONObject: o), as: UTF8.self)
    }

    func testSceneKindsMatchTheSchema() {
        XCTAssertEqual(Lessons.sceneKinds, ["hook", "explain", "steps", "example", "visual", "mistake", "check", "recap"])
        XCTAssertEqual(LessonVisual.kinds, ["none", "bar", "line", "plot", "flow", "cycle", "timeline", "tree", "venn", "parts"])
    }

    func testAGoodLessonComesThroughWhole() throws {
        let l = try XCTUnwrap(Lessons.normalize(Self.jsonString(Self.good)))
        XCTAssertEqual(l.scenes.count, 6)
        XCTAssertEqual(l.scenes[1].steps.count, 4)
        XCTAssertEqual(l.scenes[2].visual?.kind, "plot")
        XCTAssertEqual(l.scenes[4].answer, "4")
        XCTAssertNil(l.scenes[0].visual)
        XCTAssertEqual(Lessons.mathProblems(l), [])
        XCTAssertEqual(l.title, "Solving 2x + 3 = 11")
        XCTAssertFalse(l.offline)
        // The dictionary and Data forms read the same.
        XCTAssertEqual(Lessons.normalize(Self.good), l)
        XCTAssertEqual(Lessons.normalize(Data(Self.jsonString(Self.good).utf8)), l)
    }

    func testBadPartsAreDroppedOrFixed() throws {
        let raw: [String: Any] = ["title": "", "scenes": [
            Self.scene(["kind": "weird", "say": "An explanation with <b>html</b>."]),
            Self.scene(["kind": "check", "question": "Q?", "choices": ["a", "b"], "answer": "c"]), // no right choice: dropped
            Self.scene(["kind": "steps", "say": "Steps without steps."]), // becomes explain
            Self.scene(["kind": "visual", "say": "A picture", "visual": ["kind": "bar", "items": [Any]()]]), // bad visual: explain
            Self.scene(["kind": "recap", "say": "", "show": ""]), // empty: dropped
        ]]
        let card = Card(id: "c", type: .basic, front: "What is <i>x</i>?")
        let l = try XCTUnwrap(Lessons.normalize("Sure! Here it is: " + Self.jsonString(raw), card: card))
        XCTAssertEqual(l.scenes.map(\.kind), [.explain, .explain, .explain])
        XCTAssertEqual(l.title, "What is x?")
        XCTAssertNil(Lessons.normalize("not json"))
        XCTAssertNil(Lessons.normalize(["scenes": [Self.scene(["say": "one"])]]), "a lesson needs two scenes")
    }

    func testCheckAnswersByLetterOrPrefix() throws {
        let raw: [String: Any] = ["title": "t", "scenes": [
            Self.scene(["say": "First."]),
            Self.scene(["kind": "check", "question": "Which?", "choices": ["Lima", "Quito", "Lima"], "answer": "a) lim"]),
        ]]
        let l = try XCTUnwrap(Lessons.normalize(raw))
        XCTAssertEqual(l.scenes[1].choices, ["Lima", "Quito"])
        XCTAssertEqual(l.scenes[1].answer, "Lima")
        XCTAssertEqual(l.scenes[1].say, "", "a check keeps no say of its own; the beat says Your turn")
        XCTAssertEqual(Lessons.beats(l)[1].say, "Your turn.")
    }

    func testNarrationIsSpeakable() {
        XCTAssertEqual(Lessons.speakable("\\(x^2 + \\frac{1}{2}\\)"), "x squared + 1 over 2")
        XCTAssertEqual(Lessons.speakable("**Bold** and \\(3 \\times 4\\)"), "Bold and 3 times 4")
        // As lesson.js prints it (node): the same words.
        XCTAssertEqual(Lessons.speakable("Half is \\(\\frac{1}{2}\\), so \\(x \\le 3\\) and \\(\\sqrt{16} = 4\\) and \\(2^{10}\\)"),
                       "Half is 1 over 2, so x is at most 3 and the square root of 16 = 4 and 2 to the power 10")
    }

    func testLaTeXToAnExpression() {
        XCTAssertEqual(Lessons.texToExpr("\\(\\frac{8}{2}\\)"), "((8)/(2))")
        XCTAssertEqual(Lessons.texToExpr("3 \\times 4"), "3 * 4")
        XCTAssertEqual(Lessons.texToExpr("2y + 3", "y"), "2x + 3")
        XCTAssertNil(Lessons.texToExpr("\\int x"))
    }

    func testWrongArithmeticAndAlgebraAreCaught() throws {
        let bad = try XCTUnwrap(Lessons.normalize(["title": "t", "scenes": [
            Self.scene(["kind": "example", "say": "Multiply.", "steps": [["show": "\\(7 \\times 8 = 54\\)", "say": ""], ["show": "\\(1,000 + 24 = 1024\\)", "say": ""]]]),
            Self.scene(["kind": "steps", "say": "Solve.", "steps": [
                ["show": "\\(3y - 5 = 10\\)", "say": ""], ["show": "\\(3y = 5\\)", "say": ""], ["show": "\\(y = 5\\)", "say": ""],
            ]]),
        ]]))
        let p = Lessons.mathProblems(bad)
        XCTAssertEqual(p.count, 2, "\(p)")
        // Word for word what lesson.js says (node).
        XCTAssertEqual(p[0].text, "\"\\(7 \\times 8 = 54\\)\" is not true: 7 \\times 8 is 56, 54 is 54.")
        XCTAssertEqual(p[1].scene, 1)
        XCTAssertEqual(p[1].step, 1)
        XCTAssertEqual(p[1].text, "\"\\(3y = 5\\)\" does not hold for y = 5, the answer the steps reach.")
        // Inequalities, approximations and prose aren't judged.
        XCTAssertEqual(Lessons.mathProblems([[LessonStep(show: "\\(x \\le 3\\)", say: ""), LessonStep(show: "\\(\\pi \\approx 3.14\\)", say: ""),
                                              LessonStep(show: "Energy = mass times c squared", say: "")]]), [])
    }

    func testOfflineLessonFromTheCardAlone() throws {
        let card = Card(id: "c1", type: .basic, front: "Capital of <b>Peru</b>?", back: "Lima", extra: "On the coast.", wrong: ["Cusco"])
        let l = Lessons.offline(card, pool: ["Quito", "Lima", "Bogotá"])
        XCTAssertTrue(l.offline)
        XCTAssertEqual(l.scenes.map(\.kind), [.hook, .explain, .explain, .check, .recap])
        let check = l.scenes[3]
        XCTAssertEqual(check.choices.sorted(), ["Bogotá", "Cusco", "Lima", "Quito"])
        // The order lesson.js gives (node), so both sides ask the same question the same way.
        XCTAssertEqual(check.choices, ["Bogotá", "Lima", "Cusco", "Quito"])
        XCTAssertEqual(check.answer, "Lima")
        XCTAssertEqual(l.scenes[4].say, "Remember: Capital of Peru: Lima.")
        let cloze = Lessons.offline(Card(id: "c2", type: .cloze, front: "The {{c1::mitochondria}} makes ATP"))
        XCTAssertEqual(cloze.scenes[0].show, "The ___ makes ATP")
        XCTAssertEqual(cloze.scenes[1].show, "mitochondria")
    }

    func testOfflineLessonShowsTheCardsDiagram() {
        let svg = "<figure class=\"cd-fig\"><figcaption class=\"cd-fig-cap\">The water cycle</figcaption><svg viewBox=\"0 0 10 10\"><script>x</script><circle cx=\"5\" cy=\"5\" r=\"4\"/></svg></figure>"
        let l = Lessons.offline(Card(id: "c3", type: .basic, front: "What drives it?", back: "The sun", diagram: svg))
        let pic = l.scenes.first { $0.kind == .visual }
        XCTAssertEqual(pic?.title, "The water cycle")
        XCTAssertTrue(pic?.diagram.contains("<circle") == true)
        XCTAssertFalse(pic?.diagram.contains("script") == true)
        XCTAssertTrue(pic?.hasPicture == true)
    }

    func testBeatsStepsOneByOneACheckWaits() throws {
        let l = try XCTUnwrap(Lessons.normalize(Self.good))
        let b = Lessons.beats(l)
        XCTAssertEqual(b.count, 1 + 5 + 1 + 1 + 2 + 1)
        XCTAssertEqual(b.filter(\.wait).count, 1)
        XCTAssertEqual(b[1..<6].map(\.step), [-1, 0, 1, 2, 3])
        XCTAssertGreaterThanOrEqual(Lessons.beatSeconds(b[0].say), 2.2)
        XCTAssertLessThan(Lessons.beatSeconds(b[0].say, rate: 2), Lessons.beatSeconds(b[0].say))
        let secs = Lessons.lessonSeconds(l)
        XCTAssertTrue(secs > 20 && secs < 120, "\(secs)")
        let ten = "one two three four five six seven eight nine ten"
        XCTAssertEqual(Lessons.beatSeconds(ten), 4.4461538461538455, accuracy: 1e-12)
        XCTAssertEqual(Lessons.beatSeconds(ten, rate: 1.5), 3.164102564102564, accuracy: 1e-12)
    }

    func testCacheKeyFollowsTheCardTextAndMatchesChrome() {
        let c = Card(id: "a", type: .basic, front: "x", back: "y")
        XCTAssertEqual(Lessons.key(c), Lessons.key(Card(id: "a", type: .basic, front: "x", back: "y")))
        XCTAssertNotEqual(Lessons.key(c), Lessons.key(Card(id: "a", type: .basic, front: "x", back: "z")))
        // lessonKey in lesson.js gives these (node), so a lesson is the same card's on both sides.
        XCTAssertEqual(Lessons.key(c), "a:wk85ss")
        XCTAssertEqual(Lessons.key(Card(id: "c1", type: .basic, front: "Capital of <b>Peru</b>? é 😀", back: "Lima", extra: "On the coast.")), "c1:176ch6n")
    }

    func testVoicesGoodOnesInTheRightLanguageFirst() {
        let v = [VoiceInfo(name: "Albert", language: "en-US"), VoiceInfo(name: "Google español", language: "es-ES"),
                 VoiceInfo(name: "Google US English", language: "en-US"), VoiceInfo(name: "Samantha", language: "en-US"),
                 VoiceInfo(name: "Ava (Premium)", language: "en-US")]
        XCTAssertEqual(Lessons.rankVoices(v, language: "en-US").prefix(2).map(\.name), ["Ava (Premium)", "Google US English"])
        XCTAssertEqual(Lessons.rankVoices(v, language: "es").first?.name, "Google español")
        XCTAssertEqual(Lessons.rankVoices(v, language: "en").filter { $0.language.hasPrefix("en") }.last?.name, "Albert")
        // iOS: the quality the system reports counts, and Eloquence voices go last.
        let ios = [VoiceInfo(name: "Eddy", identifier: "com.apple.eloquence.en-US.Eddy", language: "en-US"),
                   VoiceInfo(name: "Nicky", identifier: "com.apple.voice.compact.en-US.Nicky", language: "en-US"),
                   VoiceInfo(name: "Nicky", identifier: "com.apple.voice.enhanced.en-US.Nicky", language: "en-US", quality: .enhanced),
                   VoiceInfo(name: "Thomas", identifier: "com.apple.voice.compact.fr-FR.Thomas", language: "fr-FR")]
        XCTAssertEqual(Lessons.rankVoices(ios, language: "en-US").first?.identifier, "com.apple.voice.enhanced.en-US.Nicky")
        XCTAssertEqual(Lessons.rankVoices(ios, language: "fr").first?.name, "Thomas")
    }

    func testOneLikeItIsCheckedTooTutorTextIsPlain() throws {
        let p = try XCTUnwrap(Lessons.normalizeProblem(["question": "Solve \\(2x + 1 = 9\\)", "answer": "4",
                                                        "steps": [["show": "\\(2x = 8\\)", "say": "Subtract one."], ["show": "\\(x = 4\\)", "say": "Halve."]]]))
        XCTAssertEqual(p.problems, [])
        let bad = try XCTUnwrap(Lessons.normalizeProblem(["question": "Solve", "answer": "5", "steps": [["show": "\\(2x = 8\\)", "say": ""], ["show": "\\(x = 5\\)", "say": ""]]]))
        XCTAssertEqual(bad.problems.count, 1)
        XCTAssertNil(Lessons.normalizeProblem(["question": "", "answer": ""]))
        XCTAssertEqual(Lessons.tutorText("{\"answer\":\"It is \\\\(x^2\\\\).\"}"), "It is x squared.")
        XCTAssertEqual(Lessons.tutorText("Plain **answer**."), "Plain answer.")
        let user = Lessons.user(Card(id: "q", type: .basic, front: "Q", back: "A", wrong: ["B"]), deck: "Bio")
        XCTAssertNotNil(user.range(of: #"Deck: Bio[\s\S]*Wrong answers students give: B"#, options: .regularExpression))
        // The problem plays as a lesson: question, worked steps, answer.
        XCTAssertEqual(Lessons.lesson(from: p).scenes.map(\.kind), [.hook, .example, .recap])
    }

    func testRepairPromptCarriesTheProblemsAndTheLesson() throws {
        let l = try XCTUnwrap(Lessons.normalize(Self.good))
        let text = Lessons.repairUser(l, [MathProblem(scene: 1, step: 1, text: "\"\\(2x = 9\\)\" is wrong.")])
        XCTAssertTrue(text.hasPrefix("This lesson has mistakes in its worked math:\n- \"\\(2x = 9\\)\" is wrong.\n\nReturn the whole lesson again"))
        // What it carries reads back as the same lesson.
        let json = String(text[text.range(of: "The lesson was:\n")!.upperBound...])
        XCTAssertEqual(Lessons.normalize(json)?.scenes, l.scenes)
    }

    func testExpressionsAsCompileExprReadsThem() throws {
        let f = try MathExpr.compile("2x^2 - 3x + 1")
        XCTAssertEqual(f(2), 3)
        XCTAssertEqual(try MathExpr.compile("xsin(x)")(0), 0)
        XCTAssertEqual(try MathExpr.compile("pi/2")(0), Double.pi / 2)
        XCTAssertEqual(try MathExpr.compile("3(x+1)")(1), 6)
        XCTAssertEqual(try MathExpr.compile("e^(-x)")(0), 1)
        XCTAssertEqual(try MathExpr.compile("1.5e2")(0), 150)
        XCTAssertEqual(try MathExpr.compile("2e^x")(1), 2 * M_E)
    }

    func testBadExpressionsThrow() {
        for s in ["", "2+", "(x", "foo(x)", "2exp(x)", "x;y", "√x"] { XCTAssertThrowsError(try MathExpr.compile(s), s) }
    }

    func testVisualsAreCheckedLikeVisualsJS() {
        XCTAssertNil(LessonVisual.normalize(["kind": "bar", "items": [["label": "a", "value": "1"]]]))
        XCTAssertEqual(LessonVisual.normalize(["kind": "bar", "items": [["label": "a", "value": "1,200 kg"], ["label": "b", "value": "3,5"]]])?.items.count, 2)
        let plot = LessonVisual.normalize(["kind": "plot", "expr": "y = x^2 - 4", "range": "-3 to 3",
                                           "items": [["label": "root", "value": "2", "group": "dot"], ["label": "", "value": "0 to 2", "group": "shade"],
                                                     ["label": "", "value": "nope", "group": "point"]]])
        XCTAssertEqual(plot?.expr, "x^2 - 4")
        XCTAssertEqual(plot?.items.map(\.group), ["point", "area"])
        XCTAssertNil(LessonVisual.normalize(["kind": "plot", "expr": "foo(x)"]))
        XCTAssertNil(LessonVisual.normalize(["kind": "tree", "items": [["label": "a"], ["label": "b"]]]), "a tree needs its root as the title")
        XCTAssertNotNil(LessonVisual.normalize(["kind": "tree", "title": "Life", "items": [["label": "Plants"], ["label": "Animals"], ["label": "Cats", "group": "Animals"]]]))
        XCTAssertNotNil(LessonVisual.normalize(["kind": "venn", "x": "Cats", "y": "Dogs", "items": [["label": "purr", "group": "x"], ["label": "fur", "group": "both"]]]))
        XCTAssertNil(LessonVisual.normalize(["kind": "none"]))
        XCTAssertEqual(LessonVisual.normalize(["kind": "flow", "title": "Rain", "items": [["label": "Cloud"], ["label": "Rain"]]])?.text, "Rain: Cloud → Rain")
        XCTAssertEqual(LessonVisual.parseNum("−4"), -4)
        XCTAssertEqual(LessonVisual.parseNum("45%"), 45)
        XCTAssertTrue(LessonVisual.parseNum("none").isNaN)
    }

    func testStagePageDrawsTheSceneAndItsCurrentStep() throws {
        let l = try XCTUnwrap(Lessons.normalize(Self.good))
        let page = LessonPage.html(l.scenes[1], step: 1, diagram: "", reduceMotion: true) { "[M]" + $0 }
        XCTAssertTrue(page.contains("Step by step"))
        XCTAssertTrue(page.contains("<li class=\"step shown done\">[M]\\(2x + 3 = 11\\)</li>"))
        XCTAssertTrue(page.contains("<li class=\"step shown now\">[M]\\(2x = 11 - 3 = 8\\)</li>"))
        XCTAssertTrue(page.contains("<li class=\"step\">[M]\\(x = \\frac{8}{2}\\)</li>"))
        XCTAssertTrue(page.contains("class=\"k-steps reduce\""))
        XCTAssertFalse(page.contains("<script"))
        // A diagram goes through the diagram sanitizer; a visual that can't be drawn shows as text.
        let pic = LessonPage.html(l.scenes[2], step: 0, diagram: "<svg><script>x</script><rect width=\"1\"/></svg>")
        XCTAssertTrue(pic.contains("<rect width=\"1\"/>"))
        XCTAssertFalse(pic.contains("<script>"))
        XCTAssertTrue(LessonPage.html(l.scenes[2], step: 0, diagram: "").contains("y = 2x+3"))
        // Text is escaped before the math renderer sees it.
        let check = LessonPage.html(LessonScene(kind: .check, title: "<b>", question: "Is \\(a<b\\)?", choices: ["y", "n"], answer: "y"), step: 0, diagram: "")
        XCTAssertTrue(check.contains("Is \\(a&lt;b\\)?"))
        XCTAssertTrue(check.contains("<h1 style=\"--i:1\">&lt;b&gt;</h1>"))
        // No kicker that only repeats the title.
        let turn = LessonPage.html(LessonScene(kind: .check, title: "Your turn", question: "Q?", choices: ["y", "n"], answer: "y"), step: 0, diagram: "")
        XCTAssertFalse(turn.contains("class=\"kicker\""))
        XCTAssertTrue(LessonPage.stepScript(2, reduceMotion: false).hasSuffix("})(2)"))
    }

    func testInlineMathForButtons() {
        XCTAssertEqual(Lessons.inlineMath("\\(x^2 + \\frac{1}{2}\\)"), "x² + 1/2")
        XCTAssertEqual(Lessons.inlineMath("\\(3 \\times 4 \\le 12\\)"), "3 × 4 ≤ 12")
        XCTAssertEqual(Lessons.inlineMath("Lima"), "Lima")
    }

    func testLessonsRoundTripForTheCache() throws {
        let l = try XCTUnwrap(Lessons.normalize(Self.good))
        let back = try JSONDecoder().decode(Lesson.self, from: JSONEncoder().encode(l))
        XCTAssertEqual(back, l)
    }

    func testOfflineAnswersReadNaturally() {
        XCTAssertEqual(answerLine("Lima"), "It's Lima.")
        XCTAssertEqual(answerLine("Its last stage rebuilds RuBP, so it can run again."), "The answer: Its last stage rebuilds RuBP, so it can run again.")
    }

    func testAsciiMathMatchesLessonJS() {
        // The same cases as tests/lesson.test.js.
        XCTAssertEqual(Lessons.asciiMath("a = (v_f - v_i) / t"), #"\(a = \frac{v_{f} - v_{i}}{t}\)"#)
        XCTAssertEqual(Lessons.asciiMath("Acceleration: a = Δv / t"), #"Acceleration: \(a = \frac{\Delta v}{t}\)"#)
        XCTAssertEqual(Lessons.asciiMath("A = πr²"), #"\(A = \pi r^{2}\)"#)
        XCTAssertEqual(Lessons.asciiMath("KE = 1/2 m v^2"), #"\(\text{KE} = \frac{1}{2} m v^{2}\)"#)
        XCTAssertEqual(Lessons.asciiMath("y = (x + 1)/(x - 1)"), #"\(y = \frac{x + 1}{x - 1}\)"#)
        XCTAssertEqual(Lessons.asciiMath("F = m * a"), #"\(F = m \cdot a\)"#)
        XCTAssertEqual(Lessons.asciiMath("Take the derivative"), "Take the derivative")
        XCTAssertEqual(Lessons.asciiMath("and/or"), "and/or")
        XCTAssertEqual(Lessons.asciiMath(#"\(x = 4\)"#), #"\(x = 4\)"#)
    }
}
