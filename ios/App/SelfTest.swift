import Foundation
import UIKit
import CueDeckCore

/// Developer check, off unless launched with `-CueDeckModelTest <file in Documents>`: makes cards
/// from that PDF with the on-device model and writes Documents/model-test.json (status, timing,
/// cards or the error), so a real iPhone run can be read back with devicectl.
enum SelfTest {
    /// `-CueDeckAssignmentTest <image in Documents>`: photo → text → assignment cards → every
    /// export, written to Documents/assignment-test/ with a report.json. With `-CueDeckAddDeck YES`
    /// the cards are also saved as a deck.
    @MainActor
    static func assignmentIfAsked(_ model: AppModel) async {
        guard let name = UserDefaults.standard.string(forKey: "CueDeckAssignmentTest"), !name.isEmpty else { return }
        let docs = FileManager.default.urls(for: .documentDirectory, in: .userDomainMask)[0]
        let dir = docs.appendingPathComponent("assignment-test", isDirectory: true)
        try? FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        var report: [String: Any] = ["status": String(describing: ModelStatus.current)]
        let t0 = Date()
        do {
            guard let img = UIImage(contentsOfFile: docs.appendingPathComponent(name).path), let cg = img.uprightCGImage else {
                throw PDFReadError.unreadable
            }
            let text = try await OCR.text(cg)
            report["ocr"] = text
            let pages = [PageText(number: 1, text: text)]
            let useModel = ModelStatus.current == .available
            let opts = MakeOptions(deckName: "Assignment", pages: 1...1, amount: .normal, useModel: useModel, assignment: true)
            let drafts = try await CardMaker.make(pages, title: "Assignment", options: opts) { _ in }
            report["cards"] = drafts.map { ["front": $0.front, "back": $0.back, "wrong": $0.wrong, "extra": $0.extra, "tags": $0.tags] as [String: Any] }
            let deck = Deck(json: PhoneDecks.entry(id: "ios-selftest", title: "Assignment", cards: drafts, updated: 1))!
            var (items, skipped) = QuizItems.make(deck.cards, limits: .kahoot)
            #if canImport(FoundationModels)
            if #available(iOS 26.0, *), useModel {
                let todo = items.filter { $0.from != .card }
                let found = try await DistractorMaker.make(todo) { _, _ in }
                items = items.map { it in found[it.id].map { QuizItems.adding($0, to: it, max: 75) } ?? it }
                report["modelWrong"] = found.count
            }
            #endif
            let ready = QuizItems.ready(items)
            skipped += ready.skipped
            report["items"] = ready.items.map { ["q": $0.question, "a": $0.correct, "wrong": $0.wrong, "from": $0.from.rawValue] as [String: Any] }
            report["skipped"] = skipped.map { "\($0.text) — \($0.reason)" }
            let plainItems = QuizItems.make(deck.cards, distractors: false).items
            try Data(QuizExport.quizlet(plainItems).utf8).write(to: dir.appendingPathComponent("quizlet.txt"))
            try QuizExport.kahoot(ready.items).write(to: dir.appendingPathComponent("kahoot.xlsx"))
            try Data(QuizExport.blooket(ready.items).utf8).write(to: dir.appendingPathComponent("blooket.csv"))
            try Data(QuizExport.gimkit(ready.items).utf8).write(to: dir.appendingPathComponent("gimkit.csv"))
            try Data(QuizExport.anki(deck.cards, deckName: "Assignment").utf8).write(to: dir.appendingPathComponent("anki.txt"))
            if UserDefaults.standard.bool(forKey: "CueDeckAddDeck") {
                model.addPhoneDeck(title: ImportView.assignmentName(), cards: drafts)
            }
        } catch {
            report["error"] = "\(error)"
            report["errorText"] = error.localizedDescription
        }
        report["seconds"] = Date().timeIntervalSince(t0)
        if let data = try? JSONSerialization.data(withJSONObject: report, options: [.prettyPrinted, .sortedKeys]) {
            try? data.write(to: dir.appendingPathComponent("report.json"))
        }
    }

    /// Developer check: `-CueDeckAheadTest YES` makes lessons ahead for the deck with the most cards
    /// that have none (nothing is deleted), then asks the tutor about it, into Documents/ahead-test.json.
    @MainActor static func aheadIfAsked(_ model: AppModel) async {
        guard UserDefaults.standard.bool(forKey: "CueDeckAheadTest") else { return }
        var out: [String: Any] = ["model": LessonMaker.modelReady]
        func write() {
            let url = FileManager.default.urls(for: .documentDirectory, in: .userDomainMask)[0].appendingPathComponent("ahead-test.json")
            try? JSONSerialization.data(withJSONObject: out, options: [.prettyPrinted, .sortedKeys]).write(to: url)
        }
        for _ in 0..<40 where model.decks.isEmpty { try? await Task.sleep(for: .milliseconds(250)) }
        guard let deck = model.decks.max(by: { a, b in a.cards.filter { !LessonStore.shared.has($0) }.count < b.cards.filter { !LessonStore.shared.has($0) }.count }) else {
            out["error"] = "no decks"; write(); return
        }
        let missing = deck.cards.filter { !LessonStore.shared.has($0) }
        out["deckCards"] = deck.cards.count
        out["missingBefore"] = missing.count
        let t0 = Date()
        LessonAhead.start(deck) { model.review(for: $0) }
        var made = 0
        var times: [Double] = []
        while Date().timeIntervalSince(t0) < 150 {
            try? await Task.sleep(for: .seconds(1))
            let n = missing.filter { LessonStore.shared.has($0) }.count
            if n > made { made = n; times.append(Date().timeIntervalSince(t0)) }
            out["made"] = made; out["madeAt"] = times; out["lastError"] = LessonMaker.lastError; write()
            if made >= min(3, missing.count) { break }
        }
        // The tutor (while a lesson is still being made ahead: the question goes first), about the deck and about a lesson.
        var t1 = Date()
        let q = "Which card here is the hardest, and why?"
        out["deckAnswer"] = await LessonMaker.deckTutor(deck: deck.displayName, cards: deck.cards, history: [], question: q) ?? "(none)"
        out["deckAnswerSeconds"] = Date().timeIntervalSince(t1)
        if let card = deck.cards.first(where: { LessonStore.shared.has($0) }), let lesson = LessonStore.shared.lesson(for: card) {
            t1 = Date()
            out["lessonQuestion"] = "How does this connect to the other cards?"
            out["lessonAnswer"] = await LessonMaker.tutor(lesson, card: card, history: [], question: "How does this connect to the other cards?", deckCards: deck.cards) ?? "(none)"
            out["lessonAnswerSeconds"] = Date().timeIntervalSince(t1)
            out["lessonShows"] = lesson.scenes.map(\.show).filter { !$0.isEmpty }
        }
        LessonAhead.stop()
        out["done"] = true
        write()
    }

    /// Developer check: `-CueDeckVoiceTest YES` loads the natural voice and makes three lines,
    /// timing each part, into Documents/voice-test.json.
    @MainActor static func voiceIfAsked() async {
        guard UserDefaults.standard.bool(forKey: "CueDeckVoiceTest") else { return }
        let out = FileManager.default.urls(for: .documentDirectory, in: .userDomainMask)[0].appendingPathComponent("voice-test.json")
        var report: [String: Any] = ["started": Date().timeIntervalSince1970, "downloaded": NaturalVoice.isDownloaded]
        // Times making lines, not playing kept ones.
        try? FileManager.default.removeItem(at: FileManager.default.urls(for: .cachesDirectory, in: .userDomainMask)[0].appendingPathComponent("CueDeck/speech"))
        try? await Task.sleep(for: .seconds(1))
        let nv = NaturalVoice.shared
        var t0 = Date()
        report["ok"] = await nv.prepare()
        report["load"] = Date().timeIntervalSince(t0)
        report["parts"] = nv.timings
        report["device"] = nv.device
        report["error"] = nv.lastError
        report["active"] = UIApplication.shared.applicationState == .active
        var lines: [[String: Any]] = []
        for text in ["Some number, doubled plus three, makes eleven. Which number is it?",
                     "Take three from both sides.",
                     "An equation is a balance. Whatever you do to one side, do to the other, and undo the operations in reverse order."] {
            t0 = Date()
            let d = await nv.audio(text, speed: 1)
            if lines.isEmpty, let d { try? d.write(to: out.deletingLastPathComponent().appendingPathComponent("voice-test.wav")) }
            let secs = Date().timeIntervalSince(t0)
            var pk = 0
            if let d, d.count > 44 { d.withUnsafeBytes { b in for i in stride(from: 44, to: d.count - 1, by: 2) { pk = max(pk, abs(Int(b.loadUnaligned(fromByteOffset: i, as: Int16.self)))) } } }
            lines.append(["chars": text.count, "made": secs, "audio": Double(max((d?.count ?? 44) - 44, 0)) / 48000, "peak": Double(pk) / 32768])
        }
        report["lines"] = lines
        if let d = try? JSONSerialization.data(withJSONObject: report, options: [.prettyPrinted, .sortedKeys]) { try? d.write(to: out) }
    }

    static func runIfAsked() async {
        guard let name = UserDefaults.standard.string(forKey: "CueDeckModelTest"), !name.isEmpty else { return }
        let docs = FileManager.default.urls(for: .documentDirectory, in: .userDomainMask)[0]
        let out = docs.appendingPathComponent("model-test.json")
        var report: [String: Any] = ["started": Date().timeIntervalSince1970, "status": String(describing: ModelStatus.current)]
        let t0 = Date()
        do {
            let doc = try PDFReader.read(docs.appendingPathComponent(name))
            report["title"] = doc.title
            report["pages"] = doc.pageCount
            let opts = MakeOptions(deckName: doc.title, pages: 1...max(doc.pageCount, 1), amount: .normal, useModel: true)
            let cards = try await CardMaker.make(doc.pages, title: doc.title, options: opts) { _ in }
            report["cards"] = cards.map { ["type": $0.type.rawValue, "front": $0.front, "back": $0.back, "hint": $0.hint, "extra": $0.extra, "page": $0.page ?? -1, "tags": $0.tags] as [String: Any] }
        } catch {
            report["error"] = "\(error)"
            report["errorText"] = error.localizedDescription
        }
        report["seconds"] = Date().timeIntervalSince(t0)
        if let data = try? JSONSerialization.data(withJSONObject: report, options: [.prettyPrinted, .sortedKeys]) { try? data.write(to: out) }
    }
}
