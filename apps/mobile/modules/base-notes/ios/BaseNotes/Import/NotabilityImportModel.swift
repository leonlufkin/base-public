import Foundation

/// The folder the owner drops Notability notes into, and where they go once
/// imported:
///
///     Documents/Notability Import/                     *.nbn folders waiting
///     Documents/Notability Import/Imported/            notes already imported
///     Documents/Notability Import/.import-state.json   notes that failed
///
/// On iPad the app's Documents folder shows in Files and in Finder.
public enum NotabilityInbox {
    public static let folderName = "Notability Import"
    public static let importedFolderName = "Imported"

    /// The inbox of this app, nil where the app has no Documents folder of
    /// its own to offer (on a Mac that folder is the user's).
    public static var standard: URL? {
        #if os(iOS)
        FileManager.default.urls(for: .documentDirectory, in: .userDomainMask).first?
            .appendingPathComponent(folderName, isDirectory: true)
        #else
        nil
        #endif
    }

    /// Creates the inbox and its `Imported` folder when they are absent.
    static func prepare(_ inbox: URL) throws {
        try FileManager.default.createDirectory(
            at: inbox.appendingPathComponent(importedFolderName, isDirectory: true),
            withIntermediateDirectories: true)
    }

    /// The `.nbn` folders directly inside `directory`, by name.
    static func noteFolders(in directory: URL) -> [URL] {
        let entries = (try? FileManager.default.contentsOfDirectory(
            at: directory, includingPropertiesForKeys: nil, options: [])) ?? []
        return entries.filter(NotabilityReader.isNoteFolder)
            .sorted { $0.lastPathComponent.localizedStandardCompare($1.lastPathComponent) == .orderedAscending }
    }

    /// Moves an imported note folder into `Imported`, under a name no
    /// folder there has yet.
    @discardableResult
    static func moveToImported(_ folder: URL, inbox: URL) throws -> URL {
        let imported = inbox.appendingPathComponent(importedFolderName, isDirectory: true)
        try FileManager.default.createDirectory(at: imported, withIntermediateDirectories: true)
        let name = folder.deletingPathExtension().lastPathComponent
        var destination = imported.appendingPathComponent(folder.lastPathComponent, isDirectory: true)
        var copy = 2
        while FileManager.default.fileExists(atPath: destination.path) {
            destination = imported.appendingPathComponent("\(name) \(copy).\(folder.pathExtension)", isDirectory: true)
            copy += 1
        }
        try FileManager.default.moveItem(at: folder, to: destination)
        return destination
    }

    /// Imports one note folder and, when it came from `inbox`, files it
    /// under `Imported`. Returns the sentence the library shows; a note
    /// that fails stays where it is and is remembered as failed.
    static func run(_ folder: URL, library: NotesLibrary, inbox: URL?) -> (text: String, isError: Bool) {
        let signature = inbox.map { begin(folder, inbox: $0) }
        do {
            let result = try library.importNotability(folder: folder)
            guard let inbox, let signature else { return (result.summary, false) }
            finish(folder, inbox: inbox, signature: signature, failure: nil)
            do {
                try moveToImported(folder, inbox: inbox)
                return (result.summary, false)
            } catch {
                return ("\(result.summary). Its folder could not be moved to \(importedFolderName): \(describe(error))", true)
            }
        } catch {
            let reason = describe(error)
            if let inbox, let signature { finish(folder, inbox: inbox, signature: signature, failure: reason) }
            return (notImported(folder, reason), true)
        }
    }

    /// The sentence shown for a note that was not imported.
    static func notImported(_ folder: URL, _ reason: String) -> String {
        "“\(folder.deletingPathExtension().lastPathComponent)” was not imported. \(reason)"
    }

    static func describe(_ error: Error) -> String {
        (error as? LocalizedError)?.errorDescription ?? error.localizedDescription
    }

    // MARK: What the inbox remembers

