import XCTest
@testable import CueDeckCore

// What the phone keeps after a sync: the result plus whatever changed while the request was out.
final class ReconcileTests: XCTestCase {
    func review(updated: Double, reps: Int) -> Review {
        var r = Review()
        r.updated = updated
        r.reps = reps
        return r
    }

    func testAnswerGivenDuringSyncIsKept() {
        // The sync sent reps 1 for card a; while it ran the student answered a again and b for the first time.
        let result = ["a|0": review(updated: 100, reps: 1), "c|0": review(updated: 50, reps: 3)]
        let current = ["a|0": review(updated: 200, reps: 2), "b|0": review(updated: 210, reps: 1)]
        let out = SyncReconcile.reviews(result: result, current: current, now: 1000)
        XCTAssertEqual(out["a|0"]?.reps, 2)
        XCTAssertEqual(out["b|0"]?.reps, 1)
        XCTAssertEqual(out["c|0"]?.reps, 3, "progress from another device still comes in")
    }

    func testNewerRemoteReviewStillWins() {
        let out = SyncReconcile.reviews(result: ["a|0": review(updated: 300, reps: 5)], current: ["a|0": review(updated: 200, reps: 2)], now: 1000)
        XCTAssertEqual(out["a|0"]?.reps, 5)
    }

    func testDeckMadeOrEditedDuringSyncIsKept() {
        let sent: [String: [String: Any]] = ["ios-a": ["id": "ios-a", "updated": 10], "ios-gone": ["id": "ios-gone", "updated": 10]]
        // The merge dropped ios-gone (moved to a library in Chrome) and brought in another phone's deck.
        let result: [String: [String: Any]] = ["ios-a": ["id": "ios-a", "updated": 10], "ios-other": ["id": "ios-other", "updated": 5]]
        let current: [String: [String: Any]] = ["ios-a": ["id": "ios-a", "updated": 20, "title": "edited"],
                                                "ios-gone": ["id": "ios-gone", "updated": 10],
                                                "ios-new": ["id": "ios-new", "updated": 30]]
        let out = SyncReconcile.phone(result: result, sent: sent, current: current)
        XCTAssertEqual(out["ios-a"]?["title"] as? String, "edited")
        XCTAssertNotNil(out["ios-new"])
        XCTAssertNotNil(out["ios-other"])
        XCTAssertNil(out["ios-gone"], "a deck the merge dropped and the phone didn't touch stays gone")
    }

    func testNewerRemoteDeckBeatsLocalChange() {
        let sent: [String: [String: Any]] = ["ios-a": ["id": "ios-a", "updated": 10]]
        let result: [String: [String: Any]] = ["ios-a": ["id": "ios-a", "updated": 40, "deleted": true]]
        let current: [String: [String: Any]] = ["ios-a": ["id": "ios-a", "updated": 20]]
        let out = SyncReconcile.phone(result: result, sent: sent, current: current)
        XCTAssertEqual(out["ios-a"]?["deleted"] as? Bool, true)
    }

    func testSentEditsAreForgottenNewerOnesStay() {
        let sent: [String: [String: Any]] = ["d/1": ["deck": "d", "card": "1", "updated": 10, "front": "a"],
                                             "d/2": ["deck": "d", "card": "2", "updated": 10, "front": "b"]]
        let current: [String: [String: Any]] = ["d/1": ["deck": "d", "card": "1", "updated": 10, "front": "a"],
                                                "d/2": ["deck": "d", "card": "2", "updated": 15, "front": "b again"],
                                                "d/3": ["deck": "d", "card": "3", "updated": 16, "deleted": true]]
        let out = SyncReconcile.pendingEdits(sent: sent, current: current, editsSent: true)
        XCTAssertEqual(Set(out.keys), ["d/2", "d/3"])
        XCTAssertEqual(out["d/2"]?["front"] as? String, "b again")
        XCTAssertEqual(SyncReconcile.pendingEdits(sent: sent, current: current, editsSent: false).count, 3)
    }
}
