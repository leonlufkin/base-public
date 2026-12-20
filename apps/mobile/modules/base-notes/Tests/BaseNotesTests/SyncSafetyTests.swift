import XCTest
@testable import BaseNotes

/// What a sync must never do: overwrite or delete an edit it did not know
/// about, or keep two copies of what is one note.
@MainActor
final class NotesSyncSafetyTests: XCTestCase {
    private var library: NotesLibrary!
    private var daemon: FakeDaemon!
    private var sleeps: SleepRecorder!
    private var engine: NotesSyncEngine!

    override func setUp() async throws {
        library = try NotesLibrary(root: makeTemporaryRoot(self), device: "ipad")
        daemon = FakeDaemon()
        sleeps = SleepRecorder()
        engine = NotesSyncEngine(library: library, transport: daemon, host: "mini", retry: sleeps.policy())
    }

    private func inkedNote(_ title: String, seed: String) throws -> Note {
        let (inked, blobs) = try library.createNote(title: title).inked(seed)
        return try library.commit(inked, blobs: blobs)
    }

    /// Runs a pass and commits `edit` at the moment the daemon is answering
    /// the pass's next `operation`.
    private func syncCommitting(_ edit: Note, during operation: String) async throws -> Note {
        let gate = daemon.hold(operation)
        async let pass: Void = engine.sync()
        await gate.arrival()
        // The gate opens whatever the commit does, so a failure cannot hang.
        let committed = Result { try library.commit(edit) }
        gate.open()
        await pass
        return try committed.get()
    }

    /// Lets the engine take in the library's notifications.
    private func until(_ condition: () -> Bool) async {
        for _ in 0..<1000 where !condition() { await Task.yield() }
    }

    // MARK: The same Notability note on two devices

    private func secondDevice() throws -> (library: NotesLibrary, engine: NotesSyncEngine) {
        let other = try NotesLibrary(root: makeTemporaryRoot(self), device: "mac")
        return (other, NotesSyncEngine(library: other, transport: daemon, host: "mini", retry: sleeps.policy()))
    }

    func testANotabilityNoteImportedOnTwoDevicesStaysOneNote() async throws {
        let folder = try SyntheticNotabilityNote().write(in: makeTemporaryRoot(self))
        let mac = try secondDevice()
        let theirs = try mac.library.importNotability(folder: folder).note
        await mac.engine.sync()
        XCTAssertEqual(daemon.notes[theirs.id], theirs)

        let mine = try library.importNotability(folder: folder).note
        XCTAssertEqual(mine.id, theirs.id)
        XCTAssertNotEqual(mine, theirs, "the two imports differ at least in the device that made them")
        await engine.sync()

        XCTAssertEqual(library.notes(), [theirs], "the daemon's import took the place of this one, with no copy")
        XCTAssertEqual(engine.states[theirs.id], .synced)
        for digest in theirs.blobDigests {
            XCTAssertEqual(
                library.blob(noteID: theirs.id, digest: digest), mac.library.blob(noteID: theirs.id, digest: digest)
            )
        }
        XCTAssertEqual(daemon.notes, [theirs.id: theirs])
        await mac.engine.sync()
        XCTAssertEqual(mac.library.notes(), [theirs])
    }

    func testAnImportAnotherDeviceEditedSinceIsTakenAsEdited() async throws {
        let folder = try SyntheticNotabilityNote().write(in: makeTemporaryRoot(self))
        let mac = try secondDevice()
        var edit = try mac.library.importNotability(folder: folder).note
        edit.text = "worked on at the Mac"
        let theirs = try mac.library.commit(edit)
        await mac.engine.sync()

        _ = try library.importNotability(folder: folder)
        await engine.sync()
        XCTAssertEqual(library.notes(), [theirs])
        XCTAssertEqual(daemon.notes, [theirs.id: theirs])
    }

    func testAnImportEditedHereStillGetsItsConflictCopy() async throws {
        let folder = try SyntheticNotabilityNote().write(in: makeTemporaryRoot(self))
        let mac = try secondDevice()
        let theirs = try mac.library.importNotability(folder: folder).note
        await mac.engine.sync()

        var edit = try library.importNotability(folder: folder).note
        edit.text = "a margin note typed here"
        let mine = try library.commit(edit)
        await engine.sync()

        XCTAssertEqual(library.note(id: theirs.id), theirs)
        let copies = library.notes().filter { $0.id != theirs.id }
        XCTAssertEqual(copies.map(\.text), ["a margin note typed here"])
        let copy = try XCTUnwrap(copies.first)
        XCTAssertEqual(copy.title, "\(mine.displayTitle) (conflict copy)")
        XCTAssertEqual(daemon.notes[copy.id], copy)
    }

    // MARK: Two devices editing one note

    func testAPushStatesTheRevisionTheDaemonLastAcknowledged() async throws {
        let note = try inkedNote("Plan", seed: "a")
        await engine.sync()
        var edit = note
        edit.text = "typed later"
        try library.commit(edit)
        await engine.sync()
        XCTAssertEqual(daemon.putBaseRevisions, [0, note.revision])
    }

