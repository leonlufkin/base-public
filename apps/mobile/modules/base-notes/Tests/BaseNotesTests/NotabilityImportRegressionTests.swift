import CoreGraphics
import Foundation
import PencilKit
import XCTest
@testable import BaseNotes

/// Importing a note a second time, what the inbox remembers of notes that
/// failed, content at a page break, and strokes fitted on several cores.
final class NotabilityImportRegressionTests: XCTestCase {
    private func makeLibrary() throws -> NotesLibrary {
        try NotesLibrary(root: makeTemporaryRoot(self).appendingPathComponent("library"), device: "test")
    }

    private func makeInbox() throws -> URL {
        let inbox = makeTemporaryRoot(self).appendingPathComponent(NotabilityInbox.folderName)
        try NotabilityInbox.prepare(inbox)
        return inbox
    }

    private func storedStrokes(_ page: NotePage, of note: Note, in library: NotesLibrary) throws -> [PKStroke] {
        try PKDrawing(data: try XCTUnwrap(library.blob(noteID: note.id, digest: page.drawingSHA256))).strokes
    }

    private func storedImage(_ page: NotePage, of note: Note, in library: NotesLibrary) throws -> CGImage {
        try XCTUnwrap(library.blob(noteID: note.id, digest: page.imageSHA256).flatMap(NotePageRenderer.decode))
    }

    /// Waits until the model has nothing queued and `done` holds.
    @MainActor
    private func settle(
        _ model: NotabilityImportModel,
        until done: @MainActor (NotabilityImportModel) -> Bool
    ) async throws {
        for _ in 0..<600 {
            if done(model), model.importing.isEmpty { return }
            try await Task.sleep(nanoseconds: 20_000_000)
        }
    }

    // MARK: What an import left in a note

    func testAnImportKnowsItsPagesUntilTheNoteIsEdited() throws {
        let library = try makeLibrary()
        let note = try library.importNotability(folder: SyntheticNotabilityNote().write(in: makeTemporaryRoot(self))).note
        XCTAssertEqual(note.pages.count, 2)
        for page in note.pages {
            XCTAssertTrue(NotabilityImporter.isImportedPage(page, noteID: note.id))
        }
        XCTAssertTrue(NotabilityImporter.isUntouchedImport(note))

        // A page is known wherever it was moved to in the note.
        for index in [0, 7, -5, Int.max] {
            var moved = note.pages[1]
            moved.index = index
            XCTAssertTrue(NotabilityImporter.isImportedPage(moved, noteID: note.id), "\(index)")
        }
        // A page made here, and an imported page asked about for another
        // note, are not this import's.
        XCTAssertFalse(NotabilityImporter.isImportedPage(NotePage(), noteID: note.id))
        XCTAssertFalse(NotabilityImporter.isImportedPage(note.pages[0], noteID: NoteID.make()))

        var edited = note
        edited.title = "Renamed"
        let stored = try library.commit(edited)
        XCTAssertEqual(stored.revision, 2)
        XCTAssertFalse(NotabilityImporter.isUntouchedImport(stored))
        var extended = note
        extended.pages.append(NotePage())
        XCTAssertFalse(NotabilityImporter.isUntouchedImport(extended))
        var emptied = note
        emptied.pages = []
        XCTAssertFalse(NotabilityImporter.isUntouchedImport(emptied))
        XCTAssertFalse(NotabilityImporter.isUntouchedImport(try library.createNote()))
    }

    // MARK: Importing a note again

