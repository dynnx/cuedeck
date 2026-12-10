import Foundation
import CueDeckCore
import os
#if canImport(FoundationModels)
import FoundationModels
#endif

/// Whether Apple Intelligence's on-device model can make cards on this iPhone, and if not, why.
enum ModelStatus: Equatable {
    case available
    case unavailable(String)

    var message: String? { if case .unavailable(let m) = self { return m }; return nil }

    static var current: ModelStatus {
        #if canImport(FoundationModels)
        if #available(iOS 26.0, *) {
            switch SystemLanguageModel.default.availability {
            case .available:
                return .available
            case .unavailable(.deviceNotEligible):
                return .unavailable("This iPhone can't run the on-device model. Making cards with Apple Intelligence needs an iPhone that supports it.")
            case .unavailable(.appleIntelligenceNotEnabled):
                return .unavailable("Turn on Apple Intelligence in Settings › Apple Intelligence & Siri to make cards on this iPhone.")
            case .unavailable(.modelNotReady):
                return .unavailable("Apple Intelligence is still getting ready on this iPhone (the model may be downloading). Try again in a while.")
            case .unavailable:
                return .unavailable("The on-device model isn't available right now.")
            }
        }
        return .unavailable("Making cards with Apple Intelligence needs iOS 26 or later.")
        #else
        return .unavailable("The on-device model isn't available in this build.")
        #endif
    }
}

struct MakeOptions: Sendable {
    var deckName: String
    var pages: ClosedRange<Int>
    var amount: CardAmount
    /// Use the on-device model; false: the offline definition cards.
    var useModel: Bool
    /// A worksheet or homework: one card per question, answered.
    var assignment: Bool = false
}

struct MakeProgress: Sendable {
    var page: Int
    var pageCount: Int
    var cards: Int
    var reading: Bool = false
    /// The second pass over pages that got no card yet.
    var revisit: Bool = false
}

enum MakeError: LocalizedError {
    case noText, language, nothing, modelFailed, noQuestions

    var errorDescription: String? {
        switch self {
        case .noText: return "No text could be read from these pages."
        case .language: return "Apple Intelligence doesn't support this document's language yet. Try simple cards from definitions instead."
        case .nothing: return "No cards came out of these pages. Try a different page range, or More cards."
        case .modelFailed: return "Apple Intelligence couldn't make cards right now. Try again later, or choose simple cards from definitions."
        case .noQuestions: return "No numbered questions (“1.”, “2)”) were found in these pages. Try Notes instead, or retake the photo closer and flatter."
        }
    }
}

let makerLog = Logger(subsystem: "io.github.dynnx.cuedeck", category: "cards")

/// The tag on an assignment card whose answer the model wasn't sure of.
let checkAnswerTag = "check-answer"

/// The on-device model slips on arithmetic: a calculated answer whose working doesn't add up,
/// or that shows no working at all, is tagged for the student to check (WorkingCheck).
func flagWorking(_ card: DraftCard) -> DraftCard {
    guard card.type == .basic, !card.tags.contains(checkAnswerTag) else { return card }
    let bad = WorkingCheck.problem(back: card.back, extra: card.extra) != nil
        || WorkingCheck.missingWorking(front: card.front, back: card.back, extra: card.extra)
    guard bad else { return card }
    var c = card
    c.tags.append(checkAnswerTag)
    return c
}

/// What the pages are: notes to learn from, or an assignment whose questions become the cards.
enum Material: String, CaseIterable, Identifiable {
    case notes, assignment
    var id: String { rawValue }
    var label: String { self == .notes ? "Notes" : "Assignment" }
}

