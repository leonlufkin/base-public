import PencilKit
import XCTest
@testable import BaseNotes

/// Holds callers until it is opened.
private final class Gate: @unchecked Sendable {
    private let lock = NSLock()
    private var opened = false
    private var waiters: [CheckedContinuation<Void, Never>] = []

    func wait() async {
        await withCheckedContinuation { continuation in
            lock.lock()
            if opened {
                lock.unlock()
                continuation.resume()
            } else {
                waiters.append(continuation)
                lock.unlock()
            }
        }
    }

    func open() {
        lock.lock()
        opened = true
        let waiting = waiters
        waiters = []
        lock.unlock()
        waiting.forEach { $0.resume() }
    }
}

private final class RenderLog: @unchecked Sendable {
    private let lock = NSLock()
    private var _pages: [Int] = []
    var pages: [Int] { lock.withLock { _pages } }
    func record(_ index: Int) { lock.withLock { _pages.append(index) } }
}

@MainActor
final class NoteEditorModelTests: XCTestCase {
    private var library: NotesLibrary!
    private var renders: RenderLog!
    private var commits: [Note] = []
    /// When set, whether this model had unsaved changes at each commit.
    private weak var observed: NoteEditorModel?
    private var unsavedAtCommit: [Bool] = []

    override func setUp() async throws {
        library = try NotesLibrary(root: makeTemporaryRoot(self), device: "ipad")
        renders = RenderLog()
        commits = []
        observed = nil
        unsavedAtCommit = []
    }

    /// Rendering and recognition stand-ins; the autosave timer fires only
    /// when `gate` is given and opened. `recognize` replaces the fixed
    /// `recognized` answer.
    private func makeModel(
        _ note: Note? = nil,
        gate: Gate? = nil,
        recognized: String = "",
        recognize: (@Sendable (Data) async throws -> String)? = nil
    ) throws -> NoteEditorModel {
        let services = NotePageServices(
            render: { [renders] page, drawing, _ in
                renders!.record(page.index)
                return Data("png \(page.paper.rawValue) \(drawing.strokes.count) \(drawing.bounds.maxX)".utf8)
            },
            recognize: recognize ?? { _ in recognized },
            autosaveDelay: {
                if let gate { await gate.wait() } else { try await Task.sleep(nanoseconds: 600_000_000_000) }
            }
        )
        return NoteEditorModel(
            note: try note ?? library.createNote(title: "Draft"), library: library, services: services,
            onCommit: { [unowned self] in
                commits.append($0)
                if let observed { unsavedAtCommit.append(observed.hasUnsavedChanges) }
            }
        )
    }

    /// One pen stroke, made at `created`.
    private func stroke(
        from start: CGPoint,
        to end: CGPoint,
        created: Date = Date(timeIntervalSince1970: 0)
    ) throws -> PKStroke {
        let drawn = try XCTUnwrap(makeDrawing(from: start, to: end).strokes.first)
        return PKStroke(ink: drawn.ink, path: PKStrokePath(controlPoints: Array(drawn.path), creationDate: created))
    }

    func testPagesAreAddedDeletedAndReordered() async throws {
        let model = try makeModel()
        let first = model.note.pages[0].id
        model.setPaper(.grid, pageID: first)
        let second = try XCTUnwrap(model.addPage())
        XCTAssertEqual(second.paper, .grid, "a new page continues the paper it follows")
        XCTAssertEqual(model.selectedPageID, second.id)
        let inserted = try XCTUnwrap(model.addPage(after: first))
        XCTAssertEqual(model.note.pages.map(\.id), [first, inserted.id, second.id])
        XCTAssertEqual(model.note.pages.map(\.index), [0, 1, 2])

        model.movePage(first, to: 2)
        XCTAssertEqual(model.note.pages.map(\.id), [inserted.id, second.id, first])
        model.movePage(first, to: -5)
        XCTAssertEqual(model.note.pages.map(\.id), [first, inserted.id, second.id])
        XCTAssertEqual(model.note.pages.map(\.index), [0, 1, 2])

        model.selectedPageID = second.id
        model.deletePage(second.id)
        XCTAssertEqual(model.selectedPageID, inserted.id, "the neighbour is selected")
        model.deletePage(first)
        XCTAssertEqual(model.note.pages.map(\.id), [inserted.id])
        XCTAssertEqual(model.note.pages[0].index, 0)

        model.deletePage(inserted.id)
        XCTAssertEqual(model.note.pages.count, 1, "a note always has a page to write on")
        XCTAssertNotEqual(model.note.pages[0].id, inserted.id)
        XCTAssertEqual(model.note.pages[0].paper, .grid)
        XCTAssertEqual(model.selectedPageID, model.note.pages[0].id)

        await model.flush()
        XCTAssertEqual(library.note(id: model.note.id)?.pages, model.note.pages)
    }

