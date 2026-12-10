import XCTest
@testable import CueDeckCore

final class SchedulerTests: XCTestCase {
    let s = Scheduler()
    let t0 = 1_765_000_000_000.0
    let min = 60_000.0, day = 86_400_000.0

    func testNewCardSteps() {
        let again = s.answer(nil, .again, now: t0)
        XCTAssertEqual(again.state, .learning)
        XCTAssertEqual(again.due - t0, 1 * min)
        let good = s.answer(nil, .good, now: t0)
        XCTAssertEqual(good.state, .learning)
        XCTAssertEqual(good.step, 1)
        XCTAssertEqual(good.due - t0, 10 * min)
        let easy = s.answer(nil, .easy, now: t0)
        XCTAssertEqual(easy.state, .review)
        XCTAssertGreaterThanOrEqual(easy.due - t0, 2 * day)
        // Good on the last step graduates to review.
        let grad = s.answer(good, .good, now: t0 + 10 * min)
        XCTAssertEqual(grad.state, .review)
        XCTAssertGreaterThanOrEqual(grad.due - (t0 + 10 * min), 1 * day)
        XCTAssertEqual(grad.reps, 2)
    }

    func testReviewIntervalsGrowAndAreOrdered() {
        var r = s.answer(s.answer(nil, .good, now: t0), .good, now: t0 + 10 * min)
        var now = r.due
        var last = 0.0
        for _ in 0..<5 {
            let p = s.preview(r, now: now)
            XCTAssertLessThan(p[.again]!, p[.hard]!)
            XCTAssertLessThan(p[.hard]!, p[.good]!)
            XCTAssertLessThan(p[.good]!, p[.easy]!)
            r = s.answer(r, .good, now: now)
            let ivl = r.due - now
            XCTAssertGreaterThan(ivl, last)
            last = ivl
            now = r.due
        }
        XCTAssertGreaterThan(last, 30 * day)
    }

    func testLapseRelearns() {
        var r = s.answer(nil, .easy, now: t0)
        let before = r.s
        r = s.answer(r, .again, now: r.due)
        XCTAssertEqual(r.state, .relearning)
        XCTAssertEqual(r.lapses, 1)
        XCTAssertLessThan(r.s, before)
        let back = s.answer(r, .good, now: r.due)
        XCTAssertEqual(back.state, .review)
    }

    func testLabels() {
        XCTAssertEqual(Scheduler.label(ms: 30_000), "<1m")
        XCTAssertEqual(Scheduler.label(ms: 10 * min), "10m")
        XCTAssertEqual(Scheduler.label(ms: 3 * day), "3d")
        XCTAssertEqual(Scheduler.label(ms: 60 * day), "2mo")
        XCTAssertEqual(Scheduler.label(ms: 730 * day), "2y")
    }

    func testReviewJSONRoundTrip() {
        let r = s.answer(nil, .good, now: t0)
        XCTAssertEqual(Review(json: r.json)?.state, r.state)
        XCTAssertEqual(Review(json: r.json)?.due, r.due)
    }
}

final class CardTests: XCTestCase {
    func testCloze() {
        let text = "{{c1::Chlorophyll}} absorbs {{c2::red and blue::colours}} light"
        XCTAssertEqual(Cloze.numbers(in: text), [1, 2])
        XCTAssertEqual(Cloze.render(text, n: 2, reveal: false), "Chlorophyll absorbs <span class=\"cloze gap\">colours</span> light")
        XCTAssertEqual(Cloze.render(text, n: 1, reveal: false), "<span class=\"cloze gap\">…</span> absorbs red and blue light")
        XCTAssertEqual(Cloze.render(text, n: 2, reveal: true), "Chlorophyll absorbs <span class=\"cloze\">red and blue</span> light")
        let c = Card(id: "n1", type: .cloze, front: text)
        XCTAssertEqual(c.ords, [0, 1])
        XCTAssertEqual(Card(id: "n2", type: .reversed, front: "a", back: "b").ords, [0, 1])
    }