enum CardMaker {
    /// Cleans the pages in range, then makes cards chunk by chunk (or with the offline rules).
    /// `progress` is called on each step; cancelling the task stops between chunks.
    static func make(_ pages: [PageText], title: String, options: MakeOptions, figures: [PageFigure] = [],
                     progress: @escaping @Sendable (MakeProgress) async -> Void) async throws -> [DraftCard] {
        let inRange = pages.filter { options.pages.contains($0.number) }
        let figures = figures.filter { options.pages.contains($0.page) }
        let clean = PDFText.clean(inRange).filter { !Figures.strip($0.text).trimmingCharacters(in: .whitespacesAndNewlines).isEmpty }
        guard !clean.isEmpty else { throw MakeError.noText }
        let total = options.pages.count
        // Without the model the figure markers are only noise in the text.
        let unmarked = { (ps: [PageText]) in ps.map { PageText(number: $0.number, text: Figures.strip($0.text)) } }

        if !options.useModel && options.assignment {
            await progress(MakeProgress(page: total, pageCount: total, cards: 0))
            // Raw page text: cleaning joins lines, and the question numbers live at line starts.
            let cards = AssignmentText.cards(unmarked(inRange)).map { attachFigure($0, number: 0, figures: figures, front: true) }
            guard !cards.isEmpty else { throw MakeError.noQuestions }
            return cards
        }

        if !options.useModel {
            await progress(MakeProgress(page: options.pages.upperBound - options.pages.lowerBound + 1, pageCount: total, cards: 0))
            let limit = switch options.amount { case .fewer: 15; case .normal: 40; case .more: 80 }
            let cards = CardDedup.unique(DefinitionCards.make(unmarked(clean), limit: limit))
            guard !cards.isEmpty else { throw MakeError.nothing }
            return cards
        }

        #if canImport(FoundationModels)
        if #available(iOS 26.0, *) {
            if options.assignment {
                return try await AssignmentCards.make(clean, title: title, options: options, total: total, figures: figures, progress: progress)
            }
            return try await ModelCards.make(clean, title: title, options: options, total: total, figures: figures, progress: progress)
        }
        #endif
        throw MakeError.nothing
    }

    /// Puts figure `number` on the card (the one the model chose), or, for a card that asks about
    /// "the diagram" on a page with exactly one figure, that one. Markers the model copied into the
    /// text become plain words. `front`: show it with the question (nil: when the question
    /// mentions a picture).
    static func attachFigure(_ card: DraftCard, number: Int, figures: [PageFigure], front: Bool? = nil) -> DraftCard {
        var c = card
        c.front = Figures.unmark(c.front); c.back = Figures.unmark(c.back)
        c.hint = Figures.unmark(c.hint); c.extra = Figures.unmark(c.extra)
        guard c.image == nil, !figures.isEmpty else { return c }
        var fig = number > 0 ? figures.first { $0.number == number } : nil
        if fig == nil, Figures.mentionsFigure(c.front), let p = c.page {
            let onPage = figures.filter { $0.page == p }
            if onPage.count == 1 { fig = onPage[0] }
        }
        guard let fig else { return c }
        c.image = fig.dataURL
        c.imageFront = c.type != .cloze && (front ?? Figures.mentionsFigure(c.front))
        if c.page == nil { c.page = fig.page }
        return c
    }
}

#if canImport(FoundationModels)

@available(iOS 26.0, *)
@Generable(description: "Flashcards written from one part of a study document")
struct GeneratedDeck {
    @Guide(description: "The flashcards, best first", .maximumCount(12))
    var cards: [GeneratedCard]
}

@available(iOS 26.0, *)
@Generable(description: "One spaced-repetition flashcard")
struct GeneratedCard {
    @Guide(description: "basic for a question and answer, cloze for a statement with one key term hidden", .anyOf(["basic", "cloze"]))
    var type: String
    @Guide(description: "basic: a real question or a problem to solve. cloze: the full statement with one key term written as {{c1::term}}")
    var front: String
    @Guide(description: "The short answer, ideally under 15 words. For cloze cards, empty or a short note")
    var back: String
    @Guide(description: "A nudge under 10 words that never contains the answer, or empty")
    var hint: String
    @Guide(description: "How you get the answer: for a calculated answer the working as <ol><li>…</li></ol> (formula, numbers plugged in, result); else one sentence on why, or empty")
    var extra: String
    @Guide(description: "The number in the [Page n] marker above the text this card comes from")
    var page: Int
    @Guide(description: "The n of the [Figure n] this card asks about or needs to show, else 0")
    var figure: Int
    @Guide(description: "0 to 3 short lowercase topic tags", .maximumCount(3))
    var tags: [String]
}

