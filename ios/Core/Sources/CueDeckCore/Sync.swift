import Foundation

// GitHub Gist sync (docs/SYNC.md). The browsers write their decks; this app writes the `reviews`
// part of cuedeck-sync.json and its own `ios-` decks, and never touches other files in the gist.

public protocol HTTP: Sendable {
    func send(_ req: URLRequest) async throws -> (Data, HTTPURLResponse)
}

public struct URLSessionHTTP: HTTP {
    public init() {}
    public func send(_ req: URLRequest) async throws -> (Data, HTTPURLResponse) {
        do {
            let (data, resp) = try await URLSession.shared.data(for: req)
            guard let http = resp as? HTTPURLResponse else { throw SyncError.offline }
            return (data, http)
        } catch let e as URLError {
            _ = e
            throw SyncError.offline
        }
    }
}

public struct GistClient: Sendable {
    public static let file = "cuedeck-sync.json"
    public static let sublingFile = "subling-sync.json"
    let api = URL(string: "https://api.github.com")!
    let token: String
    let http: HTTP

    public init(token: String, http: HTTP = URLSessionHTTP()) {
        self.token = token.trimmingCharacters(in: .whitespacesAndNewlines)
        self.http = http
    }

    func request(_ path: String, method: String = "GET", body: Any? = nil) async throws -> Any {
        var req = URLRequest(url: URL(string: path, relativeTo: api)!)
        req.httpMethod = method
        req.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
        req.setValue("application/vnd.github+json", forHTTPHeaderField: "Accept")
        req.setValue("2022-11-28", forHTTPHeaderField: "X-GitHub-Api-Version")
        req.cachePolicy = .reloadIgnoringLocalCacheData
        req.timeoutInterval = 60
        if let body {
            req.setValue("application/json", forHTTPHeaderField: "Content-Type")
            req.httpBody = try JSONSerialization.data(withJSONObject: body)
        }
        let (data, resp) = try await http.send(req)
        try GistClient.check(resp, data)
        return data.isEmpty ? [:] : try JSONSerialization.jsonObject(with: data)
    }

    static func check(_ resp: HTTPURLResponse, _ data: Data) throws {
        let code = resp.statusCode
        if (200..<300).contains(code) { return }
        let msg = ((try? JSONSerialization.jsonObject(with: data)) as? [String: Any])?["message"] as? String ?? ""
        let remaining = resp.value(forHTTPHeaderField: "x-ratelimit-remaining")
        if code == 429 || ((code == 403) && (remaining == "0" || msg.lowercased().contains("rate limit"))) {
            var when = "later"
            if let reset = resp.value(forHTTPHeaderField: "x-ratelimit-reset").flatMap(Double.init) {
                let f = DateFormatter(); f.timeStyle = .short; f.dateStyle = .none
                when = "after " + f.string(from: Date(timeIntervalSince1970: reset))
            }
            throw SyncError.rateLimited(when)
        }
        if code == 401 { throw SyncError.badToken }
        if code == 403 || code == 404 { throw SyncError.noGistAccess }
        throw SyncError.http(code, msg)
    }

    /// Newest gist with CueDeck's file, else Subling's sync gist (`withSubling`), else nil.
    public func find() async throws -> (id: String, hasFile: Bool)? {
        var subling: String?
        for page in 1...10 {
            guard let list = try await request("/gists?per_page=100&page=\(page)") as? [[String: Any]] else { break }
            for g in list {
                let files = g["files"] as? [String: Any] ?? [:]
                guard let id = g["id"] as? String else { continue }
                if files[GistClient.file] != nil { return (id, true) }
                if subling == nil && files[GistClient.sublingFile] != nil { subling = id }
            }
            if list.count < 100 { break }
        }
        return subling.map { ($0, false) }
    }

    /// The sync file's text, or nil if the gist has none. Throws noGistAccess if the gist is gone.
    public func read(_ id: String) async throws -> Data? {
        guard let g = try await request("/gists/\(id)") as? [String: Any] else { return nil }
        guard let f = (g["files"] as? [String: Any])?[GistClient.file] as? [String: Any] else { return nil }
        if (f["truncated"] as? Bool) == true, let raw = (f["raw_url"] as? String).flatMap(URL.init(string:)) {
            // Big files come from the raw URL, which needs no token (and is sent none).
            var req = URLRequest(url: raw)
            req.cachePolicy = .reloadIgnoringLocalCacheData
            let (data, resp) = try await http.send(req)
            try GistClient.check(resp, data)
            return data
        }
        return (f["content"] as? String)?.data(using: .utf8)
    }

