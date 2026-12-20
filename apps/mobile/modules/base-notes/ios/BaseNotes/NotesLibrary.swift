import Foundation

/// Order of a note list.
public enum NoteSort: String, CaseIterable, Sendable {
    case updated, created, title
}

/// Record of a deleted note. It outlives the note so a sync does not bring
/// the note back from a daemon that has not heard of the deletion yet.
public struct NoteTombstone: Codable, Equatable, Sendable {
    public var id: String
    public var deleted: Date
    /// Hosts whose daemon still holds the note and must be told to delete it.
    public var pendingHosts: [String]
    /// The revision each of those hosts had acknowledged when the note was
    /// deleted, by host. A host that holds a newer one keeps it. Empty in a
    /// tombstone written before this was recorded.
    public var deletedRevisions: [String: Int]

    enum CodingKeys: String, CodingKey {
        case id, deleted
        case pendingHosts = "pending_hosts"
        case deletedRevisions = "deleted_revisions"
    }

    init(id: String, deleted: Date, pendingHosts: [String], deletedRevisions: [String: Int] = [:]) {
        self.id = id
        self.deleted = NoteTimestamp.normalized(deleted)
        self.pendingHosts = pendingHosts
        self.deletedRevisions = deletedRevisions
    }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        id = try c.decode(String.self, forKey: .id)
        deleted = try NoteTimestamp.decode(c, forKey: .deleted)
        pendingHosts = try c.decodeIfPresent([String].self, forKey: .pendingHosts) ?? []
        // Unreadable revisions must not cost the tombstone itself.
        deletedRevisions = (try? c.decodeIfPresent([String: Int].self, forKey: .deletedRevisions)) ?? [:]
    }

    public func encode(to encoder: Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(id, forKey: .id)
        try c.encode(NoteTimestamp.string(from: deleted), forKey: .deleted)
        try c.encode(pendingHosts, forKey: .pendingHosts)
        if !deletedRevisions.isEmpty { try c.encode(deletedRevisions, forKey: .deletedRevisions) }
    }
}

public enum NotesLibraryError: Error, LocalizedError, Equatable {
    case invalidID(String)
    case tooManyPages(Int)
    case textTooLarge(Int)
    case invalidBlob(String)
    case missingBlob(String)
    case invalidRevision(Int)

    public var errorDescription: String? {
        switch self {
        case .invalidID(let id): return "“\(id)” is not a note identifier."
        case .tooManyPages(let count):
            return "A note holds at most \(NoteLimits.maximumPages) pages; this one has \(count)."
        case .textTooLarge(let bytes):
            return "The typed text is \(bytes / 1024) KB; the limit is \(NoteLimits.maximumTextBytes / 1024) KB."
        case .invalidBlob(let digest): return "Page data does not match its checksum \(digest.prefix(12))."
        case .missingBlob(let digest): return "Page data \(digest.prefix(12)) is not stored on this device."
        case .invalidRevision(let revision): return "This note's revision number (\(revision)) is out of range."
        }
    }
}

/// What became of a change the sync engine decided on from a note it read
/// before a request to the daemon.
enum NoteReplacement: Equatable {
    /// Made. `copy` is the note that keeps the replaced one, when the caller
    /// asked for it.
    case done(copy: Note?)
    /// Not made and nothing stored: the library holds another revision by
    /// now, or the note was deleted or created here in the meantime. The
    /// next sync pass decides again.
    case stale
}

/// The notes stored on this device.
///
/// Layout under `root`:
///
///     notes/<id>/note.json            current revision
///     notes/<id>/note.previous.json   the revision before it
///     notes/<id>/sync.json            revision each daemon host acknowledged
///     notes/<id>/blobs/<sha256>       drawings and page images
///     tombstones/<id>.json            deleted notes
///
/// Every file is written to a temporary sibling and renamed into place, and
/// a note's blobs are on disk before the `note.json` that names them, so an
/// interrupted write leaves the previous revision complete. Blobs are named
/// by content: committing a stroke on one page writes that page's two blobs
/// and the small `note.json`, nothing else.
///
/// Methods are synchronous and safe to call from any thread.
public final class NotesLibrary: @unchecked Sendable {
    /// Posted (object: the library) after any change to the stored notes.
    public static let didChangeNotification = Notification.Name("BaseNotes.NotesLibrary.didChange")
    /// `userInfo` key of the id of the one note a change concerns; absent
    /// when it concerns several.
    static let changedNoteIDKey = "noteID"

