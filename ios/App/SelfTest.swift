import Foundation
import CueDeckCore

/// Developer check, off unless launched with `-CueDeckModelTest <file in Documents>`: makes cards
/// from that PDF with the on-device model and writes Documents/model-test.json (status, timing,
/// cards or the error), so a real iPhone run can be read back with devicectl.
enum SelfTest {
    static func runIfAsked() async {
        guard let name = UserDefaults.standard.string(forKey: "CueDeckModelTest"), !name.isEmpty else { return }
        let docs = FileManager.default.urls(for: .documentDirectory, in: .userDomainMask)[0]
        let out = docs.appendingPathComponent("model-test.json")
        var report: [String: Any] = ["started": Date().timeIntervalSince1970, "status": String(describing: ModelStatus.current)]
        let t0 = Date()
        do {
            let doc = try PDFReader.read(docs.appendingPathComponent(name))
            report["title"] = doc.title
            report["pages"] = doc.pageCount
            let opts = MakeOptions(deckName: doc.title, pages: 1...max(doc.pageCount, 1), amount: .normal, useModel: true)
            let cards = try await CardMaker.make(doc.pages, title: doc.title, options: opts) { _ in }
            report["cards"] = cards.map { ["type": $0.type.rawValue, "front": $0.front, "back": $0.back, "hint": $0.hint, "extra": $0.extra, "page": $0.page ?? -1, "tags": $0.tags] as [String: Any] }
        } catch {
            report["error"] = "\(error)"
            report["errorText"] = error.localizedDescription
        }
        report["seconds"] = Date().timeIntervalSince(t0)
        if let data = try? JSONSerialization.data(withJSONObject: report, options: [.prettyPrinted, .sortedKeys]) { try? data.write(to: out) }
    }
}