    public func write(_ id: String, _ content: Data) async throws {
        let text = String(decoding: content, as: UTF8.self)
        _ = try await request("/gists/\(id)", method: "PATCH", body: ["files": [GistClient.file: ["content": text]]])
    }

    /// A new secret gist holding only the sync file (same description as the browsers use).
    public func create(_ content: Data) async throws -> String {
        let text = String(decoding: content, as: UTF8.self)
        let g = try await request("/gists", method: "POST", body: ["description": "CueDeck sync", "public": false,
                                                                    "files": [GistClient.file: ["content": text]]])
        guard let id = (g as? [String: Any])?["id"] as? String else { throw SyncError.http(0, "No gist id") }
        return id
    }
}

/// A device's clock can be wrong. An `updated` stamp more than a day ahead of this phone's clock
/// would win every merge until that date, so merges take it as now: they compare it as now and write
/// it as now, and the next real change wins (docs/SYNC.md, "Merge rules"; `seenAt` in sync.js).
public enum Stamp {
    public static let maxAhead = 86_400_000.0

    /// `t` as a merge compares it.
    public static func seen(_ t: Double, now: Double) -> Double { ahead(t, now: now) ? now : t }

    public static func ahead(_ t: Double, now: Double) -> Bool { t > now + maxAhead }
}

public enum Merge {
    /// Per card, the review that changed last wins; on a tie `a` is kept. A stamp more than a day
    /// after `now` counts, and is written, as now (`Stamp`).
    public static func reviews(_ a: [String: Review], _ b: [String: Review], now: Double) -> [String: Review] {
        var out = a.mapValues { settle($0, nil, now: now) }
        for (k, v) in b {
            if let x = out[k], Stamp.seen(x.updated, now: now) >= Stamp.seen(v.updated, now: now) { continue }
            out[k] = settle(v, out[k], now: now)
        }
        return out
    }

    /// The winner as it is kept: a stamp from the future becomes now. When the other side is the same
    /// review already brought back to an earlier now (a copy still holding the future stamp), that
    /// side is kept, so nothing is written again.
    static func settle(_ win: Review, _ lose: Review?, now: Double) -> Review {
        guard Stamp.ahead(win.updated, now: now) else { return win }
        var w = win
        if let l = lose, !Stamp.ahead(l.updated, now: now) {
            w.updated = l.updated
            if w == l { return l }
        }
        w.updated = now
        return w
    }
}

/// What the phone keeps after a sync that started from snapshots of its reviews, decks and edits:
/// the sync's result, plus whatever changed on the phone while the request was out (an answer, a
/// deck made, edited or deleted, a card edit). Nothing done during a sync may be lost.
public enum SyncReconcile {
    /// Per card the newer review wins, so an answer given while the sync ran stays.
    public static func reviews(result: [String: Review], current: [String: Review], now: Double) -> [String: Review] {
        Merge.reviews(result, current, now: now)
    }

    /// The merged phone decks, plus each deck made or changed on the phone during the sync (unless
    /// the merge has a newer entry for it). A deck the merge dropped, such as one Chrome moved to
    /// its library, stays gone.
    public static func phone(result: [String: [String: Any]], sent: [String: [String: Any]],
                             current: [String: [String: Any]]) -> [String: [String: Any]] {
        var out = result
        for (k, v) in current {
            if let s = sent[k], PhoneDecks.updated(v) <= PhoneDecks.updated(s) { continue }
            if let m = out[k], PhoneDecks.updated(m) >= PhoneDecks.updated(v) { continue }
            out[k] = v
        }
        return out
    }

    /// Unsent card edits: those that reached the file are forgotten, ones made or changed while the
    /// sync ran stay until the next one.
    public static func pendingEdits(sent: [String: [String: Any]], current: [String: [String: Any]],
                                    editsSent: Bool) -> [String: [String: Any]] {
        guard editsSent else { return current }
        return current.filter { k, v in
            guard let s = sent[k] else { return true }
            return CardEdits.updated(s) != CardEdits.updated(v)
        }
    }
}

