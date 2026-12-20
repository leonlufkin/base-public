import CoreGraphics
import CoreText
import PencilKit
import XCTest
#if canImport(AppKit)
import AppKit
#elseif os(iOS)
import UIKit
#endif
@testable import BaseNotes

/// Reads pixels of a rendered page as RGBA, origin at the top-left.
private struct Bitmap {
    let width: Int
    let height: Int
    private let bytes: [UInt8]

    init(_ image: CGImage) throws {
        width = image.width
        height = image.height
        var bytes = [UInt8](repeating: 0, count: width * height * 4)
        let context = try XCTUnwrap(CGContext(
            data: &bytes, width: width, height: height, bitsPerComponent: 8, bytesPerRow: width * 4,
            space: CGColorSpace(name: CGColorSpace.sRGB)!,
            bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue
        ))
        context.draw(image, in: CGRect(x: 0, y: 0, width: width, height: height))
        self.bytes = bytes
    }

    func pixel(_ x: Int, _ y: Int) -> (r: Int, g: Int, b: Int) {
        let i = (y * width + x) * 4
        return (Int(bytes[i]), Int(bytes[i + 1]), Int(bytes[i + 2]))
    }

    func isInk(_ x: Int, _ y: Int) -> Bool {
        let p = pixel(x, y)
        return p.r < 80 && p.g < 80 && p.b < 80
    }

    func isPaper(_ x: Int, _ y: Int) -> Bool {
        let p = pixel(x, y)
        return p.r > 245 && p.g > 245 && p.b > 245
    }
}

final class NotePageRendererTests: XCTestCase {
    func testPageRendersAtADeterministicSizeWithInkWhereTheStrokeIs() throws {
        let page = NotePage(paper: .blank, width: 600, height: 800)
        // A horizontal stroke from (100, 200) to (400, 200) in page points.
        let png = try XCTUnwrap(NotePageRenderer.png(page: page, drawing: makeDrawing(), scale: 2))
        XCTAssertEqual(Array(png.prefix(8)), [0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A])

        let bitmap = try Bitmap(try XCTUnwrap(NotePageRenderer.decode(png: png)))
        XCTAssertEqual(bitmap.width, 1200)
        XCTAssertEqual(bitmap.height, 1600)
        for x in [150, 250, 350] {
            XCTAssertTrue(bitmap.isInk(x * 2, 400), "ink expected on the stroke at x=\(x): \(bitmap.pixel(x * 2, 400))")
        }
        // Off the stroke: beside it, far below it, and at the mirrored
        // height a vertical flip would put it at.
        XCTAssertTrue(bitmap.isPaper(500 * 2, 400))
        XCTAssertTrue(bitmap.isPaper(250 * 2, 700 * 2))
        XCTAssertTrue(bitmap.isPaper(250 * 2, 600 * 2), "the drawing is not flipped vertically")
        XCTAssertTrue(bitmap.isPaper(4, 4))
    }

    func testPaperStylesDrawTheirLinesFromTheTopOfThePage() throws {
        let ruled = try Bitmap(try XCTUnwrap(
            NotePageRenderer.image(page: NotePage(paper: .ruled, width: 400, height: 600), drawing: nil, scale: 1)
        ))
        // First rule 96 points from the top, then every 32.
        XCTAssertFalse(ruled.isPaper(200, 96) && ruled.isPaper(200, 95), "a rule is drawn at y=96")
        XCTAssertTrue(ruled.isPaper(200, 80))
        XCTAssertTrue(ruled.isPaper(200, 40), "the heading band above the first rule is clear")
        XCTAssertFalse(ruled.isPaper(200, 128) && ruled.isPaper(200, 127))

        let grid = try Bitmap(try XCTUnwrap(
            NotePageRenderer.image(page: NotePage(paper: .grid, width: 400, height: 600), drawing: nil, scale: 1)
        ))
        XCTAssertFalse(grid.isPaper(32, 50) && grid.isPaper(31, 50), "a vertical grid line is drawn at x=32")
        XCTAssertTrue(grid.isPaper(48, 48))

        let dots = try Bitmap(try XCTUnwrap(
            NotePageRenderer.image(page: NotePage(paper: .dots, width: 400, height: 600), drawing: nil, scale: 2)
        ))
        XCTAssertFalse(dots.isPaper(64, 64), "a dot sits on the grid crossing")
        XCTAssertTrue(dots.isPaper(96, 96))

        let blank = try Bitmap(try XCTUnwrap(
            NotePageRenderer.image(page: NotePage(paper: .blank, width: 400, height: 600), drawing: nil, scale: 1)
        ))
        XCTAssertTrue(blank.isPaper(200, 96))
    }