    func testAHandoffDoesNotOverwriteAnEditFromAnotherDeviceWithAHigherRevision() async throws {
        let base = try inkedNote("Shared", seed: "base")
        await engine.sync()
        var theirs = base
        theirs.revision = 3
        theirs.device = "mac"
        theirs.text = "the Mac's paragraph"
        daemon.seed(theirs)
        // Three local commits: revision 5 is above the daemon's 3.
        var mine = base
        for word in ["one", "two", "three"] {
            mine.text = word
            mine = try library.commit(mine)
        }

        do {
            _ = try await engine.ensureSynced(noteID: base.id)
            XCTFail("expected the conflict to be reported")
        } catch {
            XCTAssertEqual(error as? NotesSyncError, .replacedByRemote(copyTitle: "Shared (conflict copy)"))
        }
        XCTAssertEqual(daemon.putBaseRevisions, [0, base.revision])
        XCTAssertEqual(daemon.notes[base.id], theirs, "the other device's edit is still on the daemon")
        XCTAssertEqual(library.note(id: base.id), theirs)
        XCTAssertEqual(library.notes().first { $0.id != base.id }?.text, "three")
    }

    // MARK: A deletion against a newer edit

    func testADeletionThatLostToANewerEditBringsTheNoteBack() async throws {
        let note = try inkedNote("Kept after all", seed: "a")
        await engine.sync()
        var theirs = note
        theirs.revision = note.revision + 1
        theirs.device = "mac"
        theirs.text = "edited on the Mac while this device was offline"
        daemon.seed(theirs)

        try library.delete(id: note.id)
        XCTAssertEqual(library.tombstone(id: note.id)?.deletedRevisions, ["mini": note.revision])
        await engine.sync()

        XCTAssertEqual(daemon.deletedRevisions, [note.revision])
        XCTAssertEqual(daemon.notes[note.id], theirs, "the newer edit is still on the daemon")
        XCTAssertEqual(library.note(id: note.id), theirs)
        XCTAssertNil(library.tombstone(id: note.id))
        XCTAssertEqual(engine.states[note.id], .synced)
        XCTAssertEqual(library.blob(noteID: note.id, digest: theirs.pages[0].drawingSHA256), Data("drawing-a".utf8))
        // No tombstone is left on disk to delete the note at the next launch.
        let reopened = try NotesLibrary(root: library.root, device: "ipad")
        XCTAssertEqual(reopened.note(id: note.id), theirs)
    }

