import Foundation

/// What was studied today on this phone, for the daily limits. A day starts at 4 am, as in Anki.
public struct DayLog: Codable, Equatable, Sendable {
    public var day: String = ""
    public var newSeen: [String: Int] = [:]     // deck id → new cards started today
    public var reviewed: [String: Int] = [:]    // deck id → review cards answered today

    public init() {}

    public static func dayKey(_ now: Double, calendar: Calendar = .current) -> String {
        let d = Date(timeIntervalSince1970: now / 1000).addingTimeInterval(-4 * 3600)
        let c = calendar.dateComponents([.year, .month, .day], from: d)
        return String(format: "%04d-%02d-%02d", c.year ?? 0, c.month ?? 0, c.day ?? 0)
    }

    /// The day's log, reset when the day has changed.
    public func current(_ now: Double, calendar: Calendar = .current) -> DayLog {
        let k = DayLog.dayKey(now, calendar: calendar)
        if k == day { return self }
        var fresh = DayLog()
        fresh.day = k
        return fresh
    }
}

public struct Limits: Equatable, Sendable {
    public var newPerDay: Int
    public var reviewsPerDay: Int
    /// Deck id → new cards a day for that deck (a test date, Exam.newLimit).
    public var perDeckNew: [String: Int] = [:]
    public init(newPerDay: Int = 20, reviewsPerDay: Int = 200, perDeckNew: [String: Int] = [:]) {
        self.newPerDay = newPerDay; self.reviewsPerDay = reviewsPerDay; self.perDeckNew = perDeckNew
    }
}

public struct Counts: Equatable, Sendable {
    public var new = 0, learn = 0, review = 0
    public init(new: Int = 0, learn: Int = 0, review: Int = 0) { self.new = new; self.learn = learn; self.review = review }
    public var total: Int { new + learn + review }
}

public enum StudyQueue {
    /// Start of the study day (4 am local) that contains `now`, and the start of the next one.
    public static func dayBounds(_ now: Double, calendar: Calendar = .current) -> (start: Double, end: Double) {
        let shifted = Date(timeIntervalSince1970: now / 1000).addingTimeInterval(-4 * 3600)
        let midnight = calendar.startOfDay(for: shifted)
        let start = midnight.addingTimeInterval(4 * 3600)
        let end = calendar.date(byAdding: .day, value: 1, to: midnight)!.addingTimeInterval(4 * 3600)
        return (start.timeIntervalSince1970 * 1000, end.timeIntervalSince1970 * 1000)
    }

    public struct Plan: Sendable {
        public var learning: [StudyCard] = []      // due now, soonest first
        public var reviews: [StudyCard] = []
        public var new: [StudyCard] = []
        public var later: [(card: StudyCard, due: Double)] = []   // learning, due later today
        public var counts: Counts { Counts(new: new.count, learn: learning.count, review: reviews.count) }
    }

    /// Everything due in `decks` now, within each deck's limits. Like Anki, a card whose sibling
    /// (same note, other side or gap) was answered today waits until tomorrow, unless it is
    /// already being learned.
    public static func plan(decks: [Deck], reviews: [String: Review], log: DayLog, limits: Limits,
                            now: Double, calendar: Calendar = .current) -> Plan {
        let (start, end) = dayBounds(now, calendar: calendar)
        let today = log.current(now, calendar: calendar)
        var out = Plan()
        for deck in decks {
            let cards = deck.studyCards
            var answeredToday = Set<String>()
            for c in cards { if let r = reviews[c.id], r.last >= start { answeredToday.insert(c.card.id) } }
            var newLeft = max((limits.perDeckNew[deck.id] ?? limits.newPerDay) - (today.newSeen[deck.id] ?? 0), 0)
            var reviewLeft = max(limits.reviewsPerDay - (today.reviewed[deck.id] ?? 0), 0)
            var reviewsDue: [(StudyCard, Double)] = []
            for c in cards {
                let r = reviews[c.id]
                switch r?.state ?? .new {
                case .learning, .relearning:
                    let due = r!.due
                    if due <= now { out.learning.append(c) } else if due < end { out.later.append((c, due)) }
                case .review:
                    if r!.due < end && !answeredToday.contains(c.card.id) { reviewsDue.append((c, r!.due)) }
                case .new:
                    if newLeft > 0 && !answeredToday.contains(c.card.id) {
                        // Only one card per note on its first day.
                        if !out.new.contains(where: { $0.card.id == c.card.id }) {
                            out.new.append(c)
                            newLeft -= 1
                        }
                    }
                }
            }
            for (c, _) in reviewsDue.sorted(by: { $0.1 < $1.1 }) where reviewLeft > 0 {
                out.reviews.append(c)
                reviewLeft -= 1
            }
        }
        let dueOf = { (c: StudyCard) in reviews[c.id]?.due ?? 0 }
        out.learning.sort { dueOf($0) < dueOf($1) }
        out.later.sort { $0.due < $1.due }
        return out
    }

    /// The next card to show: learning cards that are due, then reviews and new cards mixed
    /// (one new card after every few reviews), then learning cards due in the next 20 minutes.
    public static func next(_ plan: Plan, answeredInSession: Int, now: Double, learnAhead: Double = 20 * 60_000) -> StudyCard? {
        if let c = plan.learning.first { return c }
        if !plan.reviews.isEmpty && !plan.new.isEmpty {
            let every = max(plan.reviews.count / max(plan.new.count, 1), 1)
            return (answeredInSession % (every + 1) == every) ? plan.new.first : plan.reviews.first
        }
        if let c = plan.reviews.first ?? plan.new.first { return c }
        if let l = plan.later.first, l.due - now <= learnAhead { return l.card }
        return nil
    }
}

public extension DayLog {
    /// Count an answer against the day's limits.
    mutating func record(_ card: StudyCard, before: Review?, now: Double, calendar: Calendar = .current) {
        self = current(now, calendar: calendar)
        switch before?.state ?? .new {
        case .new: newSeen[card.deckId, default: 0] += 1
        case .review: reviewed[card.deckId, default: 0] += 1
        default: break
        }
    }
}
