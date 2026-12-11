import SwiftUI
import CueDeckCore

// Practice modes (docs/PRACTICE.md): Quizlet-style ways to go over a deck. They never touch the
// FSRS reviews; what they keep (Learn mastery, stars, best scores) lives in PracticeStore.

enum PracticeMode: String, CaseIterable, Identifiable {
    case flashcards, learn, write, test, match, sprint, lesson
    var id: String { rawValue }

    var title: String {
        switch self {
        case .flashcards: "Flashcards"
        case .learn: "Learn"
        case .write: "Write"
        case .test: "Test"
        case .match: "Match"
        case .sprint: "Sprint"
        case .lesson: "Lesson"
        }
    }

    var symbol: String {
        switch self {
        case .flashcards: "rectangle.on.rectangle.angled"
        case .learn: "graduationcap"
        case .write: "pencil.line"
        case .test: "checklist"
        case .match: "square.grid.3x3"
        case .sprint: "bolt"
        case .lesson: "play.rectangle.on.rectangle"
        }
    }
}

struct PracticeTarget: Identifiable {
    let deckId: String
    let mode: PracticeMode
    /// Only these study cards (a test date's final review: the weakest cards).
    var only: [String]? = nil
    var id: String { deckId + "/" + mode.rawValue + (only == nil ? "" : "/weak") }
}

/// The options every mode reads (Answer with, Learn's question types, Test's size and kinds).
struct PracticeSettings: Equatable {
    var direction: PracticeDirection
    var learnTypes: LearnTypes
    var testCount: Int
    var testKinds: [TestKind]
}

// MARK: - The Practice section on the deck screen

struct PracticeSection: View {
    @Environment(PracticeStore.self) private var store
    let deck: Deck
    let open: (PracticeMode) -> Void

    var body: some View {
        let items = Practice.items(deck.studyCards)
        let record = store.record(deck.id)
        Section {
            ForEach(PracticeMode.allCases) { mode in
                Button { open(mode) } label: {
                    HStack(spacing: 12) {
                        Image(systemName: mode.symbol)
                            .font(.body.weight(.medium))
                            .foregroundStyle(.tint)
                            .frame(width: 28)
                            .accessibilityHidden(true)
                        VStack(alignment: .leading, spacing: 2) {
                            Text(mode.title)
                            Text(stat(mode, items: items, record: record))
                                .font(.caption).foregroundStyle(.secondary).monospacedDigit()
                        }
                        Spacer(minLength: 4)
                        Image(systemName: "chevron.right").font(.caption.weight(.semibold)).foregroundStyle(.tertiary)
                            .accessibilityHidden(true)
                    }
                    .contentShape(Rectangle())
                }
                .foregroundStyle(.primary)
                .disabled(items.isEmpty)
                .accessibilityElement(children: .combine)
                .accessibilityHint("Opens \(mode.title)")
            }
        } header: {
            Text("Practice")
        } footer: {
            Text("Practice doesn't change when cards are due.")
        }
    }

    private func stat(_ mode: PracticeMode, items: [PracticeItem], record: PracticeRecord) -> String {
        switch mode {
        case .flashcards:
            let starred = items.filter { record.starred.contains($0.id) }.count
            return starred > 0 ? "\(items.count) cards · \(starred) starred" : "\(items.count) cards"
        case .learn:
            return "\(Int((record.learnFraction(items) * 100).rounded()))% mastered"
        case .write: return "Type every answer"
        case .test: return "A practice test, graded"
        case .match: return record.bestMatch.map { "Best " + PracticeFormat.time(ms: $0) } ?? "No best time yet"
        case .sprint: return record.bestSprint.map { "Best \($0.formatted())" } ?? "No best score yet"
        case .lesson:
            let cards = Set(items.map(\.cardId)).count
            let ready = deck.cards.filter { LessonStore.shared.has($0) }.count
            return ready > 0 ? "\(ready) of \(cards) lessons ready" : "A narrated lesson for each card"
        }
    }
}

enum PracticeFormat {
    /// "23.4 s", or "1:05.2" past a minute.
    static func time(ms: Int) -> String {
        let tenths = ms / 100
        let s = tenths / 10, t = tenths % 10
        return s >= 60 ? String(format: "%d:%02d.%d", s / 60, s % 60, t) : "\(s).\(t) s"
    }

    /// For VoiceOver: "23.4 seconds".
    static func spokenTime(ms: Int) -> String {
        let secs = Double(ms / 100) / 10
        return secs.formatted(.number.precision(.fractionLength(0...1))) + " seconds"
    }
}

// MARK: - The full-screen practice screen

struct PracticeView: View {
    @Environment(AppModel.self) private var model
    @Environment(PracticeStore.self) private var store
    @Environment(\.dismiss) private var dismiss
    let target: PracticeTarget

    @AppStorage("practice.direction") private var direction = PracticeDirection.answer.rawValue
    @AppStorage("practice.starredOnly") private var starredOnly = false
    @AppStorage("practice.learn.mc") private var learnMC = true
    @AppStorage("practice.learn.tf") private var learnTF = false
    @AppStorage("practice.learn.written") private var learnWritten = true
    @AppStorage("practice.test.count") private var testCount = 20
    @AppStorage("practice.test.kinds") private var testKinds = "tf,mc,written,match"

    @State private var showOptions = false
    @State private var optionsBefore: PracticeSettings?
    @State private var starredBefore = false
    /// Bumped to start the mode again (new options, Restart).
    @State private var run = 0