    func testPagesStopAtTheLimit() throws {
        let model = try makeModel()
        for _ in 1..<NoteLimits.maximumPages { XCTAssertNotNil(model.addPage()) }
        XCTAssertFalse(model.canAddPage)
        XCTAssertNil(model.addPage())
        XCTAssertEqual(model.note.pages.count, NoteLimits.maximumPages)
    }

    func testABurstOfEditsIsAutosavedAsOneRevision() async throws {
        let gate = Gate()
        let model = try makeModel(gate: gate)
        let id = model.note.id
        model.setTitle("Line one\nline two")
        for text in ["a", "ab", "abc"] { model.setText(text) }
        model.setDrawing(makeDrawing(), pageID: model.selectedPageID)
        model.setDrawing(makeDrawing(to: CGPoint(x: 500, y: 300)), pageID: model.selectedPageID)

        XCTAssertTrue(model.hasUnsavedChanges)
        XCTAssertEqual(library.note(id: id)?.revision, 1, "nothing is written while the timer runs")

        gate.open()
        for _ in 0..<2000 where model.hasUnsavedChanges { try await Task.sleep(nanoseconds: 1_000_000) }
        XCTAssertFalse(model.hasUnsavedChanges)
        XCTAssertEqual(commits.count, 1)
        let stored = try XCTUnwrap(library.note(id: id))
        XCTAssertEqual(stored.revision, 2)
        XCTAssertEqual(stored.title, "Line one line two", "titles hold no line breaks")
        XCTAssertEqual(stored.text, "abc")
        XCTAssertFalse(stored.pages[0].drawingSHA256.isEmpty)
        XCTAssertEqual(renders.pages, [0], "the page is rendered once, with its last ink")
    }

    func testInkIsStoredWithItsImageAndRecognizedText() async throws {
        let model = try makeModel(recognized: "buy milk")
        let drawing = makeDrawing()
        model.setDrawing(drawing, pageID: model.selectedPageID)

        let prepared = await model.prepareForHandoff()
        let id = try XCTUnwrap(prepared)
        let stored = try XCTUnwrap(library.note(id: id))
        XCTAssertEqual(id, model.note.id)
        let page = stored.pages[0]
        let data = try XCTUnwrap(library.blob(noteID: id, digest: page.drawingSHA256))
        XCTAssertEqual(try PKDrawing(data: data).strokes.count, 1)
        XCTAssertEqual(
            library.blob(noteID: id, digest: page.imageSHA256),
            Data("png ruled 1 \(drawing.bounds.maxX)".utf8)
        )
        XCTAssertEqual(page.recognizedText, "buy milk", "handoff waits for recognition")
        XCTAssertFalse(model.hasUnsavedChanges)
        XCTAssertEqual(stored, model.note)

        // A second editor opens the stored ink.
        let reopened = try makeModel(stored)
        XCTAssertEqual(reopened.drawing(for: page.id).strokes.count, 1)
    }