    func testColorChangesPaperButNotInkOrThumbnailGeometry() throws {
        let drawing = makeDrawing(width: 24)
        let page = NotePage(paper: .blank, paperColor: .blue, width: 600, height: 800)
        let bitmap = try Bitmap(try XCTUnwrap(NotePageRenderer.image(page: page, drawing: drawing, scale: 1)))
        let thumbnail = try Bitmap(try XCTUnwrap(NotePageRenderer.thumbnail(page: page, drawing: drawing, maxPixel: 200)))
        let fill = bitmap.pixel(4, 4)
        XCTAssertLessThan(fill.r, fill.g)
        XCTAssertLessThan(fill.g, fill.b)
        let thumbFill = thumbnail.pixel(4, 4)
        XCTAssertTrue(thumbFill == fill)
        XCTAssertTrue(bitmap.isInk(250, 200))
        XCTAssertTrue(thumbnail.isInk(62, 50))
        XCTAssertEqual(thumbnail.width, 150)
        XCTAssertEqual(thumbnail.height, 200)
    }

    #if os(iOS)
    @MainActor
    func testCanvasAndThumbnailShowTheSameTintInEachAppearance() throws {
        for dark in [false, true] {
            let page = NotePage(paper: .blank, paperColor: .green, width: 64, height: 64)
            let view = NotePageBackdropView(frame: CGRect(x: 0, y: 0, width: 64, height: 64))
            view.overrideUserInterfaceStyle = dark ? .dark : .light
            view.update(page: page, size: view.bounds.size)
            let background = try XCTUnwrap(view.backgroundColor)
            var (r, g, b, a): (CGFloat, CGFloat, CGFloat, CGFloat) = (0, 0, 0, 0)
            XCTAssertTrue(background.getRed(&r, green: &g, blue: &b, alpha: &a))
            XCTAssertGreaterThan(g, r)
            XCTAssertEqual(g < 0.5, dark)
            let image = try XCTUnwrap(NotePageSnapshot.image(
                page: page, drawing: PKDrawing(), dark: dark, maxPixel: 64, pictures: { _ in nil }
            )?.cgImage)
            let pixel = try Bitmap(image).pixel(4, 4)
            XCTAssertEqual(CGFloat(pixel.r), r * 255, accuracy: 2)
            XCTAssertEqual(CGFloat(pixel.g), g * 255, accuracy: 2)
            XCTAssertEqual(CGFloat(pixel.b), b * 255, accuracy: 2)
        }
    }
    #endif

    func testThumbnailsFitTheirLongestSideAndKeepTheInk() throws {
        let page = NotePage(paper: .blank, width: 600, height: 800)
        let direct = try XCTUnwrap(NotePageRenderer.thumbnail(page: page, drawing: makeDrawing(width: 24), maxPixel: 200))
        XCTAssertEqual(direct.width, 150)
        XCTAssertEqual(direct.height, 200)
        let bitmap = try Bitmap(direct)
        XCTAssertTrue(bitmap.isInk(62, 50), "the stroke at (250, 200) lands at a quarter scale: \(bitmap.pixel(62, 50))")

        let png = try XCTUnwrap(NotePageRenderer.png(page: page, drawing: makeDrawing(), scale: 2))
        let reduced = try XCTUnwrap(NotePageRenderer.thumbnail(png: png, maxPixel: 200))
        XCTAssertEqual(max(reduced.width, reduced.height), 200)
        XCTAssertEqual(reduced.width, 150)
    }

    #if canImport(AppKit)
    func testInkStaysDarkOnWhitePaperWhenTheSystemAppearanceIsDark() throws {
        // Under the dark appearance PencilKit draws black ink white, which
        // would vanish on the white paper.
        let page = NotePage(paper: .blank, width: 600, height: 800)
        var image: CGImage?
        try XCTUnwrap(NSAppearance(named: .darkAqua)).performAsCurrentDrawingAppearance {
            image = NotePageRenderer.image(page: page, drawing: makeDrawing(), scale: 1)
        }
        let bitmap = try Bitmap(try XCTUnwrap(image))
        XCTAssertTrue(bitmap.isInk(250, 200), "\(bitmap.pixel(250, 200))")
        XCTAssertTrue(bitmap.isPaper(250, 600))
    }
    #endif

