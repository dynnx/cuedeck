import Foundation

// "Teach me": a short animated lesson about one card, the Swift side of extension/lib/lesson.js.
// The on-device model writes a lesson script as data; the app plays it on its own: text,
// equations and diagrams animate scene by scene while the system voice reads the narration.
// Nothing is a generated video, and the offline lesson (no model at all) still works from the
// card itself. Pure: prompts, checking and repairing what the model wrote, arithmetic checks of
// worked steps, the offline lesson, the beat timeline and the cache key. lesson.js is the source
// of truth; tests/lesson.test.js and LessonTests.swift check the same cases.
//
// Lessons live only on this iPhone (Application Support/CueDeck/lessons.json): they never sync and
// never change when a card is due.

public enum SceneKind: String, Codable, CaseIterable, Sendable {
    case hook, explain, steps, example, visual, mistake, check, recap
}

public struct LessonStep: Hashable, Codable, Sendable {
    public var show: String
    public var say: String
    public init(show: String, say: String) { self.show = show; self.say = say }
}

public struct LessonScene: Hashable, Codable, Sendable {
    public var kind: SceneKind
    public var title: String
    public var say: String
    public var show: String
    public var steps: [LessonStep]
    public var visual: LessonVisual?
    /// iPhone only: a card's own diagram (the SVG it carries in `diagram`), for the offline lesson's
    /// picture scene. Cards on the iPhone keep the drawn SVG, not the visual data Chrome has.
    public var diagram: String
    public var question: String
    public var choices: [String]
    public var answer: String
    public var why: String

    public init(kind: SceneKind, title: String = "", say: String = "", show: String = "", steps: [LessonStep] = [],
                visual: LessonVisual? = nil, diagram: String = "", question: String = "", choices: [String] = [],
                answer: String = "", why: String = "") {
        self.kind = kind; self.title = title; self.say = say; self.show = show; self.steps = steps; self.visual = visual
        self.diagram = diagram; self.question = question; self.choices = choices; self.answer = answer; self.why = why
    }

    /// Has a picture to show.
    public var hasPicture: Bool { visual != nil || !diagram.isEmpty }
}

public struct Lesson: Hashable, Codable, Sendable {
    public var v: Int
    public var title: String
    public var scenes: [LessonScene]
    /// Made from the card alone, without the model.
    public var offline: Bool

    public init(title: String, scenes: [LessonScene], offline: Bool = false) {
        v = Lessons.version; self.title = title; self.scenes = scenes; self.offline = offline
    }
}

/// One narration: a scene with steps is one beat per step, a check is a question beat (waits for
/// an answer) and an answer beat.
public struct Beat: Hashable, Sendable {
    public var scene: Int
    public var step: Int
    public var say: String
    public var wait: Bool
}

/// A worked step whose math doesn't hold.
public struct MathProblem: Hashable, Sendable {
    public var scene: Int
    public var step: Int
    public var text: String
}

/// A practice problem like the lesson's ("Try one like it").
public struct LessonProblem: Hashable, Sendable {
    public var question: String
    public var answer: String
    public var steps: [LessonStep]
    public var problems: [MathProblem]
}

/// A voice the iPhone has, for ranking.
public struct VoiceInfo: Hashable, Sendable {
    public enum Quality: Int, Sendable { case standard = 0, enhanced = 1, premium = 2 }
    public var name: String
    public var identifier: String
    public var language: String
    public var quality: Quality
    public var isDefault: Bool
    public init(name: String, identifier: String = "", language: String, quality: Quality = .standard, isDefault: Bool = false) {
        self.name = name; self.identifier = identifier; self.language = language; self.quality = quality; self.isDefault = isDefault
    }
}

public enum Lessons {
    public static let version = 1
    public static let scenesMax = 9
    public static let stepsMax = 8
    public static let sceneKinds = SceneKind.allCases.map(\.rawValue)

    // MARK: - Prompts (the same text as lesson.js)

    public static let system = #"""
    You are a brilliant, warm tutor who makes short animated explainer lessons, like the best YouTube math and science teachers. You write the script; an app animates it on screen and a voice reads the narration.

    Write ONE lesson that teaches the student the card's material so they truly understand it and can do it themselves, in about 1 to 2 minutes of narration. Return JSON only, matching the schema.