    public let root: URL
    /// Name written into `Note.device` for revisions committed here.
    public let device: String

    private let lock = NSRecursiveLock()
    private let now: () -> Date
    private var notesByID: [String: Note] = [:]
    /// Title, typed text and recognized handwriting of a note, folded for
    /// search. Filled on first use, dropped wherever `notesByID` changes.
    private var searchTextByID: [String: String] = [:]
    private var noteChanges = 0
    private var syncedRevisions: [String: [String: Int]] = [:]
    private var tombstonesByID: [String: NoteTombstone] = [:]
    /// Lets a test interrupt a commit after the new revision is fully written
    /// but before it replaces the current one.
    var beforeNoteReplace: ((URL) throws -> Void)?

    /// Opens (creating if needed) the library at `root`. The app passes a
    /// directory in Application Support or its app group container.
    public convenience init(root: URL, device: String) throws {
        try self.init(root: root, device: device, now: Date.init)
    }

    init(root: URL, device: String, now: @escaping () -> Date) throws {
        self.root = root
        self.device = device
        self.now = now
        try NoteFiles.ensureDirectory(root)
        try NoteFiles.ensureDirectory(notesDirectory)
        try NoteFiles.ensureDirectory(tombstonesDirectory)
        load()
    }

    // MARK: Reading

    public func note(id: String) -> Note? {
        lock.withLock { notesByID[id] }
    }

    /// Notes matching `query`, ordered by `sort`. Every whitespace-separated
    /// term of the query must occur in the title, the typed text or the
    /// recognized handwriting, ignoring case and diacritics.
    public func notes(matching query: String = "", sort: NoteSort = .updated) -> [Note] {
        let terms = Self.folded(query).split(whereSeparator: \.isWhitespace).map(String.init)
        let matches: [Note] = lock.withLock {
            if terms.isEmpty { return Array(notesByID.values) }
            return notesByID.values.filter { note in
                let haystack = searchText(of: note)
                return terms.allSatisfy(haystack.contains)
            }
        }
        return matches.sorted { a, b in
            switch sort {
            case .updated:
                if a.updated != b.updated { return a.updated > b.updated }
            case .created:
                if a.created != b.created { return a.created > b.created }
            case .title:
                let order = a.displayTitle.localizedStandardCompare(b.displayTitle)
                if order != .orderedSame { return order == .orderedAscending }
                if a.updated != b.updated { return a.updated > b.updated }
            }
            return a.id < b.id
        }
    }

    /// Counts the changes to the stored notes: while it stands still, every
    /// list of notes is what it was.
    var changeCount: Int {
        lock.withLock { noteChanges }
    }

    public func blob(noteID: String, digest: String) -> Data? {
        guard NoteID.isValid(noteID), NoteDigest.isValid(digest) else { return nil }
        return try? Data(contentsOf: blobURL(noteID, digest))
    }

    public func hasBlob(noteID: String, digest: String) -> Bool {
        guard NoteID.isValid(noteID), NoteDigest.isValid(digest) else { return false }
        return FileManager.default.fileExists(atPath: blobURL(noteID, digest).path)
    }

    public func tombstone(id: String) -> NoteTombstone? {
        lock.withLock { tombstonesByID[id] }
    }

    public func tombstones() -> [NoteTombstone] {
        lock.withLock { tombstonesByID.values.sorted { $0.id < $1.id } }
    }

