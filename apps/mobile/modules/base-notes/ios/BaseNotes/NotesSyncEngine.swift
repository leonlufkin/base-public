import Foundation

/// Where a note stands relative to one daemon host.
public enum NoteSyncState: Equatable, Sendable {
    /// The daemon holds the current revision and its page data.
    case synced
    /// There are local changes the daemon has not acknowledged.
    case pending
    /// The last attempt failed; the next sync tries again.
    case failed(String)
}

/// How often and how patiently a request is repeated after a transient
/// failure (no connection, timeout, 5xx).
public struct NotesRetryPolicy: Sendable {
    public var maxAttempts: Int
    public var baseDelay: TimeInterval
    public var maxDelay: TimeInterval
    /// Waits between attempts; a test substitutes a recorder.
    public var sleep: @Sendable (TimeInterval) async throws -> Void

    public init(
        maxAttempts: Int = 4,
        baseDelay: TimeInterval = 1,
        maxDelay: TimeInterval = 30,
        sleep: @escaping @Sendable (TimeInterval) async throws -> Void = { seconds in
            try await Task.sleep(nanoseconds: UInt64(seconds * 1_000_000_000))
        }
    ) {
        self.maxAttempts = max(1, maxAttempts)
        self.baseDelay = baseDelay
        self.maxDelay = maxDelay
        self.sleep = sleep
    }

    /// Delay before the retry that follows failed attempt number `attempt`
    /// (counted from zero): doubling, capped.
    func delay(afterAttempt attempt: Int) -> TimeInterval {
        min(maxDelay, baseDelay * pow(2, Double(attempt)))
    }
}

public enum NotesSyncError: Error, LocalizedError, Equatable {
    case noteMissing
    case localBlobMissing(String)
    case remoteBlobMissing(String)
    case replacedByRemote(copyTitle: String)
    case deletedRemotely

    public var errorDescription: String? {
        switch self {
        case .noteMissing: return "The note is no longer on this device."
        case .localBlobMissing(let digest):
            return "Page data \(digest.prefix(12)) is missing on this device."
        case .remoteBlobMissing(let digest):
            return "The Base daemon does not hold page data \(digest.prefix(12)) yet."
        case .replacedByRemote(let copyTitle):
            return "This note was changed on another device. Your version is kept as “\(copyTitle)”."
        case .deletedRemotely: return "This note was deleted on another device."
        }
    }
}

/// Keeps the on-device library and one daemon host in step.
///
/// A sync pass sends deletions, pushes notes with local changes (the note,
/// then the blobs the daemon reports missing), pulls notes the device lacks
/// or holds an older revision of, and removes notes deleted elsewhere. When
/// the device and the daemon both changed a note, the daemon's version takes
/// the note's place and the device's version is kept beside it as a conflict
/// copy, so ink is never discarded.
@MainActor
public final class NotesSyncEngine: ObservableObject {
    /// Sync state of every note in the library, by note id.
    @Published public private(set) var states: [String: NoteSyncState] = [:]
    @Published public private(set) var isSyncing = false
    /// Why the last pass could not reach the daemon, nil after a pass that did.
    @Published public private(set) var lastError: String?

    /// Key under which the library records what this daemon acknowledged.
    public let host: String
    private let library: NotesLibrary
    private let transport: NotesTransport
    private let retry: NotesRetryPolicy
    private var failures: [String: String] = [:]
    private var running: Task<Void, Never>?
    private var rerun = false
    private var observer: NSObjectProtocol?

    public init(
        library: NotesLibrary,
        transport: NotesTransport,
        host: String,
        retry: NotesRetryPolicy = NotesRetryPolicy()
    ) {
        self.library = library
        self.transport = transport
        self.host = host
        self.retry = retry
        refreshStates()
        // An editor's commit or a deletion changes what is pending. A change
        // that names its note costs that note's state, not the library's.
        observer = NotificationCenter.default.addObserver(
            forName: NotesLibrary.didChangeNotification, object: library, queue: nil
        ) { [weak self] notification in
            let noteID = notification.userInfo?[NotesLibrary.changedNoteIDKey] as? String
            Task { @MainActor [weak self] in
                if let noteID { self?.refreshState(of: noteID) } else { self?.refreshStates() }
            }
        }
    }

    deinit {
        if let observer { NotificationCenter.default.removeObserver(observer) }
    }

    public func state(for noteID: String) -> NoteSyncState {
        guard let note = library.note(id: noteID) else { return .pending }
        return state(of: note)
    }

    /// Runs a sync pass. Calls made while a pass runs share it and cause one
    /// more pass afterwards, so a change committed mid-pass is not left behind.
    public func sync() async {
        if let running {
            rerun = true
            await running.value
            return
        }
        let task = Task { @MainActor [weak self] in
            repeat {
                self?.rerun = false
                await self?.pass()
            } while self?.rerun == true
        }
        running = task
        isSyncing = true
        await task.value
        running = nil
        isSyncing = false
    }

