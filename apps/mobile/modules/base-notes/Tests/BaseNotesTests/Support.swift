import Foundation
import PencilKit
import XCTest
@testable import BaseNotes

/// A library in a fresh temporary directory, removed when the test ends.
func makeTemporaryRoot(_ test: XCTestCase) -> URL {
    let root = FileManager.default.temporaryDirectory
        .appendingPathComponent("BaseNotesTests-\(UUID().uuidString)", isDirectory: true)
    test.addTeardownBlock { try? FileManager.default.removeItem(at: root) }
    return root
}

/// A drawing with one straight pen stroke.
func makeDrawing(
    from start: CGPoint = CGPoint(x: 100, y: 200),
    to end: CGPoint = CGPoint(x: 400, y: 200),
    width: CGFloat = 10
) -> PKDrawing {
    let ink = PKInk(.pen, color: .black)
    let points = (0...20).map { step -> PKStrokePoint in
        let t = CGFloat(step) / 20
        return PKStrokePoint(
            location: CGPoint(x: start.x + (end.x - start.x) * t, y: start.y + (end.y - start.y) * t),
            timeOffset: TimeInterval(step) * 0.01,
            size: CGSize(width: width, height: width),
            opacity: 1, force: 1, azimuth: 0, altitude: .pi / 2
        )
    }
    let path = PKStrokePath(controlPoints: points, creationDate: Date(timeIntervalSince1970: 0))
    return PKDrawing(strokes: [PKStroke(ink: ink, path: path)])
}

extension Note {
    /// A copy whose first page carries ink made of `seed`, with the blobs
    /// that back it.
    func inked(_ seed: String, recognized: String = "") -> (note: Note, blobs: [String: Data]) {
        var note = self
        let drawing = Data("drawing-\(seed)".utf8)
        let image = Data("image-\(seed)".utf8)
        note.pages[0].drawingSHA256 = NoteDigest.sha256(drawing)
        note.pages[0].imageSHA256 = NoteDigest.sha256(image)
        note.pages[0].recognizedText = recognized
        return (note, [note.pages[0].drawingSHA256: drawing, note.pages[0].imageSHA256: image])
    }
}

/// An in-memory daemon that follows the Notes API rules the client relies
/// on: revision checks, `missing` blobs, tombstones and idempotent handoffs.
final class FakeDaemon: NotesTransport, @unchecked Sendable {
    private let lock = NSLock()
    private var _notes: [String: Note] = [:]
    private var _blobs: [String: [String: Data]] = [:]
    private var _deleted: [String: Date] = [:]
    private var _handoffs: [String: [Handoff]] = [:]
    private var _log: [String] = []
    private var _handoffRequests: [HandoffRequest] = []
    private var _failures: [String: [Error]] = [:]
    private var _offline = false
    private var _handoffRefusals: [HandoffResult] = []
    private var _handoffState: Handoff.State = .sent
    private var _putBaseRevisions: [Int?] = []
    private var _deletedRevisions: [Int?] = []
    private var _gates: [String: CallGate] = [:]

    var notes: [String: Note] { lock.withLock { _notes } }
    var log: [String] { lock.withLock { _log } }
    var handoffRequests: [HandoffRequest] { lock.withLock { _handoffRequests } }
    /// The `baseRevision` of every note put, in order.
    var putBaseRevisions: [Int?] { lock.withLock { _putBaseRevisions } }
    /// The `deletedRevision` of every deletion asked for, in order.
    var deletedRevisions: [Int?] { lock.withLock { _deletedRevisions } }
    var offline: Bool {
        get { lock.withLock { _offline } }
        set { lock.withLock { _offline = newValue } }
    }
    /// The state the next recorded handoffs get.
    var handoffState: Handoff.State {
        get { lock.withLock { _handoffState } }
        set { lock.withLock { _handoffState = newValue } }
    }

    func calls(_ prefix: String) -> [String] { log.filter { $0.hasPrefix(prefix) } }
    func blobs(_ noteID: String) -> [String: Data] { lock.withLock { _blobs[noteID] ?? [:] } }

