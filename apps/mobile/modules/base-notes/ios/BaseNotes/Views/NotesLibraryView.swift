import SwiftUI
import UniformTypeIdentifiers

/// The notes feature's root view: a searchable grid of notes that opens the
/// editor. The app mounts it with its `NotesEnvironment`.
///
/// `accessory` is the app's own controls for the screen (a close button, a
/// host menu); they go into the leading side of the library's toolbar.
public struct NotesLibraryView<Accessory: View>: View {
    @ObservedObject private var environment: NotesEnvironment
    private let accessory: Accessory

    public init(environment: NotesEnvironment, @ViewBuilder accessory: () -> Accessory) {
        self.environment = environment
        self.accessory = accessory()
    }

    public var body: some View {
        switch environment.library {
        case .success(let library):
            NotesLibraryContent(environment: environment, library: library, accessory: accessory)
        case .failure(let error):
            VStack {
                ContentUnavailableView(
                    "Notes are unavailable",
                    systemImage: "exclamationmark.triangle",
                    description: Text(NotesSyncEngine.message(error))
                )
                // The only way out of a full-screen presentation.
                accessory
            }
        }
    }
}

extension NotesLibraryView where Accessory == EmptyView {
    public init(environment: NotesEnvironment) {
        self.init(environment: environment) { EmptyView() }
    }
}

private struct NotesLibraryContent<Accessory: View>: View {
    // Observed: a change of sync host swaps the engine the badges read.
    @ObservedObject var environment: NotesEnvironment
    let accessory: Accessory
    @StateObject private var model: NotesLibraryModel
    @StateObject private var importer: NotabilityImportModel
    @State private var path: [String] = []
    @State private var pendingDelete: Note?
    @State private var pickingNotabilityFolder = false
    @Environment(\.scenePhase) private var scenePhase

    init(environment: NotesEnvironment, library: NotesLibrary, accessory: Accessory) {
        self.environment = environment
        self.accessory = accessory
        _model = StateObject(wrappedValue: NotesLibraryModel(library: library))
        _importer = StateObject(wrappedValue: NotabilityImportModel(library: library))
    }

    var body: some View {
        NavigationStack(path: $path) {
            ScrollView {
                if let error = model.error {
                    Label(error, systemImage: "exclamationmark.triangle")
                        .foregroundStyle(.red)
                        .padding(.horizontal)
                }
                // Why no note carries a sync badge: said once, here.
                if let message = environment.hostAvailability.syncMessage {
                    Label(message, systemImage: "icloud.slash")
                        .font(.footnote)
                        .foregroundStyle(.secondary)
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .padding(.horizontal)
                        .accessibilityIdentifier("notes.sync-unavailable")
                }
                NotabilityImportStatus(importer: importer)
                LazyVGrid(columns: [GridItem(.adaptive(minimum: 160, maximum: 230), spacing: 20)], spacing: 24) {
                    ForEach(model.notes) { note in
                        Button { path.append(note.id) } label: {
                            NoteCard(note: note, library: model.library, engine: environment.syncEngine)
                        }
                        .buttonStyle(.plain)
                        .accessibilityIdentifier("notes.card")
                        .contextMenu {
                            Button("Delete", systemImage: "trash", role: .destructive) { pendingDelete = note }
                        }
                    }
                }
                .padding()
            }
            .overlay {
                if model.notes.isEmpty {
                    if model.query.isEmpty {
                        ContentUnavailableView(
                            "No notes yet",
                            systemImage: "square.and.pencil",
                            description: Text("Write a note by hand or type one, then hand it to an agent.")
                        )
                    } else {
                        ContentUnavailableView.search(text: model.query)
                    }
                }
            }
            .navigationTitle("Notes")
            .searchable(text: $model.query, prompt: "Titles, text and handwriting")
            .toolbar {
                if Accessory.self != EmptyView.self {
                    ToolbarItem(placement: .cancellationAction) { accessory }
                }
                ToolbarItem(placement: .primaryAction) {
                    Button("New Note", systemImage: "square.and.pencil") {
                        if let note = model.createNote() { path.append(note.id) }
                    }
                    .accessibilityIdentifier("notes.new")
                }
                ToolbarItem {
                    Menu("Sort", systemImage: "arrow.up.arrow.down") {
                        Picker("Sort", selection: $model.sort) {
                            Text("Last edited").tag(NoteSort.updated)
                            Text("Created").tag(NoteSort.created)
                            Text("Title").tag(NoteSort.title)
                        }
                    }
                }
                ToolbarItem {
                    Button("Import PDF or Notability", systemImage: "square.and.arrow.down") {
                        pickingNotabilityFolder = true
                    }
                    .help("Import a PDF to write on, or a Notability note folder (.nbn), or a folder of them")
                    .accessibilityIdentifier("notes.import-notability")
                }
                ToolbarItem {
                    if let engine = environment.syncEngine {
                        NotesSyncButton(engine: engine)
                    }
                }
            }
            .navigationDestination(for: String.self) { noteID in
                NoteEditorView(environment: environment, noteID: noteID)
            }
            .refreshable { await environment.sync() }
            .task { await environment.sync() }
            // A Notability note is a folder; where its app declares it a
            // package the picker offers it as one item. A PDF becomes a note
            // whose pages show it under the ink.
            .fileImporter(
                isPresented: $pickingNotabilityFolder,
                allowedContentTypes: [.pdf, .folder, .package],
                allowsMultipleSelection: true
            ) { result in
                if case .success(let urls) = result {
                    for url in urls {
                        if url.pathExtension.lowercased() == "pdf" {
                            importer.importPickedPDF(url)
                        } else {
                            importer.importPicked(url)
                        }
                    }
                }
            }
            // Notes dropped into the app's "Notability Import" folder.
            .onAppear { importer.scanInbox() }
            .onChange(of: scenePhase) { _, phase in
                if phase == .active { importer.scanInbox() }
            }
            .onChange(of: importer.importing.isEmpty) { _, finished in
                if finished { Task { await environment.sync() } }
            }
            .confirmationDialog(
                "Delete “\(pendingDelete?.displayTitle ?? "")”?",
                isPresented: Binding(get: { pendingDelete != nil }, set: { if !$0 { pendingDelete = nil } }),
                titleVisibility: .visible
            ) {
                Button("Delete Note", role: .destructive) {
                    if let note = pendingDelete { model.delete(note.id) }
                    pendingDelete = nil
                    Task { await environment.sync() }
                }
            } message: {
                Text("The note and its pages are removed from this device and from the Base daemon.")
            }
        }
    }
}

