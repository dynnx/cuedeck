import SwiftUI
import CueDeckCore

struct DeckView: View {
    @Environment(AppModel.self) private var model
    let deckId: String
    @Binding var studying: StudyTarget?
    @State private var search = ""
    @State private var preview: StudyCard?
    @State private var editing: CardEditTarget?
    @State private var deleting: CardEditTarget?
    @State private var exporting = false
    @State private var renaming: Deck?
    @State private var practicing: PracticeTarget?

    var body: some View {
        if let deck = model.deck(deckId) {
            content(deck)
        } else {
            ContentUnavailableView("Deck removed", systemImage: "trash", description: Text("This deck was deleted."))
        }
    }

    private func content(_ deck: Deck) -> some View {
        let counts = model.counts([deck])
        let cards = deck.studyCards
        let shown = search.isEmpty ? cards : cards.filter {
            CardPage.plain($0.card.front + " " + $0.card.back).localizedCaseInsensitiveContains(search)
        }
        return List {
            if deck.cards.isEmpty {
                // Every card was deleted (here or in Chrome): the deck stays, as the set stays in
                // Chrome's library, until it is deleted there.
                ContentUnavailableView {
                    Label("No cards", systemImage: "rectangle.stack")
                } description: {
                    Text(deck.isPhoneDeck
                         ? "Every card in this deck was deleted. Swipe it in the deck list to delete the deck."
                         : "Every card in this deck was deleted. Cards added to it in Chrome come here when you sync; delete the set in Chrome to remove it.")
                }
                .listRowBackground(Color.clear)
            } else {
                deckSections(deck, counts: counts, cards: cards, shown: shown)
            }
        }
        .navigationTitle(deck.displayName)
        .navigationBarTitleDisplayMode(.inline)
        // Tapping the title opens this menu.
        .toolbarTitleMenu {
            Button { renaming = deck } label: { Label("Rename", systemImage: "pencil") }
        }
        .searchable(text: $search, prompt: "Search cards")
        .toolbar {
            ToolbarItem(placement: .topBarTrailing) {
                Button { exporting = true } label: { Image(systemName: "square.and.arrow.up") }
                    .accessibilityLabel("Export to Quizlet, Kahoot and more")
                    .disabled(deck.cards.isEmpty)
            }
        }
        .sheet(isPresented: $exporting) { ExportView(deck: deck) }
        .renameDeckSheet($renaming)
        .sheet(item: $preview) { c in CardPreview(card: c, deck: deck) }
        .sheet(item: $editing) { t in CardEditView(target: t) }
        .deleteCardDialog($deleting)
        .fullScreenCover(item: $practicing) { t in PracticeView(target: t) }
    }

    @ViewBuilder
    private func deckSections(_ deck: Deck, counts: Counts, cards: [StudyCard], shown: [StudyCard]) -> some View {
        Section {
            VStack(spacing: 16) {
                HStack(spacing: 0) {
                    stat("New", counts.new, .blue)
                    stat("Learning", counts.learn, .orange)
                    stat("To review", counts.review, .green)
                }
                if counts.total > 0 {
                    Button { studying = StudyTarget(deckIds: [deck.id]) } label: {
                        Text("Study now").font(.headline).frame(maxWidth: .infinity).padding(.vertical, 6)
                    }
                    .buttonStyle(.borderedProminent)
                } else {
                    Text(doneText(deck)).font(.subheadline).foregroundStyle(.secondary)
                }
            }
            .padding(.vertical, 6)
        }
        PracticeSection(deck: deck) { mode in practicing = PracticeTarget(deckId: deck.id, mode: mode) }
        Section("Progress") { ProgressRows(deck: deck) }
        if deck.source.kind == "pdf" {
            Section("Source") {
                VStack(alignment: .leading, spacing: 2) {
                    Text(deck.source.title.isEmpty ? "PDF" : deck.source.title).lineLimit(2)
                    Text(deck.isPhoneDeck ? "Made on iPhone" : "PDF").font(.footnote).foregroundStyle(.secondary)
                }
            }
        } else if let url = CardPage.momentURL(deck.source, t: nil).flatMap(URL.init(string:)) {
            Section("Source") {
                Link(destination: url) {
                    VStack(alignment: .leading, spacing: 2) {
                        Text(deck.source.title.isEmpty ? "Open the video" : deck.source.title).lineLimit(2)
                        if !deck.source.channel.isEmpty {
                            Text(deck.source.channel).font(.footnote).foregroundStyle(.secondary)
                        }
                    }
                }
            }
        }
        Section("Cards (\(cards.count))") {
            ForEach(shown) { c in
                Button { preview = c } label: { CardRow(card: c, review: model.review(for: c)) }
                    .foregroundStyle(.primary)
                    // The long-press menu, reachable with VoiceOver's Actions rotor.
                    .accessibilityAction(named: "Edit") { editing = CardEditTarget(deckId: deck.id, card: c.card) }
                    .accessibilityAction(named: "Delete") { deleting = CardEditTarget(deckId: deck.id, card: c.card) }
                    .contextMenu {
                        Button { editing = CardEditTarget(deckId: deck.id, card: c.card) } label: {
                            Label("Edit", systemImage: "pencil")
                        }
                        Button(role: .destructive) { deleting = CardEditTarget(deckId: deck.id, card: c.card) } label: {
                            Label("Delete", systemImage: "trash")
                        }
                    }
            }
        }
    }

