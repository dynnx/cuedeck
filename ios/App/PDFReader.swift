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
    /// Diagrams, graphs and pictures found on photographed or scanned pages, numbered through
    /// the document; the page text has a "[Figure n: …]" marker where each one is.
    var figures: [PageFigure] = []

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
            if let cg = image.cgImage {
                let read = try await PageScan.read(cg, page: n, firstFigure: out.figures.count + 1)
                out.pages[n - 1].text = read.text
                out.figures += read.figures
            }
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
        try await lines(image).map(\.text).joined(separator: "\n")
    }

    /// The lines Vision reads, in its reading order, each with its box (0–1, top left origin).
    static func lines(_ image: CGImage) async throws -> [TextLine] {
        try await Task.detached(priority: .userInitiated) {
            let req = VNRecognizeTextRequest()
            req.recognitionLevel = .accurate
            req.usesLanguageCorrection = true
            try VNImageRequestHandler(cgImage: image).perform([req])
            return (req.results ?? []).compactMap { o in
                guard let s = o.topCandidates(1).first?.string else { return nil }
                let b = o.boundingBox // bottom left origin
                return TextLine(box: Box(x: b.minX, y: 1 - b.maxY, w: b.width, h: b.height), text: s)
            }
        }.value
    }
}

/// A figure cut out of a page, ready to put on a card.
struct PageFigure: Identifiable, Hashable, Sendable {
    /// Its number in the document: the n of "[Figure n]".
    var number: Int
    var page: Int
    var labels: [String]
    /// A JPEG data URL, small enough to sync (docs/SYNC.md: up to 150 000 characters).
    var dataURL: String
    var id: Int { number }
}

/// A photographed or scanned page: its text, and the figures on it.
enum PageScan {
    static func read(_ image: CGImage, page: Int, firstFigure: Int) async throws -> (text: String, figures: [PageFigure]) {
        let lines = try await OCR.lines(image)
        let found = await Task.detached(priority: .userInitiated) { FigureCrop.find(image, lines: lines) }.value
        let numbers = found.indices.map { firstFigure + $0 }
        let text = Figures.pageText(lines: lines, figures: found.map(\.0), numbers: numbers)
        let figures = zip(found, numbers).map { f, n in PageFigure(number: n, page: page, labels: f.0.labels, dataURL: f.1) }
        return (text, figures)
    }
}

enum FigureCrop {
    /// Largest side of a figure on a card, in pixels, and the most characters its data URL may take.
    static let maxSide: CGFloat = 1000
    static let maxChars = 110_000

    /// The figures on a page, each with its picture as a data URL.
    static func find(_ image: CGImage, lines: [TextLine]) -> [(FoundFigure, String)] {
        let scale = min(1, 300 / CGFloat(max(image.width, image.height)))
        let w = max(1, Int(CGFloat(image.width) * scale)), h = max(1, Int(CGFloat(image.height) * scale))
        var rgba = [UInt8](repeating: 255, count: w * h * 4)
        let drawn = rgba.withUnsafeMutableBytes { buf -> Bool in
            guard let ctx = CGContext(data: buf.baseAddress, width: w, height: h, bitsPerComponent: 8, bytesPerRow: w * 4,
                                      space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGImageAlphaInfo.noneSkipLast.rawValue) else { return false }
            ctx.interpolationQuality = .medium
            ctx.draw(image, in: CGRect(x: 0, y: 0, width: w, height: h))
            return true
        }
        guard drawn else { return [] }
        var gray = [UInt8](repeating: 0, count: w * h), chroma = [UInt8](repeating: 0, count: w * h)
        for i in 0..<(w * h) {
            let r = Int(rgba[i * 4]), g = Int(rgba[i * 4 + 1]), b = Int(rgba[i * 4 + 2])
            gray[i] = UInt8((r * 299 + g * 587 + b * 114) / 1000)
            chroma[i] = UInt8(max(r, g, b) - min(r, g, b))
        }
        // The bitmap's rows start at the top, like the boxes.
        return Figures.find(width: w, height: h, gray: gray, chroma: chroma, text: lines).compactMap { f in
            crop(image, f.box).map { (f, $0) }
        }
    }

    /// The box (with a little margin) cut from the full picture, as a JPEG data URL.
    static func crop(_ image: CGImage, _ box: Box) -> String? {
        let b = box.grownForCrop.clamped
        let W = CGFloat(image.width), H = CGFloat(image.height)
        let rect = CGRect(x: b.x * W, y: b.y * H, width: b.w * W, height: b.h * H).integral
        guard rect.width >= 16, rect.height >= 16, let cut = image.cropping(to: rect) else { return nil }
        var side = min(maxSide, max(rect.width, rect.height))
        while side >= 240 {
            let s = side / max(rect.width, rect.height)
            let size = CGSize(width: (rect.width * s).rounded(), height: (rect.height * s).rounded())
            let format = UIGraphicsImageRendererFormat()
            format.scale = 1
            format.opaque = true
            let small = UIGraphicsImageRenderer(size: size, format: format).image { ctx in
                UIColor.white.setFill(); ctx.fill(CGRect(origin: .zero, size: size))
                UIImage(cgImage: cut).draw(in: CGRect(origin: .zero, size: size))
            }
            for q in [0.75, 0.6, 0.45] as [CGFloat] {
                if let data = small.jpegData(compressionQuality: q) {
                    let url = "data:image/jpeg;base64," + data.base64EncodedString()
                    if url.count <= maxChars { return url }
                }
            }
            side *= 0.75
        }
        return nil
    }
}

private extension Box {
    var grownForCrop: Box { Box(x: x - 0.015, y: y - 0.015, w: w + 0.03, h: h + 0.03) }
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
