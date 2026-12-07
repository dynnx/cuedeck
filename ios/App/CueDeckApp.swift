import SwiftUI
import CueDeckCore

@main
struct CueDeckApp: App {
    @State private var model = AppModel()
    @Environment(\.scenePhase) private var phase

    var body: some Scene {
        WindowGroup {
            DeckListView()
                .environment(model)
                .task { await model.sync() }
                .task {
                    // Due counts move with the clock.
                    while !Task.isCancelled {
                        try? await Task.sleep(for: .seconds(60))
                        model.tick += 1
                    }
                }
        }
        .onChange(of: phase) { _, p in
            if p == .active { model.tick += 1; Task { await model.sync() } }
            if p == .background { Task { await model.syncIfDirty() } }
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
