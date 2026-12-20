import Foundation

/// Outcome of `PUT /v1/notes/{id}`.
public enum NotePutResult: Equatable, Sendable {
    /// Stored. `missing` lists the page blobs the daemon still needs.
    case stored(missing: [String])
    /// Refused: the daemon holds a different version, returned here.
    case conflict(Note)
    /// Refused: the note was deleted on the daemon after this edit.
    case deleted
}

/// Outcome of `DELETE /v1/notes/{id}`.
public enum NoteDeleteResult: Equatable, Sendable {
    case deleted
    /// Refused: the daemon holds a revision newer than the one the owner
    /// deleted, returned here, and keeps it.
    case keptNewer(Note)
}

/// Outcome of `POST /v1/notes/{id}/handoff`.
public enum HandoffResult: Equatable, Sendable {
    /// The daemon recorded the handoff; its `state` is `sent` or `failed`.
    case recorded(Handoff)
    /// Refused until these page blobs are uploaded.
    case missingBlobs([String])
    /// Refused: the daemon holds another revision of the note.
    case revisionMismatch(stored: Int)
}

public enum NotesTransportError: Error, LocalizedError, Equatable {
    case http(status: Int, message: String)
    case invalidResponse(String)
    /// The daemon has no Notes API: it runs a Base from before 0.4.
    case hostTooOld
    case paperColorUnsupported
    /// The daemon stored the note without its pictures, line spacing or
    /// paper color: it runs a Base from before they existed.
    case pageFeaturesUnsupported

    public var errorDescription: String? {
        switch self {
        case .http(let status, let message):
            return message.isEmpty ? "The Base daemon answered HTTP \(status)." : message
        case .invalidResponse(let detail):
            return "The Base daemon sent an unreadable answer (\(detail))."
        case .hostTooOld:
            return "This host's Base is too old for notes. Notes need Base 0.4 or later."
        case .paperColorUnsupported:
            return "Update Base on this host to sync colored paper. Your note is kept on this device."
        case .pageFeaturesUnsupported:
            return "This host's Base is too old to keep this note's photos, ruling or paper color. "
                + "The note is kept on this device; update Base on the host to sync it."
        }
    }

    /// True for failures that a later identical request can get past.
    var isTransient: Bool {
        if case .http(let status, _) = self { return status >= 500 || status == 408 || status == 429 }
        return false
    }
}

/// The daemon's Notes API. `HTTPNotesTransport` is the real one; the app may
/// supply its own to route requests through its host connection.
public protocol NotesTransport: Sendable {
    func listNotes() async throws -> [NoteSummary]
    /// Nil when the daemon does not hold the note.
    func getNote(id: String) async throws -> Note?
    /// `baseRevision` is the revision of the note this daemon last
    /// acknowledged to this device, 0 when it never did; the daemon then
    /// refuses the write when it holds any other revision. Nil sends the
    /// note with no such check.
    func putNote(_ note: Note, baseRevision: Int?) async throws -> NotePutResult
    func putBlob(noteID: String, sha256: String, data: Data) async throws
    /// Nil when the daemon does not hold the blob.
    func getBlob(noteID: String, sha256: String) async throws -> Data?
    /// `deletedRevision` is the revision this daemon had acknowledged when
    /// the owner deleted the note; the daemon keeps a newer one. Nil deletes
    /// whatever it holds.
    func deleteNote(id: String, deletedRevision: Int?) async throws -> NoteDeleteResult
    func handoff(noteID: String, request: HandoffRequest) async throws -> HandoffResult
    /// Past handoffs of the note, newest first.
    func handoffs(noteID: String) async throws -> [Handoff]
}

/// `NotesTransport` over HTTP to a Base daemon.
public struct HTTPNotesTransport: NotesTransport {
    public let baseURL: URL
    private let session: URLSession

    /// - Parameters:
    ///   - baseURL: the daemon's origin, for example `http://mini:8737`.
    ///   - session: defaults to a memory-only session: note content is not
    ///     written to a URL cache.
    public init(baseURL: URL, session: URLSession? = nil) {
        self.baseURL = baseURL
        self.session = session ?? Self.defaultSession
    }