    func testANoteImportedWithoutItsPicturesGetsThemWhenImportedAgain() throws {
        let library = try makeLibrary()
        let folder = try SyntheticNotabilityNote().write(in: makeTemporaryRoot(self))
        let pictureFile = folder.appendingPathComponent("Images/Image .png")
        try FileManager.default.removeItem(at: pictureFile)

        let first = try library.importNotability(folder: folder)
        XCTAssertEqual(first.pictures, 0)
        XCTAssertEqual(first.note.revision, 1)
        XCTAssertEqual(first.note.pages.map(\.pictures.count), [0, 0])
        XCTAssertTrue(first.skipped.contains(.init(item: .picture, count: 2, reason: "its file is missing")))

        // With the files still missing, a second import changes nothing.
        let still = try library.importNotability(folder: folder)
        XCTAssertTrue(still.alreadyImported)
        XCTAssertFalse(still.editedSinceImport)
        XCTAssertEqual(still.note, first.note)

        // A file that is there but is no picture adds nothing either.
        try Data("not a picture".utf8).write(to: pictureFile)
        let useless = try library.importNotability(folder: folder)
        XCTAssertTrue(useless.alreadyImported)
        XCTAssertEqual(library.note(id: first.note.id), first.note)

        try SyntheticNotabilityNote.picture().write(to: pictureFile)
        let second = try library.importNotability(folder: folder)
        XCTAssertFalse(second.alreadyImported)
        XCTAssertEqual(second.note.id, first.note.id)
        XCTAssertEqual(second.note.revision, 2)
        XCTAssertEqual(second.note.title, "Lecture 1")
        XCTAssertEqual(second.note.created, first.note.created)
        XCTAssertEqual([second.pictures, second.addedPictures], [2, 2])
        XCTAssertEqual(
            second.summary,
            "Imported Lecture 1 again with 2 photos that were missing before: 2 pages, 8 strokes, 2 pictures. "
                + "Left out: 1 shape: arrows and curved shapes are not imported")
        XCTAssertEqual(library.note(id: first.note.id), second.note)
        XCTAssertEqual(library.notes().count, 1)

        // The note holds the pictures, their files and a page image that
        // shows them, on the pages it had with the ink it had.
        let note = second.note
        XCTAssertEqual(note.pages.map(\.pictures.count), [0, 2])
        XCTAssertEqual(note.pages.map(\.id), first.note.pages.map(\.id))
        XCTAssertEqual(try note.pages.map { try storedStrokes($0, of: note, in: library).count }, [6, 2])
        let picture = try XCTUnwrap(note.pages.last?.pictures.first)
        XCTAssertEqual(library.blob(noteID: note.id, digest: picture.sha256), try SyntheticNotabilityNote.picture())
        let rendered = try storedImage(try XCTUnwrap(note.pages.last), of: note, in: library)
        XCTAssertEqual(
            try pixelColor(of: rendered, x: Int((picture.x + 50) * 2), y: Int((picture.y + 50) * 2)), [255, 0, 0])

        // Now complete, it is simply a note imported before.
        let third = try library.importNotability(folder: folder)
        XCTAssertTrue(third.alreadyImported)
        XCTAssertFalse(third.editedSinceImport)
        XCTAssertEqual(third.note, second.note)
    }

    func testANoteEditedInBaseIsNotImportedOverAndSaysWhy() throws {
        let library = try makeLibrary()
        let folder = try SyntheticNotabilityNote().write(in: makeTemporaryRoot(self))
        let pictureFile = folder.appendingPathComponent("Images/Image .png")
        try FileManager.default.removeItem(at: pictureFile)
        var edited = try library.importNotability(folder: folder).note
        edited.title = "Renamed"
        let stored = try library.commit(edited)

        try SyntheticNotabilityNote.picture().write(to: pictureFile)
        let again = try library.importNotability(folder: folder)
        XCTAssertTrue(again.alreadyImported)
        XCTAssertTrue(again.editedSinceImport)
        XCTAssertEqual(again.addedPictures, 0)
        XCTAssertEqual(again.note, stored)
        XCTAssertEqual(
            again.summary, "“Renamed” was imported before and edited in Base since, so its missing photos were not added")
        XCTAssertEqual(library.note(id: stored.id), stored)
        XCTAssertEqual(library.notes().count, 1)
    }

