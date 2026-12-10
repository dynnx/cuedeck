import SwiftUI
import UIKit
import CueDeckCore

/// What to make cards from.
enum ImportInput: Identifiable {
    case pdf(URL)
    case scan([UIImage])

    var id: String {
        switch self {
        case .pdf(let u): return u.absoluteString
        case .scan(let pages): return "scan-\(pages.count)-\(ObjectIdentifier(pages.first ?? UIImage()).hashValue)"
        }
    }
}

/// PDF or scan → choose deck name, pages and amount → make cards → review → "Add deck".
struct ImportView: View {
    @Environment(AppModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    let input: ImportInput

    enum Phase: Equatable { case reading, options, making, review, failed(String) }

    @State private var phase: Phase = .reading
    @State private var readProgress: (Int, Int) = (0, 0)
    @State private var source: SourceDocument?
    @State private var deckName = ""
    @State private var fromPage = 1
    @State private var toPage = 1
    @State private var amount: CardAmount = .normal
    @State private var material: Material = .notes
    @State private var useModel = true
    @State private var status = ModelStatus.current
    @State private var progress = MakeProgress(page: 0, pageCount: 0, cards: 0)
    @State private var cards: [DraftCard] = []
    @State private var job: Task<Void, Never>?
    @State private var editing: DraftCard?
    @State private var makeError: String?
    @State private var confirmDiscard = false
    /// Pictures found in the pages read so far (cards can show them).
    @State private var figures: [PageFigure] = []

    var body: some View {
        NavigationStack {
            Group {
                switch phase {
                case .reading: reading
                case .options: options
                case .making: making
                case .review: review
                case .failed(let msg):
                    ContentUnavailableView {
                        Label("Can't read this file", systemImage: "doc.questionmark")
                    } description: { Text(msg) }
                }
            }
            .navigationTitle(title)
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { toolbar }
        }
        .interactiveDismissDisabled(phase == .making || phase == .review)
        .task { await read() }
        .sheet(item: $editing) { card in
            CardEditor(card: card, figures: figures) { edited in
                if let i = cards.firstIndex(where: { $0.id == edited.id }) { cards[i] = edited }
            }
        }
        .confirmationDialog("Discard these cards?", isPresented: $confirmDiscard, titleVisibility: .visible) {
            Button("Discard Cards", role: .destructive) { dismiss() }
        } message: {
            Text("The \(cards.count) cards haven't been added to a deck.")
        }
    }

    private var title: String {
        switch phase {
        case .review: return "\(cards.count) \(cards.count == 1 ? "Card" : "Cards")"
        case .making: return "Making Cards"
        default: return "New Deck"
        }
    }

    @ToolbarContentBuilder private var toolbar: some ToolbarContent {
        ToolbarItem(placement: .cancellationAction) {
            if phase == .review {
                Button("Cancel") { if cards.isEmpty { dismiss() } else { confirmDiscard = true } }
            } else if phase != .making {
                Button("Cancel") { dismiss() }
            }
        }
        ToolbarItem(placement: .confirmationAction) {
            switch phase {
            case .options:
                Button("Make Cards") { start() }
                    .disabled(deckName.trimmingCharacters(in: .whitespaces).isEmpty)
            case .review:
                Button("Add Deck") {
                    model.addPhoneDeck(title: deckName.trimmingCharacters(in: .whitespaces), cards: cards)
                    dismiss()
                }
                .disabled(cards.isEmpty)
            default:
                EmptyView()
            }
        }
    }

    // MARK: Reading

    private var reading: some View {
        VStack(spacing: 12) {
            ProgressView()
            Text(readProgress.1 > 0 ? "Reading page \(readProgress.0) of \(readProgress.1)…" : "Reading…")
                .font(.subheadline).foregroundStyle(.secondary).monospacedDigit()
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
    }

    private func read() async {
        guard source == nil else { return }
        do {
            let doc: SourceDocument
            switch input {
            case .pdf(let url):
                let local = try PDFReader.copyIn(url)
                doc = try await Task.detached(priority: .userInitiated) { try PDFReader.read(local) }.value
            case .scan(let images):
                var pages: [PageText] = []
                var figures: [PageFigure] = []
                for (i, img) in images.enumerated() {
                    readProgress = (i + 1, images.count)
                    var text = ""
                    // Turning a large photo upright is a full redraw: not on the main thread.
                    if let cg = await Task.detached(priority: .userInitiated, operation: { img.uprightCGImage }).value {
                        let read = try await PageScan.read(cg, page: i + 1, firstFigure: figures.count + 1)
                        text = read.text
                        figures += read.figures
                    }
                    pages.append(PageText(number: i + 1, text: text))
                }
                doc = SourceDocument(title: "Scanned pages", pages: pages, fileURL: nil, figures: figures)
            }
            source = doc
            figures = doc.figures
            if case .scan = input { material = .assignment }
            deckName = material == .assignment ? Self.assignmentName() : doc.title
            fromPage = 1
            toPage = doc.pageCount
            useModel = status == .available
            phase = .options
        } catch {
            phase = .failed(error.localizedDescription)
        }
    }

    // MARK: Options

    static func assignmentName() -> String {
        "Assignment, " + Date().formatted(.dateTime.month(.abbreviated).day())
    }

    private var options: some View {
        Form {
            Section {
                Picker("What is it?", selection: $material) {
                    ForEach(Material.allCases) { Text($0.label).tag($0) }
                }
                .pickerStyle(.segmented)
                .listRowBackground(Color.clear)
                .listRowInsets(EdgeInsets())
                .onChange(of: material) { old, new in
                    // Swap the suggested name, never one the student typed.
                    if new == .assignment && deckName == source?.title { deckName = Self.assignmentName() }
                    if new == .notes && deckName.hasPrefix("Assignment, ") { deckName = source?.title ?? deckName }
                }
            } header: {
                Text("What is it?")
            } footer: {
                Text(material == .assignment
                     ? "Homework, a worksheet or a quiz: one card per question, with its answer."
                     : "Notes, slides or a textbook page: cards for the ideas in it.")
            }
            if let source, !source.figures.isEmpty {
                Section {
                    FigureStrip(figures: source.figures, selected: nil) { _ in }
                        .listRowInsets(EdgeInsets(top: 8, leading: 0, bottom: 8, trailing: 0))
                } header: {
                    Text("\(source.figures.count) \(source.figures.count == 1 ? "picture" : "pictures") found")
                } footer: {
                    Text("Diagrams, graphs and pictures from the pages. Cards that ask about one show it with the question.")
                }
            }
            Section("Deck name") {
                TextField("Deck name", text: $deckName)
                    .textInputAutocapitalization(.sentences)
                    .submitLabel(.done)
            }
            if let source, source.pageCount > 1 {
                Section {
                    Stepper(value: $fromPage, in: 1...toPage) {
                        LabeledContent("From page", value: "\(fromPage)").monospacedDigit()
                    }
                    Stepper(value: $toPage, in: fromPage...source.pageCount) {
                        LabeledContent("To page", value: "\(toPage)").monospacedDigit()
                    }
                } header: {
                    Text("Pages")
                } footer: {
                    Text("\(source.pageCount) pages in this \(sourceKind).")
                }
            }
            if material == .notes {
                Section {
                    Picker("Cards", selection: $amount) {
                        ForEach(CardAmount.allCases) { Text($0.label).tag($0) }
                    }
                    .pickerStyle(.segmented)
                    .listRowBackground(Color.clear)
                    .listRowInsets(EdgeInsets())
                } header: {
                    Text("How many cards")
                }
            }
            Section {
                if material == .assignment {
                    methodRow(model: true, title: "Apple Intelligence", detail: "Reads each question and answers it on this iPhone, with wrong answers for quiz games.")
                        .disabled(status != .available)
                    methodRow(model: false, title: "Questions as written", detail: "A card for each numbered question. Answers written on the page are kept; you add the rest. Works on any iPhone.")
                } else {
                    methodRow(model: true, title: "Apple Intelligence", detail: "Questions, fill-in-the-blanks and worked problems, made on this iPhone.")
                        .disabled(status != .available)
                    methodRow(model: false, title: "Simple cards from definitions", detail: "Fill-in-the-blank cards from sentences like “X is …” and “X means …”. Works on any iPhone.")
                }
            } header: {
                Text("Make cards with")
            } footer: {
                if let msg = status.message {
                    Text(msg)
                } else {
                    Text("Apple Intelligence runs on-device: the text stays on this iPhone.")
                }
            }
            if let makeError {
                Section { Label(makeError, systemImage: "exclamationmark.triangle").foregroundStyle(.red).font(.footnote) }
            }
        }
    }

    private var sourceKind: String {
        if case .scan = input { return "scan" }
        return "PDF"
    }

    private func methodRow(model useIt: Bool, title: String, detail: String) -> some View {
        Button { useModel = useIt } label: {
            HStack(alignment: .firstTextBaseline, spacing: 12) {
                VStack(alignment: .leading, spacing: 3) {
                    Text(title).foregroundStyle(.primary)
                    Text(detail).font(.footnote).foregroundStyle(.secondary)
                }
                Spacer()
                if useModel == useIt { Image(systemName: "checkmark").font(.body.weight(.semibold)).foregroundStyle(Color.accentColor) }
            }
        }
        .tint(.primary)
        .accessibilityAddTraits(useModel == useIt ? .isSelected : [])
    }

    // MARK: Making

    private var making: some View {
        VStack(spacing: 18) {
            Spacer()
            // The bar only moves forward; the second look at missed pages keeps it full.
            ProgressView(value: progress.revisit ? 1 : Double(progress.page), total: progress.revisit ? 1 : Double(max(progress.pageCount, 1)))
                .frame(maxWidth: 280)
                .animation(.easeOut(duration: 0.2), value: progress.page)
            VStack(spacing: 4) {
                Text(progressTitle)
                    .font(.headline).monospacedDigit()
                    .contentTransition(.numericText())
                Text("\(progress.cards) \(progress.cards == 1 ? "card" : "cards") so far")
                    .font(.subheadline).foregroundStyle(.secondary).monospacedDigit()
            }
            Button("Cancel", role: .cancel) { job?.cancel() }
                .buttonStyle(.bordered)
            Spacer()
            Text(useModel ? "Cards are made on this iPhone with Apple Intelligence." : "Cards are made on this iPhone.")
                .font(.footnote).foregroundStyle(.secondary).multilineTextAlignment(.center).padding(.horizontal, 32).padding(.bottom, 12)
        }
        .frame(maxWidth: .infinity)
    }

    private var progressTitle: String {
        let page = min(max(progress.page, 1), max(progress.pageCount, 1))
        if progress.reading { return "Reading page \(page) of \(progress.pageCount)" }
        if progress.revisit { return "Another look at page \(page) of \(progress.pageCount)" }
        return "Page \(page) of \(progress.pageCount)"
    }

    private func start() {
        guard let source else { return }
        let range = fromPage...toPage
        let opts = MakeOptions(deckName: deckName, pages: range, amount: amount, useModel: useModel && status == .available,
                               assignment: material == .assignment)
        makeError = nil
        progress = MakeProgress(page: 0, pageCount: range.count, cards: 0)
        phase = .making
        let title = deckName
        job = Task {
            do {
                // Pages with no text layer (a scanned PDF) are read from their image first.
                let doc = try await PDFReader.recognize(source, range: range) { i, n in
                    await MainActor.run { progress = MakeProgress(page: i, pageCount: n, cards: 0, reading: true) }
                }
                // Keep what was read, so another try (a new range, after Cancel or an error) doesn't read it again.
                self.source = doc
                figures = doc.figures
                let made = try await CardMaker.make(doc.pages, title: title, options: opts, figures: doc.figures) { p in
                    await MainActor.run {
                        // Never step back: a chunk reports its first page before its last.
                        var p = p
                        if !p.revisit && !p.reading && !progress.reading && !progress.revisit { p.page = max(p.page, progress.page) }
                        progress = p
                    }
                }
                cards = made
                phase = .review
            } catch is CancellationError {
                phase = .options
            } catch {
                makeError = error.localizedDescription
                phase = .options
            }
        }
    }

    // MARK: Review

    private var reviewFooter: String {
        let check = cards.filter { $0.tags.contains(checkAnswerTag) }.count
        let empty = cards.filter { $0.type != .cloze && CardPage.plain($0.back).isEmpty }.count
        var parts: [String] = []
        if check > 0 { parts.append("Apple Intelligence wasn't sure of \(check) \(check == 1 ? "answer" : "answers"): check \(check == 1 ? "it" : "them").") }
        if empty > 0 { parts.append("\(empty) \(empty == 1 ? "question has" : "questions have") no answer yet: tap to add one.") }
        if material == .assignment && useModel && check == 0 { parts.append("Answers made by Apple Intelligence can be wrong; check them before a test.") }
        parts.append("Swipe a card to delete it. Tap to edit.")
        return parts.joined(separator: " ")
    }

    private var review: some View {
        List {
            Section {
                ForEach(cards) { card in
                    Button { editing = card } label: { DraftRow(card: card) }
                        .foregroundStyle(.primary)
                }
                .onDelete { cards.remove(atOffsets: $0) }
            } header: {
                Text(deckName)
            } footer: {
                Text(reviewFooter)
            }
        }
    }
}

private struct DraftRow: View {
    let card: DraftCard

    var body: some View {
        HStack(alignment: .top, spacing: 10) {
            info
            if let img = card.image.flatMap(DataImage.image) {
                Image(uiImage: img).resizable().scaledToFill()
                    .frame(width: 52, height: 52).clipShape(RoundedRectangle(cornerRadius: 8))
                    .accessibilityLabel(card.imageFront ? "Picture shown with the question" : "Picture shown with the answer")
            }
        }
    }

    private var info: some View {
        VStack(alignment: .leading, spacing: 4) {
            Text(prompt).lineLimit(3)
            if !answer.isEmpty { Text(answer).font(.subheadline).foregroundStyle(.secondary).lineLimit(2) }
            HStack(spacing: 6) {
                if let p = card.page { Text("p. \(p)").monospacedDigit() }
                if card.type == .cloze { Text("Fill in the blank") }
                if !card.extra.isEmpty { Text("Extra") }
                if card.image != nil { Text(card.imageFront ? "Picture" : "Picture on back") }
                if !card.wrong.isEmpty { Text("\(card.wrong.count) wrong \(card.wrong.count == 1 ? "answer" : "answers")") }
                if card.tags.contains(checkAnswerTag) {
                    Label("Check answer", systemImage: "exclamationmark.circle").foregroundStyle(.orange)
                } else if card.type != .cloze && answer.isEmpty {
                    Label("No answer yet", systemImage: "pencil.circle").foregroundStyle(.orange)
                }
            }
            .font(.caption).foregroundStyle(.secondary)
        }
        .padding(.vertical, 2)
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    private var prompt: String {
        card.type == .cloze ? CardPage.plain(Cloze.render(card.front, n: 1, reveal: false)) : CardPage.plain(card.front)
    }

    private var answer: String {
        if card.type == .cloze {
            return Cloze.numbers(in: card.front).isEmpty ? "" : CardPage.plain(Cloze.render(card.front, n: 1, reveal: true))
        }
        return CardPage.plain(card.back)
    }
}

/// Edit a card's front, back, extra and wrong answers.
private struct CardEditor: View {
    @Environment(\.dismiss) private var dismiss
    @State var card: DraftCard
    var figures: [PageFigure] = []
    let save: (DraftCard) -> Void

    private func wrongBinding(_ i: Int) -> Binding<String> {
        Binding(get: { i < card.wrong.count ? card.wrong[i] : "" },
                set: { v in while card.wrong.count <= i { card.wrong.append("") }; card.wrong[i] = v })
    }

    var body: some View {
        NavigationStack {
            Form {
                Section {
                    TextField("Front", text: $card.front, axis: .vertical).lineLimit(2...8)
                } header: {
                    Text(card.type == .cloze ? "Text" : "Front")
                } footer: {
                    if card.type == .cloze { Text("The hidden part is written as {{c1::…}}.") }
                }
                if card.type != .cloze || !card.back.isEmpty {
                    Section(card.type == .cloze ? "Note" : "Back") {
                        TextField("Back", text: $card.back, axis: .vertical).lineLimit(1...6)
                    }
                }
                Section {
                    TextField("Extra", text: $card.extra, axis: .vertical).lineLimit(1...10)
                } header: {
                    Text("Extra")
                } footer: {
                    Text(verbatim: "Shown with the answer. Math is written in LaTeX between \\( and \\).")
                }
                if card.image != nil || !figures.isEmpty {
                    Section {
                        if let img = card.image.flatMap(DataImage.image) {
                            Image(uiImage: img).resizable().scaledToFit().frame(maxHeight: 220).frame(maxWidth: .infinity)
                            Toggle("Show with the question", isOn: $card.imageFront)
                            Button("Remove Picture", role: .destructive) { card.image = nil; card.imageFront = false }
                        }
                        if !figures.isEmpty {
                            FigureStrip(figures: figures, selected: card.image) { f in
                                card.image = f.dataURL
                                if card.page == nil { card.page = f.page }
                                if !card.imageFront { card.imageFront = Figures.mentionsFigure(card.front) || card.type == .basic }
                            }
                            .listRowInsets(EdgeInsets(top: 8, leading: 0, bottom: 8, trailing: 0))
                        }
                    } header: {
                        Text("Picture")
                    } footer: {
                        Text(figures.isEmpty ? "A picture from the page." : "Tap a picture from the pages to put it on this card.")
                    }
                }
                if card.type != .cloze {
                    Section {
                        ForEach(0..<3, id: \.self) { i in
                            TextField("Wrong answer \(i + 1)", text: wrongBinding(i))
                        }
                    } header: {
                        Text("Wrong answers")
                    } footer: {
                        Text("Used as the other choices in Kahoot, Blooket and Gimkit. Leave empty to use other cards' answers.")
                    }
                }
                if let p = card.page {
                    Section { LabeledContent("Page", value: "\(p)").monospacedDigit() }
                }
            }
            .navigationTitle("Edit Card")
            .onAppear { while card.wrong.count < 3 { card.wrong.append("") } }
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() } }
                ToolbarItem(placement: .confirmationAction) {
                    Button("Done") {
                        var c = card
                        c.wrong = c.wrong.map { $0.trimmingCharacters(in: .whitespaces) }.filter { !$0.isEmpty }
                        c.tags.removeAll { $0 == checkAnswerTag }  // looked at by the student
                        save(c); dismiss()
                    }
                        .disabled(card.front.trimmingCharacters(in: .whitespaces).isEmpty)
                }
            }
        }
    }
}

