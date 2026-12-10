import Foundation

// Pictures on a photographed or scanned page: diagrams, graphs, maps, drawings. The app reads the
// page's text with Vision (each line with its box); what's left that is drawn ink, not text, is a
// figure. The words written inside a figure (a diagram's labels) stay with it and describe it to
// the model as "[Figure n: label, label]" at its place in the page text. The pure parts live here;
// pixels and Vision are the app's.

/// A rectangle in page coordinates from 0 to 1, origin at the top left.
public struct Box: Hashable, Sendable {
    public var x, y, w, h: Double
    public init(x: Double, y: Double, w: Double, h: Double) { self.x = x; self.y = y; self.w = w; self.h = h }
    public var maxX: Double { x + w }
    public var maxY: Double { y + h }
    public var area: Double { w * h }
    public var midX: Double { x + w / 2 }
    public var midY: Double { y + h / 2 }
    func grown(_ d: Double) -> Box { Box(x: x - d, y: y - d, w: w + 2 * d, h: h + 2 * d) }
    func intersects(_ o: Box) -> Bool { x < o.maxX && o.x < maxX && y < o.maxY && o.y < maxY }
    func union(_ o: Box) -> Box {
        let nx = min(x, o.x), ny = min(y, o.y)
        return Box(x: nx, y: ny, w: max(maxX, o.maxX) - nx, h: max(maxY, o.maxY) - ny)
    }
    func contains(x px: Double, y py: Double) -> Bool { px >= x && px <= maxX && py >= y && py <= maxY }
    /// Clamped to the page.
    public var clamped: Box {
        let nx = max(0, x), ny = max(0, y)
        return Box(x: nx, y: ny, w: min(1, maxX) - nx, h: min(1, maxY) - ny)
    }
}

/// One line of text Vision read, with where it is on the page.
public struct TextLine: Hashable, Sendable {
    public var box: Box
    public var text: String
    public init(box: Box, text: String) { self.box = box; self.text = text }
}

/// A figure found on a page: where it is, and the words written in it.
public struct FoundFigure: Hashable, Sendable {
    public var box: Box
    public var labels: [String]
}

public enum Figures {
    /// At most this many figures a page.
    static let perPage = 6