    func testRenderingIsRepeatable() throws {
        let page = NotePage(paper: .dots, width: 300, height: 400)
        let first = try XCTUnwrap(NotePageRenderer.png(page: page, drawing: makeDrawing(to: CGPoint(x: 250, y: 300))))
        let second = try XCTUnwrap(NotePageRenderer.png(page: page, drawing: makeDrawing(to: CGPoint(x: 250, y: 300))))
        XCTAssertEqual(NoteDigest.sha256(first), NoteDigest.sha256(second), "equal pages give one blob")
    }

    func testNumbersOfADamagedPageNeitherTrapNorStall() throws {
        // A width no bitmap can have, and a height that is no number.
        let huge = NotePage(paper: .dots, width: 1e300, height: .nan, lineSpacing: 0.0001)
        let pixels = NotePageRenderer.pixelSize(of: huge, scale: 1)
        XCTAssertEqual(pixels.width, 8192, "the longest side a page is laid out at")
        XCTAssertEqual(pixels.height, 1024, "the usual height stands in")
        let scales: [CGFloat] = [.nan, .infinity, 1e300, 0, -2]
        for scale in scales {
            let refused = NotePageRenderer.pixelSize(of: huge, scale: scale)
            XCTAssertGreaterThanOrEqual(refused.width, 1)
            XCTAssertGreaterThanOrEqual(refused.height, 1)
        }
        XCTAssertNil(
            NotePageRenderer.png(page: NotePage(width: 1e300, height: 1e300), drawing: nil, scale: 2),
            "more pixels than the budget is refused, not attempted"
        )
        XCTAssertNil(NotePageRenderer.png(page: huge, drawing: nil, scale: .infinity))
        let thumbnail = try XCTUnwrap(NotePageRenderer.thumbnail(page: huge, drawing: nil, maxPixel: 64))
        XCTAssertEqual(thumbnail.width, 64)
        XCTAssertEqual(thumbnail.height, 8)
        XCTAssertEqual(NotePageRenderer.storedScale(of: NotePage()), NotePageRenderer.pageScale)
        let largest = NotePage(width: 8192, height: 8192)
        let fitted = NotePageRenderer.pixelSize(of: largest, scale: NotePageRenderer.storedScale(of: largest))
        XCTAssertLessThanOrEqual(fitted.width * fitted.height, NotePageRenderer.maximumPixels)
        XCTAssertGreaterThan(fitted.width, 7900, "as large as the budget allows")

        // A spacing too fine to rule a page with is the style's own.
        let fine = NotePage(paper: .dots, width: 400, height: 600, lineSpacing: 0.0001)
        let plain = NotePage(paper: .dots, width: 400, height: 600)
        let png = try XCTUnwrap(NotePageRenderer.png(page: fine, drawing: nil, scale: 1))
        XCTAssertEqual(png, NotePageRenderer.png(page: plain, drawing: nil, scale: 1))
    }

    func testPaperMetricsAreBoundedAndKeepTheLinesWhereTheyWere() {
        func metrics(_ style: PaperStyle, _ spacing: Double, on size: CGSize) -> [CGFloat] {
            let metrics = NotePaper.metrics(style, size: size, lineSpacing: spacing)
            return [metrics.first, metrics.step]
        }
        let page = CGSize(width: 768, height: 1024)
        XCTAssertEqual(metrics(.ruled, 0, on: page), [96, 32], "a heading band above the first rule")
        XCTAssertEqual(metrics(.ruled, 27, on: page), [27, 27], "an imported spacing rules from the top")
        XCTAssertEqual(metrics(.grid, 0, on: page), [32, 32])
        XCTAssertEqual(metrics(.dots, 24, on: page), [24, 24])
        let spacings: [Double] = [0.0001, 3.9, -5, .nan, .infinity]
        for unusable in spacings {
            XCTAssertEqual(metrics(.ruled, unusable, on: page), [96, 32], "\(unusable)")
        }
        XCTAssertEqual(metrics(.grid, 1e300, on: page), [1e300, 1e300], "no line fits, none is drawn")
        // The largest page at the smallest spacing: 400 lines, 160 dots.
        let largest = CGSize(width: 8192, height: 8192)
        XCTAssertEqual(metrics(.ruled, 4, on: largest), [8192.0 / 400, 8192.0 / 400])
        XCTAssertEqual(metrics(.grid, 4, on: largest), [8192.0 / 400, 8192.0 / 400])
        XCTAssertEqual(metrics(.dots, 4, on: largest), [8192.0 / 160, 8192.0 / 160])
    }

