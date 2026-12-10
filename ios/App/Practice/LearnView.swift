import SwiftUI
import CueDeckCore

/// Learn: rounds of 7. New cards as a choice, familiar ones written (or recalled when the answer is
/// long); a miss goes back to the start and comes again later in the round. Mastery is kept.
struct LearnView: View {
    @Environment(PracticeStore.self) private var store
    let deck: Deck
    let items: [PracticeItem]
    let pool: [PracticeItem]
    let settings: PracticeSettings
    let restart: () -> Void

    @State private var session: LearnSession
    @State private var phase = Phase.asking
    @State private var question: Question?
    @State private var picked: Int?
    @State private var pickedTruth: Bool?
    @State private var typed = ""
    @State private var revealed = false
    @State private var outcome: Outcome?
    @State private var hits = 0
    @State private var misses = 0
    @State private var teaching: LessonTarget?

    enum Phase { case asking, summary, done }

    struct Question {
        let item: PracticeItem
        let type: LearnQuestion
        var options: [String] = []
        var correct = 0
        var shown = ""
        var truth = false
    }

    /// How the current question went, before Continue records it.
    struct Outcome {
        var right: Bool
        var grade: PracticeGrade?
    }

    init(deck: Deck, items: [PracticeItem], pool: [PracticeItem], settings: PracticeSettings, restart: @escaping () -> Void) {
        self.deck = deck; self.items = items; self.pool = pool; self.settings = settings; self.restart = restart
        _session = State(initialValue: LearnSession(items: items, saved: [:], types: settings.learnTypes, direction: settings.direction))
    }

    var body: some View {
        VStack(spacing: 0) {
            let p = session.progress
            PracticeHeader(fraction: p.fraction, text: headerText(p), label: "Mastery")
            switch phase {
            case .asking:
                if let q = question { asking(q) } else { Spacer() }
            case .summary:
                summary
            case .done:
                done
            }
        }
        .sensoryFeedback(.success, trigger: hits)
        .sensoryFeedback(.error, trigger: misses)
        .onAppear(perform: begin)
        .fullScreenCover(item: $teaching) { t in LessonSheet(target: t) }
    }

    private func headerText(_ p: LearnProgress) -> String {
        "\(p.mastered) mastered · \(p.familiar) familiar · \(p.notSeen) not yet"
    }

    // MARK: Asking

    @ViewBuilder private func asking(_ q: Question) -> some View {
        let showBack = q.type == .recall && revealed || (outcome != nil && q.type != .recall)
        PracticeCard(item: q.item, deck: deck, back: showBack)
            .frame(maxHeight: .infinity)
        AnswerPanel {
            Text(caption(q)).font(.footnote.weight(.semibold)).foregroundStyle(.secondary)
                .frame(maxWidth: .infinity, alignment: .leading)
            switch q.type {
            case .mc:
                ChoiceButtons(options: q.options, correct: q.correct, picked: picked) { i in
                    picked = i
                    settle(right: i == q.correct, grade: nil)
                }
            case .tf:
                Text(q.shown).font(.title3.weight(.semibold)).frame(maxWidth: .infinity, alignment: .leading)
                    .accessibilityLabel("Answer shown: \(q.shown)")
                TrueFalseButtons(truth: q.truth, picked: pickedTruth) { b in
                    pickedTruth = b
                    settle(right: b == q.truth, grade: nil)
                }
            case .written:
                if let o = outcome {
                    TypedFeedback(grade: o.grade, typed: typed, answer: q.item.answer, right: o.right,
                                  override: { outcome?.right = true; hits += 1 },
                                  verdict: { ok in outcome?.right = ok; next() })
                } else {
                    TypedAnswerField(text: $typed, submit: {
                        let g = Practice.grade(typed, q.item.answer)
                        settle(right: g.isRight, grade: g)
                    }, dontKnow: {
                        typed = ""
                        settle(right: false, grade: nil)
                    })
                }
            case .recall:
                if !revealed {
                    Text("Think of the answer, then show it.").font(.subheadline).foregroundStyle(.secondary)
                        .frame(maxWidth: .infinity, alignment: .leading)
                    Button { withAnimation(.easeOut(duration: 0.15)) { revealed = true } } label: {
                        Text("Show answer").font(.headline).frame(maxWidth: .infinity, minHeight: 50)
                    }
                    .buttonStyle(.borderedProminent)
                    .keyboardShortcut(.space, modifiers: [])
                } else if outcome == nil {
                    HStack(spacing: 10) {
                        Button { settle(right: false, grade: nil); next() } label: {
                            Text("Didn't know").font(.headline).frame(maxWidth: .infinity, minHeight: 50)
                        }
                        .buttonStyle(.bordered).tint(.red)
                        Button { settle(right: true, grade: nil); next() } label: {
                            Text("Knew it").font(.headline).frame(maxWidth: .infinity, minHeight: 50)
                        }
                        .buttonStyle(.bordered).tint(.green)
                    }
                }
            }
            if outcome != nil && !(q.type == .written && outcome?.grade?.result == .check) && q.type != .recall {
                if q.type != .written, let o = outcome {
                    Label(o.right ? "Correct" : "Not quite", systemImage: o.right ? "checkmark.circle.fill" : "xmark.circle.fill")
                        .font(.headline).foregroundStyle(o.right ? .green : .red)
                        .frame(maxWidth: .infinity, alignment: .leading)
                }
                if outcome?.right == false {
                    TeachThisButton { teaching = LessonTarget(card: q.item.studyCard.card, deckId: deck.id) }
                }
                ContinueButton(action: next)
            }
        }
    }

