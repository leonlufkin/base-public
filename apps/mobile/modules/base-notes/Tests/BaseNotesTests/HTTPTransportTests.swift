import XCTest
@testable import BaseNotes

/// Answers requests from a table instead of the network.
private final class StubProtocol: URLProtocol {
    struct Seen {
        var method: String; var path: String; var body: Data; var contentType: String?; var notesVersion: String?
        var baseRevision: String?; var deletedRevision: String?
    }
    nonisolated(unsafe) static var responses: [(status: Int, body: Data)] = []
    nonisolated(unsafe) static var seen: [Seen] = []

    override class func canInit(with request: URLRequest) -> Bool { true }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }

    override func startLoading() {
        var body = request.httpBody ?? Data()
        if let stream = request.httpBodyStream {
            stream.open()
            var buffer = [UInt8](repeating: 0, count: 4096)
            while stream.hasBytesAvailable {
                let count = stream.read(&buffer, maxLength: buffer.count)
                if count <= 0 { break }
                body.append(buffer, count: count)
            }
            stream.close()
        }
        Self.seen.append(Seen(
            method: request.httpMethod ?? "", path: request.url?.path ?? "", body: body,
            contentType: request.value(forHTTPHeaderField: "Content-Type"),
            notesVersion: request.value(forHTTPHeaderField: "Base-Notes-Version"),
            baseRevision: request.value(forHTTPHeaderField: "Base-Notes-Base-Revision"),
            deletedRevision: request.value(forHTTPHeaderField: "Base-Notes-Deleted-Revision")
        ))
        let next = Self.responses.isEmpty ? (status: 500, body: Data()) : Self.responses.removeFirst()
        let response = HTTPURLResponse(url: request.url!, statusCode: next.status, httpVersion: "HTTP/1.1", headerFields: nil)!
        client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
        client?.urlProtocol(self, didLoad: next.body)
        client?.urlProtocolDidFinishLoading(self)
    }

    override func stopLoading() {}
}

final class HTTPNotesTransportTests: XCTestCase {
    private var transport: HTTPNotesTransport!
    private let note = Note(
        id: "0b0e7f3a-6f0e-4c58-9d0e-3b1f6f1c2a10", title: "Wire",
        created: Date(timeIntervalSince1970: 1_800_000_000), revision: 2, device: "ipad"
    )
    private let digest = String(repeating: "ab", count: 32)

    override func setUp() {
        let configuration = URLSessionConfiguration.ephemeral
        configuration.protocolClasses = [StubProtocol.self]
        StubProtocol.responses = []
        StubProtocol.seen = []
        // A trailing slash on the origin must not double up in the path.
        transport = HTTPNotesTransport(
            baseURL: URL(string: "http://daemon.test:8737/")!, session: URLSession(configuration: configuration)
        )
    }

    private func respond(_ status: Int, _ body: String) {
        StubProtocol.responses.append((status, Data(body.utf8)))
    }

    private func noteJSON(revision: Int) throws -> String {
        var stored = note
        stored.revision = revision
        return String(decoding: try NoteJSON.encode(stored), as: UTF8.self)
    }