    func testOnlyPagesWhoseInkOrPaperChangedAreRendered() async throws {
        let model = try makeModel()
        let first = model.note.pages[0].id
        let second = try XCTUnwrap(model.addPage()).id
        let firstInk = makeDrawing()
        model.setDrawing(firstInk, pageID: first)
        model.setDrawing(makeDrawing(), pageID: second)
        await model.flush()
        XCTAssertEqual(renders.pages.sorted(), [0, 1])

        model.setText("typed")
        await model.flush()
        XCTAssertEqual(renders.pages.count, 2, "typing renders nothing")

        model.setDrawing(makeDrawing(to: CGPoint(x: 300, y: 500)), pageID: second)
        // The canvas reports a drawing it was merely given back.
        model.setDrawing(firstInk, pageID: first)
        await model.flush()
        XCTAssertEqual(renders.pages.count, 3)
        XCTAssertEqual(renders.pages.last, 1)

        let before = model.note.pages[0].imageSHA256
        model.setPaper(.dots, pageID: first)
        await model.flush()
        XCTAssertEqual(renders.pages.last, 0)
        XCTAssertNotEqual(library.note(id: model.note.id)?.pages[0].imageSHA256, before, "the image shows the paper")
        XCTAssertEqual(library.note(id: model.note.id)?.pages[0].paper, .dots)
    }

    func testErasingAPageClearsItsBlobsAndRecognizedText() async throws {
        let model = try makeModel(recognized: "old words")
        let page = model.selectedPageID
        model.setDrawing(makeDrawing(), pageID: page)
        _ = await model.prepareForHandoff()
        XCTAssertEqual(model.note.pages[0].recognizedText, "old words")

        model.setDrawing(PKDrawing(), pageID: page)
        await model.flush()
        let stored = try XCTUnwrap(library.note(id: model.note.id)).pages[0]
        XCTAssertEqual(stored.drawingSHA256, "")
        XCTAssertEqual(stored.imageSHA256, "")
        XCTAssertEqual(stored.recognizedText, "")
        XCTAssertTrue(stored.isEmpty)
    }

    func testAFailedSaveKeepsTheEditsAndALaterSaveStoresThem() async throws {
        let model = try makeModel(recognized: "kept")
        let id = model.note.id
        struct DiskFull: Error {}
        library.beforeNoteReplace = { _ in throw DiskFull() }
        model.setDrawing(makeDrawing(), pageID: model.selectedPageID)
        model.setText("important")

        await model.flush()
        XCTAssertNotNil(model.saveError)
        XCTAssertTrue(model.hasUnsavedChanges)
        XCTAssertEqual(library.note(id: id)?.revision, 1)
        XCTAssertEqual(model.note.text, "important")

        library.beforeNoteReplace = nil
        _ = await model.prepareForHandoff()
        XCTAssertNil(model.saveError)
        let stored = try XCTUnwrap(library.note(id: id))
        XCTAssertEqual(stored.text, "important")
        XCTAssertTrue(library.hasBlob(noteID: id, digest: stored.pages[0].drawingSHA256))
        XCTAssertEqual(stored.pages[0].recognizedText, "kept")
    }

    func testAnEditorWhoseNoteWasReplacedContinuesInAConflictCopy() async throws {
        let model = try makeModel()
        let original = model.note
        var theirs = original
        theirs.revision = 6
        theirs.device = "mac"
        theirs.text = "from the Mac"
        try library.install(remote: theirs, blobs: [:], host: "mini", replacing: library.note(id: theirs.id))

        let page = model.selectedPageID
        model.setDrawing(makeDrawing(), pageID: page)
        await model.flush()

        XCTAssertNotEqual(model.note.id, original.id)
        XCTAssertEqual(library.note(id: original.id), theirs)
        XCTAssertNotEqual(model.selectedPageID, page)
        XCTAssertEqual(model.drawing(for: model.selectedPageID).strokes.count, 1, "the ink follows into the copy")
        XCTAssertFalse(model.hasUnsavedChanges)

        // Further edits land in the copy as ordinary revisions.
        model.setText("still writing")
        await model.flush()
        XCTAssertEqual(library.note(id: model.note.id)?.text, "still writing")
        XCTAssertEqual(library.notes().count, 2)
    }

