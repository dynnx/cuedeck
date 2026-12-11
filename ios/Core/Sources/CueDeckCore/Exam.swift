import Foundation

/// A deck's test date (docs/SYNC.md, `exams`): the same rules as `extension/lib/exam.js`.
/// `day` is "YYYY-MM-DD" (local); "" means the date was removed (kept so the removal syncs).
public struct Exam: Equatable, Sendable {
    public var day: String
    public var updated: Double

    public init(day: String, updated: Double) { self.day = day; self.updated = updated }

    public init?(json: Any?) {
        guard let o = json as? [String: Any], let d = o["day"] as? String else { return nil }
        guard d.isEmpty || Exam.midnight(d) != nil else { return nil }
        day = d
        updated = J.num(o["updated"]) ?? 0
    }

    public var json: [String: Any] { ["day": day, "updated": updated] }

    public static func read(_ raw: Any?) -> [String: Exam] {
        guard let o = raw as? [String: Any] else { return [:] }
        return o.compactMapValues { Exam(json: $0) }
    }

    /// Per deck the date changed last wins; on a tie `a` stays. A stamp more than a day ahead
    /// counts, and is written, as now.
    public static func merge(_ a: [String: Exam], _ b: [String: Exam], now: Double) -> [String: Exam] {
        var out = a
        for (k, v) in b {
            if let x = out[k], Stamp.seen(x.updated, now: now) >= Stamp.seen(v.updated, now: now) { continue }
            out[k] = v
        }
        return out.mapValues { e in Stamp.ahead(e.updated, now: now) ? Exam(day: e.day, updated: now) : e }
    }

    /// Local midnight of a "YYYY-MM-DD" day, in ms.
    public static func midnight(_ day: String, calendar: Calendar = .current) -> Double? {
        let p = day.split(separator: "-").compactMap { Int($0) }
        guard p.count == 3, day.count == 10,
              let d = calendar.date(from: DateComponents(year: p[0], month: p[1], day: p[2])) else { return nil }
        return d.timeIntervalSince1970 * 1000
    }

    /// "YYYY-MM-DD" of a date (local).
    public static func dayString(_ date: Date, calendar: Calendar = .current) -> String {
        let c = calendar.dateComponents([.year, .month, .day], from: date)
        return String(format: "%04d-%02d-%02d", c.year ?? 0, c.month ?? 0, c.day ?? 0)
    }

    /// Calendar days from today's study day (4 am start) to the test day: 0 = today, <0 = past.
    public func daysLeft(now: Double, calendar: Calendar = .current) -> Int? {
        guard !day.isEmpty, let t = Exam.midnight(day, calendar: calendar),
              let today = Exam.midnight(DayLog.dayKey(now, calendar: calendar), calendar: calendar) else { return nil }
        return Int(((t - today) / 86_400_000).rounded())
    }

    /// Set and today or later.
    public func isActive(now: Double, calendar: Calendar = .current) -> Bool { (daysLeft(now: now, calendar: calendar) ?? -1) >= 0 }

    /// 9 am on the test day, when recall is measured.
    public func testTime(calendar: Calendar = .current) -> Double { (Exam.midnight(day, calendar: calendar) ?? 0) + 9 * 3_600_000 }

    /// Start (4 am) of the day before the test.
    func eve(calendar: Calendar) -> Double {
        let m = Exam.midnight(day, calendar: calendar) ?? 0
        return StudyQueue.dayBounds(m - 12 * 3_600_000, calendar: calendar).start
    }

    /// Today's new-card limit: spread so every card is seen two days before the test, never below `base`.
    public func newLimit(unseen: Int, seenToday: Int, base: Int, now: Double, calendar: Calendar = .current) -> Int {
        guard let n = daysLeft(now: now, calendar: calendar), n >= 0 else { return base }
        let days = max(n - 1, 1)
        return max(base, Int((Double(unseen + seenToday) / Double(days)).rounded(.up)))
    }

