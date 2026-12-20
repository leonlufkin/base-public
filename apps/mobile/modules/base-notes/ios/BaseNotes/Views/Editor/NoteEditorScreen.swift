#if os(iOS)
import PhotosUI
import SwiftUI
import UIKit

/// What one open note keeps for as long as its editor is on screen.
@MainActor
final class NoteEditorSession: ObservableObject {
    let model: NoteEditorModel
    let controller: NoteCanvasController
    let tools = NoteToolSettings()
    let dictation: NoteDictationModel

    init(environment: NotesEnvironment, library: NotesLibrary, note: Note) {
        model = NoteEditorModel(note: note, library: library) { _ in
            // Each stored revision goes to the daemon; the engine folds
            // requests made while it is busy into one more pass.
            Task { @MainActor in await environment.sync() }
        }
        controller = NoteCanvasController(model: model, tools: tools)
        dictation = NoteDictationModel(source: environment.dictation)
        // A note from before ink documents gets them with one save.
        model.addMissingInkDocuments()
    }
}

/// The note-taking screen on iPad and iPhone: a bar of tools over one
/// continuous canvas of pages, with the page manager and the typed text
/// beside it on request.
struct NoteEditorScreen: View {
    let environment: NotesEnvironment
    let library: NotesLibrary
    let onClose: (() -> Void)?
    @StateObject private var session: NoteEditorSession

    init(environment: NotesEnvironment, library: NotesLibrary, note: Note, onClose: (() -> Void)?) {
        self.environment = environment
        self.library = library
        self.onClose = onClose
        _session = StateObject(wrappedValue: NoteEditorSession(environment: environment, library: library, note: note))
    }

    var body: some View {
        NoteEditorChrome(
            environment: environment, library: library, onClose: onClose,
            model: session.model, controller: session.controller, tools: session.tools, dictation: session.dictation
        )
    }
}

private struct NoteEditorChrome: View {
    let environment: NotesEnvironment
    let library: NotesLibrary
    let onClose: (() -> Void)?
    @ObservedObject var model: NoteEditorModel
    @ObservedObject var controller: NoteCanvasController
    @ObservedObject var tools: NoteToolSettings
    @ObservedObject var dictation: NoteDictationModel

    @AppStorage("BaseNotes.fingerDrawing") private var fingerDrawing = false
    @State private var showsText = false
    @State private var textExpanded = false
    @State private var showsPages = false
    @State private var showsHandoff = false
    @State private var showsPhotoPicker = false
    @State private var pickedPhoto: PhotosPickerItem?
    @State private var dialogs = NoteEditorDialogState()
    @State private var templateTarget: NoteTemplateTarget?
    /// Back is saving the note before it leaves.
    @State private var leaving = false
    @FocusState private var textFocused: Bool
    @Environment(\.dismiss) private var dismiss
    @Environment(\.scenePhase) private var scenePhase
    @Environment(\.horizontalSizeClass) private var horizontalSizeClass

