import Foundation
import PDFKit
import UIKit
import Vision
import VisionKit
import SwiftUI
import CueDeckCore

/// A document to make cards from: a PDF's pages (text layer, or text read from the page images
/// later), or pages scanned with the camera.
struct SourceDocument: Sendable {
    var title: String
    /// Raw page text, one entry per page (page numbers start at 1). Pages with no text layer are
    /// empty until `recognize` reads them.
    var pages: [PageText]
    /// The PDF on disk, for reading scanned pages (nil for camera scans, which are read at once).
    var fileURL: URL?

    var pageCount: Int { pages.count }
}

enum PDFReadError: LocalizedError {
    case unreadable, locked, empty

    var errorDescription: String? {
        switch self {
        case .unreadable: return "This file couldn't be opened as a PDF."
        case .locked: return "This PDF is password-protected. Remove the password and try again."
        case .empty: return "This PDF has no pages."
        }
    }
}

enum PDFReader {
    /// Copies a PDF the app was handed (file importer, "Open in CueDeck") into the app's own
    /// caches folder, so it can be read after the original goes away.
    static func copyIn(_ url: URL) throws -> URL {
        let scoped = url.startAccessingSecurityScopedResource()
        defer { if scoped { url.stopAccessingSecurityScopedResource() } }
        let dir = FileManager.default.urls(for: .cachesDirectory, in: .userDomainMask)[0].appendingPathComponent("Imports", isDirectory: true)
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        let dest = dir.appendingPathComponent(UUID().uuidString + "-" + url.lastPathComponent)
        try FileManager.default.copyItem(at: url, to: dest)
        // "Open in" puts a copy in Documents/Inbox; ours is made, so that one can go.
        if url.path.contains("/Documents/Inbox/") { try? FileManager.default.removeItem(at: url) }
        return dest
    }

    /// The text layer of every page (fast; no OCR yet).
    static func read(_ url: URL) throws -> SourceDocument {
        guard let doc = PDFDocument(url: url) else { throw PDFReadError.unreadable }
        if doc.isLocked && !doc.unlock(withPassword: "") { throw PDFReadError.locked }
        guard doc.pageCount > 0 else { throw PDFReadError.empty }
        var pages: [PageText] = []
        for i in 0..<doc.pageCount {
            pages.append(PageText(number: i + 1, text: doc.page(at: i)?.string ?? ""))
        }
        let meta = doc.documentAttributes?[PDFDocumentAttribute.titleAttribute] as? String
        let name = url.lastPathComponent.replacingOccurrences(of: #"^[0-9A-F-]{36}-"#, with: "", options: .regularExpression)
        return SourceDocument(title: PDFText.title(metadata: meta, fileName: name), pages: pages, fileURL: url)
    }

    /// Reads the pages in `range` that have no text layer from their rendered image.
    static func recognize(_ source: SourceDocument, range: ClosedRange<Int>,
                          progress: @Sendable (Int, Int) async -> Void) async throws -> SourceDocument {
        guard let url = source.fileURL, let doc = PDFDocument(url: url) else { return source }
        var out = source
        let todo = range.filter { n in n <= out.pages.count && PDFText.needsOCR(out.pages[n - 1].text) }
        for (i, n) in todo.enumerated() {
            try Task.checkCancellation()
            await progress(i + 1, todo.count)
            guard let page = doc.page(at: n - 1) else { continue }
            let box = page.bounds(for: .mediaBox)
            let scale = 2000 / max(box.width, box.height, 1)
            let image = page.thumbnail(of: CGSize(width: box.width * scale, height: box.height * scale), for: .mediaBox)
            if let cg = image.cgImage { out.pages[n - 1].text = try await OCR.text(cg) }
        }
        return out
    }
}

extension UIImage {
    /// The pixels the way the photo is seen: a portrait iPhone photo is stored sideways with an
    /// orientation flag, which `cgImage` ignores and text recognition would read rotated.
    var uprightCGImage: CGImage? {
        guard imageOrientation != .up else { return cgImage }
        // Large photos are scaled to at most 3000 px on the long side: plenty for text.
        let scale = min(1, 3000 / max(size.width, size.height, 1))
        let target = CGSize(width: size.width * scale, height: size.height * scale)
        let format = UIGraphicsImageRendererFormat()
        format.scale = 1
        return UIGraphicsImageRenderer(size: target, format: format).image { _ in draw(in: CGRect(origin: .zero, size: target)) }.cgImage
    }
}

enum OCR {
    /// Vision's accurate text recognition, lines top to bottom.
    static func text(_ image: CGImage) async throws -> String {
        try await Task.detached(priority: .userInitiated) {
            let req = VNRecognizeTextRequest()
            req.recognitionLevel = .accurate
            req.usesLanguageCorrection = true
            try VNImageRequestHandler(cgImage: image).perform([req])
            return (req.results ?? []).compactMap { $0.topCandidates(1).first?.string }.joined(separator: "\n")
        }.value
    }
}

/// VisionKit's document camera; returns the scanned page images.
struct DocumentScanner: UIViewControllerRepresentable {
    let done: ([UIImage]) -> Void

    static var isAvailable: Bool { VNDocumentCameraViewController.isSupported }

    func makeUIViewController(context: Context) -> VNDocumentCameraViewController {
        let vc = VNDocumentCameraViewController()
        vc.delegate = context.coordinator
        return vc
    }

    func updateUIViewController(_ vc: VNDocumentCameraViewController, context: Context) {}
    func makeCoordinator() -> Coordinator { Coordinator(done: done) }

    final class Coordinator: NSObject, VNDocumentCameraViewControllerDelegate {
        let done: ([UIImage]) -> Void
        init(done: @escaping ([UIImage]) -> Void) { self.done = done }

        func documentCameraViewController(_ controller: VNDocumentCameraViewController, didFinishWith scan: VNDocumentCameraScan) {
            done((0..<scan.pageCount).map { scan.imageOfPage(at: $0) })
        }
        func documentCameraViewControllerDidCancel(_ controller: VNDocumentCameraViewController) { done([]) }
        func documentCameraViewController(_ controller: VNDocumentCameraViewController, didFailWithError error: Error) { done([]) }
    }
}