    /// What a scan found waiting in an inbox.
    struct Waiting {
        struct Failed: Equatable {
            var folder: URL
            var reason: String
        }

        /// Folders to import now, by name.
        var folders: [URL] = []
        /// Folders left alone because they failed and have not changed
        /// since, whose failure was not yet shown since the app started.
        var failed: [Failed] = []
    }

    /// What this run of the app knows about its inboxes, by `key`.
    private final class Launch: @unchecked Sendable {
        /// Guards the two sets and every change to a state file.
        let lock = NSLock()
        /// Folders being imported right now.
        var running: Set<String> = []
        /// Failed folders whose failure was shown.
        var shown: Set<String> = []
    }

    private static let launch = Launch()

    /// One name for a folder of `inbox`, however its URL was come by.
    static func key(_ name: String, in inbox: URL) -> String {
        inbox.appendingPathComponent(name).path
    }

    /// Sorts the folders waiting in `inbox` into those to import now and
    /// those that failed before and have not changed since. An import the
    /// state file names as running, when none is, was cut short by the app
    /// stopping: its note counts as failed, so a note that stops the app is
    /// not imported again at every launch.
    static func waiting(in inbox: URL) -> Waiting {
        launch.lock.withLock {
            var state = NotabilityInboxState.load(inbox: inbox)
            let loaded = state
            if let stopped = state.importing, !launch.running.contains(key(stopped.name, in: inbox)) {
                state.failed[stopped.name] = NotabilityInboxState.Failure(
                    signature: stopped.signature, reason: NotabilityInboxState.stoppedReason)
                state.importing = nil
            }
            let folders = noteFolders(in: inbox)
            // A folder that left the inbox has nothing to be remembered for.
            let names = Set(folders.map(\.lastPathComponent))
            state.failed = state.failed.filter { names.contains($0.key) }
            var waiting = Waiting()
            for folder in folders {
                let name = folder.lastPathComponent
                let id = key(name, in: inbox)
                if launch.running.contains(id) { continue }
                guard let failure = state.failed[name] else {
                    waiting.folders.append(folder)
                    continue
                }
                if failure.signature != NotabilityInboxState.signature(of: folder) {
                    state.failed[name] = nil
                    waiting.folders.append(folder)
                } else if launch.shown.insert(id).inserted {
                    waiting.failed.append(Waiting.Failed(folder: folder, reason: failure.reason))
                }
            }
            if state != loaded { state.save(inbox: inbox) }
            return waiting
        }
    }

    /// Records that `folder` is being imported, before the import starts.
    /// Returns the folder's signature at that moment.
    static func begin(_ folder: URL, inbox: URL) -> String {
        let name = folder.lastPathComponent
        let signature = NotabilityInboxState.signature(of: folder)
        launch.lock.withLock {
            var state = NotabilityInboxState.load(inbox: inbox)
            state.importing = NotabilityInboxState.Running(name: name, signature: signature)
            state.save(inbox: inbox)
            launch.running.insert(key(name, in: inbox))
        }
        return signature
    }

    /// Records how the import of `folder` ended: `failure` says why it
    /// failed, nil that the note was imported.
    static func finish(_ folder: URL, inbox: URL, signature: String, failure: String?) {
        let name = folder.lastPathComponent
        let id = key(name, in: inbox)
        launch.lock.withLock {
            var state = NotabilityInboxState.load(inbox: inbox)
            if state.importing?.name == name { state.importing = nil }
            state.failed[name] = failure.map { NotabilityInboxState.Failure(signature: signature, reason: $0) }
            state.save(inbox: inbox)
            launch.running.remove(id)
            // The failed import is shown as it ends, which is this launch's
            // one mention of it.
            if failure == nil { launch.shown.remove(id) } else { launch.shown.insert(id) }
        }
    }

    /// Forgets what this run of the app knows, as starting the app again
    /// does. The state files stay.
    static func startNewLaunch() {
        launch.lock.withLock {
            launch.running.removeAll()
            launch.shown.removeAll()
        }
    }
}

