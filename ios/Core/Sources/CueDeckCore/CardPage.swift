import Foundation

public enum Cloze {
    static let re = try! NSRegularExpression(pattern: #"\{\{c(\d+)::([\s\S]*?)(?:::([\s\S]*?))?\}\}"#)

    public static func numbers(in text: String) -> [Int] {
        let ns = text as NSString
        let nums = re.matches(in: text, range: NSRange(location: 0, length: ns.length))
            .compactMap { Int(ns.substring(with: $0.range(at: 1))) }
        return Array(Set(nums)).sorted()
    }

    /// The text with gap `n` hidden (front) or shown highlighted (back); other gaps read as text.
    /// `spoken`: the gap also says "blank" to VoiceOver (for card pages, whose CSS hides it from sight).
    public static func render(_ text: String, n: Int, reveal: Bool, spoken: Bool = false) -> String {
        let ns = text as NSString
        var out = ""
        var last = 0
        for m in re.matches(in: text, range: NSRange(location: 0, length: ns.length)) {
            out += ns.substring(with: NSRange(location: last, length: m.range.location - last))
            let num = Int(ns.substring(with: m.range(at: 1))) ?? 0
            let body = ns.substring(with: m.range(at: 2))
            let hint = m.range(at: 3).location != NSNotFound ? ns.substring(with: m.range(at: 3)) : ""
            if num == n {
                if reveal {
                    out += "<span class=\"cloze\">\(body)</span>"
                } else if spoken {
                    out += hint.isEmpty ? "<span class=\"cloze gap\"><span class=\"sr\">blank</span><span aria-hidden=\"true\">…</span></span>"
                                        : "<span class=\"cloze gap\"><span class=\"sr\">blank, hint: </span>\(hint)</span>"
                } else {
                    out += "<span class=\"cloze gap\">\(hint.isEmpty ? "…" : hint)</span>"
                }
            } else {
                out += body
            }
            last = m.range.location + m.range.length
        }
        out += ns.substring(from: last)
        return out
    }
}

/// The HTML page for one side of a card. The web view shows it with JavaScript off, so a card
/// can only be text, pictures and the pre-drawn diagram SVG. Card text and the diagram come from
/// the sync file (other devices write it) or on-device AI, so both go through CardHTML's
/// allow-lists, and the page's CSP loads nothing from the network.
public enum CardPage {
    public enum Side { case front, back }

    /// What the card web view does with a navigation: a tapped http(s) link opens in Safari, and the
    /// link to a card's moment in its recording opens Margin (no other address of Margin's does);
    /// the page itself (about:blank from loadHTMLString) loads; anything else (a meta refresh,
    /// a form, another scheme) is cancelled.
    public enum Navigation: Equatable { case load, openOutside(URL), cancel }

    public static func navigation(to url: URL?, linkActivated: Bool) -> Navigation {
        let scheme = url?.scheme?.lowercased() ?? ""
        if linkActivated {
            if let url, scheme == "http" || scheme == "https" || MarginLink.isRecordingURL(url) { return .openOutside(url) }
            return .cancel
        }
        return scheme == "about" && url?.absoluteString.lowercased().hasPrefix("about:blank") == true ? .load : .cancel
    }