public struct SyncResult: @unchecked Sendable {
    public var gistId: String?
    public var doc: SyncDoc?
    public var reviews: [String: Review]
    public var wrote: Bool
    /// This phone's decks after the merge (`ios-` ids, tombstones included).
    public var phone: [String: [String: Any]] = [:]
    /// The phone's edits are in the file now (written, or already there): they can be forgotten.
    public var editsSent = false
    /// Test dates after the merge (`exams`).
    public var exams: [String: Exam] = [:]
    /// Practice records after the merge (`practice`).
    public var practice: [String: PracticeRecord] = [:]
}

public enum SyncEngine {
    /// Reads the gist, merges this phone's reviews and decks in, writes back only if they changed.
    /// Returns the merged reviews, the phone's merged decks and the file (nil doc: no CueDeck file
    /// in the gist and nothing from the phone to put there).
    public static func sync(client: GistClient, gistId: String?, local: [String: Review],
                            phone: [String: [String: Any]] = [:], edits: [String: [String: Any]] = [:],
                            exams: [String: Exam] = [:], practice: [String: PracticeRecord] = [:],
                            now: Double) async throws -> SyncResult {
        var id = gistId
        var data: Data?
        var found = false
        if let known = id {
            do { data = try await client.read(known); found = data != nil } catch SyncError.noGistAccess { id = nil }
        }
        if !found {
            if let f = try await client.find() {
                id = f.id
                if f.hasFile { data = try await client.read(f.id) }
            } else {
                id = nil
            }
        }
        // Only the phone's own decks would start a file; reviews alone have no decks to belong to.
        let hasPhoneDecks = phone.values.contains { !PhoneDecks.deleted($0) }
        if data == nil && !hasPhoneDecks { return SyncResult(gistId: id, doc: nil, reviews: local, wrote: false, phone: phone, exams: exams, practice: practice) }

        var doc = try data.map { try SyncDoc(data: $0) } ?? SyncDoc.empty()
        let remote = doc.reviews
        let merged = Merge.reviews(remote, local, now: now)
        let remoteDecks = doc.raw["decks"] as? [String: Any] ?? [:]
        let m = PhoneDecks.merge(local: phone, remoteDecks: remoteDecks, now: now)
        var changed = data == nil
        if merged != remote { doc.reviews = merged; changed = true }
        if !PhoneDecks.same(m.decks, remoteDecks) { doc.raw["decks"] = m.decks; changed = true }
        // Card edits for browser decks: per key the newer one wins (a stamp from a clock far ahead
        // is written as now). Every other top-level key (including ones this app doesn't know)
        // rides along in doc.raw untouched.
        let remoteEdits = CardEdits.read(doc.raw["edits"])
        let newer = CardEdits.merge(remoteEdits, edits, now: now).filter { k, v in
            remoteEdits[k].map { CardEdits.updated($0) != CardEdits.updated(v) } ?? true
        }
        if !newer.isEmpty {
            var out = doc.raw["edits"] as? [String: Any] ?? [:]
            for (k, v) in newer { out[k] = v }
            doc.raw["edits"] = out
            changed = true
        }
        // Test dates: per deck the newer one wins, from either side.
        let remoteExams = Exam.read(doc.raw["exams"])
        let mergedExams = Exam.merge(remoteExams, exams, now: now)
        if mergedExams != remoteExams {
            doc.raw["exams"] = mergedExams.mapValues { $0.json }
            changed = true
        }
        // Practice records: per deck the newer one, best scores combined.
        let remotePractice = PracticeRecord.readSync(doc.raw["practice"])
        let mergedPractice = PracticeRecord.merge(remotePractice, practice)
        if mergedPractice != remotePractice {
            doc.raw["practice"] = mergedPractice.mapValues { $0.syncJSON }
            changed = true
        }
        var wrote = false
        if changed {
            doc.raw["updated"] = max(Stamp.seen(doc.updated, now: now), now)
            if let id { try await client.write(id, try doc.data()) } else { id = try await client.create(try doc.data()) }
            wrote = true
        }
        return SyncResult(gistId: id, doc: doc, reviews: merged, wrote: wrote, phone: m.phone, editsSent: true, exams: mergedExams, practice: mergedPractice)
    }
}