/// What an inbox remembers from one launch to the next, in a hidden file
/// inside it: the notes that failed, so a scan does not try them again until
/// they change, and the note being imported, so one that stops the app is
/// not tried again when the app starts.
struct NotabilityInboxState: Codable, Equatable {
    struct Failure: Codable, Equatable {
        /// `signature(of:)` of the folder when it failed.
        var signature: String
        var reason: String
    }

    struct Running: Codable, Equatable {
        var name: String
        var signature: String
    }

    /// Notes that failed, by folder name.
    var failed: [String: Failure] = [:]
    var importing: Running?

    static let fileName = ".import-state.json"
    static let stoppedReason = "Base stopped while importing this note. "
        + "Pick it with Import from Notability to try again."
    /// A larger file is not one written here.
    private static let maximumBytes = 1 << 20

    /// The state stored in `inbox`. A missing or damaged file reads as
    /// nothing remembered: every waiting note is then tried.
    static func load(inbox: URL) -> NotabilityInboxState {
        let url = inbox.appendingPathComponent(fileName)
        guard let data = try? NotabilityReader.file(url, limit: maximumBytes, name: fileName),
              let state = try? NoteJSON.decode(NotabilityInboxState.self, from: data) else {
            return NotabilityInboxState()
        }
        return state
    }

    /// Replaces the stored state in one rename; with nothing to remember
    /// the file is removed. A state that cannot be written is forgotten.
    func save(inbox: URL) {
        let url = inbox.appendingPathComponent(Self.fileName)
        guard !failed.isEmpty || importing != nil else {
            try? FileManager.default.removeItem(at: url)
            return
        }
        guard let data = try? NoteJSON.encode(self) else { return }
        try? NoteFiles.writeAtomically(data, to: url)
    }

    /// Size and modification time of the folder's `Session.plist`: cheap to
    /// read, and different once the note is exported or copied again.
    static func signature(of folder: URL) -> String {
        let path = folder.appendingPathComponent("Session.plist").path
        guard let attributes = try? FileManager.default.attributesOfItem(atPath: path),
              let size = (attributes[.size] as? NSNumber)?.int64Value,
              let modified = attributes[.modificationDate] as? Date else { return "absent" }
        return "\(size) \(modified.timeIntervalSinceReferenceDate)"
    }
}

/// Runs Notability imports for the library screen and holds what it says
/// about them. Imports run one at a time off the main thread.
@MainActor
public final class NotabilityImportModel: ObservableObject {
    /// One line shown in the library about a finished import.
    public struct Message: Identifiable, Equatable {
        /// The folder the message is about; a later import of the same
        /// folder replaces it.
        public let id: String
        public var text: String
        public var isError: Bool
    }

    @Published public private(set) var messages: [Message] = []
    /// Titles of the notes waiting or being imported, in order.
    @Published public private(set) var importing: [String] = []

    private let library: NotesLibrary
    private let inbox: URL?
    private let queue = DispatchQueue(label: "BaseNotes.NotabilityImport", qos: .userInitiated)
    /// Folders queued and not finished, so a second scan does not queue
    /// them again.
    private var pending: Set<String> = []

    public init(library: NotesLibrary, inbox: URL? = NotabilityInbox.standard) {
        self.library = library
        self.inbox = inbox
    }

    /// Imports every note waiting in the inbox and moves each imported one
    /// to `Imported`. A note that fails stays where it is; it is tried
    /// again once it changes, and until then is mentioned once each time
    /// the app starts.
    public func scanInbox() {
        guard let inbox else { return }
        let library = library
        queue.async { [weak self] in
            let waiting: NotabilityInbox.Waiting
            do {
                try NotabilityInbox.prepare(inbox)
                waiting = NotabilityInbox.waiting(in: inbox)
            } catch {
                let text = "The Notability Import folder cannot be created: \(NotabilityInbox.describe(error))"
                Task { @MainActor [weak self] in self?.show(Message(id: inbox.path, text: text, isError: true)) }
                return
            }
            Task { @MainActor [weak self] in
                guard let self else { return }
                for failed in waiting.failed {
                    self.show(Message(
                        id: NotabilityInbox.key(failed.folder.lastPathComponent, in: inbox),
                        text: NotabilityInbox.notImported(failed.folder, failed.reason),
                        isError: true))
                }
                self.enqueue(waiting.folders, library: library, movingInto: inbox)
            }
        }
    }

