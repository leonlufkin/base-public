import CoreGraphics
import CoreText
import PDFKit
import XCTest
@testable import BaseNotes

final class PDFNoteTests: XCTestCase {
    private let pageID = "1b0e7f3a-6f0e-4c58-9d0e-3b1f6f1c2a11"
    private let pictureID = "2b0e7f3a-6f0e-4c58-9d0e-3b1f6f1c2a12"

    // MARK: The page's backdrop and text lines on the wire

    func testBackdropAndTextLinesRoundTripUnderTheContractKeys() throws {
        let picture = NotePagePicture(
            id: pictureID, sha256: String(repeating: "c", count: 64), x: 0, y: 0, width: 612, height: 792)
        let page = NotePage(
            id: pageID, width: 612, height: 792, pictures: [picture], backdropPictureID: pictureID,
            textLines: [NotePageTextLine(x: 72, y: 90, width: 300, height: 14)])
        let note = Note(id: "0b0e7f3a-6f0e-4c58-9d0e-3b1f6f1c2a10", pages: [page])

        let data = try NoteJSON.encode(note)
        let json = try XCTUnwrap(JSONSerialization.jsonObject(with: data) as? [String: Any])
        let encodedPage = try XCTUnwrap((json["pages"] as? [[String: Any]])?.first)
        XCTAssertEqual(encodedPage["backdrop_picture_id"] as? String, pictureID)
        let lines = try XCTUnwrap(encodedPage["text_lines"] as? [[String: Double]])
        XCTAssertEqual(lines, [["x": 72, "y": 90, "width": 300, "height": 14]])

        let decoded = try NoteJSON.decode(Note.self, from: data)
        XCTAssertEqual(decoded.pages[0].backdropPictureID, pictureID)
        XCTAssertEqual(decoded.pages[0].textLines, page.textLines)
        XCTAssertTrue(page.hasSameOptionalFeatures(as: decoded.pages[0]))
    }