    func testPage() {
        let deck = Deck(id: "d", title: "Photosynthesis", deckName: "CueDeck::Photosynthesis",
                        source: Source(title: "Photosynthesis explained", url: "", videoId: "abc123", channel: ""), updated: 0, cards: [])
        let c = Card(id: "1", type: .reversed, front: "Stomata", back: "Leaf pores", hint: "on leaves", context: "the <tiny> holes", t: 75,
                     diagram: "<figure class=\"cd-fig\"><svg class=\"cd-viz\"></svg></figure>")
        let front = CardPage.html(StudyCard(card: c, ord: 1, deckId: "d"), side: .front, deck: deck, design: Design())
        XCTAssertTrue(front.contains("<div class=\"q\">Leaf pores</div>"))
        XCTAssertFalse(front.contains("on leaves"))
        XCTAssertTrue(CardPage.html(StudyCard(card: c, ord: 1, deckId: "d"), side: .front, deck: deck, design: Design(), hint: true).contains("on leaves"))
        XCTAssertFalse(front.contains("<svg class=\"cd-viz\""))
        let back = CardPage.html(StudyCard(card: c, ord: 1, deckId: "d"), side: .back, deck: deck, design: Design())
        XCTAssertTrue(back.contains("<div class=\"a\">Stomata</div>"))
        XCTAssertTrue(back.contains("cd-viz"))
        XCTAssertTrue(back.contains("the &lt;tiny&gt; holes"))
        XCTAssertTrue(back.contains("https://www.youtube.com/watch?v=abc123&amp;t=75s"))
        XCTAssertTrue(back.contains("at 1:15"))
        XCTAssertTrue(back.contains("script-src") == false && back.contains("default-src 'none'"))
        XCTAssertEqual(CardPage.plain("<b>Hi</b>&nbsp;{{c1::there::x}}<br>you"), "Hi there you")
    }
}

final class QueueTests: XCTestCase {
    let cal: Calendar = { var c = Calendar(identifier: .gregorian); c.timeZone = TimeZone(identifier: "America/Chicago")!; return c }()

    func deck(_ n: Int, id: String = "d") -> Deck {
        Deck(id: id, title: "D", deckName: "", source: Source(title: "", url: "", videoId: "", channel: ""), updated: 0,
             cards: (0..<n).map { Card(id: "\(id)c\($0)", type: $0 == 0 ? .reversed : .basic, front: "Q\($0)", back: "A") })
    }

    func testLimitsAndSiblings() {
        let now = 1_765_100_000_000.0
        let d = deck(30)
        var plan = StudyQueue.plan(decks: [d], reviews: [:], log: DayLog(), limits: Limits(newPerDay: 20), now: now, calendar: cal)
        XCTAssertEqual(plan.counts, Counts(new: 20, learn: 0, review: 0))
        // Only one side of the reversed note on day one.
        XCTAssertEqual(plan.new.filter { $0.card.id == "dc0" }.count, 1)
        // Answering a new card moves it to learning and counts against the limit.
        let first = StudyQueue.next(plan, answeredInSession: 0, now: now)!
        var log = DayLog()
        log.record(first, before: nil, now: now, calendar: cal)
        let r = Scheduler().answer(nil, .again, now: now)
        plan = StudyQueue.plan(decks: [d], reviews: [first.id: r], log: log, limits: Limits(newPerDay: 20), now: now, calendar: cal)
        XCTAssertEqual(plan.counts.new, 19)
        XCTAssertEqual(plan.later.count, 1)
        // Its learning step comes back within the learn-ahead window when nothing else is left.
        let empty = StudyQueue.Plan(learning: [], reviews: [], new: [], later: plan.later)
        XCTAssertEqual(StudyQueue.next(empty, answeredInSession: 1, now: now)?.id, first.id)
        // The other side of the reversed note waits until tomorrow.
        XCTAssertFalse(plan.new.contains { $0.card.id == first.card.id })
    }

    func testDayStartsAt4am() {
        // 2026-12-07 03:00 Chicago is still Dec 6's study day.
        let comps = DateComponents(timeZone: cal.timeZone, year: 2026, month: 12, day: 7, hour: 3)
        let t = cal.date(from: comps)!.timeIntervalSince1970 * 1000
        XCTAssertEqual(DayLog.dayKey(t, calendar: cal), "2026-12-06")
        XCTAssertEqual(DayLog.dayKey(t + 2 * 3_600_000, calendar: cal), "2026-12-07")
    }
}

// MARK: - Sync against a pretend GitHub

final class MockGitHub: HTTP, @unchecked Sendable {
    var gists: [[String: Any]] = []           // newest first
    var requests: [URLRequest] = []
    var status: Int?
    let lock = NSLock()

