import Foundation
import JavaScriptCore
import os
import CueDeckCore
#if canImport(FoundationModels)
import FoundationModels
#endif

let lessonLog = Logger(subsystem: "io.github.dynnx.cuedeck", category: "lessons")

/// Where a lesson comes from: the cache, Apple Intelligence (with the same system prompt as
/// Chrome), or the card alone when the model can't be used or fails.
enum LessonMaker {
    /// Developer switch: `-CueDeckLessonOffline YES` plays the offline lesson as if Apple
    /// Intelligence were off (to check the fallback on a device that has it).
    static var forceOffline: Bool { UserDefaults.standard.bool(forKey: "CueDeckLessonOffline") }

    /// The on-device model can write lessons, problems and tutor answers here.
    static var modelReady: Bool { !forceOffline && ModelStatus.current == .available }

    struct Made {
        var lesson: Lesson
        /// Why this is the simple lesson from the card, when it is.
        var note: String?
    }

    /// The card's lesson: the cached one, else a new one from the model, else the offline one.
    /// `fresh` skips the cache (Make a new lesson).
    @MainActor
    static func lesson(for card: Card, deck: String, pool: [String], fresh: Bool = false) async -> Made {
        if !fresh, let l = LessonStore.shared.lesson(for: card) { return Made(lesson: l) }
        let offline = Lessons.offline(card, pool: pool, deck: deck)
        if forceOffline { return Made(lesson: offline, note: "A simple lesson made from the card.") }
        guard modelReady else {
            return Made(lesson: offline, note: (ModelStatus.current.message ?? "Apple Intelligence isn't available.") + " This is a simple lesson made from the card.")
        }
        #if canImport(FoundationModels)
        if #available(iOS 26.0, *) {
            asked += 1
            defer { asked -= 1 }
            // Someone is waiting: a lesson being made ahead for another card stops (it's made again later).
            for (k, t) in aheadTasks where k != Lessons.key(card) { t.cancel() }
            if let l = await shared(card, deck: deck, ahead: false), !Task.isCancelled {
                return Made(lesson: l)
            }
            return Made(lesson: offline, note: "Apple Intelligence couldn't write a lesson for this card, so here's a simple one made from the card.")
        }
        #endif
        return Made(lesson: offline, note: "A simple lesson made from the card.")
    }

    // MARK: one lesson made once, whoever asks first

    /// Lessons someone is waiting for. Making ahead waits while this is above 0.
    @MainActor static var asked = 0
    /// Why the model's last lesson failed (for the developer self-test).
    nonisolated(unsafe) static var lastError = ""
    @MainActor private static var inflight: [String: Task<Lesson?, Never>] = [:]
    @MainActor static var aheadTasks: [String: Task<Lesson?, Never>] = [:]

    /// The model's lesson for the card, saved; a lesson already being made is shared, not made twice.
    @available(iOS 26.0, *)
    @MainActor
    static func shared(_ card: Card, deck: String, ahead: Bool) async -> Lesson? {
        #if canImport(FoundationModels)
        let key = Lessons.key(card)
        if let t = inflight[key] { return await t.value }
        let t = Task { @MainActor () -> Lesson? in
            let l = await ModelLessons.make(card, deck: deck)
            if let l, !Task.isCancelled { LessonStore.shared.save(l, for: card) }
            inflight[key] = nil
            aheadTasks[key] = nil
            return Task.isCancelled ? nil : l
        }
        inflight[key] = t
        if ahead { aheadTasks[key] = t }
        return await t.value
        #else
        return nil
        #endif
    }

    /// "Try one like it": a new problem with worked steps, checked; nil when the model can't.
    static func problem(_ lesson: Lesson, card: Card, avoid: [String]) async -> LessonProblem? {
        guard modelReady else { return nil }
        #if canImport(FoundationModels)
        if #available(iOS 26.0, *) { return await ModelLessons.problem(lesson, card: card, avoid: avoid) }
        #endif
        return nil
    }

    /// The tutor's answer to a question about the lesson; nil when the model can't.
    @MainActor
    static func tutor(_ lesson: Lesson, card: Card, history: [Lessons.ChatLine], question: String, deckCards: [Card] = []) async -> String? {
        guard modelReady else { return nil }
        asked += 1
        defer { asked -= 1 }
        aheadTasks.values.forEach { $0.cancel() } // a question goes before lessons made ahead
        let others = Lessons.related(to: question, in: deckCards.filter { $0.id != card.id }, limit: 12)
        let user = Lessons.tutorUser(lesson, card, history: history, question: question, related: others)
        #if canImport(FoundationModels)
        if #available(iOS 26.0, *) { return await ModelLessons.ask(Lessons.tutorSystem, user) }
        #endif
        return nil
    }

    /// The tutor's answer to a question about a whole deck; nil when the model can't.
    @MainActor
    static func deckTutor(deck: String, cards: [Card], history: [Lessons.ChatLine], question: String) async -> String? {
        guard modelReady else { return nil }
        asked += 1
        defer { asked -= 1 }
        aheadTasks.values.forEach { $0.cancel() }
        #if canImport(FoundationModels)
        if #available(iOS 26.0, *) {
            return await ModelLessons.ask(Lessons.deckTutorSystem, Lessons.deckTutorUser(deck: deck, cards: cards, history: history, question: question))
        }
        #endif
        return nil
    }
}

