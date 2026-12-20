import CoreGraphics
import Foundation
import ImageIO
import PDFKit

/// What importing one PDF did.
public struct PDFImportResult: Sendable {
    /// The Base note, as stored.
    public var note: Note
    /// Pages of the PDF past the last page a note can have, not imported.
    public var pagesLeftOut = 0
    /// Pages that had printed text a highlighter can snap to.
    public var pagesWithText = 0

    /// One plain sentence for the library, for example
    /// "Imported Lecture 4: 12 pages, 11 with text to highlight".
    public var summary: String {
        var parts = [NotabilityImportResult.counted(note.pages.count, "page", "pages")]
        if pagesWithText > 0 {
            parts.append(pagesWithText == note.pages.count
                ? "all with text to highlight"
                : "\(pagesWithText.formatted(.number)) with text to highlight")
        }
        var sentence = "Imported \(note.displayTitle): " + parts.joined(separator: ", ")
        if pagesLeftOut > 0 {
            sentence += ". A note holds at most \(NoteLimits.maximumPages) pages, so the last "
                + NotabilityImportResult.counted(pagesLeftOut, "page was", "pages were") + " left out"
        }
        return sentence
    }
}

public enum PDFImportError: Error, LocalizedError, Equatable {
    case unreadable
    case locked
    case empty

    public var errorDescription: String? {
        switch self {
        case .unreadable: return "The file is not a PDF that can be read."
        case .locked: return "The PDF is protected by a password."
        case .empty: return "The PDF has no pages."
        }
    }
}

/// Builds a Base note from a PDF: one page per PDF page, the PDF page as a
/// backdrop picture the ink is drawn over, and the boxes of its lines of
/// text for the highlighter to snap to.
enum PDFNoteImporter {
    /// The longer side of a note page made from a PDF page, in points. A
    /// larger PDF page is scaled down to it.
    static let maximumPageSide = 2000.0
    /// The longer side of a backdrop image, in pixels.
    static let backdropPixels = 2400.0
    static let backdropQuality = 0.9

    struct Built {
        var result: PDFImportResult
        var blobs: [String: Data]
    }

    static func build(file: URL, id: String = NoteID.make(), now: Date = Date()) throws -> Built {
        guard let document = PDFDocument(url: file) else { throw PDFImportError.unreadable }
        if document.isLocked, !document.unlock(withPassword: "") { throw PDFImportError.locked }
        guard document.pageCount > 0 else { throw PDFImportError.empty }

        let count = min(document.pageCount, NoteLimits.maximumPages)
        var result = PDFImportResult(note: Note(id: id))
        result.pagesLeftOut = document.pageCount - count
        var blobs: [String: Data] = [:]
        var pages: [NotePage] = []
        for index in 0..<count {
            // Each page's bitmap is released before the next is drawn.
            try autoreleasepool {
                guard let pdfPage = document.page(at: index)?.pageRef else {
                    throw PDFImportError.unreadable
                }
                let pageID = NoteID.derived(from: id, salt: "page|\(index)")
                let built = try page(pdfPage, from: document.page(at: index), id: pageID, index: index)
                for (digest, data) in built.blobs { blobs[digest] = data }
                if !built.page.textLines.isEmpty { result.pagesWithText += 1 }
                pages.append(built.page)
            }
        }
        let title = file.deletingPathExtension().lastPathComponent
        result.note = Note(id: id, title: String(title.prefix(200)), created: now, pages: pages)
        return Built(result: result, blobs: blobs)
    }

    /// One note page from one PDF page, with the blobs it needs.
    static func page(
        _ pdfPage: CGPDFPage,
        from page: PDFPage?,
        id: String,
        index: Int
    ) throws -> (page: NotePage, blobs: [String: Data]) {
        // The page as a reader sees it: its crop box, turned by its rotation.
        let box = pdfPage.getBoxRect(.cropBox)
        let turned = (pdfPage.rotationAngle % 180 + 180) % 180 == 90
        var shown = turned ? CGSize(width: box.height, height: box.width) : box.size
        guard shown.width.isFinite, shown.height.isFinite, shown.width > 0, shown.height > 0 else {
            throw PDFImportError.unreadable
        }
        shown = CGSize(width: abs(shown.width), height: abs(shown.height))
        // Note points per PDF point: down to the largest page a note
        // draws well, up only so the shorter side stays a usable size.
        let longer = Double(max(shown.width, shown.height))
        let shorter = Double(min(shown.width, shown.height))
        var scale = min(1, maximumPageSide / longer)
        let minimum = Double(NoteDocumentLayout.sideRange.lowerBound)
        if shorter * scale < minimum {
            scale = min(minimum / shorter, Double(NoteDocumentLayout.sideRange.upperBound) / longer)
        }
        let width = (Double(shown.width) * scale).rounded()
        let height = (Double(shown.height) * scale).rounded()
        // Page space to the shown page: origin bottom-left, y up, one unit a PDF point.
        let toShown = pdfPage.getDrawingTransform(
            .cropBox, rect: CGRect(origin: .zero, size: shown), rotate: 0, preserveAspectRatio: true)

        let image = try backdrop(pdfPage, shown: shown, toShown: toShown)
        let digest = NoteDigest.sha256(image)
        let picture = NotePagePicture(
            id: NoteID.derived(from: id, salt: "backdrop"),
            sha256: digest,
            x: 0, y: 0, width: width, height: height
        )
        var notePage = NotePage(
            id: id,
            index: index,
            paper: .blank,
            width: width,
            height: height,
            pictures: [picture],
            backdropPictureID: picture.id,
            textLines: page.map { textLines(of: $0, shown: shown, toShown: toShown, scale: scale) } ?? []
        )
        var blobs = [digest: image]
        let png = try render(notePage, blobs: blobs)
        notePage.imageSHA256 = NoteDigest.sha256(png)
        blobs[notePage.imageSHA256] = png
        return (notePage, blobs)
    }