    private func caption(_ q: Question) -> String {
        let level = masteryLabel(session.mastery[q.item.id] ?? 0)
        switch q.type {
        case .mc: return "Choose the answer · \(level)"
        case .tf: return "Is this the answer? · \(level)"
        case .written: return "Type the answer · \(level)"
        case .recall: return "Recall the answer · \(level)"
        }
    }

    // MARK: Summary and done

    private var summary: some View {
        List {
            Section {
                ForEach(session.summary, id: \.item.id) { row in
                    HStack(alignment: .top, spacing: 10) {
                        Image(systemName: row.right ? "checkmark.circle.fill" : "xmark.circle.fill")
                            .foregroundStyle(row.right ? .green : .red)
                            .accessibilityHidden(true)
                        VStack(alignment: .leading, spacing: 2) {
                            Text(row.item.prompt).lineLimit(2)
                            Text(row.item.answer).font(.footnote).foregroundStyle(.secondary).lineLimit(2)
                        }
                        Spacer(minLength: 6)
                        Text(masteryLabel(row.mastery)).font(.caption.weight(.medium)).foregroundStyle(.secondary)
                    }
                    .accessibilityElement(children: .combine)
                    .accessibilityValue(row.right ? "Right" : "Missed")
                }
            } header: {
                Text("Round \(session.round)")
            }
        }
        .safeAreaInset(edge: .bottom) {
            AnswerPanel {
                Button { nextRound() } label: { Text("Next round").font(.headline).frame(maxWidth: .infinity, minHeight: 50) }
                    .buttonStyle(.borderedProminent)
                    .keyboardShortcut(.return, modifiers: [])
            }
        }
    }

    private var done: some View {
        PracticeDone(symbol: "graduationcap.fill", title: "Every card mastered",
                     lines: ["You've mastered all \(items.count) \(items.count == 1 ? "card" : "cards") in Learn.",
                             session.total > 0 ? "\(session.right) of \(session.total) answers right this time." : ""].filter { !$0.isEmpty }) {
            Button { reset() } label: { Text("Restart Learn").font(.headline).frame(maxWidth: .infinity, minHeight: 50) }
                .buttonStyle(.borderedProminent)
        }
    }

    // MARK: Flow

    private func begin() {
        guard session.round == 0 else { return }
        session = LearnSession(items: items, saved: store.record(deck.id).learn, types: settings.learnTypes, direction: settings.direction)
        if session.startRound() { phase = .asking; ask() } else { phase = .done }
    }

    private func ask() {
        picked = nil; pickedTruth = nil; typed = ""; revealed = false; outcome = nil
        guard let id = session.next, let base = session.item(id) else {
            question = nil
            phase = .summary
            return
        }
        let item = Practice.oriented(base, settings.direction)
        let type = session.questionType(item, pool: pool)
        var q = Question(item: item, type: type)
        switch type {
        case .mc: (q.options, q.correct) = Practice.choices(item, pool)
        case .tf: (q.shown, q.truth) = Practice.trueFalse(item, pool)
        default: break
        }
        question = q
    }

    private func settle(right: Bool, grade: PracticeGrade?) {
        outcome = Outcome(right: right, grade: grade)
        if grade?.result == .check { return }
        if right { hits += 1 } else { misses += 1 }
    }

