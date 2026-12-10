import Foundation

// FSRS (Free Spaced Repetition Scheduler, the one Anki uses since 23.10) with Anki-style
// learning steps. Times are milliseconds since 1970, as in the sync file.

public enum CardState: Int, Sendable { case new = 0, learning = 1, review = 2, relearning = 3 }

public enum Rating: Int, CaseIterable, Sendable, Identifiable {
    case again = 1, hard, good, easy
    public var id: Int { rawValue }
    public var title: String {
        switch self { case .again: "Again"; case .hard: "Hard"; case .good: "Good"; case .easy: "Easy" }
    }
}

public struct Review: Equatable, Sendable {
    public var state: CardState = .new
    public var step: Int = 0
    public var due: Double = 0
    public var s: Double = 0
    public var d: Double = 0
    public var reps: Int = 0
    public var lapses: Int = 0
    public var last: Double = 0
    public var updated: Double = 0

    public init() {}

    public init?(json o: [String: Any]) {
        guard let st = J.num(o["state"]), let state = CardState(rawValue: Int(st)) else { return nil }
        self.state = state
        step = Int(J.num(o["step"]) ?? 0)
        due = J.num(o["due"]) ?? 0
        s = J.num(o["s"]) ?? 0
        d = J.num(o["d"]) ?? 0
        reps = Int(J.num(o["reps"]) ?? 0)
        lapses = Int(J.num(o["lapses"]) ?? 0)
        last = J.num(o["last"]) ?? 0
        updated = J.num(o["updated"]) ?? 0
    }

    public var json: [String: Any] {
        ["state": state.rawValue, "step": step, "due": due, "s": round6(s), "d": round6(d),
         "reps": reps, "lapses": lapses, "last": last, "updated": updated]
    }

    private func round6(_ x: Double) -> Double { (x * 1e6).rounded() / 1e6 }

    /// What an undo puts back: the review from before the answer (a new card if there was none),
    /// stamped `now`, or just after the answer it takes back if the clock was set back since, so the
    /// undo also wins over the undone answer on other devices (as `undoLast` in reviews.js).
    public static func undone(_ before: Review?, current: Review?, now: Double) -> Review {
        var r = before ?? Review()
        r.updated = max(now, (current?.updated ?? 0) + 1)
        return r
    }
}

public struct Scheduler: Sendable {
    /// FSRS-5 default weights.
    public var w: [Double] = [0.40255, 1.18385, 3.173, 15.69105, 7.1949, 0.5345, 1.4604, 0.0046, 1.54575, 0.1192,
                              1.01925, 1.9395, 0.11, 0.29605, 2.2698, 0.2315, 2.9898, 0.51655, 0.6621]
    public var retention: Double = 0.9
    public var learningSteps: [Double] = [60, 600]      // seconds
    public var relearningSteps: [Double] = [600]
    public var maxInterval: Double = 36500              // days

    static let decay = -0.5
    static let factor = 19.0 / 81.0
    static let day = 86_400_000.0

    public init(retention: Double = 0.9) { self.retention = retention }

    // MARK: FSRS formulas

    func initS(_ g: Rating) -> Double { max(w[g.rawValue - 1], 0.1) }
    func initD(_ g: Rating) -> Double { clampD(w[4] - exp(w[5] * Double(g.rawValue - 1)) + 1) }
    func clampD(_ d: Double) -> Double { min(max(d, 1), 10) }

    func nextD(_ d: Double, _ g: Rating) -> Double {
        let delta = -w[6] * Double(g.rawValue - 3)
        let damped = d + delta * (10 - d) / 9
        return clampD(w[7] * initD(.easy) + (1 - w[7]) * damped)
    }

    public func retrievability(elapsedDays t: Double, s: Double) -> Double {
        pow(1 + Scheduler.factor * max(t, 0) / max(s, 0.01), Scheduler.decay)
    }

    func recallS(d: Double, s: Double, r: Double, g: Rating) -> Double {
        let hard = g == .hard ? w[15] : 1
        let easy = g == .easy ? w[16] : 1
        return s * (exp(w[8]) * (11 - d) * pow(s, -w[9]) * (exp(w[10] * (1 - r)) - 1) * hard * easy + 1)
    }

    func forgetS(d: Double, s: Double, r: Double) -> Double {
        let f = w[11] * pow(d, -w[12]) * (pow(s + 1, w[13]) - 1) * exp(w[14] * (1 - r))
        return min(f, s)
    }

    /// Same-day review (learning steps): FSRS-5's short-term stability.
    func shortTermS(_ s: Double, _ g: Rating) -> Double {
        max(s * exp(w[17] * (Double(g.rawValue) - 3 + w[18])), 0.1)
    }

    /// Days until recall probability falls to the desired retention.
    public func interval(_ s: Double) -> Double {
        let i = s / Scheduler.factor * (pow(retention, 1 / Scheduler.decay) - 1)
        return min(max(i.rounded(), 1), maxInterval)
    }

    // MARK: Answering

