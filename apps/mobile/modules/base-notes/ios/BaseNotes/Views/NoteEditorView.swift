import PencilKit
import SwiftUI

/// One note, open for writing. On iPad and iPhone it is the note-taking
/// screen of `Editor/`: a toolbox over one continuous PencilKit canvas. On
/// the Mac, which has no canvas view, the pages are shown as rendered and
/// the typed text is editable, so a note can be reviewed and handed off
/// from either.
public struct NoteEditorView: View {
    private let environment: NotesEnvironment
    private let noteID: String
    private let onClose: (() -> Void)?

    /// - Parameter onClose: leaves the editor. Nil when the editor was
    ///   pushed or presented, where it dismisses itself.
    public init(environment: NotesEnvironment, noteID: String, onClose: (() -> Void)? = nil) {
        self.environment = environment
        self.noteID = noteID
        self.onClose = onClose
    }

    public var body: some View {
        if case .success(let library) = environment.library, let note = library.note(id: noteID) {
            Group {
                #if os(iOS)
                NoteEditorScreen(environment: environment, library: library, note: note, onClose: onClose)
                #else
                NoteReviewContent(environment: environment, library: library, note: note)
                #endif
            }
            // A different note needs a different model, not this one's state.
            .id(noteID)
        } else {
            VStack {
                ContentUnavailableView(
                    "Note not found",
                    systemImage: "doc.questionmark",
                    description: Text("It may have been deleted on another device.")
                )
                if let onClose {
                    // The only way out when nothing was pushed.
                    Button("Back to Notes", action: onClose)
                        .padding(.bottom)
                }
            }
        }
    }
}

#if !os(iOS)
private enum NoteReviewLayout: String, CaseIterable {
    case pages, split, text

    /// Words, not symbols: a segment that shows only an icon is read out
    /// by VoiceOver as the icon's file name.
    var label: String {
        switch self {
        case .pages: return "Pages"
        case .split: return "Both"
        case .text: return "Text"
        }
    }
}

/// The Mac's view of a note: rendered pages to read, typed text to edit.
private struct NoteReviewContent: View {
    let environment: NotesEnvironment
    let library: NotesLibrary
    @StateObject private var model: NoteEditorModel
    @StateObject private var dictation: NoteDictationModel
    @State private var layout = NoteReviewLayout.split
    @State private var showsHandoff = false
    @Environment(\.scenePhase) private var scenePhase
    @Environment(\.horizontalSizeClass) private var horizontalSizeClass

    init(environment: NotesEnvironment, library: NotesLibrary, note: Note) {
        self.environment = environment
        self.library = library
        _model = StateObject(wrappedValue: NoteEditorModel(note: note, library: library) { _ in
            // Each stored revision goes to the daemon; the engine folds
            // requests made while it is busy into one more pass.
            Task { @MainActor in await environment.sync() }
        })
        _dictation = StateObject(wrappedValue: NoteDictationModel(source: environment.dictation))
    }

    var body: some View {
        VStack(spacing: 0) {
            if let error = model.saveError {
                Label("Not saved: \(error)", systemImage: "exclamationmark.triangle.fill")
                    .font(.footnote)
                    .foregroundStyle(.white)
                    .frame(maxWidth: .infinity)
                    .padding(6)
                    .background(.red)
            }
            NotePageStrip(model: model, library: library)
            Divider()
            panes
        }
        .navigationTitle(model.note.displayTitle)
        .toolbar { toolbar }
        .sheet(isPresented: $showsHandoff) {
            NoteHandoffSheet(
                environment: environment,
                noteID: model.note.id,
                noteTitle: model.note.displayTitle,
                prepare: { await model.prepareForHandoff() },
                saveError: { model.saveError }
            )
        }
        .onChange(of: scenePhase) { _, phase in
            // The app can be suspended at any moment after leaving the foreground.
            if phase != .active { Task { await model.flush() } }
        }
        .onDisappear {
            dictation.stop()
            Task { await model.flush() }
        }
    }