    func send(_ req: URLRequest) async throws -> (Data, HTTPURLResponse) {
        lock.withLock { requests.append(req) }
        let url = req.url!
        func reply(_ obj: Any, _ code: Int = 200) -> (Data, HTTPURLResponse) {
            (try! JSONSerialization.data(withJSONObject: obj), HTTPURLResponse(url: url, statusCode: code, httpVersion: nil, headerFields: [:])!)
        }
        if let status { return reply(["message": "nope"], status) }
        if url.host == "gist.githubusercontent.com" {
            let id = url.pathComponents[1]
            let g = gists.first { $0["id"] as? String == id }!
            let f = (g["files"] as! [String: Any])[GistClient.file] as! [String: Any]
            return ((f["content"] as! String).data(using: .utf8)!, HTTPURLResponse(url: url, statusCode: 200, httpVersion: nil, headerFields: [:])!)
        }
        if url.path == "/gists" && req.httpMethod == "POST" {
            let body = try JSONSerialization.jsonObject(with: req.httpBody!) as! [String: Any]
            let g: [String: Any] = ["id": "new\(gists.count)", "description": body["description"] ?? "", "public": body["public"] ?? true,
                                    "files": body["files"] ?? [:]]
            gists.insert(g, at: 0)
            return reply(g, 201)
        }
        if url.path == "/gists" { return reply(gists.map { ["id": $0["id"]!, "files": ($0["files"] as! [String: Any]).mapValues { _ in [:] }] }) }
        let id = url.lastPathComponent
        guard let i = gists.firstIndex(where: { $0["id"] as? String == id }) else { return reply(["message": "Not Found"], 404) }
        if req.httpMethod == "PATCH" {
            let body = try JSONSerialization.jsonObject(with: req.httpBody!) as! [String: Any]
            var files = gists[i]["files"] as! [String: Any]
            for (k, v) in body["files"] as! [String: Any] { files[k] = v }
            gists[i]["files"] = files
        }
        return reply(gists[i])
    }
}

final class SyncTests: XCTestCase {
    func sampleDoc(reviews: [String: Any] = [:]) throws -> String {
        let url = Bundle.module.url(forResource: "sync-sample", withExtension: "json", subdirectory: "Fixtures")
        var o: [String: Any]
        if let url, let d = try? Data(contentsOf: url) {
            o = try JSONSerialization.jsonObject(with: d) as! [String: Any]
        } else {
            o = ["format": "cuedeck-sync", "version": 1, "updated": 1,
                 "decks": ["s1": ["id": "s1", "title": "Cells", "deck": "CueDeck::Cells", "updated": 5,
                                  "source": ["title": "Cells", "url": "https://example.com/v", "videoId": "", "channel": "Bio"],
                                  "cards": [["id": "c1", "type": "basic", "front": "What powers the cell?", "back": "Mitochondria"],
                                            ["id": "c2", "type": "cloze", "front": "{{c1::DNA}} lives in the {{c2::nucleus}}", "back": ""]]],
                           "gone": ["id": "gone", "updated": 9, "deleted": true]]]
        }
        o["reviews"] = reviews
        o["somethingNew"] = ["kept": true]
        return String(decoding: try JSONSerialization.data(withJSONObject: o), as: UTF8.self)
    }

    func testFixtureDecodes() throws {
        let doc = try SyncDoc(data: Data(try sampleDoc().utf8))
        XCTAssertFalse(doc.decks.isEmpty)
        XCTAssertTrue(doc.decks.allSatisfy { !$0.cards.isEmpty })
        let cards = doc.decks.flatMap(\.studyCards)
        XCTAssertGreaterThanOrEqual(cards.count, 3)
        for c in cards {
            let html = CardPage.html(c, side: .back, deck: doc.decks.first, design: doc.design)
            XCTAssertFalse(html.contains("{{c"), "cloze left in \(c.id)")
        }
    }

