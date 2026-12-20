import XCTest
@testable import BaseNotes

final class NoteModelTests: XCTestCase {
    private func object(_ data: Data) throws -> [String: Any] {
        try XCTUnwrap(JSONSerialization.jsonObject(with: data) as? [String: Any])
    }

    func testNoteEncodesTheContractKeysAndTimestamps() throws {
        var note = Note(
            id: "0b0e7f3a-6f0e-4c58-9d0e-3b1f6f1c2a10", title: "Plan",
            created: Date(timeIntervalSince1970: 1_800_000_000),
            updated: Date(timeIntervalSince1970: 1_800_000_060.25),
            revision: 7, device: "iPad", text: "# Heading",
            pages: [NotePage(id: "1b0e7f3a-6f0e-4c58-9d0e-3b1f6f1c2a11", paper: .grid)]
        )
        note.pages[0].drawingSHA256 = String(repeating: "a", count: 64)
        note.pages[0].imageSHA256 = String(repeating: "b", count: 64)
        note.pages[0].recognizedText = "hello"

        let json = try object(NoteJSON.encode(note))
        XCTAssertEqual(Set(json.keys), ["id", "title", "created", "updated", "revision", "device", "text", "pages"])
        XCTAssertEqual(json["created"] as? String, "2027-01-15T08:00:00.000Z")
        XCTAssertEqual(json["updated"] as? String, "2027-01-15T08:01:00.250Z")
        XCTAssertEqual(json["revision"] as? Int, 7)
        let page = try XCTUnwrap((json["pages"] as? [[String: Any]])?.first)
        XCTAssertEqual(
            Set(page.keys),
            ["id", "index", "paper", "width", "height", "drawing_sha256", "image_sha256", "recognized_text"]
        )
        XCTAssertEqual(page["paper"] as? String, "grid")
        XCTAssertEqual(page["drawing_sha256"] as? String, String(repeating: "a", count: 64))
        XCTAssertEqual(page["recognized_text"] as? String, "hello")

        XCTAssertEqual(try NoteJSON.decode(Note.self, from: NoteJSON.encode(note)), note)
    }

