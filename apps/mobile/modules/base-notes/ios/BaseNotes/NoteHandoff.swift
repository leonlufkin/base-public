import Foundation

/// A session the owner can hand a note to, supplied by the app.
public struct NoteHandoffSession: Hashable, Sendable {
    /// Chat id (or session name) on its host. Two hosts can use the same one.
    public var id: String
    public var name: String
    /// Key of the daemon host the session runs on, as understood by
    /// `NotesEnvironment`'s transport factory.
    public var host: String

    public init(id: String, name: String, host: String) {
        self.id = id
        self.name = name
        self.host = host
    }

    /// Identifies the session among the sessions of every host.
    public var key: String { "\(host)\n\(id)" }
}

/// A daemon host a new session can be created on.
public struct NoteHandoffHost: Identifiable, Hashable, Sendable {
    /// Host key, as understood by `NotesEnvironment`'s transport factory.
    public var id: String
    public var name: String
    /// Working directory offered for a new session.
    public var defaultDirectory: String
    /// The only working directories the host starts a session in. Empty
    /// when it takes any: the owner then types one.
    public var directories: [String]

    public init(id: String, name: String, defaultDirectory: String, directories: [String] = []) {
        self.id = id
        self.name = name
        self.defaultDirectory = defaultDirectory
        self.directories = directories
    }
}

/// What the handoff sheet offers as destinations. The app implements it from
/// its session list.
@MainActor
public protocol NoteHandoffTargets: AnyObject {
    /// Sessions that can receive a note, in the order to show them.
    func handoffSessions() async -> [NoteHandoffSession]
    /// Hosts a new session can be created on; the first is preselected.
    func handoffHosts() async -> [NoteHandoffHost]
}

/// What the owner filled into the handoff sheet.
public struct NoteHandoffDraft: Equatable, Sendable {
    public enum Mode: String, CaseIterable, Sendable { case existing, new }

    public var instruction = ""
    public var mode: Mode = .existing
    /// `NoteHandoffSession.key` of the chosen session.
    public var sessionKey: String?
    public var hostID: String?
    public var newName = ""
    public var agent: HandoffAgentKind = .omp
    public var directory = ""
    public var model = ""

    public init() {}

    public struct Destination: Equatable, Sendable {
        public var target: HandoffTarget
        public var host: String
    }

    public enum Problem: Error, LocalizedError, Equatable {
        case noInstruction, instructionTooLong, noSession, noHost, noName, noDirectory

        public var errorDescription: String? {
            switch self {
            case .noInstruction: return "Tell the agent what to do with the note."
            case .instructionTooLong:
                return "The instruction is longer than \(NoteLimits.maximumInstructionBytes / 1024) KB."
            case .noSession: return "Choose a session."
            case .noHost: return "Choose where the new session runs."
            case .noName: return "Name the new session."
            case .noDirectory: return "Give the new session a working directory."
            }
        }
    }

    public var trimmedInstruction: String {
        instruction.trimmingCharacters(in: .whitespacesAndNewlines)
    }

    /// Where the note goes, or what is still missing from the form.
    public func destination(
        sessions: [NoteHandoffSession],
        hosts: [NoteHandoffHost]
    ) -> Result<Destination, Problem> {
        if trimmedInstruction.isEmpty { return .failure(.noInstruction) }
        if trimmedInstruction.utf8.count > NoteLimits.maximumInstructionBytes {
            return .failure(.instructionTooLong)
        }
        switch mode {
        case .existing:
            guard let session = sessions.first(where: { $0.key == sessionKey }) else {
                return .failure(.noSession)
            }
            return .success(Destination(target: .session(session.id), host: session.host))
        case .new:
            guard let host = hosts.first(where: { $0.id == hostID }) else { return .failure(.noHost) }
            let name = newName.trimmingCharacters(in: .whitespacesAndNewlines)
            let directory = self.directory.trimmingCharacters(in: .whitespacesAndNewlines)
            if name.isEmpty { return .failure(.noName) }
            if directory.isEmpty { return .failure(.noDirectory) }
            let session = HandoffNewSession(
                name: name,
                agent: agent,
                dir: directory,
                model: model.trimmingCharacters(in: .whitespacesAndNewlines)
            )
            return .success(Destination(target: .create(session), host: host.id))
        }
    }

    /// Fills the choices the lists make obvious: the only possible session
    /// or host, and the host's default directory.
    public mutating func adoptDefaults(sessions: [NoteHandoffSession], hosts: [NoteHandoffHost]) {
        if !sessions.contains(where: { $0.key == sessionKey }) { sessionKey = sessions.first?.key }
        if !hosts.contains(where: { $0.id == hostID }) { hostID = hosts.first?.id }
        if sessions.isEmpty { mode = .new }
        if let host = hosts.first(where: { $0.id == hostID }),
           directory.isEmpty || (!host.directories.isEmpty && !host.directories.contains(directory)) {
            directory = host.defaultDirectory
        }
    }
}

/// A past handoff and the host it went through.
public struct NoteHandoffRecord: Identifiable, Equatable, Sendable {
    public var handoff: Handoff
    public var host: String
    public var id: String { "\(host)/\(handoff.id)" }
}

/// What a handoff needs from one daemon host.
public struct NoteHandoffConnection {
    public var engine: NotesSyncEngine
    public var transport: NotesTransport

    public init(engine: NotesSyncEngine, transport: NotesTransport) {
        self.engine = engine
        self.transport = transport
    }
}

/// Hands one note to an agent session: makes sure the target host's daemon
/// holds the note's current revision, then asks it to deliver the note.
@MainActor
public final class NoteHandoff: ObservableObject {
    public enum State: Equatable, Sendable {
        case idle
        /// Saving, recognizing and uploading the note.
        case syncing
        /// The daemon is creating the session or delivering the message.
        case sending
        case sent(NoteHandoffRecord)
        case failed(String)
    }

