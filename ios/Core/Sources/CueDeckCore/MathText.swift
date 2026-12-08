import Foundation
import JavaScriptCore

/// Math on cards: plain-text math from weak models becomes LaTeX (`tidy`), and LaTeX between
/// `\( \)`, `\[ \]` or `$$ $$` becomes MathML (`render`), which WebKit draws natively. The card
/// page has JavaScript off, so Temml runs here in JavaScriptCore instead of in the page.
public enum MathText {

    // MARK: Plain-text math → LaTeX

    /// Plain-text math such as `x^4`, `x^(-1/2)`, `x²`, `4√x`, `sqrt(x)` or `(x² + 2x - 1)` becomes
    /// `\( … \)`. Only runs that parse as an expression and contain a power or a root change, so
    /// prose, times (12:05), URLs, code and existing LaTeX stay as they are. Idempotent.
    public static func tidy(_ html: String) -> String {
        var out = ""
        for (isText, chunk) in textChunks(html) {
            out += isText ? tidyText(chunk) : chunk
        }
        return out
    }

    /// Splits HTML into text and everything else (tags, `<code>`/`<pre>`/`<svg>`/`<math>` blocks,
    /// existing LaTeX), so only plain text is tidied.
    static func textChunks(_ html: String) -> [(Bool, String)] {
        let ns = html as NSString
        var parts: [(Bool, String)] = []
        var last = 0
        for m in protectedRe.matches(in: html, range: NSRange(location: 0, length: ns.length)) {
            if m.range.location > last { parts.append((true, ns.substring(with: NSRange(location: last, length: m.range.location - last)))) }
            parts.append((false, ns.substring(with: m.range)))
            last = m.range.location + m.range.length
        }
        if last < ns.length { parts.append((true, ns.substring(from: last))) }
        return parts
    }

    static let protectedRe = try! NSRegularExpression(pattern:
        #"<(code|pre|svg|math|script|style)\b[\s\S]*?</\1\s*>|<[^>]*>|\\\([\s\S]*?\\\)|\\\[[\s\S]*?\\\]|\$\$[\s\S]*?\$\$|&[#\w]+;|(?:https?://|www\.)[^\s<]+"#,
        options: [.caseInsensitive])

    static func tidyText(_ s: String) -> String {
        let chars = Array(s)
        var out = ""
        var i = 0
        while i < chars.count {
            let prev: Character? = i > 0 ? chars[i - 1] : nil
            let boundary = prev.map { !($0.isLetter || $0.isNumber || "_^√.-−/\\".contains($0)) } ?? true
            if boundary, startsExpr(chars[i]) {
                var p = Parser(chars: chars, i: i)
                if let tex = p.expr(top: true), p.signal, p.atEnd {
                    // Keep the spaces that ended the run outside the math.
                    var end = p.i
                    while end > i && chars[end - 1] == " " { end -= 1 }
                    out += "\\(" + tex.trimmingCharacters(in: .whitespaces) + "\\)"
                    out += String(chars[end..<p.i])
                    i = p.i
                    continue
                }
            }
            out.append(chars[i])
            i += 1
        }
        return out
    }

    static func startsExpr(_ c: Character) -> Bool {
        c.isASCII && (c.isLetter || c.isNumber) || c == "(" || c == "√" || c == "-" || c == "−"
    }

    /// A small parser for expressions such as `4√x`, `x^(-1/2)`, `(x² + 2x - 1) / (x - 5)`.
    /// Letters are single-letter variables or a few function names, so words never match.
    struct Parser {
        let chars: [Character]
        var i: Int
        /// Saw a power or a root: only then is the run treated as math.
        var signal = false

        static let funcs = ["sqrt", "sin", "cos", "tan", "ln", "log", "exp"]
        static let sup: [Character: Character] = ["⁰": "0", "¹": "1", "²": "2", "³": "3", "⁴": "4", "⁵": "5",
                                                   "⁶": "6", "⁷": "7", "⁸": "8", "⁹": "9", "⁻": "-", "ⁿ": "n"]

        var atEnd: Bool {
            guard i < chars.count else { return true }
            let c = chars[i]
            return !(c.isLetter || c.isNumber || c == "_" || c == "^" || c == "√")
        }

        func peek(_ k: Int = 0) -> Character? { i + k < chars.count ? chars[i + k] : nil }

        mutating func spaces() { while peek() == " " { i += 1 } }

