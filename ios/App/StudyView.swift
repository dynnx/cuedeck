import SwiftUI
import CueDeckCore
import PencilKit

struct StudyView: View {
    @Environment(AppModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    @Environment(\.dynamicTypeSize) private var typeSize
    let deckIds: [String]?

    @State private var current: StudyCard?
    @State private var revealed = false
    @State private var showHint = false
    @State private var answered = 0
    @State private var started = false
    @State private var feedback = 0
    @State private var scratch = false
    @State private var drawing = PKDrawing()
    @State private var cardActions = false
    @State private var editing: CardEditTarget?
    @State private var deleting: CardEditTarget?
    @State private var teaching: LessonTarget?

    private var decks: [Deck] {
        guard let ids = deckIds else { return model.decks }
        return model.decks.filter { ids.contains($0.id) }
    }

    var body: some View {
        NavigationStack {
            VStack(spacing: 0) {
                if let card = current {
                    CardWebView(html: CardPage.html(card, side: revealed ? .back : .front,
                                                    deck: model.deck(card.deckId), design: model.design, hint: showHint,
                                                    math: CardMath.transform, textScale: typeSize.cardTextScale,
                                                    marginInstalled: model.marginInstalled),
                                onLongPress: { cardActions = true })
                        .id(card.id)
                        .transition(.opacity)
                        .overlay {
                            if scratch {
                                Scratchpad(drawing: $drawing) { scratch = false }
                                    .transition(.opacity)
                            }
                        }
                    answerBar(card)
                } else if started {
                    finished
                }
            }
            .background(Color(.systemBackground))
            .toolbar {
                ToolbarItem(placement: .topBarLeading) {
                    Button { close() } label: { Image(systemName: "xmark") }.accessibilityLabel("Close")
                }
                ToolbarItem(placement: .principal) {
                    if current != nil { CountsView(counts: model.counts(decks)) }
                }
                ToolbarItem(placement: .topBarTrailing) {
                    if current != nil {
                        Button { withAnimation(.easeOut(duration: 0.15)) { scratch.toggle() } } label: {
                            Label("Scratchpad", systemImage: "pencil.tip")
                        }
                        .help("Scratchpad")
                    }
                }
                ToolbarItem(placement: .topBarTrailing) {
                    if let card = current {
                        Menu {
                            Button { editing = CardEditTarget(deckId: card.deckId, card: card.card) } label: {
                                Label("Edit Card", systemImage: "pencil")
                            }
                            Button(role: .destructive) { deleting = CardEditTarget(deckId: card.deckId, card: card.card) } label: {
                                Label("Delete Card", systemImage: "trash")
                            }
                        } label: {
                            Image(systemName: "ellipsis.circle")
                        }
                        .accessibilityLabel("Card actions")
                    }
                }
                ToolbarItem(placement: .topBarTrailing) {
                    Button { undo() } label: { Image(systemName: "arrow.uturn.backward") }
                        .disabled(!model.canUndo || answered == 0)
                        .accessibilityLabel("Undo")
                }
            }
            .navigationBarTitleDisplayMode(.inline)
            .confirmationDialog("Card", isPresented: $cardActions, titleVisibility: .hidden) {
                if let card = current {
                    Button("Edit Card") { editing = CardEditTarget(deckId: card.deckId, card: card.card) }
                    Button("Delete Card", role: .destructive) { deleting = CardEditTarget(deckId: card.deckId, card: card.card) }
                }
            }
            .sheet(item: $editing, onDismiss: refreshCurrent) { t in CardEditView(target: t) }
            // A lesson never changes the schedule: the card is still waiting for its rating.
            .fullScreenCover(item: $teaching) { t in LessonSheet(target: t) }
            .deleteCardDialog($deleting) { t in
                if current?.card.id == t.card.id { current = nil; advance() }
            }
        }
        .sensoryFeedback(.impact(weight: .light), trigger: feedback)
        .onAppear { if !started { advance(); started = true } }
    }

    @ViewBuilder private func answerBar(_ card: StudyCard) -> some View {
        VStack(spacing: 0) {
            Divider()
            Group {
                if revealed {
                    let p = model.scheduler.preview(model.review(for: card), now: nowMs())
                    VStack(spacing: 8) {
                        Button { teaching = LessonTarget(card: card.card, deckId: card.deckId) } label: {
                            Label("Teach Me", systemImage: "play.rectangle").font(.subheadline.weight(.semibold))
                                .frame(maxWidth: .infinity, minHeight: 36)
                        }
                        .buttonStyle(.bordered)
                        .keyboardShortcut("t", modifiers: [])
                        .accessibilityLabel("Teach me")
                        .accessibilityHint("Plays a short narrated lesson about this card")
                        if typeSize.isAccessibilitySize {
                            // Four buttons in a row don't fit large text: two rows of two.
                            Grid(horizontalSpacing: 8, verticalSpacing: 8) {
                                GridRow { ratingButton(card, .again, p); ratingButton(card, .hard, p) }
                                GridRow { ratingButton(card, .good, p); ratingButton(card, .easy, p) }
                            }
                        } else {
                            HStack(spacing: 8) {
                                ForEach(Rating.allCases) { r in ratingButton(card, r, p) }
                            }
                        }
                    }
                } else {
                    let stack = typeSize.isAccessibilitySize ? AnyLayout(VStackLayout(spacing: 8)) : AnyLayout(HStackLayout(spacing: 8))
                    stack {
                        if !card.card.hint.isEmpty && model.design.hintButton && !showHint {
                            Button { showHint = true } label: {
                                Label("Hint", systemImage: "lightbulb").font(.headline).frame(minHeight: 50).padding(.horizontal, 6)
                                    .frame(maxWidth: typeSize.isAccessibilitySize ? .infinity : nil)
                            }
                            .buttonStyle(.bordered)
                            .keyboardShortcut("h", modifiers: [])
                            .accessibilityLabel("Show hint")
                        }
                        Button { withAnimation(.easeOut(duration: 0.15)) { revealed = true } } label: {
                            Text("Show answer").font(.headline).frame(maxWidth: .infinity, minHeight: 50)
                        }
                        .buttonStyle(.borderedProminent)
                        .keyboardShortcut(.space, modifiers: [])
                    }
                }
            }
            .padding(.horizontal, 16)
            .padding(.top, 12)
            .padding(.bottom, 8)
        }
        .background(.bar)
    }

    /// Again / Hard / Good / Easy with when the card comes back. VoiceOver hears "Good, next in
    /// 3 days" rather than "3d".
    private func ratingButton(_ card: StudyCard, _ r: Rating, _ preview: [Rating: Double]) -> some View {
        let ms = preview[r] ?? 0
        return Button { answer(card, r) } label: {
            VStack(spacing: 3) {
                Text(Scheduler.label(ms: ms)).font(.caption).monospacedDigit().opacity(0.8)
                Text(r.title).font(.subheadline.weight(.semibold))
            }
            .frame(maxWidth: .infinity, minHeight: 50)
        }
        .buttonStyle(.bordered)
        .tint(color(r))
        .keyboardShortcut(KeyEquivalent(Character("\(r.rawValue)")), modifiers: [])
        .accessibilityLabel(r.title)
        .accessibilityValue("Next in \(Scheduler.spokenLabel(ms: ms))")
    }

    private var finished: some View {
        VStack(spacing: 14) {
            Spacer()
            Image(systemName: "checkmark.circle").font(.system(size: 52, weight: .light)).foregroundStyle(.green)
                .accessibilityHidden(true)
            Text(answered > 0 ? "Done for now" : "Nothing to study").font(.title2.weight(.bold))
            Group {
                if answered > 0 { Text("You answered \(answered) \(answered == 1 ? "card" : "cards").") }
                if let next = model.nextDue(decks) {
                    Text("The next card is due \(next, format: .relative(presentation: .named)).")
                }
            }
            .font(.subheadline).foregroundStyle(.secondary).multilineTextAlignment(.center)
            Spacer()
            Button { close() } label: { Text("Back to decks").font(.headline).frame(maxWidth: .infinity, minHeight: 50) }
                .buttonStyle(.borderedProminent)
                .padding(16)
        }
        .padding(.horizontal, 24)
    }

    private func color(_ r: Rating) -> Color {
        switch r { case .again: .red; case .hard: .orange; case .good: .green; case .easy: .blue }
    }

    private func answer(_ card: StudyCard, _ r: Rating) {
        model.answer(card, r)
        answered += 1
        feedback += 1
        advance()
    }

    private func clearScratch() {
        scratch = false
        drawing = PKDrawing()
    }

    private func advance() {
        revealed = false
        showHint = false
        clearScratch()
        let plan = model.plan(decks)
        var next = StudyQueue.next(plan, answeredInSession: answered, now: nowMs())
        // Don't show the card just answered straight away if something else is waiting.
        if next?.id == current?.id, current != nil {
            var p = plan
            p.learning.removeAll { $0.id == current!.id }
            p.later.removeAll { $0.card.id == current!.id }
            next = StudyQueue.next(p, answeredInSession: answered, now: nowMs()) ?? next
        }
        withAnimation(.easeOut(duration: 0.15)) { current = next }
    }

    /// Shows the current card as edited (same card and side).
    private func refreshCurrent() {
        guard let c = current, let deck = model.deck(c.deckId) else { return }
        if let fresh = deck.studyCards.first(where: { $0.id == c.id }) {
            current = fresh
        } else {
            // A cloze whose deletion number was removed: move on.
            current = nil
            advance()
        }
    }

    private func undo() {
        guard let key = model.undo() else { return }
        answered = max(answered - 1, 0)
        let card = decks.flatMap(\.studyCards).first { $0.id == key }
        revealed = false
        showHint = false
        clearScratch()
        current = card ?? current
    }

    private func close() {
        dismiss()
        Task { await model.syncIfDirty() }
    }
}