    // MARK: What the inbox remembers

    func testAFailedInboxNoteIsTriedOnceUntilItChanges() throws {
        let library = try makeLibrary()
        let inbox = try makeInbox()
        let bad = try SyntheticNotabilityNote().write(named: "Bad", in: inbox, session: Data("broken".utf8))
        let reason = "The note cannot be read: Session.plist is not a keyed archive."

        var waiting = NotabilityInbox.waiting(in: inbox)
        XCTAssertEqual(waiting.folders.map(\.lastPathComponent), ["Bad.nbn"])
        XCTAssertTrue(waiting.failed.isEmpty)
        let failed = NotabilityInbox.run(bad, library: library, inbox: inbox)
        XCTAssertEqual(failed.text, "“Bad” was not imported. \(reason)")
        XCTAssertTrue(failed.isError)

        // Later scans leave it alone, and say nothing more: its failure was
        // shown when it failed.
        for _ in 0..<2 {
            waiting = NotabilityInbox.waiting(in: inbox)
            XCTAssertTrue(waiting.folders.isEmpty)
            XCTAssertTrue(waiting.failed.isEmpty)
        }
        // The next time the app runs it is mentioned once and still not tried.
        NotabilityInbox.startNewLaunch()
        waiting = NotabilityInbox.waiting(in: inbox)
        XCTAssertTrue(waiting.folders.isEmpty)
        XCTAssertEqual(waiting.failed.map(\.reason), [reason])
        XCTAssertEqual(waiting.failed.map(\.folder.lastPathComponent), ["Bad.nbn"])
        waiting = NotabilityInbox.waiting(in: inbox)
        XCTAssertTrue(waiting.folders.isEmpty)
        XCTAssertTrue(waiting.failed.isEmpty)

        // What is remembered is a hidden file, not a note waiting.
        XCTAssertTrue(NotabilityInboxState.fileName.hasPrefix("."))
        XCTAssertTrue(FileManager.default.fileExists(
            atPath: inbox.appendingPathComponent(NotabilityInboxState.fileName).path))
        XCTAssertEqual(NotabilityInbox.noteFolders(in: inbox).map(\.lastPathComponent), ["Bad.nbn"])

        // Its Session.plist replaced, the note is tried again.
        try SyntheticNotabilityNote(shapes: [], pictures: []).session()
            .write(to: bad.appendingPathComponent("Session.plist"))
        waiting = NotabilityInbox.waiting(in: inbox)
        XCTAssertEqual(waiting.folders.map(\.lastPathComponent), ["Bad.nbn"])
        XCTAssertTrue(waiting.failed.isEmpty)
        let imported = NotabilityInbox.run(bad, library: library, inbox: inbox)
        XCTAssertEqual(imported.text, "Imported Bad: 2 pages, 5 strokes")
        XCTAssertFalse(imported.isError)
        XCTAssertEqual(library.notes().map(\.title), ["Bad"])
        // Imported, nothing is remembered of it.
        XCTAssertEqual(NotabilityInboxState.load(inbox: inbox), NotabilityInboxState())
        waiting = NotabilityInbox.waiting(in: inbox)
        XCTAssertTrue(waiting.folders.isEmpty)
        XCTAssertTrue(waiting.failed.isEmpty)
    }

    func testADamagedStateFileIsReadAsNothingRemembered() throws {
        let library = try makeLibrary()
        let inbox = try makeInbox()
        let bad = try SyntheticNotabilityNote().write(named: "Bad", in: inbox, session: Data("broken".utf8))
        XCTAssertTrue(NotabilityInbox.run(bad, library: library, inbox: inbox).isError)
        XCTAssertTrue(NotabilityInbox.waiting(in: inbox).folders.isEmpty)

        let stateFile = inbox.appendingPathComponent(NotabilityInboxState.fileName)
        for damaged in [Data(), Data("{\"failed\": 7".utf8), Data("[1, 2]".utf8), Data([0xFF, 0x00, 0xFE])] {
            try damaged.write(to: stateFile)
            XCTAssertEqual(NotabilityInboxState.load(inbox: inbox), NotabilityInboxState())
            XCTAssertEqual(NotabilityInbox.waiting(in: inbox).folders.map(\.lastPathComponent), ["Bad.nbn"])
        }
        try FileManager.default.removeItem(at: stateFile)
        XCTAssertEqual(NotabilityInbox.waiting(in: inbox).folders.map(\.lastPathComponent), ["Bad.nbn"])
    }