    /// The revision of the note that `host`'s daemon has acknowledged, nil
    /// when it never received the note.
    public func syncedRevision(noteID: String, host: String) -> Int? {
        lock.withLock { syncedRevisions[noteID]?[host] }
    }

    // MARK: Writing

    /// Creates a note with one empty page.
    @discardableResult
    public func createNote(title: String = "", paper: PaperStyle = .ruled) throws -> Note {
        let note = Note(title: title, created: now(), revision: 1, device: device, pages: [NotePage(paper: paper)])
        try lock.withLock { try store(note, replacing: nil) }
        notifyChanged(note.id)
        return note
    }

    /// Commits an edit: `note` is the content to store, built on the revision
    /// its `revision`/`updated`/`device` fields name, and `blobs` holds the
    /// page data it references that is not on disk yet, by SHA-256.
    ///
    /// Returns the stored note with its revision bumped. When the stored
    /// note moved on underneath the editor (a sync replaced it, or it was
    /// deleted), the edit is stored as a separate conflict copy instead and
    /// that copy is returned: no ink is discarded.
    @discardableResult
    public func commit(_ note: Note, blobs: [String: Data] = [:]) throws -> Note {
        try validate(note, blobs: blobs)
        let stored: Note = try lock.withLock {
            guard let current = notesByID[note.id] else {
                if tombstonesByID[note.id] != nil {
                    return try storeConflictCopy(of: note, blobs: blobs)
                }
                var first = note
                first.revision = max(1, note.revision)
                first.device = device
                first.renumberPages()
                try writeBlobs(blobs, noteID: first.id, referencedBy: first)
                try store(first, replacing: nil)
                return first
            }
            guard current.revision == note.revision, current.updated == note.updated,
                  current.device == note.device else {
                return try storeConflictCopy(of: note, blobs: blobs)
            }
            var next = note
            next.revision = current.revision + 1
            // `updated` strictly increases even when the clock does not, and
            // stays a whole millisecond: what is in memory equals what the
            // file and the wire hold.
            next.updated = NoteTimestamp.normalized(
                max(NoteTimestamp.normalized(now()), current.updated.addingTimeInterval(0.001)))
            next.device = device
            next.renumberPages()
            try writeBlobs(blobs, noteID: next.id, referencedBy: next)
            try store(next, replacing: current)
            return next
        }
        notifyChanged(stored.id)
        return stored
    }

    /// Stores `note` as a new note, or stores nothing and returns the note
    /// already held under its id. For an import, whose note may arrive from
    /// a daemon while it is being built.
    func commitUnlessPresent(_ note: Note, blobs: [String: Data] = [:]) throws -> (note: Note, wasPresent: Bool) {
        try lock.withLock {
            if let current = notesByID[note.id] { return (current, true) }
            return (try commit(note, blobs: blobs), false)
        }
    }

    /// Deletes a note and leaves a tombstone naming the hosts that hold it
    /// and the revision each had acknowledged.
    public func delete(id: String) throws {
        try lock.withLock {
            guard notesByID[id] != nil else { return }
            try remove(id, acknowledged: syncedRevisions[id] ?? [:])
        }
        notifyChanged(id)
    }

    // MARK: Sync support (used by NotesSyncEngine)

    func markSynced(noteID: String, host: String, revision: Int) throws {
        try lock.withLock { try recordSynced(noteID: noteID, host: host, revision: revision) }
        notifyChanged(noteID)
    }

    private func recordSynced(noteID: String, host: String, revision: Int) throws {
        guard notesByID[noteID] != nil else { return }
        var record = syncedRevisions[noteID] ?? [:]
        record[host] = revision
        try NoteFiles.writeAtomically(
            try NoteJSON.encode(record),
            to: noteDirectory(noteID).appendingPathComponent("sync.json")
        )
        syncedRevisions[noteID] = record
    }

