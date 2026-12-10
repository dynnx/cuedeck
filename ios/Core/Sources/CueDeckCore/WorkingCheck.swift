import Foundation

/// Checks the working a card shows for a calculated answer, like the extension's
/// lib/quality.js arithmeticProblem: every pure-number step in "extra"
/// ("a = (19000 − 8000)/25 = 440 m/s²") must add up, and the working must end at the
/// answer on the back. The on-device model slips on arithmetic, so a card that fails gets
/// the "check-answer" tag instead of being trusted.
public enum WorkingCheck {
    /// A description of what doesn't add up, or nil when the card's arithmetic checks out
    /// (or there is nothing to check).
    public static func problem(back: String, extra: String) -> String? {
        var last: Value?
        var approx = false
        for line in lines(extra) {
            let isApprox = line.contains("≈")
            let parts = line.replacingOccurrences(of: "≈", with: "=").components(separatedBy: "=")
            guard parts.count >= 2 else { continue }
            // A unit is read only on the last side of a line that computes a named quantity
            // ("a = … = 440 m/s²"), so "2x = 6" never reads x as a unit.
            let named = parts[0].rangeOfCharacter(from: .decimalDigits) == nil
            var prev: Value?
            for (i, p) in parts.enumerated() {
                guard let v = value(p, unitOK: named && i == parts.count - 1) else { prev = nil; continue }
                if let a = prev, !close(a, v, approx: isApprox) {
                    return "In the working, \(a.src) comes to \(fmt(a.v)), not \(v.src)."
                }
                prev = v; last = v; approx = isApprox
            }
        }
        if let l = last, let b = backValue(back), !close(l, b, approx: approx) {
            return "The working ends at \(fmt(l.v)), but the answer says \(fmt(b.v))."
        }
        return nil
    }