    func testTheLibraryNeitherTriesNorMentionsAFailedNoteAtEveryScan() async throws {
        let library = try makeLibrary()
        let inbox = try makeInbox()
        try SyntheticNotabilityNote().write(named: "Bad", in: inbox, session: Data("broken".utf8))
        let model = await NotabilityImportModel(library: library, inbox: inbox)
        await model.scanInbox()
        try await settle(model) { $0.messages.count == 1 }
        let shown = await model.messages
        XCTAssertEqual(shown.map(\.isError), [true])
        if let message = shown.first { await model.dismiss(message) }

        // "Bad" is ahead of "Good" in the inbox: tried again, it would have
        // failed again before "Good" was imported.
        try SyntheticNotabilityNote(shapes: [], pictures: []).write(named: "Good", in: inbox)
        await model.scanInbox()
        try await settle(model) { $0.messages.contains { !$0.isError } }
        let later = await model.messages
        XCTAssertEqual(later.map(\.text), ["Imported Good: 2 pages, 5 strokes"])
        XCTAssertEqual(NotabilityInbox.noteFolders(in: inbox).map(\.lastPathComponent), ["Bad.nbn"])
    }

    func testANoteBeingImportedWhenBaseStoppedIsNotImportedAgain() async throws {
        let library = try makeLibrary()
        let inbox = try makeInbox()
        let folder = try SyntheticNotabilityNote(shapes: [], pictures: []).write(named: "Stuck", in: inbox)
        // What a launch that stopped in the middle of the import leaves: an
        // import begun and never finished.
        _ = NotabilityInbox.begin(folder, inbox: inbox)
        NotabilityInbox.startNewLaunch()

        let model = await NotabilityImportModel(library: library, inbox: inbox)
        await model.scanInbox()
        try await settle(model) { !$0.messages.isEmpty }
        let shown = await model.messages
        XCTAssertEqual(shown.map(\.text), [
            "“Stuck” was not imported. Base stopped while importing this note. "
                + "Pick it with Import from Notability to try again.",
        ])
        XCTAssertEqual(shown.map(\.isError), [true])
        XCTAssertTrue(library.notes().isEmpty)
        XCTAssertTrue(FileManager.default.fileExists(atPath: folder.appendingPathComponent("Session.plist").path))
        // Further scans do not try it either.
        let waiting = NotabilityInbox.waiting(in: inbox)
        XCTAssertTrue(waiting.folders.isEmpty)
        XCTAssertTrue(waiting.failed.isEmpty)

        // Picked by hand it is imported like any note of the inbox, and
        // nothing is remembered of it.
        await model.importPicked(folder)
        try await settle(model) { $0.messages.contains { !$0.isError } }
        let later = await model.messages
        XCTAssertEqual(later.map(\.text), ["Imported Stuck: 2 pages, 5 strokes"])
        XCTAssertEqual(library.notes().map(\.title), ["Stuck"])
        let imported = inbox.appendingPathComponent(NotabilityInbox.importedFolderName)
        XCTAssertTrue(FileManager.default.fileExists(atPath: imported.appendingPathComponent("Stuck.nbn/Session.plist").path))
        XCTAssertEqual(NotabilityInboxState.load(inbox: inbox), NotabilityInboxState())
    }

    // MARK: Page breaks

