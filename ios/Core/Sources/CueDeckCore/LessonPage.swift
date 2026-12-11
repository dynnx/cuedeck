import Foundation

/// The lesson player's stage: one scene as a page for the web view the cards use, so its LaTeX is
/// drawn as MathML exactly as on cards and its diagram as the SVG cards show. The page has no
/// script; the player moves the highlighted step with a one-line script of its own (`stepScript`),
/// and the page is also correct without it (the step is in the markup).
public enum LessonPage {
    public static func kicker(_ k: SceneKind) -> String {
        switch k {
        case .hook: "Think about it"
        case .explain: "The idea"
        case .steps: "Step by step"
        case .example: "Worked example"
        case .visual: "Picture it"
        case .mistake: "Watch out"
        case .check: "Your turn"
        case .recap: "Remember"
        }
    }

    /// `step`: the step being narrated (-1 before the first); earlier ones stay, dimmed.
    /// `diagram`: the scene's picture as SVG (renderVisual, or the card's own); "" for none.
    /// `math`: LaTeX → MathML (the app passes CardMath.transform).
    public static func html(_ scene: LessonScene, step: Int, diagram: String, accent: String = "#0a84ff",
                            textScale: Double = 1, reduceMotion: Bool = false, math: ((String) -> String)? = nil) -> String {
        let math = math ?? { $0 }
        let m = { (s: String) in math(CardPage.esc(s)) }
        var i = 0
        func enter() -> String { defer { i += 1 }; return " style=\"--i:\(i)\"" }
        // The kicker names the scene's part, unless the title already says it ("Your turn").
        let k = kicker(scene.kind)
        var body = k.caseInsensitiveCompare(scene.title) == .orderedSame ? "" : "<div class=\"kicker\"\(enter())>\(CardPage.esc(k))</div>"
        if !scene.title.isEmpty { body += "<h1\(enter())>\(m(scene.title))</h1>" }
        if !scene.show.isEmpty {
            // A line that is just a formula (maybe after a label) gets its own panel, large.
            let t = scene.show.trimmingCharacters(in: .whitespaces)
            if let r = try? NSRegularExpression(pattern: #"^([^\\]*?:\s+)?(\\\(.*\\\))$"#),
               let f = r.firstMatch(in: t, range: NSRange(location: 0, length: (t as NSString).length)),
               !(t as NSString).substring(with: f.range(at: 2)).dropFirst(2).dropLast(2).contains("\\(") {
                let ns = t as NSString
                let lead = f.range(at: 1).location == NSNotFound ? "" : ns.substring(with: f.range(at: 1)).replacingOccurrences(of: #":\s*$"#, with: "", options: .regularExpression)
                body += "<div class=\"show formula\"\(enter())>\(lead.isEmpty ? "" : "<span class=\"lead\">\(CardPage.esc(lead))</span>")\(m(ns.substring(with: f.range(at: 2))))</div>"
            } else {
                let big = scene.kind == .hook || scene.kind == .recap || scene.show.count < 60
                body += "<div class=\"show\(big ? " big" : "")\"\(enter())>\(m(scene.show))</div>"
            }
        }
        if !scene.steps.isEmpty {
            body += "<ol class=\"steps\"\(enter())>"
            for (k, st) in scene.steps.enumerated() {
                body += "<li class=\"\(stepClass(k, step))\">\(m(st.show))</li>"
            }
            body += "</ol>"
        }
        let svg = CardHTML.sanitizeDiagram(diagram)
        if !svg.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
            body += "<div class=\"diagram\"\(enter())>\(svg)</div>"
        } else if let v = scene.visual {
            body += "<div class=\"diagram text\"\(enter())>\(CardPage.esc(v.text))</div>"
        }
        if scene.kind == .check && !scene.question.isEmpty {
            body += "<div class=\"question\"\(enter())>\(m(scene.question))</div>"
        }
        return page(body, kind: scene.kind, accent: accent, textScale: textScale, reduceMotion: reduceMotion)
    }

    static func stepClass(_ k: Int, _ step: Int) -> String {
        k < step ? "step shown done" : k == step ? "step shown now" : "step"
    }

    /// Moves the highlight to step `n` (run by the app; the page itself has no script).
    public static func stepScript(_ n: Int, reduceMotion: Bool) -> String {
        """
        (function(n){var l=document.querySelectorAll('.step');for(var i=0;i<l.length;i++){l[i].className=i<n?'step shown done':i===n?'step shown now':'step';}var c=l[n];if(c&&c.scrollIntoView){c.scrollIntoView({block:'nearest',behavior:'\(reduceMotion ? "auto" : "smooth")'});}return l.length;})(\(n))
        """
    }

