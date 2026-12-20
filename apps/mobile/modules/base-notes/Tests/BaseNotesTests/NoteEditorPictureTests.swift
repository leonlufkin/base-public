import CoreGraphics
import PencilKit
import XCTest
@testable import BaseNotes

/// Pictures put on a page from the editor.
@MainActor
final class NoteEditorPictureTests: XCTestCase {
    private var library: NotesLibrary!

    override func setUp() async throws {
        library = try NotesLibrary(root: makeTemporaryRoot(self), device: "ipad")
    }

    /// A PNG of one colour, `width` by `height` pixels.
    private func png(width: Int, height: Int, gray: CGFloat = 0.5) throws -> Data {
        let context = try XCTUnwrap(CGContext(
            data: nil, width: width, height: height, bitsPerComponent: 8, bytesPerRow: 0,
            space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue
        ))
        context.setFillColor(CGColor(gray: gray, alpha: 1))
        context.fill(CGRect(x: 0, y: 0, width: width, height: height))
        return try XCTUnwrap(context.makeImage().flatMap(NotePageRenderer.pngData))
    }

    private func makeModel(page: NotePage = NotePage()) throws -> NoteEditorModel {
        var note = try library.createNote(title: "Pictures")
        note.pages = [page]
        note = try library.commit(note)
        // The real renderer, so the stored image is the page with its picture.
        return NoteEditorModel(note: note, library: library)
    }

    func testAPhotoIsCentredTwoThirdsOfThePageWideAndStoredWithItsFile() async throws {
        let model = try makeModel(page: NotePage(paper: .ruled, width: 716.8, height: 927.62, lineSpacing: 27))
        let pageID = model.selectedPageID
        let file = try png(width: 400, height: 200)

        let picture = try model.addPicture(file: file, to: pageID)
        XCTAssertEqual(picture.width, 716.8 * 2 / 3, accuracy: 0.001)
        XCTAssertEqual(picture.height, picture.width / 2, accuracy: 0.001)
        XCTAssertEqual(picture.x + picture.width / 2, 716.8 / 2, accuracy: 0.001)
        XCTAssertEqual(picture.y + picture.height / 2, 927.62 / 2, accuracy: 0.001)
        XCTAssertEqual(picture.sha256, NoteDigest.sha256(file))
        XCTAssertEqual(picture.rotation, 0)
        XCTAssertEqual(model.pictureFile(picture.sha256), file, "the canvas can show it before it is saved")
        XCTAssertEqual(model.pageVersions[pageID], 1)

        await model.flush()
        XCTAssertNil(model.saveError)
        let stored = try XCTUnwrap(library.note(id: model.note.id)).pages[0]
        XCTAssertEqual(stored.pictures, [picture])
        XCTAssertEqual(library.blob(noteID: model.note.id, digest: picture.sha256), file)
        XCTAssertEqual(stored.drawingSHA256, "", "there is no ink")
        // The page image shows the picture: grey where it lies, paper outside.
        let image = try XCTUnwrap(library.blob(noteID: model.note.id, digest: stored.imageSHA256).flatMap(NotePageRenderer.decode))
        XCTAssertEqual(image.width, 1434)
        let pixels = try XCTUnwrap(Pixels(image))
        // Mid grey, give or take the colour space the PNG was written in.
        XCTAssertEqual(pixels.gray(x: image.width / 2, y: image.height / 2), 135, accuracy: 30)
        XCTAssertEqual(pixels.gray(x: 20, y: 20), 255, accuracy: 1)
        XCTAssertEqual(model.pictureFile(picture.sha256), file, "and after it is saved")
    }

    func testATallPhotoIsSizedToStayOnThePage() throws {
        let model = try makeModel()
        let picture = try model.addPicture(file: try png(width: 100, height: 800), to: model.selectedPageID)
        XCTAssertEqual(picture.height, 1024 * 0.9, accuracy: 0.001)
        XCTAssertEqual(picture.width, picture.height / 8, accuracy: 0.001)
        XCTAssertEqual(picture.x + picture.width / 2, 384, accuracy: 0.001)
    }

    func testWhatIsNotAPictureOrDoesNotFitIsRefused() throws {
        let model = try makeModel()
        let pageID = model.selectedPageID
        XCTAssertThrowsError(try model.addPicture(file: Data("not a picture".utf8), to: pageID)) {
            XCTAssertEqual($0 as? NotePictureError, .unreadable)
        }
        XCTAssertThrowsError(try model.addPicture(file: Data(count: NoteLimits.maximumBlobBytes + 1), to: pageID)) {
            XCTAssertEqual($0 as? NotePictureError, .tooLarge)
        }
        XCTAssertThrowsError(try model.addPicture(file: try png(width: 8, height: 8), to: NoteID.make())) {
            XCTAssertEqual($0 as? NotePictureError, .noPage)
        }
        let file = try png(width: 8, height: 8)
        for _ in 0..<NoteLimits.maximumPicturesPerPage { try model.addPicture(file: file, to: pageID) }
        XCTAssertThrowsError(try model.addPicture(file: file, to: pageID)) {
            XCTAssertEqual($0 as? NotePictureError, .pageFull)
        }
        XCTAssertEqual(model.note.pages[0].pictures.count, NoteLimits.maximumPicturesPerPage)
        XCTAssertTrue(model.hasUnsavedChanges, "the pictures that fitted are waiting to be saved")
    }

