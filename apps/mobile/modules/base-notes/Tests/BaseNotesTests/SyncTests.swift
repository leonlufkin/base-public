import XCTest
@testable import BaseNotes

@MainActor
final class NotesSyncEngineTests: XCTestCase {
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

    func testPushSendsTheNoteThenOnlyTheBlobsTheDaemonLacks() async throws {
        let note = try inkedNote("Plan", seed: "a")
        XCTAssertEqual(engine.state(for: note.id), .pending)

        await engine.sync()
        XCTAssertEqual(daemon.notes[note.id], note)
        XCTAssertEqual(daemon.blobs(note.id), [
            note.pages[0].drawingSHA256: Data("drawing-a".utf8),
            note.pages[0].imageSHA256: Data("image-a".utf8),
        ])
        XCTAssertEqual(engine.states[note.id], .synced)
        let firstPut = try XCTUnwrap(daemon.log.firstIndex { $0.hasPrefix("put ") })
        let firstBlob = try XCTUnwrap(daemon.log.firstIndex { $0.hasPrefix("putBlob ") })
        XCTAssertLessThan(firstPut, firstBlob, "the daemon refuses blobs of a note it has not seen")

        // A text edit references the same ink: nothing is uploaded again.
        var edit = note
        edit.text = "typed later"
        let edited = try library.commit(edit)
        engine.refreshStates()
        XCTAssertEqual(engine.states[note.id], .pending)
        await engine.sync()
        XCTAssertEqual(daemon.notes[note.id], edited)
        XCTAssertEqual(daemon.calls("putBlob").count, 2)
        XCTAssertEqual(engine.states[note.id], .synced)

        // A synced library makes no writes at all.
        let writes = daemon.calls("put ").count
        await engine.sync()
        XCTAssertEqual(daemon.calls("put ").count, writes)
    }

    func testOnlyMissingBlobsAreUploaded() async throws {
        let note = try inkedNote("Half there", seed: "a")
        await engine.sync()
        daemon.dropBlob(note.id, note.pages[0].imageSHA256)
        var edit = note
        edit.text = "more"
        try library.commit(edit)

        await engine.sync()
        XCTAssertEqual(
            daemon.calls("putBlob").suffix(1),
            ["putBlob \(note.id) \(note.pages[0].imageSHA256)"]
        )
        XCTAssertEqual(daemon.calls("putBlob").count, 3)
        XCTAssertEqual(daemon.blobs(note.id).count, 2)
    }

    func testPullInstallsNotesTheDeviceLacksAndNewerRevisions() async throws {
        let (remote, blobs) = Note(title: "From the Mac", revision: 4, device: "mac").inked("remote")
        daemon.seed(remote, blobs: blobs)

        await engine.sync()
        XCTAssertEqual(library.note(id: remote.id), remote)
        XCTAssertEqual(library.blob(noteID: remote.id, digest: remote.pages[0].drawingSHA256), Data("drawing-remote".utf8))
        XCTAssertEqual(library.blob(noteID: remote.id, digest: remote.pages[0].imageSHA256), Data("image-remote".utf8))
        XCTAssertEqual(engine.states[remote.id], .synced)
        XCTAssertEqual(daemon.calls("put "), [], "a pulled note is not pushed back")

        var newer = remote
        newer.revision = 5
        newer.text = "edited on the Mac"
        daemon.seed(newer)
        await engine.sync()
        XCTAssertEqual(library.note(id: remote.id), newer)
        XCTAssertEqual(daemon.calls("getBlob").count, 2, "blobs already on the device are not downloaded again")
    }

    func testANoteWhoseBlobsTheDaemonLacksIsNotInstalledHalf() async throws {
        let (remote, blobs) = Note(title: "Incomplete", device: "mac").inked("remote")
        daemon.seed(remote, blobs: blobs)
        daemon.dropBlob(remote.id, remote.pages[0].drawingSHA256)

        await engine.sync()
        XCTAssertNil(library.note(id: remote.id))

        daemon.seed(remote, blobs: blobs)
        await engine.sync()
        XCTAssertEqual(library.note(id: remote.id), remote)
    }

