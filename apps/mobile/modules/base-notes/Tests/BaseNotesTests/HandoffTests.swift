import XCTest
@testable import BaseNotes

@MainActor
final class NoteHandoffTests: XCTestCase {
    private var library: NotesLibrary!
    private var daemon: FakeDaemon!
    private var engine: NotesSyncEngine!
    private var note: Note!
    private var ids: [String] = []

    override func setUp() async throws {
        library = try NotesLibrary(root: makeTemporaryRoot(self), device: "ipad")
        daemon = FakeDaemon()
        engine = NotesSyncEngine(library: library, transport: daemon, host: "mini", retry: SleepRecorder().policy(maxAttempts: 1))
        let (inked, blobs) = try library.createNote(title: "Parser bug").inked("a", recognized: "fix the parser")
        note = try library.commit(inked, blobs: blobs)
        ids = []
    }

    private func makeFlow(prepare: (() async -> String?)? = nil) -> NoteHandoff {
        let id = note.id
        return NoteHandoff(
            library: library,
            prepare: prepare ?? { id },
            connect: { [engine, daemon] host in
                host == "mini" ? NoteHandoffConnection(engine: engine!, transport: daemon!) : nil
            },
            makeID: { [unowned self] in
                ids.append("handoff-\(ids.count + 1)")
                return ids[ids.count - 1]
            }
        )
    }

    func testSyncsTheCurrentRevisionBeforeHandingOff() async throws {
        let flow = makeFlow()
        await flow.send(instruction: "  Work through this.  ", target: .session("chat-7"), host: "mini")

        guard case .sent(let record) = flow.state else { return XCTFail("\(flow.state)") }
        XCTAssertEqual(record.handoff.session, "chat-7")
        XCTAssertEqual(record.host, "mini")
        XCTAssertEqual(daemon.notes[note.id]?.revision, note.revision)
        let handoffAt = try XCTUnwrap(daemon.log.firstIndex { $0.hasPrefix("handoff ") })
        let lastUpload = try XCTUnwrap(daemon.log.lastIndex { $0.hasPrefix("putBlob ") })
        XCTAssertLessThan(lastUpload, handoffAt, "the daemon holds the page data before it is asked to deliver")
        XCTAssertEqual(daemon.handoffRequests, [
            HandoffRequest(id: "handoff-1", revision: note.revision, instruction: "Work through this.", target: .session("chat-7")),
        ])
        XCTAssertEqual(flow.history.map(\.handoff.id), ["handoff-1"])
    }

    func testThePreparedNoteIsTheOneHandedOff() async throws {
        // The editor's save lands a new revision when the sheet sends.
        let flow = makeFlow(prepare: { [unowned self] in
            var edit = note!
            edit.text = "saved at the last moment"
            note = try! library.commit(edit)
            return note.id
        })
        await flow.send(instruction: "go", target: .session("chat-7"), host: "mini")
        XCTAssertEqual(daemon.handoffRequests.first?.revision, note.revision)
        XCTAssertEqual(daemon.notes[note.id]?.text, "saved at the last moment")
    }

    func testARetryReusesTheKeyAndAChangedRequestGetsANewOne() async throws {
        let flow = makeFlow()
        // The answer is lost: the daemon may or may not have delivered.
        daemon.fail("handoff", with: [URLError(.timedOut)])
        await flow.send(instruction: "go", target: .session("chat-7"), host: "mini")
        guard case .failed(let message) = flow.state else { return XCTFail("\(flow.state)") }
        XCTAssertFalse(message.isEmpty)

        await flow.send(instruction: "go", target: .session("chat-7"), host: "mini")
        guard case .sent = flow.state else { return XCTFail("\(flow.state)") }
        XCTAssertEqual(daemon.handoffRequests.map(\.id), ["handoff-1", "handoff-1"])

        // After a success the next handoff is a new delivery.
        await flow.send(instruction: "go", target: .session("chat-7"), host: "mini")
        XCTAssertEqual(daemon.handoffRequests.last?.id, "handoff-2")

        daemon.fail("handoff", with: [URLError(.timedOut)])
        await flow.send(instruction: "go", target: .session("chat-8"), host: "mini")
        await flow.send(instruction: "go faster", target: .session("chat-8"), host: "mini")
        XCTAssertEqual(daemon.handoffRequests.suffix(2).map(\.id), ["handoff-3", "handoff-4"],
                       "the daemon refuses a reused key with a different request")
    }

