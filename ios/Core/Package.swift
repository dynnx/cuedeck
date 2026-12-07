// swift-tools-version:5.9
// CueDeck's logic for the iPhone app (decks, scheduling, card pages, gist sync), kept apart from
// the UI so `swift test` checks it on the Mac.
import PackageDescription

let package = Package(
    name: "CueDeckCore",
    platforms: [.iOS(.v17), .macOS(.v14)],
    products: [.library(name: "CueDeckCore", targets: ["CueDeckCore"])],
    targets: [
        .target(name: "CueDeckCore"),
        .testTarget(name: "CueDeckCoreTests", dependencies: ["CueDeckCore"], resources: [.copy("Fixtures")]),
    ]
)