#if canImport(FoundationModels)

// The lesson schema (LESSON_SCHEMA in lesson.js) as guided generation: every field present,
// in the same order, so the model fills them the way the system prompt describes.

@available(iOS 26.0, *)
@Generable(description: "A short animated lesson about one flashcard")
struct GeneratedLesson {
    @Guide(description: "The lesson's title, short")
    var title: String
    @Guide(description: "4 to 8 scenes, in order", .maximumCount(8))
    var scenes: [GeneratedScene]

    var json: [String: Any] { ["title": title, "scenes": scenes.map(\.json)] }
}

@available(iOS 26.0, *)
@Generable(description: "One scene of the lesson")
struct GeneratedScene {
    @Guide(description: "What the scene does", .anyOf(["hook", "explain", "steps", "example", "visual", "mistake", "check", "recap"]))
    var kind: String
    @Guide(description: "A short on-screen heading, 2 to 6 words")
    var title: String
    @Guide(description: "The narration, spoken aloud: 1 to 3 short sentences, math in words")
    var say: String
    @Guide(description: "The few words or the formula on screen, math in LaTeX inside \\( \\)")
    var show: String
    @Guide(description: "For steps and example scenes: one line of work per step; else empty", .maximumCount(8))
    var steps: [GeneratedStep]
    @Guide(description: "A diagram for a visual scene; kind none with empty fields otherwise")
    var visual: GeneratedVisual
    @Guide(description: "Check scene only: the question; else empty")
    var question: String
    @Guide(description: "Check scene only: 3 or 4 choices; else empty", .maximumCount(4))
    var choices: [String]
    @Guide(description: "Check scene only: exactly one of the choices; else empty")
    var answer: String
    @Guide(description: "Check scene only: why that is right, in one or two sentences; else empty")
    var why: String

    var json: [String: Any] {
        ["kind": kind, "title": title, "say": say, "show": show, "steps": steps.map(\.json), "visual": visual.json,
         "question": question, "choices": choices, "answer": answer, "why": why]
    }
}

@available(iOS 26.0, *)
@Generable(description: "One line of worked math or one step of a method")
struct GeneratedStep {
    @Guide(description: "The line on screen, LaTeX inside \\( \\) when it's math")
    var show: String
    @Guide(description: "What you do and why, spoken, math in words")
    var say: String

    var json: [String: Any] { ["show": show, "say": say] }
}

@available(iOS 26.0, *)
@Generable(description: "A diagram described as data")
struct GeneratedVisual {
    @Guide(description: "The kind of picture, or none", .anyOf(["none", "bar", "line", "plot", "flow", "cycle", "timeline", "tree", "venn", "parts"]))
    var kind: String
    @Guide(description: "A short caption, under 8 words")
    var title: String
    @Guide(description: "line: the x axis; venn: the first thing's name")
    var x: String
    @Guide(description: "bar and line: the measure; venn: the second thing's name")
    var y: String
    @Guide(description: "plot: the function in x, e.g. x^2 - 4")
    var expr: String
    @Guide(description: "plot: the x range, e.g. -3 to 3")
    var range: String
    @Guide(description: "The diagram's items", .maximumCount(12))
    var items: [GeneratedVisualItem]