/// Decodes a card's picture (a data URL) for display, with a small cache.
enum DataImage {
    nonisolated(unsafe) private static var cache: [Int: UIImage] = [:]
    static func image(_ url: String) -> UIImage? {
        let key = url.hashValue
        if let hit = cache[key] { return hit }
        guard let comma = url.firstIndex(of: ","), let data = Data(base64Encoded: String(url[url.index(after: comma)...])),
              let img = UIImage(data: data) else { return nil }
        if cache.count > 60 { cache.removeAll() }
        cache[key] = img
        return img
    }
}

/// The pictures found in the pages, in a row; tap one to choose it.
struct FigureStrip: View {
    let figures: [PageFigure]
    let selected: String?
    let pick: (PageFigure) -> Void

    var body: some View {
        ScrollView(.horizontal, showsIndicators: false) {
            HStack(spacing: 10) {
                ForEach(figures) { f in
                    Button { pick(f) } label: {
                        VStack(spacing: 4) {
                            if let img = DataImage.image(f.dataURL) {
                                Image(uiImage: img).resizable().scaledToFit()
                                    .frame(width: 110, height: 84)
                                    .background(Color(.secondarySystemBackground))
                                    .clipShape(RoundedRectangle(cornerRadius: 8))
                                    .overlay(RoundedRectangle(cornerRadius: 8).stroke(selected == f.dataURL ? Color.accentColor : .clear, lineWidth: 3))
                            }
                            Text("p. \(f.page)").font(.caption2).foregroundStyle(.secondary).monospacedDigit()
                        }
                    }
                    .buttonStyle(.plain)
                    .accessibilityLabel(f.labels.isEmpty ? "Picture on page \(f.page)" : "Picture on page \(f.page): \(f.labels.joined(separator: ", "))")
                    .accessibilityAddTraits(selected == f.dataURL ? .isSelected : [])
                }
            }
            .padding(.horizontal, 16)
        }
    }
}