    /// The next calls of `operation` ("put", "list", "delete", "handoff", …)
    /// throw these errors, one each.
    func fail(_ operation: String, with errors: [Error]) {
        lock.withLock { _failures[operation, default: []] += errors }
    }

    /// The next handoff calls are answered with these refusals, one each.
    func refuseHandoff(with results: [HandoffResult]) {
        lock.withLock { _handoffRefusals += results }
    }

    /// Stores a note as if another device had put it.
    func seed(_ note: Note, blobs: [String: Data] = [:]) {
        lock.withLock {
            _notes[note.id] = note
            _blobs[note.id, default: [:]].merge(blobs) { _, new in new }
        }
    }

    func dropBlob(_ noteID: String, _ digest: String) {
        lock.withLock { _blobs[noteID]?[digest] = nil }
    }

    /// Deletes a note as if another device had, at `date`.
    func remoteDelete(_ id: String, at date: Date) {
        lock.withLock {
            _notes[id] = nil
            _blobs[id] = nil
            _deleted[id] = date
        }
    }

    /// Forgets everything, as a daemon restored from nothing would.
    func wipe() {
        lock.withLock {
            _notes = [:]
            _blobs = [:]
            _deleted = [:]
        }
    }

    /// The next call of `operation` that gets past `fail` and `offline`
    /// waits, before it reads or changes anything, until the returned gate
    /// is opened.
    func hold(_ operation: String) -> CallGate {
        let gate = CallGate()
        lock.withLock { _gates[operation] = gate }
        return gate
    }

    private func enter(_ operation: String, _ detail: String) async throws {
        let gate: CallGate? = try lock.withLock {
            _log.append("\(operation) \(detail)")
            if _offline { throw URLError(.notConnectedToInternet) }
            if var queue = _failures[operation], !queue.isEmpty {
                let error = queue.removeFirst()
                _failures[operation] = queue
                throw error
            }
            return _gates.removeValue(forKey: operation)
        }
        await gate?.pass()
    }

    func listNotes() async throws -> [NoteSummary] {
        try await enter("list", "")
        return lock.withLock {
            _notes.values.sorted { $0.updated > $1.updated }
                .map { NoteSummary(note: $0, lastHandoff: _handoffs[$0.id]?.first) }
        }
    }

    func getNote(id: String) async throws -> Note? {
        try await enter("get", id)
        return lock.withLock { _notes[id] }
    }

    func putNote(_ note: Note, baseRevision: Int?) async throws -> NotePutResult {
        try await enter("put", "\(note.id) r\(note.revision)")
        return lock.withLock {
            _putBaseRevisions.append(baseRevision)
            if let deleted = _deleted[note.id] {
                guard note.updated > deleted else { return .deleted }
                _deleted[note.id] = nil
            }
            if let stored = _notes[note.id] {
                if note.revision < stored.revision { return .conflict(stored) }
                if note.revision == stored.revision, note != stored { return .conflict(stored) }
                // A newer revision is taken only over the one it started from.
                if note.revision > stored.revision, let baseRevision, baseRevision != stored.revision {
                    return .conflict(stored)
                }
            }
            _notes[note.id] = note
            let held = _blobs[note.id] ?? [:]
            return .stored(missing: note.blobDigests.filter { held[$0] == nil })
        }
    }

    func putBlob(noteID: String, sha256: String, data: Data) async throws {
        try await enter("putBlob", "\(noteID) \(sha256)")
        try lock.withLock {
            guard _notes[noteID] != nil else { throw NotesTransportError.http(status: 404, message: "no note") }
            guard NoteDigest.sha256(data) == sha256 else {
                throw NotesTransportError.http(status: 400, message: "hash mismatch")
            }
            _blobs[noteID, default: [:]][sha256] = data
        }
    }

    func getBlob(noteID: String, sha256: String) async throws -> Data? {
        try await enter("getBlob", "\(noteID) \(sha256)")
        return lock.withLock { _blobs[noteID]?[sha256] }
    }