    var json: [String: Any] {
        ["kind": kind, "title": title, "x": x, "y": y, "expr": expr, "range": range, "items": items.map(\.json)]
    }
}

@available(iOS 26.0, *)
@Generable(description: "One item of a diagram")
struct GeneratedVisualItem {
    var label: String
    var value: String
    var group: String

    var json: [String: Any] { ["label": label, "value": value, "group": group] }
}

@available(iOS 26.0, *)
@Generable(description: "A practice problem with its worked solution")
struct GeneratedProblem {
    @Guide(description: "The problem, math in LaTeX inside \\( \\)")
    var question: String
    @Guide(description: "The final answer, short")
    var answer: String
    @Guide(description: "The full worked solution, one line per step", .maximumCount(8))
    var steps: [GeneratedStep]

    var json: [String: Any] { ["question": question, "answer": answer, "steps": steps.map(\.json)] }
}

@available(iOS 26.0, *)
enum ModelLessons {
    static func make(_ card: Card, deck: String) async -> Lesson? {
        let model = SystemLanguageModel.default
        let t0 = Date()
        guard var lesson = await generate(Lessons.user(card, deck: deck, context: card.context), card: card, model: model) else { return nil }
        // Wrong worked math: ask once to fix it; keep the better of the two, and play it either way.
        let problems = Lessons.mathProblems(lesson)
        if !problems.isEmpty {
            lessonLog.info("lesson math: \(problems.count, privacy: .public) problems, asking to fix")
            if let fixed = await generate(Lessons.repairUser(lesson, problems), card: card, model: model),
               Lessons.mathProblems(fixed).count <= problems.count {
                lesson = fixed
            }
        }
        lessonLog.info("lesson: \(lesson.scenes.count, privacy: .public) scenes in \(Date().timeIntervalSince(t0), privacy: .public) s")
        return lesson
    }

    static func generate(_ prompt: String, card: Card, model: SystemLanguageModel) async -> Lesson? {
        let session = LanguageModelSession(model: model, instructions: Lessons.system)
        do {
            let r = try await session.respond(to: prompt, generating: GeneratedLesson.self,
                                              options: GenerationOptions(temperature: 0.5, maximumResponseTokens: 2200))
            let lesson = Lessons.normalize(r.content.json, card: card)
            if lesson == nil { lessonLog.error("lesson: the model's lesson was unusable"); LessonMaker.lastError = "unusable lesson" }
            return lesson
        } catch {
            lessonLog.error("lesson: \(String(describing: error), privacy: .public)")
            LessonMaker.lastError = String(describing: error)
            return nil
        }
    }

    static func problem(_ lesson: Lesson, card: Card, avoid: [String]) async -> LessonProblem? {
        let model = SystemLanguageModel.default
        var best: LessonProblem?
        // A problem whose worked math doesn't hold gets one more try.
        for _ in 0..<2 {
            let session = LanguageModelSession(model: model, instructions: Lessons.problemSystem)
            do {
                let r = try await session.respond(to: Lessons.problemUser(lesson, card, avoid: avoid), generating: GeneratedProblem.self,
                                                  options: GenerationOptions(temperature: 0.7, maximumResponseTokens: 1000))
                guard let p = Lessons.normalizeProblem(r.content.json) else { continue }
                if best == nil || p.problems.count < best!.problems.count { best = p }
                if p.problems.isEmpty { break }
            } catch {
                lessonLog.error("problem: \(String(describing: error), privacy: .public)")
            }
        }
        return best
    }

    static func ask(_ system: String, _ user: String) async -> String? {
        let session = LanguageModelSession(model: SystemLanguageModel.default, instructions: system)
        do {
            let r = try await session.respond(to: user, options: GenerationOptions(temperature: 0.4, maximumResponseTokens: 350))
            let t = Lessons.tutorText(r.content)
            return t.isEmpty ? nil : t
        } catch {
            lessonLog.error("tutor: \(String(describing: error), privacy: .public)")
            return nil
        }
    }
}

#endif

/// Diagrams for "visual" scenes, drawn by extension/lib/visuals.js itself (renderVisual), from the
/// copy of the extension the app carries for Safari, so a lesson's diagram looks the same as on
/// a card in Chrome. JavaScriptCore runs it once; the result is SVG with no script.
final class VisualRenderer: @unchecked Sendable {
    static let shared = VisualRenderer()

