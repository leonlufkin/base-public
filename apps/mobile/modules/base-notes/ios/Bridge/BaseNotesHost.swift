import Combine
import Foundation
import UIKit

/// The environment notes sync with, as JavaScript supplies it.
struct BaseNotesConnection: Equatable {
    /// Root of the notes API. It carries a short-lived access grant in its
    /// path, so it is never logged or shown.
    var baseURL: URL
    /// The environment's identifier: the key under which the library records
    /// what that server acknowledged. It outlives any one `baseURL`.
    var hostKey: String
    var hostName: String
}

/// What the native library view is given by JavaScript, bounded before any
/// of it is kept: thread names and folder paths come from a server.
struct BaseNotesInputs: Equatable {
    static let maximumSessions = 500
    static let maximumDirectories = 64
    static let maximumIdentifierBytes = 256
    static let maximumNameBytes = 256
    static let maximumPathBytes = 1024
    static let maximumURLBytes = 4096

    var connection: BaseNotesConnection?
    var deviceName = ""
    var sessions: [(id: String, name: String)] = []
    var directories: [String] = []

    static func == (a: BaseNotesInputs, b: BaseNotesInputs) -> Bool {
        a.connection == b.connection && a.deviceName == b.deviceName && a.directories == b.directories
            && a.sessions.count == b.sessions.count
            && zip(a.sessions, b.sessions).allSatisfy { $0.id == $1.id && $0.name == $1.name }
    }

    /// One line of display text within `maximumBytes`.
    static func label(_ text: String, maximumBytes: Int = maximumNameBytes) -> String {
        let line = String(text.prefix(maximumBytes)).components(separatedBy: .newlines).joined(separator: " ")
        return prefix(line.trimmingCharacters(in: .whitespaces), bytes: maximumBytes)
    }

    /// The longest prefix of `text` within `bytes` of UTF-8.
    private static func prefix(_ text: String, bytes: Int) -> String {
        var end = text.endIndex
        var size = text.utf8.count
        while size > bytes, end > text.startIndex {
            end = text.index(before: end)
            size = text[..<end].utf8.count
        }
        return String(text[..<end])
    }

    /// An identifier or path exactly as given, or nil when it is empty or
    /// too long to be one. It is sent back to the server, so it is never
    /// shortened into a different one.
    static func exact(_ text: String, maximumBytes: Int) -> String? {
        text.isEmpty || text.utf8.count > maximumBytes ? nil : text
    }

    static func connection(baseUrl: String, hostKey: String, hostName: String) -> BaseNotesConnection? {
        guard let key = exact(hostKey, maximumBytes: maximumIdentifierBytes),
              let address = exact(baseUrl, maximumBytes: maximumURLBytes),
              let url = URL(string: address), let scheme = url.scheme?.lowercased(),
              scheme == "https" || scheme == "http", url.host?.isEmpty == false else { return nil }
        let name = label(hostName)
        return BaseNotesConnection(baseURL: url, hostKey: key, hostName: name.isEmpty ? (url.host ?? key) : name)
    }

    static func sessions(_ list: [(id: String, name: String)]) -> [(id: String, name: String)] {
        var seen = Set<String>()
        var sessions: [(id: String, name: String)] = []
        for item in list.prefix(maximumSessions) {
            guard let id = exact(item.id, maximumBytes: maximumIdentifierBytes), seen.insert(id).inserted else { continue }
            let name = label(item.name)
            sessions.append((id, name.isEmpty ? "Untitled thread" : name))
        }
        return sessions
    }

    static func directories(_ list: [String]) -> [String] {
        var seen = Set<String>()
        return list.prefix(maximumDirectories).compactMap { path in
            guard let path = exact(path, maximumBytes: maximumPathBytes), seen.insert(path).inserted else { return nil }
            return path
        }
    }
}

/// Reports an expired or refused access grant: every request of the wrapped
/// transport that the server answers with HTTP 401 calls `onDenied`.
struct BaseNotesAccessTransport: NotesTransport {
    let wrapped: NotesTransport
    let onDenied: @Sendable () -> Void

    private func observing<T>(_ request: () async throws -> T) async throws -> T {
        do {
            return try await request()
        } catch let error as NotesTransportError {
            if case .http(status: 401, _) = error { onDenied() }
            throw error
        }
    }

    func listNotes() async throws -> [NoteSummary] {
        try await observing { try await wrapped.listNotes() }
    }

    func getNote(id: String) async throws -> Note? {
        try await observing { try await wrapped.getNote(id: id) }
    }

    func putNote(_ note: Note, baseRevision: Int?) async throws -> NotePutResult {
        try await observing { try await wrapped.putNote(note, baseRevision: baseRevision) }
    }

    func putBlob(noteID: String, sha256: String, data: Data) async throws {
        try await observing { try await wrapped.putBlob(noteID: noteID, sha256: sha256, data: data) }
    }

    func getBlob(noteID: String, sha256: String) async throws -> Data? {
        try await observing { try await wrapped.getBlob(noteID: noteID, sha256: sha256) }
    }

    func deleteNote(id: String, deletedRevision: Int?) async throws -> NoteDeleteResult {
        try await observing { try await wrapped.deleteNote(id: id, deletedRevision: deletedRevision) }
    }

