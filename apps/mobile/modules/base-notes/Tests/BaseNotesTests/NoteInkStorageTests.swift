import PencilKit
import XCTest
@testable import BaseNotes

/// `NotePage.inkSHA256` on the wire.
final class NoteInkPageTests: XCTestCase {
    private let ink = String(repeating: "1f", count: 32)
    private let drawing = String(repeating: "2e", count: 32)

    func testInkIsOmittedWhenEmptyAndNamedInkSHA256OnTheWire() throws {
        let plain = NotePage(drawingSHA256: drawing)
        let plainJSON = try XCTUnwrap(JSONSerialization.jsonObject(with: NoteJSON.encode(plain)) as? [String: Any])
        XCTAssertNil(plainJSON["ink_sha256"], "a page without an ink document encodes as it always did")
        XCTAssertEqual(plainJSON["drawing_sha256"] as? String, drawing)
        XCTAssertEqual(try NoteJSON.decode(NotePage.self, from: NoteJSON.encode(plain)), plain)

        let inked = NotePage(drawingSHA256: drawing, inkSHA256: ink)
        let inkedJSON = try XCTUnwrap(JSONSerialization.jsonObject(with: NoteJSON.encode(inked)) as? [String: Any])
        XCTAssertEqual(inkedJSON["ink_sha256"] as? String, ink)
        XCTAssertEqual(try NoteJSON.decode(NotePage.self, from: NoteJSON.encode(inked)), inked)

        // A page edited on a desktop: ink, and no PencilKit data.
        let desktop = try NoteJSON.decode(NotePage.self, from: Data("""
        {"id":"8c1f0b7e-3d0a-4e0f-9b1a-2f6f5d1c7a10","index":0,"paper":"ruled","width":768,"height":1024,
         "drawing_sha256":"","ink_sha256":"\(ink)","image_sha256":"","recognized_text":""}
        """.utf8))
        XCTAssertEqual(desktop.inkSHA256, ink)
        XCTAssertEqual(desktop.drawingSHA256, "")
        // A page from before ink documents.
        let legacy = try NoteJSON.decode(NotePage.self, from: Data("""
        {"id":"8c1f0b7e-3d0a-4e0f-9b1a-2f6f5d1c7a10","drawing_sha256":"\(drawing)"}
        """.utf8))
        XCTAssertEqual(legacy.inkSHA256, "")
    }

    func testInkCountsAsContentAndAsABlob() {
        let image = String(repeating: "3d", count: 32)
        XCTAssertTrue(NotePage().isEmpty)
        XCTAssertFalse(NotePage(inkSHA256: ink).isEmpty, "ink without PencilKit data is ink")
        XCTAssertEqual(NotePage(inkSHA256: ink).blobDigests, [ink])
        XCTAssertEqual(
            NotePage(drawingSHA256: drawing, inkSHA256: ink, imageSHA256: image).blobDigests, [drawing, ink, image])
        XCTAssertEqual(Note(pages: [NotePage(inkSHA256: ink), NotePage(inkSHA256: ink)]).blobDigests, [ink])
        // A new sheet beside an inked page starts without ink.
        XCTAssertTrue(NotePage(drawingSHA256: drawing, inkSHA256: ink).emptyPageWithSamePaper().isEmpty)
    }

    func testAnEchoThatDroppedTheInkDocumentIsNoticed() {
        let sent = Note(pages: [NotePage(drawingSHA256: drawing, inkSHA256: ink), NotePage()])
        XCTAssertTrue(sent.pageFeaturesSurvive(in: sent))
        var stripped = sent
        stripped.pages[0].inkSHA256 = ""
        XCTAssertFalse(sent.pageFeaturesSurvive(in: stripped))
        XCTAssertFalse(sent.pageFeaturesSurvive(in: nil))
    }
}

/// Counts page renders from whatever thread they run on.
private final class RenderCount: @unchecked Sendable {
    private let lock = NSLock()
    private var count = 0
    var value: Int { lock.withLock { count } }
    func add() { lock.withLock { count += 1 } }
}

/// The editor, the library and the sync engine keeping a page's two forms of
/// ink: the `base-ink` document and PencilKit's data.
@MainActor
final class NoteInkStorageTests: XCTestCase {
    private var library: NotesLibrary!
    private var commits: [Note] = []
    private var rendered = RenderCount()
    private var renders: Int { rendered.value }

    override func setUp() async throws {
        library = try NotesLibrary(root: makeTemporaryRoot(self), device: "ipad")
        commits = []
        rendered = RenderCount()
    }

