import SwiftUI
import CueDeckCore

@main
struct CueDeckApp: App {
    @State private var model = AppModel()
    @State private var practice = PracticeStore()
    @Environment(\.scenePhase) private var phase
    @AppStorage(Appearance.key) private var appearance = Appearance.system.rawValue

    var body: some Scene {
        WindowGroup {
            DeckListView()
                .environment(model)
                .environment(practice)
                // "Open in CueDeck" from Files, Safari or Mail: the PDF arrives as a file URL.
                .onOpenURL { url in
                    if url.isFileURL && url.pathExtension.lowercased() == "pdf" { model.openedPDF = url }
                    // A tap in Margin: "dynnx-cuedeck://deck/<recording>".
                    if let recording = MarginLink.deckLink(url) { model.openMarginDeck(recording) }
                }
                .onAppear { Appearance.apply(appearance); model.practiceStore = practice; model.checkForMargin() }
                .onChange(of: appearance) { _, a in Appearance.apply(a) }
                .task { model.practiceStore = practice; await model.sync() }
                .task { await SelfTest.runIfAsked() }
                .task { await SelfTest.voiceIfAsked(); await SelfTest.aheadIfAsked(model) }
                .task { await SelfTest.assignmentIfAsked(model) }
                // Load Temml once, off the main thread, before the first card needs it.
                .task { await Task.detached(priority: .utility) { _ = CardMath.renderer }.value }
                .task {
                    // Due counts move with the clock.
                    while !Task.isCancelled {
                        try? await Task.sleep(for: .seconds(60))
                        model.tick += 1
                    }
                }
        }
        .onChange(of: phase) { _, p in
            if p == .active { model.tick += 1; Appearance.apply(appearance); model.checkForMargin(); Task { await model.sync() } }
            // Margin may be the next app on screen: give it today's numbers.
            if p != .active { model.publishToMargin() }
            if p == .background { Task { await model.syncIfDirty() } }
        }
    }
}

/// Light, dark or the iPhone's own setting (Settings → Appearance). Set on the windows rather
/// than with .preferredColorScheme, which doesn't go back to the system setting once changed;
/// sheets and the card pages (WKWebView, prefers-color-scheme) follow the window.
enum Appearance: String, CaseIterable, Identifiable {
    case system, light, dark
    static let key = "appearance"
    var id: String { rawValue }
    var label: String {
        switch self {
        case .system: "Match iPhone"
        case .light: "Light"
        case .dark: "Dark"
        }
    }
    var style: UIUserInterfaceStyle {
        switch self {
        case .system: .unspecified
        case .light: .light
        case .dark: .dark
        }
    }

    @MainActor static func apply(_ raw: String) {
        let style = (Appearance(rawValue: raw) ?? .system).style
        for case let scene as UIWindowScene in UIApplication.shared.connectedScenes {
            for window in scene.windows where window.overrideUserInterfaceStyle != style {
                window.overrideUserInterfaceStyle = style
            }
        }
    }
}

/// New · learning · due, in Anki's colours.
struct CountsView: View {
    let counts: Counts
    var size: Font = .subheadline

    var body: some View {
        HStack(spacing: 10) {
            Text("\(counts.new)").foregroundStyle(counts.new > 0 ? Color.blue : Color.secondary.opacity(0.5))
            Text("\(counts.learn)").foregroundStyle(counts.learn > 0 ? Color.orange : Color.secondary.opacity(0.5))
            Text("\(counts.review)").foregroundStyle(counts.review > 0 ? Color.green : Color.secondary.opacity(0.5))
        }
        .font(size.weight(.semibold))
        .monospacedDigit()
        .accessibilityElement(children: .ignore)
        .accessibilityLabel("\(counts.new) new, \(counts.learn) learning, \(counts.review) to review")
    }
}