    func testFindsSublingGistAndWritesOnlyOurFile() async throws {
        let gh = MockGitHub()
        gh.gists = [["id": "other", "files": ["notes.md": ["content": "hi"]]],
                    ["id": "sub", "files": [GistClient.sublingFile: ["content": "{}"]]]]
        let client = GistClient(token: "t", http: gh)
        // No CueDeck file yet: nothing to study, nothing written.
        var res = try await SyncEngine.sync(client: client, gistId: nil, local: [:], now: 10)
        XCTAssertNil(res.doc)
        XCTAssertEqual(res.gistId, "sub")
        XCTAssertFalse(gh.requests.contains { $0.httpMethod == "PATCH" })

        // A browser adds its file to Subling's gist.
        var files = gh.gists[1]["files"] as! [String: Any]
        files[GistClient.file] = ["content": try sampleDoc(), "truncated": false]
        gh.gists[1]["files"] = files
        res = try await SyncEngine.sync(client: client, gistId: "sub", local: [:], now: 10)
        XCTAssertNotNil(res.doc)
        XCTAssertFalse(res.wrote)

        var review = Scheduler().answer(nil, .good, now: 20)
        review.updated = 20
        res = try await SyncEngine.sync(client: client, gistId: "sub", local: ["c1|0": review], now: 30)
        XCTAssertTrue(res.wrote)
        let patch = gh.requests.last { $0.httpMethod == "PATCH" }!
        let body = try JSONSerialization.jsonObject(with: patch.httpBody!) as! [String: Any]
        XCTAssertEqual(Array((body["files"] as! [String: Any]).keys), [GistClient.file])
        XCTAssertEqual(patch.value(forHTTPHeaderField: "Authorization"), "Bearer t")
        let sent = (body["files"] as! [String: Any])[GistClient.file] as! [String: Any]
        let text = sent["content"] as! String
        let written = try SyncDoc(data: Data(text.utf8))
        XCTAssertEqual(written.reviews["c1|0"]?.reps, 1)
        XCTAssertNotNil(written.raw["somethingNew"], "unknown fields survive")
        XCTAssertEqual((written.raw["decks"] as! [String: Any]).count, (try SyncDoc(data: Data(try sampleDoc().utf8)).raw["decks"] as! [String: Any]).count)
        // Subling's file is untouched.
        XCTAssertEqual(((gh.gists[1]["files"] as! [String: Any])[GistClient.sublingFile] as! [String: Any])["content"] as? String, "{}")
    }

    func testNewerRemoteReviewWinsAndTruncatedReadsRaw() async throws {
        let gh = MockGitHub()
        let remote: [String: Any] = ["c1|0": ["state": 2, "step": 0, "due": 900, "s": 3, "d": 5, "reps": 4, "lapses": 0, "last": 800, "updated": 800]]
        gh.gists = [["id": "g", "files": [GistClient.file: ["content": try sampleDoc(reviews: remote), "truncated": true,
                                                            "raw_url": "https://gist.githubusercontent.com/g/raw/cuedeck-sync.json"]]]]
        var older = Review(); older.state = .learning; older.updated = 100
        let res = try await SyncEngine.sync(client: GistClient(token: "t", http: gh), gistId: "g", local: ["c1|0": older], now: 1000)
        XCTAssertEqual(res.reviews["c1|0"]?.reps, 4)
        XCTAssertFalse(res.wrote)
        let raw = gh.requests.first { $0.url?.host == "gist.githubusercontent.com" }!
        XCTAssertNil(raw.value(forHTTPHeaderField: "Authorization"))
    }

    func phoneDeck(_ id: String, _ updated: Double) -> [String: Any] {
        PhoneDecks.entry(id: id, title: "Calc notes", cards: [DraftCard(type: .basic, front: "What is a limit?", back: "A value", page: 3)], updated: updated)
    }

    func written(_ gh: MockGitHub) throws -> SyncDoc {
        let patch = gh.requests.last { $0.httpMethod == "PATCH" || $0.httpMethod == "POST" }!
        let body = try JSONSerialization.jsonObject(with: patch.httpBody!) as! [String: Any]
        let text = ((body["files"] as! [String: Any])[GistClient.file] as! [String: Any])["content"] as! String
        return try SyncDoc(data: Data(text.utf8))
    }