@available(iOS 26.0, *)
enum ModelCards {
    // The extension's card-writing rules (extension/lib/prompts.js systemPrompt), written for
    // documents instead of video transcripts and kept short for the small context window.
    static let rules = """
    You turn study material (lecture notes, textbook pages, slides) into excellent spaced-repetition flashcards.

    CARD-WRITING RULES
    1. Atomic: one fact or idea per card. Split anything with "and" into separate cards. Never ask for a list of more than 3 items.
    2. Self-contained: a card must make sense on its own months later. Never write "in the document", "the text", "the author", "these notes" or "this chapter". Name the subject explicitly.
    3. The front of a basic card is a real question or a problem to solve, never a statement.
    4. Precise: exactly one correct answer. Short answers: the back is ideally under 15 words, at most 2 short sentences.
    5. Faithful: use only what the text states or clearly implies. A brief clarification of your own goes in "extra".
    6. Worth remembering: skip page headers, course logistics, references, examples with no lesson.
    7. Cloze cards: the full statement in "front" with ONE key term or number hidden as {{c1::answer}}. Hide the meaningful term, not filler words. "back" may be empty.
    8. Hint: a short nudge shown before the answer. It must NOT give the answer away and never contains the answer word or number. Use "" when no hint would help.
    9. Formatting: write HTML, not markdown. <b> around the one key word, <ol><li>…</li></ol> for ordered steps, LaTeX \\( … \\) for all math. No other tags.
    10. "page": copy the number from the [Page n] marker above the text the card comes from.
    11. "tags": 0–3 short lowercase topic tags.
    12. Calculated answers (any subject): when the answer is worked out from numbers in the question, "extra" MUST show how, as <ol><li>…</li></ol>: the formula, the numbers plugged in with the arithmetic written out, then the result with its unit, e.g. <ol><li>\\( a = \\frac{v_f - v_i}{t} \\)</li><li>\\( a = \\frac{19000 - 8000}{25} = \\frac{11000}{25} \\)</li><li>\\( a = 440\\ \\text{m/s}^2 \\)</li></ol>. Do the arithmetic step by step; the last step must equal "back" exactly. Never fill "extra" with a sentence that restates the question.
    Most cards should be "basic". Use "cloze" for a statement where one key term is best recalled in context.
    Write the cards in the same language as the text.
    """

    /// Only when the pages have pictures ("[Figure n: …]" markers from PageScan).
    static let figureRules = """

    FIGURES
    [Figure n: words] marks a diagram, graph, map or picture on the page, with the words written in it. The card shows the picture when you set "figure" to n.
    - Make a card for each figure worth learning: what it shows, or what a label points to, e.g. "In the diagram of a plant cell, what is the structure labeled A?" with "figure" set.
    - A question that needs the picture to be answered must set "figure". Write "the diagram" or "the graph" in it, never "[Figure n]".
    - Every other card: "figure" = 0.
    """

