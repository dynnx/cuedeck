import XCTest
@testable import CueDeckCore

// The same cases as tests/exam.test.js (exam.js is the source of truth).
final class ExamTests: XCTestCase {
    let cal = Calendar.current
    func at(_ y: Int, _ m: Int, _ d: Int, _ h: Int = 12) -> Double {
        cal.date(from: DateComponents(year: y, month: m, day: d, hour: h))!.timeIntervalSince1970 * 1000
    }
    var now: Double { at(2026, 12, 10, 15) }
    let day = 86_400_000.0

    func testReadAndMerge() {
        XCTAssertEqual(Exam(json: ["day": "2026-12-18", "updated": 5])?.day, "2026-12-18")
        XCTAssertNil(Exam(json: ["day": "Dec 18"]))
        XCTAssertEqual(Exam(json: ["day": "", "updated": 9]), Exam(day: "", updated: 9))
        let m = Exam.merge(["a": Exam(day: "2026-12-18", updated: 5), "b": Exam(day: "2026-12-20", updated: 9)],
                           ["a": Exam(day: "", updated: 7), "b": Exam(day: "2026-12-21", updated: 3)], now: now)
        XCTAssertEqual(m, ["a": Exam(day: "", updated: 7), "b": Exam(day: "2026-12-20", updated: 9)])
    }

    func testDaysLeftAndLabel() {
        let ex = Exam(day: "2026-12-14", updated: 1)
        XCTAssertEqual(ex.daysLeft(now: now), 4)
        XCTAssertEqual(Exam(day: "2026-12-11", updated: 1).daysLeft(now: at(2026, 12, 11, 2)), 1, "2 am is still yesterday's study day")
        XCTAssertFalse(Exam(day: "2026-12-09", updated: 1).isActive(now: now))
        XCTAssertNil(Exam(day: "", updated: 1).daysLeft(now: now))
        XCTAssertEqual(ex.label(now: now), "Test in 4 days")
        XCTAssertEqual(Exam(day: "2026-12-11", updated: 1).label(now: now), "Test tomorrow")
        XCTAssertEqual(Exam(day: "2026-12-10", updated: 1).label(now: now), "Test today")
    }

    func testNewLimit() {
        let ex = Exam(day: "2026-12-14", updated: 1)
        XCTAssertEqual(ex.newLimit(unseen: 90, seenToday: 0, base: 20, now: now), 30)
        XCTAssertEqual(ex.newLimit(unseen: 30, seenToday: 0, base: 20, now: now), 20)
        XCTAssertEqual(ex.newLimit(unseen: 50, seenToday: 10, base: 5, now: now), 20)
        XCTAssertEqual(Exam(day: "2026-12-11", updated: 1).newLimit(unseen: 70, seenToday: 0, base: 20, now: now), 70)
        XCTAssertEqual(Exam(day: "2026-12-01", updated: 1).newLimit(unseen: 70, seenToday: 0, base: 20, now: now), 20)
    }

    func testQueueTakesPerDeckLimit() {
        func deck(_ id: String) -> Deck {
            Deck(json: ["id": id, "title": id, "cards": (0..<40).map { ["id": "\(id)\($0)", "type": "basic", "front": "q\($0)", "back": "a"] }])!
        }
        let p = StudyQueue.plan(decks: [deck("A"), deck("B")], reviews: [:], log: DayLog(),
                                limits: Limits(newPerDay: 5, reviewsPerDay: 100, perDeckNew: ["A": 30]), now: now)
        XCTAssertEqual(p.new.filter { $0.deckId == "A" }.count, 30)
        XCTAssertEqual(p.new.filter { $0.deckId == "B" }.count, 5)
    }

    func review(due: Double, last: Double, state: CardState = .review, s: Double = 20, lapses: Int = 0) -> Review {
        var r = Review(); r.state = state; r.due = due; r.last = last; r.s = s; r.d = 5; r.lapses = lapses; return r
    }

    func testClampAndDueForTest() {
        let ex = Exam(day: "2026-12-18", updated: 1)
        let eve = StudyQueue.dayBounds(at(2026, 12, 17)).start
        let far = review(due: at(2027, 1, 19), last: now - day)
        XCTAssertEqual(ex.clamp(far, now: now).due, eve)
        let near = review(due: at(2026, 12, 12), last: now - day)
        XCTAssertEqual(ex.clamp(near, now: now), near)
        XCTAssertEqual(Exam(day: "2026-12-11", updated: 1).clamp(far, now: now).due, StudyQueue.dayBounds(now).end)
        XCTAssertEqual(ex.clamp(review(due: at(2027, 1, 19), last: now, state: .learning), now: now).due, at(2027, 1, 19))
        let out = ex.dueForTest(["far": far, "near": near, "other": far], ids: ["far", "near"], now: now)
        XCTAssertEqual(out["far"]?.due, eve)
        XCTAssertEqual(out["near"], near)
        XCTAssertEqual(out["other"], far)
        let answered = review(due: eve + day, last: eve + 3_600_000)
        XCTAssertEqual(ex.dueForTest(["far": answered], ids: ["far"], now: eve + 7_200_000)["far"], answered)
    }