    /// The review after answering `rating` at `now`.
    public func answer(_ current: Review?, _ rating: Rating, now: Double) -> Review {
        var r = current ?? Review()
        let old = r
        r.reps += 1
        r.last = now
        // Sync keeps the entry with the newer `updated`. After the clock was set back, `now` can be
        // older than the last answer, and this answer would lose to it on every device; it is the
        // newest change, so it gets a newer stamp. With a normal clock this is `now` (fsrs.js does the same).
        r.updated = max(now, old.updated + 1)

        switch old.state {
        case .new:
            r.s = initS(rating)
            r.d = initD(rating)
            learn(&r, steps: learningSteps, from: nil, rating, now: now, newCard: true)
        case .learning, .relearning:
            r.s = shortTermS(old.s > 0 ? old.s : initS(rating), rating)
            r.d = nextD(old.d > 0 ? old.d : initD(rating), rating)
            learn(&r, steps: old.state == .learning ? learningSteps : relearningSteps, from: old.step, rating, now: now, newCard: false)
        case .review:
            let elapsed = old.last > 0 ? (now - old.last) / Scheduler.day : 0
            let s = old.s > 0 ? old.s : 1
            let d = old.d > 0 ? old.d : 5
            let ret = retrievability(elapsedDays: elapsed, s: s)
            r.d = nextD(d, rating)
            if rating == .again {
                r.lapses += 1
                r.s = forgetS(d: d, s: s, r: ret)
                if let first = relearningSteps.first {
                    r.state = .relearning
                    r.step = 0
                    r.due = now + first * 1000
                } else {
                    r.state = .review
                    r.due = now + interval(r.s) * Scheduler.day
                }
            } else {
                // Hard < Good < Easy, always.
                let hs = recallS(d: d, s: s, r: ret, g: .hard)
                let gs = recallS(d: d, s: s, r: ret, g: .good)
                let es = recallS(d: d, s: s, r: ret, g: .easy)
                var hi = interval(hs), gi = interval(gs), ei = interval(es)
                hi = min(hi, gi)
                gi = max(gi, hi + 1)
                ei = max(ei, gi + 1)
                let pick: [Rating: (Double, Double)] = [.hard: (hs, hi), .good: (gs, gi), .easy: (es, ei)]
                let (ns, ni) = pick[rating]!
                r.s = ns
                r.state = .review
                r.step = 0
                r.due = now + min(ni, maxInterval) * Scheduler.day
            }
        }
        return r
    }

    private func learn(_ r: inout Review, steps: [Double], from step: Int?, _ g: Rating, now: Double, newCard: Bool) {
        let relearning = r.state == .relearning
        if newCard { r.state = .learning }
        func graduate(_ bonus: Double = 0) {
            r.state = .review
            r.step = 0
            r.due = now + (interval(r.s) + bonus) * Scheduler.day
        }
        guard !steps.isEmpty else { graduate(); return }
        let k = min(step ?? 0, steps.count - 1)
        switch g {
        case .again:
            r.step = 0
            r.due = now + steps[0] * 1000
        case .hard:
            r.step = k
            let delay = (k == 0 && steps.count > 1) ? (steps[0] + steps[1]) / 2 : (k == 0 ? steps[0] * 1.5 : steps[k])
            r.due = now + delay * 1000
        case .good:
            let next = (step == nil ? 0 : k) + 1
            if step == nil, steps.count > 1 {
                r.step = 1
                r.due = now + steps[1] * 1000
            } else if next < steps.count {
                r.step = next
                r.due = now + steps[next] * 1000
            } else {
                graduate()
            }
        case .easy:
            graduate(relearning ? 0 : 1)
        }
    }

    /// What each answer would do, for the button labels.
    public func preview(_ current: Review?, now: Double) -> [Rating: Double] {
        var out: [Rating: Double] = [:]
        for g in Rating.allCases { out[g] = answer(current, g, now: now).due - now }
        return out
    }

    /// "<1m", "10m", "3h", "4d", "2mo", "1.5y"
    public static func label(ms: Double) -> String {
        let s = ms / 1000
        if s < 60 { return "<1m" }
        if s < 3600 { return "\(Int((s / 60).rounded()))m" }
        if s < 86_400 { return "\(Int((s / 3600).rounded()))h" }
        let d = s / 86_400
        if d < 30 { return "\(Int(d.rounded()))d" }
        if d < 365 { let m = d / 30; return m < 10 ? String(format: "%.1fmo", m).replacingOccurrences(of: ".0mo", with: "mo") : "\(Int(m.rounded()))mo" }
        let y = d / 365
        return String(format: "%.1fy", y).replacingOccurrences(of: ".0y", with: "y")
    }

    /// `label` in words, for VoiceOver ("10m" would be read as ten metres): "less than a minute",
    /// "10 minutes", "1 day", "1.5 months", "2 years".
    public static func spokenLabel(ms: Double) -> String {
        let short = label(ms: ms)
        if short == "<1m" { return "less than a minute" }
        let units: [(String, String, String)] = [("mo", "month", "months"), ("m", "minute", "minutes"), ("h", "hour", "hours"),
                                                 ("d", "day", "days"), ("y", "year", "years")]
        for (suffix, one, many) in units where short.hasSuffix(suffix) {
            let n = String(short.dropLast(suffix.count))
            return "\(n) \(n == "1" ? one : many)"
        }
        return short
    }
}