    private func stat(_ label: String, _ n: Int, _ color: Color) -> some View {
        VStack(spacing: 2) {
            Text("\(n)").font(.title.weight(.semibold)).monospacedDigit().foregroundStyle(n > 0 ? color : .secondary)
            Text(label).font(.caption).foregroundStyle(.secondary)
        }
        .frame(maxWidth: .infinity)
        .accessibilityElement(children: .combine)
    }

    private func doneText(_ deck: Deck) -> String {
        if let next = model.nextDue([deck]) {
            return "Done for now. Next card " + next.formatted(.relative(presentation: .named)) + "."
        }
        return "Done for today."
    }
}

private struct ProgressRows: View {
    @Environment(AppModel.self) private var model
    let deck: Deck

    var body: some View {
        let cards = deck.studyCards
        let rs = cards.map { model.review(for: $0) }
        let new = rs.filter { ($0?.state ?? .new) == .new }.count
        let learning = rs.filter { $0?.state == .learning || $0?.state == .relearning }.count
        let young = rs.filter { $0?.state == .review && ($0!.s < 21) }.count
        let mature = rs.filter { $0?.state == .review && ($0!.s >= 21) }.count
        Group {
            row("Not seen yet", new)
            row("Learning", learning)
            row("Young", young, sub: "Remembered for under 3 weeks")
            row("Mature", mature, sub: "Remembered for 3 weeks or more")
        }
    }

    private func row(_ label: String, _ n: Int, sub: String? = nil) -> some View {
        HStack {
            VStack(alignment: .leading, spacing: 1) {
                Text(label)
                if let sub { Text(sub).font(.caption).foregroundStyle(.secondary) }
            }
            Spacer()
            Text("\(n)").monospacedDigit().foregroundStyle(.secondary)
        }
    }
}

private struct CardRow: View {
    let card: StudyCard
    let review: Review?

    var body: some View {
        HStack(alignment: .top, spacing: 10) {
            VStack(alignment: .leading, spacing: 3) {
                Text(prompt).lineLimit(2)
                if !answer.isEmpty { Text(answer).font(.footnote).foregroundStyle(.secondary).lineLimit(1) }
            }
            Spacer(minLength: 6)
            Text(status).font(.caption.weight(.medium)).foregroundStyle(.secondary).monospacedDigit()
                .accessibilityLabel(spokenStatus)
        }
    }

    private var spokenStatus: String {
        guard let r = review, r.state == .review else { return status }
        let ms = r.due - nowMs()
        return ms <= 0 ? "Due" : "Due in " + Scheduler.spokenLabel(ms: ms)
    }

    private var prompt: String {
        let c = card.card
        switch c.type {
        case .cloze: return CardPage.plain(Cloze.render(c.front, n: card.ord + 1, reveal: false))
        case .reversed where card.ord == 1: return CardPage.plain(c.back)
        default: return CardPage.plain(c.front)
        }
    }

    private var answer: String {
        let c = card.card
        switch c.type {
        case .cloze: return ""
        case .reversed where card.ord == 1: return CardPage.plain(c.front)
        default: return CardPage.plain(c.back)
        }
    }

    private var status: String {
        guard let r = review, r.state != .new else { return "New" }
        if r.state != .review { return "Learning" }
        let ms = r.due - nowMs()
        return ms <= 0 ? "Due" : Scheduler.label(ms: ms)
    }
}

struct CardPreview: View {
    @Environment(AppModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    @Environment(\.dynamicTypeSize) private var typeSize
    let card: StudyCard
    let deck: Deck

    var body: some View {
        NavigationStack {
            CardWebView(html: CardPage.html(card, side: .back, deck: deck, design: model.design, math: CardMath.transform,
                                            textScale: typeSize.cardTextScale))
                .background(Color(.systemBackground))
                .navigationTitle("Card")
                .navigationBarTitleDisplayMode(.inline)
                .toolbar { ToolbarItem(placement: .confirmationAction) { Button("Done") { dismiss() } } }
        }
    }
}
