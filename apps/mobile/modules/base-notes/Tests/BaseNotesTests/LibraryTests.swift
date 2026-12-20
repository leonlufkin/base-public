import XCTest
@testable import BaseNotes

final class NotesLibraryTests: XCTestCase {
    private var root: URL!
    private var clock = Date(timeIntervalSince1970: 1_800_000_000)

    override func setUp() {
        root = makeTemporaryRoot(self)
    }

    private func open() throws -> NotesLibrary {
        try NotesLibrary(root: root, device: "test-device") { [unowned self] in
            clock += 1
            return clock
        }
    }

    private func noteDirectory(_ id: String) -> URL {
        root.appendingPathComponent("notes/\(id)")
    }

    private func permissions(_ url: URL) throws -> Int {
        try XCTUnwrap(FileManager.default.attributesOfItem(atPath: url.path)[.posixPermissions] as? Int)
    }

    func testCommitBumpsRevisionAndSurvivesReopen() throws {
        let library = try open()
        let created = try library.createNote(title: "First")
        XCTAssertEqual(created.revision, 1)
        XCTAssertEqual(created.pages.count, 1)

        var edit = created
        edit.text = "typed"
        let (inked, blobs) = edit.inked("a")
        let stored = try library.commit(inked, blobs: blobs)
        XCTAssertEqual(stored.revision, 2)
        XCTAssertGreaterThan(stored.updated, created.updated)
        XCTAssertEqual(stored.device, "test-device")

        let reopened = try open()
        XCTAssertEqual(reopened.note(id: created.id), stored)
        XCTAssertEqual(reopened.blob(noteID: created.id, digest: stored.pages[0].drawingSHA256), Data("drawing-a".utf8))
    }

    func testFilesArePrivate() throws {
        let library = try open()
        let (inked, blobs) = try library.createNote().inked("a")
        let stored = try library.commit(inked, blobs: blobs)
        let directory = noteDirectory(stored.id)
        XCTAssertEqual(try permissions(directory.appendingPathComponent("note.json")), 0o600)
        XCTAssertEqual(try permissions(directory.appendingPathComponent("note.previous.json")), 0o600)
        XCTAssertEqual(try permissions(directory.appendingPathComponent("blobs/\(stored.pages[0].drawingSHA256)")), 0o600)
        XCTAssertEqual(try permissions(directory), 0o700)
        XCTAssertEqual(try permissions(directory.appendingPathComponent("blobs")), 0o700)
    }

    func testAStrokeOnOnePageLeavesTheOtherPagesBlobsUntouched() throws {
        let library = try open()
        var note = try library.createNote()
        note.pages.append(NotePage())
        var (inked, blobs) = note.inked("page-one")
        let second = Data("drawing-page-two".utf8)
        inked.pages[1].drawingSHA256 = NoteDigest.sha256(second)
        blobs[inked.pages[1].drawingSHA256] = second
        var stored = try library.commit(inked, blobs: blobs)

        let untouched = noteDirectory(stored.id).appendingPathComponent("blobs/\(stored.pages[0].drawingSHA256)")
        let before = try FileManager.default.attributesOfItem(atPath: untouched.path)
        let newInk = Data("drawing-page-two-more".utf8)
        stored.pages[1].drawingSHA256 = NoteDigest.sha256(newInk)
        // Offering page one's bytes again must not rewrite the file.
        stored = try library.commit(stored, blobs: blobs.merging([stored.pages[1].drawingSHA256: newInk]) { a, _ in a })

        let after = try FileManager.default.attributesOfItem(atPath: untouched.path)
        XCTAssertEqual(before[.systemFileNumber] as? Int, after[.systemFileNumber] as? Int)
        XCTAssertEqual(before[.modificationDate] as? Date, after[.modificationDate] as? Date)
        XCTAssertEqual(library.blob(noteID: stored.id, digest: stored.pages[1].drawingSHA256), newInk)
    }

