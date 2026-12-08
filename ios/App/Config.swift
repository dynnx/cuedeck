import Foundation

/// Build settings the owner fills in (docs/PLAN-1.4-easier.md, "GitHub sign-in").
enum Config {
    /// Client id of CueDeck's GitHub OAuth app (device flow enabled, no secret). While it is
    /// empty, Settings hides "Sign in with GitHub" and only the token field shows.
    static let githubClientID = "Ov23lip58fXE1kHIKwnQ"
}
