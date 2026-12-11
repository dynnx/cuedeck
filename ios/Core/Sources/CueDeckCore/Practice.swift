import Foundation

// Practice modes: Flashcards, Learn, Write, Test, Match and Sprint. A Swift port of the extension's
// lib/practice.js, rule for rule (docs/PRACTICE.md). They quiz you on a deck the way Quizlet's modes
// do and never touch the FSRS schedule: a practice answer is not a review. Pure: no UIKit.
//
// An item is one study card: a basic card, each side of a two-way card, each gap of a cloze card.
// Text here is plain (QuizItems.plain); the screens draw the card's own HTML for display.

/// A random number in [0, 1), like JavaScript's Math.random.
public typealias PracticeRandom = () -> Double

public enum Practice {
    public static let systemRandom: PracticeRandom = { Double.random(in: 0..<1) }

    // MARK: Random

    /// FNV-1a over UTF-16 code units, 32 bits: lib/util.js `hash` (which prints it in base 36).
    public static func hash32(_ s: String) -> UInt32 {
        var h: UInt32 = 0x811c9dc5
        for u in s.utf16 { h = (h ^ UInt32(u)) &* 0x01000193 }
        return h
    }

    /// A small seeded generator (mulberry32), the same numbers as practice.js `rng(seed)`.
    public static func rng(_ seed: UInt64) -> PracticeRandom {
        var a = UInt32(truncatingIfNeeded: seed)
        return {
            a = a &+ 0x6d2b79f5
            var t = a
            t = (t ^ (t >> 15)) &* (t | 1)
            t ^= t &+ ((t ^ (t >> 7)) &* (t | 61))
            return Double(t ^ (t >> 14)) / 4294967296
        }
    }

    /// A string seed, as practice.js does with `rng("…")`.
    public static func rng(_ seed: String) -> PracticeRandom { rng(UInt64(hash32(seed))) }

    /// A shuffled copy (Fisher–Yates).
    public static func shuffle<T>(_ list: [T], _ rand: PracticeRandom = systemRandom) -> [T] {
        var a = list
        guard a.count > 1 else { return a }
        for i in stride(from: a.count - 1, to: 0, by: -1) {
            let j = Int((rand() * Double(i + 1)).rounded(.down))
            a.swapAt(i, min(j, i))
        }
        return a
    }

    // MARK: Items