    func testCommitRefusesANoteThatNamesAbsentOrCorruptData() throws {
        let library = try open()
        let created = try library.createNote()
        let (inked, blobs) = created.inked("a")
        XCTAssertThrowsError(try library.commit(inked, blobs: [:])) {
            XCTAssertEqual($0 as? NotesLibraryError, .missingBlob(inked.pages[0].drawingSHA256))
        }
        let wrong = blobs.mapValues { _ in Data("other".utf8) }
        XCTAssertThrowsError(try library.commit(inked, blobs: wrong))
        XCTAssertEqual(library.note(id: created.id), created, "a refused commit changes nothing")

        var long = created
        long.text = String(repeating: "x", count: NoteLimits.maximumTextBytes + 1)
        XCTAssertThrowsError(try library.commit(long))
    }

    func testAnInterruptedCommitKeepsThePreviousRevision() throws {
        let library = try open()
        let (inked, blobs) = try library.createNote(title: "Kept").inked("a")
        let stored = try library.commit(inked, blobs: blobs)

        struct Crash: Error {}
        library.beforeNoteReplace = { _ in throw Crash() }
        var edit = stored
        edit.title = "Lost"
        XCTAssertThrowsError(try library.commit(edit.inked("b").note, blobs: edit.inked("b").blobs))
        XCTAssertEqual(library.note(id: stored.id), stored)

        // A crash leaves the half-written file behind; simulate one more.
        let stray = noteDirectory(stored.id).appendingPathComponent(".note.json\(NoteFiles.temporaryMarker)crash")
        try Data("{\"id\":".utf8).write(to: stray)

        let reopened = try open()
        XCTAssertEqual(reopened.note(id: stored.id), stored)
        XCTAssertEqual(reopened.blob(noteID: stored.id, digest: stored.pages[0].drawingSHA256), Data("drawing-a".utf8))
        XCTAssertFalse(FileManager.default.fileExists(atPath: stray.path), "interrupted writes are swept")
    }

    func testATornNoteFileFallsBackToThePreviousRevisionWithItsInk() throws {
        let library = try open()
        let (first, firstBlobs) = try library.createNote(title: "v2").inked("a")
        let v2 = try library.commit(first, blobs: firstBlobs)
        let (second, secondBlobs) = v2.inked("b")
        let v3 = try library.commit(second, blobs: secondBlobs)
        XCTAssertEqual(v3.revision, 3)

        try Data("{\"id\":\"\(v3.id)\",\"tit".utf8)
            .write(to: noteDirectory(v3.id).appendingPathComponent("note.json"))

        let reopened = try open()
        XCTAssertEqual(reopened.note(id: v3.id), v2)
        XCTAssertEqual(reopened.blob(noteID: v2.id, digest: v2.pages[0].drawingSHA256), Data("drawing-a".utf8))
    }

    func testBlobsOfRevisionsOlderThanThePreviousAreCollected() throws {
        let library = try open()
        var note = try library.createNote()
        var digests: [String] = []
        for seed in ["a", "b", "c"] {
            let (inked, blobs) = note.inked(seed)
            note = try library.commit(inked, blobs: blobs)
            digests.append(note.pages[0].drawingSHA256)
        }
        XCTAssertFalse(library.hasBlob(noteID: note.id, digest: digests[0]))
        XCTAssertTrue(library.hasBlob(noteID: note.id, digest: digests[1]), "the previous revision stays complete")
        XCTAssertTrue(library.hasBlob(noteID: note.id, digest: digests[2]))
    }

    func testSearchMatchesTitleTypedTextAndHandwriting() throws {
        let library = try open()
        var groceries = try library.createNote(title: "Groceries")
        groceries.text = "Crème fraîche, apples"
        groceries = try library.commit(groceries)
        let (meeting, blobs) = try library.createNote(title: "Meeting").inked("m", recognized: "Budget review Thursday")
        try library.commit(meeting, blobs: blobs)
        try library.createNote(title: "Empty")

        XCTAssertEqual(library.notes(matching: "groc").map(\.title), ["Groceries"])
        XCTAssertEqual(library.notes(matching: "creme APPLES").map(\.title), ["Groceries"])
        XCTAssertEqual(library.notes(matching: "thursday budget").map(\.title), ["Meeting"])
        XCTAssertEqual(library.notes(matching: "budget apples"), [], "every term must match one note")
        XCTAssertEqual(library.notes(matching: "  ").count, 3)
    }