    func testPutNoteSendsTheNoteAndReadsEveryOutcome() async throws {
        respond(200, #"{"ok":true,"note":\#(try noteJSON(revision: 2)),"missing":["\#(digest)"]}"#)
        respond(200, #"{"ok":true,"note":\#(try noteJSON(revision: 2)),"missing":null}"#)
        respond(409, #"{"ok":false,"error":"stale revision","note":\#(try noteJSON(revision: 5))}"#)
        respond(410, #"{"ok":false,"error":"note was deleted at 2026-11-20T09:18:25Z","deleted":"2026-11-20T09:18:25Z"}"#)
        respond(400, "title too long\n")

        let first = try await transport.putNote(note, baseRevision: nil)
        XCTAssertEqual(first, .stored(missing: [digest]))
        let second = try await transport.putNote(note, baseRevision: nil)
        XCTAssertEqual(second, .stored(missing: []))
        guard case .conflict(let stored) = try await transport.putNote(note, baseRevision: nil) else { return XCTFail("expected a conflict") }
        XCTAssertEqual(stored.revision, 5)
        let fourth = try await transport.putNote(note, baseRevision: nil)
        XCTAssertEqual(fourth, .deleted)
        do {
            _ = try await transport.putNote(note, baseRevision: nil)
            XCTFail("expected an error")
        } catch {
            XCTAssertEqual(error as? NotesTransportError, .http(status: 400, message: "title too long"))
        }

        let request = try XCTUnwrap(StubProtocol.seen.first)
        XCTAssertEqual(request.method, "PUT")
        XCTAssertEqual(request.path, "/v1/notes/\(note.id)")
        XCTAssertEqual(request.contentType, "application/json")
        XCTAssertEqual(try NoteJSON.decode(Note.self, from: request.body), note)
        XCTAssertEqual(request.notesVersion, "2", "explicit resets to white are also color-aware writes")
        XCTAssertFalse(StubProtocol.seen.contains { $0.path == "/v1/health" }, "white notes do not need a capability probe")
    }

    func testColoredNotesNeverReachAHostThatWouldSilentlyDropTheColor() async throws {
        var tinted = note
        tinted.pages[0].paperColor = .yellow
        for health in [#"{"notes":1}"#, #"{"ok":true}"#] {
            respond(200, health)
            do {
                _ = try await transport.putNote(tinted, baseRevision: nil)
                XCTFail("legacy host accepted a colored note")
            } catch {
                XCTAssertEqual(error as? NotesTransportError, .paperColorUnsupported)
            }
        }
        XCTAssertEqual(StubProtocol.seen.map(\.path), ["/v1/health", "/v1/health"])

        respond(200, #"{"notes":2}"#)
        let stored = String(decoding: try NoteJSON.encode(tinted), as: UTF8.self)
        respond(200, #"{"note":\#(stored),"missing":[]}"#)
        let result = try await transport.putNote(tinted, baseRevision: nil)
        XCTAssertEqual(result, .stored(missing: []))
        let sent = try XCTUnwrap(StubProtocol.seen.last)
        XCTAssertEqual(sent.method, "PUT")
        XCTAssertEqual(sent.notesVersion, "2")
        XCTAssertEqual(try NoteJSON.decode(Note.self, from: sent.body), tinted)
    }

    func testBlobsTravelAsRawBytes() async throws {
        respond(200, #"{"ok":true}"#)
        respond(200, "raw-bytes")
        respond(404, "not found")
        respond(413, "blob too large")

        try await transport.putBlob(noteID: note.id, sha256: digest, data: Data([0, 1, 2, 255]))
        let fetched = try await transport.getBlob(noteID: note.id, sha256: digest)
        XCTAssertEqual(fetched, Data("raw-bytes".utf8))
        let absent = try await transport.getBlob(noteID: note.id, sha256: digest)
        XCTAssertNil(absent)
        do {
            try await transport.putBlob(noteID: note.id, sha256: digest, data: Data())
            XCTFail("expected an error")
        } catch {
            XCTAssertEqual(error as? NotesTransportError, .http(status: 413, message: "blob too large"))
        }

        let upload = try XCTUnwrap(StubProtocol.seen.first)
        XCTAssertEqual(upload.method, "PUT")
        XCTAssertEqual(upload.path, "/v1/notes/\(note.id)/blobs/\(digest)")
        XCTAssertEqual(upload.body, Data([0, 1, 2, 255]))
        XCTAssertEqual(upload.contentType, "application/octet-stream")
        XCTAssertEqual(StubProtocol.seen[1].method, "GET")
    }

    func testListGetAndDelete() async throws {
        respond(200, #"{"notes":[{"id":"\#(note.id)","title":"Wire","created":"2026-11-20T09:18:25Z","updated":"2026-11-20T09:18:25Z","revision":2,"device":"ipad","page_count":1,"preview_text":"","cover_image_sha256":"","last_handoff":{"id":"h1","note_id":"\#(note.id)","revision":2,"created":"2026-11-20T09:18:25Z","state":"sent","error":"","session":"c1","session_name":"Build","bundle":"/b"}}]}"#)
        respond(200, #"{"notes":null}"#)
        respond(200, try noteJSON(revision: 2))
        respond(404, "not found")
        respond(200, #"{"ok":true}"#)
        respond(503, #"{"ok":false,"error":"shutting down"}"#)

        let list = try await transport.listNotes()
        XCTAssertEqual(list.first?.lastHandoff?.sessionName, "Build")
        let empty = try await transport.listNotes()
        XCTAssertEqual(empty, [])
        let fetched = try await transport.getNote(id: note.id)
        XCTAssertEqual(fetched, note)
        let absent = try await transport.getNote(id: note.id)
        XCTAssertNil(absent)
        _ = try await transport.deleteNote(id: note.id, deletedRevision: nil)
        do {
            _ = try await transport.deleteNote(id: note.id, deletedRevision: nil)
            XCTFail("expected an error")
        } catch {
            XCTAssertEqual(error as? NotesTransportError, .http(status: 503, message: "shutting down"))
            XCTAssertEqual((error as? NotesTransportError)?.isTransient, true)
        }
        XCTAssertEqual(StubProtocol.seen.map(\.method), ["GET", "GET", "GET", "GET", "DELETE", "DELETE"])
        XCTAssertEqual(StubProtocol.seen[0].path, "/v1/notes")
        XCTAssertEqual(StubProtocol.seen[4].path, "/v1/notes/\(note.id)")
    }

    func testHandoffOutcomes() async throws {
        let handoff = { (state: String, error: String) in
            #"{"id":"h1","note_id":"\#(self.note.id)","revision":2,"created":"2026-11-20T09:18:25Z","state":"\#(state)","error":"\#(error)","session":"c1","session_name":"Build","bundle":"/b"}"#
        }
        respond(200, #"{"ok":true,"handoff":\#(handoff("sent", ""))}"#)
        respond(502, #"{"ok":false,"error":"send failed","handoff":\#(handoff("failed", "send failed"))}"#)
        respond(409, #"{"ok":false,"error":"blobs missing","missing":["\#(digest)"]}"#)
        respond(409, #"{"ok":false,"error":"revision mismatch","revision":9}"#)
        respond(409, #"{"ok":false,"error":"handoff id reused with a different request"}"#)
        respond(502, "bad gateway")
        respond(200, #"{"handoffs":[\#(handoff("sent", ""))]}"#)

        let request = HandoffRequest(id: "h1", revision: 2, instruction: "go", target: .session("c1"))
        guard case .recorded(let sent) = try await transport.handoff(noteID: note.id, request: request) else {
            return XCTFail("expected a recorded handoff")
        }
        XCTAssertEqual(sent.state, .sent)
        guard case .recorded(let failed) = try await transport.handoff(noteID: note.id, request: request) else {
            return XCTFail("a 502 carries the failed handoff")
        }
        XCTAssertEqual(failed.state, .failed)
        XCTAssertEqual(failed.error, "send failed")
        let missing = try await transport.handoff(noteID: note.id, request: request)
        XCTAssertEqual(missing, .missingBlobs([digest]))
        let mismatch = try await transport.handoff(noteID: note.id, request: request)
        XCTAssertEqual(mismatch, .revisionMismatch(stored: 9))
        for expected in [
            NotesTransportError.http(status: 409, message: "handoff id reused with a different request"),
            NotesTransportError.http(status: 502, message: "bad gateway"),
        ] {
            do {
                _ = try await transport.handoff(noteID: note.id, request: request)
                XCTFail("expected an error")
            } catch {
                XCTAssertEqual(error as? NotesTransportError, expected)
            }
        }
        let history = try await transport.handoffs(noteID: note.id)
        XCTAssertEqual(history.map(\.id), ["h1"])

        let posted = try XCTUnwrap(StubProtocol.seen.first)
        XCTAssertEqual(posted.method, "POST")
        XCTAssertEqual(posted.path, "/v1/notes/\(note.id)/handoff")
        XCTAssertEqual(try NoteJSON.decode(HandoffRequest.self, from: posted.body), request)
        XCTAssertEqual(StubProtocol.seen.last?.path, "/v1/notes/\(note.id)/handoffs")
    }

    func testADaemonWithoutNotesRoutesIsReportedAsTooOldNotByItsStatusText() async throws {
        // What a Base from before 0.4 answers: its router's bare 404 for
        // the list and 405 for every other method on a notes path.
        let request = HandoffRequest(id: "h1", revision: 2, instruction: "go", target: .session("c1"))
        let calls: [(Int, String, () async throws -> Void)] = [
            (404, "404 page not found\n", { _ = try await self.transport.listNotes() }),
            (405, "Method Not Allowed\n", { _ = try await self.transport.listNotes() }),
            (405, "Method Not Allowed\n", { _ = try await self.transport.putNote(self.note, baseRevision: nil) }),
            (404, "404 page not found\n", { _ = try await self.transport.putNote(self.note, baseRevision: nil) }),
            (405, "Method Not Allowed\n", { _ = try await self.transport.deleteNote(id: self.note.id, deletedRevision: nil) }),
            (404, "404 page not found\n", { _ = try await self.transport.deleteNote(id: self.note.id, deletedRevision: nil) }),
            (405, "Method Not Allowed\n", {
                try await self.transport.putBlob(noteID: self.note.id, sha256: self.digest, data: Data([1]))
            }),
            (405, "Method Not Allowed\n", {
                _ = try await self.transport.handoff(noteID: self.note.id, request: request)
            }),
            (405, "Method Not Allowed\n", { _ = try await self.transport.handoffs(noteID: self.note.id) }),
        ]
        for (index, (status, body, call)) in calls.enumerated() {
            respond(status, body)
            do {
                try await call()
                XCTFail("call \(index) should have failed")
            } catch {
                XCTAssertEqual(error as? NotesTransportError, .hostTooOld, "call \(index)")
            }
        }
        let message = try XCTUnwrap(NotesTransportError.hostTooOld.errorDescription)
        XCTAssertEqual(message, "This host's Base is too old for notes. Notes need Base 0.4 or later.")
        XCTAssertFalse(NotesTransportError.hostTooOld.isTransient, "asking an old daemon again changes nothing")

        // Where a 0.4 daemon answers 404 itself, it keeps its meaning.
        respond(404, "not found\n")
        let absent = try await transport.getNote(id: note.id)
        XCTAssertNil(absent)
        respond(404, "not found\n")
        do {
            try await transport.putBlob(noteID: note.id, sha256: digest, data: Data([1]))
            XCTFail("expected an error")
        } catch {
            XCTAssertEqual(error as? NotesTransportError, .http(status: 404, message: "not found"))
        }
    }

    func testIdentifiersThatWouldChangeTheRouteAreRefusedBeforeAnyRequest() async {
        for bad in ["../sessions", "a/b", "", "0B0E7F3A-6F0E-4C58-9D0E-3B1F6F1C2A10?x=1"] {
            do {
                _ = try await transport.getNote(id: bad)
                XCTFail("expected \(bad) to be refused")
            } catch {
                XCTAssertTrue(error is URLError)
            }
        }
        XCTAssertTrue(StubProtocol.seen.isEmpty)
    }

    // MARK: What a write says about the revision it started from

    func testAPutStatesTheRevisionItStartedFromOnlyWhenGiven() async throws {
        for _ in 0..<3 { respond(200, #"{"ok":true,"note":\#(try noteJSON(revision: 2)),"missing":[]}"#) }
        _ = try await transport.putNote(note, baseRevision: 1)
        _ = try await transport.putNote(note, baseRevision: 0)
        _ = try await transport.putNote(note, baseRevision: nil)
        XCTAssertEqual(StubProtocol.seen.map(\.baseRevision), ["1", "0", nil])
        XCTAssertEqual(StubProtocol.seen.map(\.deletedRevision), [nil, nil, nil])
    }

    func testADeletionStatesTheDeletedRevisionAndReadsTheNoteTheDaemonKept() async throws {
        respond(409, #"{"ok":false,"error":"a newer revision is stored","note":\#(try noteJSON(revision: 5))}"#)
        respond(200, #"{"ok":true}"#)
        respond(409, #"{"ok":false,"error":"busy"}"#)

        guard case .keptNewer(let kept) = try await transport.deleteNote(id: note.id, deletedRevision: 2) else {
            return XCTFail("expected the note the daemon kept")
        }
        XCTAssertEqual(kept.revision, 5)
        let deleted = try await transport.deleteNote(id: note.id, deletedRevision: nil)
        XCTAssertEqual(deleted, .deleted)
        do {
            _ = try await transport.deleteNote(id: note.id, deletedRevision: 2)
            XCTFail("expected an error")
        } catch {
            XCTAssertEqual(error as? NotesTransportError, .http(status: 409, message: "busy"))
        }
        XCTAssertEqual(StubProtocol.seen.map(\.deletedRevision), ["2", nil, "2"])
        XCTAssertEqual(StubProtocol.seen.map(\.method), ["DELETE", "DELETE", "DELETE"])
    }

    // MARK: A host that drops what it does not know

    private var pictured: Note {
        var pictured = note
        pictured.pages[0].lineSpacing = 31.5
        pictured.pages[0].pictures = [NotePagePicture(
            id: "7c1f0f0e-52a5-4f1f-8a8c-5b1b0c9d2e11", sha256: digest,
            x: 12.25, y: 40, width: 300, height: 200.5, rotation: 15
        )]
        return pictured
    }

    private func putAnswer(echoing echo: Note) throws -> String {
        #"{"ok":true,"note":\#(String(decoding: try NoteJSON.encode(echo), as: UTF8.self)),"missing":[]}"#
    }

    func testAnEchoThatLostPhotosRulingOrPaperColorIsNotCountedAsStored() async throws {
        let sent = pictured
        var withoutPictures = sent
        withoutPictures.pages[0].pictures = []
        var withoutSpacing = sent
        withoutSpacing.pages[0].lineSpacing = 0
        for echo in [withoutPictures, withoutSpacing] {
            respond(200, try putAnswer(echoing: echo))
            do {
                _ = try await transport.putNote(sent, baseRevision: 1)
                XCTFail("a note the host stripped counted as stored")
            } catch {
                XCTAssertEqual(error as? NotesTransportError, .pageFeaturesUnsupported)
            }
        }
        // A host that says it keeps paper colors and then answers without one.
        var tinted = sent
        tinted.pages[0].paperColor = .blue
        respond(200, #"{"notes":2}"#)
        respond(200, try putAnswer(echoing: sent))
        do {
            _ = try await transport.putNote(tinted, baseRevision: 1)
            XCTFail("a note the host stripped counted as stored")
        } catch {
            XCTAssertEqual(error as? NotesTransportError, .pageFeaturesUnsupported)
        }

        // Everything kept: other differences in the echo are not a loss.
        var echo = sent
        echo.updated = sent.updated.addingTimeInterval(0.5)
        echo.device = "as the host spells it"
        respond(200, try putAnswer(echoing: echo))
        let result = try await transport.putNote(sent, baseRevision: 1)
        XCTAssertEqual(result, .stored(missing: []))

        let message = try XCTUnwrap(NotesTransportError.pageFeaturesUnsupported.errorDescription)
        XCTAssertTrue(message.contains("too old"), message)
        XCTAssertTrue(message.contains("photos, ruling or paper color"), message)
        XCTAssertTrue(message.contains("kept on this device"), message)
        XCTAssertFalse(NotesTransportError.pageFeaturesUnsupported.isTransient, "asking an old daemon again changes nothing")
    }

    @MainActor
    func testANoteAnOldHostStripsStaysUnsyncedOnTheDeviceAndSaysWhy() async throws {
        let library = try NotesLibrary(root: makeTemporaryRoot(self), device: "ipad")
        let engine = NotesSyncEngine(
            library: library, transport: transport, host: "old", retry: SleepRecorder().policy(maxAttempts: 1)
        )
        let photo = Data("a photo".utf8)
        var edit = try library.createNote(title: "With a photo")
        edit.pages[0].pictures = [NotePagePicture(sha256: NoteDigest.sha256(photo), x: 10, y: 20, width: 300, height: 200)]
        let note = try library.commit(edit, blobs: [NoteDigest.sha256(photo): photo])
        var stripped = note
        stripped.pages[0].pictures = []
        respond(200, #"{"notes":[]}"#)
        respond(200, try putAnswer(echoing: stripped))

        await engine.sync()
        XCTAssertEqual(StubProtocol.seen.map(\.method), ["GET", "PUT"])
        XCTAssertEqual(
            engine.states[note.id], .failed(NotesSyncEngine.message(NotesTransportError.pageFeaturesUnsupported))
        )
        XCTAssertNil(library.syncedRevision(noteID: note.id, host: "old"), "the host does not hold the note as it is")
        XCTAssertEqual(library.note(id: note.id), note)
        XCTAssertEqual(library.blob(noteID: note.id, digest: NoteDigest.sha256(photo)), photo)
    }

    // MARK: Notes with numbers no client writes

    func testANoteIsReadInPageIndexOrderAndRefusedWithAnImpossibleRevision() async throws {
        var shuffled = note
        shuffled.pages += [NotePage(), NotePage()]
        let ids = shuffled.pages.map(\.id)
        shuffled.pages[0].index = 5
        shuffled.pages[1].index = 2
        shuffled.pages[2].index = .max
        var huge = note
        huge.revision = 1 << 60
        let hugeJSON = String(decoding: try NoteJSON.encode(huge), as: UTF8.self)
        respond(200, String(decoding: try NoteJSON.encode(shuffled), as: UTF8.self))
        respond(200, hugeJSON)
        respond(409, #"{"ok":false,"error":"stale revision","note":\#(hugeJSON)}"#)

        let read = try await transport.getNote(id: note.id)
        XCTAssertEqual(read?.pages.map(\.id), [ids[1], ids[0], ids[2]])
        XCTAssertEqual(read?.pages.map(\.index), [0, 1, 2])
        do {
            _ = try await transport.getNote(id: note.id)
            XCTFail("expected the note to be refused")
        } catch {
            XCTAssertEqual(error as? NotesLibraryError, .invalidRevision(1 << 60))
        }
        do {
            _ = try await transport.putNote(note, baseRevision: 1)
            XCTFail("expected the daemon's note to be refused")
        } catch {
            XCTAssertEqual(error as? NotesLibraryError, .invalidRevision(1 << 60))
        }
    }
}
