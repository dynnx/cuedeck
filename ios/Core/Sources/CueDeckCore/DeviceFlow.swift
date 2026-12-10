import Foundation

// Signing in to GitHub with a code (OAuth device flow), docs/PLAN-1.4-easier.md, "GitHub sign-in".
// The app asks for a code, the user types it at github.com/login/device and approves, and the app
// polls until GitHub hands over a token with the `gist` scope. Client id only, no secret.

public struct DeviceCode: Sendable, Equatable {
    public let deviceCode: String
    public let userCode: String
    public let verificationURI: URL
    /// Seconds until the code stops working.
    public let expiresIn: Double
    /// Seconds to wait between polls.
    public let interval: Double
}

public enum DevicePoll: Sendable, Equatable {
    case token(String)
    case pending
    /// Poll less often: the new interval in seconds.
    case slowDown(Double)
    case expired
    case denied
}

public enum DeviceFlowError: LocalizedError, Equatable {
    case expired, denied, failed(String)

    public var errorDescription: String? {
        switch self {
        case .expired: return "The code expired before it was entered. Try again for a new code."
        case .denied: return "Sign-in was cancelled on GitHub."
        case .failed(let msg): return msg.isEmpty ? "GitHub sign-in didn't work. Try again, or paste a token." : msg
        }
    }
}

public struct GitHubDeviceFlow: Sendable {
    public static let codeURL = URL(string: "https://github.com/login/device/code")!
    public static let tokenURL = URL(string: "https://github.com/login/oauth/access_token")!
    public static let grant = "urn:ietf:params:oauth:grant-type:device_code"

    let clientID: String
    let http: HTTP

    public init(clientID: String, http: HTTP = URLSessionHTTP()) {
        self.clientID = clientID
        self.http = http
    }

    func post(_ url: URL, _ form: [String: String]) async throws -> [String: Any] {
        var req = URLRequest(url: url)
        req.httpMethod = "POST"
        req.setValue("application/json", forHTTPHeaderField: "Accept")
        req.setValue("application/x-www-form-urlencoded", forHTTPHeaderField: "Content-Type")
        req.cachePolicy = .reloadIgnoringLocalCacheData
        req.timeoutInterval = 30
        var allowed = CharacterSet.alphanumerics
        allowed.insert(charactersIn: "-._~")
        req.httpBody = Data(form.sorted { $0.key < $1.key }
            .map { "\($0.key)=\($0.value.addingPercentEncoding(withAllowedCharacters: allowed) ?? $0.value)" }
            .joined(separator: "&").utf8)
        let (data, resp) = try await http.send(req)
        let o = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any] ?? [:]
        if !(200..<300).contains(resp.statusCode) && o["error"] == nil {
            throw DeviceFlowError.failed("GitHub answered \(resp.statusCode).")
        }
        return o
    }

    /// Step 1: a code for the user to type at `verificationURI`.
    public func start() async throws -> DeviceCode {
        let o = try await post(Self.codeURL, ["client_id": clientID, "scope": "gist"])
        if let err = o["error"] as? String { throw DeviceFlowError.failed(J.str(o["error_description"]).isEmpty ? err : J.str(o["error_description"])) }
        let device = J.str(o["device_code"]), user = J.str(o["user_code"])
        guard !device.isEmpty, !user.isEmpty else { throw DeviceFlowError.failed("") }
        let uri = URL(string: J.str(o["verification_uri"])) ?? URL(string: "https://github.com/login/device")!
        return DeviceCode(deviceCode: device, userCode: user, verificationURI: uri,
                          expiresIn: J.num(o["expires_in"]) ?? 900, interval: max(J.num(o["interval"]) ?? 5, 1))
    }

    /// Step 2, once: whether the user has approved yet.
    public func poll(_ code: DeviceCode) async throws -> DevicePoll {
        let o = try await post(Self.tokenURL, ["client_id": clientID, "device_code": code.deviceCode, "grant_type": Self.grant])
        let token = J.str(o["access_token"])
        if !token.isEmpty { return .token(token) }
        switch J.str(o["error"]) {
        case "authorization_pending": return .pending
        case "slow_down": return .slowDown(J.num(o["interval"]) ?? 0)
        case "expired_token": return .expired
        case "access_denied": return .denied
        case "": throw DeviceFlowError.failed("")
        default:
            let d = J.str(o["error_description"])
            throw DeviceFlowError.failed(d.isEmpty ? J.str(o["error"]) : d)
        }
    }

    /// Polls with the returned interval until there is a token. `slow_down` adds 5 s (or takes
    /// GitHub's new interval); expiry and denial throw. `sleep` is injectable for tests.
    public func waitForToken(_ code: DeviceCode, now: @Sendable () -> Date = { Date() },
                             sleep: @Sendable (Double) async throws -> Void = { try await Task.sleep(nanoseconds: UInt64($0 * 1_000_000_000)) })
        async throws -> String {
        var interval = code.interval
        let deadline = now().addingTimeInterval(code.expiresIn)
        while true {
            try await sleep(interval)
            try Task.checkCancellation()
            if now() > deadline { throw DeviceFlowError.expired }
            switch try await poll(code) {
            case .token(let t): return t
            case .pending: continue
            case .slowDown(let next): interval = max(next, interval + 5)
            case .expired: throw DeviceFlowError.expired
            case .denied: throw DeviceFlowError.denied
            }
        }
    }
}
