import Foundation

/// Allow-list sanitisers for the HTML on a card page. Card text and diagrams come from the sync
/// file, which other devices write, and from on-device AI: only simple formatting, pictures as
/// data URLs and the diagram SVG that extension/lib/visuals.js draws reach the web view.
public enum CardHTML {
    // MARK: card text (the same rules as sanitizeHtml in extension/lib/util.js)

    static let textTags: Set<String> = ["b", "strong", "i", "em", "u", "code", "br", "sub", "sup", "span", "div", "p", "ul", "ol", "li",
                                        "a", "img", "mark", "s", "small", "pre", "table", "thead", "tbody", "tr", "th", "td"]
    static let dropWhole = try! NSRegularExpression(
        pattern: #"<(script|style|iframe|object|embed|svg|math|template|noscript)\b[\s\S]*?</\1\s*>"#,
        options: [.caseInsensitive])
    static let comment = try! NSRegularExpression(pattern: #"<!--[\s\S]*?-->"#)
    static let tag = try! NSRegularExpression(pattern: #"</?([a-zA-Z][a-zA-Z0-9]*)\b([^>]*)>|<"#)
    static let href = try! NSRegularExpression(pattern: #"\bhref\s*=\s*"(https?:[^"<>]*)""#, options: [.caseInsensitive])
    static let src = try! NSRegularExpression(pattern: #"\bsrc\s*=\s*"((?:data:image/[a-z+]+;base64,|cuedeck-)[^"<>]*)""#, options: [.caseInsensitive])

    /// Card HTML with every tag but simple formatting removed, every attribute but an http(s)
    /// link and a data-URL picture dropped, and every other "<" escaped (so a tag left open at the
    /// end of a field can't swallow what the page puts after it).
    public static func sanitize(_ html: String) -> String {
        var s = replace(dropWhole, in: html) { _ in "" }
        s = replace(comment, in: s) { _ in "" }
        return replace(tag, in: s) { m in
            guard let name = m.group(1)?.lowercased() else { return "&lt;" }
            guard textTags.contains(name) else { return "" }
            if m.whole.hasPrefix("</") { return "</\(name)>" }
            let attrs = m.group(2) ?? ""
            if name == "a" { return first(href, in: attrs).map { "<a href=\"\($0)\">" } ?? "<a>" }
            if name == "img" { return first(src, in: attrs).map { "<img src=\"\($0)\">" } ?? "" }
            return "<\(name)>"
        }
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
