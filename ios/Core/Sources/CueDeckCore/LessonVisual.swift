import Foundation

// The diagram data a lesson's "visual" scene carries, and the safe expression parser plots and
// the math checks use: Swift ports of normalizeVisual and compileExpr in extension/lib/visuals.js.
// Drawing stays in visuals.js (the app runs renderVisual from the Safari extension it carries);
// this side only decides what is usable, with the same rules, so a lesson drops the same diagrams
// on both sides.

public struct VisualItem: Hashable, Codable, Sendable {
    public var label: String
    public var value: String
    public var group: String
    public init(label: String, value: String = "", group: String = "") { self.label = label; self.value = value; self.group = group }
}

public struct LessonVisual: Hashable, Codable, Sendable {
    public var kind: String
    public var title: String
    public var x: String
    public var y: String
    public var expr: String
    public var range: String
    public var items: [VisualItem]

    public init(kind: String, title: String = "", x: String = "", y: String = "", expr: String = "", range: String = "", items: [VisualItem] = []) {
        self.kind = kind; self.title = title; self.x = x; self.y = y; self.expr = expr; self.range = range; self.items = items
    }

    public static let kinds = ["none", "bar", "line", "plot", "flow", "cycle", "timeline", "tree", "venn", "parts"]
    public static let labels = ["bar": "Bar chart", "line": "Line chart", "plot": "Graph", "flow": "Flow", "cycle": "Cycle",
                                "timeline": "Timeline", "tree": "Tree", "venn": "Venn diagram", "parts": "Parts of a whole"]
    static let markerGroups = ["point", "hole", "tangent", "secant", "area", "asymptote"]
    static let markerAliases = ["dot": "point", "open": "hole", "limit": "hole", "removable": "hole", "slope": "tangent", "shade": "area",
                                "shaded": "area", "integral": "area", "vertical": "asymptote", "va": "asymptote"]

    /// The diagram as JSON (for renderVisual).
    public var json: String {
        (try? JSONEncoder().encode(self)).map { String(decoding: $0, as: UTF8.self) } ?? "{}"
    }

    /// A short text version (visualText), for VoiceOver and when the diagram can't be drawn.
    public var text: String {
        let head = title.isEmpty ? "" : "\(title): "
        switch kind {
        case "plot": return "\(head)y = \(expr)"
        case "flow": return head + items.map(\.label).joined(separator: " → ")
        case "cycle": return head + (items + items.prefix(1)).map(\.label).joined(separator: " → ")
        case "venn":
            func g(_ k: String) -> String { items.filter { $0.group == k }.map(\.label).joined(separator: ", ") }
            return "\(head)\(x): \(g("x")); both: \(g("both")); \(y): \(g("y"))"
        case "tree":
            return "\(title): " + LessonVisual.treeOf(self).map { $0.label + ($0.kids.isEmpty ? "" : " (\($0.kids.joined(separator: ", ")))") }.joined(separator: ", ")
        case "line":
            return head + LessonVisual.groupBy(items).map { ($0.name.isEmpty ? "" : $0.name + ": ") + $0.items.map { "\($0.label) \($0.value)" }.joined(separator: ", ") }.joined(separator: "; ")
        default: return head + items.map { $0.value.isEmpty ? $0.label : "\($0.label) \($0.value)" }.joined(separator: ", ")
        }
    }

    // MARK: Checking (normalizeVisual)

    /// `String(v).replace(/<[^>]*>/g, '').replace(/\s+/g, ' ').trim().slice(0, n)`.
    static func str(_ v: Any?, _ n: Int = 80) -> String {
        let s = J.str(v).replacingOccurrences(of: "<[^>]*>", with: "", options: .regularExpression)
        return String(Lessons.squash(s).prefix(n))
    }