    func testReadinessAndWeakest() {
        let sch = Scheduler()
        let ex = Exam(day: "2026-12-14", updated: 1)
        let strong = review(due: now + 30 * day, last: now - day, s: 60)
        let shaky = review(due: now, last: now - 5 * day, s: 2, lapses: 3)
        let reviews = ["s": strong, "w": shaky]
        let rd = ex.readiness(ids: ["s", "w", "n"], reviews: reviews, scheduler: sch)
        XCTAssertEqual(rd.unseen, 1)
        let pS = sch.retrievability(elapsedDays: (ex.testTime() - strong.last) / day, s: 60)
        let pW = sch.retrievability(elapsedDays: (ex.testTime() - shaky.last) / day, s: 2)
        XCTAssertEqual(rd.pct, Int(((pS + pW) / 3 * 100).rounded()))
        XCTAssertEqual(ex.weakest(ids: ["s", "w", "n"], reviews: reviews, n: 3, scheduler: sch), ["w", "s", "n"])
        XCTAssertEqual(ex.weakest(ids: ["s", "w", "n"], reviews: reviews, n: 1, scheduler: sch), ["w"])
    }

    func testSyncCarriesTestDates() async throws {
        let gh = MockGitHub()
        let file: [String: Any] = ["format": "cuedeck-sync", "version": 1, "updated": 1, "decks": [String: Any](), "reviews": [String: Any](),
                                   "exams": ["A": ["day": "2026-12-18", "updated": 100], "B": ["day": "2026-12-20", "updated": 100]]]
        gh.gists = [["id": "g", "files": [GistClient.file: ["content": String(decoding: try JSONSerialization.data(withJSONObject: file), as: UTF8.self)]]]]
        let client = GistClient(token: "t", http: gh)
        var res = try await SyncEngine.sync(client: client, gistId: "g", local: [:],
                                            exams: ["A": Exam(day: "", updated: 200), "C": Exam(day: "2026-12-22", updated: 50)], now: now)
        XCTAssertTrue(res.wrote)
        XCTAssertEqual(res.exams, ["A": Exam(day: "", updated: 200), "B": Exam(day: "2026-12-20", updated: 100), "C": Exam(day: "2026-12-22", updated: 50)])
        res = try await SyncEngine.sync(client: client, gistId: "g", local: [:], exams: res.exams, now: now + 1000)
        XCTAssertFalse(res.wrote, "nothing new, nothing written")
    }

    func testPracticeRecordsMergeAcrossDevices() async throws {
        func rec(_ learn: [String: Int], _ starred: [String], _ match: Int?, _ sprint: Int?, _ updated: Double) -> PracticeRecord {
            var r = PracticeRecord(); r.learn = learn; r.starred = starred; r.bestMatch = match; r.bestSprint = sprint; r.updated = updated; return r
        }
        let phone = ["A": rec(["c1|0": 2], ["c1|0"], 9000, 400, 200), "B": rec([:], [], nil, 100, 50)]
        let chrome = ["A": rec(["c2|0": 1], [], 7000, 300, 100), "C": rec(["c9|0": 2], [], nil, nil, 10), "all": rec([:], [], nil, nil, 999)]
        let m = PracticeRecord.merge(phone, chrome)
        XCTAssertEqual(Set(m.keys), ["A", "B", "C"])
        XCTAssertEqual(m["A"], rec(["c1|0": 2], ["c1|0"], 7000, 400, 200))
        XCTAssertEqual(PracticeRecord.merge(m, chrome), m)
        // Same shape as Chrome's file.
        let back = PracticeRecord.readSync(m.mapValues { $0.syncJSON })
        XCTAssertEqual(back, m)
        let gh = MockGitHub()
        let file: [String: Any] = ["format": "cuedeck-sync", "version": 1, "updated": 1, "decks": [String: Any](), "reviews": [String: Any](),
                                   "practice": chrome.mapValues { $0.syncJSON }]
        gh.gists = [["id": "g", "files": [GistClient.file: ["content": String(decoding: try JSONSerialization.data(withJSONObject: file), as: UTF8.self)]]]]
        let client = GistClient(token: "t", http: gh)
        var res = try await SyncEngine.sync(client: client, gistId: "g", local: [:], practice: phone, now: now)
        XCTAssertTrue(res.wrote)
        XCTAssertEqual(res.practice, PracticeRecord.merge(PracticeRecord.readSync(file["practice"]), phone))
        res = try await SyncEngine.sync(client: client, gistId: "g", local: [:], practice: res.practice, now: now + 1000)
        XCTAssertFalse(res.wrote)
    }
}