    func handoff(noteID: String, request: HandoffRequest) async throws -> HandoffResult {
        try await observing { try await wrapped.handoff(noteID: noteID, request: request) }
    }

    func handoffs(noteID: String) async throws -> [Handoff] {
        try await observing { try await wrapped.handoffs(noteID: noteID) }
    }
}

/// The app's side of the notes library: the one `NotesEnvironment` of the
/// process, fed from the props of the mounted `BaseNotesLibraryView`.
///
/// The environment is shared, not made per view: two libraries over the
/// same directory would each keep their own idea of what is stored.
@MainActor
final class BaseNotesHost: NoteHandoffTargets {
    static let shared = BaseNotesHost()

    /// Seconds between two `onAccessDenied` events.
    static let accessDeniedInterval: TimeInterval = 10

    private(set) var environment: NotesEnvironment?
    private var inputs = BaseNotesInputs()
    /// The view whose events reach JavaScript: the one last put on screen.
    private weak var presenter: BaseNotesLibraryView?
    /// When `onAccessDenied` was last sent, on the system's uptime clock.
    private var accessDeniedSent: TimeInterval?
    /// The connection whose grant was refused while no view could say so.
    private var undeliveredDenial: BaseNotesConnection?

    /// The on-device library: `BaseNotes` in the app's Application Support.
    static var libraryRoot: URL {
        let support = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask).first
            ?? URL(fileURLWithPath: NSHomeDirectory(), isDirectory: true)
                .appendingPathComponent("Library/Application Support", isDirectory: true)
        return support.appendingPathComponent("BaseNotes", isDirectory: true)
    }

    /// Takes the props of `view` and returns the environment to show. The
    /// environment is made at the first call: the library writes the device
    /// name into every revision, so a later name applies from the next launch.
    func configure(_ next: BaseNotesInputs, from view: BaseNotesLibraryView) -> NotesEnvironment {
        presenter = view
        let previous = inputs
        inputs = next
        let environment = self.environment ?? makeEnvironment(deviceName: next.deviceName)
        self.environment = environment
        if previous.connection?.baseURL != next.connection?.baseURL
            || previous.connection?.hostKey != next.connection?.hostKey {
            undeliveredDenial = nil
            // A transport is made once per host key; the new address needs a new one.
            environment.resetConnections()
            environment.syncHostChanged()
        } else if previous != next {
            // Names and handoff targets are read when a view next draws.
            environment.objectWillChange.send()
        }
        return environment
    }

    /// `view` is on screen: its events are the ones JavaScript hears.
    func present(_ view: BaseNotesLibraryView) {
        presenter = view
        if let denied = undeliveredDenial, denied == inputs.connection { accessDenied(for: denied) }
    }

    private func makeEnvironment(deviceName: String) -> NotesEnvironment {
        let name = BaseNotesInputs.label(deviceName, maximumBytes: 128)
        return NotesEnvironment(
            libraryRoot: Self.libraryRoot,
            deviceName: name.isEmpty ? UIDevice.current.name : name,
            syncHost: { [weak self] in self?.inputs.connection?.hostKey },
            hostAvailability: { [weak self] in self?.inputs.connection == nil ? .noHostConnected : .available },
            transport: { [weak self] key in self?.transport(for: key) },
            dictation: nil,
            handoffTargets: self,
            openChat: { [weak self] session in self?.openThread(session) }
        )
    }

    private func transport(for hostKey: String) -> NotesTransport? {
        guard let connection = inputs.connection, connection.hostKey == hostKey else { return nil }
        return BaseNotesAccessTransport(wrapped: HTTPNotesTransport(baseURL: connection.baseURL)) { [weak self] in
            Task { @MainActor in self?.accessDenied(for: connection) }
        }
    }

    /// Asks JavaScript for a fresh connection, at most once per
    /// `accessDeniedInterval`. A refusal of an address that was replaced
    /// since is of no interest.
    private func accessDenied(for connection: BaseNotesConnection) {
        guard connection == inputs.connection else { return }
        guard let presenter, presenter.window != nil else {
            undeliveredDenial = connection
            return
        }
        let now = ProcessInfo.processInfo.systemUptime
        if let sent = accessDeniedSent, now - sent < Self.accessDeniedInterval { return }
        accessDeniedSent = now
        undeliveredDenial = nil
        presenter.onAccessDenied()
    }

    private func openThread(_ session: NoteHandoffSession) {
        guard !session.id.isEmpty, session.host == inputs.connection?.hostKey else { return }
        presenter?.onOpenThread(["threadId": session.id])
    }

    // MARK: NoteHandoffTargets

    func handoffSessions() async -> [NoteHandoffSession] {
        guard let connection = inputs.connection else { return [] }
        return inputs.sessions.map { NoteHandoffSession(id: $0.id, name: $0.name, host: connection.hostKey) }
    }

    /// The connected environment, when it has a project folder a thread can
    /// start in: the server starts a thread nowhere else.
    func handoffHosts() async -> [NoteHandoffHost] {
        guard let connection = inputs.connection, let first = inputs.directories.first else { return [] }
        return [NoteHandoffHost(
            id: connection.hostKey, name: connection.hostName,
            defaultDirectory: first, directories: inputs.directories
        )]
    }
}