    /// The figures on a page. `gray` and `chroma` are `width × height` pixels (rows top to bottom):
    /// brightness, and colourfulness (largest minus smallest of red, green and blue). The page is
    /// best scaled to about 300 pixels on its long side.
    public static func find(width w: Int, height h: Int, gray: [UInt8], chroma: [UInt8], text: [TextLine]) -> [FoundFigure] {
        guard w >= 32, h >= 32, gray.count == w * h, chroma.count == w * h else { return [] }
        let W = Double(w), H = Double(h)

        // Ink: darker than the paper around it (an adaptive threshold, so shadows and uneven light
        // don't count), or clearly coloured.
        var integral = [Int](repeating: 0, count: (w + 1) * (h + 1))
        for y in 0..<h {
            var row = 0
            for x in 0..<w {
                row += Int(gray[y * w + x])
                integral[(y + 1) * (w + 1) + x + 1] = integral[y * (w + 1) + x + 1] + row
            }
        }
        let r = max(4, max(w, h) / 16)
        var ink = [Bool](repeating: false, count: w * h)
        let mx = max(1, Int(W * 0.02)), my = max(1, Int(H * 0.02))
        for y in my..<(h - my) {
            let y0 = max(0, y - r), y1 = min(h, y + r + 1)
            for x in mx..<(w - mx) {
                let x0 = max(0, x - r), x1 = min(w, x + r + 1)
                let sum = integral[y1 * (w + 1) + x1] - integral[y0 * (w + 1) + x1] - integral[y1 * (w + 1) + x0] + integral[y0 * (w + 1) + x0]
                let mean = sum / ((x1 - x0) * (y1 - y0))
                let g = Int(gray[y * w + x])
                ink[y * w + x] = mean - g > 26 || chroma[y * w + x] > 70
            }
        }

        // Text isn't a figure: rub out every line Vision read (a diagram's labels come back later).
        for line in text {
            let pad = line.box.h * 0.25
            let b = line.box.grown(pad).clamped
            let x0 = Int(b.x * W), x1 = min(w, Int((b.maxX * W).rounded(.up)))
            let y0 = Int(b.y * H), y1 = min(h, Int((b.maxY * H).rounded(.up)))
            guard x0 < x1, y0 < y1 else { continue }
            for y in y0..<y1 { for x in x0..<x1 { ink[y * w + x] = false } }
        }

        // Join the strokes of one drawing, then take the connected parts.
        let d = max(2, max(w, h) / 70)
        let joined = dilate(ink, w: w, h: h, r: d)
        var seen = [Bool](repeating: false, count: w * h)
        var boxes: [(Box, Int)] = []
        var stack: [Int] = []
        for start in 0..<(w * h) where joined[start] && !seen[start] {
            var minX = w, minY = h, maxX = 0, maxY = 0
            seen[start] = true
            stack.append(start)
            while let i = stack.popLast() {
                let x = i % w, y = i / w
                minX = min(minX, x); maxX = max(maxX, x); minY = min(minY, y); maxY = max(maxY, y)
                for n in [i - 1, i + 1, i - w, i + w] where n >= 0 && n < w * h && !seen[n] && joined[n] {
                    if (n == i - 1 || n == i + 1) && n / w != y { continue }
                    seen[n] = true
                    stack.append(n)
                }
            }
            // The box of the ink itself (the joining made it a little larger).
            let b = Box(x: Double(minX + d) / W, y: Double(minY + d) / H, w: Double(maxX - minX - 2 * d + 1) / W, h: Double(maxY - minY - 2 * d + 1) / H)
            guard b.w > 0, b.h > 0 else { continue }
            var count = 0
            for y in max(0, minY)...min(h - 1, maxY) { for x in max(0, minX)...min(w - 1, maxX) where ink[y * w + x] { count += 1 } }
            boxes.append((b, count))
        }

        // Parts of one figure lie close together: merge them.
        var merged = boxes.filter { $0.1 >= 6 }
        var changed = true
        while changed {
            changed = false
            outer: for i in 0..<merged.count {
                for j in (i + 1)..<merged.count where merged[i].0.grown(0.03).intersects(merged[j].0) {
                    merged[i] = (merged[i].0.union(merged[j].0), merged[i].1 + merged[j].1)
                    merged.remove(at: j)
                    changed = true
                    break outer
                }
            }
        }

        var out: [FoundFigure] = []
        for (b0, count) in merged {
            guard b0.w >= 0.10, b0.h >= 0.06, b0.area >= 0.025 else { continue }
            let density = Double(count) / (b0.area * W * H)
            guard density >= 0.015 else { continue }
            // The labels: short lines of text in or touching the drawing.
            var b = b0
            let near = b0.grown(0.02)
            let labels = text.filter { near.intersects($0.box) && $0.box.w < 0.5 }
            for l in labels { b = b.union(l.box) }
            // Several lines of prose inside means this is a block of text with lines or a frame
            // around it (ruled paper, a text box), not a picture.
            let prose = text.filter { b.contains(x: $0.box.midX, y: $0.box.midY) && $0.box.w >= 0.5 }
            guard prose.count < 3 else { continue }
            let words = text.filter { b.contains(x: $0.box.midX, y: $0.box.midY) }
                .sorted { ($0.box.y, $0.box.x) < ($1.box.y, $1.box.x) }
                .map { $0.text.trimmingCharacters(in: .whitespaces) }
                .filter { !$0.isEmpty }
            out.append(FoundFigure(box: b.clamped, labels: Array(words.prefix(12)).map { String($0.prefix(40)) }))
        }
        // A photo of a picture with almost no text is all figure.
        if out.isEmpty && text.count <= 2, let first = merged.first?.0 {
            let all = merged.dropFirst().reduce(first) { $0.union($1.0) }
            let inked = merged.reduce(0) { $0 + $1.1 }
            if all.area >= 0.3 && Double(inked) / (all.area * W * H) >= 0.015 {
                out.append(FoundFigure(box: all.clamped, labels: text.map(\.text)))
            }
        }
        return Array(out.sorted { ($0.box.y, $0.box.x) < ($1.box.y, $1.box.x) }.prefix(perPage))
    }