    private func next() {
        guard let q = question, let o = outcome else { return }
        session.answer(q.item.id, right: o.right)
        store.saveMastery(deck.id, session)
        ask()
    }

    private func nextRound() {
        if session.startRound() { phase = .asking; ask() } else { phase = .done }
    }

    private func reset() {
        store.update(deck.id) { r in for it in items { r.learn[it.id] = nil } }
        restart()
    }
}

/// Write: every item typed, in rounds, until each has been answered right once; missed items make
/// up the next round.
struct WriteView: View {
    let deck: Deck
    let items: [PracticeItem]
    let settings: PracticeSettings
    let restart: () -> Void

    @State private var round = 1
    @State private var queue: [String] = []
    @State private var missed: [String] = []
    @State private var done: Set<String> = []
    @State private var roundCount = 0
    @State private var current: PracticeItem?
    @State private var typed = ""
    @State private var outcome: LearnView.Outcome?
    @State private var phase = Phase.asking
    @State private var answered = 0
    @State private var rightFirstTime = 0
    @State private var hits = 0
    @State private var misses = 0

    enum Phase { case asking, between, finished }

    var body: some View {
        VStack(spacing: 0) {
            PracticeHeader(fraction: items.isEmpty ? 1 : Double(done.count) / Double(items.count),
                           text: "Round \(round) · \(done.count) of \(items.count) right")
            switch phase {
            case .asking:
                if let item = current { asking(item) } else { Spacer() }
            case .between:
                PracticeDone(symbol: "arrow.triangle.2.circlepath", color: .orange, title: "Round \(round) done",
                             lines: ["\(roundCount - missed.count) of \(roundCount) right.", "\(missed.count) to go in the next round."]) {
                    Button { startRound(missed) } label: { Text("Next round").font(.headline).frame(maxWidth: .infinity, minHeight: 50) }
                        .buttonStyle(.borderedProminent)
                        .keyboardShortcut(.return, modifiers: [])
                }
            case .finished:
                PracticeDone(symbol: "checkmark.seal.fill", title: "All written",
                             lines: ["You answered all \(items.count) \(items.count == 1 ? "card" : "cards") right.",
                                     "\(rightFirstTime) right the first time, in \(round) \(round == 1 ? "round" : "rounds")."]) {
                    Button { restart() } label: { Text("Write again").font(.headline).frame(maxWidth: .infinity, minHeight: 50) }
                        .buttonStyle(.borderedProminent)
                }
            }
        }
        .sensoryFeedback(.success, trigger: hits)
        .sensoryFeedback(.error, trigger: misses)
        .onAppear { if queue.isEmpty && current == nil && phase == .asking { round = 0; startRound(items.map(\.id)) } }
    }

    @ViewBuilder private func asking(_ item: PracticeItem) -> some View {
        PracticeCard(item: item, deck: deck, back: outcome != nil && outcome?.grade?.result != .check)
            .frame(maxHeight: .infinity)
        AnswerPanel {
            if let o = outcome {
                TypedFeedback(grade: o.grade, typed: typed, answer: item.answer, right: o.right,
                              override: { outcome?.right = true; hits += 1 },
                              verdict: { ok in outcome?.right = ok; next() })
                if o.grade?.result != .check { ContinueButton(action: next) }
            } else {
                TypedAnswerField(text: $typed, submit: {
                    let g = Practice.grade(typed, item.answer)
                    settle(right: g.isRight, grade: g)
                }, dontKnow: {
                    typed = ""
                    settle(right: false, grade: nil)
                })
            }
        }
    }

    private func startRound(_ ids: [String]) {
        round += 1
        queue = ids
        roundCount = ids.count
        missed = []
        phase = .asking
        ask()
    }

    private func ask() {
        typed = ""
        outcome = nil
        guard let id = queue.first, let base = items.first(where: { $0.id == id }) else {
            current = nil
            phase = missed.isEmpty ? .finished : .between
            return
        }
        current = Practice.oriented(base, settings.direction)
    }

    private func settle(right: Bool, grade: PracticeGrade?) {
        outcome = LearnView.Outcome(right: right, grade: grade)
        if grade?.result == .check { return }
        if right { hits += 1 } else { misses += 1 }
    }

    private func next() {
        guard let item = current, let o = outcome else { return }
        queue.removeFirst()
        answered += 1
        if o.right {
            done.insert(item.id)
            if round == 1 { rightFirstTime += 1 }
        } else {
            missed.append(item.id)
        }
        ask()
    }
}
