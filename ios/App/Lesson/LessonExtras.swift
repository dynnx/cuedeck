import SwiftUI
import CueDeckCore

/// "Ask a question": a short chat with a tutor (Apple Intelligence) about a lesson (and the deck's
/// other cards), or about a whole deck. Answers are read aloud when the voice is on.
struct TutorView: View {
    enum Subject {
        case lesson(Lesson, Card, deck: Deck?)
        case deck(Deck)
    }
    @Environment(\.dismiss) private var dismiss
    let subject: Subject
    let voiceOn: Bool

    init(lesson: Lesson, card: Card, deck: Deck? = nil, voiceOn: Bool) {
        subject = .lesson(lesson, card, deck: deck)
        self.voiceOn = voiceOn
    }
    init(deck: Deck, voiceOn: Bool = true) {
        subject = .deck(deck)
        self.voiceOn = voiceOn
    }

    private var intro: String {
        switch subject {
        case .lesson(_, _, let deck):
            return deck == nil ? "Ask anything about this lesson. Answers come from Apple Intelligence on this iPhone and can be wrong."
                : "Ask anything about this lesson or the deck's other cards. Answers come from Apple Intelligence on this iPhone and can be wrong."
        case .deck(let d):
            return "Ask anything about \(d.displayName): what a card means, how two ideas connect, or whether a card is right. Answers come from Apple Intelligence on this iPhone and can be wrong."
        }
    }
    private var language: String {
        switch subject {
        case .lesson(let l, _, _): return LessonSpeaker.language(of: l)
        case .deck(let d): return LessonSpeaker.language(text: d.cards.prefix(20).map { CardPage.plain($0.front + " " + $0.back) }.joined(separator: " "))
        }
    }

    @State private var lines: [Lessons.ChatLine] = []
    @State private var text = ""
    @State private var thinking = false
    @State private var speaker = LessonSpeaker()
    @FocusState private var focused: Bool

    var body: some View {
        NavigationStack {
            ScrollViewReader { proxy in
                ScrollView {
                    LazyVStack(alignment: .leading, spacing: 10) {
                        Text(intro)
                            .font(.footnote).foregroundStyle(.secondary)
                            .padding(.bottom, 4)
                        ForEach(Array(lines.enumerated()), id: \.offset) { i, line in
                            bubble(line).id(i)
                        }
                        if thinking {
                            ProgressView().padding(.leading, 6).id("thinking")
                                .accessibilityLabel("The tutor is answering")
                        }
                    }
                    .padding(16)
                }
                .onChange(of: lines.count) { withAnimation { proxy.scrollTo(lines.count - 1, anchor: .bottom) } }
            }
            .safeAreaInset(edge: .bottom) { inputBar }
            .navigationTitle(isDeck ? "Ask About This Deck" : "Ask a Question")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .confirmationAction) { Button("Done") { dismiss() } } }
            .onAppear {
                speaker.choose(language: language)
                focused = true
            }
            .onDisappear { speaker.stop() }
        }
    }

    private var isDeck: Bool { if case .deck = subject { return true }; return false }

    private func bubble(_ line: Lessons.ChatLine) -> some View {
        HStack {
            if line.mine { Spacer(minLength: 40) }
            Text(line.text)
                .padding(.horizontal, 14).padding(.vertical, 10)
                .foregroundStyle(line.mine ? Color.white : Color.primary)
                .background(line.mine ? Color.accentColor : Color(.secondarySystemBackground),
                            in: RoundedRectangle(cornerRadius: 18, style: .continuous))
                .textSelection(.enabled)
            if !line.mine { Spacer(minLength: 40) }
        }
        .accessibilityElement(children: .combine)
        .accessibilityLabel((line.mine ? "You: " : "Tutor: ") + line.text)
    }

    private var inputBar: some View {
        HStack(spacing: 10) {
            TextField("Your question", text: $text, axis: .vertical)
                .lineLimit(1...4)
                .focused($focused)
                .submitLabel(.send)
                .onSubmit(send)
                .padding(.horizontal, 12).padding(.vertical, 9)
                .background(Color(.secondarySystemBackground), in: RoundedRectangle(cornerRadius: 18, style: .continuous))
            Button(action: send) {
                Image(systemName: "arrow.up.circle.fill").font(.system(size: 32))
            }
            .disabled(thinking || text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
            .accessibilityLabel("Send")
        }
        .padding(.horizontal, 12).padding(.vertical, 8)
        .background(.bar)
    }

    private func send() {
        let q = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !q.isEmpty, !thinking else { return }
        let history = lines
        lines.append(.init(mine: true, text: q))
        text = ""
        thinking = true
        Task {
            let a: String?
            switch subject {
            case .lesson(let lesson, let card, let deck):
                a = await LessonMaker.tutor(lesson, card: card, history: history, question: q, deckCards: deck?.cards ?? [])
            case .deck(let d):
                a = await LessonMaker.deckTutor(deck: d.displayName, cards: d.cards, history: history, question: q)
            }
            thinking = false
            let reply = a ?? "Sorry, I couldn't answer that right now. Try asking another way."
            lines.append(.init(mine: false, text: reply))
            if voiceOn, a != nil { speaker.speak(reply, speed: UserDefaults.standard.double(forKey: "lesson.speed").nonZero ?? 1) {} }
        }
    }
}

private extension Double {
    var nonZero: Double? { self == 0 ? nil : self }
}

/// The deck's Lesson practice: a lesson for each card, one after another. The next card's lesson
/// is written while this one plays.
struct LessonSequenceView: View {
    @Environment(AppModel.self) private var model
    let deck: Deck
    let items: [PracticeItem]

    @State private var index = 0

    /// One lesson per note (a both-ways card or a cloze with several gaps is taught once).
    private var cards: [Card] {
        var seen = Set<String>()
        return items.compactMap { seen.insert($0.cardId).inserted ? $0.studyCard.card : nil }
    }

    var body: some View {
        let cards = cards
        VStack(spacing: 0) {
            if index < cards.count {
                Text("Card \(index + 1) of \(cards.count)")
                    .font(.footnote.weight(.semibold)).foregroundStyle(.secondary).monospacedDigit()
                    .padding(.top, 4)
                LessonScreen(card: cards[index], deck: deck,
                             next: { index += 1 }, nextTitle: index + 1 < cards.count ? "Next Card" : "Finish")
                    .id(cards[index].id)
                    .task(id: cards[index].id) { await prefetch(after: index, in: cards) }
            } else {
                PracticeDone(symbol: "play.rectangle.on.rectangle.fill", title: "All lessons watched",
                             lines: ["You went through \(cards.count) \(cards.count == 1 ? "lesson" : "lessons") in this deck."]) {
                    Button { index = 0 } label: { Text("Start Again").font(.headline).frame(maxWidth: .infinity, minHeight: 50) }
                        .buttonStyle(.borderedProminent)
                }
            }
        }
    }

    /// Writes the next card's lesson in the background (it's kept, so it's ready when asked).
    private func prefetch(after i: Int, in cards: [Card]) async {
        guard LessonMaker.modelReady, i + 1 < cards.count else { return }
        // This card's lesson first: the model writes one at a time.
        for _ in 0..<45 where !LessonStore.shared.has(cards[i]) {
            try? await Task.sleep(for: .seconds(2))
            if Task.isCancelled { return }
        }
        let next = cards[i + 1]
        if LessonStore.shared.has(next) { return }
        _ = await LessonMaker.lesson(for: next, deck: deck.displayName, pool: LessonPool.answers(for: next, in: deck))
    }
}
