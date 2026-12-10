import Foundation

// Cards → quiz questions and the import files of Quizlet, Kahoot, Blooket, Gimkit and Anki.
// A Swift port of the extension's lib/quiz.js and lib/exporters.js (the quiz-game part): the
// same templates, so a file made on the iPhone imports exactly like one made in Chrome.

public enum AnswerKind: String, Sendable { case bool, year, number, formula, term, text }

/// Where a question's wrong answers came from.
public enum WrongSource: String, Sendable { case none, card, model, deck }

/// One quiz question: plain text, the correct answer and up to 3 wrong ones.
public struct QuizItem: Identifiable, Hashable, Sendable {
    public let id: String
    public var question: String
    public var correct: String
    public var wrong: [String]
    public var kind: AnswerKind
    public var from: WrongSource

    public init(id: String, question: String, correct: String, wrong: [String] = [], kind: AnswerKind, from: WrongSource = .none) {
        self.id = id; self.question = question; self.correct = correct; self.wrong = wrong; self.kind = kind; self.from = from
    }

    /// Two wrong answers make a fair question (one for true/false).
    public var hasEnoughWrong: Bool { wrong.count >= (kind == .bool ? 1 : 2) }
}

public struct SkippedCard: Identifiable, Hashable, Sendable {
    public let id: String
    public let text: String
    public let reason: String
}

/// Character limits of a quiz tool (Kahoot: questions 120, answers 75).
public struct QuizLimits: Sendable, Equatable {
    public var question: Int?
    public var answer: Int?
    public init(question: Int? = nil, answer: Int? = nil) { self.question = question; self.answer = answer }
    public static let none = QuizLimits()
    public static let kahoot = QuizLimits(question: 120, answer: 75)
}

public enum QuizItems {
    public static let blank = "___"

    /// Cards → quiz questions. Wrong answers: the card's own (a multiple-choice question's other
    /// choices) first, then other answers in the deck and near-miss numbers. With `distractors`
    /// false, `wrong` stays empty (Quizlet, Anki). Questions with too few wrong answers are kept;
    /// `QuizItems.ready` drops them for the games.
    public static func make(_ cards: [Card], limits: QuizLimits = .none, distractors: Bool = true) -> (items: [QuizItem], skipped: [SkippedCard]) {
        var items: [QuizItem] = []
        var skipped: [SkippedCard] = []
        for card in cards {
            let raw = question(of: card)
            let label = raw.question.isEmpty ? (plain(card.front).isEmpty ? "(empty card)" : plain(card.front)) : raw.question
            if raw.question.isEmpty || raw.correct.isEmpty {
                skipped.append(SkippedCard(id: card.id, text: label, reason: raw.question.isEmpty ? "No question" : "No answer")); continue
            }
            guard let q = fit(raw.question, max: limits.question) else {
                skipped.append(SkippedCard(id: card.id, text: label, reason: "Question is over \(limits.question ?? 0) characters")); continue
            }
            guard let a = fit(raw.correct, max: limits.answer, answer: true) else {
                skipped.append(SkippedCard(id: card.id, text: label, reason: "Answer is over \(limits.answer ?? 0) characters")); continue
            }
            var it = QuizItem(id: card.id, question: q, correct: a, kind: kind(a))
            if distractors {
                let own = clean(card.wrong, for: it, max: limits.answer)
                if !own.isEmpty { it.wrong = own; it.from = .card }
            }
            items.append(it)
        }
        if distractors {
            let pool = poolAnswers(cards, max: limits.answer)
            for i in items.indices where items[i].wrong.count < 3 {
                let more = localWrong(for: items[i], pool: pool, max: limits.answer, exclude: items[i].wrong)
                if items[i].wrong.isEmpty && !more.isEmpty { items[i].from = .deck }
                items[i].wrong = Array((items[i].wrong + more).prefix(3))
            }
        }
        return (items, skipped)
    }

    /// The questions a game can use, and the rest as skipped.
    public static func ready(_ items: [QuizItem]) -> (items: [QuizItem], skipped: [SkippedCard]) {
        var ok: [QuizItem] = []
        var skipped: [SkippedCard] = []
        for it in items {
            if it.hasEnoughWrong { ok.append(it) } else {
                skipped.append(SkippedCard(id: it.id, text: it.question, reason: "Not enough wrong answers"))
            }
        }
        return (ok, skipped)
    }

    /// Adds wrong answers (from the on-device model) in front of the deck's, keeping the card's own.
    public static func adding(_ extra: [String], to item: QuizItem, max: Int?) -> QuizItem {
        var it = item
        let own = it.from == .card ? it.wrong : []
        let fresh = clean(extra, for: it, max: max, exclude: own)
        guard !fresh.isEmpty else { return it }
        let local = it.from == .card ? [] : it.wrong
        var merged = own + fresh
        for w in local where merged.count < 3 && !merged.contains(where: { same($0, w) }) { merged.append(w) }
        it.wrong = Array(merged.prefix(3))
        if it.from != .card { it.from = .model }
        return it
    }