    /// The page drawn on white as a JPEG, its longer side `backdropPixels`.
    static func backdrop(_ pdfPage: CGPDFPage, shown: CGSize, toShown: CGAffineTransform) throws -> Data {
        let longer = Double(max(shown.width, shown.height))
        let pixelsPerPoint = backdropPixels / longer
        let pixelWidth = max(1, Int((Double(shown.width) * pixelsPerPoint).rounded()))
        let pixelHeight = max(1, Int((Double(shown.height) * pixelsPerPoint).rounded()))
        guard let space = CGColorSpace(name: CGColorSpace.sRGB),
              let context = CGContext(
                data: nil,
                width: pixelWidth,
                height: pixelHeight,
                bitsPerComponent: 8,
                bytesPerRow: 0,
                space: space,
                bitmapInfo: CGImageAlphaInfo.noneSkipLast.rawValue
              ) else { throw PDFImportError.unreadable }
        context.setFillColor(CGColor(srgbRed: 1, green: 1, blue: 1, alpha: 1))
        context.fill(CGRect(x: 0, y: 0, width: pixelWidth, height: pixelHeight))
        context.interpolationQuality = .high
        context.scaleBy(x: CGFloat(pixelWidth) / shown.width, y: CGFloat(pixelHeight) / shown.height)
        context.concatenate(toShown)
        context.clip(to: pdfPage.getBoxRect(.cropBox))
        context.drawPDFPage(pdfPage)
        guard let image = context.makeImage() else { throw PDFImportError.unreadable }
        let data = NSMutableData()
        guard let destination = CGImageDestinationCreateWithData(data, "public.jpeg" as CFString, 1, nil) else {
            throw PDFImportError.unreadable
        }
        CGImageDestinationAddImage(
            destination, image, [kCGImageDestinationLossyCompressionQuality: backdropQuality] as CFDictionary)
        guard CGImageDestinationFinalize(destination), data.length <= NoteLimits.maximumBlobBytes else {
            throw PDFImportError.unreadable
        }
        return data as Data
    }

    /// The boxes of the page's lines of text in note page points, origin
    /// top-left, top to bottom then left to right.
    static func textLines(of page: PDFPage, shown: CGSize, toShown: CGAffineTransform, scale: Double) -> [NotePageTextLine] {
        let characters = page.numberOfCharacters
        guard characters > 0,
              let selection = page.selection(for: NSRange(location: 0, length: characters)) else { return [] }
        let shownBounds = CGRect(origin: .zero, size: shown)
        var lines: [NotePageTextLine] = []
        for line in selection.selectionsByLine() {
            guard let text = line.string, !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else { continue }
            let box = line.bounds(for: page).applying(toShown).intersection(shownBounds)
            guard !box.isNull, box.width > 0, box.height > 0 else { continue }
            let entry = NotePageTextLine(
                x: Double(box.minX) * scale,
                y: Double(shown.height - box.maxY) * scale,
                width: Double(box.width) * scale,
                height: Double(box.height) * scale
            )
            if entry.isUsable { lines.append(entry) }
        }
        lines.sort { $0.y != $1.y ? $0.y < $1.y : $0.x < $1.x }
        return Array(lines.prefix(NoteLimits.maximumTextLinesPerPage))
    }

    /// The page as the PNG stored beside it, at the usual scale or the
    /// largest lower one whose file fits a blob.
    private static func render(_ page: NotePage, blobs: [String: Data]) throws -> Data {
        for scale in [NotePageRenderer.pageScale, 1.5, 1] {
            if let png = NotePageRenderer.png(page: page, drawing: nil, scale: scale, pictures: { blobs[$0] }),
               png.count <= NoteLimits.maximumBlobBytes {
                return png
            }
        }
        throw PDFImportError.unreadable
    }
}

extension NotesLibrary {
    /// Imports the PDF at `file` as a new note: one page per PDF page, the
    /// PDF drawn under the ink. Every import makes a new note.
    ///
    /// Safe to call from any thread; it reads and renders the whole PDF,
    /// so call it off the main thread.
    public func importPDF(file: URL) throws -> PDFImportResult {
        var built = try PDFNoteImporter.build(file: file)
        built.result.note = try commit(built.result.note, blobs: built.blobs)
        return built.result
    }
}