    /// `hint`: show the hint on the front (the app has a Hint button; with the button off it always shows).
    /// `math`: turns the card's text fields into display HTML (the app passes `MathRenderer.transform`,
    /// LaTeX → MathML); the diagram, context and deck name never go through it.
    /// `textScale`: the reader's text size (Dynamic Type) relative to the default; every font size
    /// on the page is multiplied by it.
    /// `marginInstalled`: a card from a recording links to its moment in Margin; without Margin the
    /// page says where it is from.
    public static func html(_ sc: StudyCard, side: Side, deck: Deck?, design: Design, hint: Bool = false,
                            math: ((String) -> String)? = nil, textScale: Double = 1, marginInstalled: Bool = false) -> String {
        let c = sc.card
        let math = math ?? { $0 }
        let m = { math(CardHTML.sanitize($0)) }
        let clean = CardHTML.sanitize
        var body = ""
        let reversed = c.type == .reversed && sc.ord == 1
        let question: String
        let answer: String
        switch c.type {
        case .cloze:
            let n = sc.ord + 1
            question = math(Cloze.render(clean(c.front), n: n, reveal: false, spoken: true))
            answer = math(Cloze.render(clean(c.front), n: n, reveal: true))
        case .basic, .reversed:
            question = m(reversed ? c.back : c.front)
            answer = m(reversed ? c.front : c.back)
        }

        if design.showDeck, let deck {
            body += "<div class=\"deck\">\(esc(deck.displayName))\(reversed ? " · reverse" : "")</div>"
        }
        if side == .front {
            body += "<div class=\"q\">\(question)</div>"
            // A picture the question needs ("the diagram below") is shown with it; never on a
            // cloze's front, as in Chrome (extension/study/render.js).
            if c.imageFront, c.type != .cloze, let img = c.image {
                body += "<div class=\"media\"><img src=\"\(esc(img))\" alt=\"Picture for the question\"></div>"
            }
            if !c.hint.isEmpty && (hint || !design.hintButton) {
                body += "<div class=\"hint\">\(m(c.hint))</div>"
            }
        } else if c.type == .cloze {
            body += "<div class=\"q\">\(answer)</div>"
            let more = [c.back, c.extra].filter { !$0.isEmpty }.map(m).joined(separator: "<br><br>")
            if !more.isEmpty { body += "<div class=\"extra\">\(more)</div>" }
        } else {
            body += "<div class=\"q dim\">\(question)</div><hr><div class=\"a\">\(answer)</div>"
            if !c.extra.isEmpty { body += "<div class=\"extra\">\(m(c.extra))</div>" }
        }
        if side == .back {
            let diagram = CardHTML.sanitizeDiagram(c.diagram)
            if !diagram.isEmpty { body += "<div class=\"diagram\">\(diagram)</div>" }
            if let img = c.image { body += "<div class=\"media\"><img src=\"\(esc(img))\" alt=\"Picture\"></div>" }
            let deckId = deck?.id ?? sc.deckId
            let recorded = MarginLink.recording(deckId: deckId) != nil
            if design.context && !c.context.isEmpty {
                body += "<blockquote class=\"context\"><div class=\"label\">From the \(recorded ? "recording" : "video")</div>\(esc(c.context))</blockquote>"
            }
            if recorded {
                let t = MarginLink.time(c.t)
                if marginInstalled, let t, let url = MarginLink.recordingURL(deckId: deckId, t: t) {
                    body += "<a class=\"source\" href=\"\(esc(url.absoluteString))\">Hear it in Margin · \(clock(t))</a>"
                } else if let deck {
                    let title = deck.source.title.isEmpty ? "a recording" : deck.source.title
                    body += "<div class=\"source from\">\(esc("From \(title)" + (t.map { " at " + clock($0) } ?? "")))</div>"
                }
            } else if let deck, let from = sourceLine(deck.source, page: c.page) {
                body += "<div class=\"source from\">\(esc(from))</div>"
            } else if let deck, let link = momentURL(deck.source, t: c.t) {
                let at = c.t.map { " at " + clock($0) } ?? ""
                body += "<a class=\"source\" href=\"\(esc(link))\">\(esc(deck.source.title.isEmpty ? "Open the video" : deck.source.title))\(esc(at))</a>"
            }
            if design.showTags && !c.tags.isEmpty {
                body += "<div class=\"tags\">" + c.tags.map { "<span>\(esc($0))</span>" }.joined() + "</div>"
            }
        }
        return page(body, design: design, side: side, textScale: textScale)
    }