    func testAPageWithoutThemDecodesToTheDefaultsAndOmitsThem() throws {
        let page = try NoteJSON.decode(NotePage.self, from: Data(#"{"id":"\#(pageID)"}"#.utf8))
        XCTAssertEqual(page.backdropPictureID, "")
        XCTAssertEqual(page.textLines, [])
        let json = try XCTUnwrap(JSONSerialization.jsonObject(with: NoteJSON.encode(page)) as? [String: Any])
        XCTAssertNil(json["backdrop_picture_id"])
        XCTAssertNil(json["text_lines"])
    }

    func testABackdropNamingNoPictureAndUnusableLinesAreDropped() throws {
        let lines = (0..<700).map { #"{"x":1,"y":\#($0),"width":10,"height":1}"# }.joined(separator: ",")
        let json = #"""
        {"id":"\#(pageID)","backdrop_picture_id":"\#(pictureID)",
         "text_lines":[{"x":0,"y":0,"width":0,"height":5},\#(lines)]}
        """#
        let page = try NoteJSON.decode(NotePage.self, from: Data(json.utf8))
        XCTAssertEqual(page.backdropPictureID, "")
        XCTAssertEqual(page.textLines.count, NoteLimits.maximumTextLinesPerPage)
        XCTAssertEqual(page.textLines.first?.width, 10)
    }

    func testTheBackdropIsDrawnFirstAndNeverTakenAsTheTopPhoto() {
        let backdrop = NotePagePicture(id: pictureID, sha256: String(repeating: "c", count: 64), x: 0, y: 0, width: 10, height: 10)
        let photo = NotePagePicture(sha256: String(repeating: "d", count: 64), x: 1, y: 1, width: 2, height: 2)
        let page = NotePage(id: pageID, pictures: [photo, backdrop], backdropPictureID: pictureID)
        XCTAssertEqual(page.picturesInDrawingOrder.map(\.id), [backdrop.id, photo.id])
        XCTAssertEqual(page.loosePictures.map(\.id), [photo.id])
        XCTAssertEqual(page.backdrop?.id, backdrop.id)
    }

    // MARK: Snapping a highlighter stroke to a line

    private let line = NotePageTextLine(x: 100, y: 200, width: 300, height: 20)

    private func stroke(from start: CGPoint, to end: CGPoint, steps: Int = 10) -> [CGPoint] {
        (0...steps).map { step in
            let t = CGFloat(step) / CGFloat(steps)
            return CGPoint(x: start.x + (end.x - start.x) * t, y: start.y + (end.y - start.y) * t)
        }
    }

    func testAStrokeAlongALineSnapsToItAndIsClippedToIt() throws {
        let points = stroke(from: CGPoint(x: 80, y: 207), to: CGPoint(x: 300, y: 214))
        let segment = try XCTUnwrap(NoteTextLineSnap.segment(points: points, lines: [line]))
        XCTAssertEqual(segment, NoteTextLineSnap.Segment(x0: 100, x1: 300, y: 210, width: 20))
    }

    func testDiagonalAndVerticalStrokesStayAsDrawn() {
        XCTAssertNil(NoteTextLineSnap.segment(
            points: stroke(from: CGPoint(x: 120, y: 150), to: CGPoint(x: 260, y: 270)), lines: [line]))
        XCTAssertNil(NoteTextLineSnap.segment(
            points: stroke(from: CGPoint(x: 200, y: 190), to: CGPoint(x: 202, y: 240)), lines: [line]))
    }

    func testAStrokeBetweenLinesTakesTheNearestOnlyWithinReach() throws {
        let below = NotePageTextLine(x: 100, y: 260, width: 300, height: 20)
        // Midway: 20 points from the first line's centre, more than 0.6 of its height.
        XCTAssertNil(NoteTextLineSnap.segment(
            points: stroke(from: CGPoint(x: 120, y: 230), to: CGPoint(x: 300, y: 230)), lines: [line, below]))
        // 12 points from the first line's centre, just within reach.
        let near = try XCTUnwrap(NoteTextLineSnap.segment(
            points: stroke(from: CGPoint(x: 120, y: 222), to: CGPoint(x: 300, y: 222)), lines: [line, below]))
        XCTAssertEqual(near.y, 210)
    }

    func testAStrokeMostlyBesideTheLineStaysAsDrawn() {
        XCTAssertNil(NoteTextLineSnap.segment(
            points: stroke(from: CGPoint(x: 350, y: 210), to: CGPoint(x: 600, y: 210)), lines: [line]))
    }

    func testNoLinesNeverSnapAndNonFiniteInputIsIgnored() {
        XCTAssertNil(NoteTextLineSnap.segment(
            points: stroke(from: CGPoint(x: 120, y: 210), to: CGPoint(x: 300, y: 210)), lines: []))
        XCTAssertNil(NoteTextLineSnap.segment(points: [CGPoint(x: CGFloat.nan, y: 1)], lines: [line]))
        let broken = NotePageTextLine(x: .infinity, y: 0, width: 10, height: 10)
        XCTAssertNil(NoteTextLineSnap.segment(
            points: stroke(from: CGPoint(x: 0, y: 5), to: CGPoint(x: 100, y: 5)), lines: [broken]))
    }

    // MARK: Importing a PDF

    /// A PDF of US Letter pages, each with one line of text at the top left
    /// and a black square in the bottom-right corner.
    private func makePDF(pages: Int, rotation: Int = 0) throws -> URL {
        let url = FileManager.default.temporaryDirectory.appendingPathComponent("\(UUID().uuidString).pdf")
        var box = CGRect(x: 0, y: 0, width: 612, height: 792)
        let context = try XCTUnwrap(CGContext(url as CFURL, mediaBox: &box, nil))
        let font = CTFontCreateWithName("Helvetica" as CFString, 24, nil)
        for index in 0..<pages {
            context.beginPDFPage(nil)
            let text = NSAttributedString(
                string: "Line of text on page \(index + 1)",
                attributes: [NSAttributedString.Key(kCTFontAttributeName as String): font])
            context.textPosition = CGPoint(x: 72, y: 700)
            CTLineDraw(CTLineCreateWithAttributedString(text), context)
            context.setFillColor(CGColor(gray: 0, alpha: 1))
            context.fill(CGRect(x: 512, y: 0, width: 100, height: 100))
            context.endPDFPage()
        }
        context.closePDF()
        if rotation != 0 {
            let document = try XCTUnwrap(PDFDocument(url: url))
            for index in 0..<document.pageCount { document.page(at: index)?.rotation = rotation }
            XCTAssertTrue(document.write(to: url))
        }
        addTeardownBlock { try? FileManager.default.removeItem(at: url) }
        return url
    }

    /// The colour of the backdrop image at a point given as fractions of its
    /// width and height from the top-left corner: 0 black, 255 white.
    private func brightness(of jpeg: Data, atX x: Double, y: Double) throws -> UInt8 {
        let source = try XCTUnwrap(CGImageSourceCreateWithData(jpeg as CFData, nil))
        let image = try XCTUnwrap(CGImageSourceCreateImageAtIndex(source, 0, nil))
        var pixel = [UInt8](repeating: 0, count: 4)
        let context = try XCTUnwrap(CGContext(
            data: &pixel, width: 1, height: 1, bitsPerComponent: 8, bytesPerRow: 4,
            space: CGColorSpace(name: CGColorSpace.sRGB)!, bitmapInfo: CGImageAlphaInfo.noneSkipLast.rawValue))
        let px = Double(image.width) * x, py = Double(image.height) * (1 - y)
        context.draw(image, in: CGRect(x: -px, y: -py, width: Double(image.width), height: Double(image.height)))
        return pixel[0]
    }

    func testAPDFBecomesOnePagePerPageWithItsImageUnderTheInkAndItsTextLines() throws {
        let built = try PDFNoteImporter.build(file: makePDF(pages: 2))
        let note = built.result.note
        XCTAssertEqual(note.pages.count, 2)
        XCTAssertEqual(built.result.pagesWithText, 2)
        XCTAssertEqual(built.result.pagesLeftOut, 0)
        for page in note.pages {
            XCTAssertEqual(page.width, 612)
            XCTAssertEqual(page.height, 792)
            let backdrop = try XCTUnwrap(page.backdrop)
            XCTAssertEqual(page.pictures.count, 1)
            XCTAssertEqual([backdrop.x, backdrop.y, backdrop.width, backdrop.height], [0, 0, 612, 792])
            XCTAssertNotNil(built.blobs[backdrop.sha256])
            XCTAssertNotNil(built.blobs[page.imageSHA256])
            XCTAssertTrue(Set(page.blobDigests).isSubset(of: Set(built.blobs.keys)))

            let line = try XCTUnwrap(page.textLines.first)
            XCTAssertEqual(page.textLines.count, 1)
            // The text sits 92 points from the top, 72 from the left, about 24 high.
            XCTAssertEqual(line.x, 72, accuracy: 4)
            XCTAssertEqual(line.y + line.height, 92 + 6, accuracy: 8)
            XCTAssertEqual(line.height, 24, accuracy: 10)
            XCTAssertLessThanOrEqual(line.x + line.width, page.width)

            // The square is in the bottom-right corner of the image, the top-left is paper.
            let jpeg = try XCTUnwrap(built.blobs[backdrop.sha256])
            XCTAssertLessThan(try brightness(of: jpeg, atX: 0.95, y: 0.96), 60)
            XCTAssertGreaterThan(try brightness(of: jpeg, atX: 0.05, y: 0.04), 200)
        }
        XCTAssertNotEqual(note.pages[0].id, note.pages[1].id)
    }

    func testARotatedPageIsImportedAsItIsShown() throws {
        let built = try PDFNoteImporter.build(file: makePDF(pages: 1, rotation: 90))
        let page = try XCTUnwrap(built.result.note.pages.first)
        XCTAssertEqual(page.width, 792)
        XCTAssertEqual(page.height, 612)
        // Turned a quarter clockwise, the bottom-right square is at the bottom-left.
        let jpeg = try XCTUnwrap(built.blobs[try XCTUnwrap(page.backdrop).sha256])
        XCTAssertLessThan(try brightness(of: jpeg, atX: 0.04, y: 0.95), 60)
        XCTAssertGreaterThan(try brightness(of: jpeg, atX: 0.96, y: 0.95), 200)
        // Its line of text now runs down the right-hand side.
        let line = try XCTUnwrap(page.textLines.first)
        XCTAssertGreaterThan(line.x, page.width / 2)
        XCTAssertGreaterThan(line.height, line.width)
    }

    func testAnImportedPDFIsStoredInTheLibrary() throws {
        let library = try NotesLibrary(root: makeTemporaryRoot(self), device: "ipad")
        let url = try makePDF(pages: 3)
        let result = try library.importPDF(file: url)
        let stored = try XCTUnwrap(library.note(id: result.note.id))
        XCTAssertEqual(stored.pages.count, 3)
        XCTAssertEqual(stored.title, url.deletingPathExtension().lastPathComponent)
        for page in stored.pages {
            XCTAssertFalse(page.backdropPictureID.isEmpty)
            for digest in page.blobDigests { XCTAssertTrue(library.hasBlob(noteID: stored.id, digest: digest)) }
        }
        XCTAssertTrue(result.summary.hasPrefix("Imported "))
    }

    func testAFileThatIsNoPDFIsRefused() throws {
        let url = FileManager.default.temporaryDirectory.appendingPathComponent("\(UUID().uuidString).pdf")
        try Data("not a pdf".utf8).write(to: url)
        addTeardownBlock { try? FileManager.default.removeItem(at: url) }
        XCTAssertThrowsError(try PDFNoteImporter.build(file: url)) { error in
            XCTAssertEqual(error as? PDFImportError, .unreadable)
        }
    }
}