    /// Stores the daemon's version of a note in place of `expected`, the
    /// note the caller found here when it decided to (nil: none), with
    /// `keepingCopy` after first keeping `expected` as a conflict copy. All
    /// of it happens in one step or, when the library holds anything else by
    /// now or the note was deleted here meanwhile, none of it (`.stale`): an
    /// edit saved while the caller waited for the daemon is never replaced.
    @discardableResult
    func install(
        remote: Note,
        blobs: [String: Data],
        host: String,
        replacing expected: Note?,
        keepingCopy: Bool = false
    ) throws -> NoteReplacement {
        let note = try remote.sanitized()
        try validate(note, blobs: blobs)
        return try replace(note.id, expected: expected, copyLabel: keepingCopy ? Self.conflictCopyLabel : nil) {
            try writeBlobs(blobs, noteID: note.id, referencedBy: note)
            try store(note, replacing: expected)
            try recordSynced(noteID: note.id, host: host, revision: note.revision)
        }
    }

    /// The note was deleted on `host`: removes it here and tells the other
    /// hosts that hold it, with `keepingCopy` after first keeping it as a
    /// "recovered" note. `expected` is the note the caller offered the
    /// daemon; when the library holds another revision by now, nothing is
    /// removed (`.stale`).
    func removeDeletedRemotely(_ expected: Note, host: String, keepingCopy: Bool) throws -> NoteReplacement {
        try replace(expected.id, expected: expected, copyLabel: keepingCopy ? "recovered" : nil) {
            try remove(expected.id, acknowledged: (syncedRevisions[expected.id] ?? [:]).filter { $0.key != host })
        }
    }

    /// Makes `change` to note `id` when the library still holds `expected`
    /// for it and no deletion of it, after first keeping `expected` as a
    /// copy when `copyLabel` is given. One step under the lock, so nothing
    /// can be saved between the check and the change.
    private func replace(
        _ id: String,
        expected: Note?,
        copyLabel: String?,
        change: () throws -> Void
    ) throws -> NoteReplacement {
        var copy: Note?
        do {
            let made: Bool = try lock.withLock {
                guard notesByID[id] == expected, tombstonesByID[id] == nil else { return false }
                // The copy is complete on disk before the note it keeps goes.
                if let copyLabel, let expected {
                    copy = try storeConflictCopy(of: expected, blobs: [:], label: copyLabel)
                }
                try change()
                return true
            }
            guard made else { return .stale }
        } catch {
            // A copy stored before the failure is a new note all the same.
            if let copy { notifyChanged(copy.id) }
            throw error
        }
        notifyChanged(copy == nil ? id : nil)
        return .done(copy: copy)
    }

    func tombstoneDelivered(id: String, host: String) throws {
        try lock.withLock {
            guard var tombstone = tombstonesByID[id], tombstone.pendingHosts.contains(host) else { return }
            tombstone.pendingHosts.removeAll { $0 == host }
            tombstone.deletedRevisions[host] = nil
            try NoteFiles.writeAtomically(try NoteJSON.encode(tombstone), to: tombstoneURL(id))
            tombstonesByID[id] = tombstone
        }
    }

    /// The owner's deletion lost to a newer edit on another device: forgets
    /// it, so the next pull brings the note back.
    func removeTombstone(id: String) throws {
        try lock.withLock {
            guard tombstonesByID[id] != nil else { return }
            // The file goes first: a tombstone left on disk would delete the
            // returned note's directory at the next launch.
            let url = tombstoneURL(id)
            if FileManager.default.fileExists(atPath: url.path) { try FileManager.default.removeItem(at: url) }
            tombstonesByID[id] = nil
        }
    }

    // MARK: Internals

    private var notesDirectory: URL { root.appendingPathComponent("notes", isDirectory: true) }
    private var tombstonesDirectory: URL { root.appendingPathComponent("tombstones", isDirectory: true) }
    private func noteDirectory(_ id: String) -> URL {
        notesDirectory.appendingPathComponent(id, isDirectory: true)
    }
    private func blobsDirectory(_ id: String) -> URL {
        noteDirectory(id).appendingPathComponent("blobs", isDirectory: true)
    }
    private func blobURL(_ id: String, _ digest: String) -> URL {
        blobsDirectory(id).appendingPathComponent(digest)
    }
    private func tombstoneURL(_ id: String) -> URL {
        tombstonesDirectory.appendingPathComponent("\(id).json")
    }

