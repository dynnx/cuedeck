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
        XCTAssertEqual(Merge.reviews(["k": first], ["k": later])["k"], later)
        XCTAssertEqual(Merge.reviews(["k": later], ["k": first])["k"], later)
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
        XCTAssertEqual(Merge.reviews(["k": answered], ["k": undone])["k"], undone)
    }

    func testUndoOfFirstAnswerIsANewCard() {
        let answered = s.answer(nil, .good, now: t0)
        let undone = Review.undone(nil, current: answered, now: t0 + minute)
        XCTAssertEqual(undone.state, .new)
        XCTAssertEqual(undone.reps, 0)
        XCTAssertEqual(undone.updated, t0 + minute)
    }
}