    /// Study cards → practice items. A cloze prompt shows its gap as "___". Items with an empty
    /// side are left out.
    public static func items(_ studyCards: [StudyCard]) -> [PracticeItem] {
        var out: [PracticeItem] = []
        for sc in studyCards {
            let c = sc.card
            var prompt: String
            var answer: String
            var cloze = false
            if c.type == .cloze || c.front.range(of: #"\{\{c\d+::"#, options: .regularExpression) != nil {
                let n = sc.ord + 1
                var parts: [String] = []
                let ns = c.front as NSString
                var q = ""
                var last = 0
                for m in Cloze.re.matches(in: c.front, range: NSRange(location: 0, length: ns.length)) {
                    q += ns.substring(with: NSRange(location: last, length: m.range.location - last))
                    let k = Int(ns.substring(with: m.range(at: 1))) ?? 0
                    let body = ns.substring(with: m.range(at: 2))
                    if k == n { parts.append(body); q += " QZGAPQZ " } else { q += body }
                    last = m.range.location + m.range.length
                }
                q += ns.substring(from: last)
                prompt = QuizItems.plain(q)
                    .replacingOccurrences(of: #"\s*QZGAPQZ\s*"#, with: " ___ ", options: .regularExpression)
                    .replacingOccurrences(of: #"\s+"#, with: " ", options: .regularExpression)
                    .replacingOccurrences(of: #"___ ([.,;:!?])"#, with: "___$1", options: .regularExpression)
                    .trimmingCharacters(in: .whitespaces)
                var seen: [String] = []
                for p in parts.map(QuizItems.plain) where !seen.contains(p) { seen.append(p) }
                answer = seen.joined(separator: ", ")
                cloze = true
            } else {
                let rev = c.type == .reversed && sc.ord == 1
                prompt = QuizItems.plain(rev ? c.back : c.front)
                answer = QuizItems.plain(rev ? c.front : c.back)
            }
            if prompt.isEmpty || answer.isEmpty { continue }
            // A card's own wrong answers only fit the card's first direction.
            let wrong = sc.ord == 0
                ? c.wrong.map(QuizItems.plain).filter { !$0.isEmpty && !QuizItems.same($0, answer) }
                : []
            out.append(PracticeItem(id: sc.id, cardId: c.id, ord: sc.ord, deckId: sc.deckId, prompt: prompt, answer: answer,
                                    kind: QuizItems.kind(answer), cloze: cloze, wrong: wrong, flipped: false, studyCard: sc))
        }
        return out
    }

    /// The item asked the other way round: prompt and answer swapped. Cloze items stay as they are.
    public static func flipped(_ item: PracticeItem) -> PracticeItem {
        if item.cloze { return item }
        var f = item
        f.prompt = item.answer
        f.answer = item.prompt
        f.kind = QuizItems.kind(item.prompt)
        f.wrong = []
        f.flipped = true
        return f
    }

    /// Which way to ask: see the prompt and give the answer, the other way, or either.
    public static func oriented(_ item: PracticeItem, _ direction: PracticeDirection = .answer,
                                _ rand: PracticeRandom = systemRandom) -> PracticeItem {
        switch direction {
        case .answer: return item
        case .prompt: return flipped(item)
        case .both: return rand() < 0.5 ? item : flipped(item)
        }
    }

    // MARK: Multiple choice

    static func pool(_ items: [PracticeItem], prompts: Bool) -> [QuizItems.PoolAnswer] {
        var seen = Set<String>()
        var out: [QuizItems.PoolAnswer] = []
        for it in items {
            let text = prompts ? it.prompt : it.answer
            guard !text.isEmpty, seen.insert(text.lowercased()).inserted else { continue }
            out.append(QuizItems.PoolAnswer(id: it.id, text: text, kind: QuizItems.kind(text)))
        }
        return out
    }

    /// Wrong answers for an item: its card's own first, then look-alike answers from the deck and
    /// near-miss numbers (QuizItems.localWrong), then any other answer in the deck. Up to `n`.
    public static func wrongAnswers(_ item: PracticeItem, _ items: [PracticeItem], n: Int = 3,
                                    rand: PracticeRandom = systemRandom) -> [String] {
        var out: [String] = []
        func push(_ w: String) {
            if !w.isEmpty, out.count < n, !QuizItems.same(w, item.answer), !out.contains(where: { QuizItems.same($0, w) }) { out.append(w) }
        }
        for w in item.wrong { push(w) }
        let pool = pool(items, prompts: item.flipped)
        if out.count < n {
            let q = QuizItem(id: item.id, question: item.prompt, correct: item.answer, kind: item.kind)
            for w in QuizItems.localWrong(for: q, pool: pool, max: nil, exclude: out) { push(w) }
        }
        // A small deck, or answers of another sort: any other answer, so there are still options.
        if out.count < n && item.kind != .bool { for p in shuffle(pool, rand) { push(p.text) } }
        return out
    }

    /// Options for a multiple-choice question (2–4), and the right one's index.
    public static func choices(_ item: PracticeItem, _ items: [PracticeItem], n: Int = 4,
                               rand: PracticeRandom = systemRandom) -> (options: [String], correct: Int) {
        let wrong = wrongAnswers(item, items, n: n - 1, rand: rand)
        let options = shuffle([item.answer] + wrong, rand)
        return (options, options.firstIndex(of: item.answer) ?? 0)
    }

    /// A true/false statement: the prompt with its own answer or a wrong one. Half are true when
    /// wrong answers exist.
    public static func trueFalse(_ item: PracticeItem, _ items: [PracticeItem],
                                 rand: PracticeRandom = systemRandom) -> (shown: String, truth: Bool) {
        let wrong = wrongAnswers(item, items, n: 1, rand: rand)
        if wrong.isEmpty || rand() < 0.5 { return (item.answer, true) }
        return (wrong[0], false)
    }

    // MARK: Written answers

    /// Edit distance (Levenshtein) over UTF-16 code units, stopping early past `max`.
    public static func distance(_ a: String, _ b: String, max: Int = Int.max / 2) -> Int {
        if a == b { return 0 }
        let x = Array(a.utf16), y = Array(b.utf16)
        if abs(x.count - y.count) > max { return max + 1 }
        var prev = Array(0...y.count)
        for i in stride(from: 1, through: x.count, by: 1) {
            var cur = [i] + Array(repeating: 0, count: y.count)
            var best = i
            for j in stride(from: 1, through: y.count, by: 1) {
                cur[j] = Swift.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (x[i - 1] == y[j - 1] ? 0 : 1))
                if cur[j] < best { best = cur[j] }
            }
            if best > max { return max + 1 }
            prev = cur
        }
        return prev[y.count]
    }

    /// Loose form for comparing typed answers: no case, accents, articles (and "to"), punctuation.
    static func fold(_ s: String) -> String {
        s.decomposedStringWithCanonicalMapping
            .replacingOccurrences(of: "[\\u0300-\\u036f]", with: "", options: .regularExpression)
            .lowercased()
            .replacingOccurrences(of: "−", with: "-")
            .replacingOccurrences(of: #"\b(the|a|an|to)\b"#, with: " ", options: .regularExpression)
            .replacingOccurrences(of: #"[^\p{L}\p{N}+\-=/^²³√π.]"#, with: " ", options: .regularExpression)
            .replacingOccurrences(of: #"\s+"#, with: " ", options: .regularExpression)
            .replacingOccurrences(of: #"\.$"#, with: "", options: .regularExpression)
            .trimmingCharacters(in: .whitespaces)
    }

    /// Answers that count: the whole answer, without asides in parentheses, and each of "x; y",
    /// "x / y", "x or y" (only in answers of 8 words or fewer).
    public static func acceptable(_ answer: String) -> [String] {
        let a = answer.trimmingCharacters(in: .whitespacesAndNewlines)
        var out = [a]
        func add(_ s: String) { if !out.contains(s) { out.append(s) } }
        let bare = a.replacingOccurrences(of: #"\s*\([^()]*\)\s*"#, with: " ", options: .regularExpression)
            .replacingOccurrences(of: #"\s+"#, with: " ", options: .regularExpression)
            .trimmingCharacters(in: .whitespaces)
        if !bare.isEmpty { add(bare) }
        if bare.split(whereSeparator: \.isWhitespace).count <= 8 {
            let marked = bare.replacingOccurrences(of: #"\s*;\s*|\s+/\s+|\s+or\s+"#, with: "\u{1}",
                                                   options: [.regularExpression, .caseInsensitive])
            for part in marked.components(separatedBy: "\u{1}") {
                let p = part.trimmingCharacters(in: .whitespacesAndNewlines)
                if !p.isEmpty { add(p) }
            }
        }
        return out
    }

    /// Answers longer than this are checked by the person, not by the app.
    public static let writeMax = 60
    public static func writable(_ answer: String) -> Bool { answer.utf16.count <= writeMax }

    /// Grade a typed answer: correct (loosely the same), almost (a small typo in a word answer;
    /// counts as right), wrong, or check (too long to grade: the person says).
    public static func grade(_ input: String, _ answer: String) -> PracticeGrade {
        let typed = input.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !typed.isEmpty else { return PracticeGrade(result: .wrong, matched: nil) }
        let options = acceptable(answer)
        for o in options where QuizItems.same(typed, o) || fold(typed) == fold(o) {
            return PracticeGrade(result: .correct, matched: o)
        }
        if !writable(answer) { return PracticeGrade(result: .check, matched: nil) }
        let kind = QuizItems.kind(answer)
        if kind == .term || kind == .text {
            let t = fold(typed)
            for o in options {
                let f = fold(o)
                let len = f.utf16.count
                if len < 4 { continue }
                let allowed = len <= 7 ? 1 : len <= 14 ? 2 : 3
                if distance(t, f, max: allowed) <= allowed { return PracticeGrade(result: .almost, matched: o) }
            }
        }
        return PracticeGrade(result: .wrong, matched: nil)
    }

    // MARK: Learn

    /// Mastery: 0 not seen yet or missed, 1 familiar (right once), 2 mastered (right again, written
    /// or recalled).
    public static let mastered = 2
    public static let round = 7

    // MARK: Test

    /// Builds a practice test: kinds shared out evenly in the order true/false, multiple choice,
    /// written, matching; matching in groups of up to 5. The same seed makes the same test.
    public static func buildTest(_ items: [PracticeItem], count: Int = 20, kinds: [TestKind] = TestKind.allCases,
                                 direction: PracticeDirection = .answer, seed: UInt64 = UInt64(Date().timeIntervalSince1970 * 1000)) -> PracticeTest {
        let rand = rng(seed)
        let use = TestKind.allCases.filter { kinds.contains($0) }
        if use.isEmpty || items.isEmpty { return PracticeTest(questions: [], seed: seed) }
        let picked = shuffle(items, rand).prefix(Swift.max(1, Swift.min(count, items.count))).map { oriented($0, direction, rand) }
        var per: [TestKind: Int] = [:]
        var left = picked.count
        for (i, t) in use.enumerated() { per[t] = left / (use.count - i); left -= per[t]! }
        // Matching needs at least 2 items; give its share to another kind when it can't.
        if per[.match] == 1, let other = use.first(where: { $0 != .match }) { per[.match] = 0; per[other, default: 0] += 1 }
        var questions: [TestQuestion] = []
        var k = 0
        for t in use {
            let n = per[t] ?? 0
            let group = Array(picked[k..<Swift.min(picked.count, k + n)])
            k += n
            if group.isEmpty { continue }
            if t == .match {
                for i in stride(from: 0, to: group.count, by: 5) {
                    let g = Array(group[i..<Swift.min(group.count, i + 5)])
                    // A lone leftover is asked as a written question instead.
                    if g.count == 1 && (!questions.isEmpty || group.count > 1) {
                        questions.append(TestQuestion(kind: .written, items: g)); continue
                    }
                    var q = TestQuestion(kind: .match, items: g)
                    q.answers = shuffle(g.map(\.answer), rand)
                    questions.append(q)
                }
            } else {
                for it in group {
                    var q = TestQuestion(kind: t, items: [it])
                    if t == .mc { (q.options, q.correct) = choices(it, items, rand: rand) }
                    else if t == .tf { (q.shown, q.truth) = trueFalse(it, items, rand: rand) }
                    questions.append(q)
                }
            }
        }
        for i in questions.indices { questions[i].n = i + 1 }
        return PracticeTest(questions: questions, seed: seed)
    }

    /// Grades a test. `responses[i]` answers `questions[i]` (nil: not answered). `overrides`: written
    /// questions the person marked "I was right" in the review; they count as right.
    public static func gradeTest(_ test: PracticeTest, _ responses: [TestResponse?], overrides: Set<Int> = []) -> TestGrade {
        var score = 0, total = 0
        var results: [TestResult] = []
        for (i, q) in test.questions.enumerated() {
            let r = i < responses.count ? responses[i] : nil
            if q.kind == .match {
                var chosen: [String?] = []
                if case .match(let list)? = r { chosen = list }
                let each = q.items.enumerated().map { j, it in j < chosen.count && chosen[j].map { QuizItems.same($0, it.answer) } == true }
                let got = each.filter { $0 }.count
                score += got; total += q.items.count
                results.append(TestResult(right: got, points: q.items.count, detail: nil, each: each))
                continue
            }
            total += 1
            var ok = false
            var detail: PracticeGrade?
            switch q.kind {
            case .mc: if case .choice(let c)? = r { ok = c == q.correct }
            case .tf: if case .truth(let b)? = r { ok = b == q.truth }
            default:
                var text = "", mine: Bool?
                if case .text(let t, let s)? = r { text = t; mine = s }
                let g = grade(text, q.item.answer)
                detail = g
                ok = g.result == .correct || g.result == .almost || (g.result == .check && mine == true) || overrides.contains(i)
            }
            if ok { score += 1 }
            results.append(TestResult(right: ok ? 1 : 0, points: 1, detail: detail, each: []))
        }
        let percent = total > 0 ? Int((Double(score) / Double(total) * 100).rounded()) : 0
        return TestGrade(score: score, total: total, percent: percent, results: results)
    }

    // MARK: Match

    public static let matchPairs = 6
    /// Milliseconds added for each wrong pair.
    public static let matchPenalty = 1000

    /// A Match board: up to `pairs` items as two tiles each, shuffled. Items whose answer or prompt
    /// is the same as another's are left out, so every pair is clear.
    public static func matchBoard(_ items: [PracticeItem], pairs: Int = matchPairs, rand: PracticeRandom = systemRandom) -> [MatchTile] {
        var chosen: [PracticeItem] = []
        for it in shuffle(items, rand) {
            if chosen.count >= pairs { break }
            // Each tile must have one partner: no two sides of one card, no answer that reads like another prompt.
            if chosen.contains(where: { c in c.cardId == it.cardId || [c.answer, c.prompt].contains(where: { QuizItems.same($0, it.answer) || QuizItems.same($0, it.prompt) }) }) { continue }
            chosen.append(it)
        }
        let tiles = chosen.flatMap { it in
            [MatchTile(id: it.id, side: .prompt, text: it.prompt), MatchTile(id: it.id, side: .answer, text: it.answer)]
        }
        return shuffle(tiles, rand)
    }

    /// Two tiles are a pair: the same item, one of each side.
    public static func isPair(_ a: MatchTile?, _ b: MatchTile?) -> Bool {
        guard let a, let b else { return false }
        return a.id == b.id && a.side != b.side
    }

    // MARK: Sprint

    public static let sprintMs = 60_000
    /// Time lost on a wrong answer.
    public static let sprintMissMs = 3000

    /// Points multiplier for a streak of right answers: ×1, then ×2 at 3, ×3 at 6, ×4 at 10.
    public static func multiplier(_ streak: Int) -> Int {
        streak >= 10 ? 4 : streak >= 6 ? 3 : streak >= 3 ? 2 : 1
    }

    /// Points for a right answer: 100 × multiplier, plus up to 50 for answering within 3 seconds.
    public static func sprintPoints(streak: Int, ms: Double) -> Int {
        let quick = Swift.max(0, Int((50 * (1 - Swift.min(ms, 3000) / 3000)).rounded()))
        return (100 + quick) * multiplier(streak)
    }

    // MARK: Best scores

    /// A best score kept: lower is better for Match (ms), higher for Sprint.
    public static func keepBest(_ prev: Int?, _ value: Int, lowerIsBetter: Bool) -> (best: Int, record: Bool, first: Bool) {
        guard let prev else { return (value, false, true) }
        if lowerIsBetter ? value < prev : value > prev { return (value, true, false) }
        return (prev, false, false)
    }
}

// MARK: - Types

public enum PracticeDirection: String, CaseIterable, Codable, Sendable, Identifiable {
    /// See the prompt, give the answer (default).
    case answer
    /// See the answer, give the prompt (cloze items stay as they are).
    case prompt
    /// Each question picks one at random.
    case both
    public var id: String { rawValue }
}

public struct PracticeItem: Identifiable, Hashable, Sendable {
    public let id: String
    public let cardId: String
    public let ord: Int
    public let deckId: String
    public var prompt: String
    public var answer: String
    public var kind: AnswerKind
    public let cloze: Bool
    public var wrong: [String]
    /// Asked the other way round (Answer with: prompt).
    public var flipped: Bool
    /// The study card, for showing the card's own HTML.
    public let studyCard: StudyCard

    /// The card to draw for this item: the study card, or for an item asked the other way round a
    /// basic card with its sides swapped (the answer side is the question).
    public var displayCard: StudyCard {
        guard flipped else { return studyCard }
        let c = studyCard.card
        let rev = c.type == .reversed && studyCard.ord == 1
        let card = Card(id: c.id, type: .basic, front: rev ? c.front : c.back, back: rev ? c.back : c.front,
                        extra: c.extra, context: c.context, t: c.t, tags: c.tags, diagram: c.diagram, image: c.image, page: c.page)
        return StudyCard(card: card, ord: 0, deckId: studyCard.deckId)
    }
}

public struct PracticeGrade: Hashable, Sendable {
    public enum Result: String, Sendable { case correct, almost, wrong, check }
    public let result: Result
    /// The acceptable answer that matched (correct, almost).
    public let matched: String?
    /// Counts as right without asking (correct or almost).
    public var isRight: Bool { result == .correct || result == .almost }
}

// MARK: Learn

public struct LearnTypes: Hashable, Codable, Sendable {
    public var mc = true
    public var tf = false
    public var written = true
    public init(mc: Bool = true, tf: Bool = false, written: Bool = true) { self.mc = mc; self.tf = tf; self.written = written }
}

public enum LearnQuestion: String, Sendable { case mc, tf, written, recall }

public struct LearnRoundResult: Hashable, Sendable {
    public let id: String
    public let right: Bool
    public let before: Int
    public let after: Int
}

public struct LearnProgress: Hashable, Sendable {
    public let total: Int
    public let notSeen: Int
    public let familiar: Int
    public let mastered: Int
    /// Share of the way to every item mastered, 0–1.
    public let fraction: Double
}

/// A Learn session: rounds of 7; level 0 asked as a choice, level 1 written (or recalled); right
/// moves up a level, wrong goes back to 0 and comes again later in the round, once.
public struct LearnSession: Sendable {
    public let items: [PracticeItem]
    public private(set) var mastery: [String: Int]
    public var roundSize: Int
    public var types: LearnTypes
    public var direction: PracticeDirection
    public private(set) var round = 0
    public private(set) var queue: [String] = []
    public private(set) var inRound: [String] = []
    public private(set) var retried: [String: Int] = [:]
    public private(set) var roundResults: [LearnRoundResult] = []
    public private(set) var total = 0
    public private(set) var right = 0

    /// `saved`: mastery from an earlier session.
    public init(items: [PracticeItem], saved: [String: Int] = [:], roundSize: Int = Practice.round,
                types: LearnTypes = LearnTypes(), direction: PracticeDirection = .answer) {
        self.items = items
        var m: [String: Int] = [:]
        for it in items { m[it.id] = Swift.max(0, Swift.min(Practice.mastered, saved[it.id] ?? 0)) }
        mastery = m
        self.roundSize = roundSize
        self.types = types
        self.direction = direction
    }

    public var progress: LearnProgress {
        let n = items.count
        var familiar = 0, mastered = 0
        for it in items {
            let m = mastery[it.id] ?? 0
            if m >= Practice.mastered { mastered += 1 } else if m == 1 { familiar += 1 }
        }
        return LearnProgress(total: n, notSeen: n - familiar - mastered, familiar: familiar, mastered: mastered,
                             fraction: n > 0 ? Double(familiar + mastered * 2) / Double(n * 2) : 1)
    }

    /// Starts the next round: up to roundSize items not yet mastered, those missed last round
    /// first, then familiar ones, then new ones in deck order. False when all are mastered.
    @discardableResult
    public mutating func startRound(_ rand: PracticeRandom = Practice.systemRandom) -> Bool {
        let open = items.filter { (mastery[$0.id] ?? 0) < Practice.mastered }
        if open.isEmpty { return false }
        let familiar = Practice.shuffle(open.filter { mastery[$0.id] == 1 }, rand)
        let fresh = open.filter { (mastery[$0.id] ?? 0) == 0 }
        let missed = fresh.filter { retried[$0.id] != nil }
        let unseen = fresh.filter { retried[$0.id] == nil }
        let pick = Array((missed + familiar + unseen).prefix(roundSize))
        round += 1
        queue = Practice.shuffle(pick, rand).map(\.id)
        inRound = pick.map(\.id)
        roundResults = []
        retried = [:]
        return true
    }

    /// The next item id in this round, nil when the round is over.
    public var next: String? { queue.first }

    public func item(_ id: String) -> PracticeItem? { items.first { $0.id == id } }

    /// What to ask for this item now. Familiar items are asked the harder way: written when the
    /// answer is short enough, else recall (think, show, say if right).
    public func questionType(_ item: PracticeItem, pool: [PracticeItem]? = nil) -> LearnQuestion {
        let m = mastery[item.id] ?? 0
        var easy: [LearnQuestion] = []
        if types.mc { easy.append(.mc) }
        if types.tf { easy.append(.tf) }
        let hasOptions = !Practice.wrongAnswers(item, pool ?? items, n: 1).isEmpty
        if m == 0 && !easy.isEmpty && hasOptions {
            return easy[Int(Practice.hash32(item.id + "|" + String(round)) % UInt32(easy.count))]
        }
        if types.written { return Practice.writable(item.answer) ? .written : .recall }
        return hasOptions && !easy.isEmpty ? easy[0] : .recall
    }

    /// Records an answer. Right: mastery up one. Wrong: back to 0 and the item comes again later
    /// in the round (once). → the new mastery.
    @discardableResult
    public mutating func answer(_ id: String, right ok: Bool) -> Int {
        if let i = queue.firstIndex(of: id) { queue.remove(at: i) }
        total += 1
        let before = mastery[id] ?? 0
        if ok {
            right += 1
            mastery[id] = Swift.min(Practice.mastered, before + 1)
        } else {
            mastery[id] = 0
            if retried[id] == nil {
                retried[id] = 1
                queue.insert(id, at: Swift.min(queue.count, 2 + queue.count / 2))
            }
        }
        let after = mastery[id] ?? 0
        roundResults.append(LearnRoundResult(id: id, right: ok, before: before, after: after))
        return after
    }

    /// Items this round, each with how its last answer went and its mastery.
    public var summary: [(item: PracticeItem, right: Bool, mastery: Int)] {
        var last: [String: Bool] = [:]
        for r in roundResults { last[r.id] = r.right }
        return inRound.compactMap { id in item(id).map { ($0, last[id] ?? false, mastery[id] ?? 0) } }
    }

    /// Mastery to keep between visits: only items above 0.
    public var savedMastery: [String: Int] { mastery.filter { $0.value > 0 } }
}

// MARK: Test

public enum TestKind: String, CaseIterable, Codable, Sendable, Identifiable {
    case tf, mc, written, match
    public var id: String { rawValue }
}

public struct TestQuestion: Identifiable, Sendable {
    public var n = 0
    public let kind: TestKind
    /// One item, or the matching group.
    public let items: [PracticeItem]
    /// Multiple choice: the options and the right one's index.
    public var options: [String] = []
    public var correct = 0
    /// True/false: the answer shown, and whether it is the right one.
    public var shown = ""
    public var truth = false
    /// Matching: the group's answers, shuffled.
    public var answers: [String] = []

    public init(kind: TestKind, items: [PracticeItem]) { self.kind = kind; self.items = items }
    public var item: PracticeItem { items[0] }
    public var id: Int { n }
}

public struct PracticeTest: Sendable {
    public let questions: [TestQuestion]
    public let seed: UInt64
    /// Items asked, a matching group counting each item.
    public var itemCount: Int { questions.reduce(0) { $0 + ($1.kind == .match ? $1.items.count : 1) } }
}

public enum TestResponse: Hashable, Sendable {
    case choice(Int)
    case truth(Bool)
    /// A typed answer; `mine`: the person's own verdict after a `check`.
    case text(String, mine: Bool?)
    /// Matching: the answer chosen for each item (nil: none).
    case match([String?])
}

public struct TestResult: Sendable {
    /// Points got, out of `points`.
    public let right: Int
    public let points: Int
    /// Written questions: how the typed answer was graded.
    public let detail: PracticeGrade?
    /// Matching: each item right or not.
    public let each: [Bool]
}

public struct TestGrade: Sendable {
    public let score: Int
    public let total: Int
    public let percent: Int
    public let results: [TestResult]
}

// MARK: Match

public struct MatchTile: Identifiable, Hashable, Sendable {
    public enum Side: String, Sendable { case prompt, answer }
    /// The item's id (both tiles of a pair share it).
    public let id: String
    public let side: Side
    public let text: String
    public var key: String { id + (side == .prompt ? "|p" : "|a") }
}

// MARK: Flashcards

/// Sorting flashcards into Know and Still learning: the next pass is the still-learning pile.
public struct FlashSession: Sendable {
    public private(set) var order: [String]
    public var pos = 0
    public private(set) var know: Set<String> = []
    public private(set) var learning: Set<String> = []
    public private(set) var pass = 1

    public init(items: [PracticeItem], shuffled: Bool = false, rand: PracticeRandom = Practice.systemRandom, only: [String]? = nil) {
        let list = only.map { ids in items.filter { ids.contains($0.id) } } ?? items
        order = (shuffled ? Practice.shuffle(list, rand) : list).map(\.id)
    }

    public var done: Bool { pos >= order.count }

    public mutating func sort(_ id: String, know k: Bool) {
        if k { know.insert(id); learning.remove(id) } else { learning.insert(id); know.remove(id) }
        pos = Swift.min(order.count, pos + 1)
    }

    /// Another pass with just the still-learning cards. False when there are none.
    @discardableResult
    public mutating func nextPass(_ rand: PracticeRandom = Practice.systemRandom, shuffled: Bool = false) -> Bool {
        let left = order.filter { learning.contains($0) }
        if left.isEmpty { return false }
        order = shuffled ? Practice.shuffle(left, rand) : left
        pos = 0
        learning = []
        pass += 1
        return true
    }

    /// The order shuffled (or put back) from the current card on.
    public mutating func reorder(_ ids: [String]) { order = ids; pos = Swift.min(pos, order.count) }
}

// MARK: Saved state

/// What practice keeps between visits, per deck: Learn mastery, starred items and best Match time
/// and Sprint score. On this device only, not synced. Decoding is lenient (normalizePractice).
public struct PracticeRecord: Codable, Hashable, Sendable {
    public var learn: [String: Int] = [:]
    public var starred: [String] = []
    /// Best Match time in milliseconds (lower is better).
    public var bestMatch: Int?
    /// Best Sprint score.
    public var bestSprint: Int?
    public var updated: Double = 0

    public init() {}

    enum CodingKeys: String, CodingKey { case learn, starred, bestMatch, bestSprint, updated }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        let raw = (try? c.decode([String: Double].self, forKey: .learn)) ?? [:]
        var learn: [String: Int] = [:]
        for (k, v) in raw where v.isFinite && v > 0 { learn[k] = Swift.min(Practice.mastered, Int(v)) }
        self.learn = learn
        starred = ((try? c.decode([LenientString].self, forKey: .starred)) ?? []).compactMap(\.value)
        bestMatch = (try? c.decode(Double.self, forKey: .bestMatch)).flatMap { $0.isFinite ? Int($0) : nil }
        bestSprint = (try? c.decode(Double.self, forKey: .bestSprint)).flatMap { $0.isFinite ? Int($0) : nil }
        updated = (try? c.decode(Double.self, forKey: .updated)) ?? 0
    }

    /// Learn progress over these items (0–1), as Learn's own progress bar shows it.
    public func learnFraction(_ items: [PracticeItem]) -> Double {
        LearnSession(items: items, saved: learn).progress.fraction
    }
}

/// A JSON array entry kept only when it is a string.
private struct LenientString: Decodable {
    let value: String?
    init(from decoder: Decoder) throws { value = try? decoder.singleValueContainer().decode(String.self) }
}

// MARK: - Sync (`practice` in the gist, docs/SYNC.md; mergePractice in lib/practice.js)

extension PracticeRecord {
    /// The record as the sync file has it (Chrome's shape).
    public var syncJSON: [String: Any] {
        ["learn": learn, "starred": starred, "updated": updated,
         "best": ["match": bestMatch.map { $0 as Any } ?? NSNull(), "sprint": bestSprint.map { $0 as Any } ?? NSNull()]]
    }

    public init?(syncJSON o: Any?) {
        guard let o = o as? [String: Any] else { return nil }
        self.init()
        for (k, v) in o["learn"] as? [String: Any] ?? [:] {
            if let n = J.num(v), n.isFinite, n > 0 { learn[k] = Swift.min(Practice.mastered, Int(n)) }
        }
        starred = (o["starred"] as? [Any] ?? []).compactMap { $0 as? String }
        let best = o["best"] as? [String: Any] ?? [:]
        bestMatch = J.num(best["match"]).flatMap { $0.isFinite ? Int($0) : nil }
        bestSprint = J.num(best["sprint"]).flatMap { $0.isFinite ? Int($0) : nil }
        updated = J.num(o["updated"]) ?? 0
    }

    public static func readSync(_ raw: Any?) -> [String: PracticeRecord] {
        (raw as? [String: Any] ?? [:]).compactMapValues { PracticeRecord(syncJSON: $0) }
    }

    /// Per deck the record changed last wins (on a tie `a` stays); best scores are the best of both.
    public static func merge(_ a: [String: PracticeRecord], _ b: [String: PracticeRecord]) -> [String: PracticeRecord] {
        var out: [String: PracticeRecord] = [:]
        for id in Set(a.keys).union(b.keys) where id != "all" {
            guard let x = a[id] else { out[id] = b[id]; continue }
            guard let y = b[id] else { out[id] = x; continue }
            var w = y.updated > x.updated ? y : x
            w.bestMatch = [x.bestMatch, y.bestMatch].compactMap { $0 }.min()
            w.bestSprint = [x.bestSprint, y.bestSprint].compactMap { $0 }.max()
            out[id] = w
        }
        return out
    }
}