    /// Plain-text source for decks made from a PDF: "From Calculus notes, p. 12". Nil for videos
    /// and web pages, which get a link (`momentURL`).
    public static func sourceLine(_ s: Source, page: Int?) -> String? {
        guard s.kind == "pdf" else { return nil }
        let title = s.title.trimmingCharacters(in: .whitespacesAndNewlines)
        let name = title.isEmpty ? "the PDF" : title
        return page.map { "From \(name), p. \($0)" } ?? "From \(name)"
    }

    public static func momentURL(_ s: Source, t: Double?) -> String? {
        if s.kind == "pdf" { return nil }
        if !s.videoId.isEmpty {
            return "https://www.youtube.com/watch?v=\(s.videoId)" + (t.map { "&t=\(Int($0))s" } ?? "")
        }
        guard s.url.hasPrefix("https://") || s.url.hasPrefix("http://") else { return nil }
        return s.url
    }

    public static func clock(_ t: Double) -> String {
        let s = Int(t)
        return s >= 3600 ? String(format: "%d:%02d:%02d", s / 3600, s / 60 % 60, s % 60) : String(format: "%d:%02d", s / 60, s % 60)
    }

    public static func esc(_ s: String) -> String {
        s.replacingOccurrences(of: "&", with: "&amp;").replacingOccurrences(of: "<", with: "&lt;")
            .replacingOccurrences(of: ">", with: "&gt;").replacingOccurrences(of: "\"", with: "&quot;")
    }