    /// "1,200.5 kg" → 1200.5, "3,5" → 3.5, "−4" → -4, "45%" → 45. NaN when there is no number.
    public static func parseNum(_ s: String) -> Double {
        var t = s.replacingOccurrences(of: "[−–]", with: "-", options: .regularExpression)
            .replacingOccurrences(of: #"\s"#, with: "", options: .regularExpression)
        if t.range(of: #"^-?\d{1,3}(,\d{3})+(\.\d+)?"#, options: .regularExpression) != nil {
            t = t.replacingOccurrences(of: ",", with: "")
        } else {
            t = t.replacingOccurrences(of: #"^(-?\d+),(\d{1,2})(?!\d)"#, with: "$1.$2", options: .regularExpression)
        }
        guard let r = t.range(of: #"-?\d*\.?\d+([eE]-?\d+)?"#, options: .regularExpression) else { return .nan }
        return Double(t[r]) ?? .nan
    }

    static func cleanItems(_ raw: Any?, _ max: Int) -> [VisualItem] {
        let list = raw as? [Any] ?? []
        return Array(list.compactMap { $0 as? [String: Any] }
            .map { VisualItem(label: str($0["label"], 60), value: str($0["value"], 80), group: str($0["group"], 60)) }
            .filter { !$0.label.isEmpty || !$0.value.isEmpty }
            .prefix(max))
    }

    /// A model's description → a clean visual, or nil when it is empty, unknown or unusable.
    public static func normalize(_ raw: Any?) -> LessonVisual? {
        guard let o = raw as? [String: Any] else { return nil }
        let kind = J.str(o["kind"]).lowercased().trimmingCharacters(in: .whitespaces)
        guard kinds.contains(kind), kind != "none" else { return nil }
        var v = LessonVisual(kind: kind, title: str(o["title"], 90), x: str(o["x"], 50), y: str(o["y"], 50),
                             expr: str(o["expr"], 160), range: str(o["range"], 40))
        switch kind {
        case "bar":
            v.items = cleanItems(o["items"], 10).filter { !$0.label.isEmpty && parseNum($0.value).isFinite }
            return v.items.count >= 2 ? v : nil
        case "parts":
            v.items = cleanItems(o["items"], 6).filter { !$0.label.isEmpty && parseNum($0.value) > 0 }
            return v.items.count >= 2 ? v : nil
        case "line":
            v.items = cleanItems(o["items"], 80).filter { !$0.label.isEmpty && parseNum($0.value).isFinite }
            let series = groupBy(v.items)
            return series.count >= 1 && series.count <= 4 && series.contains { $0.items.count >= 2 } ? v : nil
        case "plot":
            v.expr = v.expr.replacingOccurrences(of: #"^\s*(?:[a-zA-Z]\s*\(\s*[xX]\s*\)|[yY])\s*=\s*"#, with: "", options: .regularExpression)
            let fns = Array(v.expr.components(separatedBy: ";").map { $0.trimmingCharacters(in: .whitespaces) }.filter { !$0.isEmpty }.prefix(3))
            guard !fns.isEmpty, fns.allSatisfy({ (try? MathExpr.compile($0)) != nil }) else { return nil }
            v.expr = fns.joined(separator: "; ")
            v.items = Array(cleanItems(o["items"], 12)
                .map { VisualItem(label: $0.label, value: $0.value, group: markerGroup($0.group)) }
                .filter { !$0.group.isEmpty && markerAt($0) != nil }
                .prefix(4))
            return v
        case "flow", "timeline", "cycle":
            v.items = cleanItems(o["items"], kind == "cycle" ? 7 : 8).filter { !$0.label.isEmpty }
            return v.items.count >= (kind == "cycle" ? 3 : 2) ? v : nil
        case "tree":
            v.items = cleanItems(o["items"], 24).filter { !$0.label.isEmpty }
            guard !v.title.isEmpty else { return nil }
            return treeOf(v).count >= 2 ? v : nil
        case "venn":
            let base = v
            v.items = cleanItems(o["items"], 14).filter { !$0.label.isEmpty }
                .map { VisualItem(label: $0.label, value: $0.value, group: vennGroup($0.group, base)) }
                .filter { !$0.group.isEmpty }
            let used = Set(v.items.map(\.group))
            return !v.x.isEmpty && !v.y.isEmpty && used.count >= 2 ? v : nil
        default:
            return nil
        }
    }

    static func groupBy(_ items: [VisualItem]) -> [(name: String, items: [VisualItem])] {
        var out: [(name: String, items: [VisualItem])] = []
        var at: [String: Int] = [:]
        for it in items {
            if at[it.group] == nil { at[it.group] = out.count; out.append((it.group, [])) }
            out[at[it.group]!].items.append(it)
        }
        return out
    }

    static func vennGroup(_ g: String, _ v: LessonVisual) -> String {
        let s = g.lowercased().trimmingCharacters(in: .whitespaces)
        if ["both", "shared", "common", "overlap", "x and y", "x&y"].contains(s) { return "both" }
        if s == "x" || s == "a" || s == v.x.lowercased() { return "x" }
        if s == "y" || s == "b" || s == v.y.lowercased() { return "y" }
        return ""
    }

    static func treeOf(_ v: LessonVisual) -> [(label: String, kids: [String])] {
        let root = v.title.lowercased()
        var top: [(label: String, kids: [String])] = []
        var byLabel: [String: Int] = [:]
        for it in v.items {
            let p = it.group.lowercased()
            if p.isEmpty || p == root, byLabel[it.label.lowercased()] == nil, top.count < 5 {
                byLabel[it.label.lowercased()] = top.count
                top.append((it.label, []))
            }
        }
        for it in v.items {
            if let i = byLabel[it.group.lowercased()], it.label.lowercased() != it.group.lowercased(), top[i].kids.count < 4 {
                top[i].kids.append(it.label)
            }
        }
        return top
    }

    static func markerGroup(_ g: String) -> String {
        let s = g.lowercased().trimmingCharacters(in: .whitespaces)
        return markerGroups.contains(s) ? s : markerAliases[s] ?? ""
    }

    /// A constant expression's value ("pi/2" → 1.5707…), NaN when it isn't one.
    static func constOf(_ s: String) -> Double {
        guard let f = try? MathExpr.compile(s.replacingOccurrences(of: "∞", with: "inf")) else { return .nan }
        let a = f(0.37), b = f(1.91)
        return a.isFinite && a == b ? a : .nan
    }

    static func markerAt(_ m: VisualItem) -> [Double]? {
        if m.group == "secant" || m.group == "area" { return parseRange(m.value).map { [$0.0, $0.1] } }
        let a = constOf(m.value)
        return a.isFinite ? [a] : nil
    }

    /// "-3 to 3", "-2pi..2pi", "[0, 10]" → (lo, hi). Each end may be a constant expression.
    static func parseRange(_ r: String) -> (Double, Double)? {
        let t = r.replacingOccurrences(of: #"[\[\]()]"#, with: " ", options: .regularExpression)
            .replacingOccurrences(of: "−", with: "-").trimmingCharacters(in: .whitespaces)
        let parts = Lessons.split(t, #"\s*(?:\.\.\.?|\bto\b|,|…|–|—|;|\s-\s)\s*"#, caseInsensitive: true).filter { !$0.isEmpty }
        guard parts.count == 2, let fa = try? MathExpr.compile(parts[0]), let fb = try? MathExpr.compile(parts[1]) else { return nil }
        let a = fa(0), b = fb(0)
        return a.isFinite && b.isFinite && b > a ? (a, b) : nil
    }
}

// MARK: - Safe expressions (compileExpr)

/// A small recursive-descent parser: numbers, x, + - * / ^, parentheses, implicit multiplication
/// ("2x", "3(x+1)", "x sin(x)"), pi, e and common functions. The same grammar as compileExpr.
public enum MathExpr {
    public struct Bad: Error {}

    indirect enum Node {
        case num(Double), x
        case add(Node, Node), sub(Node, Node), mul(Node, Node), div(Node, Node), pow(Node, Node), neg(Node)
        case fn(String, Node)

        func eval(_ v: Double) -> Double {
            switch self {
            case .num(let n): return n
            case .x: return v
            case .add(let a, let b): return a.eval(v) + b.eval(v)
            case .sub(let a, let b): return a.eval(v) - b.eval(v)
            case .mul(let a, let b): return a.eval(v) * b.eval(v)
            case .div(let a, let b): return a.eval(v) / b.eval(v)
            case .pow(let a, let b): return jsPow(a.eval(v), b.eval(v))
            case .neg(let a): return -a.eval(v)
            case .fn(let name, let a): return MathExpr.funcs[name]!(a.eval(v))
            }
        }
    }

    /// Math.pow: NaN ** 0 is 1, 1 ** NaN is NaN (Foundation's pow says 1).
    static func jsPow(_ a: Double, _ b: Double) -> Double {
        if b.isNaN { return .nan }
        if a.magnitude == 1 && b.isInfinite { return .nan }
        return Foundation.pow(a, b)
    }

    static let funcs: [String: (Double) -> Double] = [
        "sin": sin, "cos": cos, "tan": tan, "asin": asin, "acos": acos, "atan": atan,
        "sinh": sinh, "cosh": cosh, "tanh": tanh,
        "sqrt": { $0.squareRoot() }, "abs": { $0.magnitude }, "exp": exp, "ln": log, "log": log10, "log10": log10, "log2": log2,
        "floor": { $0.rounded(.down) }, "ceil": { $0.rounded(.up) }, "round": { ($0 + 0.5).rounded(.down) },
        "sign": { $0.isNaN ? .nan : $0 > 0 ? 1 : $0 < 0 ? -1 : $0 },
    ]

    /// The expression as a function of x; throws when it doesn't parse.
    public static func compile(_ src: String) throws -> (Double) -> Double {
        let node = try parse(src)
        return { node.eval($0) }
    }

    static func parse(_ src: String) throws -> Node {
        var s = src.lowercased().replacingOccurrences(of: #"\s+"#, with: "", options: .regularExpression)
        for (a, b) in [("−", "-"), ("–", "-"), ("·", "*"), ("×", "*"), ("÷", "/"), ("**", "^"), ("π", "pi"), ("²", "^2"), ("³", "^3")] {
            s = s.replacingOccurrences(of: a, with: b)
        }
        let c = Array(s.unicodeScalars)
        guard !c.isEmpty, c.count <= 160 else { throw Bad() }
        var p = Parser(c: c)
        let n = try p.expr()
        guard p.i == c.count else { throw Bad() }
        return n
    }

    struct Parser {
        let c: [Unicode.Scalar]
        var i = 0

        func peek(_ k: Int = 0) -> Unicode.Scalar? { i + k < c.count ? c[i + k] : nil }
        mutating func eat(_ ch: Unicode.Scalar) -> Bool { if peek() == ch { i += 1; return true }; return false }
        static func isDigit(_ u: Unicode.Scalar?) -> Bool { u.map { $0.value >= 48 && $0.value <= 57 } ?? false }
        static func isLetter(_ u: Unicode.Scalar?) -> Bool { u.map { $0.value >= 97 && $0.value <= 122 } ?? false }
        var startsAtom: Bool { guard let u = peek() else { return false }; return Self.isDigit(u) || Self.isLetter(u) || u == "." || u == "(" }

        mutating func expr() throws -> Node {
            var f = try term()
            while true {
                if eat("+") { f = .add(f, try term()) } else if eat("-") { f = .sub(f, try term()) } else { return f }
            }
        }
        mutating func term() throws -> Node {
            var f = try unary()
            while true {
                if eat("*") { f = .mul(f, try unary()) }
                else if eat("/") { f = .div(f, try unary()) }
                else if startsAtom { f = .mul(f, try power()) } // implicit
                else { return f }
            }
        }
        mutating func unary() throws -> Node {
            if eat("-") { return .neg(try unary()) }
            if eat("+") { return try unary() }
            return try power()
        }
        mutating func power() throws -> Node {
            let base = try atom()
            if eat("^") { return .pow(base, try unary()) }
            return base
        }
        mutating func atom() throws -> Node {
            if eat("(") { let f = try expr(); guard eat(")") else { throw Bad() }; return f }
            // A number: /^(\d+\.?\d*|\.\d+)(e[+-]?\d+)?/, unless the mantissa runs into a name ("2exp").
            var j = i
            if Self.isDigit(peek()) {
                while Self.isDigit(j < c.count ? c[j] : nil) { j += 1 }
                if j < c.count && c[j] == "." { j += 1; while Self.isDigit(j < c.count ? c[j] : nil) { j += 1 } }
            } else if peek() == ".", Self.isDigit(peek(1)) {
                j += 1
                while Self.isDigit(j < c.count ? c[j] : nil) { j += 1 }
            }
            if j > i {
                let mantissaEnd = j
                let afterE = mantissaEnd + 1 < c.count ? c[mantissaEnd + 1] : nil
                let runsIntoName = mantissaEnd < c.count && c[mantissaEnd] == "e" && Self.isLetter(afterE)
                if !runsIntoName {
                    if j < c.count && c[j] == "e" {
                        var k = j + 1
                        if k < c.count && (c[k] == "+" || c[k] == "-") { k += 1 }
                        let digits = k
                        while Self.isDigit(k < c.count ? c[k] : nil) { k += 1 }
                        if k > digits { j = k }
                    }
                    let text = String(String.UnicodeScalarView(c[i..<j]))
                    i = j
                    guard let n = Double(text.hasPrefix(".") ? "0" + text : text) else { throw Bad() }
                    return .num(n)
                }
            }
            guard Self.isLetter(peek()) else { throw Bad() }
            var end = i
            while end < c.count, Self.isLetter(c[end]) || Self.isDigit(c[end]) { end += 1 }
            var name = String(String.UnicodeScalarView(c[i..<end]))
            // Longest known name first: "xsin" is x·sin, "pix" is pi·x.
            func known(_ n: String) -> Bool { n == "x" || n == "pi" || n == "e" || MathExpr.funcs[n] != nil }
            while name.count > 1 && !known(name) { name.removeLast() }
            guard known(name) else { throw Bad() }
            i += name.unicodeScalars.count
            switch name {
            case "x": return .x
            case "pi": return .num(Double.pi)
            case "e": return .num(M_E)
            default:
                let arg = peek() == "(" ? try atom() : try power()
                return .fn(name, arg)
            }
        }
    }
}