    @ViewBuilder
    private var panes: some View {
        let stacked = horizontalSizeClass == .compact
        let arrangement = stacked ? AnyLayout(VStackLayout(spacing: 0)) : AnyLayout(HStackLayout(spacing: 0))
        arrangement {
            if layout != .text { pagePane }
            if layout == .split { Divider() }
            if layout != .pages { textPane }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
    }

    private var pagePane: some View {
        let page = model.selectedPage
        return ScrollView {
            VStack(spacing: 8) {
                NotePageImage(library: library, noteID: model.note.id, page: page, maxPixel: nil)
                    .shadow(color: .black.opacity(0.15), radius: 6, y: 2)
                Text("Handwriting is edited on iPad. Page \(page.index + 1) of \(model.note.pages.count).")
                    .font(.caption)
                    .foregroundStyle(.secondary)
                if !page.recognizedText.isEmpty {
                    Text(page.recognizedText)
                        .font(.callout)
                        .foregroundStyle(.secondary)
                        .textSelection(.enabled)
                        .frame(maxWidth: .infinity, alignment: .leading)
                }
            }
            .padding()
        }
        .background(.quaternary.opacity(0.4))
    }

    private var textPane: some View {
        VStack(spacing: 0) {
            HStack {
                Text("Typed text · Markdown")
                    .font(.caption)
                    .foregroundStyle(.secondary)
                Spacer()
                if let error = dictation.error {
                    Text(error).font(.caption).foregroundStyle(.red).lineLimit(1)
                }
                if environment.dictation != nil {
                    dictationButton
                }
            }
            .padding(.horizontal, 12)
            .padding(.vertical, 6)
            TextEditor(text: Binding(get: { model.note.text }, set: { model.setText($0) }))
                .font(.system(.body, design: .monospaced))
                .scrollContentBackground(.hidden)
                .padding(.horizontal, 8)
                .accessibilityIdentifier("note.text")
        }
        .frame(minWidth: 240, maxWidth: .infinity, maxHeight: .infinity)
    }

    private var dictationButton: some View {
        Button {
            dictation.toggle { model.appendDictation($0) }
        } label: {
            Label(
                dictation.isListening ? "Stop Dictation" : "Dictate",
                systemImage: dictation.isListening ? "stop.circle.fill" : "mic"
            )
        }
        .tint(dictation.isListening ? .red : nil)
        .disabled(!dictation.isAvailable)
    }

    @ToolbarContentBuilder
    private var toolbar: some ToolbarContent {
        ToolbarItem(placement: .principal) {
            TextField("Title", text: Binding(get: { model.note.title }, set: { model.setTitle($0) }))
                .textFieldStyle(.roundedBorder)
                .multilineTextAlignment(.center)
                .frame(minWidth: 140, idealWidth: 260, maxWidth: 360)
                .accessibilityIdentifier("note.title")
        }
        ToolbarItem {
            Picker("Layout", selection: $layout) {
                ForEach(NoteReviewLayout.allCases, id: \.self) { layout in
                    Text(layout.label).tag(layout)
                }
            }
            .pickerStyle(.segmented)
            // Left to itself the control takes every free point of the bar.
            .frame(width: 210)
            .accessibilityIdentifier("note.layout")
        }
        if environment.dictation != nil, layout == .pages {
            // Dictated words go to the typed text, so show it.
            ToolbarItem {
                Button("Dictate", systemImage: "mic") {
                    layout = .split
                    dictation.toggle { model.appendDictation($0) }
                }
                .disabled(!dictation.isAvailable)
            }
        }
        ToolbarItem(placement: .primaryAction) {
            Button {
                showsHandoff = true
            } label: {
                // Title and icon both: the bar shows a `Label` as its icon alone.
                HStack(spacing: 6) {
                    Image(systemName: "paperplane.fill")
                    Text("Hand Off")
                }
            }
            .buttonStyle(.borderedProminent)
            .help("Give this note to an agent session")
            .accessibilityIdentifier("note.handoff")
        }
    }
}

/// The row of page thumbnails: select, add, delete, reorder, change paper.
private struct NotePageStrip: View {
    @ObservedObject var model: NoteEditorModel
    let library: NotesLibrary

