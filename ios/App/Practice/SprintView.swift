import SwiftUI
import CueDeckCore

/// Sprint: 60 seconds of multiple choice. A right answer scores 100 plus up to 50 for speed, times
/// the streak multiplier (×2 from 3 in a row, ×3 from 6, ×4 from 10). A wrong answer ends the
/// streak and costs 3 seconds. Best score kept per deck.
struct SprintView: View {
    @Environment(PracticeStore.self) private var store
    let deck: Deck
    let items: [PracticeItem]
    let pool: [PracticeItem]
    let settings: PracticeSettings

    @State private var phase = Phase.ready
    @State private var started = Date()
    @State private var now = Date()
    @State private var lost = 0
    @State private var score = 0
    @State private var streak = 0
    @State private var bestStreak = 0
    @State private var rightCount = 0
    @State private var answered = 0
    @State private var question: Question?
    @State private var asked = Date()
    @State private var picked: Int?
    @State private var lastPoints: Int?
    @State private var record: (best: Int, record: Bool, first: Bool)?
    @State private var hits = 0
    @State private var misses = 0

    enum Phase { case ready, running, over }

    struct Question {
        let item: PracticeItem
        let options: [String]
        let correct: Int
    }

    /// Items with at least one wrong answer to choose from (worked out once).
    @State private var askable: [PracticeItem] = []

    private var remainingMs: Int {
        max(0, Practice.sprintMs - Int(now.timeIntervalSince(started) * 1000) - lost)
    }

    var body: some View {
        VStack(spacing: 0) {
            switch phase {
            case .ready: ready
            case .running: running
            case .over: over
            }
        }
        .sensoryFeedback(.success, trigger: hits)
        .sensoryFeedback(.error, trigger: misses)
        .onAppear { askable = items.filter { !Practice.wrongAnswers($0, pool, n: 1).isEmpty } }
        .task(id: phase) {
            while phase == .running && !Task.isCancelled {
                now = Date()
                if remainingMs <= 0 { end(); break }
                try? await Task.sleep(for: .milliseconds(100))
            }
        }
    }

    // MARK: Screens

    private var ready: some View {
        let best = store.record(deck.id).bestSprint
        return PracticeDone(symbol: "bolt.fill", color: .orange, title: "60 seconds",
                            lines: ["Answer as many as you can. Quick answers and streaks score more; a wrong one costs 3 seconds.",
                                    best.map { "Best \($0.formatted())" } ?? ""].filter { !$0.isEmpty }) {
            if askable.isEmpty {
                Text("Sprint needs cards with other answers to choose from.").font(.subheadline).foregroundStyle(.secondary)
            }
            Button { start() } label: { Text("Start").font(.headline).frame(maxWidth: .infinity, minHeight: 50) }
                .buttonStyle(.borderedProminent)
                .disabled(askable.isEmpty)
                .keyboardShortcut(.return, modifiers: [])
        }
    }

    private var running: some View {
        VStack(spacing: 0) {
            HStack(alignment: .firstTextBaseline) {
                Label("\(Int((Double(remainingMs) / 1000).rounded(.up)))", systemImage: "timer")
                    .font(.title2.weight(.bold)).monospacedDigit()
                    .foregroundStyle(remainingMs < 10_000 ? .red : .primary)
                    .accessibilityLabel("Seconds left")
                    .accessibilityValue("\(remainingMs / 1000)")
                Spacer()
                VStack(alignment: .trailing, spacing: 2) {
                    Text(score.formatted()).font(.title2.weight(.bold)).monospacedDigit()
                        .contentTransition(.numericText())
                        .accessibilityLabel("Score")
                        .accessibilityValue(score.formatted())
                    if Practice.multiplier(streak) > 1 {
                        Text("×\(Practice.multiplier(streak)) · \(streak) in a row").font(.caption.weight(.semibold)).foregroundStyle(.orange)
                    } else if let p = lastPoints {
                        Text(p > 0 ? "+\(p)" : "−3 s").font(.caption.weight(.semibold)).foregroundStyle(p > 0 ? .green : .red)
                    }
                }
            }
            .padding(.horizontal, 16).padding(.vertical, 10)
            ProgressView(value: Double(remainingMs), total: Double(Practice.sprintMs))
                .tint(remainingMs < 10_000 ? .red : .orange)
                .padding(.horizontal, 16)
                .accessibilityHidden(true)
            if let q = question {
                ScrollView {
                    VStack(alignment: .leading, spacing: 16) {
                        Text(q.item.prompt).font(.title3.weight(.semibold))
                            .frame(maxWidth: .infinity, alignment: .leading)
                            .accessibilityAddTraits(.isHeader)
                        ChoiceButtons(options: q.options, correct: q.correct, picked: picked) { i in answer(i, q) }
                    }
                    .padding(16)
                }
                .id(answered)
            }
        }
    }

    private var over: some View {
        let r = record
        return PracticeDone(symbol: r?.record == true ? "trophy.fill" : "flag.checkered", color: r?.record == true ? .yellow : .orange,
                            title: "\(score.formatted()) points",
                            lines: ["\(rightCount) of \(answered) right · best streak \(bestStreak)",
                                    r?.record == true ? "New best score!" : r?.first == true ? "Your first sprint on this deck." :
                                        "Best \((r?.best ?? score).formatted())."]) {
            Button { start() } label: { Text("Play again").font(.headline).frame(maxWidth: .infinity, minHeight: 50) }
                .buttonStyle(.borderedProminent)
        }
    }

    // MARK: Flow

    private func start() {
        started = Date(); now = started
        lost = 0; score = 0; streak = 0; bestStreak = 0; rightCount = 0; answered = 0
        lastPoints = nil; record = nil
        question = nil
        phase = .running
        ask()
    }

    private func ask() {
        picked = nil
        let list = askable
        guard !list.isEmpty else { end(); return }
        // Never the same card twice in a row when there's another.
        var pick = list[Int.random(in: 0..<list.count)]
        if list.count > 1, pick.id == question?.item.id {
            pick = list.filter { $0.id != pick.id }.randomElement() ?? pick
        }
        let item = Practice.oriented(pick, settings.direction)
        let (options, correct) = Practice.choices(item, pool)
        question = Question(item: item, options: options, correct: correct)
        asked = Date()
    }

    private func answer(_ i: Int, _ q: Question) {
        guard phase == .running, picked == nil else { return }
        picked = i
        answered += 1
        if i == q.correct {
            streak += 1
            bestStreak = max(bestStreak, streak)
            rightCount += 1
            let points = Practice.sprintPoints(streak: streak, ms: Date().timeIntervalSince(asked) * 1000)
            withAnimation { score += points }
            lastPoints = points
            hits += 1
        } else {
            streak = 0
            lost += Practice.sprintMissMs
            lastPoints = 0
            misses += 1
        }
        let wait = i == q.correct ? 250 : 700
        Task {
            try? await Task.sleep(for: .milliseconds(wait))
            if phase == .running { ask() }
        }
    }

    private func end() {
        guard phase == .running else { return }
        phase = .over
        let r = Practice.keepBest(store.record(deck.id).bestSprint, score, lowerIsBetter: false)
        record = r
        store.update(deck.id) { $0.bestSprint = r.best }
    }
}