    func testPaperColorIsOptionalOnTheWireAndPreservedWhenUnfamiliar() throws {
        let page = NotePage(paper: .grid)
        for color in NotePaperColor.allCases {
            var tinted = page
            tinted.paperColor = color
            let data = try NoteJSON.encode(tinted)
            XCTAssertEqual(try object(data)["paper_color"] as? String, color == .white ? nil : color.rawValue)
            XCTAssertEqual(try NoteJSON.decode(NotePage.self, from: data), tinted)
            XCTAssertEqual(tinted == page, color == .white)
        }
        let data = Data(#"{"id":"p","paper_color":"future-color"}"#.utf8)
        var future = try NoteJSON.decode(NotePage.self, from: data)
        XCTAssertEqual(future.paperColor, .white)
        future.recognizedText = "unrelated edit"
        XCTAssertEqual(try object(NoteJSON.encode(future))["paper_color"] as? String, "future-color")
        future.paperColor = .white
        XCTAssertNil(try object(NoteJSON.encode(future))["paper_color"])
    }

    func testDecodesWhatTheGoDaemonEmits() throws {
        // Whole seconds, nanoseconds, a null page list and a null handoff.
        let json = """
        {"notes":[{"id":"0b0e7f3a-6f0e-4c58-9d0e-3b1f6f1c2a10","title":"A","created":"2026-11-20T09:18:25Z",
        "updated":"2026-11-20T09:18:25.123456789Z","revision":3,"device":"mini","page_count":2,
        "preview_text":"hi","cover_image_sha256":"","last_handoff":null}]}
        """
        struct Envelope: Decodable { var notes: [NoteSummary] }
        let summary = try XCTUnwrap(NoteJSON.decode(Envelope.self, from: Data(json.utf8)).notes.first)
        XCTAssertEqual(summary.pageCount, 2)
        XCTAssertNil(summary.lastHandoff)
        XCTAssertEqual(summary.updated.timeIntervalSince(summary.created), 0.123, accuracy: 0.0001)

        let note = try NoteJSON.decode(Note.self, from: Data("""
        {"id":"0b0e7f3a-6f0e-4c58-9d0e-3b1f6f1c2a10","title":"A","created":"2026-11-20T09:18:25Z",
        "updated":"2026-11-20T10:18:25+01:00","revision":1,"device":"","text":"","pages":null}
        """.utf8))
        XCTAssertEqual(note.pages, [])
        XCTAssertEqual(note.updated, note.created, "a numeric offset names the same instant")
        XCTAssertThrowsError(try NoteJSON.decode(Note.self, from: Data("""
        {"id":"x","title":"","created":"yesterday","updated":"2026-11-20T09:18:25Z","revision":1}
        """.utf8)))
    }

    func testHandoffRequestTargetsEncodeAsTheContractUnion() throws {
        let existing = HandoffRequest(id: "h1", revision: 4, instruction: "do it", target: .session("chat-9"))
        let existingJSON = try object(NoteJSON.encode(existing))
        XCTAssertEqual(existingJSON["target"] as? [String: String], ["session": "chat-9"])
        XCTAssertEqual(existingJSON["revision"] as? Int, 4)

        let create = HandoffRequest(
            id: "h2", revision: 4, instruction: "do it",
            target: .create(HandoffNewSession(name: "Notes", agent: .claude, dir: "/work", model: "opus"))
        )
        let target = try XCTUnwrap(try object(NoteJSON.encode(create))["target"] as? [String: Any])
        XCTAssertEqual(
            target["create"] as? [String: String],
            ["name": "Notes", "agent": "claude", "dir": "/work", "model": "opus"]
        )
        XCTAssertEqual(try NoteJSON.decode(HandoffRequest.self, from: NoteJSON.encode(create)), create)
        XCTAssertEqual(try NoteJSON.decode(HandoffRequest.self, from: NoteJSON.encode(existing)), existing)
    }

    func testHandoffDecodesSnakeCaseFields() throws {
        let handoff = try NoteJSON.decode(Handoff.self, from: Data("""
        {"id":"h1","note_id":"n1","revision":2,"created":"2026-11-20T09:18:25Z","state":"failed",
        "error":"send refused","session":"c1","session_name":"Fix build","bundle":"/s/notes/n1/handoffs/h1"}
        """.utf8))
        XCTAssertEqual(handoff.noteID, "n1")
        XCTAssertEqual(handoff.state, .failed)
        XCTAssertEqual(handoff.sessionName, "Fix build")
        XCTAssertEqual(handoff.error, "send refused")
    }

    func testPreviewPrefersTypedTextAndFallsBackToHandwriting() {
        var note = Note(text: "  ", pages: [NotePage(recognizedText: "ink one"), NotePage(recognizedText: "ink two")])
        XCTAssertEqual(note.previewText, "ink one\nink two")
        note.text = String(repeating: "é", count: 400)
        XCTAssertEqual(note.previewText.count, 280)
        XCTAssertEqual(NoteSummary(note: note).pageCount, 2)
    }

    func testIdentifiersAndTruncation() {
        XCTAssertTrue(NoteID.isValid(NoteID.make()))
        XCTAssertFalse(NoteID.isValid(UUID().uuidString), "uppercase is not canonical")
        XCTAssertFalse(NoteID.isValid("../../etc/passwd"))
        XCTAssertFalse(NoteDigest.isValid(String(repeating: "A", count: 64)))
        XCTAssertEqual(NoteDigest.sha256(Data("abc".utf8)),
                       "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad")
        XCTAssertEqual(NoteID.derived(from: "a", salt: "b"), NoteID.derived(from: "a", salt: "b"))
        XCTAssertNotEqual(NoteID.derived(from: "a", salt: "b"), NoteID.derived(from: "a", salt: "c"))
        XCTAssertTrue(NoteID.isValid(NoteID.derived(from: "a", salt: "b")))
        // Four bytes fit one two-byte character and a half; the half is dropped.
        XCTAssertEqual("aéé".truncatedUTF8(maximumBytes: 4), "aé")
    }

    func testANoteFromOutsideIsPutInPageIndexOrderOrRefusedForImpossibleNumbers() throws {
        var note = Note(title: "Shuffled", pages: [NotePage(), NotePage(), NotePage(), NotePage()])
        let ids = note.pages.map(\.id)
        note.pages[0].index = 5
        note.pages[1].index = 2
        note.pages[2].index = .max
        note.pages[3].index = 2
        let ordered = try note.sanitized()
        XCTAssertEqual(ordered.pages.map(\.id), [ids[1], ids[3], ids[0], ids[2]], "pages sharing an index keep their order")
        XCTAssertEqual(ordered.pages.map(\.index), [0, 1, 2, 3])
        XCTAssertEqual(try ordered.sanitized(), ordered)
        // The same for the JSON a daemon or a file holds.
        XCTAssertEqual(try NoteJSON.decode(Note.self, from: NoteJSON.encode(note)).sanitized(), ordered)

        note.revision = 1 << 53
        XCTAssertEqual(try note.sanitized().revision, 1 << 53)
        for revision in [-1, (1 << 53) + 1, 1 << 60, Int.max] {
            note.revision = revision
            XCTAssertThrowsError(try note.sanitized()) {
                XCTAssertEqual($0 as? NotesLibraryError, .invalidRevision(revision))
            }
        }
        note.revision = 1
        note.pages = (0...NoteLimits.maximumPages).map { _ in NotePage() }
        XCTAssertThrowsError(try note.sanitized()) {
            XCTAssertEqual($0 as? NotesLibraryError, .tooManyPages(NoteLimits.maximumPages + 1))
        }
    }

    func testAnEchoIsCheckedForEachPagesPicturesLineSpacingAndColorOnly() {
        let picture = NotePagePicture(
            sha256: String(repeating: "ab", count: 32), x: 12.25, y: 40, width: 300, height: 200.5
        )
        let sent = Note(title: "Sent", pages: [
            NotePage(lineSpacing: 31.5), NotePage(paperColor: .pink), NotePage(pictures: [picture]), NotePage(),
        ])

        // Pages are matched by id; whatever else differs does not count.
        var echo = sent
        echo.pages.reverse()
        echo.title = "Renamed"
        echo.updated = sent.updated.addingTimeInterval(1)
        echo.pages[0].recognizedText = "read on the host"
        XCTAssertTrue(sent.pageFeaturesSurvive(in: echo))

        for index in 0..<3 {
            var stripped = sent
            stripped.pages[index] = NotePage(id: sent.pages[index].id)
            XCTAssertFalse(sent.pageFeaturesSurvive(in: stripped), "page \(index)")
        }
        var moved = sent
        moved.pages[2].pictures[0].x += 1
        XCTAssertFalse(sent.pageFeaturesSurvive(in: moved))

        // An absent page kept nothing, which only matters when it had something.
        var shorter = sent
        shorter.pages.removeLast()
        XCTAssertTrue(sent.pageFeaturesSurvive(in: shorter))
        shorter.pages.removeFirst()
        XCTAssertFalse(sent.pageFeaturesSurvive(in: shorter))
        XCTAssertFalse(sent.pageFeaturesSurvive(in: nil))
        XCTAssertTrue(Note(title: "Plain").pageFeaturesSurvive(in: nil))
    }
}