    func testAPictureWhoseFrameIsNoNumberIsLeftOut() throws {
        let context = try XCTUnwrap(CGContext(
            data: nil, width: 8, height: 8, bitsPerComponent: 8, bytesPerRow: 0,
            space: CGColorSpace(name: CGColorSpace.sRGB)!,
            bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue
        ))
        context.setFillColor(CGColor(srgbRed: 0.5, green: 0.5, blue: 0.5, alpha: 1))
        context.fill(CGRect(x: 0, y: 0, width: 8, height: 8))
        let file = try XCTUnwrap(context.makeImage().flatMap(NotePageRenderer.pngData))
        let digest = NoteDigest.sha256(file)
        var page = NotePage(paper: .blank, width: 200, height: 200)
        let empty = try XCTUnwrap(NotePageRenderer.png(page: page, drawing: nil, scale: 1))

        page.pictures = [
            NotePagePicture(sha256: digest, x: .nan, y: 50, width: 100, height: 100),
            NotePagePicture(sha256: digest, x: 50, y: 50, width: .infinity, height: 100),
            NotePagePicture(sha256: digest, x: 1e300, y: 50, width: 100, height: 100),
        ]
        XCTAssertEqual(NotePageRenderer.png(page: page, drawing: nil, scale: 1, pictures: { _ in file }), empty)

        // A turn that is no number is no turn, as on the canvas.
        page.pictures = [NotePagePicture(sha256: digest, x: 50, y: 50, width: 100, height: 100, rotation: .nan)]
        let bitmap = try Bitmap(try XCTUnwrap(
            NotePageRenderer.image(page: page, drawing: nil, scale: 1, pictures: { _ in file })
        ))
        XCTAssertFalse(bitmap.isPaper(100, 100), "\(bitmap.pixel(100, 100))")
        XCTAssertTrue(bitmap.isPaper(20, 20))
    }
}

/// Ink and pictures that cross the gap between two pages.
@MainActor
final class NotePageBreakTests: XCTestCase {
    private final class RenderLog: @unchecked Sendable {
        private let lock = NSLock()
        private var _pages: [Int] = []
        var pages: [Int] { lock.withLock { _pages } }
        func record(_ index: Int) { lock.withLock { _pages.append(index) } }
    }

    /// Three blank pages of 400 by 300 points: the second starts 312
    /// points below the first.
    private func blankPages() -> [NotePage] {
        (0..<3).map { _ in NotePage(paper: .blank, width: 400, height: 300) }
    }

    /// From 50 points above a page's bottom edge to 28 points into the
    /// page below it. Computed: XCTest creates test cases while listing
    /// them, in a process where PencilKit cannot make a drawing.
    private var crossing: PKDrawing { makeDrawing(from: CGPoint(x: 200, y: 250), to: CGPoint(x: 200, y: 340)) }