    func testAFailedDeliveryShowsTheDaemonsErrorAndRetriesUnderTheSameKey() async throws {
        let flow = makeFlow()
        daemon.handoffState = .failed
        let create = HandoffTarget.create(HandoffNewSession(name: "Notes", agent: .omp, dir: "/work", model: ""))
        await flow.send(instruction: "go", target: create, host: "mini")
        XCTAssertEqual(flow.state, .failed("session is busy"))
        XCTAssertEqual(flow.history.first?.handoff.state, .failed)

        daemon.handoffState = .sent
        await flow.send(instruction: "go", target: create, host: "mini")
        guard case .sent(let record) = flow.state else { return XCTFail("\(flow.state)") }
        XCTAssertEqual(record.handoff.sessionName, "Notes")
        XCTAssertEqual(daemon.handoffRequests.map(\.id), ["handoff-1", "handoff-1"])
        XCTAssertEqual(flow.history.count, 1, "the retried handoff replaces its failed record")
    }

    func testBlobsTheDaemonReportsMissingAreUploadedAndTheHandoffRepeated() async throws {
        let flow = makeFlow()
        await engine.sync()
        // The daemon collected the page image after the note was synced.
        daemon.dropBlob(note.id, note.pages[0].imageSHA256)

        await flow.send(instruction: "go", target: .session("chat-7"), host: "mini")
        guard case .sent = flow.state else { return XCTFail("\(flow.state)") }
        XCTAssertEqual(daemon.blobs(note.id)[note.pages[0].imageSHA256], Data("image-a".utf8))
        XCTAssertEqual(daemon.handoffRequests.map(\.id), ["handoff-1", "handoff-1"])
    }

    func testARevisionTheDaemonMovedPastIsPulledBeforeHandingOff() async throws {
        let flow = makeFlow()
        await engine.sync()
        var theirs = note!
        theirs.revision += 1
        theirs.device = "mac"
        theirs.text = "added on the Mac"
        daemon.seed(theirs)

        await flow.send(instruction: "go", target: .session("chat-7"), host: "mini")
        guard case .sent = flow.state else { return XCTFail("\(flow.state)") }
        XCTAssertEqual(daemon.handoffRequests.map(\.revision), [note.revision, theirs.revision])
        XCTAssertEqual(library.note(id: note.id), theirs)
    }

    func testAHandoffDoesNotPutTheNoteOverAnotherDevicesEdit() async throws {
        let flow = makeFlow()
        await engine.sync()
        var theirs = note!
        theirs.revision += 1
        theirs.device = "mac"
        theirs.text = "added on the Mac"
        daemon.seed(theirs)
        // Edited here too, more often: the higher revision is no licence.
        var mine = note!
        for word in ["one", "two", "three"] {
            mine.text = word
            mine = try library.commit(mine)
        }

        await flow.send(instruction: "go", target: .session("chat-7"), host: "mini")
        XCTAssertEqual(
            flow.state,
            .failed(NotesSyncEngine.message(NotesSyncError.replacedByRemote(copyTitle: "Parser bug (conflict copy)")))
        )
        XCTAssertEqual(daemon.handoffRequests, [], "nothing was handed off")
        XCTAssertEqual(daemon.notes[note.id], theirs, "the other device's edit is still on the daemon")
        XCTAssertEqual(library.note(id: note.id), theirs)
        XCTAssertEqual(library.notes().first { $0.id != note.id }?.text, "three")
    }

    func testNothingIsHandedOffWhenTheNoteCannotBeSynced() async throws {
        let flow = makeFlow()
        daemon.offline = true
        await flow.send(instruction: "go", target: .session("chat-7"), host: "mini")
        guard case .failed = flow.state else { return XCTFail("\(flow.state)") }
        XCTAssertEqual(daemon.handoffRequests, [])

        await flow.send(instruction: "   ", target: .session("chat-7"), host: "mini")
        XCTAssertEqual(flow.state, .failed("Tell the agent what to do with the note."))
        await flow.send(instruction: "go", target: .session("chat-7"), host: "elsewhere")
        XCTAssertEqual(flow.state, .failed("“elsewhere” is not connected."))
        XCTAssertEqual(daemon.handoffRequests, [])
    }