    /// One question per card. Cloze: the lowest deletion number becomes the blank, other
    /// deletions are filled in. Both-ways cards stay one way (front → back).
    public static func question(of card: Card) -> (question: String, correct: String) {
        let front = card.front
        let nums = Cloze.numbers(in: front)
        if card.type == .cloze || !nums.isEmpty {
            guard let first = nums.min() else { return (plain(front), plain(card.back)) }
            let token = "QZBLANKQZ"
            var answers: [String] = []
            let re = try! NSRegularExpression(pattern: #"\{\{c(\d+)::([\s\S]*?)(?:::([\s\S]*?))?\}\}"#)
            let ns = front as NSString
            var out = ""
            var last = 0
            for m in re.matches(in: front, range: NSRange(location: 0, length: ns.length)) {
                out += ns.substring(with: NSRange(location: last, length: m.range.location - last))
                let k = Int(ns.substring(with: m.range(at: 1))) ?? 0
                let a = ns.substring(with: m.range(at: 2))
                if k == first { answers.append(a); out += token } else { out += a }
                last = m.range.location + m.range.length
            }
            out += ns.substring(from: last)
            var seen: [String] = []
            for a in answers.map(plain) where !seen.contains(a) { seen.append(a) }
            var q = plain(out).replacingOccurrences(of: token, with: blank)
            if let l = q.last, !".?!:".contains(l) { q += "." }
            return (q, seen.joined(separator: ", "))
        }
        return (plain(front), plain(card.back))
    }

    // MARK: Plain text

    /// Card HTML with \( \), \[ \], $$ $$ or $ $ math → one line of plain text with Unicode math.
    public static func plain(_ html: String) -> String {
        let re = try! NSRegularExpression(pattern: #"\\\(([\s\S]*?)\\\)|\\\[([\s\S]*?)\\\]|\$\$([\s\S]*?)\$\$"#)
        // "$x^2$" reads as math, "$5" as money (plainText in extension/lib/quiz.js tidies first too).
        let html = MathText.singleDollars(html)
        let ns = html as NSString
        var out = ""
        var last = 0
        for m in re.matches(in: html, range: NSRange(location: 0, length: ns.length)) {
            out += ns.substring(with: NSRange(location: last, length: m.range.location - last))
            let r = [1, 2, 3].map { m.range(at: $0) }.first { $0.location != NSNotFound }
            let tex = r.map { ns.substring(with: $0) } ?? ""
            // Entities inside math (from HTML editors) first, so "&lt;" reads as "<".
            out += CardPage.esc(texToPlain(CardPage.plain(tex)))
            last = m.range.location + m.range.length
        }
        out += ns.substring(from: last)
        return CardPage.plain(out)
    }

    /// LaTeX (without delimiters) → readable plain text: "\frac{x^2}{2}" → "x²/2".
    public static func texToPlain(_ tex: String) -> String {
        var p = TexPlain(Array(tex))
        return p.run(until: nil).replacingOccurrences(of: #"\s+"#, with: " ", options: .regularExpression)
            .replacingOccurrences(of: #"\s+([,.;)])"#, with: "$1", options: .regularExpression)
            .trimmingCharacters(in: .whitespaces)
    }

    // MARK: Fitting

    /// Shortens to fit a limit without cutting a word; nil when that can't be done honestly.
    static func fit(_ text: String, max: Int?, answer: Bool = false) -> String? {
        guard let max, text.count > max else { return text }
        // Asides in parentheses ("(also called …)"), but never math groups like "(x−1)".
        var t = text.replacingOccurrences(of: #"\s\([^()]*\s[^()]*\)"#, with: "", options: .regularExpression)
            .replacingOccurrences(of: #"\s+"#, with: " ", options: .regularExpression).trimmingCharacters(in: .whitespaces)
        if t.count <= max { return t }
        if answer {
            for pattern in [#"^(.+?[.!?])\s"#, #"^(.+?)[;:]\s"#, #"^(.+?)\s[—–-]\s"#, #"^(.+?)—"#] {
                if let r = t.range(of: pattern, options: .regularExpression) {
                    var part = String(t[r])
                    part = part.replacingOccurrences(of: #"(\s[—–-]\s|—|\s)$"#, with: "", options: .regularExpression)
                    part = part.replacingOccurrences(of: #"[.;:]$"#, with: "", options: .regularExpression).trimmingCharacters(in: .whitespaces)
                    if !part.isEmpty && part.count <= max { return part }
                }
            }
            return nil
        }
        t = t.replacingOccurrences(of: #"^(according to (the )?(video|lecture|speaker|text|passage)|in (the|this) (video|lecture)),?\s*"#,
                                   with: "", options: [.regularExpression, .caseInsensitive])
        if let f = t.first { t = f.uppercased() + t.dropFirst() }
        return t.count <= max ? t : nil
    }

    // MARK: Kinds of answer

    static let unit = #"%|°[CF]?|[A-Za-zµΩ]{2,}(?:\/[A-Za-z]+)?[²³]?(?: [A-Za-z]+)?|[msgKNJWVAL](?:\/s)?[²³]?"#
    static let numRE = try! NSRegularExpression(pattern: #"^([−-]?)([$€£]?)(\d{1,3}(?:,\d{3})+|\d+)(\.\d+)?\s*("# + unit + #")?$"#)

    /// What sort of answer this is, so wrong answers can match it.
    public static func kind(_ a: String) -> AnswerKind {
        let t = a.trimmingCharacters(in: .whitespacesAndNewlines)
        if t.range(of: #"^(true|false|yes|no)$"#, options: [.regularExpression, .caseInsensitive]) != nil { return .bool }
        if t.range(of: #"^\d{4}$"#, options: .regularExpression) != nil, let y = Int(t), (1000...2100).contains(y) { return .year }
        if t.range(of: #"^\d{1,4}\s*(BC|BCE|AD|CE)$"#, options: [.regularExpression, .caseInsensitive]) != nil { return .year }
        if numRE.firstMatch(in: t, range: NSRange(t.startIndex..., in: t)) != nil { return .number }
        let words = t.split(whereSeparator: \.isWhitespace).count
        if words <= 10 && t.range(of: #"[=^²³⁴⁵⁶⁷⁸⁹⁰¹ⁿˣ⁻√∛∫Σπ→≤≥±×÷′∞]|\b(sin|cos|tan|ln|log|exp|lim)\b|\b[a-z]\(|\d[a-z]\b|[A-Za-z0-9)]\s*[/+−*·]\s*[A-Za-z0-9(]"#,
                                  options: .regularExpression) != nil { return .formula }
        return words <= 4 && t.count <= 40 ? .term : .text
    }

    /// Compares answers loosely: case, articles, punctuation, minus signs and number formatting.
    public static func same(_ a: String, _ b: String) -> Bool {
        func norm(_ s: String) -> String {
            s.lowercased().replacingOccurrences(of: "−", with: "-")
                .replacingOccurrences(of: #"\b(the|a|an)\b"#, with: " ", options: .regularExpression)
                .replacingOccurrences(of: #"[^\p{L}\p{N}\-+=/^²³√π.]"#, with: " ", options: .regularExpression)
                .replacingOccurrences(of: #"\s+"#, with: " ", options: .regularExpression)
                .replacingOccurrences(of: #"\.$"#, with: "", options: .regularExpression)
                .trimmingCharacters(in: .whitespaces)
        }
        let x = norm(a), y = norm(b)
        if x.isEmpty || y.isEmpty { return x == y }
        if x == y { return true }
        func num(_ s: String) -> Double? {
            let t = s.replacingOccurrences(of: " ", with: "")
            guard t.range(of: #"^-?\d[\d,]*(\.\d+)?$"#, options: .regularExpression) != nil else { return nil }
            return Double(t.replacingOccurrences(of: ",", with: ""))
        }
        if let nx = num(x), let ny = num(y) { return nx == ny }
        return x.replacingOccurrences(of: " ", with: "") == y.replacingOccurrences(of: " ", with: "")
    }

    /// Valid, distinct wrong answers: plain text, within the limit, never the correct answer.
    static func clean(_ list: [String], for it: QuizItem, max: Int?, exclude: [String] = []) -> [String] {
        var out: [String] = []
        for raw in list {
            var w = plain(raw).replacingOccurrences(of: #"^\(?[A-Da-d1-4][).:]\s+"#, with: "", options: .regularExpression)
            guard !w.isEmpty, let f = fit(w, max: max, answer: true) else { continue }
            w = f
            if same(w, it.correct) || (exclude + out).contains(where: { same($0, w) }) { continue }
            if w.range(of: #"^(all|none|both) of the above$"#, options: [.regularExpression, .caseInsensitive]) != nil { continue }
            out.append(w)
        }
        return Array(out.prefix(3))
    }

    // MARK: Wrong answers from the deck

    struct PoolAnswer { let id: String; let text: String; let kind: AnswerKind }

    static func poolAnswers(_ cards: [Card], max: Int?) -> [PoolAnswer] {
        var seen = Set<String>()
        var out: [PoolAnswer] = []
        for c in cards {
            let a = question(of: c).correct
            guard !a.isEmpty, let f = fit(a, max: max, answer: true), seen.insert(f.lowercased()).inserted else { continue }
            out.append(PoolAnswer(id: c.id, text: f, kind: kind(f)))
        }
        return out
    }

    static let compatible: [AnswerKind: [AnswerKind]] = [
        .number: [.number], .year: [.year, .number], .formula: [.formula], .term: [.term, .text], .text: [.text, .term], .bool: [],
    ]

    struct Num { var sign: String; var currency: String; var value: Double; var decimals: Int; var commas: Bool; var unit: String }

    static func parseNum(_ t: String) -> Num? {
        let s = t.trimmingCharacters(in: .whitespaces)
        guard let m = numRE.firstMatch(in: s, range: NSRange(s.startIndex..., in: s)) else { return nil }
        let g = { (i: Int) -> String in Range(m.range(at: i), in: s).map { String(s[$0]) } ?? "" }
        let int = g(3), dec = g(4)
        guard let v = Double(int.replacingOccurrences(of: ",", with: "") + dec) else { return nil }
        let neg = !g(1).isEmpty
        return Num(sign: g(1), currency: g(2), value: neg ? -v : v, decimals: max(0, dec.count - 1), commas: int.contains(","), unit: g(5))
    }

    static func format(_ n: Num, _ v: Double) -> String {
        var body = String(format: "%.\(n.decimals)f", abs(v))
        if n.commas || abs(v) >= 10_000 {
            let parts = body.split(separator: ".", maxSplits: 1).map(String.init)
            var int = parts[0]
            var grouped = ""
            while int.count > 3 { grouped = "," + int.suffix(3) + grouped; int = String(int.dropLast(3)) }
            body = int + grouped + (parts.count > 1 ? "." + parts[1] : "")
        }
        let sign = v < 0 ? (n.sign.isEmpty ? "-" : n.sign) : ""
        let unit = n.unit.isEmpty ? "" : (n.unit == "%" || n.unit.hasPrefix("°") ? n.unit : " " + n.unit)
        return sign + n.currency + body + unit
    }

    /// Near misses of a number: off by one, doubled, halved, a factor of ten.
    static func numberSlips(_ t: String) -> [String] {
        guard let n = parseNum(t) else { return [] }
        let v = n.value
        let step = n.decimals > 0 ? pow(10, -Double(n.decimals)) * (abs(v) >= 1 ? 10 : 1) : 1
        var cands = [v * 2, v + step, v - step, v / 2, v * 10, v + step * 2]
        if n.decimals == 0 { cands = cands.map { $0.rounded() } }
        var out: [String] = []
        for c in cands where c != v && (v < 0 || c >= 0) {
            let s = format(n, c)
            if !out.contains(s) && !same(s, t) { out.append(s) }
        }
        return out
    }

    static func yearSlips(_ t: String) -> [String] {
        let era = t.range(of: #"\s*(BC|BCE|AD|CE)$"#, options: [.regularExpression, .caseInsensitive]).map { String(t[$0]) } ?? ""
        guard let y = Int(t.replacingOccurrences(of: era, with: "").trimmingCharacters(in: .whitespaces)) else { return [] }
        return [y - 2, y + 3, y + 10, y - 10].filter { $0 > 0 }.map { "\($0)\(era)" }
    }

    /// Character-bigram overlap: how alike two strings look.
    static func lookAlike(_ a: String, _ b: String) -> Double {
        func grams(_ s: String) -> Set<String> {
            let x = Array(s.lowercased())
            guard x.count > 1 else { return [] }
            return Set((0..<(x.count - 1)).map { String(x[$0...($0 + 1)]) })
        }
        let ga = grams(a), gb = grams(b)
        guard !ga.isEmpty, !gb.isEmpty else { return 0 }
        let inter = ga.intersection(gb).count
        return Double(inter) / Double(ga.count + gb.count - inter)
    }

    /// Up to 3 wrong answers for one question from other answers in the deck and near-miss slips.
    static func localWrong(for it: QuizItem, pool: [PoolAnswer], max: Int?, exclude: [String] = []) -> [String] {
        let correct = it.correct
        if it.kind == .bool {
            let pairs = ["true": "False", "false": "True", "yes": "No", "no": "Yes"]
            if let o = pairs[correct.lowercased()], exclude.isEmpty { return [o] }
            return []
        }
        var scored: [(text: String, score: Double)] = []
        let ok = compatible[it.kind] ?? []
        let len = Double(correct.count)
        for p in pool {
            if p.id == it.id && p.text == correct { continue }
            guard let i = ok.firstIndex(of: p.kind) else { continue }
            let plen = Double(p.text.count)
            let ratio = min(len, plen) / Swift.max(len, plen, 1)
            if it.kind == .formula && ratio < 0.4 { continue }
            var score = ratio * 0.6 + lookAlike(correct, p.text) * 0.3 - Double(i) * 0.25
            if it.kind == .term || it.kind == .text {
                func words(_ x: String) -> [String] {
                    x.lowercased().replacingOccurrences(of: #"^(the|a|an) "#, with: "", options: .regularExpression)
                        .split(whereSeparator: \.isWhitespace).map(String.init)
                }
                let wa = words(correct), wb = words(p.text)
                let capA = correct.first?.isUppercase ?? false, capB = p.text.first?.isUppercase ?? false
                score = ratio * 0.5 + lookAlike(correct, p.text) * 0.3 + (wa.last == wb.last ? 0.3 : 0)
                    + (capA == capB ? 0.1 : 0) - Double(abs(wa.count - wb.count)) * 0.1 - Double(i) * 0.25
                if score < 0.3 { continue }
            }
            if it.kind == .number || it.kind == .year {
                let strip = { (s: String) in s.replacingOccurrences(of: #"\s*(BC|BCE|AD|CE)$"#, with: "", options: [.regularExpression, .caseInsensitive]) }
                guard let a = parseNum(strip(correct)), let b = parseNum(strip(p.text)), a.unit == b.unit else { continue }
                let mag = abs(log10((abs(a.value) == 0 ? 1 : abs(a.value)) / (abs(b.value) == 0 ? 1 : abs(b.value))))
                if it.kind == .year ? abs(a.value - b.value) > 80 : mag > 1.5 { continue }
                score = 1 - mag * 0.3
            }
            scored.append((p.text, score))
        }
        let slips = it.kind == .number ? numberSlips(correct) : it.kind == .year ? yearSlips(correct) : []
        for (i, s) in slips.enumerated() { scored.append((s, 0.7 - Double(i) * 0.02)) }
        let seed = hash(it.question.isEmpty ? correct : it.question)
        scored.sort { $0.score != $1.score ? $0.score > $1.score : hash("\(seed)\($0.text)") < hash("\(seed)\($1.text)") }
        var out: [String] = []
        for s in scored {
            if out.count >= 3 { break }
            guard let t = fit(s.text, max: max, answer: true) else { continue }
            if same(t, correct) || (out + exclude).contains(where: { same($0, t) }) { continue }
            out.append(t)
        }
        return out
    }

    /// FNV-1a: a stable hash, the same on every run (Swift's own hash is seeded per launch).
    static func hash(_ s: String) -> UInt64 {
        var h: UInt64 = 0xcbf29ce484222325
        for b in s.utf8 { h = (h ^ UInt64(b)) &* 0x100000001b3 }
        return h
    }

    /// The 2–4 options in a stable order, with the correct one's index (0-based).
    public static func arrange(_ item: QuizItem) -> (options: [String], correct: Int) {
        // The games take 4 answers: more wrong ones would push the correct answer out of the sheet.
        let wrong = Array(item.wrong.prefix(3))
        let pos = Int(hash(item.question + "|" + item.correct) % UInt64(wrong.count + 1))
        var options = wrong
        options.insert(item.correct, at: pos)
        return (options, pos)
    }
}

/// LaTeX → plain text with Unicode super/subscripts, Greek letters and symbols.
struct TexPlain {
    let c: [Character]
    var i = 0
    init(_ c: [Character]) { self.c = c }

    static let sup: [Character: Character] = ["0": "⁰", "1": "¹", "2": "²", "3": "³", "4": "⁴", "5": "⁵", "6": "⁶", "7": "⁷", "8": "⁸", "9": "⁹",
                                              "+": "⁺", "-": "⁻", "−": "⁻", "=": "⁼", "(": "⁽", ")": "⁾", "n": "ⁿ", "i": "ⁱ", "x": "ˣ", "y": "ʸ",
                                              "a": "ᵃ", "b": "ᵇ", "c": "ᶜ", "d": "ᵈ", "e": "ᵉ", "k": "ᵏ", "m": "ᵐ", "t": "ᵗ", "T": "ᵀ", "°": "°", "′": "′"]
    static let sub: [Character: Character] = ["0": "₀", "1": "₁", "2": "₂", "3": "₃", "4": "₄", "5": "₅", "6": "₆", "7": "₇", "8": "₈", "9": "₉",
                                              "+": "₊", "-": "₋", "−": "₋", "=": "₌", "(": "₍", ")": "₎", "a": "ₐ", "e": "ₑ", "o": "ₒ", "x": "ₓ",
                                              "i": "ᵢ", "j": "ⱼ", "n": "ₙ", "k": "ₖ", "m": "ₘ", "t": "ₜ", "r": "ᵣ", "s": "ₛ", "p": "ₚ"]
    static let symbols: [String: String] = [
        "alpha": "α", "beta": "β", "gamma": "γ", "delta": "δ", "epsilon": "ε", "varepsilon": "ε", "zeta": "ζ", "eta": "η", "theta": "θ",
        "vartheta": "ϑ", "iota": "ι", "kappa": "κ", "lambda": "λ", "mu": "μ", "nu": "ν", "xi": "ξ", "pi": "π", "rho": "ρ", "sigma": "σ",
        "tau": "τ", "upsilon": "υ", "phi": "φ", "varphi": "φ", "chi": "χ", "psi": "ψ", "omega": "ω", "Gamma": "Γ", "Delta": "Δ",
        "Theta": "Θ", "Lambda": "Λ", "Xi": "Ξ", "Pi": "Π", "Sigma": "Σ", "Phi": "Φ", "Psi": "Ψ", "Omega": "Ω",
        "cdot": "·", "times": "×", "div": "÷", "pm": "±", "mp": "∓", "leq": "≤", "le": "≤", "geq": "≥", "ge": "≥", "neq": "≠", "ne": "≠",
        "approx": "≈", "equiv": "≡", "sim": "∼", "propto": "∝", "infty": "∞", "to": "→", "rightarrow": "→", "Rightarrow": "⇒",
        "leftarrow": "←", "Leftarrow": "⇐", "leftrightarrow": "↔", "iff": "⇔", "implies": "⇒", "mapsto": "↦",
        "int": "∫", "iint": "∬", "oint": "∮", "sum": "Σ", "prod": "Π", "partial": "∂", "nabla": "∇", "in": "∈", "notin": "∉",
        "subset": "⊂", "subseteq": "⊆", "supset": "⊃", "cup": "∪", "cap": "∩", "emptyset": "∅", "varnothing": "∅", "forall": "∀",
        "exists": "∃", "neg": "¬", "land": "∧", "lor": "∨", "angle": "∠", "perp": "⊥", "parallel": "∥", "circ": "°", "degree": "°",
        "cdots": "⋯", "ldots": "…", "dots": "…", "prime": "′", "quad": " ", "qquad": " ", "hbar": "ℏ", "ell": "ℓ",
        "langle": "⟨", "rangle": "⟩", "lfloor": "⌊", "rfloor": "⌋", "lceil": "⌈", "rceil": "⌉", "triangle": "△", "star": "⋆",
        "mathbb": "", "left": "", "right": "", "big": "", "Big": "", "bigg": "", "Bigg": "", "bigl": "", "bigr": "", "Bigl": "", "Bigr": "",
        "displaystyle": "", "textstyle": "", "limits": "", "nolimits": "",
    ]
    static let frac: Set<String> = ["frac", "dfrac", "tfrac", "cfrac"]
    static let text: Set<String> = ["text", "textrm", "textbf", "textit", "textsf", "texttt", "mathrm", "mathbf", "mathit", "mathsf",
                                    "mathtt", "mathcal", "mathfrak", "operatorname", "mbox", "emph", "boldsymbol", "bm", "boxed"]
    static let accents: [String: String] = ["bar": "\u{0304}", "overline": "\u{0305}", "hat": "\u{0302}", "widehat": "\u{0302}",
                                            "tilde": "\u{0303}", "widetilde": "\u{0303}", "vec": "\u{20D7}", "dot": "\u{0307}", "ddot": "\u{0308}"]

    mutating func run(until close: Character?) -> String {
        var out = ""
        while i < c.count {
            let ch = c[i]
            if let close, ch == close { i += 1; return out }
            switch ch {
            case "{": i += 1; out += run(until: "}")
            case "\\": i += 1; out += command()
            case "^": i += 1; out += script(arg(), Self.sup, "^")
            case "_": i += 1; out += script(arg(), Self.sub, "_")
            case "&": i += 1; out += " "
            case "-": i += 1; out += "−"
            default: out.append(ch); i += 1
            }
        }
        return out
    }

    mutating func arg() -> String {
        while i < c.count, c[i] == " " { i += 1 }
        guard i < c.count else { return "" }
        if c[i] == "{" { i += 1; return run(until: "}") }
        if c[i] == "\\" { i += 1; return command() }
        let ch = c[i]; i += 1
        return ch == "-" ? "−" : String(ch)
    }

    mutating func command() -> String {
        var name = ""
        while i < c.count, c[i].isLetter { name.append(c[i]); i += 1 }
        if name.isEmpty {
            guard i < c.count else { return "" }
            let ch = c[i]; i += 1
            return [",", ";", "!", " ", ":"].contains(ch) ? " " : (ch == "\\" ? " " : String(ch))
        }
        if Self.frac.contains(name) {
            let a = arg(), b = arg()
            return wrap(a) + "/" + wrap(b)
        }
        if name == "sqrt" {
            var n = ""
            if i < c.count, c[i] == "[" { i += 1; n = run(until: "]") }
            let a = arg()
            let root = n == "3" ? "∛" : n == "4" ? "∜" : (n.isEmpty ? "√" : script(n, Self.sup, "^") + "√")
            return root + wrap(a)
        }
        if Self.text.contains(name) { return arg() }
        if let acc = Self.accents[name] { return arg() + acc }
        if let s = Self.symbols[name] { return s }
        // \sin, \log, \lim and any other command: its name.
        return name
    }

    func isAtom(_ s: String) -> Bool {
        s.range(of: #"^([A-Za-z0-9.]+|[^\s+\-−*/=<>·×÷,]{1,2})$"#, options: .regularExpression) != nil
    }

    func wrap(_ s: String) -> String {
        let t = s.trimmingCharacters(in: .whitespaces)
        return isAtom(t) ? t : "(\(t))"
    }

    func script(_ a: String, _ map: [Character: Character], _ mark: String) -> String {
        let t = a.trimmingCharacters(in: .whitespaces)
        if !t.isEmpty, t.allSatisfy({ map[$0] != nil }) { return String(t.map { map[$0]! }) }
        return mark + wrap(t)
    }
}

// MARK: - Files

public enum QuizExport {
    static func oneLine(_ s: String) -> String {
        s.replacingOccurrences(of: #"[\t\r\n]+"#, with: " ", options: .regularExpression)
            .replacingOccurrences(of: #" {2,}"#, with: " ", options: .regularExpression).trimmingCharacters(in: .whitespaces)
    }

    // A cell starting with = + - or @ runs as a formula when the file is opened in Excel, Numbers or
    // Google Sheets, and card text comes from videos, scans and AI (a HYPERLINK or DDE call would run
    // too). A leading ' keeps it text; spreadsheets don't show it. Plain numbers ("-3", "+2.5") stay
    // as they are. Same rule as csvCell in exporters.js.
    static let formulaStart = #"^[=+\-@\t\r]"#
    static let plainNumber = #"^[+-]?[0-9][0-9,]*(\.[0-9]+)?%?\z"#

    static func csvCell(_ raw: String) -> String {
        var s = raw
        if s.range(of: formulaStart, options: .regularExpression) != nil && s.range(of: plainNumber, options: .regularExpression) == nil {
            s = "'" + s
        }
        let needs = s.unicodeScalars.contains { $0 == "\"" || $0 == "," || $0 == "\r" || $0 == "\n" }
            || s.first?.isWhitespace == true || s.last?.isWhitespace == true
        return needs ? "\"" + s.replacingOccurrences(of: "\"", with: "\"\"") + "\"" : s
    }

    static func csvRow(_ cells: [String], width: Int? = nil) -> String {
        let w = width ?? cells.count
        return (cells + Array(repeating: "", count: max(0, w - cells.count))).map(csvCell).joined(separator: ",")
    }

    /// Quizlet: Create → Flashcard set → Import, paste. Tab between term and definition, a new
    /// line between cards (Quizlet's defaults).
    public static func quizlet(_ items: [QuizItem]) -> String {
        items.map { "\(oneLine($0.question))\t\(oneLine($0.correct))" }.joined(separator: "\n") + "\n"
    }

    /// Blooket's spreadsheet import template as CSV (26 columns, title row, headers, questions).
    public static let blooketHeaders = ["Question #", "Question Text", "Answer 1", "Answer 2", "Answer 3\n(Optional)", "Answer 4\n(Optional)",
                                        "Time Limit (sec)\n(Max: 300 seconds)", "Correct Answer(s)\n(Only include Answer #)"]
    public static func blooket(_ items: [QuizItem], timeLimit: Int = 20) -> String {
        let t = max(1, min(300, timeLimit))
        var rows = [csvRow(["Blooket\nImport Template"], width: 26), csvRow(blooketHeaders, width: 26)]
        for (i, it) in items.enumerated() {
            let (options, correct) = QuizItems.arrange(it)
            let answers = (0..<4).map { $0 < options.count ? oneLine(options[$0]) : "" }
            rows.append(csvRow(["\(i + 1)", oneLine(it.question)] + answers + ["\(t)", "\(correct + 1)"], width: 26))
        }
        return rows.joined(separator: "\n") + "\n"
    }

    /// Gimkit's "Gimkit Spreadsheet Import Template" as CSV.
    public static let gimkitHeaders = ["Question", "Correct Answer", "Incorrect Answer 1", "Incorrect Answer 2", "Incorrect Answer 3"]
    public static func gimkit(_ items: [QuizItem]) -> String {
        var rows = [csvRow(["Gimkit Spreadsheet Import Template"], width: 5), csvRow(gimkitHeaders)]
        for it in items {
            rows.append(csvRow([oneLine(it.question), oneLine(it.correct)] + (0..<3).map { $0 < it.wrong.count ? oneLine(it.wrong[$0]) : "" }))
        }
        return rows.joined(separator: "\r\n") + "\r\n"
    }

    /// A plain spreadsheet: question, answer, wrong answers. Opens in Numbers, Excel, Google
    /// Sheets, and imports into most other study sites (Knowt, Quizizz/Wayground, Brainscape).
    public static func csv(_ items: [QuizItem]) -> String {
        var rows = [csvRow(["Question", "Answer", "Wrong answer 1", "Wrong answer 2", "Wrong answer 3"])]
        for it in items {
            rows.append(csvRow([oneLine(it.question), oneLine(it.correct)] + (0..<3).map { $0 < it.wrong.count ? oneLine(it.wrong[$0]) : "" }))
        }
        return rows.joined(separator: "\r\n") + "\r\n"
    }

    // Kahoot's quiz spreadsheet template: notes in B2–B6, headers in row 8 (B–H), questions from
    // row 9 with their number in column A.
    public static let kahootTimeLimits = [5, 10, 20, 30, 60, 90, 120, 240]
    public static let kahootHeaders = ["Question - 120 max length", "Answer 1 - 75 max length", "Answer 2 - 75 max length",
                                       "Answer 3 - 75 max length", "Answer 4 - 75 max length", "Time limit", "Correct answer(s)"]
    static let kahootNotes = [
        "Quiz template",
        "Add questions, at least two answer alternatives, time limit and choose correct answers (at least one). Have fun creating your awesome quiz!",
        "Remember: questions have a limit of 120 characters and answers can have 75 characters max. Text will turn red in Excel or Google Docs if you exceed this limit. If several answers are correct, separate them with a comma.",
        "Made with CueDeck.",
        "And remember,  if you're not using Excel you need to export to .xlsx format before you upload to Kahoot!",
    ]

    public static func kahootRows(_ items: [QuizItem], timeLimit: Int = 20) -> [Int: [Xlsx.Cell]] {
        let t = kahootTimeLimits.contains(timeLimit) ? timeLimit : 20
        var rows: [Int: [Xlsx.Cell]] = [:]
        for (i, text) in kahootNotes.enumerated() { rows[2 + i] = [Xlsx.Cell(col: "B", value: .text(text), style: .note)] }
        rows[8] = kahootHeaders.enumerated().map { Xlsx.Cell(col: String(Array("BCDEFGH")[$0.offset]), value: .text($0.element), style: .head) }
        for (i, it) in items.enumerated() {
            let (options, correct) = QuizItems.arrange(it)
            var cells = [Xlsx.Cell(col: "A", value: .number(i + 1)), Xlsx.Cell(col: "B", value: .text(oneLine(it.question)))]
            for k in 0..<4 where k < options.count {
                cells.append(Xlsx.Cell(col: String(Array("CDEF")[k]), value: .text(oneLine(options[k]))))
            }
            cells += [Xlsx.Cell(col: "G", value: .number(t)), Xlsx.Cell(col: "H", value: .number(correct + 1))]
            rows[9 + i] = cells
        }
        return rows
    }

    /// Kahoot's .xlsx: Create → Kahoot → Add question → Import spreadsheet.
    public static func kahoot(_ items: [QuizItem], timeLimit: Int = 20) -> Data {
        Xlsx.make(kahootRows(items, timeLimit: timeLimit), cols: [(1, 1, 6), (2, 2, 60), (3, 6, 28), (7, 8, 16)])
    }

    /// Anki's text import with its built-in Basic and Cloze note types (every collection has
    /// them): File → Import picks the note type, deck and tags columns from the header. Card HTML
    /// and \( \) math stay as they are; Anki shows both.
    public static func anki(_ cards: [Card], deckName: String) -> String {
        func cell(_ raw: String) -> String {
            // \u{1f} separates the fields in Anki's database: one inside a field would shift every
            // field after it (as apkg.js).
            let s = raw.replacingOccurrences(of: "\u{1f}", with: " ")
            return s.unicodeScalars.contains { $0 == "\t" || $0 == "\n" || $0 == "\r" || $0 == "\"" }
                ? "\"" + s.replacingOccurrences(of: "\"", with: "\"\"") + "\"" : s
        }
        let deck = ankiDeck(deckName)
        var lines = ["#separator:tab", "#html:true", "#notetype column:1", "#deck column:2", "#tags column:3"]
        for card in cards {
            // Anki runs card JavaScript: fields from the sync file or the on-device AI keep only
            // the allowed formatting (CardHTML.sanitize, as the Chrome exports do).
            let clean = CardHTML.sanitize
            let c = Card(id: card.id, type: card.type, front: clean(card.front), back: clean(card.back), hint: clean(card.hint),
                         extra: clean(card.extra), tags: card.tags)
            let tags = c.tags.map { $0.replacingOccurrences(of: " ", with: "_") }.joined(separator: " ")
            var extra = c.extra
            if !c.hint.isEmpty { extra = "<i>Hint: \(c.hint)</i>" + (extra.isEmpty ? "" : "<br><br>" + extra) }
            if c.type == .cloze && !Cloze.numbers(in: c.front).isEmpty {
                let back = [c.back, extra].filter { !$0.isEmpty }.joined(separator: "<br><br>")
                lines.append(["Cloze", deck, tags, c.front, back].map(cell).joined(separator: "\t"))
            } else {
                let back = c.back + (extra.isEmpty ? "" : "<br><br>" + extra)
                let type = c.type == .reversed ? "Basic (and reversed card)" : "Basic"
                lines.append([type, deck, tags, c.front, back].map(cell).joined(separator: "\t"))
            }
        }
        return lines.joined(separator: "\n") + "\n"
    }

    /// The Anki deck a deck's cards go to: "CueDeck::<name>", one level, as Chrome's cleanDeckName
    /// leaves a name: "::" in the name, quotes, tabs and line breaks become spaces, spaces collapse,
    /// at most 120 characters. No name: "CueDeck".
    public static func ankiDeck(_ name: String) -> String {
        let part = name.replacingOccurrences(of: "::", with: " ")
            .replacingOccurrences(of: #"["\s]+"#, with: " ", options: .regularExpression)
            .trimmingCharacters(in: .whitespaces)
        let cut = String(part.prefix(120)).trimmingCharacters(in: .whitespaces)
        return cut.isEmpty ? "CueDeck" : "CueDeck::" + cut
    }

    /// A file name from a deck name: letters, digits, spaces and dashes.
    public static func fileName(_ s: String, ext: String) -> String {
        let base = s.replacingOccurrences(of: #"[^\p{L}\p{N} _-]+"#, with: " ", options: .regularExpression)
            .replacingOccurrences(of: #"\s+"#, with: " ", options: .regularExpression).trimmingCharacters(in: .whitespaces)
        return String((base.isEmpty ? "CueDeck" : base).prefix(60)) + "." + ext
    }
}

// MARK: - xlsx

/// A minimal SpreadsheetML workbook (one sheet, shared strings, two styles) that Excel, Numbers,
/// LibreOffice, Google Sheets and Kahoot open.
public enum Xlsx {
    public enum Value: Hashable, Sendable { case text(String), number(Int) }
    public enum Style: Int, Sendable { case plain = 0, head = 1, note = 2 }
    public struct Cell: Hashable, Sendable {
        public let col: String
        public let value: Value
        public let style: Style
        public init(col: String, value: Value, style: Style = .plain) { self.col = col; self.value = value; self.style = style }
    }

    static func esc(_ s: String) -> String {
        let cleaned = String(String.UnicodeScalarView(s.unicodeScalars.filter { v in
            !(v.value < 0x20 && v.value != 0x09 && v.value != 0x0A && v.value != 0x0D) && v.value != 0xFFFE && v.value != 0xFFFF
        }))
        return cleaned.replacingOccurrences(of: "&", with: "&amp;").replacingOccurrences(of: "<", with: "&lt;")
            .replacingOccurrences(of: ">", with: "&gt;").replacingOccurrences(of: "\"", with: "&quot;")
    }

    public static func make(_ rows: [Int: [Cell]], cols: [(Int, Int, Int)] = [], sheetName: String = "Sheet1") -> Data {
        var strings: [String] = []
        var index: [String: Int] = [:]
        func si(_ s: String) -> Int {
            if let i = index[s] { return i }
            index[s] = strings.count; strings.append(s); return strings.count - 1
        }
        let nums = rows.keys.sorted()
        var lastCol = "A"
        var total = 0
        var sheetRows = ""
        for r in nums {
            var cells = ""
            for cell in rows[r] ?? [] {
                if case .text(let t) = cell.value, t.isEmpty { continue }
                if cell.col > lastCol { lastCol = cell.col }
                let s = cell.style == .plain ? "" : " s=\"\(cell.style.rawValue)\""
                switch cell.value {
                case .number(let n): cells += "<c r=\"\(cell.col)\(r)\"\(s)><v>\(n)</v></c>"
                case .text(let t): total += 1; cells += "<c r=\"\(cell.col)\(r)\"\(s) t=\"s\"><v>\(si(t))</v></c>"
                }
            }
            sheetRows += "<row r=\"\(r)\">\(cells)</row>"
        }
        let last = nums.last ?? 1
        let colsXml = cols.isEmpty ? "" : "<cols>" + cols.map { "<col min=\"\($0.0)\" max=\"\($0.1)\" width=\"\($0.2)\" customWidth=\"1\"/>" }.joined() + "</cols>"
        let ns = "http://schemas.openxmlformats.org/spreadsheetml/2006/main"
        let rel = "http://schemas.openxmlformats.org/officeDocument/2006/relationships"
        let head = "<?xml version=\"1.0\" encoding=\"UTF-8\" standalone=\"yes\"?>\n"
        let created = ISO8601DateFormatter().string(from: Date())
        var zip = ZipWriter()
        zip.add("[Content_Types].xml", head + "<Types xmlns=\"http://schemas.openxmlformats.org/package/2006/content-types\"><Default Extension=\"rels\" ContentType=\"application/vnd.openxmlformats-package.relationships+xml\"/><Default Extension=\"xml\" ContentType=\"application/xml\"/><Override PartName=\"/xl/workbook.xml\" ContentType=\"application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml\"/><Override PartName=\"/xl/worksheets/sheet1.xml\" ContentType=\"application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml\"/><Override PartName=\"/xl/sharedStrings.xml\" ContentType=\"application/vnd.openxmlformats-officedocument.spreadsheetml.sharedStrings+xml\"/><Override PartName=\"/xl/styles.xml\" ContentType=\"application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml\"/><Override PartName=\"/docProps/core.xml\" ContentType=\"application/vnd.openxmlformats-package.core-properties+xml\"/><Override PartName=\"/docProps/app.xml\" ContentType=\"application/vnd.openxmlformats-officedocument.extended-properties+xml\"/></Types>")
        zip.add("_rels/.rels", head + "<Relationships xmlns=\"http://schemas.openxmlformats.org/package/2006/relationships\"><Relationship Id=\"rId1\" Type=\"\(rel)/officeDocument\" Target=\"xl/workbook.xml\"/><Relationship Id=\"rId2\" Type=\"http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties\" Target=\"docProps/core.xml\"/><Relationship Id=\"rId3\" Type=\"\(rel)/extended-properties\" Target=\"docProps/app.xml\"/></Relationships>")
        zip.add("docProps/core.xml", head + "<cp:coreProperties xmlns:cp=\"http://schemas.openxmlformats.org/package/2006/metadata/core-properties\" xmlns:dc=\"http://purl.org/dc/elements/1.1/\" xmlns:dcterms=\"http://purl.org/dc/terms/\" xmlns:xsi=\"http://www.w3.org/2001/XMLSchema-instance\"><dc:creator>CueDeck</dc:creator><dcterms:created xsi:type=\"dcterms:W3CDTF\">\(created)</dcterms:created></cp:coreProperties>")
        zip.add("docProps/app.xml", head + "<Properties xmlns=\"http://schemas.openxmlformats.org/officeDocument/2006/extended-properties\"><Application>CueDeck</Application></Properties>")
        zip.add("xl/workbook.xml", head + "<workbook xmlns=\"\(ns)\" xmlns:r=\"\(rel)\"><sheets><sheet name=\"\(esc(sheetName))\" sheetId=\"1\" r:id=\"rId1\"/></sheets></workbook>")
        zip.add("xl/_rels/workbook.xml.rels", head + "<Relationships xmlns=\"http://schemas.openxmlformats.org/package/2006/relationships\"><Relationship Id=\"rId1\" Type=\"\(rel)/worksheet\" Target=\"worksheets/sheet1.xml\"/><Relationship Id=\"rId2\" Type=\"\(rel)/sharedStrings\" Target=\"sharedStrings.xml\"/><Relationship Id=\"rId3\" Type=\"\(rel)/styles\" Target=\"styles.xml\"/></Relationships>")
        zip.add("xl/styles.xml", head + "<styleSheet xmlns=\"\(ns)\"><fonts count=\"2\"><font><sz val=\"11\"/><name val=\"Calibri\"/><family val=\"2\"/></font><font><b/><sz val=\"11\"/><name val=\"Calibri\"/><family val=\"2\"/></font></fonts><fills count=\"2\"><fill><patternFill patternType=\"none\"/></fill><fill><patternFill patternType=\"gray125\"/></fill></fills><borders count=\"1\"><border><left/><right/><top/><bottom/><diagonal/></border></borders><cellStyleXfs count=\"1\"><xf numFmtId=\"0\" fontId=\"0\" fillId=\"0\" borderId=\"0\"/></cellStyleXfs><cellXfs count=\"3\"><xf numFmtId=\"0\" fontId=\"0\" fillId=\"0\" borderId=\"0\" xfId=\"0\"/><xf numFmtId=\"0\" fontId=\"1\" fillId=\"0\" borderId=\"0\" xfId=\"0\" applyFont=\"1\"/><xf numFmtId=\"0\" fontId=\"0\" fillId=\"0\" borderId=\"0\" xfId=\"0\"/></cellXfs><cellStyles count=\"1\"><cellStyle name=\"Normal\" xfId=\"0\" builtinId=\"0\"/></cellStyles></styleSheet>")
        zip.add("xl/worksheets/sheet1.xml", head + "<worksheet xmlns=\"\(ns)\" xmlns:r=\"\(rel)\"><dimension ref=\"A1:\(lastCol)\(last)\"/><sheetViews><sheetView workbookViewId=\"0\"/></sheetViews><sheetFormatPr defaultRowHeight=\"15\"/>\(colsXml)<sheetData>\(sheetRows)</sheetData></worksheet>")
        zip.add("xl/sharedStrings.xml", head + "<sst xmlns=\"\(ns)\" count=\"\(total)\" uniqueCount=\"\(strings.count)\">" + strings.map { "<si><t xml:space=\"preserve\">\(esc($0))</t></si>" }.joined() + "</sst>")
        return zip.finish()
    }
}

/// A zip archive with stored (uncompressed) entries: all an .xlsx needs.
public struct ZipWriter {
    private var data = Data()
    private var central = Data()
    private var count: UInt16 = 0

    public init() {}

    static let crcTable: [UInt32] = (0..<256).map { n -> UInt32 in
        var c = UInt32(n)
        for _ in 0..<8 { c = (c & 1) != 0 ? 0xEDB88320 ^ (c >> 1) : c >> 1 }
        return c
    }

    public static func crc32(_ d: Data) -> UInt32 {
        var c: UInt32 = 0xFFFFFFFF
        for b in d { c = crcTable[Int((c ^ UInt32(b)) & 0xFF)] ^ (c >> 8) }
        return c ^ 0xFFFFFFFF
    }

    public mutating func add(_ name: String, _ text: String) { add(name, Data(text.utf8)) }

    public mutating func add(_ name: String, _ body: Data) {
        let nameData = Data(name.utf8)
        let crc = Self.crc32(body)
        let offset = UInt32(data.count)
        let size = UInt32(body.count)
        // 1980-01-01 00:00, flags: UTF-8 names.
        let time: UInt16 = 0, date: UInt16 = 0x21, flags: UInt16 = 0x0800
        var local = Data()
        local.le32(0x04034b50); local.le16(20); local.le16(flags); local.le16(0); local.le16(time); local.le16(date)
        local.le32(crc); local.le32(size); local.le32(size); local.le16(UInt16(nameData.count)); local.le16(0)
        data += local + nameData + body
        var c = Data()
        c.le32(0x02014b50); c.le16(20); c.le16(20); c.le16(flags); c.le16(0); c.le16(time); c.le16(date)
        c.le32(crc); c.le32(size); c.le32(size); c.le16(UInt16(nameData.count)); c.le16(0); c.le16(0); c.le16(0); c.le16(0)
        c.le32(0); c.le32(offset)
        central += c + nameData
        count += 1
    }

    public func finish() -> Data {
        var out = data
        let start = UInt32(out.count)
        out += central
        var end = Data()
        end.le32(0x06054b50); end.le16(0); end.le16(0); end.le16(count); end.le16(count)
        end.le32(UInt32(central.count)); end.le32(start); end.le16(0)
        return out + end
    }
}

private extension Data {
    mutating func le16(_ v: UInt16) { Swift.withUnsafeBytes(of: v.littleEndian) { append(contentsOf: $0) } }
    mutating func le32(_ v: UInt32) { Swift.withUnsafeBytes(of: v.littleEndian) { append(contentsOf: $0) } }
}