        /// expr := ['-'] term (op term)*
        mutating func expr(top: Bool = false) -> String? {
            var tex = ""
            if peek() == "-" || peek() == "−" {
                // A leading minus only when a term follows right away ("-6x⁻³", "(-1/2)").
                let save = i
                i += 1
                guard let t = term() else { i = save; return nil }
                tex = "-" + t
            } else {
                guard let t = term() else { return nil }
                tex = t
            }
            while true {
                let save = i
                spaces()
                guard let c = peek(), let op = Self.op(c) else { i = save; break }
                let spaced = i > save
                i += 1
                spaces()
                guard let t = term() else { i = save; break }
                // Keep "1/2" tight as written; other operators get TeX's own spacing anyway.
                tex += (op == "/" && !spaced ? op : " " + op + " ") + t
            }
            return tex
        }

        static func op(_ c: Character) -> String? {
            switch c {
            case "+": "+"
            case "-", "−": "-"
            case "*", "·": "\\cdot"
            case "×": "\\times"
            case "/": "/"
            case "=": "="
            default: nil
            }
        }

        /// term := factor+ (written together: `4√x`, `2x`, `f(x)`)
        mutating func term() -> String? {
            guard var tex = factor() else { return nil }
            while true {
                let save = i
                guard let f = factor() else { i = save; break }
                tex += (tex.last?.isLetter == true && f.first?.isLetter == true) ? " " + f : f
            }
            return tex
        }

        /// factor := atom ('^' exponent | superscript digits)*
        mutating func factor() -> String? {
            guard var tex = atom() else { return nil }
            while true {
                if peek() == "^" {
                    let save = i
                    i += 1
                    guard let e = exponent() else { i = save; return tex }
                    tex += "^{" + e + "}"
                    signal = true
                } else if let c = peek(), Self.sup[c] != nil {
                    var e = ""
                    while let c = peek(), let d = Self.sup[c] { e.append(d); i += 1 }
                    tex += "^{" + e + "}"
                    signal = true
                } else {
                    return tex
                }
            }
        }

        mutating func exponent() -> String? {
            if peek() == "(" {
                let save = i
                i += 1
                spaces()
                if let e = expr() {
                    spaces()
                    if peek() == ")" { i += 1; return e }
                }
                i = save
                return nil
            }
            if peek() == "-" || peek() == "−" {
                guard let n = number(at: i + 1) else { return nil }
                i += 1 + n.count
                return "-" + n
            }
            if let n = number(at: i) { i += n.count; return n }
            if let c = peek(), c.isASCII, c.isLetter, !(peek(1)?.isLetter ?? false) { i += 1; return String(c) }
            return nil
        }

        func number(at k: Int) -> String? {
            var j = k
            var s = ""
            while j < chars.count, chars[j].isASCII, chars[j].isNumber { s.append(chars[j]); j += 1 }
            guard !s.isEmpty else { return nil }
            if j + 1 < chars.count, chars[j] == ".", chars[j + 1].isASCII, chars[j + 1].isNumber {
                s.append("."); j += 1
                while j < chars.count, chars[j].isASCII, chars[j].isNumber { s.append(chars[j]); j += 1 }
            }
            return s
        }

        mutating func group() -> String? {
            guard peek() == "(" else { return nil }
            let save = i
            i += 1
            spaces()
            if let e = expr() {
                spaces()
                if peek() == ")" { i += 1; return e }
            }
            i = save
            return nil
        }

        mutating func atom() -> String? {
            guard let c = peek() else { return nil }
            if c.isASCII && c.isNumber, let n = number(at: i) {
                // Not a time or a version ("12:05", "1.2.3").
                if let sep = peek(n.count), ":,.".contains(sep), peek(n.count + 1)?.isNumber == true { return nil }
                i += n.count
                return n
            }
            if c == "(" {
                let save = i
                guard let e = group() else { i = save; return nil }
                return "(" + e + ")"
            }
            if c == "√" {
                let save = i
                i += 1
                if let g = group() { signal = true; return "\\sqrt{" + g + "}" }
                guard let f = atom() else { i = save; return nil }
                signal = true
                return "\\sqrt{" + f + "}"
            }
            if c.isASCII && c.isLetter {
                for name in Self.funcs {
                    let n = name.count
                    guard i + n <= chars.count, String(chars[i..<i + n]) == name, peek(n) == "(" else { continue }
                    let save = i
                    i += n
                    guard let g = group() else { i = save; return nil }
                    if name == "sqrt" { signal = true; return "\\sqrt{" + g + "}" }
                    return "\\" + name + "(" + g + ")"
                }
                // A single-letter variable, never part of a word.
                if let next = peek(1), next.isLetter { return nil }
                i += 1
                return String(c)
            }
            return nil
        }
    }