    /// Plain text of a card's HTML, for lists.
    public static func plain(_ html: String) -> String {
        var s = html.replacingOccurrences(of: #"\{\{c\d+::([\s\S]*?)(::[\s\S]*?)?\}\}"#, with: "$1", options: .regularExpression)
        s = s.replacingOccurrences(of: "<br\\s*/?>|</(p|div|li|tr)>", with: " ", options: .regularExpression)
        s = s.replacingOccurrences(of: "<[^>]+>", with: "", options: .regularExpression)
        for (a, b) in [("&nbsp;", " "), ("&lt;", "<"), ("&gt;", ">"), ("&quot;", "\""), ("&#39;", "'"), ("&amp;", "&")] {
            s = s.replacingOccurrences(of: a, with: b)
        }
        return s.replacingOccurrences(of: "\\s+", with: " ", options: .regularExpression).trimmingCharacters(in: .whitespaces)
    }

    /// The text scale for a Dynamic Type size, kept between the smallest and the largest
    /// accessibility size so a card never gets unreadably small or one word a line.
    public static func clampScale(_ s: Double) -> Double { s.isFinite ? min(max(s, 0.8), 3.2) : 1 }

    static func page(_ body: String, design: Design, side: Side, textScale: Double = 1) -> String {
        let k = clampScale(textScale)
        // A font size in CSS pixels at this text scale ("21px" at 1).
        func px(_ n: Double) -> String {
            let v = (n * k * 10).rounded() / 10
            return v == v.rounded() ? "\(Int(v))px" : "\(v)px"
        }
        let size = px(["small": 19, "medium": 21, "large": 24][design.fontSize] ?? 21)
        let accent = design.accent
        return """
        <!DOCTYPE html><html><head><meta charset="utf-8">
        <meta name="viewport" content="width=device-width, initial-scale=1, maximum-scale=1">
        <meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src 'unsafe-inline'; form-action 'none'; base-uri 'none'">
        <style>
        :root { color-scheme: light dark; --accent: \(accent); --text: #1d1d1f; --text2: #6e6e73; --line: rgba(0,0,0,.1); --soft: color-mix(in srgb, var(--accent) 12%, transparent); }
        @media (prefers-color-scheme: dark) { :root { --text: #f5f5f7; --text2: #a1a1a6; --line: rgba(255,255,255,.14); --soft: color-mix(in srgb, var(--accent) 22%, transparent); } }
        html, body { margin: 0; background: transparent; color: var(--text); -webkit-text-size-adjust: 100%; }
        body { font: -apple-system-body; font-size: \(size); line-height: 1.45; padding: 20px 22px 40px; text-align: \(design.align); overflow-wrap: anywhere; }
        .deck { font-size: \(px(13)); font-weight: 600; color: var(--text2); margin-bottom: 18px; }
        .q { font-weight: 600; font-size: 1.08em; }
        .q.dim { font-weight: 500; font-size: .95em; color: var(--text2); }
        hr { border: 0; height: 1px; background: var(--line); margin: 18px 0; }
        .a { font-size: 1.05em; }
        .extra { margin-top: 16px; font-size: .86em; color: var(--text2); }
        .cloze { font-weight: 650; color: var(--accent); background: var(--soft); border-radius: 8px; padding: .02em .32em; -webkit-box-decoration-break: clone; }
        .cloze.gap { display: inline-block; min-width: 2.4em; padding: 0 .5em; border-radius: 999px; background: transparent; box-shadow: inset 0 0 0 1.5px var(--accent); text-align: center; }
        .sr { position: absolute; width: 1px; height: 1px; margin: -1px; padding: 0; overflow: hidden; clip-path: inset(50%); white-space: nowrap; border: 0; }
        .hint { margin-top: 18px; font-size: .86em; color: var(--text2); }
        .diagram { margin-top: 20px; }
        .cd-fig { margin: 0 auto !important; max-width: 480px; padding: 14px 14px 12px; border-radius: 14px; box-shadow: inset 0 0 0 1px var(--line); color: var(--text); }
        .cd-fig-cap { margin: 0 0 10px !important; font-size: \(px(13)); font-weight: 600; color: var(--text2); text-align: \(design.align); }
        .cd-viz { display: block; width: 100%; height: auto; max-width: 448px; margin: 0 auto; }
        .cdv-a { fill: var(--accent); } .cdv-as { stroke: var(--accent); }
        .media { margin-top: 18px; } .media img, .q img, .a img { max-width: 100%; max-height: 340px; border-radius: 12px; }
        .context { margin: 20px 0 0; padding: 10px 14px; border-left: 3px solid var(--line); text-align: left; font-size: .8em; color: var(--text2); }
        .context .label { font-size: \(px(12)); font-weight: 600; margin-bottom: 4px; }
        a { color: var(--accent); }
        .source { display: inline-block; margin-top: 18px; font-size: \(px(14)); font-weight: 600; text-decoration: none; }
        .source.from { display: block; font-weight: 500; color: var(--text2); }
        .tags { margin-top: 14px; font-size: \(px(12)); color: var(--text2); }
        .tags span { display: inline-block; margin: 2px 3px; padding: 2px 8px; border-radius: 999px; box-shadow: inset 0 0 0 1px var(--line); }
        table { border-collapse: collapse; margin: 10px auto; font-size: .9em; } td, th { border: 1px solid var(--line); padding: 4px 8px; }
        ul, ol { text-align: left; display: inline-block; margin: 6px 0; padding-left: 1.2em; }
        code, pre { font: 0.88em ui-monospace, Menlo, monospace; }
        math { font-family: "STIX Two Math", math; font-size: 1.06em; color: inherit; }
        math[display="block"] { display: block math; margin: .7em auto; text-align: center; overflow-x: auto; overflow-y: hidden; }
        code.tex { overflow-wrap: anywhere; color: var(--text2); }
        .extra ol { display: block; text-align: left; margin: 10px 0 0; padding-left: 1.7em; counter-reset: none; }
        .extra ol li { margin: 0 0 .55em; padding-left: .25em; line-height: 1.5; color: var(--text); }
        .extra ol li::marker { font-weight: 650; color: var(--text2); font-variant-numeric: tabular-nums; }
        .extra ol li:last-child { margin-bottom: 0; }
        </style></head><body class="\(side == .front ? "front" : "back")">\(body)</body></html>
        """
    }
}
