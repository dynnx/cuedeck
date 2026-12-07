import Foundation

// GitHub Gist sync (docs/SYNC.md). The browsers write the decks; this app writes only the
// `reviews` part of cuedeck-sync.json and never touches other files in the gist.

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
}

public enum Merge {
    /// Per card, the review that changed last wins.
    public static func reviews(_ a: [String: Review], _ b: [String: Review]) -> [String: Review] {
        var out = a
        for (k, v) in b { if let x = out[k], x.updated >= v.updated { continue }; out[k] = v }
        return out
    }
}

public struct SyncResult: Sendable {
    public var gistId: String?
    public var doc: SyncDoc?
    public var reviews: [String: Review]
    public var wrote: Bool
}

public enum SyncEngine {
    /// Reads the gist, merges this phone's reviews in, writes back only if they changed.
    /// Returns the merged reviews and the decks to show (nil doc: no CueDeck decks in the gist yet).
    public static func sync(client: GistClient, gistId: String?, local: [String: Review], now: Double) async throws -> SyncResult {
        var id = gistId
        var data: Data?
        if let known = id {
            do { data = try await client.read(known) } catch SyncError.noGistAccess { id = nil }
        }
        if data == nil {
            guard let found = try await client.find() else { return SyncResult(gistId: nil, doc: nil, reviews: local, wrote: false) }
            id = found.id
            if found.hasFile { data = try await client.read(found.id) }
        }
        guard let id, let data else { return SyncResult(gistId: id, doc: nil, reviews: local, wrote: false) }
        var doc = try SyncDoc(data: data)
        let remote = doc.reviews
        let merged = Merge.reviews(remote, local)
        var wrote = false
        if merged != remote {
            doc.reviews = merged
            doc.raw["updated"] = max(doc.updated, now)
            try await client.write(id, try doc.data())
            wrote = true
        }
        return SyncResult(gistId: id, doc: doc, reviews: merged, wrote: wrote)
    }
}