    /// Rendering and recognition stand-ins. The autosave timer never fires:
    /// a test saves with `flush`.
    private func makeModel(_ note: Note) -> NoteEditorModel {
        let services = NotePageServices(
            render: { [rendered] page, drawing, _ in
                rendered.add()
                return Data("png \(page.id) \(drawing.strokes.count) \(drawing.bounds.maxX)".utf8)
            },
            recognize: { _ in "" },
            autosaveDelay: { try await Task.sleep(nanoseconds: 600_000_000_000) }
        )
        return NoteEditorModel(note: note, library: library, services: services) { [unowned self] in commits.append($0) }
    }

    private func storedDocument(_ page: NotePage, noteID: String) throws -> NoteInkDocument {
        try NoteInkDocument(data: try XCTUnwrap(library.blob(noteID: noteID, digest: page.inkSHA256)))
    }

    /// A note as a desktop leaves it: one page whose ink is a document with
    /// one stroke, and no PencilKit data.
    private func desktopNote() throws -> (note: Note, strokeID: String) {
        let strokeID = "0b0f2a53-6a4f-4f0e-8d0f-0d6a3a3b9c11"
        let document = NoteInkDocument(strokes: [.init(
            id: strokeID, ink: "pen", color: .init(red: 0, green: 0, blue: 0), created: 1_795_000_000_000,
            points: (0...8).map { .init(x: 100 + Double($0) * 25, y: 300, timeOffset: Double($0) * 0.01, width: 6, height: 6) }
        )])
        let ink = document.data()
        let image = Data("desktop render".utf8)
        var note = try library.createNote(title: "From the desktop")
        note.pages[0].inkSHA256 = NoteDigest.sha256(ink)
        note.pages[0].imageSHA256 = NoteDigest.sha256(image)
        let stored = try library.commit(note, blobs: [note.pages[0].inkSHA256: ink, note.pages[0].imageSHA256: image])
        return (stored, strokeID)
    }

    // MARK: Saving

    func testASaveStoresTheDrawingAndItsInkDocumentInOneRevision() async throws {
        let model = makeModel(try library.createNote(title: "Draft"))
        let pageID = model.note.pages[0].id
        model.setDrawing(makeDrawing(), pageID: pageID)
        await model.flush()
        XCTAssertNil(model.saveError)
        XCTAssertEqual(commits.count, 1, "both forms of the ink are one revision")

        let stored = try XCTUnwrap(library.note(id: model.note.id))
        let page = stored.pages[0]
        XCTAssertFalse(page.drawingSHA256.isEmpty)
        XCTAssertFalse(page.inkSHA256.isEmpty)
        XCTAssertNotEqual(page.drawingSHA256, page.inkSHA256)
        XCTAssertEqual(model.note.pages[0], page)

        let drawing = try PKDrawing(data: try XCTUnwrap(library.blob(noteID: stored.id, digest: page.drawingSHA256)))
        let ink = try XCTUnwrap(library.blob(noteID: stored.id, digest: page.inkSHA256))
        let document = try NoteInkDocument(data: ink)
        XCTAssertEqual(document, NoteInkCodec.document(from: drawing), "the document is derived from the drawing")
        XCTAssertEqual(document.data(), ink)
        XCTAssertEqual(document.strokes.count, 1)
        XCTAssertEqual(document.strokes.first?.points.count, 21)

        // A change that is not ink leaves both where they are.
        model.setPaper(.grid, pageID: pageID)
        await model.flush()
        XCTAssertEqual(library.note(id: stored.id)?.pages[0].inkSHA256, page.inkSHA256)
        XCTAssertEqual(library.note(id: stored.id)?.pages[0].drawingSHA256, page.drawingSHA256)

        // More ink: both change together, and the first stroke is still itself.
        let more = PKDrawing(strokes: drawing.strokes + makeDrawing(from: CGPoint(x: 100, y: 400), to: CGPoint(x: 300, y: 420)).strokes)
        model.setDrawing(more, pageID: pageID)
        await model.flush()
        let extended = try XCTUnwrap(library.note(id: stored.id)).pages[0]
        XCTAssertNotEqual(extended.drawingSHA256, page.drawingSHA256)
        XCTAssertNotEqual(extended.inkSHA256, page.inkSHA256)
        let extendedDocument = try storedDocument(extended, noteID: stored.id)
        XCTAssertEqual(extendedDocument.strokes.count, 2)
        XCTAssertEqual(extendedDocument.strokes.first?.id, document.strokes.first?.id)

        // Erasing everything removes both.
        model.setDrawing(PKDrawing(), pageID: pageID)
        await model.flush()
        let erased = try XCTUnwrap(library.note(id: stored.id)).pages[0]
        XCTAssertEqual([erased.drawingSHA256, erased.inkSHA256, erased.imageSHA256], ["", "", ""])
        XCTAssertNil(model.saveError)
    }