    var body: some View {
        HStack(spacing: 0) {
            Menu {
                pageActions(model.selectedPage)
            } label: {
                Label("Page \(model.selectedPage.index + 1)", systemImage: "ellipsis.circle")
                    .labelStyle(.iconOnly)
                    .frame(width: 44, height: 44)
            }
            .menuStyle(.borderlessButton)
            .fixedSize()
            .accessibilityIdentifier("note.page.menu")
            ScrollViewReader { proxy in
                ScrollView(.horizontal, showsIndicators: false) {
                    LazyHStack(spacing: 10) {
                        ForEach(model.note.pages) { page in
                            thumbnail(page)
                        }
                    }
                    .padding(.horizontal, 8)
                }
                .onChange(of: model.selectedPageID) { _, id in
                    withAnimation { proxy.scrollTo(id) }
                }
            }
            Button {
                model.addPage()
            } label: {
                Label("Add Page", systemImage: "plus.rectangle.portrait")
                    .labelStyle(.iconOnly)
                    .frame(width: 44, height: 44)
            }
            .buttonStyle(.borderless)
            .disabled(!model.canAddPage)
            .accessibilityIdentifier("note.page.add")
        }
        .frame(height: 96)
        .background(.bar)
    }

    private func thumbnail(_ page: NotePage) -> some View {
        let selected = page.id == model.selectedPageID
        return Button {
            model.selectedPageID = page.id
        } label: {
            NotePageImage(library: library, noteID: model.note.id, page: page, maxPixel: 200)
                .frame(height: 76)
                .clipShape(RoundedRectangle(cornerRadius: 4))
                .overlay(
                    RoundedRectangle(cornerRadius: 4)
                        .stroke(selected ? AnyShapeStyle(.tint) : AnyShapeStyle(.quaternary), lineWidth: selected ? 2.5 : 1)
                )
                .overlay(alignment: .bottomTrailing) {
                    Text("\(page.index + 1)")
                        .font(.caption2.monospacedDigit())
                        .padding(.horizontal, 4)
                        .background(.thinMaterial, in: Capsule())
                        .padding(3)
                }
        }
        .buttonStyle(.plain)
        .id(page.id)
        .accessibilityLabel("Page \(page.index + 1)")
        .accessibilityValue(page.isEmpty ? "Empty" : "Has ink")
        .accessibilityIdentifier("note.page.\(page.index + 1)")
        .contextMenu { pageActions(page) }
        .draggable(page.id)
        .dropDestination(for: String.self) { ids, _ in
            guard let id = ids.first, id != page.id else { return false }
            model.movePage(id, to: page.index)
            return true
        }
    }

    @ViewBuilder
    private func pageActions(_ page: NotePage) -> some View {
        Picker("Paper", selection: Binding(get: { page.paper }, set: { model.setPaper($0, pageID: page.id) })) {
            ForEach(PaperStyle.allCases, id: \.self) { Text($0.displayName).tag($0) }
        }
        .pickerStyle(.menu)
        Button("Add Page After", systemImage: "plus") { model.addPage(after: page.id) }
            .disabled(!model.canAddPage)
        Button("Move Earlier", systemImage: "arrow.left") { model.movePage(page.id, to: page.index - 1) }
            .disabled(page.index == 0)
        Button("Move Later", systemImage: "arrow.right") { model.movePage(page.id, to: page.index + 1) }
            .disabled(page.index >= model.note.pages.count - 1)
        Divider()
        Button("Delete Page", systemImage: "trash", role: .destructive) { model.deletePage(page.id) }
    }
}
#endif