    func testASessionOnAnotherHostGetsTheNoteThroughItsOwnDaemon() async throws {
        // The note syncs to "mini"; the session it goes to runs on "gpu".
        // The daemon that delivers is the session's, so the note is put
        // there first.
        await engine.sync()
        let other = FakeDaemon()
        let otherEngine = NotesSyncEngine(
            library: library, transport: other, host: "gpu", retry: SleepRecorder().policy(maxAttempts: 1)
        )
        let id = note.id
        let flow = NoteHandoff(
            library: library,
            prepare: { id },
            connect: { [engine, daemon] host in
                switch host {
                case "mini": return NoteHandoffConnection(engine: engine!, transport: daemon!)
                case "gpu": return NoteHandoffConnection(engine: otherEngine, transport: other)
                default: return nil
                }
            }
        )
        await flow.send(instruction: "go", target: .session("chat-3"), host: "gpu")

        guard case .sent(let record) = flow.state else { return XCTFail("\(flow.state)") }
        XCTAssertEqual(record.host, "gpu")
        XCTAssertEqual(other.notes[note.id], note)
        XCTAssertEqual(other.blobs(note.id).count, 2)
        XCTAssertEqual(other.handoffRequests.map(\.target), [.session("chat-3")])
        XCTAssertEqual(daemon.handoffRequests, [], "the note's home is not asked to reach a session it does not host")
        XCTAssertEqual(library.syncedRevision(noteID: note.id, host: "gpu"), note.revision)
        XCTAssertEqual(library.syncedRevision(noteID: note.id, host: "mini"), note.revision)
    }

    func testHistoryListsPastHandoffsNewestFirst() async throws {
        let flow = makeFlow()
        await flow.send(instruction: "first", target: .session("chat-1"), host: "mini")
        await flow.send(instruction: "second", target: .session("chat-2"), host: "mini")

        let fresh = makeFlow()
        await fresh.loadHistory(noteID: note.id, hosts: ["mini", "mini", "elsewhere"])
        XCTAssertEqual(fresh.history.map(\.handoff.session), ["chat-2", "chat-1"])
        XCTAssertEqual(fresh.history.map(\.handoff.sessionName), ["Session chat-2", "Session chat-1"])
        XCTAssertNil(fresh.historyError)

        daemon.offline = true
        await fresh.loadHistory(noteID: note.id, hosts: ["mini"])
        XCTAssertNotNil(fresh.historyError)
        XCTAssertEqual(fresh.history.count, 2, "a failed refresh keeps what was loaded")
    }

    func testDraftResolvesItsDestinationOrSaysWhatIsMissing() {
        // Two hosts each run a session called "base": the host tells them apart.
        let sessions = [
            NoteHandoffSession(id: "base", name: "Build", host: "mini"),
            NoteHandoffSession(id: "base", name: "Paper", host: "gpu"),
        ]
        let hosts = [NoteHandoffHost(id: "mini", name: "Mac mini", defaultDirectory: "/Users/me/src")]
        var draft = NoteHandoffDraft()
        draft.adoptDefaults(sessions: sessions, hosts: hosts)
        XCTAssertEqual(draft.sessionKey, sessions[0].key)
        XCTAssertEqual(draft.directory, "/Users/me/src")
        XCTAssertEqual(draft.destination(sessions: sessions, hosts: hosts), .failure(.noInstruction))

        draft.instruction = "Do this"
        XCTAssertEqual(
            draft.destination(sessions: sessions, hosts: hosts),
            .success(.init(target: .session("base"), host: "mini"))
        )
        draft.sessionKey = sessions[1].key
        XCTAssertEqual(
            draft.destination(sessions: sessions, hosts: hosts),
            .success(.init(target: .session("base"), host: "gpu"))
        )
        draft.sessionKey = "gone"
        XCTAssertEqual(draft.destination(sessions: sessions, hosts: hosts), .failure(.noSession))

        draft.mode = .new
        XCTAssertEqual(draft.destination(sessions: sessions, hosts: hosts), .failure(.noName))
        draft.newName = " Notes run "
        draft.agent = .codex
        draft.model = " gpt "
        XCTAssertEqual(
            draft.destination(sessions: sessions, hosts: hosts),
            .success(.init(
                target: .create(HandoffNewSession(name: "Notes run", agent: .codex, dir: "/Users/me/src", model: "gpt")),
                host: "mini"
            ))
        )
        draft.directory = "  "
        XCTAssertEqual(draft.destination(sessions: sessions, hosts: hosts), .failure(.noDirectory))
        XCTAssertEqual(draft.destination(sessions: sessions, hosts: []), .failure(.noHost))
        draft.instruction = String(repeating: "x", count: NoteLimits.maximumInstructionBytes + 1)
        XCTAssertEqual(draft.destination(sessions: sessions, hosts: hosts), .failure(.instructionTooLong))

        var empty = NoteHandoffDraft()
        empty.adoptDefaults(sessions: [], hosts: hosts)
        XCTAssertEqual(empty.mode, .new, "with no session to pick, the form offers a new one")
    }
}