    // MARK: LaTeX → MathML

    /// Every `\( … \)`, `\[ … \]` and `$$ … $$` outside code becomes MathML through `tex`
    /// (TeX, display) → MathML or nil. A formula that fails shows its source, escaped, in `<code>`.
    public static func render(_ html: String, tex: (String, Bool) -> String?) -> String {
        guard html.contains("\\(") || html.contains("\\[") || html.contains("$$") else { return html }
        let ns = html as NSString
        var out = ""
        var last = 0
        for m in mathRe.matches(in: html, range: NSRange(location: 0, length: ns.length)) {
            out += ns.substring(with: NSRange(location: last, length: m.range.location - last))
            last = m.range.location + m.range.length
            if m.range(at: 1).location != NSNotFound {  // code block: leave as is
                out += ns.substring(with: m.range)
                continue
            }
            let display = m.range(at: 2).location == NSNotFound
            let r = [2, 3, 4].map { m.range(at: $0) }.first { $0.location != NSNotFound }!
            let source = texSource(ns.substring(with: r))
            if source.isEmpty { out += ns.substring(with: m.range); continue }
            if let mathml = tex(source, display) {
                out += mathml
            } else {
                out += "<code class=\"tex\">" + CardPage.esc(ns.substring(with: m.range)) + "</code>"
            }
        }
        out += ns.substring(from: last)
        return out
    }

    static let mathRe = try! NSRegularExpression(pattern:
        #"(<(?:code|pre)\b[\s\S]*?</(?:code|pre)\s*>)|\\\(([\s\S]+?)\\\)|\\\[([\s\S]+?)\\\]|\$\$([\s\S]+?)\$\$"#,
        options: [.caseInsensitive])

    /// The TeX as written in HTML: tags dropped, entities decoded.
    static func texSource(_ s: String) -> String {
        var t = s.replacingOccurrences(of: "<br\\s*/?>", with: " ", options: .regularExpression)
        t = t.replacingOccurrences(of: "<[^>]+>", with: "", options: .regularExpression)
        for (a, b) in [("&nbsp;", " "), ("&lt;", "<"), ("&gt;", ">"), ("&quot;", "\""), ("&#39;", "'"), ("&amp;", "&")] {
            t = t.replacingOccurrences(of: a, with: b)
        }
        return t.trimmingCharacters(in: .whitespacesAndNewlines)
    }
}

/// Temml (LaTeX → MathML) running in one shared JavaScriptCore context, with results cached:
/// cards re-render on every tick.
public final class MathRenderer: @unchecked Sendable {
    private let context: JSContext
    private let fn: JSValue
    private let lock = NSLock()
    private var texCache: [String: String?] = [:]
    private var htmlCache: [String: String] = [:]

    /// `temml`: the source of temml.min.js (a classic script that defines `var temml`).
    public init?(temml: String) {
        guard let ctx = JSContext() else { return nil }
        ctx.evaluateScript(temml)
        ctx.evaluateScript("""
        function __cueMath(t, d) {
          try { return temml.renderToString(t, { displayMode: d, throwOnError: true }); } catch (e) { return null; }
        }
        """)
        guard ctx.exception == nil, let f = ctx.objectForKeyedSubscript("__cueMath"), !f.isUndefined else { return nil }
        context = ctx
        fn = f
    }

    public convenience init?(temmlURL: URL) {
        guard let s = try? String(contentsOf: temmlURL, encoding: .utf8) else { return nil }
        self.init(temml: s)
    }

    /// MathML for one formula, or nil when Temml can't parse it.
    public func mathML(_ tex: String, display: Bool) -> String? {
        lock.lock(); defer { lock.unlock() }
        let key = (display ? "D" : "I") + tex
        if let hit = texCache[key] { return hit }
        let v = fn.call(withArguments: [tex, display])
        let r: String? = (v == nil || v!.isNull || v!.isUndefined) ? nil : v!.toString()
        context.exception = nil
        texCache[key] = r
        return r
    }

    /// Card HTML with plain-text math tidied and all LaTeX drawn as MathML.
    public func transform(_ html: String) -> String {
        lock.lock()
        if let hit = htmlCache[html] { lock.unlock(); return hit }
        lock.unlock()
        let out = MathText.render(MathText.tidy(html)) { [self] t, d in mathML(t, display: d) }
        lock.lock()
        if htmlCache.count > 2000 { htmlCache.removeAll() }
        htmlCache[html] = out
        lock.unlock()
        return out
    }
}
