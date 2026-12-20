import XCTest
@testable import BaseNotes

@MainActor
private final class NoTargets: NoteHandoffTargets {
    func handoffSessions() async -> [NoteHandoffSession] { [] }
    func handoffHosts() async -> [NoteHandoffHost] { [] }
}

@MainActor
final class NotesEnvironmentTests: XCTestCase {
    func testWithNoHostThatTakesNotesSyncIsIdleUntilOneConnects() async throws {
        let daemon = FakeDaemon()
        var syncHost: String?
        var availability = NotesHostAvailability.needsNewerBase
        var asked: [String] = []
        let environment = NotesEnvironment(
            libraryRoot: makeTemporaryRoot(self), deviceName: "ipad",
            syncHost: { syncHost },
            hostAvailability: { availability },
            transport: { host in
                asked.append(host)
                return daemon
            },
            dictation: nil, handoffTargets: NoTargets(), openChat: { _ in }
        )
        let library = try environment.library.get()
        let note = try library.createNote(title: "Kept here")

        // Every connected host runs a Base from before 0.4.
        XCTAssertNil(environment.syncEngine)
        await environment.sync()
        await environment.sync()
        XCTAssertEqual(daemon.log, [], "idle: nothing is sent, so nothing fails and nothing is retried")
        XCTAssertEqual(asked, [], "no host is even asked for a connection")
        XCTAssertEqual(environment.hostAvailability, .needsNewerBase)
        XCTAssertNotNil(environment.hostAvailability.syncMessage)
        XCTAssertEqual(library.note(id: note.id), note)

        // A host with the Notes API connects.
        syncHost = "dev"
        availability = .available
        await environment.sync()
        XCTAssertEqual(asked, ["dev"])
        XCTAssertEqual(daemon.notes[note.id], note)
        XCTAssertEqual(environment.syncEngine?.states[note.id], .synced)
        XCTAssertNil(environment.hostAvailability.syncMessage)
    }

    func testTheLibraryModelShowsChangesFromElsewhereUnderItsQueryAndSort() async throws {
        let library = try NotesLibrary(root: makeTemporaryRoot(self), device: "ipad")
        var apples = try library.createNote(title: "Apples")
        var pears = try library.createNote(title: "Pears")
        let model = NotesLibraryModel(library: library)
        XCTAssertEqual(Set(model.notes.map(\.id)), [apples.id, pears.id])

        model.query = "apple"
        XCTAssertEqual(model.notes, [apples])
        // What a sync posts for each note it settles changes no note.
        try library.markSynced(noteID: apples.id, host: "mini", revision: apples.revision)
        // An editor's commit arrives the same way and brings a note in.
        pears.text = "one apple among them"
        pears = try library.commit(pears)
        await until { model.notes.count == 2 }
        XCTAssertEqual(model.notes, [pears, apples])
        // Another takes one out.
        apples.title = "Quinces"
        apples = try library.commit(apples)
        await until { model.notes.count == 1 }
        XCTAssertEqual(model.notes, [pears])

        model.sort = .title
        model.query = "  "
        XCTAssertEqual(model.notes, [pears, apples])
        model.delete(pears.id)
        XCTAssertEqual(model.notes, [apples])
        XCTAssertNil(model.error)
    }

    /// Lets the model take in the library's notifications.
    private func until(_ condition: () -> Bool) async {
        for _ in 0..<1000 where !condition() { await Task.yield() }
    }
}