    @Published public private(set) var state: State = .idle
    @Published public private(set) var history: [NoteHandoffRecord] = []
    @Published public private(set) var historyError: String?

    private struct Attempt: Equatable {
        var noteID: String
        var host: String
        var revision: Int
        var instruction: String
        var target: HandoffTarget
    }

    private let library: NotesLibrary
    private let prepare: () async -> String?
    private let saveError: @MainActor () -> String?
    private let connect: (String) -> NoteHandoffConnection?
    private let makeID: () -> String
    /// The request that was last sent without a recorded success, and its
    /// idempotency key. Sending the same request again reuses the key, so a
    /// retry after a lost answer cannot deliver the note twice; the daemon
    /// refuses a reused key with a changed request, so any change mints one.
    private var pending: (attempt: Attempt, id: String)?

    /// - Parameters:
    ///   - prepare: saves the open note (and waits for its recognition) and
    ///     returns the id of the note to hand off, or nil when the note
    ///     could not be saved: nothing is sent then.
    ///   - saveError: why the open note could not be saved, shown when
    ///     `prepare` returns nil.
    ///   - connect: the sync engine and transport of a host key, nil when
    ///     the host is not connected.
    public init(
        library: NotesLibrary,
        prepare: @escaping () async -> String?,
        saveError: @escaping @MainActor () -> String? = { nil },
        connect: @escaping (String) -> NoteHandoffConnection?,
        makeID: @escaping () -> String = NoteID.make
    ) {
        self.library = library
        self.prepare = prepare
        self.saveError = saveError
        self.connect = connect
        self.makeID = makeID
    }

    public var isBusy: Bool { state == .syncing || state == .sending }

    public func reset() {
        if !isBusy { state = .idle }
    }

    /// What the owner is told when a note is not handed off because it
    /// could not be saved; `saveError` is the editor's reason, if it has one.
    static func unsavedMessage(_ saveError: String?) -> String {
        let message = "The note could not be saved, so it was not sent."
        guard let saveError, !saveError.isEmpty else { return message }
        return "\(message) \(saveError)"
    }

    /// Hands the note to `target` on `host`. Progress and the outcome are
    /// published in `state`.
    public func send(instruction: String, target: HandoffTarget, host: String) async {
        guard !isBusy else { return }
        let instruction = instruction.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !instruction.isEmpty else {
            state = .failed(NoteHandoffDraft.Problem.noInstruction.errorDescription ?? "")
            return
        }
        guard instruction.utf8.count <= NoteLimits.maximumInstructionBytes else {
            state = .failed(NoteHandoffDraft.Problem.instructionTooLong.errorDescription ?? "")
            return
        }
        guard let connection = connect(host) else {
            state = .failed("“\(host)” is not connected.")
            return
        }
        state = .syncing
        guard let noteID = await prepare() else {
            // The daemon would deliver the last revision that was stored,
            // not the note on screen.
            state = .failed(Self.unsavedMessage(saveError()))
            return
        }
        do {
            var note = try await connection.engine.ensureSynced(noteID: noteID)
            state = .sending
            // Each refusal below names what the daemon needs first; two
            // rounds of repair cover blobs it collected and a revision it
            // received from another device.
            for _ in 0..<3 {
                let attempt = Attempt(
                    noteID: noteID, host: host, revision: note.revision,
                    instruction: instruction, target: target
                )
                if pending?.attempt != attempt { pending = (attempt, makeID()) }
                let request = HandoffRequest(
                    id: pending?.id ?? makeID(), revision: note.revision,
                    instruction: instruction, target: target
                )
                switch try await connection.transport.handoff(noteID: noteID, request: request) {
                case .recorded(let handoff):
                    let record = NoteHandoffRecord(handoff: handoff, host: host)
                    history.removeAll { $0.id == record.id }
                    history.insert(record, at: 0)
                    if handoff.state == .sent {
                        pending = nil
                        state = .sent(record)
                    } else {
                        state = .failed(
                            handoff.error.isEmpty ? "The agent session did not accept the note." : handoff.error
                        )
                    }
                    return
                case .missingBlobs(let digests):
                    for digest in digests {
                        guard let data = library.blob(noteID: noteID, digest: digest) else {
                            throw NotesSyncError.localBlobMissing(digest)
                        }
                        try await connection.transport.putBlob(noteID: noteID, sha256: digest, data: data)
                    }
                case .revisionMismatch:
                    state = .syncing
                    await connection.engine.sync()
                    note = try await connection.engine.ensureSynced(noteID: noteID)
                    state = .sending
                }
            }
            state = .failed("The Base daemon and this device disagree about the note. Sync and try again.")
        } catch {
            state = .failed(NotesSyncEngine.message(error))
        }
    }

    /// Loads the note's past handoffs from `hosts`, newest first.
    public func loadHistory(noteID: String, hosts: [String]) async {
        var records: [NoteHandoffRecord] = []
        var failure: String?
        for host in Set(hosts).sorted() {
            guard let connection = connect(host) else { continue }
            do {
                records += try await connection.transport.handoffs(noteID: noteID)
                    .map { NoteHandoffRecord(handoff: $0, host: host) }
            } catch {
                failure = NotesSyncEngine.message(error)
            }
        }
        // A handoff recorded by `send` while the lists loaded stays listed.
        let loaded = Set(records.map(\.id))
        records += history.filter { !loaded.contains($0.id) }
        history = records.sorted {
            $0.handoff.created != $1.handoff.created ? $0.handoff.created > $1.handoff.created : $0.id < $1.id
        }
        historyError = failure
    }
}