    func testATombstoneWithoutARecordedRevisionDeletesAsItAlwaysDid() async throws {
        let root = makeTemporaryRoot(self)
        let id = NoteID.make()
        let directory = root.appendingPathComponent("tombstones", isDirectory: true)
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
        try Data(#"{"deleted":"2026-11-20T09:18:25.000Z","id":"\#(id)","pending_hosts":["mini"]}"#.utf8)
            .write(to: directory.appendingPathComponent("\(id).json"))
        let old = try NotesLibrary(root: root, device: "ipad")
        XCTAssertEqual(old.tombstone(id: id)?.pendingHosts, ["mini"])
        XCTAssertEqual(old.tombstone(id: id)?.deletedRevisions, [:])
        daemon.seed(Note(id: id, title: "Still there", revision: 9, device: "mac"))

        let oldEngine = NotesSyncEngine(library: old, transport: daemon, host: "mini", retry: sleeps.policy())
        await oldEngine.sync()
        XCTAssertEqual(daemon.deletedRevisions, [nil])
        XCTAssertNil(daemon.notes[id])
        XCTAssertEqual(old.tombstone(id: id)?.pendingHosts, [])
    }

    // MARK: Edits saved while a request is in flight

    func testAnEditSavedWhileANewerRevisionIsFetchedSurvives() async throws {
        let base = try inkedNote("Shared", seed: "base")
        await engine.sync()
        var theirs = base
        theirs.revision = 3
        theirs.device = "mac"
        theirs.text = "written on the Mac"
        daemon.seed(theirs)

        var edit = base
        edit.text = "written here meanwhile"
        let mine = try await syncCommitting(edit, during: "get")
        XCTAssertEqual(library.note(id: base.id), mine, "the pull left the newer local edit alone")
        XCTAssertEqual(engine.states[base.id], .pending)

        await engine.sync()
        XCTAssertEqual(library.note(id: base.id), theirs)
        XCTAssertEqual(
            Set(library.notes().map(\.text)), ["written on the Mac", "written here meanwhile"],
            "the next pass settles it as any conflict: both versions exist"
        )
    }

    func testAnEditSavedWhileNewPageDataDownloadsSurvives() async throws {
        let base = try inkedNote("Shared", seed: "base")
        await engine.sync()
        let inked = base.inked("theirs")
        var theirs = inked.note
        theirs.revision = 3
        theirs.device = "mac"
        daemon.seed(theirs, blobs: inked.blobs)

        var edit = base
        edit.text = "written here meanwhile"
        let mine = try await syncCommitting(edit, during: "getBlob")
        XCTAssertEqual(library.note(id: base.id), mine)

        await engine.sync()
        XCTAssertEqual(library.note(id: base.id), theirs)
        XCTAssertEqual(library.blob(noteID: base.id, digest: theirs.pages[0].drawingSHA256), Data("drawing-theirs".utf8))
        let copy = try XCTUnwrap(library.notes().first { $0.id != base.id })
        XCTAssertEqual(copy.text, "written here meanwhile")
        XCTAssertEqual(library.blob(noteID: copy.id, digest: copy.pages[0].drawingSHA256), Data("drawing-base".utf8))
    }

    func testAnEditSavedEarlierInThePassIsNotReplacedByThePull() async throws {
        let shared = try inkedNote("Shared", seed: "base")
        await engine.sync()
        var theirs = shared
        theirs.revision = 5
        theirs.device = "mac"
        theirs.text = "written on the Mac"
        daemon.seed(theirs)
        // Another note's upload is what the pass is busy with.
        _ = try inkedNote("Other", seed: "other")

        var edit = shared
        edit.text = "written here meanwhile"
        let mine = try await syncCommitting(edit, during: "put")
        XCTAssertEqual(library.note(id: shared.id), mine)

        await engine.sync()
        XCTAssertEqual(library.note(id: shared.id), theirs)
        XCTAssertEqual(
            library.notes().first { $0.title == "Shared (conflict copy)" }?.text, "written here meanwhile"
        )
    }

    func testAnEditSavedWhileTheDaemonReportsTheDeletionIsNotDeletedWithIt() async throws {
        let note = try inkedNote("Deleted elsewhere", seed: "a")
        await engine.sync()
        daemon.remoteDelete(note.id, at: .distantFuture)

        var edit = note
        edit.text = "written before the answer came"
        let mine = try await syncCommitting(edit, during: "put")
        XCTAssertEqual(library.note(id: note.id), mine, "the 410 was for the revision before this edit")
        XCTAssertNil(library.tombstone(id: note.id))

        // Offered again, the edit is an unsynced one and survives the deletion.
        await engine.sync()
        XCTAssertNil(library.note(id: note.id))
        let recovered = try XCTUnwrap(library.notes().first)
        XCTAssertEqual(library.notes().count, 1)
        XCTAssertEqual(recovered.title, "Deleted elsewhere (recovered)")
        XCTAssertEqual(recovered.text, "written before the answer came")
    }

    // MARK: Notes with numbers no client writes

    func testADaemonNoteWithAnImpossibleRevisionIsReportedAndNeverStored() async throws {
        let absent = Note(title: "Not on this device", revision: 1 << 60, device: "mac")
        daemon.seed(absent)
        let mine = try inkedNote("Mine", seed: "a")
        var theirs = mine
        theirs.revision = 1 << 60
        theirs.device = "mac"
        daemon.seed(theirs)

        await engine.sync()
        XCTAssertNil(library.note(id: absent.id))
        XCTAssertEqual(library.notes(), [mine], "the local note stays, and no copy is made for a note that was refused")
        XCTAssertEqual(
            engine.states[mine.id], .failed(NotesSyncEngine.message(NotesLibraryError.invalidRevision(1 << 60)))
        )
    }

    func testPagesTheDaemonHoldsOutOfOrderAreInstalledInIndexOrder() async throws {
        var remote = Note(title: "Shuffled", device: "mac", pages: [NotePage(), NotePage(), NotePage()])
        let ids = remote.pages.map(\.id)
        remote.pages[0].index = 5
        remote.pages[1].index = 2
        remote.pages[2].index = .max
        daemon.seed(remote)

        await engine.sync()
        let stored = try XCTUnwrap(library.note(id: remote.id))
        XCTAssertEqual(stored.pages.map(\.id), [ids[1], ids[0], ids[2]])
        XCTAssertEqual(stored.pages.map(\.index), [0, 1, 2])
        XCTAssertEqual(engine.states[remote.id], .synced)
    }

    // MARK: States

    func testStatesFollowTheLibraryNoteByNote() async throws {
        let kept = try inkedNote("Kept", seed: "a")
        let doomed = try inkedNote("Doomed", seed: "b")
        await engine.sync()
        XCTAssertEqual(engine.states, [kept.id: .synced, doomed.id: .synced])

        var edit = kept
        edit.text = "more"
        try library.commit(edit)
        try library.delete(id: doomed.id)
        let added = try library.createNote(title: "New")
        let expected: [String: NoteSyncState] = [kept.id: .pending, added.id: .pending]
        await until { engine.states == expected }
        XCTAssertEqual(engine.states, expected)
    }

    func testEveryNoteHasItsOwnStateAfterAPassThatFailsForOne() async throws {
        let notes = try ["a", "b", "c"].map { try inkedNote("Note \($0)", seed: $0) }
        daemon.fail("put", with: [NotesTransportError.http(status: 400, message: "title too long")])

        await engine.sync()
        let states = notes.map { engine.states[$0.id] }
        XCTAssertEqual(states.filter { $0 == NoteSyncState.failed("title too long") }.count, 1)
        XCTAssertEqual(states.filter { $0 == NoteSyncState.synced }.count, 2)
        XCTAssertEqual(engine.states.count, 3)
    }
}