    func testAPageIsDrawnWithWhatItsNeighboursShowInsideIt() throws {
        let context = try XCTUnwrap(CGContext(
            data: nil, width: 8, height: 8, bitsPerComponent: 8, bytesPerRow: 0,
            space: CGColorSpace(name: CGColorSpace.sRGB)!,
            bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue
        ))
        context.setFillColor(CGColor(srgbRed: 0.5, green: 0.5, blue: 0.5, alpha: 1))
        context.fill(CGRect(x: 0, y: 0, width: 8, height: 8))
        let file = try XCTUnwrap(context.makeImage().flatMap(NotePageRenderer.pngData))
        var sheets = blankPages()
        // A picture on the second page that hangs 38 points into the third.
        sheets[1].pictures = [NotePagePicture(sha256: NoteDigest.sha256(file), x: 20, y: 250, width: 60, height: 100)]
        let pages = sheets
        let layout = NoteDocumentLayout(pages: pages)
        let ink: (String) -> PKDrawing? = { [crossing] in $0 == pages[0].id ? crossing : nil }

        XCTAssertTrue(layout.neighbours(of: pages[0].id, pages: pages, drawing: ink).isEmpty, "nothing reaches up into it")
        let above = layout.neighbours(of: pages[1].id, pages: pages, drawing: ink)
        XCTAssertEqual(above.count, 1)
        XCTAssertEqual(above.first?.offset, CGPoint(x: 0, y: -312))
        XCTAssertEqual(above.first?.pictures, [])
        let second = try Bitmap(try XCTUnwrap(
            NotePageRenderer.image(page: pages[1], drawing: nil, scale: 2, neighbours: above, pictures: { _ in file })
        ))
        XCTAssertTrue(second.isInk(400, 28), "the stroke's end, 14 points into the page: \(second.pixel(400, 28))")
        XCTAssertTrue(second.isPaper(400, 120), "and no further")
        XCTAssertTrue(second.isPaper(300, 28))

        let below = layout.neighbours(of: pages[2].id, pages: pages, drawing: ink)
        XCTAssertEqual(below.map(\.pictures), [pages[1].pictures])
        XCTAssertNil(below.first?.drawing)
        let third = try Bitmap(try XCTUnwrap(
            NotePageRenderer.image(page: pages[2], drawing: nil, scale: 2, neighbours: below, pictures: { _ in file })
        ))
        XCTAssertFalse(third.isPaper(100, 40), "the picture's lower part, 20 points into the page")
        XCTAssertTrue(third.isPaper(100, 120), "which ends 38 points in")
        XCTAssertTrue(third.isPaper(300, 40))
    }

    func testInkAcrossAPageBreakIsStoredInBothPageImages() async throws {
        let library = try NotesLibrary(root: makeTemporaryRoot(self), device: "ipad")
        var note = try library.createNote(title: "Three pages")
        note.pages = blankPages()
        note = try library.commit(note)
        let ids = note.pages.map(\.id)
        let log = RenderLog()
        // The real renderer, without Vision.
        let services = NotePageServices(
            render: { page, drawing, neighbours in
                log.record(page.index)
                return NotePageRenderer.png(page: page, drawing: drawing, neighbours: neighbours)
            },
            recognize: { _ in "" },
            autosaveDelay: { try await Task.sleep(nanoseconds: 600_000_000_000) }
        )
        let model = NoteEditorModel(note: note, library: library, services: services)
        func stored(_ index: Int) throws -> NotePage {
            try XCTUnwrap(library.note(id: note.id)).pages[index]
        }
        func bitmap(_ index: Int) throws -> Bitmap {
            let png = try XCTUnwrap(library.blob(noteID: note.id, digest: try stored(index).imageSHA256))
            return try Bitmap(try XCTUnwrap(NotePageRenderer.decode(png: png)))
        }

        // Ink that stays on its own page touches no other page's image.
        let inside = makeDrawing(from: CGPoint(x: 100, y: 100), to: CGPoint(x: 300, y: 100))
        model.setDrawing(makeDrawing(from: CGPoint(x: 100, y: 150), to: CGPoint(x: 300, y: 150)), pageID: ids[0])
        await model.flush()
        let first = try stored(0)
        model.setDrawing(inside, pageID: ids[1])
        await model.flush()
        XCTAssertEqual(log.pages, [0, 1], "the neighbours are not rendered again")
        XCTAssertEqual(try stored(0), first)
        XCTAssertEqual(try stored(2).imageSHA256, "")
        let alone = try stored(1).imageSHA256

        // A stroke from the second page into the third.
        model.setDrawing(PKDrawing(strokes: inside.strokes + crossing.strokes), pageID: ids[1])
        await model.flush()
        XCTAssertNil(model.saveError)
        XCTAssertFalse(model.hasUnsavedChanges)
        XCTAssertEqual(log.pages, [0, 1, 1, 2], "the page it reaches into is rendered with it")
        XCTAssertEqual(try stored(0), first, "the page above is not rewritten")
        XCTAssertTrue(try bitmap(1).isInk(400, 560), "the stroke on its own page, 20 points above the bottom edge")
        let third = try stored(2)
        XCTAssertEqual(third.drawingSHA256, "", "the ink stays the second page's")
        XCTAssertTrue(try bitmap(2).isInk(400, 28), "its end, 14 points into the third page")
        XCTAssertTrue(try bitmap(2).isPaper(400, 200))

        // Erased again: the third page has nothing to show.
        model.setDrawing(makeDrawing(from: CGPoint(x: 100, y: 100), to: CGPoint(x: 300, y: 100)), pageID: ids[1])
        await model.flush()
        XCTAssertEqual(log.pages, [0, 1, 1, 2, 1], "an empty page is not drawn")
        XCTAssertEqual(try stored(2).imageSHA256, "")
        XCTAssertTrue(try stored(2).isEmpty)
        XCTAssertEqual(try stored(1).imageSHA256, alone)
        XCTAssertEqual(try stored(0), first)
    }
}