    private static func folded(_ text: String) -> String {
        text.folding(options: [.caseInsensitive, .diacriticInsensitive], locale: nil)
    }

    /// Call with the lock held.
    private func searchText(of note: Note) -> String {
        if let cached = searchTextByID[note.id] { return cached }
        let text = Self.folded([note.title, note.text, note.recognizedText].joined(separator: "\n"))
        searchTextByID[note.id] = text
        return text
    }

    /// `noteID` names the one note the change concerns, nil when several.
    private func notifyChanged(_ noteID: String?) {
        var userInfo: [AnyHashable: Any]?
        if let noteID { userInfo = [Self.changedNoteIDKey: noteID] }
        NotificationCenter.default.post(name: Self.didChangeNotification, object: self, userInfo: userInfo)
    }

    private func load() {
        let files = FileManager.default
        for name in (try? files.contentsOfDirectory(atPath: tombstonesDirectory.path)) ?? [] {
            let url = tombstonesDirectory.appendingPathComponent(name)
            guard name.hasSuffix(".json"), let data = try? Data(contentsOf: url),
                  let tombstone = try? NoteJSON.decode(NoteTombstone.self, from: data),
                  NoteID.isValid(tombstone.id) else { continue }
            tombstonesByID[tombstone.id] = tombstone
        }
        NoteFiles.sweepTemporaryFiles(in: tombstonesDirectory)
        for id in (try? files.contentsOfDirectory(atPath: notesDirectory.path)) ?? [] where NoteID.isValid(id) {
            let directory = noteDirectory(id)
            if tombstonesByID[id] != nil {
                // A deletion interrupted after its tombstone was written.
                try? files.removeItem(at: directory)
                continue
            }
            NoteFiles.sweepTemporaryFiles(in: directory)
            NoteFiles.sweepTemporaryFiles(in: blobsDirectory(id))
            // The previous revision stands in when the current file is
            // unreadable; its blobs are kept for exactly this.
            let candidates = ["note.json", "note.previous.json"]
            guard let stored = candidates.lazy.compactMap({ name -> Note? in
                guard let data = try? Data(contentsOf: directory.appendingPathComponent(name)),
                      let note = try? NoteJSON.decode(Note.self, from: data), note.id == id else { return nil }
                return note
            }).first,
                // A note with numbers no client writes stays on disk as it
                // is, out of the library.
                let note = try? stored.sanitized() else { continue }
            notesByID[id] = note
            if let data = try? Data(contentsOf: directory.appendingPathComponent("sync.json")),
               let record = try? NoteJSON.decode([String: Int].self, from: data) {
                syncedRevisions[id] = record
            }
        }
    }

    private func validate(_ note: Note, blobs: [String: Data]) throws {
        guard NoteID.isValid(note.id) else { throw NotesLibraryError.invalidID(note.id) }
        guard note.pages.count <= NoteLimits.maximumPages else {
            throw NotesLibraryError.tooManyPages(note.pages.count)
        }
        guard note.text.utf8.count <= NoteLimits.maximumTextBytes else {
            throw NotesLibraryError.textTooLarge(note.text.utf8.count)
        }
        for page in note.pages {
            guard NoteID.isValid(page.id) else { throw NotesLibraryError.invalidID(page.id) }
        }
        for (digest, data) in blobs {
            guard NoteDigest.isValid(digest), NoteDigest.sha256(data) == digest else {
                throw NotesLibraryError.invalidBlob(digest)
            }
        }
    }