    func testANoteThatCouldNotBeSavedIsNotHandedOff() async throws {
        let model = try makeModel()
        let id = model.note.id
        let daemon = FakeDaemon()
        let engine = NotesSyncEngine(
            library: library, transport: daemon, host: "mini", retry: SleepRecorder().policy(maxAttempts: 1)
        )
        let flow = NoteHandoff(
            library: library,
            prepare: { await model.prepareForHandoff() },
            saveError: { model.saveError },
            connect: { _ in NoteHandoffConnection(engine: engine, transport: daemon) }
        )
        struct DiskFull: Error {}
        library.beforeNoteReplace = { _ in throw DiskFull() }
        model.setText("only on screen")

        let unsaved = await model.prepareForHandoff()
        XCTAssertNil(unsaved, "the library holds an older revision than the screen shows")
        await flow.send(instruction: "go", target: .session("chat-7"), host: "mini")
        guard case .failed(let message) = flow.state else { return XCTFail("\(flow.state)") }
        XCTAssertTrue(message.hasPrefix("The note could not be saved, so it was not sent."), message)
        XCTAssertTrue(message.hasSuffix(try XCTUnwrap(model.saveError)), message)
        XCTAssertEqual(daemon.log, [], "nothing reached the daemon")
        XCTAssertEqual(daemon.handoffRequests, [])

        library.beforeNoteReplace = nil
        await flow.send(instruction: "go", target: .session("chat-7"), host: "mini")
        guard case .sent = flow.state else { return XCTFail("\(flow.state)") }
        XCTAssertEqual(daemon.notes[id]?.text, "only on screen")
        XCTAssertEqual(daemon.handoffRequests.map(\.revision), [model.note.revision])
    }

    func testInkDrawnOnAPageWhoseInkCannotBeReadIsNotStored() async throws {
        // The page names a drawing blob that is not a drawing.
        let (inked, blobs) = try library.createNote(title: "Damaged").inked("a", recognized: "what was written")
        let stored = try library.commit(inked, blobs: blobs)
        let page = stored.pages[0]
        let model = try makeModel(stored)

        model.setDrawing(makeDrawing(), pageID: page.id)
        XCTAssertEqual(model.unreadableInkPages, [page.id])
        XCTAssertFalse(model.hasUnsavedChanges, "the stroke is not taken for the page's ink")
        XCTAssertTrue(model.drawing(for: page.id).strokes.isEmpty, "the page shows blank")
        model.setText("typed beside it")
        await model.flush()
        XCTAssertNil(model.saveError)
        let after = try XCTUnwrap(library.note(id: stored.id))
        XCTAssertEqual(after.text, "typed beside it")
        XCTAssertEqual(after.pages[0].drawingSHA256, page.drawingSHA256)
        XCTAssertEqual(after.pages[0].imageSHA256, page.imageSHA256)
        XCTAssertEqual(after.pages[0].recognizedText, "what was written")
        XCTAssertTrue(library.hasBlob(noteID: stored.id, digest: page.drawingSHA256))
        XCTAssertEqual(model.unreadableInkPages, [page.id])

        // A paper change needs the ink for the page image, and says so.
        model.setPaper(.grid, pageID: page.id)
        await model.flush()
        XCTAssertNotNil(model.saveError)
        XCTAssertTrue(model.hasUnsavedChanges)
        XCTAssertEqual(library.note(id: stored.id)?.pages[0].paper, page.paper)
    }