final class NoteTextRecognizerTests: XCTestCase {
    /// Typeset text drawn with CoreText, so the test does not depend on
    /// synthesizing handwriting.
    private func image(lines: [String]) throws -> CGImage {
        let (width, height) = (1400, 220 * lines.count + 120)
        let context = try XCTUnwrap(CGContext(
            data: nil, width: width, height: height, bitsPerComponent: 8, bytesPerRow: 0,
            space: CGColorSpace(name: CGColorSpace.sRGB)!,
            bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue
        ))
        context.setFillColor(CGColor(srgbRed: 1, green: 1, blue: 1, alpha: 1))
        context.fill(CGRect(x: 0, y: 0, width: width, height: height))
        let font = CTFontCreateWithName("Helvetica" as CFString, 96, nil)
        for (index, line) in lines.enumerated() {
            let attributed = NSAttributedString(string: line, attributes: [
                NSAttributedString.Key(kCTFontAttributeName as String): font,
                NSAttributedString.Key(kCTForegroundColorAttributeName as String):
                    CGColor(srgbRed: 0, green: 0, blue: 0, alpha: 1),
            ])
            // CoreGraphics counts y from the bottom: the first line is highest.
            context.textPosition = CGPoint(x: 80, y: CGFloat(height - 200 - index * 220))
            CTLineDraw(CTLineCreateWithAttributedString(attributed), context)
        }
        return try XCTUnwrap(context.makeImage())
    }

    func testRecognizesLinesTopToBottom() async throws {
        let picture = try image(lines: ["Refactor the parser", "Then run all tests"])
        let text: String
        do {
            text = try await NoteTextRecognizer.recognize(image: picture, languages: ["en-US"])
        } catch {
            throw XCTSkip("Vision text recognition is unavailable here: \(error)")
        }
        let lines = text.lowercased().split(separator: "\n").map(String.init)
        XCTAssertEqual(lines.count, 2, text)
        XCTAssertTrue(lines.first?.contains("refactor the parser") == true, text)
        XCTAssertTrue(lines.last?.contains("run all tests") == true, text)
    }

    func testRecognizesAPageImageStoredAsPNG() async throws {
        let png = try XCTUnwrap(NotePageRenderer.pngData(try image(lines: ["Deploy on Friday"])))
        let text: String
        do {
            text = try await NoteTextRecognizer.recognize(png: png, languages: ["en-US"])
        } catch {
            throw XCTSkip("Vision text recognition is unavailable here: \(error)")
        }
        XCTAssertTrue(text.lowercased().contains("deploy on friday"), text)
    }

    func testUnreadableImageDataIsAnError() async {
        do {
            _ = try await NoteTextRecognizer.recognize(png: Data("not a png".utf8))
            XCTFail("expected an error")
        } catch {
            XCTAssertTrue(error is NoteRecognitionError)
        }
    }

    func testACancelledTaskDoesNotRecognize() async throws {
        let picture = try image(lines: ["Never read"])
        let task = Task { () -> String in
            // Recognition starts in a task that is already cancelled: the
            // recognizer itself has to notice and not run Vision.
            while !Task.isCancelled { await Task.yield() }
            return try await NoteTextRecognizer.recognize(image: picture)
        }
        task.cancel()
        do {
            _ = try await task.value
            XCTFail("expected cancellation")
        } catch {
            XCTAssertTrue(error is CancellationError)
        }
    }
}
