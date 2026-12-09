import Foundation

// Questions from a photographed assignment or worksheet, without a language model: numbered
// questions ("1.", "2)", "Q3:"), their lettered choices ("A)", "b.", "(c)") and an answer
// written on the page ("Answer: B", "Ans: 42"). A card per question; when the answer isn't on
// the page the back stays empty for the student to fill in.

public enum AssignmentText {
    struct Question {
        var page: Int
        var text: String
        var choices: [(letter: String, text: String)] = []
        var answer: String = ""
    }

    static let questionStart = try! NSRegularExpression(pattern: #"^\s*(?:Q(?:uestion)?\s*)?(\d{1,3})\s*[.):]\s+(\S.*)$"#, options: [.caseInsensitive])
    static let choiceStart = try! NSRegularExpression(pattern: #"^\s*\(?([A-Ea-e])\s*[).:]\s+(\S.*)$"#)
    static let answerLine = try! NSRegularExpression(pattern: #"^\s*(?:answer|ans)\s*[:.=-]?\s*(\S.*)$"#, options: [.caseInsensitive])

    static func match(_ re: NSRegularExpression, _ line: String) -> [String]? {
        guard let m = re.firstMatch(in: line, range: NSRange(line.startIndex..., in: line)) else { return nil }
        return (1..<m.numberOfRanges).map { i in Range(m.range(at: i), in: line).map { String(line[$0]) } ?? "" }
    }

    /// Lettered choices often come on one line: "A) 4  B) 5  C) 6". Split them.
    static func inlineChoices(_ line: String) -> [(String, String)] {
        let re = try! NSRegularExpression(pattern: #"(?:^|\s{2,}|\s)\(?([A-Ea-e])\)\s*"#)
        let ns = line as NSString
        let ms = re.matches(in: line, range: NSRange(location: 0, length: ns.length))
        guard ms.count >= 2 else { return [] }
        var out: [(String, String)] = []
        for (i, m) in ms.enumerated() {
            let start = m.range.location + m.range.length
            let end = i + 1 < ms.count ? ms[i + 1].range.location : ns.length
            let text = ns.substring(with: NSRange(location: start, length: max(0, end - start))).trimmingCharacters(in: .whitespaces)
            if text.isEmpty { return [] }
            out.append((ns.substring(with: m.range(at: 1)).uppercased(), text))
        }
        // Letters in order from A: a real list of choices, not a stray "a)".
        return out.enumerated().allSatisfy { $0.element.0 == String(UnicodeScalar(65 + $0.offset)!) } ? out : []
    }

    static func parse(_ pages: [PageText]) -> [Question] {
        var out: [Question] = []
        var cur: Question?
        func flush() { if let q = cur, !q.text.isEmpty { out.append(q) }; cur = nil }
        for page in pages {
            for raw in page.text.components(separatedBy: .newlines) {
                let line = raw.trimmingCharacters(in: .whitespaces)
                if line.isEmpty { continue }
                if let g = match(questionStart, line) {
                    flush()
                    cur = Question(page: page.number, text: g[1])
                    let inline = inlineChoices(g[1])
                    if !inline.isEmpty, let first = g[1].range(of: #"\(?A\)"#, options: .regularExpression) {
                        cur?.text = String(g[1][..<first.lowerBound]).trimmingCharacters(in: .whitespaces)
                        cur?.choices = inline.map { (letter: $0.0, text: $0.1) }
                    }
                    continue
                }
                guard cur != nil else { continue }
                if let g = match(answerLine, line) { cur?.answer = g[0]; continue }
                let inline = inlineChoices(line)
                if !inline.isEmpty { cur?.choices += inline.map { (letter: $0.0, text: $0.1) }; continue }
                if let g = match(choiceStart, line) { cur?.choices.append((letter: g[0].uppercased(), text: g[1])); continue }
                if cur!.choices.isEmpty {
                    cur?.text += " " + line
                } else if var last = cur?.choices.popLast() {
                    last.text += " " + line
                    cur?.choices.append(last)
                }
            }
        }
        flush()
        return out
    }

    /// Cards from the numbered questions on these pages (empty when there are none).
    public static func cards(_ pages: [PageText]) -> [DraftCard] {
        parse(pages).map { q in
            let esc = CardPage.esc
            var front = esc(q.text)
            var back = ""
            var wrong: [String] = []
            let answer = q.answer.trimmingCharacters(in: .whitespaces)
            if !q.choices.isEmpty {
                // "B", "(b)", "B) 5": the letter names a choice.
                let letter = answer.range(of: #"^\(?([A-Ea-e])(\)|\.|$|\s)"#, options: .regularExpression)
                    .map { String(answer[$0]).filter(\.isLetter).uppercased() }
                if let letter, let pick = q.choices.first(where: { $0.letter == letter }) {
                    back = esc(pick.text)
                    wrong = q.choices.filter { $0.letter != letter }.map(\.text)
                } else if !answer.isEmpty, let pick = q.choices.first(where: { QuizItems.same($0.text, answer) }) {
                    back = esc(pick.text)
                    wrong = q.choices.filter { $0.letter != pick.letter }.map(\.text)
                } else {
                    // No answer on the page: show the choices, the student picks.
                    front += "<br>" + q.choices.map { "\($0.letter)) \(esc($0.text))" }.joined(separator: "<br>")
                    back = esc(answer)
                }
            } else {
                back = esc(answer)
            }
            return DraftCard(type: .basic, front: front, back: back, page: q.page, wrong: wrong)
        }
    }
}