    func testConflictKeepsTheDaemonVersionAndTheLocalInkAsACopy() async throws {
        let base = try inkedNote("Shared", seed: "base")
        await engine.sync()

        // Another device moves the daemon to revision 3 with its own ink.
        var theirs = base.inked("theirs").note
        theirs.revision = 3
        theirs.device = "mac"
        theirs.text = "written on the Mac"
        daemon.seed(theirs, blobs: base.inked("theirs").blobs)
        // This device edits the same note offline, to revision 3 as well.
        let (mineEdit, mineBlobs) = base.inked("mine")
        let mine = try library.commit(mineEdit, blobs: mineBlobs)
        XCTAssertEqual(mine.revision, 3)

        await engine.sync()

        XCTAssertEqual(library.note(id: base.id), theirs)
        XCTAssertEqual(library.blob(noteID: base.id, digest: theirs.pages[0].drawingSHA256), Data("drawing-theirs".utf8))
        let copies = library.notes().filter { $0.id != base.id }
        XCTAssertEqual(copies.count, 1)
        let copy = try XCTUnwrap(copies.first)
        XCTAssertEqual(copy.title, "Shared (conflict copy)")
        XCTAssertEqual(copy.pages[0].drawingSHA256, mine.pages[0].drawingSHA256)
        XCTAssertEqual(library.blob(noteID: copy.id, digest: copy.pages[0].drawingSHA256), Data("drawing-mine".utf8))
        // Both versions end up on the daemon, complete.
        XCTAssertEqual(daemon.notes[base.id], theirs)
        XCTAssertEqual(daemon.notes[copy.id], copy)
        XCTAssertEqual(daemon.blobs(copy.id)[copy.pages[0].imageSHA256], Data("image-mine".utf8))
        XCTAssertEqual(engine.states[base.id], .synced)
        XCTAssertEqual(engine.states[copy.id], .synced)

        await engine.sync()
        XCTAssertEqual(library.notes().count, 2, "a settled conflict creates no further copies")
    }

    func testADivergedNoteIsNotOverwrittenWhenTheLocalRevisionIsHigher() async throws {
        let base = try inkedNote("Shared", seed: "base")
        await engine.sync()
        var theirs = base
        theirs.revision = 3
        theirs.device = "mac"
        theirs.text = "the Mac's paragraph"
        daemon.seed(theirs)
        // Three local commits: revision 5 would pass the daemon's check.
        var mine = base
        for word in ["one", "two", "three"] {
            mine.text = word
            mine = try library.commit(mine)
        }
        XCTAssertEqual(mine.revision, 5)

        await engine.sync()
        XCTAssertEqual(daemon.notes[base.id], theirs, "the other device's edit is still on the daemon")
        XCTAssertEqual(library.note(id: base.id), theirs)
        XCTAssertEqual(library.notes().first { $0.id != base.id }?.text, "three")
    }

    func testEnsureSyncedReportsAConflictFoundByThePutItself() async throws {
        let base = try inkedNote("Shared", seed: "base")
        await engine.sync()
        var theirs = base
        theirs.revision = 7
        theirs.device = "mac"
        daemon.seed(theirs)
        var mine = base
        mine.text = "mine"
        mine = try library.commit(mine)

        do {
            _ = try await engine.ensureSynced(noteID: base.id)
            XCTFail("expected the conflict to be reported")
        } catch {
            XCTAssertEqual(error as? NotesSyncError, .replacedByRemote(copyTitle: "Shared (conflict copy)"))
        }
        XCTAssertEqual(library.note(id: base.id), theirs)
        XCTAssertEqual(library.notes().first { $0.id != base.id }?.text, "mine")
    }

    func testOfflineMarksNotesFailedAndALaterSyncDeliversThem() async throws {
        let note = try inkedNote("Written on a plane", seed: "a")
        daemon.offline = true

        await engine.sync()
        guard case .failed(let message) = engine.states[note.id] else {
            return XCTFail("expected failed, got \(String(describing: engine.states[note.id]))")
        }
        XCTAssertFalse(message.isEmpty)
        XCTAssertEqual(engine.lastError, message)
        XCTAssertEqual(sleeps.delays, [1, 2], "three attempts with a doubling wait between them")
        XCTAssertEqual(library.note(id: note.id), note, "nothing is lost while offline")

        daemon.offline = false
        await engine.sync()
        XCTAssertEqual(engine.states[note.id], .synced)
        XCTAssertNil(engine.lastError)
        XCTAssertEqual(daemon.notes[note.id], note)
        XCTAssertEqual(daemon.blobs(note.id).count, 2)
    }

    func testTransientFailuresAreRetriedWithBackoffAndOthersAreNot() async throws {
        let note = try inkedNote("Flaky", seed: "a")
        daemon.fail("put", with: [
            NotesTransportError.http(status: 503, message: "busy"), URLError(.timedOut),
        ])
        await engine.sync()
        XCTAssertEqual(engine.states[note.id], .synced)
        XCTAssertEqual(sleeps.delays, [1, 2])
        XCTAssertEqual(daemon.calls("put ").count, 3)

        var edit = note
        edit.text = "again"
        try library.commit(edit)
        daemon.fail("put", with: [NotesTransportError.http(status: 400, message: "title too long")])
        await engine.sync()
        XCTAssertEqual(engine.states[note.id], .failed("title too long"))
        XCTAssertEqual(sleeps.delays, [1, 2], "a request the daemon rejects is not repeated")
        XCTAssertEqual(daemon.calls("put ").count, 4)

        await engine.sync()
        XCTAssertEqual(engine.states[note.id], .synced)
    }