    // MARK: A page edited without PencilKit

    func testOpeningAPageEditedOnADesktopShowsItsInkAndCommitsNothing() async throws {
        let (note, _) = try desktopNote()
        let model = makeModel(note)
        model.addMissingInkDocuments()
        let pageID = note.pages[0].id

        let drawing = model.drawing(for: pageID)
        XCTAssertEqual(drawing.strokes.count, 1)
        XCTAssertEqual(drawing.strokes.first?.path.count, 9)
        XCTAssertEqual(Double(drawing.strokes.first?.path.last?.location.x ?? 0), 300, accuracy: 0.01)
        XCTAssertEqual(model.unreadableInkPages, [])
        XCTAssertFalse(model.hasUnsavedChanges)

        // The canvas hands back the drawing it was given: not an edit.
        model.setDrawing(model.drawing(for: pageID), pageID: pageID)
        XCTAssertFalse(model.hasUnsavedChanges)
        await model.flush()
        XCTAssertEqual(commits.count, 0)
        XCTAssertEqual(renders, 0)
        XCTAssertEqual(library.note(id: note.id), note, "opening a note makes no revision of it")

        // A second editor is given the drawing built the first time.
        let again = makeModel(note)
        XCTAssertEqual(again.drawing(for: pageID).strokes.count, 1)
        XCTAssertEqual(library.note(id: note.id), note)
    }

    func testInkAddedToAPageEditedOnADesktopStoresBothFormsAndKeepsTheStroke() async throws {
        let (note, strokeID) = try desktopNote()
        let model = makeModel(note)
        let pageID = note.pages[0].id
        let added = makeDrawing(from: CGPoint(x: 100, y: 500), to: CGPoint(x: 300, y: 520))
        model.setDrawing(PKDrawing(strokes: model.drawing(for: pageID).strokes + added.strokes), pageID: pageID)
        await model.flush()
        XCTAssertNil(model.saveError)
        XCTAssertEqual(commits.count, 1)

        let page = try XCTUnwrap(library.note(id: note.id)).pages[0]
        XCTAssertFalse(page.drawingSHA256.isEmpty)
        XCTAssertNotEqual(page.inkSHA256, note.pages[0].inkSHA256)
        let document = try storedDocument(page, noteID: note.id)
        XCTAssertEqual(document.strokes.count, 2)
        XCTAssertEqual(document.strokes.first?.id, strokeID, "the desktop's stroke keeps its identifier")
        let cached = try PKDrawing(data: try XCTUnwrap(library.blob(noteID: note.id, digest: page.drawingSHA256)))
        XCTAssertEqual(cached.strokes.count, 2)
    }

    func testAnotherSaveGivesAPageEditedOnADesktopItsPencilKitData() async throws {
        let (note, _) = try desktopNote()
        let model = makeModel(note)
        model.setTitle("Renamed on the iPad")
        await model.flush()
        XCTAssertEqual(commits.count, 1)
        let page = try XCTUnwrap(library.note(id: note.id)).pages[0]
        XCTAssertEqual(page.inkSHA256, note.pages[0].inkSHA256, "the ink of record is as the desktop wrote it")
        XCTAssertEqual(page.imageSHA256, note.pages[0].imageSHA256)
        let cached = try PKDrawing(data: try XCTUnwrap(library.blob(noteID: note.id, digest: page.drawingSHA256)))
        XCTAssertEqual(cached.strokes.count, 1)
        XCTAssertEqual(renders, 0)
    }

    func testAnInkDocumentThatCannotBeReadIsNotABlankPage() async throws {
        let garbage = Data("{\"format\":\"base-ink\",\"version\":1,\"strokes\":[{\"points\":[1,2,3]}]}".utf8)
        var note = try library.createNote(title: "Damaged")
        note.pages[0].inkSHA256 = NoteDigest.sha256(garbage)
        let stored = try library.commit(note, blobs: [note.pages[0].inkSHA256: garbage])
        let model = makeModel(stored)
        let pageID = stored.pages[0].id
        XCTAssertTrue(model.drawing(for: pageID).strokes.isEmpty)
        XCTAssertEqual(model.unreadableInkPages, [pageID])
        // What is drawn there does not replace the ink that could not be read.
        model.setDrawing(makeDrawing(), pageID: pageID)
        XCTAssertFalse(model.hasUnsavedChanges)
        await model.flush()
        XCTAssertEqual(library.note(id: stored.id), stored)
    }