    func testSortOrders() throws {
        let library = try open()
        let b = try library.createNote(title: "b note")
        let a = try library.createNote(title: "A note")
        let c = try library.createNote(title: "c note 10")
        let c2 = try library.createNote(title: "c note 9")
        var edited = b
        edited.text = "touched last"
        try library.commit(edited)

        XCTAssertEqual(library.notes(sort: .updated).map(\.id), [b.id, c2.id, c.id, a.id])
        XCTAssertEqual(library.notes(sort: .created).map(\.id), [c2.id, c.id, a.id, b.id])
        XCTAssertEqual(library.notes(sort: .title).map(\.title), ["A note", "b note", "c note 9", "c note 10"])
    }

    func testDeleteLeavesATombstoneNamingTheHostsThatHoldTheNote() throws {
        let library = try open()
        let synced = try library.createNote(title: "Synced")
        let local = try library.createNote(title: "Local only")
        try library.markSynced(noteID: synced.id, host: "mini", revision: synced.revision)
        XCTAssertEqual(try open().syncedRevision(noteID: synced.id, host: "mini"), 1, "sync records persist")

        try library.delete(id: synced.id)
        try library.delete(id: local.id)
        XCTAssertNil(library.note(id: synced.id))
        XCTAssertFalse(FileManager.default.fileExists(atPath: noteDirectory(synced.id).path))

        let reopened = try open()
        XCTAssertEqual(reopened.notes(), [])
        XCTAssertEqual(reopened.tombstone(id: synced.id)?.pendingHosts, ["mini"])
        XCTAssertEqual(reopened.tombstone(id: local.id)?.pendingHosts, [])
        try reopened.tombstoneDelivered(id: synced.id, host: "mini")
        XCTAssertEqual(try open().tombstone(id: synced.id)?.pendingHosts, [])
    }

    func testADeletionInterruptedAfterItsTombstoneIsFinishedOnOpen() throws {
        let library = try open()
        let note = try library.createNote()
        let saved = root.appendingPathComponent("saved")
        try FileManager.default.copyItem(at: noteDirectory(note.id), to: saved)
        try library.delete(id: note.id)
        try FileManager.default.moveItem(at: saved, to: noteDirectory(note.id))

        XCTAssertNil(try open().note(id: note.id))
        XCTAssertFalse(FileManager.default.fileExists(atPath: noteDirectory(note.id).path))
    }

    func testAnEditBasedOnAReplacedRevisionBecomesAConflictCopy() throws {
        let library = try open()
        let (inked, blobs) = try library.createNote(title: "Shared").inked("mine")
        let mine = try library.commit(inked, blobs: blobs)

        // A sync installs another device's version while the editor is open.
        var theirs = mine
        theirs.revision = 9
        theirs.device = "other"
        theirs.text = "theirs"
        theirs.pages[0].drawingSHA256 = ""
        theirs.pages[0].imageSHA256 = ""
        try library.install(remote: theirs, blobs: [:], host: "mini", replacing: mine)

        var edit = mine
        edit.text = "my unsaved words"
        let stored = try library.commit(edit)
        XCTAssertNotEqual(stored.id, mine.id)
        XCTAssertEqual(stored.text, "my unsaved words")
        XCTAssertEqual(stored.title, "Shared (conflict copy)")
        XCTAssertEqual(library.blob(noteID: stored.id, digest: stored.pages[0].drawingSHA256), Data("drawing-mine".utf8))
        XCTAssertEqual(library.note(id: mine.id), theirs, "the installed version is not overwritten")
        XCTAssertEqual(try library.commit(edit).id, stored.id, "the same edit does not multiply copies")
        XCTAssertEqual(library.notes().count, 2)
    }

    func testChangesArePosted() throws {
        let library = try open()
        let posted = expectation(forNotification: NotesLibrary.didChangeNotification, object: library)
        posted.assertForOverFulfill = false
        try library.createNote()
        wait(for: [posted], timeout: 1)
    }