    func testPhoneDecksSyncAndDelete() async throws {
        let gh = MockGitHub()
        gh.gists = [["id": "g", "files": [GistClient.file: ["content": try sampleDoc()]]]]
        let client = GistClient(token: "t", http: gh)
        let before = try SyncDoc(data: Data(try sampleDoc().utf8)).raw["decks"] as! [String: Any]
        var res = try await SyncEngine.sync(client: client, gistId: "g", local: [:], phone: ["ios-1": phoneDeck("ios-1", 50)], now: 60)
        XCTAssertTrue(res.wrote)
        var doc = try written(gh)
        let decks = doc.raw["decks"] as! [String: Any]
        XCTAssertEqual(decks.count, before.count + 1)
        for (k, v) in before { XCTAssertEqual(decks[k] as? NSDictionary, v as? NSDictionary, "browser deck \(k) untouched") }
        XCTAssertEqual((decks["ios-1"] as? [String: Any])?["origin"] as? String, "iphone")
        XCTAssertTrue(doc.decks.contains { $0.id == "ios-1" && $0.cards[0].page == 3 })

        // Nothing changed: no second write.
        let writes = gh.requests.filter { $0.httpMethod == "PATCH" }.count
        res = try await SyncEngine.sync(client: client, gistId: "g", local: [:], phone: res.phone, now: 70)
        XCTAssertFalse(res.wrote)
        XCTAssertEqual(gh.requests.filter { $0.httpMethod == "PATCH" }.count, writes)

        // Deleting writes a tombstone; the deck is gone from what the phone shows.
        res = try await SyncEngine.sync(client: client, gistId: "g", local: [:], phone: ["ios-1": PhoneDecks.tombstone(id: "ios-1", updated: 80)], now: 80)
        XCTAssertTrue(res.wrote)
        doc = try written(gh)
        XCTAssertEqual((doc.raw["decks"] as! [String: Any])["ios-1"] as? NSDictionary, ["id": "ios-1", "updated": 80, "deleted": true] as NSDictionary)
        XCTAssertFalse(PhoneDecks.visible(doc: doc, phone: res.phone).contains { $0.id == "ios-1" })
    }

    func testPhoneDecksStartAFile() async throws {
        // Subling's gist with no CueDeck file: the phone adds its file there, and only its file.
        let gh = MockGitHub()
        gh.gists = [["id": "sub", "files": [GistClient.sublingFile: ["content": "{}"]]]]
        let client = GistClient(token: "t", http: gh)
        var res = try await SyncEngine.sync(client: client, gistId: nil, local: [:], phone: ["ios-1": phoneDeck("ios-1", 5)], now: 10)
        XCTAssertEqual(res.gistId, "sub")
        XCTAssertTrue(res.wrote)
        XCTAssertEqual(try written(gh).decks.map(\.id), ["ios-1"])
        XCTAssertEqual(((gh.gists[0]["files"] as! [String: Any])[GistClient.sublingFile] as! [String: Any])["content"] as? String, "{}")

        // No gist at all: a new secret one.
        let empty = MockGitHub()
        res = try await SyncEngine.sync(client: GistClient(token: "t", http: empty), gistId: nil, local: [:], phone: ["ios-1": phoneDeck("ios-1", 5)], now: 10)
        XCTAssertEqual(res.gistId, "new0")
        XCTAssertEqual(empty.gists[0]["public"] as? Bool, false)
        XCTAssertEqual(empty.gists[0]["description"] as? String, "CueDeck sync")

        // Only tombstones and no file: nothing is created.
        let none = MockGitHub()
        res = try await SyncEngine.sync(client: GistClient(token: "t", http: none), gistId: nil, local: [:],
                                        phone: ["ios-1": PhoneDecks.tombstone(id: "ios-1", updated: 5)], now: 10)
        XCTAssertNil(res.doc)
        XCTAssertTrue(none.gists.isEmpty)
    }

    func testErrors() async {
        let gh = MockGitHub()
        for (code, want) in [(401, SyncError.badToken), (403, .noGistAccess), (404, .noGistAccess)] {
            gh.status = code
            do { _ = try await GistClient(token: "t", http: gh).find(); XCTFail() } catch { XCTAssertEqual(error as? SyncError, want) }
        }
    }
}

final class MathTests: XCTestCase {
    /// The app's copy of Temml (ios/App/Resources/temml.min.js).
    static let renderer: MathRenderer? = {
        let url = URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent()
            .deletingLastPathComponent().deletingLastPathComponent().appendingPathComponent("App/Resources/temml.min.js")
        return MathRenderer(temmlURL: url)
    }()