    /// Makes sure the daemon holds the note's current revision and returns
    /// that revision of the note. Throws when it cannot, including when the
    /// daemon's version replaced the local one.
    public func ensureSynced(noteID: String) async throws -> Note {
        if let running { await running.value }
        // A commit can land while the push is in flight; push again then.
        for _ in 0..<3 {
            guard let note = library.note(id: noteID) else { throw NotesSyncError.noteMissing }
            if library.syncedRevision(noteID: noteID, host: host) == note.revision {
                failures[noteID] = nil
                refreshState(of: noteID)
                return note
            }
            do {
                let copies = try await push(note, remote: nil)
                failures[noteID] = nil
                refreshState(of: noteID)
                copies.forEach(refreshState(of:))
                if let copy = copies.first.flatMap(library.note(id:)) {
                    throw NotesSyncError.replacedByRemote(copyTitle: copy.displayTitle)
                }
                if library.note(id: noteID) == nil { throw NotesSyncError.deletedRemotely }
            } catch let error as NotesSyncError {
                throw error
            } catch {
                failures[noteID] = Self.message(error)
                refreshState(of: noteID)
                throw error
            }
        }
        throw NotesSyncError.noteMissing
    }

    /// Recomputes `states`; called after library changes made outside a pass.
    public func refreshStates() {
        var next: [String: NoteSyncState] = [:]
        for note in library.notes() { next[note.id] = state(of: note) }
        failures = failures.filter { next[$0.key] != nil }
        if next != states { states = next }
    }

    /// `refreshStates` for one note, after a change that concerns only it.
    private func refreshState(of noteID: String) {
        let next = library.note(id: noteID).map(state(of:))
        if next == nil { failures[noteID] = nil }
        if states[noteID] != next { states[noteID] = next }
    }

    // MARK: Pass

    private func state(of note: Note) -> NoteSyncState {
        if isPending(note), let message = failures[note.id] { return .failed(message) }
        return isPending(note) ? .pending : .synced
    }

    private func isPending(_ note: Note) -> Bool {
        library.syncedRevision(noteID: note.id, host: host) != note.revision
    }

    private func pass() async {
        for tombstone in library.tombstones() where tombstone.pendingHosts.contains(host) {
            do {
                let deletedRevision = tombstone.deletedRevisions[host]
                let result = try await attempt {
                    try await self.transport.deleteNote(id: tombstone.id, deletedRevision: deletedRevision)
                }
                switch result {
                case .deleted:
                    try library.tombstoneDelivered(id: tombstone.id, host: host)
                case .keptNewer:
                    // Another device edited the note after the revision
                    // deleted here. The deletion gives way: without its
                    // tombstone the pull below brings the note back.
                    try library.removeTombstone(id: tombstone.id)
                }
            } catch {
                // Stays pending; the local tombstone keeps the note from
                // being pulled back in the meantime.
            }
        }

        let remote: [String: NoteSummary]
        do {
            let list = try await attempt { try await self.transport.listNotes() }
            remote = Dictionary(list.map { ($0.id, $0) }, uniquingKeysWith: { first, _ in first })
            lastError = nil
        } catch {
            // The daemon is unreachable: every waiting note shares the reason.
            let message = Self.message(error)
            lastError = message
            for note in library.notes() where isPending(note) { failures[note.id] = message }
            refreshStates()
            return
        }

        var handled = Set<String>()
        var queue = library.notes(sort: .updated).reversed().filter(isPending).map(\.id)
        while !queue.isEmpty {
            let id = queue.removeFirst()
            guard handled.insert(id).inserted, let note = library.note(id: id) else { continue }
            do {
                let copies = try await push(note, remote: remote[id])
                queue.append(contentsOf: copies)
                failures[id] = nil
                copies.forEach(refreshState(of:))
            } catch {
                failures[id] = Self.message(error)
            }
            refreshState(of: id)
        }

        for summary in remote.values.sorted(by: { $0.id < $1.id }) where !handled.contains(summary.id) {
            guard NoteID.isValid(summary.id), library.tombstone(id: summary.id) == nil else { continue }
            let local = library.note(id: summary.id)
            // A note committed during this pass is pending and was not
            // pushed: it waits for the next pass, where the push settles
            // which version stays, instead of being replaced here.
            if let local, summary.revision <= local.revision || isPending(local) { continue }
            do {
                if let stored = try await attempt({ try await self.transport.getNote(id: summary.id) }) {
                    _ = try await install(stored, replacing: local)
                }
                failures[summary.id] = nil
            } catch {
                if library.note(id: summary.id) != nil { failures[summary.id] = Self.message(error) }
            }
        }

        // A note this daemon acknowledged and no longer lists was deleted on
        // another device, or the daemon lost it. Offering it again tells the
        // two apart: the daemon answers 410 for a deleted note and stores a
        // lost one.
        for note in library.notes() where !handled.contains(note.id) && remote[note.id] == nil
            && library.syncedRevision(noteID: note.id, host: host) != nil {
            do {
                _ = try await push(note, remote: nil)
                failures[note.id] = nil
            } catch {
                failures[note.id] = Self.message(error)
            }
        }
        refreshStates()
    }