    // MARK: Search

    func testSearchFindsTheSameNotesInTheSameOrderBeforeAndAfterNotesChange() throws {
        let library = try open()
        var groceries = try library.createNote(title: "Groceries")
        groceries.text = "Crème fraîche, apples"
        groceries = try library.commit(groceries)
        let (meeting, blobs) = try library.createNote(title: "Meeting").inked("m", recognized: "Budget review Thursday")
        try library.commit(meeting, blobs: blobs)
        var cafe = try library.createNote(title: "Café list")
        cafe.text = "apples on a BUDGET"
        cafe = try library.commit(cafe)
        try library.createNote(title: "Empty")

        // Every search against the rule itself: each term somewhere in the
        // note's title, text or handwriting, case and diacritics aside.
        func fold(_ text: String) -> String {
            text.folding(options: [.caseInsensitive, .diacriticInsensitive], locale: nil)
        }
        func check(_ when: String) {
            for sort in NoteSort.allCases {
                let all = library.notes(sort: sort)
                for query in ["", "  ", "groc", "creme APPLES", "thursday budget", "budget apples", "CAFÉ", "e", "zzz"] {
                    let terms = fold(query).split(whereSeparator: \.isWhitespace).map(String.init)
                    let expected = all.filter { note in
                        let haystack = fold([note.title, note.text, note.recognizedText].joined(separator: "\n"))
                        return terms.allSatisfy { haystack.contains($0) }
                    }
                    XCTAssertEqual(library.notes(matching: query, sort: sort), expected, "\(when): “\(query)” by \(sort)")
                }
            }
        }
        check("first search")
        check("repeated")
        XCTAssertEqual(library.notes(matching: "creme APPLES").map(\.title), ["Groceries"])
        XCTAssertEqual(library.notes(matching: "budget apples").map(\.title), ["Café list"])
        XCTAssertEqual(library.notes(matching: "apples", sort: .title).map(\.title), ["Café list", "Groceries"])

        // An edit takes the note out of one search and into another.
        groceries.text = "Pears only"
        groceries = try library.commit(groceries)
        XCTAssertEqual(library.notes(matching: "apples").map(\.title), ["Café list"])
        XCTAssertEqual(library.notes(matching: "PEARS").map(\.title), ["Groceries"])
        check("after an edit")

        // So does a version a sync installs, and a deletion.
        var theirs = groceries
        theirs.revision = 9
        theirs.device = "mac"
        theirs.text = "Quinces"
        XCTAssertEqual(
            try library.install(remote: theirs, blobs: [:], host: "mini", replacing: groceries), .done(copy: nil)
        )
        XCTAssertEqual(library.notes(matching: "quinces"), [theirs])
        XCTAssertEqual(library.notes(matching: "pears"), [])
        try library.delete(id: cafe.id)
        XCTAssertEqual(library.notes(matching: "apples"), [])
        check("after an install and a deletion")
    }

    // MARK: Sync support

    func testATombstoneRecordsWhatEachHostHadAcknowledged() throws {
        let library = try open()
        let note = try library.createNote(title: "Synced")
        try library.markSynced(noteID: note.id, host: "mini", revision: note.revision)
        var edit = note
        edit.text = "not synced yet"
        try library.commit(edit)
        try library.delete(id: note.id)

        var reopened = try open()
        XCTAssertEqual(reopened.tombstone(id: note.id)?.pendingHosts, ["mini"])
        XCTAssertEqual(reopened.tombstone(id: note.id)?.deletedRevisions, ["mini": 1])

        // A tombstone written before revisions were recorded still reads.
        let old = try NoteJSON.decode(NoteTombstone.self, from: Data(
            #"{"deleted":"2026-11-20T09:18:25.000Z","id":"\#(note.id)","pending_hosts":["mini"]}"#.utf8
        ))
        XCTAssertEqual(old.pendingHosts, ["mini"])
        XCTAssertEqual(old.deletedRevisions, [:])

        // A deletion that lost to a newer edit is forgotten for good.
        try reopened.removeTombstone(id: note.id)
        XCTAssertNil(reopened.tombstone(id: note.id))
        reopened = try open()
        XCTAssertNil(reopened.tombstone(id: note.id))
    }

