import PencilKit
import XCTest
@testable import BaseNotes

/// The client against a real Base daemon. Runs only when
/// `BASE_NOTES_E2E_URL` names a development daemon's origin: the test writes
/// a note, creates an agent session and deletes the note again.
@MainActor
final class DaemonRoundTripTests: XCTestCase {
    private func drawing(strokes: Int) -> PKDrawing {
        var drawing = PKDrawing()
        for index in 0..<strokes {
            let y = CGFloat(180 + index * 90)
            drawing.append(makeDrawing(from: CGPoint(x: 90, y: y), to: CGPoint(x: 520, y: y + 30), width: 6))
        }
        return drawing
    }

    func testNoteSyncHandoffAndDeletion() async throws {
        guard let origin = ProcessInfo.processInfo.environment["BASE_NOTES_E2E_URL"], !origin.isEmpty,
              let baseURL = URL(string: origin) else {
            throw XCTSkip("Set BASE_NOTES_E2E_URL to the origin of a development Base daemon.")
        }
        let suffix = String(NoteID.make().prefix(8))
        let library = try NotesLibrary(root: makeTemporaryRoot(self), device: "swift-e2e")
        let transport = HTTPNotesTransport(baseURL: baseURL)
        let engine = NotesSyncEngine(
            library: library, transport: transport, host: origin,
            retry: NotesRetryPolicy(maxAttempts: 2, baseDelay: 0.2, maxDelay: 1)
        )

        // First revision: typed text and one inked page, through the editor
        // so the page is rendered and recognized the way the app does it.
        let model = NoteEditorModel(note: try library.createNote(title: "Swift e2e \(suffix)"), library: library)
        let noteID = model.note.id
        addTeardownBlock {
            // Leave no note behind when an assertion fails midway.
            _ = try? await transport.deleteNote(id: noteID, deletedRevision: nil)
        }
        model.setText("# Round trip \(suffix)\n\nTyped on the client, with ünïcödé and a second line.\n")
        model.setDrawing(drawing(strokes: 3), pageID: model.selectedPageID)
        _ = await model.prepareForHandoff()
        XCTAssertNil(model.saveError)
        let first = try XCTUnwrap(library.note(id: noteID))
        let page = first.pages[0]
        let localDrawing = try XCTUnwrap(library.blob(noteID: noteID, digest: page.drawingSHA256))
        let localImage = try XCTUnwrap(library.blob(noteID: noteID, digest: page.imageSHA256))
        XCTAssertEqual(Array(localImage.prefix(4)), [0x89, 0x50, 0x4E, 0x47])
        let rendered = try XCTUnwrap(NotePageRenderer.decode(png: localImage))
        XCTAssertEqual(rendered.width, Int(page.width * NotePageRenderer.pageScale))
        XCTAssertEqual(rendered.height, Int(page.height * NotePageRenderer.pageScale))

        try await pushAndVerify(noteID, engine: engine, library: library, transport: transport)
        let remoteDrawing = try await transport.getBlob(noteID: noteID, sha256: page.drawingSHA256)
        XCTAssertEqual(remoteDrawing, localDrawing)
        XCTAssertEqual(try PKDrawing(data: try XCTUnwrap(remoteDrawing)).strokes.count, 3)
        let listed = try await transport.listNotes()
        let summary = try XCTUnwrap(listed.first { $0.id == noteID })
        XCTAssertEqual(summary.revision, first.revision)
        XCTAssertEqual(summary.pageCount, 1)
        XCTAssertEqual(summary.coverImageSHA256, page.imageSHA256)
        XCTAssertEqual(summary.title, first.title)

        // Second revision: more text and more ink.
        model.setText(model.note.text + "\nSecond revision.\n")
        model.setDrawing(drawing(strokes: 4), pageID: model.selectedPageID)
        _ = await model.prepareForHandoff()
        let second = try XCTUnwrap(library.note(id: noteID))
        XCTAssertGreaterThan(second.revision, first.revision)
        XCTAssertNotEqual(second.pages[0].drawingSHA256, page.drawingSHA256)
        try await pushAndVerify(noteID, engine: engine, library: library, transport: transport)

        // Hand the note to a session the daemon creates for it.
        let flow = NoteHandoff(
            library: library,
            prepare: { await model.prepareForHandoff() },
            connect: { _ in NoteHandoffConnection(engine: engine, transport: transport) }
        )
        let sessionName = "notes-swift-e2e-\(suffix)"
        await flow.send(
            instruction: "Reply with the single word received and do nothing else.",
            target: .create(HandoffNewSession(name: sessionName, agent: .omp, dir: "/tmp/base04-e2e", model: "")),
            host: origin
        )
        guard case .sent(let record) = flow.state else {
            return XCTFail("handoff did not reach the session: \(flow.state)")
        }
        let current = try XCTUnwrap(library.note(id: noteID))
        XCTAssertEqual(record.handoff.state, .sent)
        XCTAssertFalse(record.handoff.session.isEmpty, "the daemon names the chat the note went to")
        XCTAssertEqual(record.handoff.noteID, noteID)
        XCTAssertEqual(record.handoff.revision, current.revision)
        XCTAssertFalse(record.handoff.bundle.isEmpty)
        XCTAssertEqual(record.handoff.error, "")

        let history = try await transport.handoffs(noteID: noteID)
        XCTAssertEqual(history.map(\.id), [record.handoff.id])
        XCTAssertEqual(history.first, record.handoff, "the list returns the handoff as the POST did")
        let fresh = NoteHandoff(
            library: library, prepare: { noteID },
            connect: { _ in NoteHandoffConnection(engine: engine, transport: transport) }
        )
        await fresh.loadHistory(noteID: noteID, hosts: [origin])
        XCTAssertEqual(fresh.history.map(\.handoff.session), [record.handoff.session])
        XCTAssertNil(fresh.historyError)
        let afterHandoff = try await transport.listNotes()
        XCTAssertEqual(afterHandoff.first { $0.id == noteID }?.lastHandoff?.id, record.handoff.id)

        // Delete: the daemon forgets the note and refuses the stale revision.
        try library.delete(id: noteID)
        await engine.sync()
        XCTAssertEqual(library.tombstone(id: noteID)?.pendingHosts, [], "the deletion reached the daemon")
        let gone = try await transport.getNote(id: noteID)
        XCTAssertNil(gone)
        let remaining = try await transport.listNotes()
        XCTAssertFalse(remaining.contains { $0.id == noteID })
        let stale = try await transport.putNote(current, baseRevision: nil)
        XCTAssertEqual(stale, .deleted, "a device holding the old revision cannot resurrect the note")
        let stillGone = try await transport.getNote(id: noteID)
        XCTAssertNil(stillGone)
    }

    /// Syncs, then checks the daemon holds exactly what the library holds:
    /// the note and both blobs of its first page.
    private func pushAndVerify(
        _ noteID: String,
        engine: NotesSyncEngine,
        library: NotesLibrary,
        transport: HTTPNotesTransport
    ) async throws {
        await engine.sync()
        XCTAssertNil(engine.lastError)
        XCTAssertEqual(engine.states[noteID], .synced)
        let local = try XCTUnwrap(library.note(id: noteID))
        let remote = try await transport.getNote(id: noteID)
        XCTAssertEqual(remote, local)
        for digest in local.blobDigests {
            let stored = try await transport.getBlob(noteID: noteID, sha256: digest)
            XCTAssertEqual(stored, library.blob(noteID: noteID, digest: digest), "blob \(digest.prefix(12))")
        }
        XCTAssertEqual(local.blobDigests.count, 2)
    }
}