    func testDamagedPencilKitDataFallsBackToTheInkDocument() async throws {
        let (desktop, _) = try desktopNote()
        var note = desktop
        let damaged = Data("not a drawing".utf8)
        note.pages[0].drawingSHA256 = NoteDigest.sha256(damaged)
        let stored = try library.commit(note, blobs: [note.pages[0].drawingSHA256: damaged])
        let model = makeModel(stored)
        XCTAssertEqual(model.drawing(for: stored.pages[0].id).strokes.count, 1)
        XCTAssertEqual(model.unreadableInkPages, [])
    }

    // MARK: A note from before ink documents

    /// A note of two inked pages as the Swift app stored them before ink
    /// documents: PencilKit data and an image, nothing else.
    private func legacyNote() throws -> Note {
        var note = try library.createNote(title: "Old")
        note.pages.append(NotePage(index: 1))
        var blobs: [String: Data] = [:]
        for index in note.pages.indices {
            let drawing = makeDrawing(from: CGPoint(x: 100, y: 200 + CGFloat(index) * 50), to: CGPoint(x: 400, y: 200)).dataRepresentation()
            let image = Data("image \(index)".utf8)
            note.pages[index].drawingSHA256 = NoteDigest.sha256(drawing)
            note.pages[index].imageSHA256 = NoteDigest.sha256(image)
            blobs[note.pages[index].drawingSHA256] = drawing
            blobs[note.pages[index].imageSHA256] = image
        }
        return try library.commit(note, blobs: blobs)
    }

    func testOpeningANoteFromBeforeInkDocumentsAddsThemWithOneSave() async throws {
        let note = try legacyNote()
        let model = makeModel(note)
        XCTAssertFalse(model.hasUnsavedChanges, "the editor asks for the upgrade; a model alone does not")
        model.addMissingInkDocuments()
        XCTAssertTrue(model.hasUnsavedChanges)
        await model.flush()
        XCTAssertNil(model.saveError)
        XCTAssertFalse(model.hasUnsavedChanges)
        XCTAssertEqual(commits.count, 1, "one save for all pages")
        XCTAssertEqual(renders, 0, "the page images are as they were")

        let upgraded = try XCTUnwrap(library.note(id: note.id))
        XCTAssertEqual(upgraded.revision, note.revision + 1, "through the library's commit, as any edit")
        XCTAssertEqual(upgraded.pages.map(\.drawingSHA256), note.pages.map(\.drawingSHA256))
        XCTAssertEqual(upgraded.pages.map(\.imageSHA256), note.pages.map(\.imageSHA256))
        for page in upgraded.pages {
            let drawing = try PKDrawing(data: try XCTUnwrap(library.blob(noteID: note.id, digest: page.drawingSHA256)))
            XCTAssertEqual(try storedDocument(page, noteID: note.id), NoteInkCodec.document(from: drawing))
        }

        // Once: opened again, there is nothing to add and nothing is saved.
        let again = makeModel(upgraded)
        again.addMissingInkDocuments()
        XCTAssertFalse(again.hasUnsavedChanges)
        await again.flush()
        XCTAssertEqual(commits.count, 1)
        XCTAssertEqual(library.note(id: note.id), upgraded)
    }

    func testAnyOtherSaveAlsoAddsTheMissingInkDocuments() async throws {
        let note = try legacyNote()
        let model = makeModel(note)
        model.setText("typed on a note from before")
        await model.flush()
        XCTAssertEqual(commits.count, 1)
        let stored = try XCTUnwrap(library.note(id: note.id))
        XCTAssertTrue(stored.pages.allSatisfy { !$0.inkSHA256.isEmpty })
        XCTAssertEqual(stored.pages.map(\.drawingSHA256), note.pages.map(\.drawingSHA256))
    }

    func testTheUpgradeOfANoteThatMovedOnElsewhereIsKeptAsAConflictCopy() async throws {
        let note = try legacyNote()
        let model = makeModel(note)
        model.addMissingInkDocuments()
        // A sync replaces the note while the editor is open.
        var newer = note
        newer.text = "edited on another device"
        _ = try library.commit(newer)
        await model.flush()
        XCTAssertNil(model.saveError)
        XCTAssertNotEqual(model.note.id, note.id, "the normal commit rules apply to the upgrade")
        XCTAssertEqual(library.note(id: note.id)?.text, "edited on another device")
        XCTAssertTrue(model.note.pages.allSatisfy { !$0.inkSHA256.isEmpty })
    }

