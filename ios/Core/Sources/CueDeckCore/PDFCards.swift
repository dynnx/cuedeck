import Foundation

// Making cards from a PDF on the iPhone: the pure parts (text cleanup, chunking, the offline
// definition cards, duplicate removal, tidying the model's cards). Reading the PDF (PDFKit,
// Vision) and the on-device model live in the app.

/// One PDF page's text. `number` is the page number in the PDF (1-based).
public struct PageText: Hashable, Sendable {
    public let number: Int
    public var text: String
    public init(number: Int, text: String) { self.number = number; self.text = text }
}

public enum PDFText {
    /// Removes running headers and footers that repeat across pages, page-number lines and
    /// line-end hyphenation, and joins wrapped lines into paragraphs. Page numbers are kept.
    public static func clean(_ pages: [PageText]) -> [PageText] {
        let lines = pages.map { p in
            p.text.replacingOccurrences(of: "\r\n", with: "\n").replacingOccurrences(of: "\r", with: "\n")
                .components(separatedBy: "\n").map { $0.trimmingCharacters(in: .whitespaces) }
        }
        let repeated = runningLines(lines)
        return zip(pages, lines).map { page, ls in
            var ls = ls
            stripEdges(&ls, repeated: repeated)
            return PageText(number: page.number, text: paragraphs(ls))
        }
    }

    /// The edge lines to drop: lines in the top or bottom `edge` lines of a page whose shape
    /// (digits ignored) shows up on at least half of the pages (and at least 2).
    static let edge = 3
    static func runningLines(_ pages: [[String]]) -> Set<String> {
        guard pages.count >= 2 else { return [] }
        var seen: [String: Int] = [:]
        for ls in pages {
            let body = ls.filter { !$0.isEmpty }
            let edges = Set(body.prefix(edge).map(shape) + body.suffix(edge).map(shape))
            for e in edges where !e.isEmpty { seen[e, default: 0] += 1 }
        }
        let need = max(2, Int((Double(pages.count) * 0.5).rounded(.up)))
        return Set(seen.filter { $0.value >= need }.map(\.key))
    }