    /// Imports a folder the owner picked: the `.nbn` folder itself, or
    /// every `.nbn` folder directly inside it. A picked note is always
    /// tried, whatever the inbox remembers of it.
    public func importPicked(_ url: URL) {
        let scoped = url.startAccessingSecurityScopedResource()
        let folders = NotabilityReader.isNoteFolder(url) ? [url] : NotabilityInbox.noteFolders(in: url)
        if folders.isEmpty {
            show(Message(
                id: url.path,
                text: "“\(url.lastPathComponent)” is not a Notability note and has none directly inside it. "
                    + "A Notability note is a folder whose name ends in .nbn.",
                isError: true))
        }
        // A note picked out of the inbox itself is an inbox import: it is
        // filed under Imported and its earlier failure is forgotten.
        enqueue(folders, library: library, movingInto: folders.first.flatMap { ownInbox(holding: $0) })
        // Runs after the imports queued above.
        queue.async {
            if scoped { url.stopAccessingSecurityScopedResource() }
        }
    }

    /// Imports a PDF the owner picked as a new note, one page per PDF page.
    public func importPickedPDF(_ url: URL) {
        let id = url.path
        guard pending.insert(id).inserted else { return }
        let title = url.deletingPathExtension().lastPathComponent
        importing.append(title)
        let library = library
        queue.async { [weak self] in
            // A file picked from Files is readable only inside its scope.
            let scoped = url.startAccessingSecurityScopedResource()
            defer { if scoped { url.stopAccessingSecurityScopedResource() } }
            let message: Message
            do {
                let result = try library.importPDF(file: url)
                message = Message(id: id, text: result.summary, isError: result.pagesLeftOut > 0)
            } catch {
                message = Message(
                    id: id, text: "“\(title)” was not imported. \(NotabilityInbox.describe(error))", isError: true)
            }
            Task { @MainActor [weak self] in
                guard let self else { return }
                self.pending.remove(id)
                if let index = self.importing.firstIndex(of: title) { self.importing.remove(at: index) }
                self.show(message)
            }
        }
    }

    public func dismiss(_ message: Message) {
        messages.removeAll { $0.id == message.id }
    }

    /// The inbox, when `folder` lies directly inside it.
    private func ownInbox(holding folder: URL) -> URL? {
        guard let inbox else { return nil }
        let parent = folder.deletingLastPathComponent().resolvingSymlinksInPath().standardizedFileURL.path
        return parent == inbox.resolvingSymlinksInPath().standardizedFileURL.path ? inbox : nil
    }

    private func enqueue(_ folders: [URL], library: NotesLibrary, movingInto inbox: URL?) {
        for folder in folders {
            let id = inbox.map { NotabilityInbox.key(folder.lastPathComponent, in: $0) } ?? folder.path
            guard pending.insert(id).inserted else { continue }
            let title = folder.deletingPathExtension().lastPathComponent
            importing.append(title)
            queue.async { [weak self] in
                let outcome = NotabilityInbox.run(folder, library: library, inbox: inbox)
                let message = Message(id: id, text: outcome.text, isError: outcome.isError)
                Task { @MainActor [weak self] in
                    guard let self else { return }
                    self.pending.remove(id)
                    if let index = self.importing.firstIndex(of: title) { self.importing.remove(at: index) }
                    self.show(message)
                }
            }
        }
    }

    private func show(_ message: Message) {
        messages.removeAll { $0.id == message.id }
        messages.append(message)
    }
}