    private static let defaultSession: URLSession = {
        let configuration = URLSessionConfiguration.ephemeral
        configuration.requestCachePolicy = .reloadIgnoringLocalCacheData
        configuration.timeoutIntervalForRequest = 30
        configuration.waitsForConnectivity = false
        return URLSession(configuration: configuration)
    }()

    private static let paperColorVersion = 2
    private struct Health: Decodable { var notes: Int? }
    private struct NotesEnvelope: Decodable { var notes: [NoteSummary]? }
    private struct PutEnvelope: Decodable { var note: Note?; var missing: [String]? }
    private struct HandoffsEnvelope: Decodable { var handoffs: [Handoff]? }
    private struct HandoffEnvelope: Decodable {
        var handoff: Handoff?
        var missing: [String]?
        var revision: Int?
    }
    private struct ErrorEnvelope: Decodable { var error: String? }

    public func listNotes() async throws -> [NoteSummary] {
        let (data, status) = try await send("GET", "/v1/notes")
        guard status == 200 else { throw failure(status, data, alwaysServed: true) }
        return try decode(NotesEnvelope.self, data).notes ?? []
    }

    public func getNote(id: String) async throws -> Note? {
        let (data, status) = try await send("GET", "/v1/notes/\(try component(id))")
        if status == 404 { return nil }
        guard status == 200 else { throw failure(status, data) }
        return try decode(Note.self, data).sanitized()
    }

    public func putNote(_ note: Note, baseRevision: Int?) async throws -> NotePutResult {
        let path = "/v1/notes/\(try component(note.id))"
        // A v1 host silently discards paper_color and answers success. Do
        // not send it even a partial copy; ordinary notes need no probe.
        let colored = note.pages.contains(where: \.hasPaperColor)
        if colored {
            let (data, status) = try await send("GET", "/v1/health")
            guard status == 200 else { throw failure(status, data) }
            let version = try decode(Health.self, data).notes ?? 0
            guard version >= Self.paperColorVersion else { throw NotesTransportError.paperColorUnsupported }
        }
        var headers: [String: String] = [:]
        if let baseRevision { headers["Base-Notes-Base-Revision"] = String(baseRevision) }
        let (data, status) = try await send(
            "PUT", path, json: try NoteJSON.encode(note), headers: headers
        )
        switch status {
        case 200:
            let result = try decode(PutEnvelope.self, data)
            // A Base from before pictures, line spacing or paper color drops
            // them and answers success; its echo shows what it kept.
            guard note.pageFeaturesSurvive(in: result.note) else {
                throw NotesTransportError.pageFeaturesUnsupported
            }
            return .stored(missing: result.missing ?? [])
        case 409:
            guard let stored = try decode(PutEnvelope.self, data).note else { throw failure(status, data) }
            return .conflict(try stored.sanitized())
        case 410:
            return .deleted
        default:
            throw failure(status, data, alwaysServed: true)
        }
    }

    public func putBlob(noteID: String, sha256: String, data: Data) async throws {
        let path = "/v1/notes/\(try component(noteID))/blobs/\(try component(sha256))"
        let (body, status) = try await send("PUT", path, raw: data, timeout: 180)
        guard status == 200 else { throw failure(status, body) }
    }

    public func getBlob(noteID: String, sha256: String) async throws -> Data? {
        let path = "/v1/notes/\(try component(noteID))/blobs/\(try component(sha256))"
        let (data, status) = try await send("GET", path, timeout: 180)
        if status == 404 { return nil }
        guard status == 200 else { throw failure(status, data) }
        return data
    }

    public func deleteNote(id: String, deletedRevision: Int?) async throws -> NoteDeleteResult {
        var headers: [String: String] = [:]
        if let deletedRevision { headers["Base-Notes-Deleted-Revision"] = String(deletedRevision) }
        let (data, status) = try await send("DELETE", "/v1/notes/\(try component(id))", headers: headers)
        // Only a daemon that read the header answers 409, with the note it kept.
        if status == 409, let stored = try? decode(PutEnvelope.self, data).note { return .keptNewer(stored) }
        guard status == 200 else { throw failure(status, data, alwaysServed: true) }
        return .deleted
    }