    func testRemovingTheLastPictureOfAnInklessPageClearsItsImage() async throws {
        let model = try makeModel()
        let pageID = model.selectedPageID
        try model.addPicture(file: try png(width: 40, height: 40, gray: 0.2), to: pageID)
        let top = try model.addPicture(file: try png(width: 40, height: 40, gray: 0.8), to: pageID)
        await model.flush()
        XCTAssertFalse(model.note.pages[0].imageSHA256.isEmpty)

        model.removeTopPicture(pageID: pageID)
        XCTAssertFalse(model.note.pages[0].pictures.contains(top))
        XCTAssertEqual(model.note.pages[0].pictures.count, 1)
        model.removeTopPicture(pageID: pageID)
        model.removeTopPicture(pageID: pageID)
        await model.flush()
        let stored = try XCTUnwrap(library.note(id: model.note.id)).pages[0]
        XCTAssertTrue(stored.pictures.isEmpty)
        XCTAssertEqual(stored.imageSHA256, "")
        XCTAssertTrue(stored.isEmpty)
    }

    func testANewPageContinuesTheRulingOfThePageItFollows() throws {
        let model = try makeModel(page: NotePage(paper: .ruled, width: 716.8, height: 927.62, lineSpacing: 27))
        let added = try XCTUnwrap(model.addPage())
        XCTAssertEqual(added.lineSpacing, 27)
        XCTAssertEqual(added.width, 716.8)
        let preset = NoteTemplatePreset(paper: .dots, color: .cream, lineSpacing: 35, width: 612, height: 792)
        XCTAssertNil(model.applyTemplate(preset, to: nil, resize: false))
        let next = try XCTUnwrap(model.addPage())
        XCTAssertEqual(next.width, 716.8, "restyling must not resize the imported pages")
        XCTAssertEqual(next.lineSpacing, 35)
        XCTAssertEqual(next.paperColor, .cream)
        XCTAssertEqual(model.note.pages.map(\.paper), [.dots, .dots, .dots])
    }

    func testDeletingTheOnlyPageKeepsItsTemplateButNotItsPicture() throws {
        let model = try makeModel(page: NotePage(paper: .grid, paperColor: .pink, width: 320, height: 500, lineSpacing: 25))
        let original = model.selectedPage
        try model.addPicture(file: png(width: 10, height: 10), to: original.id)
        model.deletePage(original.id)
        let replacement = model.selectedPage
        XCTAssertNotEqual(replacement.id, original.id)
        XCTAssertEqual(replacement.paperColor, .pink)
        XCTAssertEqual(replacement.paper, .grid)
        XCTAssertEqual(replacement.width, 320)
        XCTAssertEqual(replacement.height, 500)
        XCTAssertEqual(replacement.lineSpacing, 25)
        XCTAssertTrue(replacement.isEmpty)
    }

    func testTemplateResizeCannotCropAPictureOrPartlyApplyToEarlierPages() throws {
        let model = try makeModel()
        let second = try XCTUnwrap(model.addPage())
        try model.addPicture(file: png(width: 300, height: 100), to: second.id)
        let original = model.note
        let preset = NoteTemplatePreset(paper: .grid, color: .blue, lineSpacing: 24, width: 210, height: 298)
        XCTAssertNotNil(model.applyTemplate(preset, to: nil, resize: true))
        XCTAssertEqual(model.note, original)
        XCTAssertNil(model.applyTemplate(preset, to: original.pages[0].id, resize: true))
        XCTAssertEqual(model.note.pages[0].width, 210)
        XCTAssertEqual(model.note.pages[1], original.pages[1])
    }

    func testADeletedNoteIsNotSavedAgain() async throws {
        let model = try makeModel()
        let id = model.note.id
        model.setText("last words")
        model.setDrawing(makeDrawing(), pageID: model.selectedPageID)
        model.abandon()
        try library.delete(id: id)

        model.setText("after the end")
        await model.flush()
        XCTAssertFalse(model.hasUnsavedChanges)
        XCTAssertNil(library.note(id: id))
        XCTAssertTrue(library.notes().isEmpty, "no conflict copy brings the note back")
    }

    func testPhotoFilesAreKeptAsTheyAreWhenAPageCanHoldThem() throws {
        let file = try png(width: 30, height: 20)
        XCTAssertEqual(NotePhotoImport.file(from: file), file)
        XCTAssertNil(NotePhotoImport.file(from: Data("no picture here".utf8)))
        XCTAssertNil(NotePhotoImport.file(from: Data()))
    }
}

/// Grey levels of an image, first row at the top.
private struct Pixels {
    let width: Int
    let height: Int
    private let bytes: [UInt8]

    init?(_ image: CGImage) {
        width = image.width
        height = image.height
        var bytes = [UInt8](repeating: 0, count: width * height * 4)
        guard let context = CGContext(
            data: &bytes, width: width, height: height, bitsPerComponent: 8, bytesPerRow: width * 4,
            space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue
        ) else { return nil }
        context.draw(image, in: CGRect(x: 0, y: 0, width: width, height: height))
        self.bytes = bytes
    }

    func gray(x: Int, y: Int) -> Int {
        let i = (y * width + x) * 4
        return (Int(bytes[i]) + Int(bytes[i + 1]) + Int(bytes[i + 2])) / 3
    }
}