/// What the library says about Notability imports: the one running and how
/// each finished one went, until dismissed.
private struct NotabilityImportStatus: View {
    @ObservedObject var importer: NotabilityImportModel

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            if let title = importer.importing.first {
                HStack(spacing: 8) {
                    ProgressView().controlSize(.small)
                    Text(importer.importing.count == 1
                         ? "Importing \(title)…"
                         : "Importing \(title); \(importer.importing.count - 1) more waiting…")
                        .foregroundStyle(.secondary)
                }
                .accessibilityIdentifier("notes.import-progress")
            }
            ForEach(importer.messages) { message in
                HStack(alignment: .firstTextBaseline, spacing: 8) {
                    Label(message.text, systemImage: message.isError ? "exclamationmark.triangle" : "checkmark.circle")
                        .foregroundStyle(message.isError ? AnyShapeStyle(.red) : AnyShapeStyle(.secondary))
                        .textSelection(.enabled)
                    Spacer(minLength: 0)
                    Button("Dismiss", systemImage: "xmark") { importer.dismiss(message) }
                        .labelStyle(.iconOnly)
                        .buttonStyle(.borderless)
                }
                .accessibilityIdentifier(message.isError ? "notes.import-error" : "notes.import-result")
            }
        }
        .font(.footnote)
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(.horizontal)
    }
}

private struct NoteCard: View {
    let note: Note
    let library: NotesLibrary
    let engine: NotesSyncEngine?

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            NotePageImage(library: library, noteID: note.id, page: note.pages.first ?? NotePage())
                .clipShape(RoundedRectangle(cornerRadius: 10))
                .overlay(RoundedRectangle(cornerRadius: 10).stroke(.quaternary))
                .shadow(color: .black.opacity(0.08), radius: 4, y: 2)
            HStack(alignment: .firstTextBaseline, spacing: 6) {
                Text(note.displayTitle)
                    .font(.headline)
                    .lineLimit(1)
                Spacer(minLength: 0)
                if let engine {
                    NoteCardBadge(engine: engine, noteID: note.id)
                } else {
                    NoteSyncBadge(state: nil)
                }
            }
            Text(note.previewText.isEmpty ? " " : note.previewText)
                .font(.caption)
                .foregroundStyle(.secondary)
                .lineLimit(2, reservesSpace: true)
            Text("\(note.updated.formatted(date: .abbreviated, time: .shortened)) · \(note.pages.count) \(note.pages.count == 1 ? "page" : "pages")")
                .font(.caption2)
                .foregroundStyle(.tertiary)
        }
        .contentShape(Rectangle())
        .accessibilityElement(children: .combine)
    }
}

private struct NoteCardBadge: View {
    @ObservedObject var engine: NotesSyncEngine
    let noteID: String

    var body: some View {
        NoteSyncBadge(state: engine.states[noteID] ?? .pending)
            .font(.caption)
    }
}

private struct NotesSyncButton: View {
    @ObservedObject var engine: NotesSyncEngine

    var body: some View {
        Button {
            Task { await engine.sync() }
        } label: {
            if engine.isSyncing {
                ProgressView().controlSize(.small)
            } else if engine.lastError != nil {
                Label("Sync", systemImage: "exclamationmark.icloud")
            } else {
                Label("Sync", systemImage: "arrow.triangle.2.circlepath")
            }
        }
        .disabled(engine.isSyncing)
        .help(engine.lastError ?? "Sync notes with the Base daemon")
    }
}
