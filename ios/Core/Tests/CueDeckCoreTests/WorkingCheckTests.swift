import XCTest
@testable import CueDeckCore

final class WorkingCheckTests: XCTestCase {
    let steps = { (r: String) in #"<ol><li>\( a = \frac{v_f - v_i}{t} \)</li><li>\( a = \frac{19{,}000 - 8000}{25} = \frac{11000}{25} \)</li><li>\( a = "# + r + #"\ \text{m/s}^2 \)</li></ol>"# }

    func testWorkingThatAddsUp() {
        XCTAssertNil(WorkingCheck.problem(back: #"440 \( m/s^2 \)"#, extra: steps("440")))
        XCTAssertNil(WorkingCheck.problem(back: "19.6 cm²", extra: #"\( A = \pi r^2 = 3.1416 \times 2.5^2 \approx 19.6 \) cm²"#))
        XCTAssertNil(WorkingCheck.problem(back: "3.33 apples", extra: "10 / 3 = 3.33"))
        XCTAssertNil(WorkingCheck.problem(back: "x = 3", extra: "<ol><li>2x + 1 = 7</li><li>2x = 6</li><li>x = 3</li></ol>"))
        XCTAssertNil(WorkingCheck.problem(back: "5", extra: #"\( \sqrt{25} = 5 \)"#))
        XCTAssertNil(WorkingCheck.problem(back: "1945", extra: "Germany surrendered in May."))
    }

    func testWrongStep() {
        let p = WorkingCheck.problem(back: "700 m/s²", extra: #"\( a = \frac{19000 - 8000}{25} = 700 \) m/s²"#)
        XCTAssertEqual(p, "In the working, (19000-8000)/25 comes to 440, not 700.")
    }

    func testWorkingDisagreesWithAnswer() {
        XCTAssertEqual(WorkingCheck.problem(back: "700 m/s²", extra: steps("440")), "The working ends at 440, but the answer says 700.")
    }

    func testMissingWorking() {
        let q = "What is the acceleration of a spaceship that can accelerate from 8,000 m/s to 19,000 m/s in 25 seconds?"
        XCTAssertTrue(WorkingCheck.missingWorking(front: q, back: #"700 \( m/s^2 \)"#, extra: "The spaceship's acceleration is a constant rate of change of velocity."))
        XCTAssertFalse(WorkingCheck.missingWorking(front: q, back: "440 m/s²", extra: steps("440")))
        XCTAssertFalse(WorkingCheck.missingWorking(front: "When did WW2 end?", back: "1945", extra: ""))
    }
}
