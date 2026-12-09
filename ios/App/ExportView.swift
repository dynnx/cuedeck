import SwiftUI
import UIKit
import CueDeckCore

/// Where a deck can go, each in that site's own import format (CueDeckCore/QuizExport.swift).
enum ExportFormat: String, CaseIterable, Identifiable {
    case quizlet, kahoot, blooket, gimkit, anki, csv

    var id: String { rawValue }

    var name: String {
        switch self {
        case .quizlet: return "Quizlet"
        case .kahoot: return "Kahoot!"
        case .blooket: return "Blooket"
        case .gimkit: return "Gimkit"
        case .anki: return "Anki"
        case .csv: return "Spreadsheet (CSV)"
        }
    }

    var icon: String {
        switch self {
        case .quizlet: return "rectangle.on.rectangle"
        case .kahoot: return "gamecontroller"
        case .blooket: return "square.grid.2x2"
        case .gimkit: return "bolt"
        case .anki: return "rectangle.stack"
        case .csv: return "tablecells"
        }
    }

    var detail: String {
        switch self {
        case .quizlet: return "Flashcard set: copy, then paste into Quizlet's Import box."
        case .kahoot: return "Multiple-choice quiz (.xlsx)."
        case .blooket: return "Multiple-choice question set (.csv)."
        case .gimkit: return "Kit with one right and three wrong answers (.csv)."
        case .anki: return "Text file for File › Import, with Basic and Cloze notes."
        case .csv: return "Question, answer, wrong answers. For Knowt, Quizizz, Numbers or Sheets."
        }
    }

    /// Multiple-choice games need wrong answers.
    var needsWrong: Bool { self == .kahoot || self == .blooket || self == .gimkit }
    var limits: QuizLimits { self == .kahoot ? .kahoot : .none }
    var times: [Int]? {
        switch self {
        case .kahoot: return QuizExport.kahootTimeLimits
        case .blooket: return [5, 10, 20, 30, 45, 60, 90, 120, 180, 240, 300]
        default: return nil
        }
    }
    var ext: String { self == .kahoot ? "xlsx" : (self == .quizlet || self == .anki) ? "txt" : "csv" }

    var site: (String, URL)? {
        switch self {
        case .quizlet: return ("Open Quizlet", URL(string: "https://quizlet.com/create-set")!)
        case .kahoot: return ("Open Kahoot!", URL(string: "https://create.kahoot.it/creator")!)
        case .blooket: return ("Open Blooket", URL(string: "https://dashboard.blooket.com/create")!)
        case .gimkit: return ("Open Gimkit", URL(string: "https://www.gimkit.com/creative")!)
        default: return nil
        }
    }

    var steps: [String] {
        switch self {
        case .quizlet: return ["Tap Copy for Quizlet.", "Open Quizlet and create a flashcard set.", "Tap Import, paste, then Import."]
        case .kahoot: return ["Save the file to Files.", "In Kahoot!, create a kahoot, then Add question › Import spreadsheet.", "Upload the file."]
        case .blooket: return ["Save the file to Files.", "In Blooket, create a set and choose Spreadsheet Import.", "Upload the file."]
        case .gimkit: return ["Save the file to Files.", "In Gimkit, make a new kit › Import from Spreadsheet.", "Upload the file."]
        case .anki: return ["Share the file to AnkiMobile, or save it and open it with Anki on a computer (File › Import)."]
        case .csv: return ["Save or share the file, then import it where you study."]
        }
    }
}

struct ExportView: View {
    @Environment(\.dismiss) private var dismiss
    let deck: Deck

    @AppStorage("exportFormat") private var formatRaw = ExportFormat.quizlet.rawValue
    @AppStorage("exportTime") private var timeLimit = 20
    /// Wrong answers Apple Intelligence wrote this time, by card id.
    @State private var modelWrong: [String: [String]] = [:]
    @State private var writing = false
    @State private var writeProgress = 0.0
    @State private var writeJob: Task<Void, Never>?
    @State private var copied = false
    @State private var status = ModelStatus.current