    /// Square dilation by `r` pixels (two passes of a sliding count).
    static func dilate(_ m: [Bool], w: Int, h: Int, r: Int) -> [Bool] {
        var rows = [Bool](repeating: false, count: w * h)
        for y in 0..<h {
            var n = 0
            for x in 0..<min(w, r) where m[y * w + x] { n += 1 }
            for x in 0..<w {
                if x + r < w, m[y * w + x + r] { n += 1 }
                if x - r - 1 >= 0, m[y * w + x - r - 1] { n -= 1 }
                rows[y * w + x] = n > 0
            }
        }
        var out = [Bool](repeating: false, count: w * h)
        for x in 0..<w {
            var n = 0
            for y in 0..<min(h, r) where rows[y * w + x] { n += 1 }
            for y in 0..<h {
                if y + r < h, rows[(y + r) * w + x] { n += 1 }
                if y - r - 1 >= 0, rows[(y - r - 1) * w + x] { n -= 1 }
                out[y * w + x] = n > 0
            }
        }
        return out
    }

    // MARK: - Page text with figures in it

    /// "[Figure 2: nucleus, cell wall]" (or "[Figure 2]" with no words in it).
    public static func marker(_ n: Int, labels: [String]) -> String {
        labels.isEmpty ? "[Figure \(n)]" : "[Figure \(n): \(labels.joined(separator: ", "))]"
    }

    /// The page's text in Vision's reading order, without the words inside figures, and each
    /// figure's marker as its own paragraph where the figure starts. `numbers` are the figures'
    /// numbers in the document.
    public static func pageText(lines: [TextLine], figures: [FoundFigure], numbers: [Int]) -> String {
        var out: [String] = []
        var placed = Set<Int>()
        func place(upTo y: Double) {
            for (i, f) in figures.enumerated() where !placed.contains(i) && f.box.y <= y {
                placed.insert(i)
                out.append("")
                out.append(marker(i < numbers.count ? numbers[i] : i + 1, labels: f.labels))
                out.append("")
            }
        }
        for l in lines {
            if figures.contains(where: { $0.box.contains(x: l.box.midX, y: l.box.midY) }) { continue }
            place(upTo: l.box.midY)
            out.append(l.text)
        }
        place(upTo: .infinity)
        return out.joined(separator: "\n").trimmingCharacters(in: .whitespacesAndNewlines)
    }

    static let markerRe = #"\[Figure (\d+)(?::[^\]\n]*)?\]"#

    /// The page text without figure markers (for the cards made without the model).
    public static func strip(_ text: String) -> String {
        text.replacingOccurrences(of: #"\n*"# + markerRe + #"\n*"#, with: "\n\n", options: .regularExpression)
            .trimmingCharacters(in: .whitespacesAndNewlines)
    }

    /// The figure numbers whose markers are in the text.
    public static func numbers(in text: String) -> [Int] {
        text.matches(of: try! Regex(markerRe)).compactMap { m in (m.output[1].substring).flatMap { Int($0) } }
    }

    /// A marker the model copied into a card becomes plain words: "as shown in [Figure 2: …]" →
    /// "as shown in the figure".
    public static func unmark(_ s: String) -> String {
        s.replacingOccurrences(of: #"\s*\(?"# + markerRe + #"\)?"#, with: " the figure", options: .regularExpression)
            .replacingOccurrences(of: #"\b(the|a|this) the figure"#, with: "the figure", options: [.regularExpression, .caseInsensitive])
            .replacingOccurrences(of: #"^ the figure"#, with: "The figure", options: .regularExpression)
            .replacingOccurrences(of: #"\s{2,}"#, with: " ", options: .regularExpression)
            .trimmingCharacters(in: .whitespaces)
    }

    /// Whether a question asks about a picture ("the diagram", "shown below", "labeled A", "graph").
    public static func mentionsFigure(_ s: String) -> Bool {
        s.range(of: #"\b(diagram|figure|fig\.|graph|chart|picture|image|illustration|drawing|map|photo|sketch|shown|labell?ed|pictured|below|above)\b"#,
                options: [.regularExpression, .caseInsensitive]) != nil
    }
}