    func testAStrokeBelongsToThePageItsCurveIsOnWhateverItsHandles() throws {
        // One cubic from height 600 to height 600 whose first handle is at
        // 1300: the curve is lowest at 600 + 700 × 4/9 = 911.1, above the
        // page's lower edge at 927.62, while the handle is far below it.
        var synthetic = SyntheticNotabilityNote(shapes: [], pictures: [])
        synthetic.strokes = [SyntheticNotabilityStroke(
            points: [(100, 600), (150, 1300), (200, 600), (250, 600)].map { CGPoint(x: $0.0, y: $0.1) },
            factors: [1, 1])]
        let library = try makeLibrary()
        let result = try library.importNotability(folder: synthetic.write(in: makeTemporaryRoot(self)))
        let note = result.note
        XCTAssertEqual(result.strokes, 1)
        XCTAssertEqual(note.pages.count, 1)
        let strokes = try storedStrokes(note.pages[0], of: note, in: library)
        XCTAssertEqual(strokes.count, 1)
        let path = try XCTUnwrap(strokes.first).path
        XCTAssertEqual(Double(path.first?.location.y ?? 0), 600, accuracy: 1e-3)
        let lowest = stride(from: 0.0, through: Double(path.count - 1), by: 0.05)
            .map { Double(path.interpolatedLocation(at: CGFloat($0)).y) }.max() ?? 0
        XCTAssertEqual(lowest, 600 + 700 * 4.0 / 9, accuracy: 0.5)
        XCTAssertLessThan(lowest, SyntheticNotabilityNote.pageHeight)
    }

    func testAPictureAcrossTheLastPageBreakShowsOnBothPages() throws {
        // 200 × 300 points with its top edge at height 800 of a page 927.62
        // high: its lower part belongs to a second page nothing else is on.
        let synthetic = SyntheticNotabilityNote(
            strokes: [SyntheticNotabilityNote.standardStrokes[0]], shapes: [],
            pictures: [SyntheticNotabilityPicture(origin: "{100, 800}", size: "{200, 300}")])
        let library = try makeLibrary()
        let result = try library.importNotability(folder: synthetic.write(in: makeTemporaryRoot(self)))
        let note = result.note
        XCTAssertEqual(result.pictures, 1)
        guard note.pages.count == 2 else { return XCTFail("\(note.pages.count) pages") }
        XCTAssertEqual(note.pages.map(\.pictures.count), [1, 0])
        XCTAssertTrue(note.pages[1].isEmpty)
        XCTAssertEqual(result.summary, "Imported Lecture 1: 2 pages, 1 stroke, 1 picture")

        // The picture is red on its left half and green on its right.
        let left = Int((100 + SyntheticNotabilityNote.inset + 50) * 2)
        let right = Int((100 + SyntheticNotabilityNote.inset + 150) * 2)
        let first = try storedImage(note.pages[0], of: note, in: library)
        XCTAssertEqual(try pixelColor(of: first, x: left, y: 850 * 2), [255, 0, 0])
        XCTAssertEqual(try pixelColor(of: first, x: right, y: 850 * 2), [0, 255, 0])
        // The second page has an image though nothing is its own: the
        // picture's lower part at its top, and paper below and beside it.
        let second = try storedImage(note.pages[1], of: note, in: library)
        XCTAssertEqual([second.width, second.height], [first.width, first.height])
        XCTAssertEqual(try pixelColor(of: second, x: left, y: 50 * 2), [255, 0, 0])
        XCTAssertEqual(try pixelColor(of: second, x: right, y: 50 * 2), [0, 255, 0])
        XCTAssertEqual(try pixelColor(of: second, x: left, y: 316 * 2), [255, 255, 255])
        XCTAssertEqual(try pixelColor(of: second, x: left - 200, y: 50 * 2), [255, 255, 255])
    }

    // MARK: Fitting on several cores