    var settings: PracticeSettings {
        PracticeSettings(direction: PracticeDirection(rawValue: direction) ?? .answer,
                         learnTypes: LearnTypes(mc: learnMC, tf: learnTF, written: learnWritten),
                         testCount: testCount,
                         testKinds: TestKind.allCases.filter { testKinds.split(separator: ",").map(String.init).contains($0.rawValue) })
    }

    var body: some View {
        NavigationStack {
            Group {
                if let deck = model.deck(target.deckId) {
                    content(deck)
                } else {
                    ContentUnavailableView("Deck removed", systemImage: "trash", description: Text("This deck was deleted."))
                }
            }
            .background(Color(.systemBackground))
            .navigationTitle(target.mode.title)
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .topBarLeading) {
                    Button { dismiss() } label: { Image(systemName: "xmark") }.accessibilityLabel("Close")
                }
                ToolbarItem(placement: .topBarTrailing) {
                    Button {
                        optionsBefore = settings
                        starredBefore = starredOnly
                        showOptions = true
                    } label: { Image(systemName: "slider.horizontal.3") }
                    .accessibilityLabel("Options")
                }
            }
            .sheet(isPresented: $showOptions, onDismiss: {
                if optionsBefore != settings || starredBefore != starredOnly { run += 1 }
            }) {
                optionsSheet
            }
        }
    }

    @ViewBuilder private func content(_ deck: Deck) -> some View {
        let every = Practice.items(deck.studyCards)
        let all = target.only.map { keep in every.filter { keep.contains($0.id) } }.flatMap { $0.isEmpty ? nil : $0 } ?? every
        let starred = store.record(deck.id).starred
        let items = starredOnly && target.only == nil ? all.filter { starred.contains($0.id) } : all
        if all.isEmpty {
            ContentUnavailableView("No cards", systemImage: "rectangle.stack", description: Text("This deck has no cards to practice."))
        } else if items.isEmpty {
            ContentUnavailableView {
                Label("No starred cards", systemImage: "star")
            } description: {
                Text("Star cards in Flashcards, or practice every card.")
            } actions: {
                Button("Practice All Cards") { starredOnly = false; run += 1 }.buttonStyle(.borderedProminent)
            }
        } else {
            mode(deck, items: items, pool: all).id(run)
        }
    }

    @ViewBuilder private func mode(_ deck: Deck, items: [PracticeItem], pool: [PracticeItem]) -> some View {
        let s = settings
        switch target.mode {
        case .flashcards: FlashcardsView(deck: deck, items: items, settings: s)
        case .learn: LearnView(deck: deck, items: items, pool: pool, settings: s) { run += 1 }
        case .write: WriteView(deck: deck, items: items, settings: s) { run += 1 }
        case .test: TestView(deck: deck, items: items, settings: s)
        case .match: MatchView(deck: deck, items: items)
        case .sprint: SprintView(deck: deck, items: items, pool: pool, settings: s)
        case .lesson: LessonSequenceView(deck: deck, items: items)
        }
    }

    private var optionsSheet: some View {
        NavigationStack {
            Form {
                Section {
                    Picker("Answer with", selection: $direction) {
                        Text("Answer").tag(PracticeDirection.answer.rawValue)
                        Text("Prompt").tag(PracticeDirection.prompt.rawValue)
                        Text("Both").tag(PracticeDirection.both.rawValue)
                    }
                    Toggle("Starred cards only", isOn: $starredOnly)
                } footer: {
                    Text("“Prompt” shows the answer side and asks for the question. Cloze cards are always asked as they are.")
                }
                if target.mode == .learn {
                    Section {
                        Toggle("Multiple choice", isOn: $learnMC)
                        Toggle("True or false", isOn: $learnTF)
                        Toggle("Written", isOn: $learnWritten)
                    } header: {
                        Text("Question types")
                    } footer: {
                        Text("New cards are asked as a choice, familiar ones written. Long answers are recalled instead of typed.")
                    }
                    .onChange(of: learnMC) { keepOneLearnType() }
                    .onChange(of: learnTF) { keepOneLearnType() }
                    .onChange(of: learnWritten) { keepOneLearnType() }
                    if let deck = model.deck(target.deckId) {
                        Section {
                            Button("Reset Learn Progress", role: .destructive) {
                                store.update(deck.id) { $0.learn = [:] }
                                run += 1
                                showOptions = false
                            }
                        }
                    }
                }
                if target.mode == .test {
                    Section("Test") {
                        Stepper("Questions: \(testCount)", value: $testCount, in: 1...100)
                        ForEach(TestKind.allCases) { k in
                            Toggle(Self.title(k), isOn: kindBinding(k))
                        }
                    }
                }
            }
            .navigationTitle("Options")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .confirmationAction) { Button("Done") { showOptions = false } }
            }
        }
        .presentationDetents([.medium, .large])
    }

    static func title(_ k: TestKind) -> String {
        switch k {
        case .tf: "True or false"
        case .mc: "Multiple choice"
        case .written: "Written"
        case .match: "Matching"
        }
    }

    /// Learn needs at least one way to ask: turning the last one off turns written back on.
    private func keepOneLearnType() {
        if !learnMC && !learnTF && !learnWritten { learnWritten = true }
    }

    private func kindBinding(_ k: TestKind) -> Binding<Bool> {
        Binding {
            testKinds.split(separator: ",").map(String.init).contains(k.rawValue)
        } set: { on in
            var set = Set(testKinds.split(separator: ",").map(String.init))
            if on { set.insert(k.rawValue) } else if set.count > 1 { set.remove(k.rawValue) }
            testKinds = TestKind.allCases.map(\.rawValue).filter(set.contains).joined(separator: ",")
        }
    }
}
