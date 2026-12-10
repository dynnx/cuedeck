import XCTest
@testable import CueDeckCore

// A clock that moved: answers and undos after the clock was set back, as tests/fsrs-edge.test.js.
final class ClockTests: XCTestCase {
    let s = Scheduler()
    let t0 = 1_765_000_000_000.0
    let minute = 60_000.0

    func testAnswerAfterClockWentBackStillWinsTheMerge() {
        let first = s.answer(nil, .good, now: t0)
        XCTAssertEqual(first.updated, t0, "with a normal clock the stamp is now")
        // The clock is set back an hour; the next answer is still the newest change.
        let later = s.answer(first, .again, now: t0 - 60 * minute)
        XCTAssertEqual(later.updated, t0 + 1)
        XCTAssertEqual(later.last, t0 - 60 * minute, "scheduling uses the clock as it is")
        XCTAssertEqual(later.reps, 2)
        // Another device still has the first answer: the later one wins either way round.
        XCTAssertEqual(Merge.reviews(["k": first], ["k": later], now: t0)["k"], later)
        XCTAssertEqual(Merge.reviews(["k": later], ["k": first], now: t0)["k"], later)
    }

    func testNormalClockKeepsStampAtNow() {
        let first = s.answer(nil, .good, now: t0)
        let next = s.answer(first, .good, now: t0 + 5 * minute)
        XCTAssertEqual(next.updated, t0 + 5 * minute)
    }

    func testUndoAfterClockWentBackWinsOverTheAnswer() {
        let before = s.answer(nil, .good, now: t0)
        let answered = s.answer(before, .easy, now: t0 + minute)
        let undone = Review.undone(before, current: answered, now: t0 - 60 * minute)
        XCTAssertEqual(undone.updated, t0 + minute + 1)
        XCTAssertEqual(undone.reps, before.reps)
        XCTAssertEqual(undone.state, before.state)
        XCTAssertEqual(Merge.reviews(["k": answered], ["k": undone], now: t0)["k"], undone)
    }

    func testUndoOfFirstAnswerIsANewCard() {
        let answered = s.answer(nil, .good, now: t0)
        let undone = Review.undone(nil, current: answered, now: t0 + minute)
        XCTAssertEqual(undone.state, .new)
        XCTAssertEqual(undone.reps, 0)
        XCTAssertEqual(undone.updated, t0 + minute)
    }

    // MARK: A clock set far ahead (as tests/sync-edge.test.js)

    let day = 86_400_000.0
    var year: Double { 365 * day }

    func review(_ updated: Double, due: Double = 1) -> Review {
        var r = Review(); r.state = .review; r.reps = 1; r.s = 3; r.d = 5; r.due = due; r.last = t0 - day; r.updated = updated
        return r
    }

    func testStampMoreThanADayAheadCountsAsNow() {
        XCTAssertEqual(Stamp.maxAhead, day)
        XCTAssertEqual(Stamp.seen(t0 + year, now: t0), t0)
        XCTAssertEqual(Stamp.seen(t0 + day + 1, now: t0), t0)
        XCTAssertEqual(Stamp.seen(t0 + day, now: t0), t0 + day, "a clock a few hours off still counts")
        XCTAssertEqual(Stamp.seen(t0 - 5, now: t0), t0 - 5)
    }

    func testFutureReviewCountsAsNowAndTheNextAnswerWins() {
        let remote = ["x|0": review(t0 + year, due: 1), "y|0": review(t0 - day, due: 5)]
        let local = ["x|0": review(t0 - 5, due: 99), "y|0": review(t0 + year, due: 7)]
        let merged = Merge.reviews(remote, local, now: t0)
        XCTAssertEqual(merged["x|0"]?.due, 1, "the file's future answer still counts, as now")
        XCTAssertEqual(merged["x|0"]?.updated, t0)
        XCTAssertEqual(merged["y|0"]?.due, 7, "a future answer here counts as now and beats an older one")
        XCTAssertEqual(merged["y|0"]?.updated, t0)
        // The next answer, with the right clock, wins (it lost for a year before).
        let next = s.answer(merged["x|0"], .good, now: t0 + minute)
        XCTAssertEqual(Merge.reviews(merged, ["x|0": next], now: t0 + 2 * minute)["x|0"], next)
        // A copy still holding the future stamp of the same answer changes nothing.
        let again = Merge.reviews(merged, ["y|0": review(t0 + year, due: 7)], now: t0 + 2 * minute)
        XCTAssertEqual(again, merged)
        XCTAssertEqual(SyncReconcile.reviews(result: merged, current: local, now: t0 + 2 * minute)["y|0"], merged["y|0"])
    }

    func testFuturePhoneDeckAndTombstoneAreWrittenAsNow() {
        let deck = PhoneDecks.entry(id: "ios-a", title: "Calc", cards: [DraftCard(type: .basic, front: "Q", back: "A")], updated: t0 + year)
        // Another phone (clock a year ahead) deleted it; this phone made it again since.
        var m = PhoneDecks.merge(local: ["ios-a": PhoneDecks.entry(id: "ios-a", title: "Calc 2", cards: [], updated: t0 - minute)],
                                 remoteDecks: ["ios-a": PhoneDecks.tombstone(id: "ios-a", updated: t0 + year)], now: t0)
        XCTAssertEqual(m.phone["ios-a"] as NSDictionary?, PhoneDecks.tombstone(id: "ios-a", updated: t0) as NSDictionary)
        m = PhoneDecks.merge(local: ["ios-a": PhoneDecks.entry(id: "ios-a", title: "Calc 2", cards: [], updated: t0 + minute)],
                             remoteDecks: m.decks, now: t0 + 2 * minute)
        XCTAssertFalse(PhoneDecks.deleted(m.phone["ios-a"]!), "the next real change wins")
        // A deck from the future is written as now, once: the same deck again changes nothing.
        let first = PhoneDecks.merge(local: [:], remoteDecks: ["ios-a": deck, "set-b": ["id": "set-b", "updated": t0 + year]], now: t0)
        XCTAssertEqual(PhoneDecks.updated(first.phone["ios-a"]!), t0)
        XCTAssertEqual((first.decks["set-b"] as? [String: Any]).map(PhoneDecks.updated), t0 + year, "browser decks are left as they are")
        let second = PhoneDecks.merge(local: ["ios-a": deck], remoteDecks: first.decks, now: t0 + minute)
        XCTAssertTrue(PhoneDecks.same(second.decks, first.decks))
    }

