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
    @State private var teaching: LessonTarget?
    @State private var asking = false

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
        // Lessons are a tap away: have the voice loaded before one opens.
        .task(id: deckId) {
            NaturalVoice.shared.warm()
            if let d = model.deck(deckId) { LessonAhead.start(d) { model.review(for: $0) } }
        }
        .navigationBarTitleDisplayMode(.inline)
        // Tapping the title opens this menu.
        .toolbarTitleMenu {
            Button { renaming = deck } label: { Label("Rename", systemImage: "pencil") }
        }
        .searchable(text: $search, prompt: "Search cards")
        .toolbar {
            if LessonMaker.modelReady && !deck.cards.isEmpty {
                ToolbarItem(placement: .topBarTrailing) {
                    Button { asking = true } label: { Image(systemName: "bubble.left.and.text.bubble.right") }
                        .accessibilityLabel("Ask about this deck")
                }
            }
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
        .fullScreenCover(item: $teaching) { t in LessonSheet(target: t) }
        .sheet(isPresented: $asking) { TutorView(deck: deck) }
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
        ExamSection(deck: deck,
                    finalReview: { ids in practicing = PracticeTarget(deckId: deck.id, mode: .test, only: ids) },
                    teach: { c in teaching = LessonTarget(card: c.card, deckId: deck.id) })
        PracticeSection(deck: deck) { mode in practicing = PracticeTarget(deckId: deck.id, mode: mode) }
        Section("Progress") { ProgressRows(deck: deck) }
        if MarginLink.recording(deckId: deck.id) != nil {
            Section("Source") {
                if model.marginInstalled, let url = MarginLink.recordingURL(deckId: deck.id, t: nil) {
                    Link(destination: url) { recordingSource(deck) }
                } else {
                    recordingSource(deck)
                }
            }
        } else if deck.source.kind == "pdf" {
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

    private func recordingSource(_ deck: Deck) -> some View {
        VStack(alignment: .leading, spacing: 2) {
            Text(deck.source.title.isEmpty ? "Recording" : deck.source.title).lineLimit(2)
            Text("Recorded in Margin").font(.footnote).foregroundStyle(.secondary)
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

/// "I have a test on…": set a date, then the countdown, readiness and the weakest cards (Exam).
private struct ExamSection: View {
    @Environment(AppModel.self) private var model
    let deck: Deck
    let finalReview: ([String]) -> Void
    let teach: (StudyCard) -> Void
    @State private var picking = false
    @State private var date = Calendar.current.date(byAdding: .day, value: 7, to: Date())!

    var body: some View {
        let now = nowMs()
        if let ex = model.exam(deck.id, now: now) {
            planned(ex, now: now)
        } else {
            Section {
                if let heard, let day = Exam.midnight(heard.day).map({ Date(timeIntervalSince1970: $0 / 1000) }) {
                    Button { model.setExam(deck.id, day: day) } label: {
                        Label {
                            VStack(alignment: .leading, spacing: 2) {
                                Text("Use \(day.formatted(.dateTime.weekday(.abbreviated).month(.abbreviated).day()))")
                                Text(heard.said.isEmpty ? "Heard in the recording." : "Heard in the recording: “\(heard.said)”")
                                    .font(.caption).foregroundStyle(.secondary)
                            }
                        } icon: { Image(systemName: "waveform") }
                    }
                }
                Button { picking = true } label: {
                    Label {
                        VStack(alignment: .leading, spacing: 2) {
                            Text(model.examDate(deck.id) == nil ? "Set a test date" : "Set a new test date")
                            Text("CueDeck plans each day so every card is seen in time.")
                                .font(.caption).foregroundStyle(.secondary)
                        }
                    } icon: { Image(systemName: "calendar.badge.plus") }
                }
            }
            .sheet(isPresented: $picking) { pickSheet }
        }
    }

    /// A test date heard in the recording, offered until the deck has had a date (a removed one
    /// keeps an empty entry) or the day has passed. It could be misheard, so it is never set by itself.
    private var heard: MarginLink.HeardExam? {
        guard model.exams[deck.id] == nil, let h = deck.heard, Exam(day: h.day, updated: 0).isActive(now: nowMs()) else { return nil }
        return h
    }

    @ViewBuilder private func planned(_ ex: Exam, now: Double) -> some View {
        let cards = deck.studyCards
        let ids = cards.map(\.id)
        let rd = ex.readiness(ids: ids, reviews: model.reviews, scheduler: model.scheduler)
        let n = ex.daysLeft(now: now) ?? 0
        let perDay = model.newPerDay(for: deck)
        let at = ex.testTime()
        let weak = ex.weakest(ids: ids, reviews: model.reviews, n: ids.count, scheduler: model.scheduler)
            .filter { id in model.reviews[id].map { $0.state != .new && Exam.recall($0, at: at, scheduler: model.scheduler) < 0.9 } ?? false }
            .prefix(5).compactMap { id in cards.first { $0.id == id } }
        Section {
            HStack(spacing: 16) {
                ZStack {
                    Circle().stroke(Color(.systemGray5), lineWidth: 8)
                    Circle().trim(from: 0, to: CGFloat(rd.pct) / 100).stroke(Color.green, style: StrokeStyle(lineWidth: 8, lineCap: .round))
                        .rotationEffect(.degrees(-90))
                    VStack(spacing: 0) {
                        Text("\(rd.pct)%").font(.title3.weight(.bold)).monospacedDigit()
                        Text("ready").font(.caption2).foregroundStyle(.secondary)
                    }
                }
                .frame(width: 78, height: 78)
                .accessibilityElement(children: .ignore)
                .accessibilityLabel("\(rd.pct) percent ready")
                VStack(alignment: .leading, spacing: 4) {
                    Text(ex.label(now: now)).font(.headline)
                    Text(planLine(unseen: rd.unseen, perDay: perDay, daysLeft: n)).font(.subheadline).foregroundStyle(.secondary)
                }
            }
            .padding(.vertical, 4)
            Button { finalReview(ex.weakest(ids: ids, reviews: model.reviews, n: 20, scheduler: model.scheduler)) } label: {
                Label(n <= 1 ? "Final review: test your weakest cards" : "Practice test on your weakest cards", systemImage: "checklist")
                    .fontWeight(n <= 1 ? .semibold : .regular)
            }
            ForEach(weak) { c in
                let prompt = CardPage.plain(c.card.type == .reversed && c.ord == 1 ? c.card.back : Cloze.render(c.card.front, n: c.ord + 1, reveal: false))
                HStack {
                    VStack(alignment: .leading, spacing: 2) {
                        Text(prompt)
                            .lineLimit(2)
                        if let r = model.reviews[c.id], r.lapses > 0 {
                            Text("Missed \(r.lapses) \(r.lapses == 1 ? "time" : "times")").font(.caption).foregroundStyle(.secondary)
                        }
                    }
                    Spacer()
                    Button { teach(c) } label: { Label("Teach me", systemImage: "play.circle") }
                        .labelStyle(.iconOnly).font(.title3).buttonStyle(.borderless)
                        .accessibilityLabel("Teach me: \(prompt)")
                }
            }
        } header: {
            HStack {
                Text("Test date")
                Spacer()
                Menu {
                    Button { if let d = Exam.midnight(ex.day) { date = Date(timeIntervalSince1970: d / 1000) }; picking = true } label: { Label("Change Date", systemImage: "calendar") }
                    Button(role: .destructive) { model.setExam(deck.id, day: nil) } label: { Label("Remove Test Date", systemImage: "xmark") }
                } label: { Image(systemName: "ellipsis.circle") }
                .accessibilityLabel("Test date options")
            }
        } footer: {
            Text(weak.isEmpty ? "No card is scheduled after the day before the test." : "Most likely to slip, from your answers so far. No card is scheduled after the day before the test.")
        }
        .sheet(isPresented: $picking) { pickSheet }
    }

    private func planLine(unseen: Int, perDay: Int, daysLeft n: Int) -> String {
        if unseen > 0 {
            return "\(unseen) \(unseen == 1 ? "card" : "cards") not seen yet: \(perDay) new a day " + (n > 2 ? "gets you through them two days early." : "until the test.")
        }
        return n <= 1 ? "Every card seen. Go over the weakest ones." : "Every card seen. Keep up with what's due."
    }

    private var pickSheet: some View {
        NavigationStack {
            Form {
                DatePicker("Test date", selection: $date, in: Calendar.current.startOfDay(for: Date())..., displayedComponents: .date)
                    .datePickerStyle(.graphical)
            }
            .navigationTitle("When is the test?")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Cancel") { picking = false } }
                ToolbarItem(placement: .confirmationAction) {
                    Button("Save") { model.setExam(deck.id, day: date); picking = false }
                }
            }
        }
        .presentationDetents([.medium, .large])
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
                                            textScale: typeSize.cardTextScale, marginInstalled: model.marginInstalled))
                .background(Color(.systemBackground))
                .navigationTitle("Card")
                .navigationBarTitleDisplayMode(.inline)
                .toolbar { ToolbarItem(placement: .confirmationAction) { Button("Done") { dismiss() } } }
        }
    }
}
