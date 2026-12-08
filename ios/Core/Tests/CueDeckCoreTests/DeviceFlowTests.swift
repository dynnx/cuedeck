import XCTest
@testable import CueDeckCore

/// GitHub's device-flow endpoints, played from a script of answers.
final class ScriptedGitHub: HTTP, @unchecked Sendable {
    var answers: [[String: Any]]
    var requests: [URLRequest] = []
    init(_ answers: [[String: Any]]) { self.answers = answers }

    func send(_ req: URLRequest) async throws -> (Data, HTTPURLResponse) {
        requests.append(req)
        let a = answers.isEmpty ? ["error": "unexpected"] : answers.removeFirst()
        return (try JSONSerialization.data(withJSONObject: a), HTTPURLResponse(url: req.url!, statusCode: 200, httpVersion: nil, headerFields: [:])!)
    }

    func form(_ i: Int) -> String { String(decoding: requests[i].httpBody ?? Data(), as: UTF8.self) }
}

final class SleepLog: @unchecked Sendable { var waits: [Double] = [] }

final class DeviceFlowTests: XCTestCase {
    let codeAnswer: [String: Any] = ["device_code": "dev123", "user_code": "WDJB-MJHT", "verification_uri": "https://github.com/login/device",
                                     "expires_in": 900, "interval": 5]

    func testCodeThenPollsUntilToken() async throws {
        let gh = ScriptedGitHub([codeAnswer, ["error": "authorization_pending"], ["error": "slow_down", "interval": 10],
                                 ["error": "authorization_pending"], ["access_token": "gho_abc", "token_type": "bearer", "scope": "gist"]])
        let flow = GitHubDeviceFlow(clientID: "Iv1.test", http: gh)
        let code = try await flow.start()
        XCTAssertEqual(code.userCode, "WDJB-MJHT")
        XCTAssertEqual(code.interval, 5)
        XCTAssertEqual(gh.requests[0].url, GitHubDeviceFlow.codeURL)
        XCTAssertEqual(gh.requests[0].httpMethod, "POST")
        XCTAssertEqual(gh.requests[0].value(forHTTPHeaderField: "Accept"), "application/json")
        XCTAssertEqual(gh.form(0), "client_id=Iv1.test&scope=gist")

        let log = SleepLog()
        let token = try await flow.waitForToken(code, sleep: { log.waits.append($0) })
        XCTAssertEqual(token, "gho_abc")
        XCTAssertEqual(log.waits, [5, 5, 10, 10], "slow_down raises the interval and keeps it")
        XCTAssertEqual(gh.requests[1].url, GitHubDeviceFlow.tokenURL)
        XCTAssertTrue(gh.form(1).contains("grant_type=urn%3Aietf%3Aparams%3Aoauth%3Agrant-type%3Adevice_code"))
        XCTAssertTrue(gh.form(1).contains("device_code=dev123"))
    }

    func testExpiredAndDenied() async throws {
        for (answer, expected) in [("expired_token", DeviceFlowError.expired), ("access_denied", .denied)] {
            let gh = ScriptedGitHub([codeAnswer, ["error": answer]])
            let flow = GitHubDeviceFlow(clientID: "x", http: gh)
            let code = try await flow.start()
            do {
                _ = try await flow.waitForToken(code, sleep: { _ in })
                XCTFail("should throw")
            } catch let e as DeviceFlowError {
                XCTAssertEqual(e, expected)
            }
        }
        // Past the code's lifetime without an answer: expired, without asking again.
        let gh = ScriptedGitHub([codeAnswer])
        let flow = GitHubDeviceFlow(clientID: "x", http: gh)
        let code = try await flow.start()
        let clock = SleepLog()
        do {
            // The clock jumps 1000 s while the app waits for the first poll.
            _ = try await flow.waitForToken(code, now: { Date(timeIntervalSince1970: clock.waits.reduce(0, +)) },
                                            sleep: { _ in clock.waits.append(1000) })
            XCTFail("should throw")
        } catch let e as DeviceFlowError {
            XCTAssertEqual(e, .expired)
        }
        XCTAssertEqual(gh.requests.count, 1)
    }
}