    /// An answer's review, never due after the start of the day before the test (nor before tomorrow).
    public func clamp(_ r: Review, now: Double, calendar: Calendar = .current) -> Review {
        guard r.state == .review, isActive(now: now, calendar: calendar) else { return r }
        let latest = max(eve(calendar: calendar), StudyQueue.dayBounds(now, calendar: calendar).end)
        guard r.due > latest else { return r }
        var out = r
        out.due = latest
        return out
    }

    /// The reviews as the queue sees them: a card in review due after the day before the test, not
    /// answered on or after it, comes due on that day. Only `ids` (one deck's cards) change.
    public func dueForTest(_ reviews: [String: Review], ids: [String], now: Double, calendar: Calendar = .current) -> [String: Review] {
        guard isActive(now: now, calendar: calendar) else { return reviews }
        let e = eve(calendar: calendar)
        var out = reviews
        for id in ids {
            guard var r = reviews[id], r.state == .review, r.due > e, r.last < e else { continue }
            r.due = e
            out[id] = r
        }
        return out
    }

    /// Likelihood (0–1) of recalling a card at `at`; a card never studied counts as 0.
    public static func recall(_ r: Review?, at: Double, scheduler: Scheduler = Scheduler()) -> Double {
        guard let r, r.state != .new, r.last > 0 else { return 0 }
        return scheduler.retrievability(elapsedDays: max(at - r.last, 0) / 86_400_000, s: r.s > 0 ? r.s : 0.1)
    }

    /// Average predicted recall on test day over `ids`, as a whole percent, and how many are unseen.
    public func readiness(ids: [String], reviews: [String: Review], scheduler: Scheduler = Scheduler(),
                          calendar: Calendar = .current) -> (pct: Int, unseen: Int) {
        guard !ids.isEmpty, !day.isEmpty else { return (0, ids.count) }
        let at = testTime(calendar: calendar)
        var sum = 0.0, unseen = 0
        for id in ids {
            let r = reviews[id]
            if r == nil || r!.state == .new { unseen += 1 }
            sum += Exam.recall(r, at: at, scheduler: scheduler)
        }
        return (Int((sum / Double(ids.count) * 100).rounded()), unseen)
    }

    /// The `n` cards most likely to be missed on test day: studied cards by predicted recall
    /// (lowest first; more lapses breaks ties), then unseen ones.
    public func weakest(ids: [String], reviews: [String: Review], n: Int = 20, scheduler: Scheduler = Scheduler(),
                        calendar: Calendar = .current) -> [String] {
        let at = testTime(calendar: calendar)
        var seen: [(id: String, p: Double, lapses: Int)] = []
        var fresh: [String] = []
        for id in ids {
            if let r = reviews[id], r.state != .new { seen.append((id, Exam.recall(r, at: at, scheduler: scheduler), r.lapses)) } else { fresh.append(id) }
        }
        // Stable, like JS sort.
        let sorted = seen.enumerated().sorted { a, b in
            if a.element.p != b.element.p { return a.element.p < b.element.p }
            if a.element.lapses != b.element.lapses { return a.element.lapses > b.element.lapses }
            return a.offset < b.offset
        }.map(\.element.id)
        return Array((sorted + fresh).prefix(n))
    }

    /// "Test today", "Test tomorrow", "Test in 4 days", "Test on Fri, Dec 18".
    public func label(now: Double, calendar: Calendar = .current) -> String {
        guard let n = daysLeft(now: now, calendar: calendar) else { return "" }
        if n < 0 { return "Test date passed" }
        if n == 0 { return "Test today" }
        if n == 1 { return "Test tomorrow" }
        if n < 14 { return "Test in \(n) days" }
        let d = Date(timeIntervalSince1970: (Exam.midnight(day, calendar: calendar) ?? 0) / 1000)
        return "Test on " + d.formatted(.dateTime.weekday(.abbreviated).month(.abbreviated).day())
    }
}