    func testFutureStampsAreFixedInTheFileOnce() async throws {
        let gh = MockGitHub()
        let file: [String: Any] = ["format": "cuedeck-sync", "version": 1, "updated": 1, "decks": [String: Any](),
                                   "reviews": ["x|0": review(t0 + year, due: 1).json]]
        gh.gists = [["id": "g", "files": [GistClient.file: ["content": String(decoding: try JSONSerialization.data(withJSONObject: file), as: UTF8.self)]]]]
        let client = GistClient(token: "t", http: gh)
        let stale = ["x|0": review(t0 + year, due: 1)] // this phone got the bad copy before
        var res = try await SyncEngine.sync(client: client, gistId: "g", local: stale, now: t0)
        XCTAssertTrue(res.wrote)
        XCTAssertEqual(res.reviews["x|0"]?.updated, t0)
        let kept = SyncReconcile.reviews(result: res.reviews, current: stale, now: t0)
        XCTAssertEqual(kept["x|0"]?.updated, t0)
        res = try await SyncEngine.sync(client: client, gistId: "g", local: kept, now: t0 + minute)
        XCTAssertFalse(res.wrote, "fixed once, not on every sync")
        res = try await SyncEngine.sync(client: client, gistId: "g", local: stale, now: t0 + 2 * minute)
        XCTAssertFalse(res.wrote, "even from a phone that still holds the future copy")
    }

    func testFutureEditCountsAsNowAndTheNextEditWins() {
        func e(_ updated: Double, _ back: String) -> [String: Any] { ["deck": "d", "card": "1", "updated": updated, "back": back] }
        // Another phone (clock a year ahead) edited the card; this phone edited it a minute ago.
        var m = CardEdits.merge(["d/1": e(t0 + year, "future")], ["d/1": e(t0 - minute, "mine")], now: t0)
        XCTAssertEqual(m["d/1"]?["back"] as? String, "future", "the future edit still counts, as now")
        XCTAssertEqual(m["d/1"].map(CardEdits.updated), t0, "...and is written as now")
        // The next edit wins (it lost for a year before).
        m = CardEdits.merge(m, ["d/1": e(t0 + minute, "next")], now: t0 + 2 * minute)
        XCTAssertEqual(m["d/1"]?["back"] as? String, "next")
        // A copy still holding the future stamp of the same edit changes nothing.
        let fixed = CardEdits.merge(["d/1": e(t0 + year, "future")], [:], now: t0)
        let again = CardEdits.merge(fixed, ["d/1": e(t0 + year, "future")], now: t0 + minute)
        XCTAssertEqual(again["d/1"].map(CardEdits.updated), t0)
        XCTAssertEqual(CardEdits.merge(["d/1": e(t0 + day, "close")], [:], now: t0)["d/1"].map(CardEdits.updated), t0 + day,
                       "up to a day ahead is kept as it is")
    }

    func fileIn(_ gh: MockGitHub) throws -> SyncDoc {
        let f = (gh.gists[0]["files"] as! [String: Any])[GistClient.file] as! [String: Any]
        return try SyncDoc(data: Data((f["content"] as! String).utf8))
    }

    func testFutureEditAndFileStampAreWrittenAsNowOnce() async throws {
        let gh = MockGitHub()
        let file: [String: Any] = ["format": "cuedeck-sync", "version": 1, "updated": t0 + year, "decks": [String: Any](), "reviews": [String: Any](),
                                   "edits": ["d/1": ["deck": "d", "card": "1", "updated": t0 + year, "back": "future"]]]
        gh.gists = [["id": "g", "files": [GistClient.file: ["content": String(decoding: try JSONSerialization.data(withJSONObject: file), as: UTF8.self)]]]]
        let client = GistClient(token: "t", http: gh)
        var res = try await SyncEngine.sync(client: client, gistId: "g", local: [:], now: t0)
        XCTAssertTrue(res.wrote)
        var out = try fileIn(gh)
        XCTAssertEqual(out.updated, t0, "the file's own stamp from the future is written as now")
        XCTAssertEqual(CardEdits.read(out.raw["edits"])["d/1"].map(CardEdits.updated), t0)
        // This phone's edit made after that wins.
        let mine = ["d/1": CardEdits.deletion(deck: "d", card: "1", updated: t0 + minute)]
        res = try await SyncEngine.sync(client: client, gistId: "g", local: [:], edits: mine, now: t0 + 2 * minute)
        XCTAssertTrue(res.wrote)
        out = try fileIn(gh)
        XCTAssertEqual(CardEdits.read(out.raw["edits"])["d/1"]?["deleted"] as? Bool, true)
        res = try await SyncEngine.sync(client: client, gistId: "g", local: [:], edits: mine, now: t0 + 3 * minute)
        XCTAssertFalse(res.wrote, "nothing new: no write")
    }
}