    func testAnImportedPageKeepsItsTextAndGainsWhatWasAddedInBase() async throws {
        // A note as the Notability import stores it: page ids derived from
        // the note's, strokes dated with its creation, Notability's text.
        let created = Date(timeIntervalSince1970: 1_700_000_000)
        let id = NoteID.make()
        let theirs = try stroke(from: CGPoint(x: 100, y: 200), to: CGPoint(x: 300, y: 200), created: created)
        let ours = try stroke(from: CGPoint(x: 100, y: 400), to: CGPoint(x: 300, y: 400))
        let more = try stroke(from: CGPoint(x: 100, y: 500), to: CGPoint(x: 300, y: 500))
        let ink = PKDrawing(strokes: [theirs]).dataRepresentation()
        let imported = NotePage(
            id: NoteID.derived(from: id, salt: "page|0"),
            drawingSHA256: NoteDigest.sha256(ink), recognizedText: "Notability words"
        )
        let plain = NotePage(drawingSHA256: NoteDigest.sha256(ink), recognizedText: "old words")
        let stored = try library.commit(
            Note(id: id, title: "Imported", created: created, pages: [imported, plain]),
            blobs: [imported.drawingSHA256: ink]
        )
        // Recognition answers with what it was shown.
        let model = try makeModel(stored, recognize: { "read " + String(decoding: $0, as: UTF8.self) })
        func text(_ page: NotePage) -> String? {
            library.note(id: id)?.pages.first { $0.id == page.id }?.recognizedText
        }

        model.setDrawing(PKDrawing(strokes: [theirs, ours]), pageID: imported.id)
        _ = await model.prepareForHandoff()
        let marker = "Notability words\n\n[Added in Base]\n"
        XCTAssertTrue(
            text(imported)?.hasPrefix(marker + "read png blank 1 ") == true,
            "only the added stroke is read, alone on blank paper: \(text(imported) ?? "nil")"
        )

        model.setDrawing(PKDrawing(strokes: [theirs, ours, more]), pageID: imported.id)
        _ = await model.prepareForHandoff()
        XCTAssertTrue(text(imported)?.hasPrefix(marker + "read png blank 2 ") == true, text(imported) ?? "nil")
        XCTAssertEqual(text(imported)?.components(separatedBy: "[Added in Base]").count, 2, "one section, replaced")

        model.setDrawing(PKDrawing(strokes: [theirs]), pageID: imported.id)
        _ = await model.prepareForHandoff()
        XCTAssertEqual(text(imported), "Notability words", "nothing added, nothing appended")

        // A page the import did not make is read whole, as before.
        model.setDrawing(PKDrawing(strokes: [theirs, ours]), pageID: plain.id)
        _ = await model.prepareForHandoff()
        XCTAssertTrue(text(plain)?.hasPrefix("read png ruled 2 ") == true, text(plain) ?? "nil")

        model.setDrawing(PKDrawing(), pageID: imported.id)
        await model.flush()
        XCTAssertEqual(text(imported), "", "erasing all ink still clears the text")
    }

    func testATemplateResizeIsRefusedOnlyWhenAStrokeWouldBeCut() throws {
        let legal = NoteTemplatePreset(paper: .ruled, color: .white, lineSpacing: 0, width: 612, height: 1008)
        // One stroke low on the page and one beside it on the desk: neither
        // lies in the strip a narrower sheet takes away, though the box
        // around both does.
        let low = try stroke(from: CGPoint(x: 100, y: 900), to: CGPoint(x: 200, y: 900))
        let beside = try stroke(from: CGPoint(x: 800, y: 100), to: CGPoint(x: 900, y: 100))
        let safe = try makeModel()
        safe.setDrawing(PKDrawing(strokes: [low, beside]), pageID: safe.selectedPageID)
        XCTAssertNil(safe.applyTemplate(legal, to: nil, resize: true))
        XCTAssertEqual(safe.note.pages[0].width, 612)
        XCTAssertEqual(safe.note.pages[0].height, 1008)

        let across = try stroke(from: CGPoint(x: 500, y: 300), to: CGPoint(x: 700, y: 300))
        let cut = try makeModel()
        cut.setDrawing(PKDrawing(strokes: [low, across]), pageID: cut.selectedPageID)
        XCTAssertNotNil(cut.applyTemplate(legal, to: nil, resize: true))
        XCTAssertEqual(cut.note.pages[0].width, 768, "nothing is applied")
        XCTAssertEqual(cut.note.pages[0].height, 1024)
    }