    func testTidyPlainTextMath() {
        XCTAssertEqual(MathText.tidy("How does the derivative of x^4 simplify?"), "How does the derivative of \\(x^{4}\\) simplify?")
        XCTAssertEqual(MathText.tidy("x^(-1/2) or 1/(√x)."), "\\(x^{-1/2}\\) or \\(1/(\\sqrt{x})\\).")
        XCTAssertEqual(MathText.tidy("What is the derivative of x²?"), "What is the derivative of \\(x^{2}\\)?")
        XCTAssertEqual(MathText.tidy("What is the derivative of 4√x?"), "What is the derivative of \\(4\\sqrt{x}\\)?")
        XCTAssertEqual(MathText.tidy("Take sqrt(x) first"), "Take \\(\\sqrt{x}\\) first")
        XCTAssertEqual(MathText.tidy("The limit of (x² + 2x - 1) as x approaches 3 is 14."),
                       "The limit of \\((x^{2} + 2x - 1)\\) as x approaches 3 is 14.")
        XCTAssertEqual(MathText.tidy("<b>(x² + x - 6) / (x - 5)</b> at 2"), "<b>\\((x^{2} + x - 6) / (x - 5)\\)</b> at 2")
        XCTAssertEqual(MathText.tidy("-6x⁻³ or -6/x³"), "\\(-6x^{-3}\\) or \\(-6/x^{3}\\)")
        XCTAssertEqual(MathText.tidy("f(x) = x^2 + 1"), "\\(f(x) = x^{2} + 1\\)")
    }

    func testTidyLeavesProseAlone() {
        for s in [
            "Calculus 1 is about approach, change, and accumulation.",
            "Meet at 12:05 or 3:30, version 1.2.3, 4-1=3 and 0/0 is indeterminate.",
            "See https://example.com/a^2?x=sqrt(y) and www.x^2.org",
            "Already \\( x^2 \\) and \\[ \\sqrt{x} \\] and $$ y^3 $$",
            "<code>x^2</code> and <a href=\"x^2\">link</a>",
            "We're well-known; the 2nd x-axis; I think so. Power rule!",
            "Focus on where the function <i>approaches</i>.",
        ] {
            XCTAssertEqual(MathText.tidy(s), s, s)
        }
        // Idempotent.
        let once = MathText.tidy("derivative of 4√x is x^(-1/2)")
        XCTAssertEqual(MathText.tidy(once), once)
    }

    func testTemmlRendersMathML() throws {
        let r = try XCTUnwrap(Self.renderer, "temml.min.js loads in JavaScriptCore")
        let inline = r.transform("Simplify \\( \\frac{x^2-1}{x-1} \\) now")
        XCTAssertTrue(inline.contains("<math"), inline)
        XCTAssertTrue(inline.hasPrefix("Simplify <math"))
        XCTAssertTrue(inline.contains("<mfrac"))
        XCTAssertFalse(inline.contains("\\frac"))
        XCTAssertTrue(r.transform("\\[ x^2 \\]").contains("display=\"block\""))
        XCTAssertTrue(r.transform("$$ \\int_0^1 x\\,dx $$").contains("<math"))
        // Plain-text math is tidied, then drawn.
        let tidy = r.transform("What is the derivative of 4√x?")
        XCTAssertTrue(tidy.contains("<msqrt>"), tidy)
        // Entities inside TeX are decoded first.
        XCTAssertTrue(r.transform("\\( x &lt; 2 \\)").contains("&lt;") || r.transform("\\( x &lt; 2 \\)").contains("<mo>&lt;"))
        // Bad TeX falls back to its source, escaped, in <code>.
        let bad = r.transform("Oops \\( \\frac{1 \\) <b>end</b>")
        XCTAssertTrue(bad.contains("<code class=\"tex\">\\( \\frac{1 \\)</code>"), bad)
        XCTAssertTrue(bad.contains("<b>end</b>"))
        // Prose and code untouched.
        XCTAssertEqual(r.transform("Meet at 12:05."), "Meet at 12:05.")
        XCTAssertEqual(r.transform("<code>\\(x\\)</code>"), "<code>\\(x\\)</code>")
    }