    func deleteNote(id: String, deletedRevision: Int?) async throws -> NoteDeleteResult {
        try await enter("delete", id)
        return lock.withLock {
            _deletedRevisions.append(deletedRevision)
            // An edit another device made after the deleted revision stays.
            if let deletedRevision, let stored = _notes[id], stored.revision > deletedRevision {
                return .keptNewer(stored)
            }
            _notes[id] = nil
            _blobs[id] = nil
            _deleted[id] = Date()
            return .deleted
        }
    }

    func handoff(noteID: String, request: HandoffRequest) async throws -> HandoffResult {
        lock.withLock { _handoffRequests.append(request) }
        try await enter("handoff", "\(noteID) \(request.id)")
        return lock.withLock {
            if !_handoffRefusals.isEmpty { return _handoffRefusals.removeFirst() }
            guard let note = _notes[noteID] else { return .revisionMismatch(stored: 0) }
            if note.revision != request.revision { return .revisionMismatch(stored: note.revision) }
            let held = _blobs[noteID] ?? [:]
            let missing = note.pages.map(\.imageSHA256).filter { !$0.isEmpty && held[$0] == nil }
            if !missing.isEmpty { return .missingBlobs(missing) }
            if let done = _handoffs[noteID]?.first(where: { $0.id == request.id && $0.state == .sent }) {
                return .recorded(done)
            }
            var session = "chat-new"
            var name = "new"
            switch request.target {
            case .session(let id): (session, name) = (id, "Session \(id)")
            case .create(let create): name = create.name
            }
            let handoff = Handoff(
                id: request.id, noteID: noteID, revision: request.revision,
                created: Date(timeIntervalSince1970: 1_800_000_000 + Double(_handoffs[noteID]?.count ?? 0)),
                state: _handoffState, error: _handoffState == .failed ? "session is busy" : "",
                session: session, sessionName: name, bundle: "/state/notes/\(noteID)/handoffs/\(request.id)"
            )
            _handoffs[noteID, default: []].removeAll { $0.id == request.id }
            _handoffs[noteID, default: []].insert(handoff, at: 0)
            return .recorded(handoff)
        }
    }

    func handoffs(noteID: String) async throws -> [Handoff] {
        try await enter("handoffs", noteID)
        return lock.withLock { _handoffs[noteID] ?? [] }
    }
}

/// Keeps one call to the fake daemon waiting until the test lets it go on,
/// so a test can change the library while a request is in flight.
final class CallGate: @unchecked Sendable {
    private let lock = NSLock()
    private var arrived = false
    private var opened = false
    private var watchers: [CheckedContinuation<Void, Never>] = []
    private var call: CheckedContinuation<Void, Never>?

    /// The gated call: says it is here, then waits for `open`.
    fileprivate func pass() async {
        let waiting: [CheckedContinuation<Void, Never>] = lock.withLock {
            arrived = true
            let current = watchers
            watchers = []
            return current
        }
        for watcher in waiting { watcher.resume() }
        await withCheckedContinuation { (continuation: CheckedContinuation<Void, Never>) in
            let isOpen: Bool = lock.withLock {
                if !opened { call = continuation }
                return opened
            }
            if isOpen { continuation.resume() }
        }
    }

    /// Returns once the gated call is waiting.
    func arrival() async {
        await withCheckedContinuation { (continuation: CheckedContinuation<Void, Never>) in
            let isHere: Bool = lock.withLock {
                if !arrived { watchers.append(continuation) }
                return arrived
            }
            if isHere { continuation.resume() }
        }
    }

    /// Lets the gated call go on.
    func open() {
        let waiting: CheckedContinuation<Void, Never>? = lock.withLock {
            opened = true
            let held = call
            call = nil
            return held
        }
        waiting?.resume()
    }
}

/// Records the waits a retry policy asks for instead of sleeping.
final class SleepRecorder: @unchecked Sendable {
    private let lock = NSLock()
    private var _delays: [TimeInterval] = []
    var delays: [TimeInterval] { lock.withLock { _delays } }
    func record(_ delay: TimeInterval) { lock.withLock { _delays.append(delay) } }

    func policy(maxAttempts: Int = 3) -> NotesRetryPolicy {
        NotesRetryPolicy(maxAttempts: maxAttempts, baseDelay: 1, maxDelay: 30) { [self] in record($0) }
    }
}