    // The extension's MODES.math guide, without the diagram part (the phone draws none).
    static let mathRules = """

    MATH & PROBLEM SOLVING
    The learner wants to SOLVE problems like the ones in the text, not just recognise words.
    - Rule and formula cards: the rule in LaTeX, e.g. "What is the power rule for \\( \\frac{d}{dx} x^n \\)?" → "\\( n x^{n-1} \\)". Explain each symbol in "extra".
    - Worked-problem cards: "front" = a concrete problem worked in the text (e.g. "Find \\( \\lim_{x \\to 2} \\frac{x^2-4}{x-2} \\)"), "back" = only the final answer, "extra" = the steps as a short <ol> of 2–5 steps, one line each.
    - "Which technique?" cards: show an expression and ask which method fits and why, in a few words.
    - Why/intuition cards and misconception cards, asked as questions.
    - Write ALL math in LaTeX \\( … \\): \\( x^{-1/2} \\), \\( 4\\sqrt{x} \\), \\( \\frac{a}{b} \\). Never write x^2, sqrt(x) or 1/2 as plain text.
    - Check every computed answer by redoing the calculation. If you are not certain a result is right, skip that problem.
    """

    static func make(_ pages: [PageText], title: String, options: MakeOptions, total: Int, figures: [PageFigure] = [],
                     progress: @escaping @Sendable (MakeProgress) async -> Void) async throws -> [DraftCard] {
        let model = SystemLanguageModel.default
        let isMath = MathDetect.isMath(title: title, text: Figures.strip(pages.map(\.text).joined(separator: "\n")))
        let instructions = rules + (isMath ? mathRules : "") + (figures.isEmpty ? "" : figureRules)
        let size = await chunkChars(model: model, instructions: instructions)
        let chunks = Chunker.chunks(pages, maxChars: size)
        makerLog.info("context \(model.contextSize, privacy: .public) tokens, chunk \(size, privacy: .public) chars, \(chunks.count, privacy: .public) chunks, math \(isMath, privacy: .public)")
        let first = options.pages.lowerBound
        var cards: [DraftCard] = []
        var languageFailures = 0
        var answered = 0

        await progress(MakeProgress(page: 1, pageCount: total, cards: 0))
        for chunk in chunks {
            try Task.checkCancellation()
            await progress(MakeProgress(page: chunk.pages.lowerBound - first + 1, pageCount: total, cards: cards.count))
            do {
                let made = try await generate(chunk, instructions: instructions, title: title, amount: options.amount, model: model, splitOnOverflow: true, figures: figures)
                answered += 1
                cards = CardDedup.unique(cards + made)
            } catch is CancellationError {
                throw CancellationError()
            } catch let e as ChunkFailure {
                if e == .language { languageFailures += 1 }
                // A refused or unreadable chunk is skipped; the rest still make cards.
            }
            await progress(MakeProgress(page: chunk.pages.upperBound - first + 1, pageCount: total, cards: cards.count))
        }
        // The small model sometimes covers only the first pages of a part. A page with real text
        // and no card gets one more request of its own (up to 6 such pages).
        let covered = Set(cards.compactMap(\.page))
        let missed = pages.filter { !covered.contains($0.number) && $0.text.split(whereSeparator: \.isWhitespace).count >= 40 }.prefix(6)
        for page in missed {
            try Task.checkCancellation()
            await progress(MakeProgress(page: page.number - first + 1, pageCount: total, cards: cards.count, revisit: true))
            for chunk in Chunker.chunks([page], maxChars: size) {
                if let made = try? await generate(chunk, instructions: instructions, title: title, amount: options.amount, model: model, splitOnOverflow: true, figures: figures) {
                    cards = CardDedup.unique(cards + made)
                }
            }
            await progress(MakeProgress(page: page.number - first + 1, pageCount: total, cards: cards.count, revisit: true))
        }
        if cards.isEmpty {
            if languageFailures > 0 { throw MakeError.language }
            throw answered == 0 ? MakeError.modelFailed : MakeError.nothing
        }
        return cards
    }

    enum ChunkFailure: Error, Equatable { case overflow, refused, language, other }

