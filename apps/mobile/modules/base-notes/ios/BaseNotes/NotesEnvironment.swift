import Foundation

/// Everything the notes feature needs from the app, in one place. The app
/// builds one `NotesEnvironment` and passes it to `NotesLibraryView`:
///
///     let notes = NotesEnvironment(
///         libraryRoot: applicationSupport.appendingPathComponent("Notes"),
///         deviceName: "Leon's iPad",
///         syncHost: { store.homeHostKey },
///         transport: { key in store.origin(for: key).map { HTTPNotesTransport(baseURL: $0) } },
///         dictation: voiceAdapter,
///         handoffTargets: sessionListAdapter,
///         openChat: { session in store.open(chat: session.id, host: session.host) }
///     )
///     NotesLibraryView(environment: notes)
@MainActor
public final class NotesEnvironment: ObservableObject {
    /// The on-device store, or why it could not be opened.
    public let library: Result<NotesLibrary, Error>
    public let dictation: NoteDictationSource?
    public let handoffTargets: NoteHandoffTargets
    /// Opens the chat a note was handed to. `host` is the host key.
    public let openChat: (NoteHandoffSession) -> Void

    private let syncHost: () -> String?
    private let availability: () -> NotesHostAvailability
    private let transport: (String) -> NotesTransport?
    private var connections: [String: NoteHandoffConnection] = [:]

    /// - Parameters:
    ///   - libraryRoot: directory that holds the notes on this device
    ///     (Application Support or the app group container). Created if absent.
    ///   - deviceName: written into each revision committed here, so a
    ///     conflict copy says where it came from.
    ///   - syncHost: key of the daemon host notes sync to and are backed up
    ///     on, nil while there is none that can take them; sync is then
    ///     idle. Read at each sync.
    ///   - hostAvailability: whether any connected host can take notes.
    ///     The library and the handoff sheet explain it when none can.
    ///   - transport: the Notes API of a host key, nil when the app knows no
    ///     such host. Called once per host; call `resetConnections()` after
    ///     a host's address changes.
    ///   - dictation: speech to text for the typed pane and the handoff
    ///     instruction; nil hides the microphone buttons.
    ///   - handoffTargets: the sessions and hosts a note can be handed to.
    ///   - openChat: shows the session a note went to.
    public init(
        libraryRoot: URL,
        deviceName: String,
        syncHost: @escaping () -> String?,
        hostAvailability: @escaping () -> NotesHostAvailability = { .available },
        transport: @escaping (String) -> NotesTransport?,
        dictation: NoteDictationSource?,
        handoffTargets: NoteHandoffTargets,
        openChat: @escaping (NoteHandoffSession) -> Void
    ) {
        self.library = Result { try NotesLibrary(root: libraryRoot, device: deviceName) }
        self.syncHost = syncHost
        self.availability = hostAvailability
        self.transport = transport
        self.dictation = dictation
        self.handoffTargets = handoffTargets
        self.openChat = openChat
    }

    /// Whether any connected host can take notes right now.
    public var hostAvailability: NotesHostAvailability { availability() }

    /// The sync engine and transport of a host, nil when the host is unknown
    /// or the library is unavailable.
    public func connection(for host: String) -> NoteHandoffConnection? {
        if let connection = connections[host] { return connection }
        guard case .success(let library) = library, let transport = transport(host) else { return nil }
        let connection = NoteHandoffConnection(
            engine: NotesSyncEngine(library: library, transport: transport, host: host),
            transport: transport
        )
        connections[host] = connection
        return connection
    }

    /// The engine that syncs notes with the configured sync host.
    public var syncEngine: NotesSyncEngine? {
        syncHost().flatMap(connection(for:))?.engine
    }

    /// Syncs with the sync host; does nothing while none is configured.
    public func sync() async {
        await syncEngine?.sync()
    }

    /// Tells the views that `syncHost` now answers differently, and syncs
    /// with the new host.
    public func syncHostChanged() {
        objectWillChange.send()
        Task { await sync() }
    }

    /// Forgets the transports handed out so far, for when a host's address
    /// changed.
    public func resetConnections() {
        connections = [:]
    }
}

/// The notes grid: which notes it shows and the actions on them.
@MainActor
public final class NotesLibraryModel: ObservableObject {
    @Published public private(set) var notes: [Note] = []
    @Published public var query = "" { didSet { if query != oldValue { reload() } } }
    @Published public var sort: NoteSort = .updated { didSet { if sort != oldValue { reload() } } }
    @Published public private(set) var error: String?

    public let library: NotesLibrary
    private var observer: NSObjectProtocol?
    /// What `notes` was last computed from. The library also posts changes
    /// that leave the notes alone (a sync acknowledgement, one per synced
    /// note); those need no new search.
    private var shown: (query: String, sort: NoteSort, changeCount: Int)?

    public init(library: NotesLibrary) {
        self.library = library
        reload()
        // Sync and editors change the library from elsewhere.
        observer = NotificationCenter.default.addObserver(
            forName: NotesLibrary.didChangeNotification, object: library, queue: nil
        ) { [weak self] _ in
            Task { @MainActor [weak self] in self?.reload() }
        }
    }

    deinit {
        if let observer { NotificationCenter.default.removeObserver(observer) }
    }

    public func reload() {
        // Read before the notes: a change in between is then seen as new.
        let inputs = (query: query, sort: sort, changeCount: library.changeCount)
        if let shown, shown == inputs { return }
        let next = library.notes(matching: query, sort: sort)
        if next != notes { notes = next }
        shown = inputs
    }

    /// Creates a note and returns it for the caller to open.
    public func createNote() -> Note? {
        do {
            let note = try library.createNote()
            error = nil
            reload()
            return note
        } catch {
            self.error = NotesSyncEngine.message(error)
            return nil
        }
    }

    public func delete(_ noteID: String) {
        do {
            try library.delete(id: noteID)
            error = nil
        } catch {
            self.error = NotesSyncEngine.message(error)
        }
        reload()
    }
}