    func testAPageWhoseOldInkCannotBeReadMakesNoRevision() async throws {
        var note = try library.createNote(title: "Unreadable")
        let damaged = Data("not a drawing".utf8)
        note.pages[0].drawingSHA256 = NoteDigest.sha256(damaged)
        let stored = try library.commit(note, blobs: [note.pages[0].drawingSHA256: damaged])
        let model = makeModel(stored)
        model.addMissingInkDocuments()
        await model.flush()
        XCTAssertEqual(commits.count, 0)
        XCTAssertFalse(model.hasUnsavedChanges)
        XCTAssertEqual(library.note(id: stored.id), stored)
    }

    // MARK: Sync

    func testTheInkDocumentIsUploadedAndDownloadedLikeEveryBlob() async throws {
        let daemon = FakeDaemon()
        let engine = NotesSyncEngine(
            library: library, transport: daemon, host: "mini", retry: SleepRecorder().policy())

        // Up: an iPad save.
        let model = makeModel(try library.createNote(title: "Written here"))
        model.setDrawing(makeDrawing(), pageID: model.note.pages[0].id)
        await model.flush()
        let written = try XCTUnwrap(library.note(id: model.note.id))
        await engine.sync()
        XCTAssertEqual(engine.states[written.id], .synced)
        let page = written.pages[0]
        XCTAssertEqual(Set(daemon.blobs(written.id).keys), [page.drawingSHA256, page.inkSHA256, page.imageSHA256])
        XCTAssertEqual(daemon.blobs(written.id)[page.inkSHA256], library.blob(noteID: written.id, digest: page.inkSHA256))

        // Down: a note a desktop wrote, ink document only.
        let document = NoteInkDocument(strokes: [.init(
            id: NoteID.make(), ink: "marker", color: .init(red: 1, green: 1, blue: 0, alpha: 0.5), created: 1_795_000_000_000,
            points: [.init(x: 10, y: 10, width: 12, height: 12), .init(x: 200, y: 10, timeOffset: 0.2, width: 12, height: 12)]
        )])
        let ink = document.data()
        let remote = Note(
            title: "Written on a desktop", device: "desktop",
            pages: [NotePage(inkSHA256: NoteDigest.sha256(ink))])
        daemon.seed(remote, blobs: [NoteDigest.sha256(ink): ink])
        await engine.sync()
        XCTAssertEqual(library.note(id: remote.id), remote)
        XCTAssertEqual(library.blob(noteID: remote.id, digest: remote.pages[0].inkSHA256), ink)
        XCTAssertEqual(engine.states[remote.id], .synced)
        let opened = makeModel(remote)
        XCTAssertEqual(opened.drawing(for: remote.pages[0].id).strokes.first?.ink.inkType, .marker)
        XCTAssertEqual(library.note(id: remote.id), remote)

        // A daemon that holds the note without its ink document is not a complete copy.
        let lacking = Note(title: "Half there", device: "desktop", pages: [NotePage(inkSHA256: String(repeating: "ab", count: 32))])
        daemon.seed(lacking)
        await engine.sync()
        XCTAssertNil(library.note(id: lacking.id))
    }

    // MARK: Notability import

    func testAnImportedNoteHasAnInkDocumentForEveryInkedPage() throws {
        let folder = try SyntheticNotabilityNote().write(in: makeTemporaryRoot(self))
        let note = try library.importNotability(folder: folder).note
        let inked = note.pages.filter { !$0.drawingSHA256.isEmpty }
        XCTAssertFalse(inked.isEmpty)
        for page in note.pages {
            XCTAssertEqual(page.inkSHA256.isEmpty, page.drawingSHA256.isEmpty, "page \(page.index + 1)")
        }
        for page in inked {
            let drawing = try PKDrawing(data: try XCTUnwrap(library.blob(noteID: note.id, digest: page.drawingSHA256)))
            let document = try storedDocument(page, noteID: note.id)
            XCTAssertEqual(document, NoteInkCodec.document(from: drawing))
            XCTAssertEqual(document.strokes.count, drawing.strokes.count)
        }
        XCTAssertTrue(NotabilityImporter.isUntouchedImport(note))
    }
}