    func testAWholeNoteTemplateChangeIsStoredInBatches() async throws {
        let model = try makeModel()
        for _ in 1..<20 { XCTAssertNotNil(model.addPage()) }
        for page in model.note.pages { model.setDrawing(makeDrawing(), pageID: page.id) }
        await model.flush()
        XCTAssertFalse(model.hasUnsavedChanges)
        let ruled = model.note.pages.map(\.imageSHA256)
        let revision = model.note.revision
        let rendered = renders.pages.count
        commits = []
        observed = model

        let preset = NoteTemplatePreset(paper: .grid, color: .cream, lineSpacing: 0, width: 768, height: 1024)
        XCTAssertNil(model.applyTemplate(preset, to: nil, resize: false))
        await model.flush()

        XCTAssertNil(model.saveError)
        XCTAssertFalse(model.hasUnsavedChanges)
        XCTAssertEqual(commits.map(\.revision), [revision + 1, revision + 2, revision + 3], "eight pages a revision")
        XCTAssertEqual(unsavedAtCommit, [true, true, false], "unsaved until the last page is stored")
        XCTAssertEqual(Array(renders.pages.dropFirst(rendered)), Array(0..<20), "in page order, each page once")
        // The first revision already has every page's paper, and the image
        // of the pages rendered so far.
        let first = try XCTUnwrap(commits.first)
        XCTAssertTrue(first.pages.allSatisfy { $0.paper == .grid })
        XCTAssertTrue(zip(first.pages, ruled).prefix(8).allSatisfy { $0.imageSHA256 != $1 })
        XCTAssertEqual(first.pages.dropFirst(8).map(\.imageSHA256), Array(ruled.dropFirst(8)))
        let stored = try XCTUnwrap(library.note(id: model.note.id))
        XCTAssertEqual(stored, model.note)
        XCTAssertTrue(zip(stored.pages, ruled).allSatisfy { $0.imageSHA256 != $1 })
        XCTAssertTrue(stored.pages.allSatisfy { library.hasBlob(noteID: stored.id, digest: $0.imageSHA256) })

        // A change of the note alone is still one revision.
        model.setTitle("Renamed")
        await model.flush()
        XCTAssertEqual(library.note(id: model.note.id)?.title, "Renamed")
        XCTAssertEqual(commits.count, 4)
    }

    func testPagesWaitingForTheirBatchFollowIntoAConflictCopy() async throws {
        let model = try makeModel()
        for _ in 1..<10 { XCTAssertNotNil(model.addPage()) }
        await model.flush()
        let original = model.note
        var theirs = original
        theirs.revision += 5
        theirs.device = "mac"
        try library.install(remote: theirs, blobs: [:], host: "mini", replacing: library.note(id: theirs.id))

        for page in model.note.pages { model.setDrawing(makeDrawing(), pageID: page.id) }
        await model.flush()

        XCTAssertNil(model.saveError)
        XCTAssertFalse(model.hasUnsavedChanges)
        XCTAssertNotEqual(model.note.id, original.id)
        XCTAssertEqual(library.note(id: original.id), theirs)
        let copy = try XCTUnwrap(library.note(id: model.note.id))
        XCTAssertEqual(copy.pages.count, 10)
        for page in copy.pages {
            let data = try XCTUnwrap(library.blob(noteID: copy.id, digest: page.drawingSHA256), "page \(page.index + 1)")
            XCTAssertEqual(try PKDrawing(data: data).strokes.count, 1)
        }
    }

    func testARulingOnlyTemplateKeepsAPaperColourThisClientDoesNotKnow() async throws {
        // A newer client tinted the page with a colour this one shows as white.
        let created = try library.createNote(title: "Lavender")
        var json = try XCTUnwrap(JSONSerialization.jsonObject(with: NoteJSON.encode(created)) as? [String: Any])
        var pages = try XCTUnwrap(json["pages"] as? [[String: Any]])
        pages[0]["paper_color"] = "lavender"
        json["pages"] = pages
        let tinted = try NoteJSON.decode(Note.self, from: JSONSerialization.data(withJSONObject: json))
        let model = try makeModel(try library.commit(tinted))

        let preset = NoteTemplatePreset(paper: .grid, color: .white, lineSpacing: 24, width: 768, height: 1024)
        XCTAssertNil(model.applyTemplate(preset, to: nil, resize: false, setsColor: false))
        await model.flush()

        let stored = try XCTUnwrap(library.note(id: model.note.id))
        XCTAssertEqual(stored.pages[0].paper, .grid)
        XCTAssertEqual(stored.pages[0].lineSpacing, 24)
        let text = String(decoding: try NoteJSON.encode(stored), as: UTF8.self)
        XCTAssertTrue(text.contains("\"paper_color\":\"lavender\""), text)
    }
}

