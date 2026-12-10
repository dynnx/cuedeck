import Foundation

/// Allow-list sanitisers for the HTML on a card page. Card text and diagrams come from the sync
/// file, which other devices write, and from on-device AI: only simple formatting, pictures as
/// data URLs and the diagram SVG that extension/lib/visuals.js draws reach the web view.
public enum CardHTML {
    // MARK: card text (the same rules as sanitizeHtml in extension/lib/util.js)
    //
    // Math cards are full of "<": "\(a<b\) … x>y", "$$0<x<1$$", "a<b and c>d". So:
    // - Inside LaTeX (\( \), \[ \], $$ $$, and $ $ as Pandoc reads it) a "<" is never a tag, except
    //   the line break an editor puts there (<br>, <div>).
    // - Elsewhere a tag is one only in its exact shape: a known HTML name, then only name=value
    //   attributes, then ">" or "/>". "<b and c>" or "<y>" is text.
    // The cases both sanitizers must pass: Tests/CueDeckCoreTests/Fixtures/card-text.json.

    static let textTags: Set<String> = ["b", "strong", "i", "em", "u", "code", "br", "sub", "sup", "span", "div", "p", "ul", "ol", "li",
                                        "a", "img", "mark", "s", "small", "pre", "table", "thead", "tbody", "tr", "th", "td"]
    /// Other HTML element names: the tag goes, its text stays. (No one-letter names: "p<q>r" is text.)
    static let droppedTags = Set(("html head body title meta link base style script noscript template iframe frame frameset object embed param applet " +
        "svg math canvas video audio source track picture image form input button select option optgroup textarea label fieldset legend " +
        "datalist output progress meter details summary dialog menu nav header footer main section article aside address hgroup search " +
        "h1 h2 h3 h4 h5 h6 hr blockquote figure figcaption dl dt dd abbr cite dfn kbd samp var time data ruby rt rp bdi bdo wbr ins del " +
        "caption colgroup col tfoot area map center font big strike tt marquee blink xmp listing plaintext foreignobject slot portal " +
        "nobr noembed noframes basefont bgsound keygen spacer acronym").split(separator: " ").map(String.init))
    static let dropWhole = try! NSRegularExpression(
        pattern: #"<(script|style|iframe|object|embed|svg|math|template|noscript)\b[\s\S]*?</\1\s*>"#,
        options: [.caseInsensitive])
    static let comment = try! NSRegularExpression(pattern: #"<!--[\s\S]*?-->"#)
    static let tagAt = try! NSRegularExpression(
        pattern: #"<(/?)([a-zA-Z][a-zA-Z0-9]*)((?:(?:\s+|(?<=["']))[^\s"'<>/=]+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s"'=<>`]+))*)\s*/?>"#)
    static let mathBreakAt = try! NSRegularExpression(pattern: #"<br\s*/?>|</?div>"#, options: [.caseInsensitive])
    static let href = try! NSRegularExpression(pattern: #"\bhref\s*=\s*"(https?:[^"<>]*)""#, options: [.caseInsensitive])
    static let src = try! NSRegularExpression(pattern: #"\bsrc\s*=\s*"((?:data:image/[a-z+]+;base64,|cuedeck-)[^"<>]*)""#, options: [.caseInsensitive])

    private static let lt = ch("<"), gt = ch(">"), backslash = ch("\\"), dollar = ch("$")

    /// Card HTML with every tag but simple formatting removed, every attribute but an http(s)
    /// link and a data-URL picture dropped, and every other "<" and ">" escaped (so a tag left open
    /// at the end of a field can't swallow what the page puts after it, and "a<b" reads as written).
    public static func sanitize(_ html: String) -> String {
        var s = replace(dropWhole, in: html) { _ in "" }
        s = replace(comment, in: s) { _ in "" }
        let ns = s as NSString
        let u = Array(s.utf16)
        var out: [UInt16] = []
        out.reserveCapacity(u.count)
        func emit(_ t: String) { out.append(contentsOf: t.utf16) }
        func match(_ re: NSRegularExpression, at i: Int) -> NSTextCheckingResult? {
            re.firstMatch(in: s, options: [.anchored, .withTransparentBounds], range: NSRange(location: i, length: u.count - i))
        }
        var i = 0
        while i < u.count {
            let c = u[i]
            if c == backslash, i + 1 < u.count, u[i + 1] == dollar { out += [backslash, dollar]; i += 2; continue }
            let end = c == backslash || c == dollar ? mathEnd(u, i) : -1
            if end > 0 {
                // LaTeX: every "<" and ">" is text, but for the line breaks an editor makes.
                var j = i
                while j < end {
                    if u[j] == lt, let m = match(mathBreakAt, at: j), j + m.range.length <= end {
                        let t = ns.substring(with: m.range).lowercased()
                        emit(t.hasPrefix("<br") ? "<br>" : t)
                        j += m.range.length
                        continue
                    }
                    if u[j] == lt { emit("&lt;") } else if u[j] == gt { emit("&gt;") } else { out.append(u[j]) }
                    j += 1
                }
                i = end
                continue
            }
            if c == lt {
                if let m = match(tagAt, at: i), let tag = keptTag(Match(result: m, source: ns)) {
                    emit(tag)
                    i += m.range.length
                    continue
                }
                emit("&lt;")
            } else if c == gt {
                emit("&gt;")
            } else {
                out.append(c)
            }
            i += 1
        }
        return String(decoding: out, as: UTF16.self)
    }

    /// What a tag in its exact shape becomes: itself without attributes (a link keeps an http(s)
    /// href, a picture a data-URL src), "" for other HTML, nil when it isn't HTML (so it is text).
    static func keptTag(_ m: Match) -> String? {
        let name = (m.group(2) ?? "").lowercased()
        guard textTags.contains(name) else { return droppedTags.contains(name) ? "" : nil }
        if m.group(1) == "/" { return "</\(name)>" }
        let attrs = m.group(3) ?? ""
        if name == "a" { return first(href, in: attrs).map { "<a href=\"\($0)\">" } ?? "<a>" }
        if name == "img" { return first(src, in: attrs).map { "<img src=\"\($0)\">" } ?? "" }
        return "<\(name)>"
    }

    /// Where LaTeX math that starts at u[i] ends, or -1 (as mathEnd in extension/lib/util.js):
    /// \( … \), \[ … \], $$ … $$, or $ … $ with no space inside either dollar, no digit after the
    /// closing one and no line break ("$5 and $10" is money).
    static func mathEnd(_ u: [UInt16], _ i: Int) -> Int {
        let n = u.count
        func at(_ k: Int) -> UInt16? { k >= 0 && k < n ? u[k] : nil }
        func find(_ a: UInt16, _ b: UInt16, from: Int) -> Int {
            var k = from
            while k + 1 < n { if u[k] == a && u[k + 1] == b { return k }; k += 1 }
            return -1
        }
        let open = ch("("), bracket = ch("[")
        if u[i] == backslash, let next = at(i + 1), next == open || next == bracket {
            let j = find(backslash, next == open ? ch(")") : ch("]"), from: i + 2)
            return j < 0 ? -1 : j + 2
        }
        guard u[i] == dollar, at(i - 1) != backslash else { return -1 }
        if at(i + 1) == dollar {
            let j = find(dollar, dollar, from: i + 2)
            return j < 0 ? -1 : j + 2
        }
        guard at(i - 1) != dollar, let first = at(i + 1), !isSpace(first) else { return -1 }
        var j = i + 1
        while j < n && j - i <= 201 {
            if u[j] == ch("\n") { return -1 }
            if u[j] != dollar || u[j - 1] == backslash { j += 1; continue }
            let after = at(j + 1)
            let digitAfter = after.map { $0 >= ch("0") && $0 <= ch("9") } ?? false
            return j > i + 1 && !isSpace(u[j - 1]) && after != dollar && !digitAfter ? j + 1 : -1
        }
        return -1
    }

    static func ch(_ c: Unicode.Scalar) -> UInt16 { UInt16(c.value) }

    static func isSpace(_ c: UInt16) -> Bool {
        c == 0x20 || c == 0x09 || c == 0x0A || c == 0x0D || c == 0x0C || c == 0x0B || c == 0xA0
    }

    // MARK: diagrams (the SVG extension/lib/visuals.js renderVisual draws)

    static let svgTags: Set<String> = ["figure", "figcaption", "svg", "title", "text", "tspan", "g", "rect", "circle", "ellipse",
                                       "line", "path", "polyline", "polygon"]
    static let svgAttrs: Set<String> = ["class", "style", "viewbox", "width", "height", "role", "aria-label", "aria-hidden", "xmlns",
                                        "x", "y", "x1", "x2", "y1", "y2", "cx", "cy", "r", "rx", "ry", "d", "dx", "dy", "points",
                                        "fill", "stroke", "opacity", "fill-opacity", "stroke-opacity", "stroke-width", "stroke-dasharray",
                                        "stroke-dashoffset", "stroke-linecap", "stroke-linejoin", "transform", "text-anchor",
                                        "font-size", "font-weight", "overflow", "preserveaspectratio"]
    static let dropFromDiagram = try! NSRegularExpression(
        pattern: #"<(script|style|iframe|object|embed|math|template|noscript|foreignobject|textarea|xmp)\b[\s\S]*?</\1\s*>"#,
        options: [.caseInsensitive])
    static let svgTag = try! NSRegularExpression(pattern: #"</?([a-zA-Z][a-zA-Z0-9]*)\b([^>]*?)(/?)>|<"#)
    static let attr = try! NSRegularExpression(pattern: #"([a-zA-Z_:][-a-zA-Z0-9_:.]*)\s*=\s*"([^"]*)""#)
    static let transformValue = try! NSRegularExpression(pattern: #"^\s*(?:(?:rotate|translate|scale)\([-0-9.,\s]*\)\s*)+$"#)

    /// A diagram with only the SVG shapes, text and presentation attributes visuals.js uses: no
    /// script, no links, no pictures or fonts from elsewhere, no foreignObject, no CSS url().
    public static func sanitizeDiagram(_ html: String) -> String {
        var s = replace(dropFromDiagram, in: html) { _ in "" }
        s = replace(comment, in: s) { _ in "" }
        return replace(svgTag, in: s) { m in
            guard let name = m.group(1) else { return "&lt;" }
            let lower = name.lowercased()
            guard svgTags.contains(lower) else { return "" }
            if m.whole.hasPrefix("</") { return "</\(lower)>" }
            var out = "<\(lower)"
            let attrs = m.group(2) ?? ""
            let ns = attrs as NSString
            for a in attr.matches(in: attrs, range: NSRange(location: 0, length: ns.length)) {
                let key = ns.substring(with: a.range(at: 1)), value = ns.substring(with: a.range(at: 2))
                if keep(key.lowercased(), value) { out += " \(key)=\"\(value)\"" }
            }
            return out + ((m.group(3) ?? "").isEmpty ? ">" : "/>")
        }
    }

    static func keep(_ key: String, _ value: String) -> Bool {
        guard svgAttrs.contains(key) else { return false }
        if key == "aria-label" || key == "role" { return true } // read out, never fetched or run
        if key == "xmlns" { return value == "http://www.w3.org/2000/svg" }
        if key == "transform" { return transformValue.firstMatch(in: value, range: NSRange(location: 0, length: (value as NSString).length)) != nil }
        let v = value.replacingOccurrences(of: "&quot;", with: "\"").replacingOccurrences(of: "&amp;", with: "")
        if v.contains("&") || v.contains("\\") || v.contains("(") || v.contains(")") || v.contains("<") || v.contains(">") || v.contains("@") { return false }
        let low = v.lowercased()
        return !low.contains("url") && !low.contains("javascript") && !low.contains("expression")
    }

    // MARK: helpers

    struct Match {
        let result: NSTextCheckingResult
        let source: NSString
        var whole: String { source.substring(with: result.range) }
        func group(_ i: Int) -> String? {
            let r = result.range(at: i)
            return r.location == NSNotFound ? nil : source.substring(with: r)
        }
    }

    static func replace(_ re: NSRegularExpression, in s: String, _ f: (Match) -> String) -> String {
        let ns = s as NSString
        var out = ""
        var last = 0
        for r in re.matches(in: s, range: NSRange(location: 0, length: ns.length)) {
            out += ns.substring(with: NSRange(location: last, length: r.range.location - last))
            out += f(Match(result: r, source: ns))
            last = r.range.location + r.range.length
        }
        return out + ns.substring(from: last)
    }

    static func first(_ re: NSRegularExpression, in s: String) -> String? {
        let ns = s as NSString
        guard let m = re.firstMatch(in: s, range: NSRange(location: 0, length: ns.length)) else { return nil }
        return ns.substring(with: m.range(at: 1))
    }
}