    public func handoff(noteID: String, request: HandoffRequest) async throws -> HandoffResult {
        // Creating a session and delivering the first message takes the
        // daemon longer than an ordinary request.
        let (data, status) = try await send(
            "POST", "/v1/notes/\(try component(noteID))/handoff",
            json: try NoteJSON.encode(request), timeout: 180
        )
        switch status {
        case 200, 502:
            // 502 carries the handoff the daemon recorded as failed.
            guard let handoff = try? decode(HandoffEnvelope.self, data).handoff else {
                throw failure(status, data)
            }
            return .recorded(handoff)
        case 409:
            let envelope = try? decode(HandoffEnvelope.self, data)
            if let missing = envelope?.missing, !missing.isEmpty { return .missingBlobs(missing) }
            if let revision = envelope?.revision { return .revisionMismatch(stored: revision) }
            throw failure(status, data)
        default:
            throw failure(status, data)
        }
    }

    public func handoffs(noteID: String) async throws -> [Handoff] {
        let (data, status) = try await send("GET", "/v1/notes/\(try component(noteID))/handoffs")
        if status == 404 { return [] }
        guard status == 200 else { throw failure(status, data) }
        return try decode(HandoffsEnvelope.self, data).handoffs ?? []
    }

    /// Identifiers and digests go into the path; anything but their own
    /// alphabet would change which route the request reaches.
    private func component(_ value: String) throws -> String {
        guard NoteID.isValid(value) || NoteDigest.isValid(value) else { throw URLError(.badURL) }
        return value
    }

    private func send(
        _ method: String,
        _ path: String,
        json: Data? = nil,
        raw: Data? = nil,
        timeout: TimeInterval = 30,
        headers: [String: String] = [:]
    ) async throws -> (Data, Int) {
        var origin = baseURL.absoluteString
        while origin.hasSuffix("/") { origin.removeLast() }
        guard let url = URL(string: origin + path) else { throw URLError(.badURL) }
        var request = URLRequest(url: url)
        request.httpMethod = method
        request.timeoutInterval = timeout
        request.setValue("application/json", forHTTPHeaderField: "Accept")
        request.setValue(String(Self.paperColorVersion), forHTTPHeaderField: "Base-Notes-Version")
        for (field, value) in headers { request.setValue(value, forHTTPHeaderField: field) }
        if let json {
            request.httpBody = json
            request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        } else if let raw {
            request.httpBody = raw
            request.setValue("application/octet-stream", forHTTPHeaderField: "Content-Type")
        }
        let (data, response) = try await session.data(for: request)
        guard let http = response as? HTTPURLResponse else {
            throw NotesTransportError.invalidResponse("not HTTP")
        }
        return (data, http.statusCode)
    }

    private func decode<T: Decodable>(_ type: T.Type, _ data: Data) throws -> T {
        do {
            return try NoteJSON.decode(type, from: data)
        } catch {
            throw NotesTransportError.invalidResponse(String(describing: type))
        }
    }

    /// The daemon answers JSON `{"error":…}` for feature errors and plain
    /// text for simple ones.
    ///
    /// A daemon from before Base 0.4 has no notes routes and answers them
    /// with its router's bare "Method Not Allowed" or "404 page not found",
    /// which says nothing to the owner. A 0.4 daemon never answers 405 on a
    /// notes route, and never 404 on the routes marked `alwaysServed` (the
    /// list, a note PUT, a note DELETE); elsewhere 404 means the note or
    /// blob is absent and keeps that meaning.
    private func failure(_ status: Int, _ data: Data, alwaysServed: Bool = false) -> NotesTransportError {
        if status == 405 || (status == 404 && alwaysServed) { return .hostTooOld }
        let message = (try? NoteJSON.decode(ErrorEnvelope.self, from: data))?.error
            ?? String(decoding: data.prefix(512), as: UTF8.self)
        return .http(status: status, message: message.trimmingCharacters(in: .whitespacesAndNewlines))
    }
}