    private let lock = NSLock()
    private var context: JSContext?
    private var fn: JSValue?
    private var tried = false
    private var cache: [String: String] = [:]

    /// The SVG figure for a visual, "" when it can't be drawn (the stage then shows it as text).
    func svg(_ v: LessonVisual) -> String {
        lock.lock(); defer { lock.unlock() }
        let json = v.json
        if let hit = cache[json] { return hit }
        if !tried { tried = true; setUp() }
        guard let fn, let r = fn.call(withArguments: [json]), r.isString else { return "" }
        let out = r.toString() ?? ""
        context?.exception = nil
        cache[json] = out
        return out
    }

    private func setUp() {
        guard let appex = Bundle.main.builtInPlugInsURL?.appendingPathComponent("CueDeckExtension.appex"),
              let src = try? String(contentsOf: appex.appendingPathComponent("lib/visuals.js"), encoding: .utf8),
              let ctx = JSContext() else {
            lessonLog.error("visuals.js isn't in the app")
            return
        }
        // An ES module as a classic script: its one import (escapeHtml) is defined here.
        let script = src.replacingOccurrences(of: #"(?m)^import[^;]*;"#, with: "", options: .regularExpression)
            .replacingOccurrences(of: #"(?m)^export "#, with: "", options: .regularExpression)
        ctx.evaluateScript("""
        function escapeHtml(s) { return String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;'); }
        """)
        ctx.evaluateScript(script)
        ctx.evaluateScript("function __cueVisual(j) { try { return renderVisual(JSON.parse(j)) || ''; } catch (e) { return ''; } }")
        if let e = ctx.exception {
            lessonLog.error("visuals.js: \(e.toString() ?? "", privacy: .public)")
            return
        }
        context = ctx
        fn = ctx.objectForKeyedSubscript("__cueVisual")
    }
}


/// Makes the lessons for a deck's next cards in the background while the deck is open, so
/// "Teach me" opens at once: cards you keep missing and cards due soonest, then new ones.
/// Apple Intelligence runs on the iPhone, so this costs nothing. Settings can turn it off.
@MainActor
enum LessonAhead {
    static let key = "lessonsAhead"
    static let perVisit = 8
    static var on: Bool { UserDefaults.standard.object(forKey: key) as? Bool ?? true }
    private static var run = 0

    static func start(_ deck: Deck, reviews: (StudyCard) -> Review?) {
        guard on, LessonMaker.modelReady else { return }
        run += 1
        let me = run
        var best: [String: (Double, Card)] = [:]
        for (i, sc) in deck.studyCards.enumerated() {
            let score: Double
            if let r = reviews(sc), r.state != .new { score = Double(-r.lapses) * 1e13 + r.due } else { score = 1e14 + Double(i) }
            if best[sc.card.id].map({ score < $0.0 }) ?? true { best[sc.card.id] = (score, sc.card) }
        }
        let cards = best.values.sorted { $0.0 < $1.0 }.map(\.1).filter { !LessonStore.shared.has($0) }.prefix(perVisit)
        guard !cards.isEmpty else { return }
        Task { @MainActor in
            #if canImport(FoundationModels)
            guard #available(iOS 26.0, *) else { return }
            var made = 0, failedInARow = 0
            for card in cards {
                var tries = 0
                while tries < 3 {
                    while LessonMaker.asked > 0 && me == run { try? await Task.sleep(for: .milliseconds(800)) }
                    guard me == run else { return }
                    if LessonStore.shared.has(card) { break }
                    if await LessonMaker.shared(card, deck: deck.displayName, ahead: true) != nil { made += 1; failedInARow = 0; break }
                    // Stopped for a lesson someone asked for: try again after it.
                    if LessonMaker.asked > 0 { tries += 1; continue }
                    // This card failed: skip it. Three in a row means the model can't now.
                    failedInARow += 1
                    if failedInARow >= 3 { lessonLog.info("ahead: stopped after \(made, privacy: .public)"); return }
                    break
                }
            }
            lessonLog.info("ahead: made \(made, privacy: .public) lessons for a deck")
            #endif
        }
    }

    static func stop() { run += 1 }
}