    /// Sends one note. Returns the ids of conflict copies it created, which
    /// are new notes that need a push of their own.
    private func push(_ note: Note, remote: NoteSummary?) async throws -> [String] {
        let synced = library.syncedRevision(noteID: note.id, host: host)
        // The daemon accepts any revision not lower than its own, so a note
        // edited on two devices could overwrite the other device's edit
        // without a 409. The daemon's revision differing from the one last
        // acknowledged here shows it moved on, whatever the numbers are.
        if let remote, remote.revision != synced, remote.revision != note.revision,
           let stored = try await attempt({ try await self.transport.getNote(id: note.id) }) {
            return try await keepBoth(local: note, stored: stored)
        }
        // The daemon checks the same thing itself when told which revision
        // this edit started from: the one it last acknowledged here, 0 when
        // it never held the note for this device.
        switch try await attempt({ try await self.transport.putNote(note, baseRevision: synced ?? 0) }) {
        case .stored(let missing):
            for digest in missing {
                guard let data = library.blob(noteID: note.id, digest: digest) else {
                    throw NotesSyncError.localBlobMissing(digest)
                }
                try await attempt {
                    try await self.transport.putBlob(noteID: note.id, sha256: digest, data: data)
                }
            }
            try library.markSynced(noteID: note.id, host: host, revision: note.revision)
            return []
        case .conflict(let stored):
            return try await keepBoth(local: note, stored: stored)
        case .deleted:
            // Unsynced edits made before the deletion survive as a new note.
            // A commit that landed during the request is not what the daemon
            // refused: the note then stays for the next pass.
            let outcome = try library.removeDeletedRemotely(note, host: host, keepingCopy: synced != note.revision)
            return Self.copies(of: outcome)
        }
    }

    private func keepBoth(local: Note, stored: Note) async throws -> [String] {
        if stored == local {
            try library.markSynced(noteID: local.id, host: host, revision: local.revision)
            return []
        }
        let unsynced = library.syncedRevision(noteID: local.id, host: host) != local.revision
        // A Notability note imported here and never edited is the note the
        // daemon holds under the same id, imported on another device first
        // and perhaps edited since: there is nothing of its own to keep.
        return try await install(
            stored, replacing: local,
            keepingCopy: unsynced && !NotabilityImporter.isUntouchedImport(local)
        )
    }

    /// Downloads the page data of the daemon's version, then stores it in
    /// place of `local`, the note this pass found on the device (nil: none),
    /// with `keepingCopy` beside a conflict copy of `local`. Returns the ids
    /// of the copies made. Stores nothing when the device's note changed
    /// during the downloads; it is pending then, and the next pass's push
    /// compares it with the daemon's version again.
    private func install(_ stored: Note, replacing local: Note?, keepingCopy: Bool = false) async throws -> [String] {
        // Refused before anything is downloaded or copied for it.
        let stored = try stored.sanitized()
        var blobs: [String: Data] = [:]
        for digest in stored.blobDigests where !library.hasBlob(noteID: stored.id, digest: digest) {
            let data = try await attempt {
                try await self.transport.getBlob(noteID: stored.id, sha256: digest)
            }
            guard let data else { throw NotesSyncError.remoteBlobMissing(digest) }
            blobs[digest] = data
        }
        let outcome = try library.install(
            remote: stored, blobs: blobs, host: host, replacing: local, keepingCopy: keepingCopy
        )
        return Self.copies(of: outcome)
    }

    private static func copies(of outcome: NoteReplacement) -> [String] {
        if case .done(let copy?) = outcome { return [copy.id] }
        return []
    }

    private func attempt<T: Sendable>(_ operation: @escaping @Sendable () async throws -> T) async throws -> T {
        var attempt = 0
        while true {
            do {
                return try await operation()
            } catch {
                guard Self.isTransient(error), attempt + 1 < retry.maxAttempts else { throw error }
                try await retry.sleep(retry.delay(afterAttempt: attempt))
                attempt += 1
            }
        }
    }

    private static func isTransient(_ error: Error) -> Bool {
        if error is CancellationError { return false }
        if let error = error as? NotesTransportError { return error.isTransient }
        if let error = error as? URLError { return error.code != .cancelled && error.code != .badURL }
        return false
    }

    static func message(_ error: Error) -> String {
        (error as? LocalizedError)?.errorDescription ?? error.localizedDescription
    }
}