    /// A question with numbers and a number for an answer, but no working in "extra".
    public static func missingWorking(front: String, back: String, extra: String) -> Bool {
        guard !plain(extra).contains("=") else { return false }
        let nums = plain(front).matches(of: #/\d[\d,]*(?:\.\d+)?/#).count
        return nums >= 2 && backValue(back) != nil
    }

    // MARK: - Reading

    struct Value { var v: Double; var dec: Int; var src: String }

    static let units: Set<String> = Set(("m s ms kg g mg km cm mm nm um µm h hr hrs min mins sec secs l ml mol n kn j kj w kw kwh pa kpa hz v a ohm ohms ω c °c °f ° k % "
        + "mph kph ft lb lbs cal kcal ev mi yd in oz gal rad deg years year yr yrs days day weeks months seconds second minutes minute hours hour "
        + "meters meter metres metre grams gram kilograms newtons newton joules joule watts watt liters liter litres litre moles volts amps dollars cents units $ € £")
        .split(separator: " ").map(String.init))

    /// HTML without tags, with LaTeX turned into plain arithmetic ("\frac{a}{b}" → "(a)/(b)").
    static func plain(_ html: String) -> String {
        var s = html
        for (a, b) in [("\\(", " "), ("\\)", " "), ("\\[", " "), ("\\]", " "), ("&nbsp;", " "), ("&amp;", "&"), ("{,}", ","),
                       ("\\times", "*"), ("\\cdot", "*"), ("\\div", "/"), ("\\left", ""), ("\\right", ""), ("\\,", " "), ("\\ ", " "), ("\\!", ""),
                       ("−", "-"), ("–", "-"), ("×", "*"), ("·", "*"), ("÷", "/"), ("²", "^2"), ("³", "^3"), ("\\approx", "≈"), ("\\%", "%"), ("\\$", "$")] {
            s = s.replacingOccurrences(of: a, with: b)
        }
        s = s.replacingOccurrences(of: #"\\(?:text|mathrm|operatorname)\s*\{([^{}]*)\}"#, with: " $1 ", options: .regularExpression)
        s = s.replacingOccurrences(of: #"\\[dt]?frac\s*\{([^{}]*)\}\s*\{([^{}]*)\}"#, with: "(($1)/($2))", options: .regularExpression)
        s = s.replacingOccurrences(of: #"\\sqrt\s*\{([^{}]*)\}"#, with: "sqrt($1)", options: .regularExpression)
        s = s.replacingOccurrences(of: #"_\{[^{}]*\}|_[A-Za-z0-9]"#, with: "_", options: .regularExpression)
        s = s.replacingOccurrences(of: "{", with: "(").replacingOccurrences(of: "}", with: ")")
        return s.replacingOccurrences(of: "\\", with: " ")
    }

    static func lines(_ html: String) -> [String] {
        let marked = html.replacingOccurrences(of: #"<br\s*/?>|</(?:li|p|div|tr|td)>"#, with: "\n", options: [.regularExpression, .caseInsensitive])
            .replacingOccurrences(of: #"<[^>]*>"#, with: " ", options: .regularExpression)
        return plain(marked).components(separatedBy: "\n")
    }

    static func decimals(_ s: String) -> Int {
        guard let dot = s.firstIndex(of: ".") else { return 0 }
        return s[s.index(after: dot)...].prefix { $0.isNumber }.count
    }

    /// One side of an "=": plain arithmetic, or (when `unitOK`) a number followed by a unit.
    static func value(_ raw: String, unitOK: Bool) -> Value? {
        var s = raw.replacingOccurrences(of: #"(\d),(?=\d{3}\b)"#, with: "$1", options: .regularExpression)
            .trimmingCharacters(in: .whitespaces)
        guard s.rangeOfCharacter(from: .decimalDigits) != nil else { return nil }
        let src = s.replacingOccurrences(of: " ", with: "")
        if src.replacingOccurrences(of: "sqrt", with: "").range(of: #"[A-Za-z°%$€£µω_]"#, options: .regularExpression) == nil {
            var p = Arith(src)
            guard let v = p.parse(), v.isFinite else { return nil }
            let literal = src.range(of: #"^-?(?:\d+\.?\d*|\.\d+)$"#, options: .regularExpression) != nil
            return Value(v: v, dec: literal ? decimals(src) : 12, src: tidy(src))
        }
        guard unitOK else { return nil }
        s = s.replacingOccurrences(of: "$", with: " $ ").trimmingCharacters(in: .whitespaces)
        guard let m = s.firstMatch(of: #/^\$?\s*(-?(?:\d+\.?\d*|\.\d+))\s*(.+)$/#) else { return nil }
        let tokens = String(m.2).lowercased().split(whereSeparator: { " /*^()·.-0123456789".contains($0) }).map(String.init)
        guard !tokens.isEmpty, tokens.allSatisfy({ units.contains($0) }), let v = Double(m.1) else { return nil }
        return Value(v: v, dec: decimals(String(m.1)), src: String(m.1))
    }

    static func backValue(_ back: String) -> Value? {
        var s = lines(back).joined(separator: " ").trimmingCharacters(in: .whitespaces)
        s = s.replacingOccurrences(of: #"^(?:about|approximately|approx\.?|≈|=)\s*|[.;]\s*$"#, with: "", options: [.regularExpression, .caseInsensitive])
            .trimmingCharacters(in: .whitespaces)
        guard !s.isEmpty, s.count <= 40 else { return nil }
        return value(s, unitOK: true)
    }

    static func close(_ a: Value, _ b: Value, approx: Bool) -> Bool {
        let tol = max(1e-9 * max(abs(a.v), abs(b.v), 1), 0.5 * pow(10, -Double(min(a.dec, b.dec))) + 1e-12, approx ? 0.01 * abs(b.v) : 0)
        return abs(a.v - b.v) <= tol
    }

    static func fmt(_ v: Double) -> String {
        let r = (v * 1e6).rounded() / 1e6
        return r == r.rounded() && abs(r) < 1e15 ? String(Int64(r)) : String(r)
    }

    /// "((19000-8000)/(25))" → "(19000-8000)/25" for messages.
    static func tidy(_ src: String) -> String {
        var s = src
        for _ in 0..<4 { s = s.replacingOccurrences(of: #"\((-?[\d.]+)\)"#, with: "$1", options: .regularExpression) }
        while s.first == "(" && s.last == ")" {
            var d = 0, wraps = true
            for c in s.dropLast() { d += c == "(" ? 1 : c == ")" ? -1 : 0; if d == 0 { wraps = false; break } }
            guard wraps else { break }
            s = String(s.dropFirst().dropLast())
        }
        return s
    }

    /// Numbers, + − * / ^, parentheses and sqrt(…); nil for anything else.
    struct Arith {
        let c: [Character]
        var i = 0
        init(_ s: String) { c = Array(s) }
        mutating func parse() -> Double? {
            guard let v = expr(), i == c.count else { return nil }
            return v
        }
        mutating func eat(_ ch: Character) -> Bool { if i < c.count && c[i] == ch { i += 1; return true }; return false }
        mutating func expr() -> Double? {
            guard var v = term() else { return nil }
            while true {
                if eat("+") { guard let b = term() else { return nil }; v += b }
                else if eat("-") { guard let b = term() else { return nil }; v -= b }
                else { return v }
            }
        }
        mutating func term() -> Double? {
            guard var v = unary() else { return nil }
            while true {
                if eat("*") { guard let b = unary() else { return nil }; v *= b }
                else if eat("/") { guard let b = unary() else { return nil }; v /= b }
                else if i < c.count && c[i] == "(" { guard let b = power() else { return nil }; v *= b } // 2(3)
                else { return v }
            }
        }
        mutating func unary() -> Double? {
            if eat("-") { return unary().map { -$0 } }
            if eat("+") { return unary() }
            return power()
        }
        mutating func power() -> Double? {
            guard let b = atom() else { return nil }
            if eat("^") { guard let e = unary() else { return nil }; return pow(b, e) }
            return b
        }
        mutating func atom() -> Double? {
            if eat("(") { guard let v = expr(), eat(")") else { return nil }; return v }
            if c[i...].starts(with: "sqrt") { i += 4; return atom().map { $0.squareRoot() } }
            let start = i
            while i < c.count && (c[i].isNumber || c[i] == ".") { i += 1 }
            return i > start ? Double(String(c[start..<i])) : nil
        }
    }
}
