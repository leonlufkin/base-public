import SwiftUI

/// The sheet that hands a note to an agent session: what to do with it,
/// where it goes, progress, and the result with a way into the chat.
public struct NoteHandoffSheet: View {
    private let environment: NotesEnvironment
    private let noteID: String
    private let noteTitle: String
    private let prepare: () async -> String?
    private let saveError: @MainActor () -> String?

    /// - Parameters:
    ///   - prepare: saves the note and returns the id to hand off, or nil
    ///     when it could not be saved; the editor passes its
    ///     `prepareForHandoff`. Omit it for a note that is not open in an
    ///     editor.
    ///   - saveError: the editor's `saveError`, shown when `prepare`
    ///     returns nil.
    public init(
        environment: NotesEnvironment,
        noteID: String,
        noteTitle: String,
        prepare: (() async -> String?)? = nil,
        saveError: @escaping @MainActor () -> String? = { nil }
    ) {
        self.environment = environment
        self.noteID = noteID
        self.noteTitle = noteTitle
        self.prepare = prepare ?? { noteID }
        self.saveError = saveError
    }

    public var body: some View {
        if case .success(let library) = environment.library {
            NoteHandoffContent(
                environment: environment, library: library,
                noteID: noteID, noteTitle: noteTitle, prepare: prepare, saveError: saveError
            )
        } else {
            ContentUnavailableView("Notes are unavailable", systemImage: "exclamationmark.triangle")
        }
    }
}

private struct NoteHandoffContent: View {
    // Observed: the app announces through it when hosts connect or drop.
    @ObservedObject var environment: NotesEnvironment
    let noteID: String
    let noteTitle: String
    @StateObject private var flow: NoteHandoff
    @StateObject private var dictation: NoteDictationModel
    @State private var draft = NoteHandoffDraft()
    @State private var sessions: [NoteHandoffSession] = []
    @State private var hosts: [NoteHandoffHost] = []
    @State private var loaded = false
    @Environment(\.dismiss) private var dismiss

    init(
        environment: NotesEnvironment,
        library: NotesLibrary,
        noteID: String,
        noteTitle: String,
        prepare: @escaping () async -> String?,
        saveError: @escaping @MainActor () -> String?
    ) {
        self.environment = environment
        self.noteID = noteID
        self.noteTitle = noteTitle
        _flow = StateObject(wrappedValue: NoteHandoff(
            library: library, prepare: prepare, saveError: saveError, connect: { environment.connection(for: $0) }
        ))
        _dictation = StateObject(wrappedValue: NoteDictationModel(source: environment.dictation))
    }

    private var destination: Result<NoteHandoffDraft.Destination, NoteHandoffDraft.Problem> {
        draft.destination(sessions: sessions, hosts: hosts)
    }

    private var canSend: Bool {
        if case .success = destination { return !flow.isBusy }
        return false
    }

    /// Why the form is not offered. Only while nothing is in flight or on
    /// show: a result stays up when its host drops afterwards.
    private var unavailableMessage: String? {
        flow.state == .idle ? environment.hostAvailability.handoffMessage : nil
    }