    /// Characters of document text that fit beside the instructions, schema and answer.
    static func chunkChars(model: SystemLanguageModel, instructions: String) async -> Int {
        let context = model.contextSize // 4096 tokens on iOS 26
        var fixed = instructions.count / 3 + 450 // schema and prompt wording, estimated
        if #available(iOS 26.4, *) {
            if let a = try? await model.tokenCount(for: Instructions(instructions)),
               let b = try? await model.tokenCount(for: GeneratedDeck.generationSchema) {
                fixed = a + b + 80
            }
        }
        let answer = 1700 // up to 12 cards with worked steps
        let room = max(500, context - fixed - answer - 150)
        // Notes with math run about 3 characters per token; keep under that.
        // A page or two per request: the small model covers a short part fully, and skips ideas in a long one.
        return min(2400, room * 3)
    }

    static func generate(_ chunk: TextChunk, instructions: String, title: String, amount: CardAmount,
                         model: SystemLanguageModel, splitOnOverflow: Bool, figures: [PageFigure] = []) async throws -> [DraftCard] {
        let n = amount.target(words: chunk.words)
        let session = LanguageModelSession(model: model, instructions: instructions)
        let prompt = """
        Write about \(n) flashcard\(n == 1 ? "" : "s") from this part of "\(title)". Cover every idea worth remembering in it, from each page.\(isMathPrompt(instructions) ? " When the text works an example to a result, make a basic card that asks for that result (back = the result, extra = the steps as <ol><li>…</li></ol>)." : " When an answer is calculated, extra shows the working as <ol><li>…</li></ol>.")

        \(chunk.text)
        """
        do {
            let response = try await session.respond(to: prompt, generating: GeneratedDeck.self,
                                                     options: GenerationOptions(temperature: 0.3, maximumResponseTokens: 1700))
            makerLog.info("chunk p\(chunk.pages.lowerBound, privacy: .public)-\(chunk.pages.upperBound, privacy: .public): \(response.content.cards.count, privacy: .public) cards from the model")
            let cards = response.content.cards.compactMap { g in
                let page = chunk.pages.contains(g.page) ? g.page : chunk.pages.lowerBound
                return CardCleanup.tidy(DraftCard(type: g.type == "cloze" ? .cloze : .basic, front: g.front, back: g.back,
                                                  hint: g.hint, extra: g.extra, page: page, tags: g.tags))
                    .map { CardMaker.attachFigure($0, number: g.figure, figures: figures) }
            }
            return await Working.fill(cards, model: model)
        } catch {
            if Task.isCancelled { throw CancellationError() }
            let kind = classify(error)
            makerLog.error("chunk p\(chunk.pages.lowerBound, privacy: .public): \(String(describing: error), privacy: .public)")
            if kind == .overflow && splitOnOverflow {
                // Too long after all: try the two halves.
                let halves = Chunker.chunks(split(chunk), maxChars: max(400, chunk.text.count / 2 + 50))
                var out: [DraftCard] = []
                for h in halves {
                    out += (try? await generate(h, instructions: instructions, title: title, amount: amount, model: model, splitOnOverflow: false, figures: figures)) ?? []
                }
                return out
            }
            throw kind
        }
    }

    static func isMathPrompt(_ instructions: String) -> Bool { instructions.contains("MATH & PROBLEM SOLVING") }

    /// A chunk's text back as pages, by its [Page n] markers.
    static func split(_ chunk: TextChunk) -> [PageText] {
        var pages: [PageText] = []
        var cur = chunk.pages.lowerBound
        var text = ""
        for line in chunk.text.components(separatedBy: "\n") {
            if let m = line.firstMatch(of: #/^\[Page (\d+)\]$/#), let n = Int(m.1) {
                if !text.isEmpty { pages.append(PageText(number: cur, text: text)) }
                cur = n; text = ""
            } else {
                text += (text.isEmpty ? "" : "\n") + line
            }
        }
        if !text.isEmpty { pages.append(PageText(number: cur, text: text)) }
        return pages
    }

    static func classify(_ error: Error) -> ChunkFailure {
        if #available(iOS 27.0, *), let e = error as? LanguageModelError {
            switch e {
            case .contextSizeExceeded: return .overflow
            case .guardrailViolation, .refusal: return .refused
            case .unsupportedLanguageOrLocale: return .language
            default: return .other
            }
        }
        if let e = error as? LanguageModelSession.GenerationError {
            switch e {
            case .exceededContextWindowSize: return .overflow
            case .guardrailViolation, .refusal: return .refused
            case .unsupportedLanguageOrLocale: return .language
            default: return .other
            }
        }
        return .other
    }
}