    /// The cases extension/lib/math.js tidyMath passes too (tests/math-dollar.test.js): "$x^2$"
    /// becomes \( \) on both, prices and "\$" stay. No plain-text math outside the dollars there.
    func testSharedSingleDollarCases() throws {
        let url = try XCTUnwrap(Bundle.module.url(forResource: "single-dollar", withExtension: "json", subdirectory: "Fixtures"))
        let cases = try XCTUnwrap(try JSONSerialization.jsonObject(with: Data(contentsOf: url)) as? [[String: String]])
        XCTAssertGreaterThanOrEqual(cases.count, 30)
        let r = try XCTUnwrap(Self.renderer)
        for c in cases {
            let input = try XCTUnwrap(c["input"]), output = try XCTUnwrap(c["output"])
            XCTAssertEqual(MathText.tidy(input), output, input)
            XCTAssertEqual(MathText.singleDollars(input), output, input)
            XCTAssertEqual(MathText.tidy(output), output, "idempotent: \(input)")
            // What changed is drawn (the noted cases are tidyMath's own quirks, kept equal only).
            if input != output && c["note"] == nil { XCTAssertTrue(r.transform(input).contains("<math"), input) }
        }
    }

    func testSingleDollarMathOnTheCardPageAndInExports() throws {
        let r = try XCTUnwrap(Self.renderer)
        let drawn = r.transform(CardHTML.sanitize("Solve $x^2<4$ now"))
        XCTAssertTrue(drawn.hasPrefix("Solve <math"), drawn)
        XCTAssertTrue(drawn.contains("<mo>&lt;</mo><mn>4</mn>"), drawn)
        XCTAssertTrue(drawn.hasSuffix("</math> now"), drawn)
        XCTAssertEqual(r.transform("Costs $5 and $10"), "Costs $5 and $10")
        XCTAssertEqual(r.transform("\\$x^2$ stays"), "\\$x^2$ stays")
        let card = Card(id: "d", type: .basic, front: "Solve $x^2<4$ for $5", back: "$\\frac{a}{b}$")
        let sc = StudyCard(card: card, ord: 0, deckId: "d")
        let back = CardPage.html(sc, side: .back, deck: nil, design: Design(), math: r.transform)
        XCTAssertFalse(back.contains("$x^2"), back)
        XCTAssertTrue(back.contains("<mfrac>"), back)
        XCTAssertTrue(back.contains("</math> for $5"), back)
        let cloze = Card(id: "c", type: .cloze, front: "{{c1::$x^2$}} is the area")
        let answer = CardPage.html(StudyCard(card: cloze, ord: 0, deckId: "d"), side: .back, deck: nil, design: Design(), math: r.transform)
        XCTAssertTrue(answer.contains("<math"), answer)
        // Anki's text import keeps the card text as written, as Chrome's exports do (extension/lib/anki-notes.js).
        XCTAssertTrue(QuizExport.anki([card], deckName: "D").contains("Solve $x^2&lt;4$ for $5\t$\\frac{a}{b}$"))
        // Quiz text reads the math, as plainText in extension/lib/quiz.js.
        XCTAssertEqual(QuizItems.plain(CardHTML.sanitize("Solve $x^2<4$ for $5")), "Solve x²<4 for $5")
        XCTAssertEqual(QuizItems.plain("$\\frac{a}{b}$"), "a/b")
        // Cards from the on-device model are stored with \\( \\), as Chrome's generator stores them.
        let made = try XCTUnwrap(CardCleanup.tidy(DraftCard(type: .basic, front: "What is $\\frac{d}{dx} x^n$?", back: "$n x^{n-1}$, not $5")))
        XCTAssertEqual(made.front, "What is \\(\\frac{d}{dx} x^n\\)?")
        XCTAssertEqual(made.back, "\\(n x^{n-1}\\), not $5")
    }

    func testCardPageUsesMath() throws {
        let r = try XCTUnwrap(Self.renderer)
        let c = Card(id: "m", type: .basic, front: "Derivative of \\(x^4\\)?", back: "\\(4x^3\\)",
                     extra: "<ol><li>Bring down 4</li><li>Subtract 1</li></ol>",
                     diagram: "<figure class=\"cd-fig\"><svg class=\"cd-viz\"><text>x^2</text></svg></figure>")
        let sc = StudyCard(card: c, ord: 0, deckId: "d")
        let back = CardPage.html(sc, side: .back, deck: nil, design: Design(), math: r.transform)
        XCTAssertFalse(back.contains("\\(x^4\\)"))
        XCTAssertTrue(back.contains("<math"))
        XCTAssertTrue(back.contains("<text>x^2</text>"), "diagram untouched")
        XCTAssertTrue(back.contains("<ol><li>Bring down 4</li>"))
        XCTAssertTrue(back.contains(".extra ol"))
        XCTAssertTrue(CardPage.html(sc, side: .front, deck: nil, design: Design()).contains("\\(x^4\\)"), "no transform by default")
    }
}