    static func page(_ body: String, kind: SceneKind, accent: String, textScale: Double, reduceMotion: Bool) -> String {
        let k = CardPage.clampScale(textScale)
        func px(_ n: Double) -> String { "\((n * k * 10).rounded() / 10)px" }
        let safeAccent = accent.range(of: #"^#[0-9a-fA-F]{6}$"#, options: .regularExpression) != nil ? accent : "#0a84ff"
        return """
        <!DOCTYPE html><html><head><meta charset="utf-8">
        <meta name="viewport" content="width=device-width, initial-scale=1, maximum-scale=1">
        <meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src 'unsafe-inline'; form-action 'none'; base-uri 'none'">
        <style>
        :root { color-scheme: light dark; --accent: \(safeAccent); --text: #1d1d1f; --text2: #6e6e73; --line: rgba(0,0,0,.1); --soft: color-mix(in srgb, var(--accent) 13%, transparent); --warn: #ff3b30; }
        @media (prefers-color-scheme: dark) { :root { --text: #f5f5f7; --text2: #a1a1a6; --line: rgba(255,255,255,.14); --soft: color-mix(in srgb, var(--accent) 24%, transparent); --warn: #ff453a; } }
        html, body { margin: 0; background: transparent; color: var(--text); -webkit-text-size-adjust: 100%; -webkit-user-select: none; user-select: none; -webkit-touch-callout: none; }
        body { font: -apple-system-body; font-size: \(px(20)); line-height: 1.45; padding: 18px 22px 28px; overflow-wrap: anywhere; }
        .kicker { font-size: \(px(13)); font-weight: 700; letter-spacing: .06em; text-transform: uppercase; color: var(--accent); margin-bottom: 6px; }
        .k-mistake .kicker { color: var(--warn); }
        h1 { font-size: \(px(27)); line-height: 1.2; margin: 0 0 16px; font-weight: 700; letter-spacing: -.01em; }
        .show { font-size: 1em; color: var(--text); margin: 0 0 18px; }
        .show.big { font-size: 1.3em; font-weight: 600; line-height: 1.35; }
        .show.formula { display: flex; flex-direction: column; align-items: center; gap: 6px; font-size: 1.7em; line-height: 1.2; text-align: center; padding: 18px 14px; border-radius: 18px; background: var(--soft); overflow-x: auto; }
        .show.formula .lead { font-size: 12px; font-weight: 700; letter-spacing: .08em; text-transform: uppercase; color: var(--accent, #0a84ff); }
        .show.formula math { font-size: 1em; }
        .k-hook .show.big, .k-recap .show.big { text-align: center; padding: 22px 12px; border-radius: 18px; background: var(--soft); }
        .k-mistake .show { padding: 14px 16px; border-radius: 14px; background: color-mix(in srgb, var(--warn) 11%, transparent); box-shadow: inset 3px 0 0 var(--warn); }
        ol.steps { list-style: none; margin: 4px 0 0; padding: 0; counter-reset: s; }
        .step { counter-increment: s; position: relative; margin: 0 0 10px; padding: 10px 14px 10px 46px; border-radius: 14px; font-size: 1.05em;
                opacity: 0; transform: translateY(10px); transition: opacity .35s ease, transform .35s ease, background-color .3s ease; }
        .step::before { content: counter(s); position: absolute; left: 12px; top: 50%; transform: translateY(-50%); width: 24px; height: 24px; border-radius: 12px;
                        font-size: \(px(13)); font-weight: 700; line-height: 24px; text-align: center; color: var(--text2); box-shadow: inset 0 0 0 1.5px var(--line); }
        .step.shown { opacity: 1; transform: none; }
        .step.done { opacity: .55; }
        .step.now { background: var(--soft); }
        .step.now::before { background: var(--accent); color: #fff; box-shadow: none; }
        .diagram { margin: 8px 0 18px; }
        .diagram.text { color: var(--text2); font-size: .9em; }
        .cd-fig { margin: 0 auto !important; max-width: 480px; padding: 14px 14px 12px; border-radius: 14px; box-shadow: inset 0 0 0 1px var(--line); color: var(--text); }
        .cd-fig-cap { margin: 0 0 10px !important; font-size: \(px(13)); font-weight: 600; color: var(--text2); text-align: center; }
        .cd-viz { display: block; width: 100%; height: auto; max-width: 448px; margin: 0 auto; }
        .cdv-a { fill: var(--accent); } .cdv-as { stroke: var(--accent); }
        .question { font-size: 1.1em; font-weight: 600; padding: 16px; border-radius: 16px; box-shadow: inset 0 0 0 1.5px var(--line); }
        math { font-family: "STIX Two Math", math; font-size: 1.08em; color: inherit; }
        math[display="block"] { display: block math; margin: .5em auto; overflow-x: auto; overflow-y: hidden; }
        code.tex { color: var(--text2); }
        .kicker, h1, .show, .steps, .diagram, .question { animation: rise .5s cubic-bezier(.2,.8,.2,1) both; animation-delay: calc(var(--i) * 90ms); }
        @keyframes rise { from { opacity: 0; transform: translateY(14px); } to { opacity: 1; transform: none; } }
        @media (prefers-reduced-motion: reduce) { * { animation: none !important; transition: opacity .2s linear !important; transform: none !important; } }
        body.reduce * { animation: none !important; transition: opacity .2s linear !important; transform: none !important; }
        </style></head><body class="k-\(kind.rawValue)\(reduceMotion ? " reduce" : "")">\(body)</body></html>
        """
    }
}