@available(iOS 26.0, *)
@Generable(description: "The questions of one part of a homework assignment, each answered")
struct GeneratedAssignment {
    @Guide(description: "One entry per question or problem, in the order they appear", .maximumCount(12))
    var questions: [GeneratedQuestion]
}

@available(iOS 26.0, *)
@Generable(description: "One question from an assignment, with its correct answer")
struct GeneratedQuestion {
    @Guide(description: "The question, complete and self-contained, without its answer choices")
    var question: String
    @Guide(description: "The correct answer, under 15 words. For multiple choice, the text of the correct choice, not its letter")
    var answer: String
    @Guide(description: "Multiple choice: the other choices' text, without letters. Otherwise up to 3 plausible wrong answers", .maximumCount(3))
    var wrong: [String]
    @Guide(description: "How you get the answer: for a calculated answer the working as <ol><li>…</li></ol> (formula, numbers plugged in, result); else one sentence on why, or empty")
    var extra: String
    @Guide(description: "The number in the [Page n] marker above the question")
    var page: Int
    @Guide(description: "The n of the [Figure n] (diagram, graph, map or picture) the question needs, else 0")
    var figure: Int
    @Guide(description: "true when you are not sure the answer is right")
    var unsure: Bool
}

/// Homework, worksheets and quizzes: a card per question, answered by the on-device model
/// (or with the answer the student wrote, when it is right).
/// The working for a calculated answer, asked for on its own when a card came without it (or
/// with working that doesn't add up): a small request the on-device model gets right far more
/// often than inside a whole deck.
@available(iOS 26.0, *)
@Generable(description: "How a calculated answer is worked out")
struct GeneratedWorking {
    @Guide(description: "2 to 4 short steps: the formula, then the numbers put in with the arithmetic written out, then the result with its unit", .maximumCount(4))
    var steps: [String]
}

@available(iOS 26.0, *)
enum Working {
    /// At most this many extra requests per part of the document.
    static let maxPerChunk = 12

    static func needs(_ c: DraftCard) -> Bool {
        c.type == .basic && (WorkingCheck.problem(back: c.back, extra: c.extra) != nil
            || WorkingCheck.missingWorking(front: c.front, back: c.back, extra: c.extra))
    }

    /// Cards whose calculated answer has no working get it; working that doesn't end at the
    /// answer is not used. What still fails is tagged "check-answer" (flagWorking).
    static func fill(_ cards: [DraftCard], model: SystemLanguageModel) async -> [DraftCard] {
        var out = cards
        var asked = 0
        for i in out.indices where needs(out[i]) && asked < maxPerChunk {
            if Task.isCancelled { break }
            asked += 1
            let c = out[i]
            let session = LanguageModelSession(model: model, instructions: "You show how a calculated answer is worked out, step by step. Do the arithmetic carefully and check it: the last step must equal the given answer.")
            let prompt = "Question: \(c.front)\nAnswer: \(c.back)\nShow how to work out this answer."
            guard let r = try? await session.respond(to: prompt, generating: GeneratedWorking.self,
                                                     options: GenerationOptions(temperature: 0.1, maximumResponseTokens: 400)) else { continue }
            let steps = r.content.steps.map { $0.trimmingCharacters(in: .whitespacesAndNewlines) }.filter { !$0.isEmpty }
            guard steps.count >= 2 else { continue }
            var next = c
            next.extra = "<ol>" + steps.map { "<li>\(escape($0))</li>" }.joined() + "</ol>"
            if !needs(next) { out[i] = next }
        }
        return out.map(flagWorking)
    }