    SCENES (4 to 8, in this order, skipping ones that don't fit):
    1. "hook": why this matters or a question that makes the student curious. One or two sentences.
    2. "explain": the core idea in plain words, building intuition before formulas.
    3. "steps" (a method, a derivation, a process) or "example" (a worked example with real numbers): "steps" holds the lines, one per step, each with its own narration. Show the work, never skip a step. 2 to 8 steps.
    4. "visual": only where a picture helps: a graph of the function, a flow of the process, a cycle, a timeline, a comparison. Fill "visual" (see its rules); otherwise every scene has {"kind":"none"} with empty strings and [] in "visual".
    5. "mistake": the most common mistake or misconception, and how to avoid it.
    6. "check": one multiple-choice question that tests understanding (not the card's exact wording). 3 or 4 "choices", "answer" is exactly one of them, "why" explains it in one or two sentences.
    7. "recap": the one thing to remember, in a sentence.

    FIELDS
    - "title": a short on-screen heading for the scene (2 to 6 words).
    - "say": the narration, spoken aloud: natural, friendly, short sentences, 1 to 3 per scene. Write math in words ("x squared plus 3"), never LaTeX or symbols the voice can't read.
    - "show": the few words or the formula on screen (under 25 words). Math in LaTeX inside \( … \), e.g. "\(a^2 + b^2 = c^2\)". Don't repeat the narration word for word; show the key words.
    - "steps": for "steps" and "example" scenes: [{"show": one line of work, in LaTeX when it's math, "say": what you do and why}], else [].
    - Worked math must be exactly right: every line must follow from the one before, and the arithmetic must check out. Use "=" only between equal things.
    - "question", "choices", "answer", "why": only in the "check" scene; elsewhere "" and [].
    - Stay true to the card. Add only standard, correct knowledge of the subject; when the card is a plain fact (a date, a word), teach the context and a memory trick instead of inventing detail.
    - Write in the card's language.
    """#

    public static func user(_ card: Card, deck: String = "", context: String = "", level: String = "") -> String {
        let lines = [
            deck.isEmpty ? "" : "Deck: \(deck)",
            "Card front (question): \(plainOf(card.front))",
            "Card back (answer): \(plainOf(card.back))",
            card.extra.isEmpty ? "" : "More on the card: \(plainOf(card.extra))",
            card.wrong.isEmpty ? "" : "Wrong answers students give: \(card.wrong.prefix(4).joined(separator: "; "))",
            context.isEmpty ? "" : "Where it came from (transcript or notes): \(String(context.prefix(2500)))",
            level.isEmpty ? "" : "The student: \(level)",
        ]
        return lines.filter { !$0.isEmpty }.joined(separator: "\n") + "\n\nWrite the lesson."
    }

    /// Asking the model to fix worked steps whose arithmetic is wrong.
    public static func repairUser(_ lesson: Lesson, _ problems: [MathProblem]) -> String {
        "This lesson has mistakes in its worked math:\n\(problems.map { "- " + $0.text }.joined(separator: "\n"))\n\nReturn the whole lesson again as JSON with every step correct. The lesson was:\n\(json(lesson))"
    }

    /// The lesson as the model's JSON shape (lesson.js's JSON.stringify of it).
    public static func json(_ lesson: Lesson) -> String {
        let scenes: [[String: Any]] = lesson.scenes.map { s in
            var o: [String: Any] = ["kind": s.kind.rawValue, "title": s.title, "say": s.say, "show": s.show,
                                    "steps": s.steps.map { ["show": $0.show, "say": $0.say] }]
            if let v = s.visual, let d = try? JSONEncoder().encode(v), let vo = try? JSONSerialization.jsonObject(with: d) { o["visual"] = vo }
            if s.kind == .check { o["question"] = s.question; o["choices"] = s.choices; o["answer"] = s.answer; o["why"] = s.why }
            return o
        }
        let o: [String: Any] = ["title": lesson.title, "scenes": scenes]
        guard let d = try? JSONSerialization.data(withJSONObject: o, options: [.sortedKeys, .withoutEscapingSlashes]) else { return "{}" }
        return String(decoding: d, as: UTF8.self)
    }

    // MARK: - Text helpers

    /// `.replace(/\s+/g, ' ').trim()`
    static func squash(_ s: String) -> String {
        s.replacingOccurrences(of: #"\s+"#, with: " ", options: .regularExpression).trimmingCharacters(in: .whitespaces)
    }

    static func re(_ s: String, _ pattern: String, _ template: String, ci: Bool = false) -> String {
        s.replacingOccurrences(of: pattern, with: template, options: ci ? [.regularExpression, .caseInsensitive] : .regularExpression)
    }

    /// `s.split(regex)`.
    static func split(_ s: String, _ pattern: String, caseInsensitive: Bool = false) -> [String] {
        guard let r = try? NSRegularExpression(pattern: pattern, options: caseInsensitive ? [.caseInsensitive] : []) else { return [s] }
        let ns = s as NSString
        var out: [String] = []
        var last = 0
        for m in r.matches(in: s, range: NSRange(location: 0, length: ns.length)) where m.range.length > 0 {
            out.append(ns.substring(with: NSRange(location: last, length: m.range.location - last)))
            last = m.range.location + m.range.length
        }
        out.append(ns.substring(from: last))
        return out
    }

    static let entities = ["amp": "&", "lt": "<", "gt": ">", "quot": "\"", "apos": "'", "nbsp": "\u{a0}", "#39": "'"]

    /// decodeEntities in util.js: named, decimal and hex entities.
    public static func decodeEntities(_ s: String) -> String {
        guard s.contains("&") else { return s }
        let r = try! NSRegularExpression(pattern: #"&(#x[0-9a-f]+|#\d+|[a-z]+\d*);"#, options: [.caseInsensitive])
        let ns = s as NSString
        var out = ""
        var last = 0
        for m in r.matches(in: s, range: NSRange(location: 0, length: ns.length)) {
            out += ns.substring(with: NSRange(location: last, length: m.range.location - last))
            last = m.range.location + m.range.length
            let e = ns.substring(with: m.range(at: 1))
            if e.hasPrefix("#") {
                let hex = e.dropFirst().lowercased().hasPrefix("x")
                let code = hex ? UInt32(e.dropFirst(2), radix: 16) : UInt32(e.dropFirst(), radix: 10)
                if let code, let u = Unicode.Scalar(code) { out += String(Character(u)) } else { out += ns.substring(with: m.range) }
            } else {
                out += entities[e.lowercased()] ?? ns.substring(with: m.range)
            }
        }
        return out + ns.substring(from: last)
    }

    /// stripHtml in util.js: sanitized first (so "a<b" stays text), then tags out.
    static func stripHtml(_ s: String) -> String {
        var t = CardHTML.sanitize(s)
        t = re(t, #"<br\s*/?>|</(?:td|th|li|tr|p|div)>"#, " ", ci: true)
        t = re(t, "<[^>]*>", "")
        return re(decodeEntities(t), " {2,}", " ").trimmingCharacters(in: .whitespaces)
    }

    /// Plain text of card HTML: line breaks kept, entities decoded.
    public static func plainOf(_ html: String) -> String {
        let s = re(html, #"<br\s*/?>"#, "\n", ci: true)
        return re(decodeEntities(stripHtml(s)), "[ \t]+", " ").trimmingCharacters(in: .whitespacesAndNewlines)
    }

    /// `String(v ?? '').replace(/\s+/g, ' ').trim().slice(0, max)`.
    static func str(_ v: Any?, _ max: Int = 400) -> String { String(squash(J.str(v)).prefix(max)) }

    /// HTML the model may have added comes out; LaTeX and plain text stay.
    static func clean(_ v: Any?, _ max: Int = 400) -> String { str(decodeEntities(stripHtml(J.str(v))), max) }

    // MARK: plain-text formulas → LaTeX (asciiMath in lesson.js)

    static let greek: [(String, String)] = [("π", "pi"), ("Δ", "Delta"), ("δ", "delta"), ("θ", "theta"), ("α", "alpha"), ("β", "beta"),
                                            ("γ", "gamma"), ("λ", "lambda"), ("μ", "mu"), ("ω", "omega"), ("σ", "sigma"), ("ρ", "rho"), ("φ", "phi")]
    static let mathFuncs: Set<String> = ["sin", "cos", "tan", "log", "ln", "exp", "sqrt", "max", "min"]

    /// Each match of `pattern`, replaced by `f(groups)` (only the first when `once`).
    static func sub(_ s: String, _ pattern: String, once: Bool = false, _ f: ([String]) -> String) -> String {
        guard let r = try? NSRegularExpression(pattern: pattern) else { return s }
        let ns = s as NSString
        var ms = r.matches(in: s, range: NSRange(location: 0, length: ns.length))
        if once { ms = Array(ms.prefix(1)) }
        var out = s as NSString
        for m in ms.reversed() {
            let g = (0..<m.numberOfRanges).map { m.range(at: $0).location == NSNotFound ? "" : ns.substring(with: m.range(at: $0)) }
            out = out.replacingCharacters(in: m.range, with: f(g)) as NSString
        }
        return out as String
    }

    static func has(_ s: String, _ pattern: String) -> Bool { s.range(of: pattern, options: .regularExpression) != nil }

    /// Plain-text math the model sometimes writes ("a = (v_f - v_i) / t") → \( LaTeX \), so the stage
    /// shows subscripts and fractions. Text that has LaTeX already, or reads as a sentence, stays.
    public static func asciiMath(_ t: String) -> String {
        if t.isEmpty || has(t, #"\\\(|\\\[|\$"#) { return t }
        guard let r = try? NSRegularExpression(pattern: #"^([^:]*:\s+)?([^:]*)$"#),
              let m = r.firstMatch(in: t, range: NSRange(location: 0, length: (t as NSString).length)) else { return t }
        let ns = t as NSString
        let lead = m.range(at: 1).location == NSNotFound ? "" : ns.substring(with: m.range(at: 1))
        let f = ns.substring(with: m.range(at: 2))
        guard has(f, #"^[A-Za-z0-9_\s=+\-−*×·/^().,√π²³'Δδθαβγλμωσρφ]+$"#) else { return t }
        guard has(f, "=") || has(f, #"[A-Za-z0-9)]_[A-Za-z0-9]|\^|²|³|√|\bsqrt\("#) else { return t }
        var prose = 0
        _ = sub(f, "[A-Za-z]{3,}") { g in if !mathFuncs.contains(g[0].lowercased()) { prose += 1 }; return g[0] }
        let words = f.split(whereSeparator: { $0.isWhitespace }).count
        if prose > 3 || words > 14 { return t }
        return "\(lead)\\(\(texOf(f.trimmingCharacters(in: .whitespaces)))\\)"
    }

    static func texOf(_ f: String) -> String {
        var s = re(f, #"\s+"#, " ").replacingOccurrences(of: "−", with: "-")
        s = re(s, "[*×·]", #" \\cdot "#).replacingOccurrences(of: "²", with: "^2").replacingOccurrences(of: "³", with: "^3")
        for (g, name) in greek { s = s.replacingOccurrences(of: g, with: "\\\(name) ") }
        s = re(s, #"(?:√|\bsqrt)\s*\(([^()]*)\)"#, #"\\sqrt{$1}"#)
        s = re(s, #"√\s*([A-Za-z0-9.]+)"#, #"\\sqrt{$1}"#)
        s = re(s, #"([A-Za-z0-9)])_([A-Za-z0-9]+)"#, "$1_{$2}")
        s = re(s, #"\^\(([^()]*)\)"#, "^{$1}")
        s = re(s, #"\^(-?[A-Za-z0-9.]+)"#, "^{$1}")
        s = sub(s, #"(?<![\\{A-Za-z])([A-Za-z]{2,})(?![A-Za-z}])"#) { g in
            mathFuncs.contains(g[1].lowercased()) ? "\\\(g[1].lowercased()) " : "\\text{\(g[1])}"
        }
        let names = greek.map(\.1).joined(separator: "|")
        let term = #"(\([^()]*\)|\\text\{[^}]*\}|\\sqrt\{[^}]*\}|-?(?:\\(?:"# + names + #") ?)?[A-Za-z0-9.]*[A-Za-z0-9.](?:_\{[^}]*\})?(?:\^\{[^}]*\})?|\\(?:"# + names + "))"
        let frac = term + #"\s*/\s*"# + term
        func bare(_ x: String) -> String { x.hasPrefix("(") && x.hasSuffix(")") ? String(x.dropFirst().dropLast()) : x }
        for _ in 0..<6 where has(s, frac) {
            s = sub(s, frac, once: true) { g in "\\frac{\(bare(g[1]))}{\(bare(g[2]))}" }
        }
        return squash(s)
    }

    /// The voice reads this: no LaTeX, no markdown.
    public static func speakable(_ v: Any?) -> String {
        var s = str(v, 900)
        s = re(s, #"\\\(|\\\)|\\\[|\\\]|\$\$?"#, "")
        s = re(s, #"\\frac\{([^}]*)\}\{([^}]*)\}"#, "$1 over $2")
        s = re(s, #"\\sqrt\{([^}]*)\}"#, "the square root of $1")
        s = re(s, #"\^2\b"#, " squared")
        s = re(s, #"\^3\b"#, " cubed")
        s = re(s, #"\^\{?([^}\s]+)\}?"#, " to the power $1")
        s = re(s, #"\\(times|cdot)"#, " times ")
        s = re(s, #"\\div"#, " divided by ")
        s = re(s, #"\\pm"#, " plus or minus ")
        s = re(s, #"\\(le|leq)\b"#, " is at most ")
        s = re(s, #"\\(ge|geq)\b"#, " is at least ")
        s = re(s, #"\\neq\b"#, " is not equal to ")
        s = re(s, #"\\pi\b"#, "pi")
        s = re(s, #"\\theta\b"#, "theta")
        s = re(s, #"\\[a-zA-Z]+"#, " ")
        s = re(s, "[{}]", "")
        s = re(s, #"\*\*|__|`"#, "")
        return squash(s)
    }

    /// LaTeX shown as plain text where there is no math renderer (choice buttons): \( \) dropped,
    /// \frac{a}{b} → a/b, x^2 → x², \times → ×. iPhone only.
    public static func inlineMath(_ s: String) -> String {
        guard s.contains("\\") || s.contains("^") else { return s }
        var t = re(s, #"\\\(|\\\)|\\\[|\\\]|\$\$?"#, "")
        for _ in 0..<3 { t = re(t, #"\\[dt]?frac\{([^{}]*)\}\{([^{}]*)\}"#, "$1/$2") }
        t = re(t, #"\\sqrt\{([^{}]*)\}"#, "√($1)")
        let sup: [Character: Character] = ["0": "⁰", "1": "¹", "2": "²", "3": "³", "4": "⁴", "5": "⁵", "6": "⁶", "7": "⁷", "8": "⁸", "9": "⁹", "-": "⁻", "n": "ⁿ", "x": "ˣ"]
        let r = try! NSRegularExpression(pattern: #"\^\{?([-0-9nx]+)\}?"#)
        let ns = t as NSString
        var out = ""
        var last = 0
        for m in r.matches(in: t, range: NSRange(location: 0, length: ns.length)) {
            out += ns.substring(with: NSRange(location: last, length: m.range.location - last))
            out += String(ns.substring(with: m.range(at: 1)).map { sup[$0] ?? $0 })
            last = m.range.location + m.range.length
        }
        t = out + ns.substring(from: last)
        for (a, b) in [(#"\\times"#, "×"), (#"\\cdot"#, "·"), (#"\\div"#, "÷"), (#"\\pm"#, "±"), (#"\\leq?\b"#, "≤"), (#"\\geq?\b"#, "≥"),
                       (#"\\neq?\b"#, "≠"), (#"\\approx"#, "≈"), (#"\\pi\b"#, "π"), (#"\\theta\b"#, "θ"), (#"\\infty"#, "∞"),
                       (#"\\(left|right)"#, ""), (#"\\[,;! ]"#, " ")] {
            t = re(t, a, b)
        }
        t = re(t, #"\\([a-zA-Z]+)"#, "$1")
        t = re(t, "[{}]", "")
        return squash(t)
    }

    // MARK: - Checking what came back

    /// The model's JSON (a String, Data, dictionary or array) → a lesson the player can trust, or nil.
    public static func normalize(_ raw: Any?, card: Card? = nil) -> Lesson? {
        guard var j = parse(raw) else { return nil }
        if let a = j as? [Any] { j = ["scenes": a] }
        guard let o = j as? [String: Any] else { return nil }
        let list = o["scenes"] as? [Any] ?? []
        var scenes: [LessonScene] = []
        for item in list {
            guard let s = item as? [String: Any] else { continue }
            let kind = SceneKind(rawValue: J.str(s["kind"])) ?? .explain
            var sc = LessonScene(kind: kind, title: clean(s["title"], 80), say: speakable(s["say"]), show: asciiMath(clean(s["show"], 400)))
            if let steps = s["steps"] as? [Any] {
                sc.steps = steps.compactMap { $0 as? [String: Any] }
                    .filter { !J.str($0["show"]).isEmpty || !J.str($0["say"]).isEmpty }
                    .prefix(stepsMax)
                    .map { LessonStep(show: asciiMath(clean($0["show"], 200)), say: speakable($0["say"])) }
            }
            if let v = s["visual"] as? [String: Any], !J.str(v["kind"]).isEmpty, J.str(v["kind"]) != "none" {
                sc.visual = LessonVisual.normalize(v)
            }
            if kind == .check {
                var choices: [String] = []
                for c in (s["choices"] as? [Any] ?? []) {
                    let t = clean(c, 160)
                    if !t.isEmpty && !choices.contains(t) { choices.append(t) }
                }
                choices = Array(choices.prefix(5))
                let answer = clean(s["answer"], 160)
                let bare = re(answer.lowercased(), #"^[a-d][).]\s*"#, "")
                let hit = choices.first { $0.lowercased() == answer.lowercased() }
                    ?? choices.first { !answer.isEmpty && $0.lowercased().hasPrefix(bare) }
                // A check without a right answer is worse than none.
                guard !clean(s["question"]).isEmpty, choices.count >= 2, let hit else { continue }
                sc.question = asciiMath(clean(s["question"], 300))
                sc.choices = choices.map(asciiMath)
                sc.answer = asciiMath(hit)
                sc.why = speakable(s["why"])
            }
            if sc.kind == .visual && sc.visual == nil { sc.kind = .explain }
            if (sc.kind == .steps || sc.kind == .example) && sc.steps.isEmpty { sc.kind = .explain }
            if sc.say.isEmpty && sc.show.isEmpty && sc.steps.isEmpty && sc.visual == nil && sc.kind != .check { continue }
            if sc.say.isEmpty { sc.say = speakable(sc.show.isEmpty ? sc.title : sc.show) }
            scenes.append(sc)
            if scenes.count >= scenesMax { break }
        }
        guard scenes.count >= 2 else { return nil }
        let title = clean(o["title"], 100)
        return Lesson(title: !title.isEmpty ? title : card.map { String(plainOf($0.front).prefix(80)) } ?? "Lesson", scenes: scenes)
    }

    /// A string (the first `{` to the last `}`), Data, or an already parsed object.
    static func parse(_ raw: Any?) -> Any? {
        if let d = raw as? Data { return parse(String(decoding: d, as: UTF8.self)) }
        guard let s = raw as? String else { return raw }
        var text = s
        if let a = s.firstIndex(of: "{"), let b = s.lastIndex(of: "}"), a < b { text = String(s[a...b]) }
        return try? JSONSerialization.jsonObject(with: Data(text.utf8))
    }

    // MARK: - Arithmetic checks

    /// LaTeX (or plain) math → the expression syntax MathExpr reads, with `v` as the variable; nil if it can't.
    public static func texToExpr(_ tex: String, _ v: String = "x") -> String? {
        var s = re(tex, #"\\\(|\\\)|\\\[|\\\]|\$"#, "")
        s = re(s, #"\\left|\\right|\\,|\\;|\\!|\\ "#, "")
        for _ in 0..<4 { s = re(s, #"\\[dt]?frac\{([^{}]*)\}\{([^{}]*)\}"#, "(($1)/($2))") }
        s = re(s, #"\\sqrt\{([^{}]*)\}"#, "sqrt($1)")
        s = re(s, #"\\(times|cdot)"#, "*")
        s = re(s, #"\\div"#, "/")
        s = re(s, #"\\pi"#, "pi")
        s = s.replacingOccurrences(of: "{", with: "(").replacingOccurrences(of: "}", with: ")")
        s = re(s, #"(\d),(\d{3})\b"#, "$1$2")
        s = s.replacingOccurrences(of: "−", with: "-")
        if s.range(of: #"\\[a-zA-Z]"#, options: .regularExpression) != nil { return nil }
        if v != "x" {
            if s.range(of: "x", options: .caseInsensitive) != nil { return nil }
            let e = NSRegularExpression.escapedPattern(for: v)
            s = re(s, #"\b"# + e + #"\b|"# + e + #"(?=[\d(])|(?<=[\d)])"# + e, "x")
        }
        let t = s.trimmingCharacters(in: .whitespaces)
        return t.isEmpty ? nil : t
    }

    static func evalAt(_ expr: String, _ x: Double) -> Double {
        guard let f = try? MathExpr.compile(expr) else { return .nan }
        let y = f(x)
        return y.isFinite ? y : .nan
    }

    static func near(_ a: Double, _ b: Double) -> Bool {
        abs(a - b) <= 1e-6 * max(1, abs(a), abs(b)) || (abs(a - b) < 0.006 && max(abs(a), abs(b)) < 1000)
    }

    /// A number as JavaScript prints it after rounding to 4 places: 56, 0.5, -1.25.
    static func round4(_ n: Double) -> String {
        let r = (n * 1e4).rounded(.toNearestOrAwayFromZero) / 1e4
        if r == r.rounded(), abs(r) < 1e15 { return String(Int(r)) }
        return String(r)
    }

    /// Worked steps whose math doesn't hold. Two checks, both only where the line is clearly math:
    /// - arithmetic: "3 \times 4 = 12", every side of a chain equal;
    /// - a solved equation: when the last line is "x = 4" (any one letter), every earlier equation in
    ///   that letter must hold at x = 4 (catches a wrong step in solving a linear equation).
    public static func mathProblems(_ lesson: Lesson) -> [MathProblem] { mathProblems(lesson.scenes.map(\.steps)) }

    public static func mathProblems(_ sceneSteps: [[LessonStep]]) -> [MathProblem] {
        var out: [MathProblem] = []
        let solRe = try! NSRegularExpression(pattern: #"^\s*(?:\\\()?\s*([a-zA-Z])\s*=\s*(-?\d+(?:\.\d+)?(?:\s*/\s*\d+)?)\s*(?:\\\))?\s*\.?$"#)
        let letterRe = try! NSRegularExpression(pattern: #"(?<![a-z])[a-z](?![a-z])"#, options: [.caseInsensitive])
        func letters(_ l: String) -> [String] {
            let e = texToExpr(re(l, #"\\[a-zA-Z]+"#, " ")) ?? ""
            let ns = e as NSString
            var seen: [String] = []
            for m in letterRe.matches(in: e, range: NSRange(location: 0, length: ns.length)) {
                let c = ns.substring(with: m.range)
                if c != "e" && !seen.contains(c) { seen.append(c) }
            }
            return seen
        }
        for (si, steps) in sceneSteps.enumerated() where !steps.isEmpty {
            let lines = steps.map(\.show)
            var sol: (v: String, x: Double)?
            for line in lines.reversed() {
                let ns = line as NSString
                if let m = solRe.firstMatch(in: line, range: NSRange(location: 0, length: ns.length)) {
                    sol = (ns.substring(with: m.range(at: 1)), evalAt(ns.substring(with: m.range(at: 2)).replacingOccurrences(of: " ", with: ""), 0))
                    break
                }
            }
            for (k, line) in lines.enumerated() {
                guard line.contains("="),
                      line.range(of: #"[<>≤≥]|\\(le|ge|approx|neq|ne)\b|≈"#, options: .regularExpression) == nil else { continue }
                let sides = re(line, #"\\\(|\\\)"#, "").components(separatedBy: "=")
                guard sides.count >= 2, !sides.contains(where: { $0.trimmingCharacters(in: .whitespaces).isEmpty }) else { continue }
                let vs = letters(line)
                if vs.isEmpty {
                    let vals = sides.map { p in texToExpr(p).map { evalAt($0, 0) } ?? .nan }
                    if vals.contains(where: \.isNaN) { continue }
                    if vals.contains(where: { !near($0, vals[0]) }) {
                        let parts = zip(sides, vals).map { "\($0.trimmingCharacters(in: .whitespaces)) is \(round4($1))" }
                        out.append(MathProblem(scene: si, step: k, text: "\"\(line)\" is not true: \(parts.joined(separator: ", "))."))
                    }
                    continue
                }
                if let sol, vs.count == 1, vs[0] == sol.v, sol.x.isFinite {
                    let vals = sides.map { p in texToExpr(p, sol.v).map { evalAt($0, sol.x) } ?? .nan }
                    if vals.contains(where: \.isNaN) { continue }
                    if vals.contains(where: { !near($0, vals[0]) }) {
                        out.append(MathProblem(scene: si, step: k, text: "\"\(line)\" does not hold for \(sol.v) = \(round4(sol.x)), the answer the steps reach."))
                    }
                }
            }
        }
        return out
    }

    // MARK: - Without the model

    static let clozeRe = #"\{\{c\d+::(.*?)(::.*?)?\}\}"#

    /// A lesson from the card alone (no Apple Intelligence, or when it fails): the question, the
    /// answer with the card's extra and diagram, a check question from the card's wrong answers (or
    /// other cards' answers), and the recap. Plain, but it works for every card with no setup.
    public static func offline(_ card: Card, pool: [String] = [], deck: String = "") -> Lesson {
        let cloze = card.type == .cloze
        let q = plainOf(cloze ? re(card.front, clozeRe, "___") : card.front)
        let a: String
        if cloze {
            let r = try! NSRegularExpression(pattern: clozeRe)
            let ns = card.front as NSString
            a = r.matches(in: card.front, range: NSRange(location: 0, length: ns.length))
                .map { plainOf(ns.substring(with: $0.range(at: 1))) }.joined(separator: ", ")
        } else {
            a = plainOf(card.back)
        }
        let extra = plainOf(card.extra)
        var scenes = [
            LessonScene(kind: .hook, title: deck.isEmpty ? "The question" : deck, say: speakable("Here's the question. \(q)"), show: q),
            LessonScene(kind: .explain, title: "The answer", say: speakable("The answer: \(a)."), show: a),
        ]
        if !extra.isEmpty {
            scenes.append(LessonScene(kind: .explain, title: "Why", say: speakable(extra), show: String(extra.prefix(220))))
        }
        // Cards on the iPhone carry their diagram drawn (SVG), not as data.
        let diagram = CardHTML.sanitizeDiagram(card.diagram).trimmingCharacters(in: .whitespacesAndNewlines)
        if !diagram.isEmpty {
            scenes.append(LessonScene(kind: .visual, title: diagramTitle(card.diagram) ?? "Picture it", say: "Here it is as a picture.", diagram: diagram))
        }
        var wrong: [String] = []
        for w in card.wrong + pool.filter({ !$0.isEmpty && $0.lowercased() != a.lowercased() }) {
            if !w.isEmpty && w.lowercased() != a.lowercased() && !wrong.contains(w) { wrong.append(w) }
        }
        wrong = Array(wrong.prefix(3))
        if !wrong.isEmpty && a.utf16.count <= 160 {
            let choices = ([a] + wrong).enumerated()
                .sorted { (hash($0.element) % 997, $0.offset) < (hash($1.element) % 997, $1.offset) }
                .map(\.element)
            scenes.append(LessonScene(kind: .check, title: "Your turn", say: "Your turn. Which one is right?", question: q, choices: choices,
                                      answer: a, why: speakable(answerLine(a))))
        }
        let stem = q.hasSuffix("?") ? String(q.dropLast()) : q
        scenes.append(LessonScene(kind: .recap, title: "Remember", say: speakable("Remember: \(stem): \(endStop(a))"), show: a))
        return Lesson(title: String(q.prefix(80)), scenes: scenes, offline: true)
    }

    /// The caption of a drawn diagram (`<figcaption>`), else its label.
    static func diagramTitle(_ html: String) -> String? {
        for p in [#"<figcaption[^>]*>([\s\S]*?)</figcaption>"#, #"aria-label="([^"]+)""#] {
            if let r = try? NSRegularExpression(pattern: p, options: [.caseInsensitive]),
               let m = r.firstMatch(in: html, range: NSRange(location: 0, length: (html as NSString).length)) {
                let t = plainOf((html as NSString).substring(with: m.range(at: 1)))
                if !t.isEmpty { return String(t.prefix(80)) }
            }
        }
        return nil
    }

    // MARK: - Playing

    /// The lesson as beats, one narration each: a scene with steps is one beat per step (lines appear
    /// one at a time), a check is a question beat (waits for an answer) and an answer beat.
    public static func beats(_ lesson: Lesson) -> [Beat] {
        var out: [Beat] = []
        for (i, sc) in lesson.scenes.enumerated() {
            if !sc.steps.isEmpty {
                if !sc.say.isEmpty { out.append(Beat(scene: i, step: -1, say: sc.say, wait: false)) }
                for (k, st) in sc.steps.enumerated() {
                    out.append(Beat(scene: i, step: k, say: st.say.isEmpty ? speakable(st.show) : st.say, wait: false))
                }
            } else if sc.kind == .check {
                out.append(Beat(scene: i, step: 0, say: sc.say.isEmpty ? "Your turn." : sc.say, wait: true))
                out.append(Beat(scene: i, step: 1, say: sc.why.isEmpty ? answerLine(sc.answer) : sc.why, wait: false))
            } else {
                out.append(Beat(scene: i, step: 0, say: sc.say, wait: false))
            }
        }
        return out
    }

    /// Seconds a beat takes to read at `rate` (when there's no voice, or to show progress).
    public static func beatSeconds(_ say: String, rate: Double = 1) -> Double {
        let words = say.split(whereSeparator: { $0.isWhitespace }).count
        return max(2.2, (Double(words) / 2.6) / rate + 0.6)
    }

    public static func lessonSeconds(_ lesson: Lesson, rate: Double = 1) -> Double {
        beats(lesson).reduce(0) { $0 + beatSeconds($1.say, rate: rate) }
    }

    /// FNV-1a over UTF-16 units, as util.js's hash.
    public static func hash(_ s: String) -> UInt32 {
        var h: UInt32 = 0x811c9dc5
        for u in s.utf16 { h = (h ^ UInt32(u)) &* 0x01000193 }
        return h
    }

    /// The cache key: a lesson stays with the card until its text changes. Same as Chrome's.
    public static func key(_ card: Card) -> String {
        "\(card.id):\(String(hash("\(card.front)\u{0}\(card.back)\u{0}\(card.extra)"), radix: 36))"
    }

    /// Voices that sound good first: premium, enhanced and Siri voices, in the lesson's language;
    /// the novelty and Eloquence voices last. lesson.js's rankVoices, plus the quality iOS reports.
    public static func rankVoices(_ voices: [VoiceInfo], language: String = "en") -> [VoiceInfo] {
        let lang = language.isEmpty ? "en" : language.lowercased().replacingOccurrences(of: "_", with: "-")
        let base = lang.split(separator: "-").first.map(String.init) ?? "en"
        func score(_ v: VoiceInfo) -> Int {
            var s = 0
            let n = "\(v.name) \(v.identifier)"
            let vl = v.language.lowercased().replacingOccurrences(of: "_", with: "-")
            if vl.hasPrefix(base) { s += 100 }
            if vl == lang { s += 6 }
            if n.range(of: "natural|neural|premium|enhanced|siri", options: [.regularExpression, .caseInsensitive]) != nil { s += 40 }
            s += v.quality == .premium ? 30 : v.quality == .enhanced ? 20 : 0
            if n.range(of: "google", options: .caseInsensitive) != nil { s += 30 }
            if n.range(of: "samantha|daniel|karen|moira|ava|zoe|evan|aria|jenny|guy", options: [.regularExpression, .caseInsensitive]) != nil { s += 12 }
            // By name: iOS identifiers say "compact" for every ordinary voice, so only the name
            // counts here, and the identifier only for Eloquence and the novelty voices.
            if v.name.range(of: "compact|eloquence|espeak|bad news|bells|boing|bubbles|cellos|whisper|zarvox|trinoids|organ|albert|jester|superstar|wobble|fred|junior|ralph|kathy|grandma|grandpa|rocko|shelley|flo|eddy|reed|sandy",
                            options: [.regularExpression, .caseInsensitive]) != nil
                || v.identifier.range(of: "eloquence|speech\\.synthesis", options: [.regularExpression, .caseInsensitive]) != nil { s -= 60 }
            if v.isDefault { s += 5 }
            return s
        }
        return voices.enumerated().sorted { (score($1.element), -$1.offset) < (score($0.element), -$0.offset) }.map(\.element)
    }

    // MARK: - "One like it" and the tutor

    public static let problemSystem = #"""
    You write practice problems for a student who just watched a lesson. Write ONE new problem like the lesson's (same skill, different numbers or a different example), at the same level. "question": the problem (math in LaTeX inside \( … \)). "answer": the final answer, short. "steps": the full worked solution, one line per step: {"show": the line, LaTeX for math, "say": what you do, in plain spoken words}. The math must be exactly right. Return JSON only.
    """#

    public static func problemUser(_ lesson: Lesson, _ card: Card, avoid: [String] = []) -> String {
        let steps = lesson.scenes.flatMap { $0.steps.map(\.show) }.joined(separator: " | ")
        return "The lesson: \(lesson.title)\nThe card: \(plainOf(card.front)) → \(plainOf(card.back))\nThe lesson's steps: \(steps.isEmpty ? "(none)" : steps)\n"
            + (avoid.isEmpty ? "" : "Don't repeat these: \(avoid.joined(separator: " | "))\n") + "Write the problem."
    }

    public static func normalizeProblem(_ raw: Any?) -> LessonProblem? {
        guard let j = parse(raw) as? [String: Any] else { return nil }
        let steps = (j["steps"] as? [Any] ?? []).compactMap { $0 as? [String: Any] }.filter { !J.str($0["show"]).isEmpty }
            .prefix(stepsMax).map { LessonStep(show: clean($0["show"], 200), say: speakable($0["say"])) }
        var p = LessonProblem(question: clean(j["question"], 400), answer: clean(j["answer"], 160), steps: Array(steps), problems: [])
        guard !p.question.isEmpty, !p.answer.isEmpty else { return nil }
        p.problems = mathProblems([p.steps])
        return p
    }

    /// "Try one like it" as a lesson the player can play: the problem, the worked steps, the answer.
    public static func lesson(from p: LessonProblem) -> Lesson {
        var scenes = [LessonScene(kind: .hook, title: "Try one like it", say: speakable("Try this one yourself first. \(p.question)"), show: p.question)]
        if !p.steps.isEmpty { scenes.append(LessonScene(kind: .example, title: "Worked out", say: "Here's how it goes.", steps: p.steps)) }
        scenes.append(LessonScene(kind: .recap, title: "The answer", say: speakable("The answer is \(p.answer)."), show: p.answer))
        return Lesson(title: String(plainOf(p.question).prefix(80)), scenes: scenes)
    }

    public static let tutorSystem = #"""
    You are a patient tutor. The student is watching a short lesson and asks a question about it. Answer in 1 to 4 short sentences a voice can read aloud (math in words, no LaTeX, no lists, no markdown), as JSON {"answer": "…"}. Be correct; if the question is off topic, answer briefly and steer back. If they seem confused, give a simpler explanation or a tiny example.
    """#

    public struct ChatLine: Hashable, Sendable {
        public var mine: Bool
        public var text: String
        public init(mine: Bool, text: String) { self.mine = mine; self.text = text }
    }

    public static func tutorUser(_ lesson: Lesson, _ card: Card, history: [ChatLine], question: String, related: [Card] = []) -> String {
        let said = lesson.scenes.map { s in ([s.title, s.say] + s.steps.map(\.show)).filter { !$0.isEmpty }.joined(separator: " ") }
            .joined(separator: " / ")
        var lines = ["Lesson: \(lesson.title)", "Card: \(plainOf(card.front)) → \(plainOf(card.back))",
                     "What the lesson says: \(String(said.prefix(related.isEmpty ? 3000 : 2000)))"]
        if !related.isEmpty { lines.append("Other cards in this deck (the student may ask about these too):\n" + cardList(related, 1200)) }
        for m in history.suffix(6) { lines.append("\(m.mine ? "Student" : "Tutor"): \(m.text)") }
        lines += ["Student: \(question)", "Tutor:"]
        return lines.joined(separator: "\n")
    }

    public static let deckTutorSystem = #"""
    You are a patient tutor helping a student study a deck of flashcards. Answer their question in 1 to 5 short sentences a voice can read aloud (math in words, no LaTeX, no lists, no markdown), as JSON {"answer": "…"}. Use the cards; if a card looks wrong, say so and give the right fact. Be correct; if the cards don't cover it, answer from what you know and say the deck doesn't cover it.
    """#

    /// A question about a whole deck: the cards most related to it (the model's context is small).
    public static func deckTutorUser(deck: String, cards: [Card], history: [ChatLine], question: String) -> String {
        let pick = related(to: ([question] + history.suffix(2).map(\.text)).joined(separator: " "), in: cards, limit: 30)
        var lines = ["Deck: \(deck) (\(cards.count) cards)", "Cards most related to the question:\n" + cardList(pick, 2600)]
        for m in history.suffix(6) { lines.append("\(m.mine ? "Student" : "Tutor"): \(m.text)") }
        lines += ["Student: \(question)", "Tutor:"]
        return lines.joined(separator: "\n")
    }

    /// The cards sharing the most words with `text`, best first (then deck order).
    public static func related(to text: String, in cards: [Card], limit: Int) -> [Card] {
        func words(_ s: String) -> Set<String> {
            Set(s.lowercased().split(whereSeparator: { !$0.isLetter && !$0.isNumber }).map(String.init).filter { $0.count > 2 })
        }
        let q = words(text)
        let scored = cards.enumerated().map { i, c in (words(plainOf(c.front) + " " + plainOf(c.back)).intersection(q).count, i, c) }
        return scored.sorted { $0.0 != $1.0 ? $0.0 > $1.0 : $0.1 < $1.1 }.prefix(limit).map(\.2)
    }

    static func cardList(_ cards: [Card], _ max: Int) -> String {
        var out = ""
        for c in cards {
            let line = "- \(String(plainOf(c.front).prefix(160))) → \(String(plainOf(c.back).prefix(200)))\n"
            if out.count + line.count > max { break }
            out += line
        }
        return out.trimmingCharacters(in: .newlines)
    }

    /// The tutor's reply as plain spoken text (the model may wrap it in JSON or markdown anyway).
    public static func tutorText(_ raw: String) -> String {
        var t = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        if let o = try? JSONSerialization.jsonObject(with: Data(t.utf8)) as? [String: Any] {
            let a = [o["answer"], o["reply"], o["text"]].map { J.str($0) }.first { !$0.isEmpty }
            if let a { t = a }
        }
        return String(speakable(t).prefix(900))
    }
}

/// "It's Paris." for a short answer; a sentence is said as it is, with one full stop (lesson.js answerLine).
public func endStop(_ s: String) -> String {
    let t = s.trimmingCharacters(in: .whitespacesAndNewlines)
    guard let last = t.last else { return t }
    return ".!?…".contains(last) ? t : t + "."
}
public func answerLine(_ a: String) -> String {
    let t = a.trimmingCharacters(in: .whitespacesAndNewlines)
    let words = t.split(whereSeparator: { $0.isWhitespace }).count
    if words <= 5, let last = t.last, !".!?".contains(last) { return "It's \(t)." }
    return "The answer: \(endStop(t))"
}
