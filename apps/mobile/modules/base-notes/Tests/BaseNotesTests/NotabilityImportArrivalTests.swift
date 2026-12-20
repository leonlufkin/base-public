import Foundation
import XCTest
@testable import BaseNotes

/// The same Notability note arriving from a daemon while this device is
/// still building its own import of it.
final class NotabilityImportArrivalTests: XCTestCase {
    func testANoteThatArrivedWhileItWasBuiltIsNotStoredASecondTime() throws {
        let folder = try SyntheticNotabilityNote().write(in: makeTemporaryRoot(self))
        // Another device imported the note first; its copy reached a daemon.
        let elsewhere = try NotesLibrary(root: makeTemporaryRoot(self).appendingPathComponent("elsewhere"), device: "iphone")
        let theirs = try elsewhere.importNotability(folder: folder).note
        var blobs: [String: Data] = [:]
        for digest in theirs.blobDigests {
            blobs[digest] = try XCTUnwrap(elsewhere.blob(noteID: theirs.id, digest: digest))
        }

        // Here the import is built, and before it is stored a sync installs
        // the daemon's copy under the same id.
        let here = try NotesLibrary(root: makeTemporaryRoot(self).appendingPathComponent("here"), device: "ipad")
        let session = try NotabilityReader.session(in: folder)
        let built = try NotabilityImporter.build(folder: folder, session: session, id: NotabilityImporter.noteID(session: session))
        XCTAssertEqual(built.result.note.id, theirs.id)
        try here.install(remote: theirs, blobs: blobs, host: "mini", replacing: nil)

        let stored = try here.commitUnlessPresent(built.result.note, blobs: built.blobs)
        XCTAssertTrue(stored.wasPresent)
        XCTAssertEqual(stored.note, theirs)
        XCTAssertEqual(here.notes().map(\.title), [theirs.title], "one note, no conflict copy")

        // The whole import says the same when the note is there already.
        let again = try here.importNotability(folder: folder)
        XCTAssertTrue(again.alreadyImported)
        XCTAssertEqual(here.notes().count, 1)
    }

    func testANoteThatIsNotThereYetIsStored() throws {
        let folder = try SyntheticNotabilityNote().write(in: makeTemporaryRoot(self))
        let library = try NotesLibrary(root: makeTemporaryRoot(self).appendingPathComponent("library"), device: "ipad")
        let session = try NotabilityReader.session(in: folder)
        let built = try NotabilityImporter.build(folder: folder, session: session, id: NotabilityImporter.noteID(session: session))
        let stored = try library.commitUnlessPresent(built.result.note, blobs: built.blobs)
        XCTAssertFalse(stored.wasPresent)
        XCTAssertEqual(library.note(id: built.result.note.id), stored.note)
        XCTAssertEqual(stored.note.revision, 1)
    }
}