    private static func escape(_ s: String) -> String {
        s.replacingOccurrences(of: "&", with: "&amp;").replacingOccurrences(of: "<", with: "&lt;").replacingOccurrences(of: ">", with: "&gt;")
    }
}

@available(iOS 26.0, *)
enum AssignmentCards {
    static let rules = """
    You turn a homework assignment, worksheet or quiz into flashcards that help a student learn what it tests. The text was read from a photo, so it may have small reading mistakes: fix them.

    RULES
    1. One card per question or problem. Skip instructions, names, dates, point values and headings.
    2. "question": the question as a student should study it, complete and self-contained. If it depends on a passage, table or diagram, include the needed facts in the question. Leave the answer choices out.
    3. "answer": the correct answer, short. If an answer is written on the page and it is right, use it; otherwise work it out carefully yourself. For multiple choice, write the correct choice's text, not its letter.
    4. "wrong": for multiple choice, the other choices' text from the page. Otherwise up to 3 plausible wrong answers a student might give, each about as long as the answer. Never the correct answer.
    5. "extra": how you get the answer. For a calculated answer, the working as <ol><li>…</li></ol> of 2–5 short steps: the formula, the numbers plugged in with the arithmetic written out, the result with its unit; the last step must equal "answer". Otherwise one sentence on why.
    6. Check every computed answer by doing the calculation again. Set "unsure" to true when you are not certain.
    7. Formatting: HTML, not markdown. Write ALL math in LaTeX \\( … \\).
    8. "page": copy the number from the [Page n] marker above the question.
    Write in the same language as the assignment.
    """

    /// Only when the pages have pictures.
    static let figureRule = """
    9. [Figure n: words] marks a diagram, graph, map or picture, with the words written in it. When a question needs it ("use the graph", "the diagram below", "label A"), set "figure" to n and keep the question's words about it. Otherwise "figure" = 0. Never write "[Figure n]" in a card.
    """

    static func make(_ pages: [PageText], title: String, options: MakeOptions, total: Int, figures: [PageFigure] = [],
                     progress: @escaping @Sendable (MakeProgress) async -> Void) async throws -> [DraftCard] {
        let model = SystemLanguageModel.default
        let rules = figures.isEmpty ? Self.rules : Self.rules + figureRule
        let size = await ModelCards.chunkChars(model: model, instructions: rules)
        let chunks = Chunker.chunks(pages, maxChars: size)
        let first = options.pages.lowerBound
        var cards: [DraftCard] = []
        var languageFailures = 0
        var answered = 0
        await progress(MakeProgress(page: 1, pageCount: total, cards: 0))
        for chunk in chunks {
            try Task.checkCancellation()
            await progress(MakeProgress(page: chunk.pages.lowerBound - first + 1, pageCount: total, cards: cards.count))
            do {
                cards += try await generate(chunk, model: model, rules: rules, figures: figures)
                answered += 1
            } catch is CancellationError {
                throw CancellationError()
            } catch let e as ModelCards.ChunkFailure {
                if e == .language { languageFailures += 1 }
            }
            await progress(MakeProgress(page: chunk.pages.upperBound - first + 1, pageCount: total, cards: cards.count))
        }
        cards = CardDedup.unique(cards)
        if cards.isEmpty {
            if languageFailures > 0 { throw MakeError.language }
            // The model found nothing: the numbered-question reader may still.
            let offline = AssignmentText.cards(pages.map { PageText(number: $0.number, text: Figures.strip($0.text)) })
                .map { CardMaker.attachFigure($0, number: 0, figures: figures, front: true) }
            if !offline.isEmpty { return offline }
            throw answered == 0 ? MakeError.modelFailed : MakeError.noQuestions
        }
        return cards
    }