    /// Writes the blobs `note` references and checks that every referenced
    /// blob is on disk afterwards, so `note.json` never names absent data.
    private func writeBlobs(
        _ blobs: [String: Data],
        noteID: String,
        referencedBy note: Note,
        fallbackNoteID: String? = nil
    ) throws {
        try NoteFiles.ensureDirectory(noteDirectory(noteID))
        try NoteFiles.ensureDirectory(blobsDirectory(noteID))
        for digest in note.blobDigests {
            guard NoteDigest.isValid(digest) else { throw NotesLibraryError.invalidBlob(digest) }
            let url = blobURL(noteID, digest)
            if FileManager.default.fileExists(atPath: url.path) { continue }
            if let data = blobs[digest] ?? fallbackNoteID.flatMap({ blob(noteID: $0, digest: digest) }) {
                try NoteFiles.writeAtomically(data, to: url)
            } else {
                throw NotesLibraryError.missingBlob(digest)
            }
        }
    }

    /// Replaces the stored note. The outgoing revision is kept as
    /// `note.previous.json` together with its blobs.
    private func store(_ note: Note, replacing previous: Note?) throws {
        let directory = noteDirectory(note.id)
        try NoteFiles.ensureDirectory(directory)
        try NoteFiles.ensureDirectory(blobsDirectory(note.id))
        if let previous {
            try NoteFiles.writeAtomically(
                try NoteJSON.encode(previous),
                to: directory.appendingPathComponent("note.previous.json")
            )
        }
        try NoteFiles.writeAtomically(
            try NoteJSON.encode(note),
            to: directory.appendingPathComponent("note.json"),
            beforeRename: beforeNoteReplace
        )
        notesByID[note.id] = note
        searchTextByID[note.id] = nil
        noteChanges &+= 1
        let keep = Set(note.blobDigests).union(previous?.blobDigests ?? [])
        for name in (try? FileManager.default.contentsOfDirectory(atPath: blobsDirectory(note.id).path)) ?? []
        where NoteDigest.isValid(name) && !keep.contains(name) {
            try? FileManager.default.removeItem(at: blobURL(note.id, name))
        }
    }

    private static let conflictCopyLabel = "conflict copy"

    /// Stores `note` as a new note beside the original. The copy's id is a
    /// function of the content, so repeating an interrupted conflict
    /// resolution does not multiply copies.
    private func storeConflictCopy(
        of note: Note,
        blobs: [String: Data],
        label: String = NotesLibrary.conflictCopyLabel
    ) throws -> Note {
        let content = NoteDigest.sha256(try NoteJSON.encode(note))
        let id = NoteID.derived(from: note.id, salt: "\(label)|\(content)")
        if let existing = notesByID[id] { return existing }
        var copy = note
        copy.id = id
        copy.title = "\(note.displayTitle) (\(label))"
        copy.revision = 1
        copy.updated = NoteTimestamp.normalized(now())
        copy.device = device
        // Page ids are derived too: a page keeps one identity per note.
        for i in copy.pages.indices {
            copy.pages[i].id = NoteID.derived(from: copy.pages[i].id, salt: id)
        }
        copy.renumberPages()
        tombstonesByID[id] = nil
        try? FileManager.default.removeItem(at: tombstoneURL(id))
        try writeBlobs(blobs, noteID: id, referencedBy: copy, fallbackNoteID: note.id)
        try store(copy, replacing: nil)
        return copy
    }

    /// `acknowledged` is the revision each host that holds the note had
    /// acknowledged; those hosts are the ones to tell.
    private func remove(_ id: String, acknowledged: [String: Int]) throws {
        let tombstone = NoteTombstone(
            id: id, deleted: now(), pendingHosts: acknowledged.keys.sorted(), deletedRevisions: acknowledged
        )
        // Tombstone first: a crash before the directory is gone finishes the
        // deletion at the next launch instead of resurrecting the note.
        try NoteFiles.writeAtomically(try NoteJSON.encode(tombstone), to: tombstoneURL(id))
        tombstonesByID[id] = tombstone
        notesByID[id] = nil
        searchTextByID[id] = nil
        noteChanges &+= 1
        syncedRevisions[id] = nil
        try? FileManager.default.removeItem(at: noteDirectory(id))
    }
}