    /// Strokes of one to four segments, in turn on the first three pages
    /// and each well inside its page.
    private func manyStrokes(_ count: Int) -> [SyntheticNotabilityStroke] {
        var seed: UInt64 = 0x9E37_79B9_7F4A_7C15
        func unit() -> Double {
            seed = seed &* 6_364_136_223_846_793_005 &+ 1_442_695_040_888_963_407
            return Double(seed >> 33) / Double(1 << 31)
        }
        return (0..<count).map { index in
            let segments = 1 + index % 4
            var x = 60 + unit() * 300
            var y = Double(index % 3) * SyntheticNotabilityNote.pageHeight + 250 + unit() * 400
            var points = [CGPoint(x: x, y: y)]
            for _ in 0..<(3 * segments) {
                x += unit() * 30 - 5
                y += unit() * 30 - 15
                points.append(CGPoint(x: x, y: y))
            }
            return SyntheticNotabilityStroke(
                points: points, factors: Array(repeating: 1, count: segments + 1), width: Float(1 + index % 3))
        }
    }

    func testStrokesFittedTogetherAreTheStrokesFittedOneByOne() throws {
        let count = 240
        let folder = try SyntheticNotabilityNote(strokes: manyStrokes(count), shapes: [], pictures: [])
            .write(in: makeTemporaryRoot(self))
        let document = try NotabilityReader.read(folder: folder, session: NotabilityReader.session(in: folder))
        XCTAssertEqual(document.strokes.count, count)
        let layout = NotabilityLayout(pageWidth: document.pageWidth, paper: document.paper)

        // Fitted together, each path is the one its stroke gets alone, at
        // the stroke's own place; a stroke without an offset gets none.
        let offsets: [CGVector?] = document.strokes.indices.map { $0 % 7 == 6 ? nil : layout.offset(toPage: $0 % 3) }
        let together = NotabilityInk.paths(of: document.strokes, offsets: offsets)
        XCTAssertEqual(together.count, count)
        for (index, stroke) in document.strokes.enumerated() {
            guard let offset = offsets[index] else {
                XCTAssertNil(together[index], "stroke \(index)")
                continue
            }
            let alone = NotabilityInk.path(of: stroke, offset: offset)
            let fitted = try XCTUnwrap(together[index], "stroke \(index)")
            XCTAssertEqual(fitted.controls, alone.controls, "stroke \(index)")
            XCTAssertEqual(fitted.positions, alone.positions, "stroke \(index)")
            XCTAssertEqual(fitted.anchorParameters, alone.anchorParameters, "stroke \(index)")
            XCTAssertEqual(fitted.error, alone.error, "stroke \(index)")
        }
        XCTAssertTrue(NotabilityInk.paths(of: [], offsets: []).isEmpty)

        // An import stores the strokes in the note's order, each the stroke
        // a conversion of it alone gives, control point for control point.
        let library = try makeLibrary()
        let result = try library.importNotability(folder: folder)
        let note = result.note
        XCTAssertEqual(result.strokes, count)
        XCTAssertEqual(note.pages.count, 3)
        for (pageIndex, page) in note.pages.enumerated() {
            let stored = try storedStrokes(page, of: note, in: library)
            let expected = document.strokes.enumerated().filter { $0.offset % 3 == pageIndex }.map(\.element)
            XCTAssertEqual(stored.count, expected.count)
            for (drawn, stroke) in zip(stored, expected) {
                let alone = try XCTUnwrap(
                    NotabilityInk.convert(stroke, offset: layout.offset(toPage: pageIndex), date: Date())).stroke
                XCTAssertEqual(drawn.path.count, alone.path.count)
                for (a, b) in zip(drawn.path, alone.path) {
                    XCTAssertEqual(a.location.x, b.location.x, accuracy: 1e-3)
                    XCTAssertEqual(a.location.y, b.location.y, accuracy: 1e-3)
                    XCTAssertEqual(a.size.width, b.size.width, accuracy: 1e-3)
                }
            }
        }
    }
}
