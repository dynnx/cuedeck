import SwiftUI
import CueDeckCore

/// Match: 6 pairs as 12 tiles. Tap a prompt and its answer to clear them; a wrong pair adds a
/// second. The clock starts at the first tap. Best time kept per deck.
struct MatchView: View {
    @Environment(PracticeStore.self) private var store
    @Environment(\.dynamicTypeSize) private var typeSize
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    let deck: Deck
    let items: [PracticeItem]

    @State private var tiles: [MatchTile] = []
    @State private var selected: MatchTile?
    @State private var cleared: Set<String> = []
    @State private var wrong: Set<String> = []
    @State private var started: Date?
    @State private var now = Date()
    @State private var penalty = 0
    @State private var finalMs: Int?
    @State private var record: (best: Int, record: Bool, first: Bool)?
    @State private var hits = 0
    @State private var misses = 0
    @State private var boardMade = false

    private var elapsedMs: Int {
        if let finalMs { return finalMs }
        guard let started else { return 0 }
        return Int(now.timeIntervalSince(started) * 1000) + penalty
    }

    var body: some View {
        VStack(spacing: 0) {
            if boardMade && tiles.count < 4 {
                ContentUnavailableView("Not enough cards", systemImage: "square.grid.3x3",
                                       description: Text("Match needs at least 2 cards with different answers."))
            } else if let ms = finalMs {
                finished(ms)
            } else {
                board
            }
        }
        .sensoryFeedback(.success, trigger: hits)
        .sensoryFeedback(.error, trigger: misses)
        .onAppear { if !boardMade { newBoard() } }
        .task(id: started) {
            while started != nil && finalMs == nil && !Task.isCancelled {
                now = Date()
                try? await Task.sleep(for: .milliseconds(100))
            }
        }
    }

    private var board: some View {
        VStack(spacing: 0) {
            HStack {
                Label(PracticeFormat.time(ms: elapsedMs), systemImage: "stopwatch")
                    .font(.title3.weight(.semibold)).monospacedDigit()
                    .accessibilityLabel("Time")
                    .accessibilityValue(PracticeFormat.spokenTime(ms: elapsedMs))
                Spacer()
                if penalty > 0 {
                    Text("+\(penalty / 1000) s").font(.subheadline.weight(.semibold)).foregroundStyle(.red).monospacedDigit()
                        .accessibilityLabel("\(penalty / 1000) seconds added for wrong pairs")
                }
                if let best = store.record(deck.id).bestMatch {
                    Text("Best \(PracticeFormat.time(ms: best))").font(.subheadline).foregroundStyle(.secondary).monospacedDigit()
                }
            }
            .padding(.horizontal, 16).padding(.vertical, 10)
            ScrollView {
                LazyVGrid(columns: Array(repeating: GridItem(.flexible(), spacing: 10), count: typeSize.isAccessibilitySize ? 2 : 3),
                          spacing: 10) {
                    ForEach(tiles, id: \.key) { tile in tileView(tile) }
                }
                .padding(.horizontal, 16).padding(.bottom, 16)
            }
            if started == nil {
                Text("Tap a card, then its match. The clock starts at your first tap.")
                    .font(.footnote).foregroundStyle(.secondary).multilineTextAlignment(.center)
                    .padding(16)
            }
        }
    }

    private func tileView(_ tile: MatchTile) -> some View {
        let isCleared = cleared.contains(tile.key)
        let isSelected = selected?.key == tile.key
        let isWrong = wrong.contains(tile.key)
        return Button { tap(tile) } label: {
            Text(tile.text)
                .font(.subheadline.weight(tile.side == .prompt ? .semibold : .regular))
                .multilineTextAlignment(.center)
                .minimumScaleFactor(0.6)
                .lineLimit(6)
                .padding(8)
                .frame(maxWidth: .infinity, minHeight: typeSize.isAccessibilitySize ? 110 : 96)
                .background(isWrong ? Color.red.opacity(0.18) : isSelected ? Color.accentColor.opacity(0.18) : Color(.secondarySystemBackground),
                            in: RoundedRectangle(cornerRadius: 14, style: .continuous))
                .overlay(RoundedRectangle(cornerRadius: 14, style: .continuous)
                    .strokeBorder(isWrong ? Color.red : isSelected ? Color.accentColor : .clear, lineWidth: 2))
                .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .opacity(isCleared ? 0 : 1)
        .scaleEffect(isCleared && !reduceMotion ? 0.8 : 1)
        .disabled(isCleared)
        .accessibilityHidden(isCleared)
        .accessibilityLabel(tile.text)
        .accessibilityHint(tile.side == .prompt ? "Prompt" : "Answer")
        .accessibilityAddTraits(isSelected ? .isSelected : [])
    }

    private func finished(_ ms: Int) -> some View {
        let r = record
        return PracticeDone(symbol: r?.record == true ? "trophy.fill" : "checkmark.circle.fill", color: r?.record == true ? .yellow : .green,
                            title: PracticeFormat.time(ms: ms),
                            lines: [r?.record == true ? "New best time!" : r?.first == true ? "Your first time on this deck." :
                                        "Best \(PracticeFormat.time(ms: r?.best ?? ms)).",
                                    penalty > 0 ? "Includes \(penalty / 1000) s for wrong pairs." : "No wrong pairs."]) {
            Button { newBoard() } label: { Text("Play again").font(.headline).frame(maxWidth: .infinity, minHeight: 50) }
                .buttonStyle(.borderedProminent)
        }
        .accessibilityElement(children: .contain)
    }

    private func newBoard() {
        tiles = Practice.matchBoard(items)
        boardMade = true
        selected = nil
        cleared = []
        wrong = []
        started = nil
        penalty = 0
        finalMs = nil
        record = nil
    }

    private func tap(_ tile: MatchTile) {
        if started == nil { started = Date(); now = Date() }
        wrong = []
        guard let first = selected else { selected = tile; return }
        if first.key == tile.key { selected = nil; return }
        if Practice.isPair(first, tile) {
            withAnimation(.easeOut(duration: 0.2)) {
                cleared.insert(first.key)
                cleared.insert(tile.key)
            }
            selected = nil
            hits += 1
            if cleared.count == tiles.count { finish() }
        } else {
            penalty += Practice.matchPenalty
            wrong = [first.key, tile.key]
            selected = nil
            misses += 1
            Task {
                try? await Task.sleep(for: .milliseconds(450))
                wrong = []
            }
        }
    }

    private func finish() {
        guard let started else { return }
        let ms = Int(Date().timeIntervalSince(started) * 1000) + penalty
        finalMs = ms
        let r = Practice.keepBest(store.record(deck.id).bestMatch, ms, lowerIsBetter: true)
        record = r
        store.update(deck.id) { $0.bestMatch = r.best }
    }
}