    /// A line with its numbers made generic, so "Calculus I · page 3" matches "Calculus I · page 4".
    static func shape(_ line: String) -> String {
        line.lowercased().replacingOccurrences(of: #"\d+"#, with: "#", options: .regularExpression)
            .replacingOccurrences(of: #"\s+"#, with: " ", options: .regularExpression)
            .trimmingCharacters(in: .whitespaces)
    }

    static let pageNumber = try! NSRegularExpression(
        pattern: #"^(?:[-–—·•|\s]*)(?:(?:page|p\.|pg\.?|seite|página|pagina)\s*)?(?:\d{1,4}|[ivxlcdm]{1,7})(?:\s*(?:of|/|von|de)\s*\d{1,4})?(?:[-–—·•|\s]*)$"#,
        options: [.caseInsensitive])

    static func isPageNumber(_ line: String) -> Bool {
        let r = NSRange(line.startIndex..., in: line)
        return pageNumber.firstMatch(in: line, range: r) != nil
    }

    static func stripEdges(_ ls: inout [String], repeated: Set<String>) {
        func drop(_ l: String) -> Bool { !l.isEmpty && (repeated.contains(shape(l)) || isPageNumber(l)) }
        // Top: look at the first few non-empty lines; bottom likewise.
        for _ in 0..<2 {
            var n = 0, i = 0
            while i < ls.count && n < edge {
                if ls[i].isEmpty { i += 1; continue }
                if drop(ls[i]) { ls.remove(at: i) } else { n += 1; i += 1 }
            }
            ls.reverse()
        }
    }

    static let listStart = try! NSRegularExpression(pattern: #"^(?:[•▪◦‣∙·*–-]\s|\(?\d{1,2}[.)]\s|\(?[a-z][.)]\s)"#)

    /// Lines → paragraphs: a blank line or a list item starts a new one; "exam-\nple" → "example".
    static func paragraphs(_ ls: [String]) -> String {
        var paras: [String] = []
        var cur = ""
        func flush() { if !cur.isEmpty { paras.append(cur) }; cur = "" }
        for l in ls {
            if l.isEmpty { flush(); continue }
            let isItem = listStart.firstMatch(in: l, range: NSRange(l.startIndex..., in: l)) != nil
            if isItem { flush(); cur = l; continue }
            if cur.isEmpty { cur = l; continue }
            // A short line with no closing punctuation before a capitalised line is a heading.
            if isHeading(cur), l.first?.isUppercase == true { flush(); cur = l; continue }
            if let last = cur.last, last == "-" || last == "\u{00AD}",
               cur.dropLast().last?.isLetter == true, l.first?.isLowercase == true {
                cur = String(cur.dropLast()) + l
            } else {
                cur += " " + l
            }
        }
        flush()
        return paras.joined(separator: "\n\n")
    }

    static func isHeading(_ s: String) -> Bool {
        guard s.count <= 60, let last = s.last else { return false }
        if ".,;:!?-–—(".contains(last) { return false }
        return s.split(separator: " ").count <= 8
    }

    /// The pages with too little text to read (a scan without a text layer).
    public static func needsOCR(_ text: String) -> Bool {
        text.filter { $0.isLetter }.count < 20
    }

    /// A title from the PDF's metadata or file name: "calc_notes-week3.pdf" → "calc notes week3".
    public static func title(metadata: String?, fileName: String) -> String {
        if let m = metadata?.trimmingCharacters(in: .whitespacesAndNewlines), m.count >= 3,
           !m.lowercased().hasPrefix("microsoft word"), !m.lowercased().hasSuffix(".pdf"), m.lowercased() != "untitled" {
            return m
        }
        var name = fileName.replacingOccurrences(of: #"\.pdf$"#, with: "", options: [.regularExpression, .caseInsensitive])
        name = name.replacingOccurrences(of: #"[_]+|(?<=\w)-(?=\w)"#, with: " ", options: .regularExpression)
        name = name.replacingOccurrences(of: #"\s+"#, with: " ", options: .regularExpression).trimmingCharacters(in: .whitespaces)
        return name.isEmpty ? "PDF notes" : name
    }
}

// MARK: - Chunks for the model

public struct TextChunk: Hashable, Sendable {
    public let pages: ClosedRange<Int>
    /// The text with "[Page n]" markers before each page's part.
    public let text: String
    public var words: Int { text.split(whereSeparator: \.isWhitespace).count }
}

public enum Chunker {
    /// Splits pages into chunks of at most `maxChars` characters, breaking between pages, then
    /// between paragraphs, then between sentences. Each piece is marked with its page.
    public static func chunks(_ pages: [PageText], maxChars: Int) -> [TextChunk] {
        let limit = max(400, maxChars)
        var pieces: [(page: Int, text: String)] = []
        for p in pages {
            for part in split(p.text, limit: limit - 20) where !part.isEmpty { pieces.append((p.number, part)) }
        }
        var out: [TextChunk] = []
        var text = "", first = 0, last = 0, lastPage = -1
        func flush() {
            if !text.isEmpty { out.append(TextChunk(pages: first...last, text: text)) }
            text = ""; lastPage = -1
        }
        for piece in pieces {
            let marker = piece.page == lastPage ? "" : "[Page \(piece.page)]\n"
            let add = (text.isEmpty ? "" : "\n\n") + marker + piece.text
            if !text.isEmpty && text.count + add.count > limit { flush() }
            if text.isEmpty { first = piece.page; text = "[Page \(piece.page)]\n" + piece.text } else { text += add }
            last = piece.page; lastPage = piece.page
        }
        flush()
        return out
    }

    static func split(_ text: String, limit: Int) -> [String] {
        let t = text.trimmingCharacters(in: .whitespacesAndNewlines)
        if t.count <= limit { return [t] }
        var out: [String] = []
        var cur = ""
        for para in t.components(separatedBy: "\n\n") {
            let units = para.count <= limit ? [para] : sentences(para, limit: limit)
            for u in units {
                if !cur.isEmpty && cur.count + u.count + 2 > limit { out.append(cur); cur = "" }
                cur += (cur.isEmpty ? "" : "\n\n") + u
            }
        }
        if !cur.isEmpty { out.append(cur) }
        return out
    }

    static func sentences(_ para: String, limit: Int) -> [String] {
        var out: [String] = []
        var cur = ""
        para.enumerateSubstrings(in: para.startIndex..., options: .bySentences) { s, _, _, _ in
            guard let s else { return }
            if !cur.isEmpty && cur.count + s.count > limit { out.append(cur.trimmingCharacters(in: .whitespaces)); cur = "" }
            if s.count > limit {
                // One enormous "sentence" (a table or formula dump): hard wrap.
                var rest = Substring(s)
                while rest.count > limit { out.append(String(rest.prefix(limit))); rest = rest.dropFirst(limit) }
                cur = String(rest)
            } else {
                cur += s
            }
        }
        if !cur.trimmingCharacters(in: .whitespaces).isEmpty { out.append(cur.trimmingCharacters(in: .whitespaces)) }
        return out
    }
}

// MARK: - How many cards

public enum CardAmount: String, CaseIterable, Identifiable, Sendable {
    case fewer, normal, more
    public var id: String { rawValue }
    public var label: String { ["fewer": "Fewer", "normal": "Normal", "more": "More"][rawValue]! }

    /// Cards to ask for from a chunk of `words` words.
    public func target(words: Int) -> Int {
        let (per, cap): (Int, Int) = switch self { case .fewer: (220, 4); case .normal: (120, 7); case .more: (75, 10) }
        return min(cap, max(1, Int((Double(words) / Double(per)).rounded())))
    }
}

// MARK: - Offline cards: definition sentences

public enum DefinitionCards {
    static let stopTerms: Set<String> = ["it", "this", "that", "these", "those", "there", "here", "he", "she", "they", "we",
                                         "you", "i", "which", "what", "who", "one", "each", "all", "some", "such", "so",
                                         "then", "now", "and", "but", "or", "if", "when", "where", "how", "why", "the answer",
                                         "the result", "the following", "the reason", "the goal", "the idea", "the point",
                                         "the problem", "the question", "the main idea", "the key", "the first", "the second"]

    // "X is/are/means/refers to/is defined as Y" (term hidden) and "Y is called/known as X" (name hidden).
    static let defines = try! NSRegularExpression(
        pattern: #"^((?:the |a |an )?[^\s,;:()]+(?: [^\s,;:()]+){0,5}?) (is defined as|are defined as|is defined to be|refers to|refer to|means|is|are) (.{12,})$"#,
        options: [.caseInsensitive])
    static let called = try! NSRegularExpression(
        pattern: #"^(.{12,}?),? (?:is|are) (?:called|known as|named|termed) (?:an? |the )?([^\s,;:()]+(?: [^\s,;:()]+){0,4})$"#,
        options: [.caseInsensitive])

    /// Simple cloze cards from definition sentences ("X is …", "X means …", "… is called X").
    /// Used when the on-device model is off or unavailable.
    public static func make(_ pages: [PageText], limit: Int = 40) -> [DraftCard] {
        var out: [DraftCard] = []
        var terms = Set<String>()
        for p in pages {
            for s in sentences(p.text) {
                guard let card = card(from: s, page: p.number) else { continue }
                let key = card.term.lowercased()
                guard !terms.contains(key) else { continue }
                terms.insert(key)
                out.append(card.draft)
                if out.count >= limit { return out }
            }
        }
        return out
    }

    static func sentences(_ text: String) -> [String] {
        var out: [String] = []
        for para in text.components(separatedBy: "\n\n") {
            let flat = para.replacingOccurrences(of: #"\s+"#, with: " ", options: .regularExpression)
            flat.enumerateSubstrings(in: flat.startIndex..., options: .bySentences) { s, _, _, _ in
                if let s { out.append(s.trimmingCharacters(in: .whitespaces)) }
            }
        }
        return out
    }

    static func card(from raw: String, page: Int) -> (term: String, draft: DraftCard)? {
        var s = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        guard s.count >= 25, s.count <= 280, s.hasSuffix("."), !s.contains("?"), !s.contains("{{") else { return nil }
        // Drop a leading list marker or "Definition:" label.
        s = s.replacingOccurrences(of: #"^(?:[•▪◦*–-]\s*|\(?\d{1,2}[.)]\s*|(?:definition|def\.?|note)\s*\d*[.:]\s*)"#, with: "",
                                   options: [.regularExpression, .caseInsensitive])
        let body = String(s.dropLast()) // without the final period
        let r = NSRange(body.startIndex..., in: body)
        if let m = called.firstMatch(in: body, range: r), let a = Range(m.range(at: 1), in: body), let b = Range(m.range(at: 2), in: body) {
            let name = String(body[b])
            guard goodTerm(name), body[a].split(separator: " ").count >= 3 else { return nil }
            let front = String(body[..<b.lowerBound]) + "{{c1::\(esc(name))}}" + String(body[b.upperBound...]) + "."
            return (name, DraftCard(type: .cloze, front: escOutside(front), page: page))
        }
        if let m = defines.firstMatch(in: body, range: r), let a = Range(m.range(at: 1), in: body), let c = Range(m.range(at: 3), in: body) {
            var term = String(body[a])
            let def = String(body[c])
            // "The derivative" → hide "derivative", keep the article outside the gap.
            var article = ""
            if let art = term.range(of: #"^(?:the|a|an) "#, options: [.regularExpression, .caseInsensitive]) {
                article = String(term[art]); term = String(term[art.upperBound...])
            }
            guard goodTerm(term), goodDefinition(def) else { return nil }
            let rest = String(body[a.upperBound...])
            let front = escOutside(article) + "{{c1::\(esc(term))}}" + escOutside(rest) + "."
            return (term, DraftCard(type: .cloze, front: front, page: page))
        }
        return nil
    }

    static func goodTerm(_ t: String) -> Bool {
        let words = t.split(separator: " ")
        guard (1...6).contains(words.count), t.count >= 2, t.count <= 60 else { return false }
        if stopTerms.contains(t.lowercased()) || stopTerms.contains(String(words[0]).lowercased()) { return false }
        // Not a number, a variable alone or a pronoun phrase.
        if t.range(of: #"^[\d\W]+$"#, options: .regularExpression) != nil { return false }
        if words.count == 1 && t.count == 1 { return false }
        return t.first?.isLetter == true
    }

    static func goodDefinition(_ d: String) -> Bool {
        let words = d.split(separator: " ")
        guard words.count >= 3 else { return false }
        // "is not …", "is shown …", "is also …" read as descriptions, not definitions.
        let first = words[0].lowercased()
        return !["not", "shown", "given", "also", "very", "true", "false", "used", "important", "easy", "hard", "zero", "equal"].contains(first)
    }

    static func esc(_ s: String) -> String { CardPage.esc(s).replacingOccurrences(of: "}}", with: "} }") }
    static func escOutside(_ s: String) -> String {
        // Escape HTML but keep an existing cloze untouched.
        guard let r = s.range(of: #"\{\{c1::[\s\S]*?\}\}"#, options: .regularExpression) else { return CardPage.esc(s) }
        return CardPage.esc(String(s[..<r.lowerBound])) + String(s[r]) + CardPage.esc(String(s[r.upperBound...]))
    }
}

// MARK: - Cleaning the model's cards

public enum CardCleanup {
    static let imperative = ["find", "compute", "evaluate", "solve", "differentiate", "integrate", "simplify", "show", "explain",
                             "state", "name", "give", "prove", "determine", "calculate", "define", "describe", "sketch",
                             "write", "express", "use", "list", "identify", "compare", "derive", "factor", "rewrite", "convert"]

    /// Fixes small slips and drops cards that can't work: empty answers, clozes without a gap,
    /// statements on the front of a question card, "0" or "Extra:" junk.
    public static func tidy(_ c: DraftCard) -> DraftCard? {
        var c = c
        func clean(_ s: String) -> String {
            var t = s.trimmingCharacters(in: .whitespacesAndNewlines)
            t = t.replacingOccurrences(of: #"^(?:front|back|answer|extra|hint|question)\s*:\s*"#, with: "", options: [.regularExpression, .caseInsensitive])
            t = t.trimmingCharacters(in: CharacterSet(charactersIn: " \"“”„'").union(.whitespacesAndNewlines))
            if ["0", "-", "—", "n/a", "none", "null"].contains(t.lowercased()) { return "" }
            return t
        }
        c.front = clean(c.front); c.back = clean(c.back); c.hint = clean(c.hint); c.extra = clean(c.extra)
        c.tags = Array(c.tags.map { $0.lowercased().replacingOccurrences(of: " ", with: "-") }.filter { !$0.isEmpty && $0.count <= 30 }.prefix(3))
        guard !c.front.isEmpty else { return nil }
        let lowered = CardPage.plain(c.front + " " + c.back).lowercased()
        if lowered.range(of: #"\b(?:the|this) (?:document|passage|excerpt|pdf|author)\b|\b(?:in|from|according to) (?:the|this|these) (?:text|notes|lecture notes|slides)\b"#,
                          options: .regularExpression) != nil { return nil }
        if c.type == .cloze || c.front.contains("{{c") {
            if c.front.range(of: #"\{\{c\d+::"#, options: .regularExpression) == nil {
                // A cloze with no gap: usable as a question only if it has an answer.
                guard !c.back.isEmpty, isQuestion(c.front) else { return nil }
                c.type = .basic
            } else {
                c.type = .cloze
            }
        } else {
            guard !c.back.isEmpty, isQuestion(c.front) else { return nil }
            if c.type == .reversed { c.type = .basic }
        }
        // A hint that gives the answer away is worse than none.
        if !c.hint.isEmpty {
            let answer = c.type == .cloze ? clozeAnswers(c.front) : [CardPage.plain(c.back)]
            let h = CardPage.plain(c.hint).lowercased()
            if answer.contains(where: { let a = $0.lowercased(); return a.count >= 2 && h.contains(a) }) { c.hint = "" }
        }
        return c
    }

    static func isQuestion(_ front: String) -> Bool {
        let p = CardPage.plain(front).trimmingCharacters(in: .whitespaces)
        if p.hasSuffix("?") { return true }
        let first = p.split(separator: " ").first.map { $0.lowercased().trimmingCharacters(in: .punctuationCharacters) } ?? ""
        return imperative.contains(first)
    }

    static func clozeAnswers(_ front: String) -> [String] {
        let ns = front as NSString
        return Cloze.re.matches(in: front, range: NSRange(location: 0, length: ns.length)).map { CardPage.plain(ns.substring(with: $0.range(at: 2))) }
    }
}

// MARK: - Duplicates across chunks

public enum CardDedup {
    static func words(_ c: DraftCard) -> Set<String> {
        let text = CardPage.plain(c.front).lowercased()
        let ws = text.components(separatedBy: CharacterSet.alphanumerics.inverted).filter { $0.count > 2 || Int($0) != nil }
        return Set(ws)
    }

    /// Keeps the first of cards whose fronts share most of their words (or are identical).
    public static func unique(_ cards: [DraftCard], threshold: Double = 0.8) -> [DraftCard] {
        var kept: [(DraftCard, Set<String>)] = []
        for c in cards {
            let w = words(c)
            let dup = kept.contains { k in
                if CardPage.plain(k.0.front).lowercased() == CardPage.plain(c.front).lowercased() { return true }
                guard !w.isEmpty, !k.1.isEmpty else { return false }
                let j = Double(w.intersection(k.1).count) / Double(w.union(k.1).count)
                return j >= threshold
            }
            if !dup { kept.append((c, w)) }
        }
        return kept.map(\.0)
    }
}

// MARK: - Math material

public enum MathDetect {
    static let title = try! NSRegularExpression(pattern: #"\b(calculus|pre-?calculus|algebra|derivatives?|integrals?|integration|differentiation|differential equations?|limits?|trigonometry|geometry|statistics|probability|physics|kinematics|mechanics|thermodynamics|linear algebra|matri(?:x|ces)|vectors?|polynomials?|logarithms?|equations?|math|maths|mathematics|stoichiometry)\b"#, options: [.caseInsensitive])
    static let words = try! NSRegularExpression(pattern: #"\b(derivatives?|integrals?|integrate|differentiate|limits?|approaches|squared|square roots?|exponents?|polynomials?|numerators?|denominators?|asymptotes?|slopes?|tangent|theorem|lemma|proof|equations?|variables?|coefficients?|chain rule|power rule|product rule|quotient rule|sine|cosine|logarithm|radians?|vectors?|matri(?:x|ces)|velocity|acceleration)\b|[=^√∫∑π≤≥→]|\bx\s*[\^²³]|\d\s*[+\-*/]\s*\d"#, options: [.caseInsensitive])

    /// Lecture notes or textbook pages about math or science problem solving (the extension's
    /// "Math & problem solving" mode).
    public static func isMath(title t: String, text: String) -> Bool {
        if title.firstMatch(in: t, range: NSRange(t.startIndex..., in: t)) != nil { return true }
        let sample = String(text.prefix(30000))
        let n = sample.split(whereSeparator: \.isWhitespace).count
        guard n >= 60 else { return false }
        let hits = words.numberOfMatches(in: sample, range: NSRange(sample.startIndex..., in: sample))
        return hits >= 12 && Double(hits) / Double(n) >= 0.035
    }
}