    var body: some View {
        NavigationStack {
            Group {
                if let message = unavailableMessage {
                    ContentUnavailableView {
                        Label("Hand off is not available", systemImage: "paperplane")
                    } description: {
                        Text(message)
                    }
                    .accessibilityIdentifier("handoff.unavailable")
                } else {
                    form
                }
            }
            .navigationTitle("Hand off “\(noteTitle)”")
            #if os(iOS)
            .navigationBarTitleDisplayMode(.inline)
            #endif
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Close") { dismiss() }
                        .accessibilityIdentifier("handoff.close")
                }
                if unavailableMessage == nil {
                    ToolbarItem(placement: .confirmationAction) {
                        Button("Hand Off", action: send)
                            .disabled(!canSend)
                            .accessibilityIdentifier("handoff.send")
                    }
                }
            }
            // Again whenever the hosts that can take notes change.
            .task(id: environment.hostAvailability) {
                sessions = await environment.handoffTargets.handoffSessions()
                hosts = await environment.handoffTargets.handoffHosts()
                draft.adoptDefaults(sessions: sessions, hosts: hosts)
                loaded = true
                await flow.loadHistory(noteID: noteID, hosts: sessions.map(\.host) + hosts.map(\.id))
            }
            .onChange(of: draft.hostID) { old, new in
                // Follow the host's default directory until the owner types
                // one, and leave one the new host does not start sessions in.
                let previous = hosts.first { $0.id == old }?.defaultDirectory ?? ""
                if let host = hosts.first(where: { $0.id == new }),
                   draft.directory == previous
                    || (!host.directories.isEmpty && !host.directories.contains(draft.directory)) {
                    draft.directory = host.defaultDirectory
                }
            }
            .onDisappear { dictation.stop() }
        }
        #if os(macOS)
        .frame(minWidth: 500, minHeight: 560)
        #else
        // Room for the form, its result and the past handoffs.
        .presentationSizing(.page)
        #endif
    }

    private var form: some View {
        Form {
            Section("What should the agent do?") {
                TextEditor(text: $draft.instruction)
                    .frame(minHeight: 110)
                    .disabled(flow.isBusy)
                    .accessibilityIdentifier("handoff.instruction")
                if environment.dictation != nil {
                    HStack {
                        Button {
                            dictation.toggle { piece in
                                draft.instruction = NoteDictationModel.appending(piece, to: draft.instruction)
                            }
                        } label: {
                            Label(
                                dictation.isListening ? "Stop Dictation" : "Dictate",
                                systemImage: dictation.isListening ? "stop.circle.fill" : "mic"
                            )
                        }
                        .tint(dictation.isListening ? .red : nil)
                        .disabled(!dictation.isAvailable || flow.isBusy)
                        if let error = dictation.error {
                            Text(error).font(.caption).foregroundStyle(.red)
                        }
                    }
                }
            }
            Section {
                Picker("Target", selection: $draft.mode) {
                    Text("Existing session").tag(NoteHandoffDraft.Mode.existing)
                    Text("New session").tag(NoteHandoffDraft.Mode.new)
                }
                .pickerStyle(.segmented)
                .labelsHidden()
                switch draft.mode {
                case .existing:
                    if sessions.isEmpty {
                        Text(loaded ? "No sessions are running. Create a new one." : "Loading sessions…")
                            .foregroundStyle(.secondary)
                    } else {
                        Picker("Session", selection: $draft.sessionKey) {
                            ForEach(sessions, id: \.key) { session in
                                Text("\(session.name) · \(hostName(session.host))").tag(Optional(session.key))
                            }
                        }
                    }
                case .new:
                    // Labelled rows: a bare field holding "~" does not
                    // say what it is.
                    LabeledContent("Name") {
                        TextField("Session name", text: $draft.newName)
                            .multilineTextAlignment(.trailing)
                            .accessibilityIdentifier("handoff.name")
                    }
                    Picker("Agent", selection: $draft.agent) {
                        ForEach(HandoffAgentKind.allCases, id: \.self) { Text($0.displayName).tag($0) }
                    }
                    if hosts.count > 1 {
                        Picker("Host", selection: $draft.hostID) {
                            ForEach(hosts) { Text($0.name).tag(Optional($0.id)) }
                        }
                    } else if let host = hosts.first {
                        // One host that can take the note: say which.
                        LabeledContent("Host", value: host.name)
                    }
                    if let choices = hosts.first(where: { $0.id == draft.hostID })?.directories, !choices.isEmpty {
                        // The host starts a session only in one of these.
                        Picker("Directory", selection: $draft.directory) {
                            ForEach(choices, id: \.self) { Text($0).tag($0) }
                        }
                        .accessibilityIdentifier("handoff.directory")
                    } else {
                        LabeledContent("Directory") {
                            TextField("~", text: $draft.directory)
                                .multilineTextAlignment(.trailing)
                                .autocorrectionDisabled()
                                .accessibilityIdentifier("handoff.directory")
                        }
                    }
                    LabeledContent("Model") {
                        TextField("Agent default", text: $draft.model)
                            .multilineTextAlignment(.trailing)
                            .autocorrectionDisabled()
                    }
                }
            } header: {
                Text("Send to")
            } footer: {
                if let note = environment.hostAvailability.handoffNote {
                    Text(note)
                }
            }
            .disabled(flow.isBusy)
            if !flow.history.isEmpty || flow.historyError != nil {
                Section("Past handoffs") {
                    ForEach(flow.history) { record in
                        historyRow(record)
                    }
                    if let error = flow.historyError {
                        Text(error).font(.caption).foregroundStyle(.secondary)
                    }
                }
            }
        }
        .formStyle(.grouped)
        // Progress and the result stay in view whatever the form is
        // scrolled to: inside the form they sat below the fold of the
        // sheet, and a handoff looked as if nothing had happened.
        .safeAreaInset(edge: .bottom, spacing: 0) {
            VStack(alignment: .leading, spacing: 10) { status }
                .frame(maxWidth: .infinity, alignment: .leading)
                .padding()
                .background(.bar)
        }
    }

    @ViewBuilder
    private var status: some View {
        switch flow.state {
        case .idle:
            if case .failure(let problem) = destination, loaded {
                Text(problem.errorDescription ?? "").foregroundStyle(.secondary)
            } else {
                Text("The agent receives your instruction, the typed text, and each page as an image with its recognized handwriting.")
                    .foregroundStyle(.secondary)
            }
        case .syncing:
            ProgressView("Saving and uploading the note…")
        case .sending:
            ProgressView("Delivering to the agent…")
        case .sent(let record):
            Label("Sent to \(sessionLabel(record))", systemImage: "checkmark.circle.fill")
                .foregroundStyle(.green)
                .accessibilityIdentifier("handoff.sent")
            Button("Open Chat") { open(record) }
                .buttonStyle(.borderedProminent)
                .accessibilityIdentifier("handoff.open-chat")
        case .failed(let message):
            Label(message, systemImage: "exclamationmark.triangle.fill")
                .foregroundStyle(.red)
                .accessibilityIdentifier("handoff.failed")
            Button("Try Again", action: send)
                .disabled(!canSend)
        }
    }

    private func historyRow(_ record: NoteHandoffRecord) -> some View {
        HStack {
            VStack(alignment: .leading, spacing: 2) {
                Text(sessionLabel(record))
                Text(record.handoff.created.formatted(date: .abbreviated, time: .shortened)
                     + " · revision \(record.handoff.revision)"
                     + (record.handoff.state == .failed ? " · failed: \(record.handoff.error)" : ""))
                    .font(.caption)
                    .foregroundStyle(record.handoff.state == .failed ? AnyShapeStyle(.red) : AnyShapeStyle(.secondary))
            }
            Spacer()
            if !record.handoff.session.isEmpty {
                Button("Open") { open(record) }
                    .buttonStyle(.borderless)
            }
        }
    }

    private func hostName(_ id: String) -> String {
        hosts.first { $0.id == id }?.name ?? id
    }

    private func sessionLabel(_ record: NoteHandoffRecord) -> String {
        let name = record.handoff.sessionName.isEmpty ? record.handoff.session : record.handoff.sessionName
        return name.isEmpty ? hostName(record.host) : "\(name) · \(hostName(record.host))"
    }

    private func send() {
        guard case .success(let destination) = destination else { return }
        dictation.stop()
        let instruction = draft.instruction
        Task { await flow.send(instruction: instruction, target: destination.target, host: destination.host) }
    }

    private func open(_ record: NoteHandoffRecord) {
        environment.openChat(NoteHandoffSession(
            id: record.handoff.session, name: record.handoff.sessionName, host: record.host
        ))
        dismiss()
    }
}