    func testAHostTooOldForNotesIsSaidInWordsAndNotAskedAgain() async throws {
        let note = try inkedNote("Stays here", seed: "a")
        daemon.fail("list", with: [NotesTransportError.hostTooOld])

        await engine.sync()
        let message = "This host's Base is too old for notes. Notes need Base 0.4 or later."
        XCTAssertEqual(engine.states[note.id], .failed(message))
        XCTAssertEqual(engine.lastError, message)
        XCTAssertEqual(sleeps.delays, [], "an old daemon is not retried")
        XCTAssertEqual(daemon.calls("put "), [])
        XCTAssertEqual(library.note(id: note.id), note, "the note is kept on the device")
    }

    func testAnUnsupportedTintStaysLocalAndSyncsAfterAHostUpgrade() async throws {
        var note = try library.createNote(title: "Tinted")
        note.pages[0].paperColor = .pink
        note = try library.commit(note)
        daemon.fail("put", with: [NotesTransportError.paperColorUnsupported])
        await engine.sync()
        XCTAssertEqual(engine.states[note.id], .failed(NotesTransportError.paperColorUnsupported.localizedDescription))
        XCTAssertEqual(library.note(id: note.id), note)
        XCTAssertTrue(sleeps.delays.isEmpty)
        await engine.sync()
        XCTAssertEqual(engine.states[note.id], .synced)
        let stored = try await daemon.getNote(id: note.id)
        XCTAssertEqual(stored, note)
    }

    func testBackoffIsCapped() {
        let policy = NotesRetryPolicy(maxAttempts: 10, baseDelay: 1, maxDelay: 30)
        XCTAssertEqual((0..<7).map(policy.delay(afterAttempt:)), [1, 2, 4, 8, 16, 30, 30])
    }

    func testADeletedNoteIsRemovedFromTheDaemonAndNeverPulledBack() async throws {
        let note = try inkedNote("Doomed", seed: "a")
        await engine.sync()
        try library.delete(id: note.id)

        // The daemon refuses the deletion for now and still lists the note.
        daemon.fail("delete", with: [NotesTransportError.http(status: 403, message: "forbidden")])
        await engine.sync()
        XCTAssertNotNil(daemon.notes[note.id])
        XCTAssertNil(library.note(id: note.id), "the tombstone keeps the listed note out")
        XCTAssertEqual(library.tombstone(id: note.id)?.pendingHosts, ["mini"])

        await engine.sync()
        XCTAssertNil(daemon.notes[note.id])
        XCTAssertEqual(library.tombstone(id: note.id)?.pendingHosts, [])
        XCTAssertEqual(daemon.calls("delete").count, 2)
        await engine.sync()
        XCTAssertEqual(daemon.calls("delete").count, 2, "a delivered tombstone is not sent again")
    }

    func testADeletionOnAnotherDeviceRemovesTheNoteButKeepsUnsyncedEdits() async throws {
        let untouched = try inkedNote("Untouched", seed: "a")
        let edited = try inkedNote("Edited", seed: "b")
        await engine.sync()
        // Deleted after anything this device does in the test.
        daemon.remoteDelete(untouched.id, at: .distantFuture)
        daemon.remoteDelete(edited.id, at: .distantFuture)
        var edit = edited
        edit.text = "words the other device never saw"
        try library.commit(edit)

        await engine.sync()
        XCTAssertNil(library.note(id: untouched.id))
        XCTAssertEqual(library.tombstone(id: untouched.id)?.pendingHosts, [])
        XCTAssertNil(library.note(id: edited.id))
        let recovered = try XCTUnwrap(library.notes().first)
        XCTAssertEqual(library.notes().count, 1)
        XCTAssertEqual(recovered.title, "Edited (recovered)")
        XCTAssertEqual(recovered.text, "words the other device never saw")
        XCTAssertEqual(library.blob(noteID: recovered.id, digest: recovered.pages[0].drawingSHA256), Data("drawing-b".utf8))
        XCTAssertEqual(daemon.notes[recovered.id], recovered)
        XCTAssertEqual(engine.states[recovered.id], .synced)
    }

    func testADaemonThatLostItsNotesGetsThemBack() async throws {
        let note = try inkedNote("Backed up twice", seed: "a")
        await engine.sync()
        daemon.wipe()

        await engine.sync()
        XCTAssertEqual(library.note(id: note.id), note, "an empty daemon does not delete the device's notes")
        XCTAssertEqual(daemon.notes[note.id], note)
        XCTAssertEqual(daemon.blobs(note.id).count, 2)
    }

    func testConcurrentSyncRequestsShareOnePass() async throws {
        let first = try inkedNote("First", seed: "a")
        async let one: Void = engine.sync()
        async let two: Void = engine.sync()
        _ = await (one, two)
        XCTAssertEqual(daemon.calls("put \(first.id)").count, 1, "concurrent requests do not push twice")
        XCTAssertFalse(engine.isSyncing)
    }
}