    var body: some View {
        VStack(spacing: 0) {
            NoteTopBar(tools: tools, state: barState, actions: barActions)
            if let error = model.saveError {
                Label("Not saved: \(error)", systemImage: "exclamationmark.triangle.fill")
                    .font(.footnote)
                    .foregroundStyle(.white)
                    .frame(maxWidth: .infinity)
                    .padding(6)
                    .background(.red)
                    .accessibilityIdentifier("note.save-error")
            }
            if let notice = NoteEditorNotices.unreadableInk(pageNumbers: unreadableInkPageNumbers) {
                Label(notice, systemImage: "exclamationmark.triangle.fill")
                    .font(.footnote)
                    .foregroundStyle(.white)
                    .frame(maxWidth: .infinity)
                    .padding(6)
                    .background(.red)
                    .accessibilityIdentifier("note.unreadable-ink")
            }
            panes
        }
        .background(Color.noteDesk.ignoresSafeArea())
        .toolbar(.hidden, for: .navigationBar)
        .navigationBarBackButtonHidden()
        .noteEditorDialogs($dialogs, model: model, controller: controller, deleteNote: deleteNote, leave: { close() })
        .photosPicker(isPresented: $showsPhotoPicker, selection: $pickedPhoto, matching: .images)
        .onChange(of: pickedPhoto) { _, item in
            guard let item else { return }
            pickedPhoto = nil
            addPhoto(item)
        }
        .sheet(item: $templateTarget) { target in
            let page = model.note.pages.first { $0.id == target.pageID } ?? model.selectedPage
            NoteTemplateSettings(page: page, wholeNote: target.pageID == nil) { draft in
                controller.settleInk()
                // A colour the owner did not choose here is only this
                // client's display of the page's own.
                return model.applyTemplate(draft.preset, to: target.pageID, resize: draft.resize, setsColor: draft.colorChosen)
            }
        }
        .sheet(isPresented: $showsHandoff) {
            NoteHandoffSheet(
                environment: environment,
                noteID: model.note.id,
                noteTitle: model.note.displayTitle,
                prepare: {
                    controller.settleInk()
                    return await model.prepareForHandoff()
                },
                saveError: { model.saveError }
            )
        }
        .onChange(of: scenePhase) { _, phase in
            // The app can be suspended at any moment after leaving the foreground.
            if phase != .active { tools.cancelSqueeze(); save() }
        }
        .onDisappear {
            tools.cancelSqueeze()
            dictation.stop()
            save()
        }
    }

    private func save() {
        controller.settleInk()
        // iOS may suspend the app before the pages are rendered and
        // written, and end it later: ask for the time to finish.
        let time = NoteSaveBackgroundTime()
        Task { @MainActor in
            await model.flush()
            time.end()
        }
    }

    private func close() {
        if let onClose { onClose() } else { dismiss() }
    }

    /// Back leaves once the note is stored, and says so when it is not.
    private func saveAndClose() {
        guard !leaving else { return }
        leaving = true
        controller.settleInk()
        Task { @MainActor in
            await model.flush()
            leaving = false
            if model.saveError == nil, !model.hasUnsavedChanges {
                close()
            } else {
                dialogs.showsLeaveUnsaved = true
            }
        }
    }

    private var unreadableInkPageNumbers: [Int] {
        let unreadable = model.unreadableInkPages
        guard !unreadable.isEmpty else { return [] }
        return model.note.pages.filter { unreadable.contains($0.id) }.map { $0.index + 1 }
    }