    static func generate(_ chunk: TextChunk, model: SystemLanguageModel, rules: String = Self.rules, figures: [PageFigure] = []) async throws -> [DraftCard] {
        let session = LanguageModelSession(model: model, instructions: rules)
        let prompt = """
        Make one flashcard for each question in this part of the assignment, with the correct answer.

        \(chunk.text)
        """
        do {
            let response = try await session.respond(to: prompt, generating: GeneratedAssignment.self,
                                                     options: GenerationOptions(temperature: 0.2, maximumResponseTokens: 1700))
            let cards: [DraftCard] = response.content.questions.compactMap { g in
                let page = chunk.pages.contains(g.page) ? g.page : chunk.pages.lowerBound
                let raw = DraftCard(type: .basic, front: g.question.trimmingCharacters(in: .whitespacesAndNewlines), back: g.answer,
                                    extra: g.extra, page: page, tags: g.unsure ? [AssignmentCards.checkTag] : [])
                // Cleanup drops cards that mention "the passage"; on a worksheet those are real questions.
                guard var c = CardCleanup.tidy(raw) ?? (raw.front.isEmpty ? nil : raw) else { return nil }
                c.wrong = g.wrong.map { Figures.unmark($0.trimmingCharacters(in: .whitespacesAndNewlines)) }.filter { !$0.isEmpty }
                return CardMaker.attachFigure(c, number: g.figure, figures: figures, front: true)
            }
            return await Working.fill(cards, model: model)
        } catch {
            if Task.isCancelled { throw CancellationError() }
            throw ModelCards.classify(error)
        }
    }

    static let checkTag = checkAnswerTag
}

/// Wrong answers for quiz games, written by the on-device model for questions the deck has too
/// few for.
@available(iOS 26.0, *)
@Generable(description: "Wrong answers for multiple-choice questions")
struct GeneratedDistractors {
    @Guide(description: "One entry per question, by its number", .maximumCount(8))
    var items: [GeneratedDistractor]
}

@available(iOS 26.0, *)
@Generable(description: "Three wrong answers for one question")
struct GeneratedDistractor {
    @Guide(description: "The question's number from the list")
    var number: Int
    @Guide(description: "Three plausible but clearly wrong answers, each about as long as the correct one", .maximumCount(3))
    var wrong: [String]
}

@available(iOS 26.0, *)
enum DistractorMaker {
    static let rules = """
    You write wrong answers for multiple-choice quiz questions. Each wrong answer must be plausible to a student who hasn't studied, the same kind of thing as the correct answer (a number for a number, a name for a name), about as long, and definitely wrong. Never repeat the correct answer or write "all of the above" or "none of the above". Plain text, no markdown, at most 75 characters each.
    """

    /// Wrong answers for these items, by item id. Items the model skips are left out.
    static func make(_ items: [QuizItem], progress: @escaping @Sendable (Int, Int) async -> Void) async throws -> [String: [String]] {
        let model = SystemLanguageModel.default
        var out: [String: [String]] = [:]
        let batches = stride(from: 0, to: items.count, by: 6).map { Array(items[$0..<min($0 + 6, items.count)]) }
        for (b, batch) in batches.enumerated() {
            try Task.checkCancellation()
            await progress(b, batches.count)
            let list = batch.enumerated().map { "\($0.offset + 1). Q: \($0.element.question)\n   Correct: \($0.element.correct)" }.joined(separator: "\n")
            let session = LanguageModelSession(model: model, instructions: rules)
            do {
                let r = try await session.respond(to: "Write three wrong answers for each question.\n\n" + list, generating: GeneratedDistractors.self,
                                                  options: GenerationOptions(temperature: 0.5, maximumResponseTokens: 900))
                for g in r.content.items where (1...batch.count).contains(g.number) {
                    out[batch[g.number - 1].id] = g.wrong
                }
            } catch {
                if Task.isCancelled { throw CancellationError() }
                makerLog.error("distractors: \(String(describing: error), privacy: .public)")
            }
        }
        await progress(batches.count, batches.count)
        return out
    }
}
#endif