    func testASyncDecisionMadeOnANoteThatChangedSinceDoesNothing() throws {
        let library = try open()
        let first = try library.createNote(title: "Mine")
        var theirs = first
        theirs.revision = 5
        theirs.device = "mac"
        theirs.text = "theirs"
        // Saved after the sync read the note and before it acts.
        var edit = first
        edit.text = "saved meanwhile"
        let saved = try library.commit(edit)

        XCTAssertEqual(
            try library.install(remote: theirs, blobs: [:], host: "mini", replacing: first, keepingCopy: true), .stale
        )
        XCTAssertEqual(try library.install(remote: theirs, blobs: [:], host: "mini", replacing: nil), .stale)
        XCTAssertEqual(try library.removeDeletedRemotely(first, host: "mini", keepingCopy: true), .stale)
        XCTAssertEqual(library.notes(), [saved], "nothing was replaced, removed or copied")
        XCTAssertNil(library.tombstone(id: first.id))
        XCTAssertNil(library.syncedRevision(noteID: first.id, host: "mini"))

        // Deleted here meanwhile, the note is not brought back either.
        try library.delete(id: first.id)
        XCTAssertEqual(try library.install(remote: theirs, blobs: [:], host: "mini", replacing: nil), .stale)
        XCTAssertEqual(library.notes(), [])

        // The note the sync did read is replaced, its copy made in the same step.
        let second = try library.createNote(title: "Other")
        var newer = second
        newer.revision = 4
        newer.device = "mac"
        guard case .done(let copy?) = try library.install(
            remote: newer, blobs: [:], host: "mini", replacing: second, keepingCopy: true
        ) else { return XCTFail("expected the note to be replaced and copied") }
        XCTAssertEqual(copy.title, "Other (conflict copy)")
        XCTAssertEqual(library.note(id: second.id), newer)
        XCTAssertEqual(library.syncedRevision(noteID: second.id, host: "mini"), 4)
        XCTAssertEqual(library.notes().count, 2)
    }

    // MARK: Notes with numbers no client writes

    func testANoteOnDiskWithAnImpossibleRevisionIsSkippedNotDeletedAndPagesOpenInIndexOrder() throws {
        let library = try open()
        let broken = try library.createNote(title: "Broken")
        var shuffled = try library.createNote(title: "Shuffled")
        shuffled.pages += [NotePage(), NotePage()]
        shuffled = try library.commit(shuffled)
        let ids = shuffled.pages.map(\.id)

        // The files as a sync from before these checks could have left them.
        var huge = broken
        huge.revision = 1 << 60
        let brokenFile = noteDirectory(broken.id).appendingPathComponent("note.json")
        try NoteJSON.encode(huge).write(to: brokenFile)
        var disordered = shuffled
        disordered.pages[0].index = 5
        disordered.pages[1].index = 2
        disordered.pages[2].index = .max
        try NoteJSON.encode(disordered).write(to: noteDirectory(shuffled.id).appendingPathComponent("note.json"))

        let reopened = try open()
        XCTAssertNil(reopened.note(id: broken.id))
        XCTAssertEqual(try Data(contentsOf: brokenFile), try NoteJSON.encode(huge), "the file is left as it was")
        let opened = try XCTUnwrap(reopened.note(id: shuffled.id))
        XCTAssertEqual(opened.pages.map(\.id), [ids[1], ids[0], ids[2]])
        XCTAssertEqual(opened.pages.map(\.index), [0, 1, 2])
        // The next edit counts on from the stored revision as always.
        var edit = opened
        edit.text = "edited after reopening"
        XCTAssertEqual(try reopened.commit(edit).revision, shuffled.revision + 1)

        XCTAssertThrowsError(try reopened.install(remote: huge, blobs: [:], host: "mini", replacing: nil)) {
            XCTAssertEqual($0 as? NotesLibraryError, .invalidRevision(1 << 60))
        }
        XCTAssertNil(reopened.note(id: broken.id))
    }
}