    @ViewBuilder
    private var panes: some View {
        let stacked = horizontalSizeClass == .compact
        let arrangement = stacked ? AnyLayout(VStackLayout(spacing: 0)) : AnyLayout(HStackLayout(spacing: 0))
        arrangement {
            if !(showsText && textExpanded) { pages }
            if showsText {
                Rectangle().fill(Color.noteHairline).frame(width: stacked ? nil : 1, height: stacked ? 1 : nil)
                NoteTextPane(model: model, dictation: dictation, expanded: $textExpanded, focused: $textFocused)
                    .frame(maxWidth: stacked || textExpanded ? .infinity : 380, maxHeight: .infinity)
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
    }

    private var pages: some View {
        NoteCanvasView(model: model, controller: controller, toolbox: tools.effectiveToolbox, allowsFingerDrawing: fingerDrawing)
            .onDisappear { tools.cancelSqueeze() }
            .ignoresSafeArea(.container, edges: .bottom)
            .overlay(alignment: .topTrailing) {
                HStack(alignment: .top, spacing: 10) {
                    // While pinching the chip says how far in; while
                    // scrolling, which page.
                    if let percent = controller.zoomPercent {
                        chip("\(percent)%")
                            .accessibilityLabel("Zoom")
                            .accessibilityValue("\(percent) percent")
                            .accessibilityIdentifier("note.zoom")
                    } else if controller.showsPageNumber {
                        chip("\(controller.pageIndex + 1) / \(model.note.pages.count)")
                            .accessibilityLabel("Page \(controller.pageIndex + 1) of \(model.note.pages.count)")
                            .accessibilityIdentifier("note.page-number")
                    }
                    if showsPages {
                        NotePageManager(model: model, controller: controller,
                                        editTemplate: { templateTarget = .page($0) },
                                        erasePage: { dialogs.erasePageID = $0 })
                            .transition(.move(edge: .trailing).combined(with: .opacity))
                    }
                }
                .padding(12)
                .animation(.easeInOut(duration: 0.2), value: controller.showsPageNumber)
                .animation(.easeInOut(duration: 0.2), value: controller.zoomPercent == nil)
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity)
    }

    private func chip(_ text: String) -> some View {
        Text(text)
            .font(.footnote.weight(.semibold).monospacedDigit())
            .padding(.horizontal, 12)
            .padding(.vertical, 7)
            .background(.regularMaterial, in: Capsule())
            .overlay(Capsule().strokeBorder(Color.noteHairline))
            .transition(.opacity)
    }

    private var barState: NoteTopBarState {
        NoteTopBarState(
            canUndo: controller.canUndo,
            canRedo: controller.canRedo,
            showsText: showsText,
            showsPages: showsPages,
            fingerDrawing: fingerDrawing,
            dictation: environment.dictation == nil ? nil : (dictation.isAvailable, dictation.isListening),
            canAddPage: model.canAddPage,
            pageCount: model.note.pages.count,
            currentPage: model.selectedPage.index + 1
        )
    }

    private var barActions: NoteTopBarActions {
        NoteTopBarActions(
            back: { saveAndClose() },
            undo: { controller.undo() },
            redo: { controller.redo() },
            toggleText: {
                showsText.toggle()
                textExpanded = false
                textFocused = showsText
            },
            togglePages: { withAnimation(.easeInOut(duration: 0.2)) { showsPages.toggle() } },
            toggleFinger: { fingerDrawing.toggle() },
            toggleDictation: {
                // Dictated words go to the typed text, so show it.
                showsText = true
                dictation.toggle { model.appendDictation($0) }
            },
            handOff: { showsHandoff = true },
            addPage: { controller.addPage(after: model.selectedPageID) },
            addPhoto: { showsPhotoPicker = true },
            editPageTemplate: { templateTarget = .page(model.selectedPageID) },
            editNoteTemplate: { templateTarget = .note },
            rename: {
                dialogs.title = model.note.title
                dialogs.showsRename = true
            },
            goToPage: {
                dialogs.pageNumber = ""
                dialogs.showsGoToPage = true
            },
            erasePage: { controller.erasePage(model.selectedPageID) },
            deleteNote: { dialogs.showsDeleteNote = true }
        )
    }

    /// Puts a picked photo on the page in view.
    private func addPhoto(_ item: PhotosPickerItem) {
        let pageID = model.selectedPageID
        Task {
            do {
                guard let picked = try await item.loadTransferable(type: Data.self) else {
                    throw NotePictureError.unreadable
                }
                // Reading and re-encoding a photograph is slow.
                let file = await Task.detached(priority: .userInitiated) { NotePhotoImport.file(from: picked) }.value
                guard let file else { throw NotePictureError.unreadable }
                try model.addPicture(file: file, to: pageID)
            } catch {
                dialogs.photoError = (error as? LocalizedError)?.errorDescription ?? "The photo could not be added."
            }
        }
    }

    private func deleteNote() {
        dictation.stop()
        // Deleting can fail, and the note must then stay saveable. No
        // await separates the two, so no save can run between them and
        // bring the note back as a conflict copy.
        do {
            try library.delete(id: model.note.id)
        } catch {
            dialogs.photoError = NotesSyncEngine.message(error)
            return
        }
        model.abandon()
        Task { await environment.sync() }
        close()
    }
}

/// Background execution time held for one save. Ending is idempotent: the
/// save and the system's expiration may both ask for it.
@MainActor
private final class NoteSaveBackgroundTime {
    private var identifier = UIBackgroundTaskIdentifier.invalid

    init() {
        identifier = UIApplication.shared.beginBackgroundTask(withName: "Base Notes save") { [self] in
            MainActor.assumeIsolated { self.end() }
        }
    }

    func end() {
        guard identifier != .invalid else { return }
        let ended = identifier
        identifier = .invalid
        UIApplication.shared.endBackgroundTask(ended)
    }
}

/// What the editor says in a banner above the pages.
enum NoteEditorNotices {
    /// Names the pages whose stored ink did not load; nil when all did.
    static func unreadableInk(pageNumbers: [Int]) -> String? {
        let numbers = pageNumbers.sorted().map(String.init)
        guard let last = numbers.last else { return nil }
        guard numbers.count > 1 else {
            return "The ink of page \(last) could not be loaded on this device. Writing on that page is not saved."
        }
        let list = numbers.dropLast().joined(separator: ", ") + " and " + last
        return "The ink of pages \(list) could not be loaded on this device. Writing on those pages is not saved."
    }
}

/// The questions the editor asks before it acts.
struct NoteEditorDialogState {
    var showsRename = false
    var title = ""
    var showsGoToPage = false
    var pageNumber = ""
    var showsDeleteNote = false
    var erasePageID: String?
    /// Something that could not be done, said in an alert.
    var photoError: String?
    /// Back could not save the note first.
    var showsLeaveUnsaved = false
}

private extension View {
    func noteEditorDialogs(
        _ state: Binding<NoteEditorDialogState>,
        model: NoteEditorModel,
        controller: NoteCanvasController,
        deleteNote: @escaping () -> Void,
        leave: @escaping () -> Void
    ) -> some View {
        let pages = model.note.pages
        let erasing = pages.first { $0.id == state.wrappedValue.erasePageID }
        return self
            .alert("Rename Note", isPresented: state.showsRename) {
                TextField("Title", text: state.title)
                    .accessibilityIdentifier("note.rename.title")
                Button("Cancel", role: .cancel) {}
                Button("Rename") { model.setTitle(state.wrappedValue.title) }
            }
            .alert("Go to Page", isPresented: state.showsGoToPage) {
                TextField("1 to \(pages.count)", text: state.pageNumber)
                    .keyboardType(.numberPad)
                    .accessibilityIdentifier("note.goto.number")
                Button("Cancel", role: .cancel) {}
                Button("Go") {
                    guard let number = Int(state.wrappedValue.pageNumber.trimmingCharacters(in: .whitespaces)) else { return }
                    controller.scroll(toPageAt: min(max(number, 1), pages.count) - 1, animated: true)
                }
            } message: {
                Text("This note has \(pages.count) \(pages.count == 1 ? "page" : "pages").")
            }
            .alert("Delete “\(model.note.displayTitle)”?", isPresented: state.showsDeleteNote) {
                Button("Cancel", role: .cancel) {}
                Button("Delete Note", role: .destructive, action: deleteNote)
            } message: {
                Text("The note and its pages are removed from this device and from the Base daemon.")
            }
            .alert(
                "Erase page \((erasing?.index ?? 0) + 1)?",
                isPresented: Binding(
                    get: { state.wrappedValue.erasePageID != nil },
                    set: { if !$0 { state.wrappedValue.erasePageID = nil } }
                )
            ) {
                Button("Cancel", role: .cancel) {}
                Button("Erase Page", role: .destructive) {
                    if let erasing { controller.erasePage(erasing.id) }
                }
            } message: {
                Text("All ink on the page is removed. Pictures and paper stay. This cannot be undone.")
            }
            .alert(
                "That did not work",
                isPresented: Binding(
                    get: { state.wrappedValue.photoError != nil },
                    set: { if !$0 { state.wrappedValue.photoError = nil } }
                )
            ) {
                Button("OK", role: .cancel) {}
            } message: {
                Text(state.wrappedValue.photoError ?? "")
            }
            .alert("Note Not Saved", isPresented: state.showsLeaveUnsaved) {
                Button("Stay", role: .cancel) {}
                Button("Leave Without Saving", role: .destructive, action: leave)
            } message: {
                Text(model.saveError ?? "Some changes to this note are not saved yet.")
            }
    }
}
#endif