@MainActor
final class NotesLibraryModelTests: XCTestCase {
    func testListFollowsQuerySortAndOutsideChanges() async throws {
        let library = try NotesLibrary(root: makeTemporaryRoot(self), device: "ipad")
        let model = NotesLibraryModel(library: library)
        XCTAssertEqual(model.notes, [])
        let created = try XCTUnwrap(model.createNote())
        XCTAssertEqual(model.notes.map(\.id), [created.id])

        // A sync or an editor changes the library behind the model.
        var edit = created
        edit.title = "Zebra crossing"
        try library.commit(edit)
        let other = try library.createNote(title: "Aardvark")
        for _ in 0..<2000 where model.notes.count < 2 { try await Task.sleep(nanoseconds: 1_000_000) }
        XCTAssertEqual(Set(model.notes.map(\.title)), ["Zebra crossing", "Aardvark"])

        model.sort = .title
        XCTAssertEqual(model.notes.map(\.title), ["Aardvark", "Zebra crossing"])
        model.query = "zeb"
        XCTAssertEqual(model.notes.map(\.id), [created.id])
        model.query = ""
        model.delete(other.id)
        XCTAssertEqual(model.notes.map(\.id), [created.id])
        XCTAssertNotNil(library.tombstone(id: other.id))
    }
}

@MainActor
private final class FakeDictation: NoteDictationSource {
    var isDictationAvailable = true
    var onText: (@MainActor (String) -> Void)?
    var onFinish: (@MainActor (String?) -> Void)?
    var stops = 0

    func startDictation(
        onText: @escaping @MainActor (String) -> Void,
        onFinish: @escaping @MainActor (String?) -> Void
    ) {
        self.onText = onText
        self.onFinish = onFinish
    }

    func stopDictation() { stops += 1 }
}

@MainActor
final class NoteDictationModelTests: XCTestCase {
    func testDictatedPiecesStreamIntoTheTextUntilStopped() {
        let source = FakeDictation()
        let model = NoteDictationModel(source: source)
        var text = "Notes:"
        model.toggle { text = NoteDictationModel.appending($0, to: text) }
        XCTAssertTrue(model.isListening)
        source.onText?(" first sentence. ")
        source.onText?("Second one.")
        XCTAssertEqual(text, "Notes: first sentence. Second one.")

        model.toggle { _ in XCTFail("a second tap stops, it does not start again") }
        XCTAssertEqual(source.stops, 1)
        XCTAssertTrue(model.isListening, "listening ends when the source says so")
        source.onText?("Tail.")
        source.onFinish?(nil)
        XCTAssertFalse(model.isListening)
        XCTAssertEqual(text, "Notes: first sentence. Second one. Tail.")
    }

    func testErrorsAreShownAndCallbacksOfAnEndedSessionAreIgnored() {
        let source = FakeDictation()
        let model = NoteDictationModel(source: source)
        var first = ""
        model.toggle { first += $0 }
        let staleText = source.onText
        let staleFinish = source.onFinish
        source.onFinish?("microphone unavailable")
        XCTAssertEqual(model.error, "microphone unavailable")
        XCTAssertFalse(model.isListening)

        var second = ""
        model.toggle { second += $0 }
        XCTAssertNil(model.error)
        staleText?("late")
        staleFinish?("late error")
        XCTAssertEqual(first, "")
        XCTAssertTrue(model.isListening, "the new session is not ended by the old one")
        XCTAssertNil(model.error)

        source.onFinish?(nil)
        source.isDictationAvailable = false
        XCTAssertFalse(model.isAvailable)
        model.toggle { _ in }
        XCTAssertFalse(model.isListening)
        XCTAssertNotNil(model.error)
        XCTAssertFalse(NoteDictationModel(source: nil).isAvailable)
    }

    func testAppendingSeparatesWithOneSpace() {
        XCTAssertEqual(NoteDictationModel.appending("hello", to: ""), "hello")
        XCTAssertEqual(NoteDictationModel.appending(" world ", to: "hello"), "hello world")
        XCTAssertEqual(NoteDictationModel.appending("next", to: "line\n"), "line\nnext")
        XCTAssertEqual(NoteDictationModel.appending("   ", to: "same"), "same")
    }
}