    private var format: ExportFormat { ExportFormat(rawValue: formatRaw) ?? .quizlet }

    /// Every question for this format (before dropping ones without enough wrong answers).
    private var allItems: (items: [QuizItem], skipped: [SkippedCard]) {
        let base = QuizItems.make(deck.cards, limits: format.limits, distractors: format.needsWrong)
        let items = base.items.map { it in modelWrong[it.id].map { QuizItems.adding($0, to: it, max: format.limits.answer) } ?? it }
        return (items, base.skipped)
    }

    private var result: (items: [QuizItem], skipped: [SkippedCard]) {
        let all = allItems
        guard format.needsWrong else { return all }
        let r = QuizItems.ready(all.items)
        return (r.items, all.skipped + r.skipped)
    }

    var body: some View {
        let r = result
        NavigationStack {
            Form {
                Section("Export to") {
                    ForEach(ExportFormat.allCases) { f in formatRow(f) }
                }
                summary(r)
                if format.needsWrong { wrongSection }
                if let times = format.times {
                    Section {
                        Picker("Time per question", selection: $timeLimit) {
                            ForEach(times, id: \.self) { Text("\($0) seconds").tag($0) }
                        }
                    }
                }
                actions(r.items)
            }
            .navigationTitle("Export “\(deck.displayName)”")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .confirmationAction) { Button("Done") { writeJob?.cancel(); dismiss() } }
            }
            .onChange(of: formatRaw) { copied = false }
        }
    }

    private func formatRow(_ f: ExportFormat) -> some View {
        Button { formatRaw = f.rawValue } label: {
            HStack(spacing: 12) {
                Image(systemName: f.icon).frame(width: 28).foregroundStyle(Color.accentColor)
                VStack(alignment: .leading, spacing: 2) {
                    Text(f.name).foregroundStyle(.primary)
                    Text(f.detail).font(.footnote).foregroundStyle(.secondary)
                }
                Spacer()
                if f == format { Image(systemName: "checkmark").font(.body.weight(.semibold)).foregroundStyle(Color.accentColor) }
            }
        }
        .accessibilityAddTraits(f == format ? .isSelected : [])
    }

    @ViewBuilder private func summary(_ r: (items: [QuizItem], skipped: [SkippedCard])) -> some View {
        Section {
            if format == .anki {
                LabeledContent("Notes", value: "\(deck.cards.count)").monospacedDigit()
            } else {
                LabeledContent("Questions", value: "\(r.items.count)").monospacedDigit()
                if !r.skipped.isEmpty {
                    DisclosureGroup("\(r.skipped.count) left out") {
                        ForEach(r.skipped) { s in
                            VStack(alignment: .leading, spacing: 2) {
                                Text(s.text).lineLimit(2)
                                Text(s.reason).font(.caption).foregroundStyle(.secondary)
                            }
                        }
                    }
                }
            }
        } footer: {
            if format == .kahoot && r.skipped.contains(where: { $0.reason.contains("characters") }) {
                Text("Kahoot! allows 120 characters per question and 75 per answer. Shorten those cards to include them.")
            }
        }
    }

    @ViewBuilder private var wrongSection: some View {
        let items = allItems.items
        let own = items.filter { $0.from == .card }.count
        let ai = items.filter { $0.from == .model }.count
        let deckN = items.filter { $0.from == .deck && $0.hasEnoughWrong }.count
        let missing = items.filter { !$0.hasEnoughWrong }.count
        Section {
            if own > 0 { LabeledContent("From the assignment", value: "\(own)").monospacedDigit() }
            if ai > 0 { LabeledContent("Written by Apple Intelligence", value: "\(ai)").monospacedDigit() }
            if deckN > 0 { LabeledContent("Other cards' answers", value: "\(deckN)").monospacedDigit() }
            if missing > 0 { LabeledContent("Not enough wrong answers", value: "\(missing)").monospacedDigit().foregroundStyle(.orange) }
            if status == .available && (deckN + missing) > 0 {
                if writing {
                    HStack {
                        ProgressView(value: writeProgress).frame(maxWidth: .infinity)
                        Button("Stop") { writeJob?.cancel() }.buttonStyle(.borderless)
                    }
                } else {
                    Button { writeWrongAnswers() } label: {
                        Label("Write Wrong Answers with Apple Intelligence", systemImage: "sparkles")
                    }
                }
            }
        } header: {
            Text("Wrong answers")
        } footer: {
            Text(status == .available
                 ? "Each question needs at least two wrong choices. Apple Intelligence writes ones that fit the question, on this iPhone."
                 : "Each question needs at least two wrong choices, taken from other cards' answers. Long-press a card to add its own.")
        }
    }

    @ViewBuilder private func actions(_ items: [QuizItem]) -> some View {
        let empty = format == .anki ? deck.cards.isEmpty : items.isEmpty
        Section {
            ForEach(Array(format.steps.enumerated()), id: \.offset) { i, step in
                HStack(alignment: .firstTextBaseline, spacing: 10) {
                    Text("\(i + 1)").font(.footnote.weight(.semibold)).foregroundStyle(.secondary).monospacedDigit()
                    Text(step).font(.subheadline)
                }
            }
            if format == .quizlet {
                Button {
                    UIPasteboard.general.string = QuizExport.quizlet(items)
                    copied = true
                } label: {
                    Label(copied ? "Copied \(items.count) Cards" : "Copy for Quizlet", systemImage: copied ? "checkmark" : "doc.on.doc")
                }
                .disabled(empty)
            }
            if !empty, let url = writeFile(items) {
                ShareLink(item: url) {
                    Label(format == .quizlet ? "Share as Text File" : "Save or Share File", systemImage: "square.and.arrow.up")
                }
            }
            if let (label, url) = format.site {
                Link(destination: url) { Label(label, systemImage: "safari") }
            }
        } header: {
            Text("How to import")
        }
    }

    /// The export written to a temporary file named after the deck.
    private func writeFile(_ items: [QuizItem]) -> URL? {
        let data: Data
        switch format {
        case .quizlet: data = Data(QuizExport.quizlet(items).utf8)
        case .kahoot: data = QuizExport.kahoot(items, timeLimit: timeLimit)
        case .blooket: data = Data(QuizExport.blooket(items, timeLimit: timeLimit).utf8)
        case .gimkit: data = Data(QuizExport.gimkit(items).utf8)
        case .anki: data = Data(QuizExport.anki(deck.cards, deckName: deck.displayName).utf8)
        case .csv: data = Data(QuizExport.csv(items).utf8)
        }
        let suffix = format == .csv || format == .anki ? "" : " (\(format.name.replacingOccurrences(of: "!", with: "")))"
        let dir = FileManager.default.temporaryDirectory.appendingPathComponent("Export", isDirectory: true)
        try? FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        let url = dir.appendingPathComponent(QuizExport.fileName(deck.displayName + suffix, ext: format.ext))
        do { try data.write(to: url, options: .atomic) } catch { return nil }
        return url
    }

    private func writeWrongAnswers() {
        #if canImport(FoundationModels)
        guard #available(iOS 26.0, *) else { return }
        let todo = allItems.items.filter { $0.from != .card && $0.from != .model }
        guard !todo.isEmpty else { return }
        writing = true
        writeProgress = 0
        writeJob = Task {
            let found = (try? await DistractorMaker.make(todo) { done, total in
                await MainActor.run { writeProgress = total == 0 ? 1 : Double(done) / Double(total) }
            }) ?? [:]
            modelWrong.merge(found) { _, new in new }
            writing = false
        }
        #endif
    }
}
