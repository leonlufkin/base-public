import Foundation
import ImageIO
import PencilKit

/// The slow work behind a commit, replaceable so the editor's logic is
/// tested without rendering or Vision.
struct NotePageServices: Sendable {
    /// PNG of the page with its pictures and ink, and with what its
    /// neighbours show inside it; nil when rendering fails.
    var render: @Sendable (NotePage, PKDrawing, [NotePageNeighbour]) async -> Data?
    /// Text recognized in a page PNG.
    var recognize: @Sendable (Data) async throws -> String
    /// Returns when an autosave is due; throws when cancelled.
    var autosaveDelay: @Sendable () async throws -> Void

    /// The page image is rendered for the light appearance whatever the
    /// screen shows: it is what is synced and handed to agents.
    static func live(pictures: NotePictureStore) -> NotePageServices {
        NotePageServices(
            render: { page, drawing, neighbours in
                await Task.detached(priority: .userInitiated) {
                    NotePageRenderer.png(
                        page: page, drawing: drawing, scale: NotePageRenderer.storedScale(of: page),
                        neighbours: neighbours, pictures: { pictures.data($0) })
                }.value
            },
            recognize: { png in try await NoteTextRecognizer.recognize(png: png) },
            autosaveDelay: { try await Task.sleep(nanoseconds: 1_500_000_000) }
        )
    }
}

/// The picture files of one open note: those the library holds and those
/// added since the last commit. Read from any thread, so pictures are
/// decoded off the main one.
final class NotePictureStore: @unchecked Sendable {
    private let library: NotesLibrary
    private let lock = NSLock()
    private var noteID: String
    private var pending: [String: Data] = [:]

    init(library: NotesLibrary, noteID: String) {
        self.library = library
        self.noteID = noteID
    }

    func data(_ digest: String) -> Data? {
        let (id, added) = lock.withLock { (noteID, pending[digest]) }
        return added ?? library.blob(noteID: id, digest: digest)
    }

    func add(_ data: Data, digest: String) {
        lock.withLock { pending[digest] = data }
    }

    /// The not yet stored files among `digests`.
    func pending(among digests: [String]) -> [String: Data] {
        lock.withLock { pending.filter { digests.contains($0.key) } }
    }

    /// The library now holds `digests` under `noteID`.
    func stored(_ digests: some Sequence<String>, noteID: String) {
        lock.withLock {
            self.noteID = noteID
            for digest in digests { pending[digest] = nil }
        }
    }
}

public enum NotePictureError: Error, LocalizedError, Equatable {
    case unreadable
    case tooLarge
    case pageFull
    case noPage

    public var errorDescription: String? {
        switch self {
        case .unreadable: return "The picture could not be read."
        case .tooLarge: return "The picture is larger than \(NoteLimits.maximumBlobBytes >> 20) MB."
        case .pageFull: return "A page holds at most \(NoteLimits.maximumPicturesPerPage) pictures."
        case .noPage: return "The page is no longer in the note."
        }
    }
}

/// One open note: the edits made to it and when they reach the library.
///
/// Edits change the model immediately and are committed together a moment
/// later, so a burst of strokes becomes one revision. A commit renders the
/// pages whose ink, paper or pictures changed, stores their blobs and the
/// note, and then recognizes the new handwriting in the background.
@MainActor
public final class NoteEditorModel: ObservableObject {
    @Published public private(set) var note: Note
    /// The page the editor is showing: the one its scroll position is on.
    @Published public var selectedPageID: String
    @Published public private(set) var hasUnsavedChanges = false
    @Published public private(set) var saveError: String?
    /// Counts ink, paper and picture changes per page, for views that cache
    /// a page's picture.
    @Published public private(set) var pageVersions: [String: Int] = [:]
    /// Pages whose stored ink could not be loaded. They show blank, and ink
    /// drawn on them is not stored: it would replace what could not be read.
    @Published public private(set) var unreadableInkPages: Set<String> = []

    private let library: NotesLibrary
    private let services: NotePageServices
    private let pictures: NotePictureStore
    private let onCommit: (Note) -> Void
    private var drawings: [String: PKDrawing] = [:]
    private var dirtyPages = Set<String>()
    private var dirtyInk = Set<String>()
    private var metadataDirty = false
    private var autosave: Task<Void, Never>?
    private var saving: Task<Bool, Never>?
    private var recognition: [String: Task<Void, Never>] = [:]
    /// For each page this editor has rendered, the neighbours its ink or
    /// pictures reached into then: their images show part of it.
    private var reached: [String: Set<String>] = [:]
    /// Set when the note was deleted from the editor: nothing more is saved.
    private var abandoned = false
    /// Pages stored by one commit.
    static let pagesPerCommit = 8

    /// - Parameter onCommit: called with each revision stored in the library.
    public convenience init(note: Note, library: NotesLibrary, onCommit: @escaping (Note) -> Void = { _ in }) {
        let pictures = NotePictureStore(library: library, noteID: note.id)
        self.init(note: note, library: library, services: .live(pictures: pictures), pictures: pictures, onCommit: onCommit)
    }

    convenience init(note: Note, library: NotesLibrary, services: NotePageServices, onCommit: @escaping (Note) -> Void = { _ in }) {
        self.init(
            note: note, library: library, services: services,
            pictures: NotePictureStore(library: library, noteID: note.id), onCommit: onCommit
        )
    }

    private init(
        note: Note,
        library: NotesLibrary,
        services: NotePageServices,
        pictures: NotePictureStore,
        onCommit: @escaping (Note) -> Void
    ) {
        var note = note
        // The page list is never empty: there is always a page to write on.
        if note.pages.isEmpty { note.pages = [NotePage()] }
        self.note = note
        self.selectedPageID = note.pages[0].id
        self.library = library
        self.services = services
        self.pictures = pictures
        self.onCommit = onCommit
    }

    public var selectedPage: NotePage {
        note.pages.first { $0.id == selectedPageID } ?? note.pages[0]
    }

    public var canAddPage: Bool { note.pages.count < NoteLimits.maximumPages }

    /// The file of a picture on a page, by digest. Callable from any thread.
    public var pictureFile: @Sendable (String) -> Data? {
        { [pictures] digest in pictures.data(digest) }
    }

    // MARK: Edits

    public func setTitle(_ title: String) {
        // The daemon refuses titles with line breaks or over 1024 bytes.
        let clean = title.components(separatedBy: .newlines).joined(separator: " ")
            .truncatedUTF8(maximumBytes: 1024)
        guard clean != note.title else { return }
        note.title = clean
        metadataChanged()
    }

    public func setText(_ text: String) {
        let clean = text.truncatedUTF8(maximumBytes: NoteLimits.maximumTextBytes)
        guard clean != note.text else { return }
        note.text = clean
        metadataChanged()
    }

    /// Adds dictated text to the end of the typed text.
    public func appendDictation(_ piece: String) {
        setText(NoteDictationModel.appending(piece, to: note.text))
    }

    /// The ink of a page: the unsaved drawing if there is one, else the
    /// stored one. A page whose stored ink cannot be read comes back blank
    /// and is listed in `unreadableInkPages`. It stays listed while this
    /// editor is open even if a later read succeeds: the canvas was already
    /// laid out with the blank page, so ink drawn there is not the page's.
    public func drawing(for pageID: String) -> PKDrawing {
        guard let page = note.pages.first(where: { $0.id == pageID }),
              let drawing = loadedDrawing(for: page) else { return PKDrawing() }
        return drawing
    }

    /// A missing blob is not a blank sheet. Display can fall back to an
    /// empty canvas, but a template change must never commit that fallback.
    /// The ink is read from PencilKit's data or, for a page edited where
    /// there is none, built from the page's ink document (`NotePageInk`).
    private func loadedDrawing(for page: NotePage) -> PKDrawing? {
        if let drawing = drawings[page.id] { return drawing }
        guard !page.drawingSHA256.isEmpty || !page.inkSHA256.isEmpty else { return PKDrawing() }
        guard let drawing = NotePageInk.drawing(of: page, noteID: note.id, library: library) else {
            if !unreadableInkPages.contains(page.id) { unreadableInkPages.insert(page.id) }
            return nil
        }
        drawings[page.id] = drawing
        return drawing
    }

    public func setDrawing(_ drawing: PKDrawing, pageID: String) {
        // A page whose stored ink could not be read was shown blank: what
        // is drawn there is not the page's ink and must not replace it.
        guard let page = note.pages.first(where: { $0.id == pageID }), !unreadableInkPages.contains(pageID),
              let current = loadedDrawing(for: page), drawing != current else { return }
        drawings[pageID] = drawing
        dirtyInk.insert(pageID)
        pageChanged(pageID)
    }

    public func setPaper(_ paper: PaperStyle, pageID: String) {
        guard let index = note.pages.firstIndex(where: { $0.id == pageID }),
              note.pages[index].paper != paper else { return }
        note.pages[index].paper = paper
        // The page image shows the paper, so it is rendered again.
        pageChanged(pageID)
    }

    /// A paper change never moves ink. Reject the entire resize if it
    /// would hide marks or a picture on even one of the affected pages.
    /// `setsColor` false leaves each page's colour as it is, also one this
    /// client does not know and shows as white.
    func applyTemplate(_ preset: NoteTemplatePreset, to pageID: String?, resize: Bool, setsColor: Bool = true) -> String? {
        guard preset.isValid else { return "Invalid paper dimensions." }
        if let pageID, !note.pages.contains(where: { $0.id == pageID }) { return "This page no longer exists." }
        if resize {
            let next = CGRect(x: 0, y: 0, width: preset.width, height: preset.height)
            for page in note.pages where pageID == nil || page.id == pageID {
                let old = CGRect(origin: .zero, size: NoteDocumentLayout.size(of: page))
                guard !next.contains(old) else { continue }
                func clipped(_ bounds: CGRect) -> Bool {
                    let visible = old.intersection(bounds)
                    return !visible.isNull && !next.contains(visible)
                }
                let cutsPicture = page.pictures.contains { picture in
                    let box = CGRect(x: -picture.width / 2, y: -picture.height / 2,
                                     width: picture.width, height: picture.height)
                        .applying(CGAffineTransform(rotationAngle: picture.rotation * .pi / 180))
                        .offsetBy(dx: picture.x + picture.width / 2, dy: picture.y + picture.height / 2)
                    return clipped(box)
                }
                guard let ink = loadedDrawing(for: page) else { return "The ink on page \(page.index + 1) is unavailable." }
                // Stroke by stroke: the box around all of them also covers
                // the empty paper between strokes that are far apart.
                if cutsPicture || ink.strokes.contains(where: { clipped($0.renderBounds) }) {
                    return "That size would cut off content on page \(page.index + 1). Choose a larger size or keep the current dimensions."
                }
            }
        }
        for i in note.pages.indices where pageID == nil || note.pages[i].id == pageID {
            let page = note.pages[i]
            guard page.paper != preset.paper || (setsColor && page.paperColor != preset.color)
                    || page.lineSpacing != preset.lineSpacing
                    || (resize && (page.width != preset.width || page.height != preset.height)) else { continue }
            note.pages[i].paper = preset.paper
            if setsColor { note.pages[i].paperColor = preset.color }
            note.pages[i].lineSpacing = preset.lineSpacing
            if resize {
                note.pages[i].width = preset.width
                note.pages[i].height = preset.height
            }
            pageChanged(page.id)
        }
        return nil
    }

    /// Puts a picture on a page: centred, two thirds of the page wide (less
    /// when that would not fit the page's height), above the pictures
    /// already there and under the ink. `file` is a PNG, JPEG or HEIC file.
    @discardableResult
    public func addPicture(file: Data, to pageID: String) throws -> NotePagePicture {
        guard let index = note.pages.firstIndex(where: { $0.id == pageID }) else { throw NotePictureError.noPage }
        let page = note.pages[index]
        guard page.pictures.count < NoteLimits.maximumPicturesPerPage else { throw NotePictureError.pageFull }
        guard file.count <= NoteLimits.maximumBlobBytes else { throw NotePictureError.tooLarge }
        guard let size = Self.uprightPixelSize(of: file) else { throw NotePictureError.unreadable }
        // The size the editor lays the page out at: a damaged page's own
        // numbers may not be usable.
        let paper = NoteDocumentLayout.size(of: page)
        var width = paper.width * 2 / 3
        var height = width * size.height / size.width
        let tallest = paper.height * 0.9
        if height > tallest {
            width *= tallest / height
            height = tallest
        }
        let digest = NoteDigest.sha256(file)
        let picture = NotePagePicture(
            sha256: digest,
            x: (paper.width - width) / 2, y: (paper.height - height) / 2,
            width: width, height: height
        )
        pictures.add(file, digest: digest)
        note.pages[index].pictures.append(picture)
        pageChanged(pageID)
        return picture
    }

    /// Takes the topmost picture the owner placed off a page. A page's
    /// backdrop is the page itself and stays.
    public func removeTopPicture(pageID: String) {
        guard let index = note.pages.firstIndex(where: { $0.id == pageID }),
              let top = note.pages[index].loosePictures.last else { return }
        note.pages[index].pictures.removeAll { $0.id == top.id }
        pageChanged(pageID)
    }

    /// Pixel size of a picture file as it is shown, after its orientation
    /// tag is applied; nil when the file is not a picture.
    nonisolated static func uprightPixelSize(of file: Data) -> CGSize? {
        guard let source = CGImageSourceCreateWithData(file as CFData, nil),
              let properties = CGImageSourceCopyPropertiesAtIndex(source, 0, nil) as? [CFString: Any],
              let width = (properties[kCGImagePropertyPixelWidth] as? NSNumber)?.doubleValue,
              let height = (properties[kCGImagePropertyPixelHeight] as? NSNumber)?.doubleValue,
              width >= 1, height >= 1 else { return nil }
        let orientation = (properties[kCGImagePropertyOrientation] as? NSNumber)?.intValue ?? 1
        // Orientations 5 to 8 are rotated a quarter turn.
        return (5...8).contains(orientation) ? CGSize(width: height, height: width) : CGSize(width: width, height: height)
    }

    /// Adds an empty page after `pageID` (after the last page when nil),
    /// with the same paper, and selects it. Returns nil at the page limit.
    @discardableResult
    public func addPage(after pageID: String? = nil) -> NotePage? {
        guard canAddPage else { return nil }
        let position = note.pages.firstIndex { $0.id == pageID } ?? note.pages.count - 1
        let page = note.pages[position].emptyPageWithSamePaper()
        note.pages.insert(page, at: position + 1)
        note.renumberPages()
        selectedPageID = page.id
        metadataChanged()
        return page
    }

    /// Removes a page and selects its neighbour. Deleting the only page
    /// leaves one empty page in its place.
    public func deletePage(_ pageID: String) {
        guard let index = note.pages.firstIndex(where: { $0.id == pageID }) else { return }
        let removed = note.pages.remove(at: index)
        drawings[pageID] = nil
        dirtyPages.remove(pageID)
        dirtyInk.remove(pageID)
        pageVersions[pageID] = nil
        reached[pageID] = nil
        if unreadableInkPages.contains(pageID) { unreadableInkPages.remove(pageID) }
        recognition.removeValue(forKey: pageID)?.cancel()
        if note.pages.isEmpty {
            note.pages = [removed.emptyPageWithSamePaper()]
        }
        note.renumberPages()
        if selectedPageID == pageID {
            selectedPageID = note.pages[min(index, note.pages.count - 1)].id
        }
        metadataChanged()
    }

    /// Moves a page so that it ends up at `index` in the page order.
    public func movePage(_ pageID: String, to index: Int) {
        guard let from = note.pages.firstIndex(where: { $0.id == pageID }) else { return }
        let destination = min(max(0, index), note.pages.count - 1)
        guard destination != from else { return }
        let page = note.pages.remove(at: from)
        note.pages.insert(page, at: destination)
        note.renumberPages()
        metadataChanged()
    }

    /// Schedules one save when a page still has ink without its ink
    /// document: every save adds the documents that are missing, so this is
    /// the one-time upgrade of a note written before they existed. The
    /// editor calls it when it opens a note. Nothing is scheduled, and no
    /// revision made, for a note that has them all.
    public func addMissingInkDocuments() {
        guard note.pages.contains(where: { !$0.drawingSHA256.isEmpty && $0.inkSHA256.isEmpty }) else { return }
        scheduleAutosave()
    }

    // MARK: Saving

    /// Commits everything not yet stored. Returns once the library holds
    /// the edits or `saveError` says why not.
    public func flush() async {
        autosave?.cancel()
        autosave = nil
        while hasUnsavedChanges, !abandoned {
            if let saving {
                _ = await saving.value
                continue
            }
            let task = Task { await self.commit() }
            saving = task
            let stored = await task.value
            saving = nil
            // A commit that stored nothing (it failed, or the note was
            // abandoned) would only repeat itself.
            if !stored { return }
        }
    }

    /// Saves and waits for handwriting recognition, so the revision handed
    /// to an agent carries the text of the ink it shows. Returns the id of
    /// the stored note, or nil when the library does not hold the note as
    /// it is on screen: `saveError` then says why, when there is a reason.
    public func prepareForHandoff() async -> String? {
        await flush()
        while let task = recognition.values.first {
            await task.value
        }
        await flush()
        guard saveError == nil, !hasUnsavedChanges else { return nil }
        return note.id
    }

    /// Drops every edit not yet stored and stores nothing from now on. For
    /// a note that is being deleted: a later save would bring it back as a
    /// conflict copy.
    public func abandon() {
        abandoned = true
        autosave?.cancel()
        autosave = nil
        recognition.values.forEach { $0.cancel() }
        recognition = [:]
        dirtyPages = []
        dirtyInk.removeAll()
        metadataDirty = false
        hasUnsavedChanges = false
    }

    private func metadataChanged() {
        metadataDirty = true
        scheduleAutosave()
    }

    private func pageChanged(_ pageID: String) {
        dirtyPages.insert(pageID)
        pageVersions[pageID, default: 0] += 1
        scheduleAutosave()
    }

    /// The first edit starts the timer and later edits ride along, so
    /// continuous writing is saved at a steady interval instead of only
    /// when the pen rests.
    private func scheduleAutosave() {
        guard !abandoned else { return }
        hasUnsavedChanges = true
        guard autosave == nil else { return }
        autosave = Task { [weak self, services] in
            do { try await services.autosaveDelay() } catch { return }
            guard let self, !Task.isCancelled else { return }
            self.autosave = nil
            await self.flush()
        }
    }

    /// Stores what changed. Returns whether the library took a revision.
    private func commit() async -> Bool {
        struct Rendered {
            var drawing = ""
            /// Digest of the page's ink document.
            var inkDocument = ""
            var image = ""
            /// The page's change count when it was rendered; nil for a page
            /// rendered again only for what a neighbour shows in it.
            var version: Int?
            var ink: PKDrawing
            var reaches = Set<String>()
        }
        // A page that left the note has nothing to store.
        let present = Set(note.pages.map(\.id))
        dirtyPages.formIntersection(present)
        dirtyInk.formIntersection(present)
        // A few pages at a time, in page order: a change to every page of a
        // long note is stored as it is rendered, and its page images are
        // never all in memory at once.
        let batch = note.pages.map(\.id).filter { dirtyPages.contains($0) }.prefix(Self.pagesPerCommit)
        var reachedBefore: [String: Set<String>] = [:]
        for pageID in batch { reachedBefore[pageID] = reached[pageID] ?? storedReach(of: pageID) }
        var blobs: [String: Data] = [:]
        var rendered: [String: Rendered] = [:]
        for pageID in batch {
            guard let page = note.pages.first(where: { $0.id == pageID }) else { continue }
            guard let drawing = loadedDrawing(for: page) else {
                saveError = "The ink on page \(page.index + 1) could not be loaded."
                return false
            }
            var result = Rendered(version: pageVersions[pageID] ?? 0, ink: drawing)
            if !dirtyInk.contains(pageID) {
                result.drawing = page.drawingSHA256
                result.inkDocument = page.inkSHA256
            } else if !drawing.strokes.isEmpty {
                let data = drawing.dataRepresentation()
                result.drawing = NoteDigest.sha256(data)
                blobs[result.drawing] = data
                // The same strokes in the form every client can draw. It is
                // written off the main thread: the pen may still be moving.
                let (noteID, storedInk, library) = (note.id, page.inkSHA256, library)
                let document = await Task.detached(priority: .userInitiated) {
                    NotePageInk.documentBlob(of: drawing, replacing: storedInk, noteID: noteID, library: library)
                }.value
                if let document {
                    result.inkDocument = document.digest
                    blobs[document.digest] = document.data
                }
            }
            let layout = NoteDocumentLayout(pages: note.pages)
            let neighbours = layout.neighbours(of: pageID, pages: note.pages) { self.ink(of: $0) }
            result.reaches = layout.reach(of: pageID, pages: note.pages) { _ in drawing }
            // A page with nothing on it has no image; one with only
            // pictures, or only what crosses over from a neighbour, has the
            // image of those.
            if !drawing.strokes.isEmpty || !page.pictures.isEmpty || !neighbours.isEmpty {
                guard let png = await services.render(page, drawing, neighbours) else {
                    saveError = "Page \(page.index + 1) could not be rendered."
                    return false
                }
                result.image = NoteDigest.sha256(png)
                blobs[result.image] = png
            }
            rendered[pageID] = result
        }
        // Ink or a picture that crosses a page break shows in the next
        // page's image too: a neighbour a changed page reaches into, or
        // reached into before the change, is rendered again. Its own ink is
        // as stored.
        var crossed = Set<String>()
        for pageID in batch {
            guard let result = rendered[pageID] else { continue }
            crossed.formUnion(result.reaches)
            crossed.formUnion(reachedBefore[pageID] ?? [])
        }
        for pageID in note.pages.map(\.id) where crossed.contains(pageID) {
            // A changed neighbour is rendered in its own turn.
            guard !abandoned, !dirtyPages.contains(pageID), rendered[pageID] == nil,
                  let page = note.pages.first(where: { $0.id == pageID }),
                  let drawing = loadedDrawing(for: page) else { continue }
            let neighbours = NoteDocumentLayout(pages: note.pages)
                .neighbours(of: pageID, pages: note.pages) { self.ink(of: $0) }
            var result = Rendered(drawing: page.drawingSHA256, inkDocument: page.inkSHA256, version: nil, ink: drawing)
            if !drawing.strokes.isEmpty || !page.pictures.isEmpty || !neighbours.isEmpty {
                // When it cannot be drawn its stored image stays: the change
                // that was made is saved all the same.
                guard let png = await services.render(page, drawing, neighbours) else { continue }
                result.image = NoteDigest.sha256(png)
                blobs[result.image] = png
            }
            rendered[pageID] = result
        }
        // A page with one form of its ink and not the other gets the other
        // with this revision: the ink document of a page written before ink
        // documents existed, PencilKit's data of a page edited without
        // PencilKit. Ink that is being changed is stored in its own turn.
        var incomplete: [NotePageInk.Incomplete] = []
        for page in note.pages where page.drawingSHA256.isEmpty != page.inkSHA256.isEmpty && !dirtyInk.contains(page.id) {
            guard !abandoned, let drawing = loadedDrawing(for: page), !drawing.strokes.isEmpty else { continue }
            incomplete.append(NotePageInk.Incomplete(
                pageID: page.id, drawingSHA256: page.drawingSHA256, inkSHA256: page.inkSHA256, drawing: drawing))
        }
        let completed = await NotePageInk.missingBlobs(for: incomplete, noteID: note.id, library: library)
        guard !abandoned else { return false }
        // Rendering suspended; pages may have changed or gone since.
        var toRecognize: [String: Reading] = [:]
        // Pages stay dirty until the library holds their blobs: a failed
        // commit renders them again.
        var settled = Set<String>()
        // Digests are applied to a copy: when the commit fails the open note
        // still names only blobs the library holds.
        var candidate = note
        for (pageID, result) in rendered {
            guard let index = candidate.pages.firstIndex(where: { $0.id == pageID }) else { continue }
            let page = candidate.pages[index]
            let inkChanged = page.drawingSHA256 != result.drawing || page.inkSHA256 != result.inkDocument
            if inkChanged, result.drawing.isEmpty, result.inkDocument.isEmpty {
                candidate.pages[index].recognizedText = ""
                recognition.removeValue(forKey: pageID)?.cancel()
            } else if inkChanged || (page.imageSHA256 != result.image && recognition[pageID] != nil),
                      let png = blobs[result.image] {
                // Also when only the image changed under a reading that is
                // on its way: its result would be dropped as stale.
                toRecognize[pageID] = reading(of: page, ink: result.ink, image: result.image, png: png)
            }
            candidate.pages[index].drawingSHA256 = result.drawing
            candidate.pages[index].inkSHA256 = result.inkDocument
            candidate.pages[index].imageSHA256 = result.image
            if let version = result.version, pageVersions[pageID] ?? 0 == version { settled.insert(pageID) }
        }
        var completedPages = 0
        for page in incomplete {
            // Not when the page's ink changed or was stored while its
            // other form was being made.
            guard let blob = completed[page.pageID], !dirtyInk.contains(page.pageID),
                  let index = candidate.pages.firstIndex(where: { $0.id == page.pageID }),
                  candidate.pages[index].drawingSHA256 == page.drawingSHA256,
                  candidate.pages[index].inkSHA256 == page.inkSHA256 else { continue }
            if page.inkSHA256.isEmpty {
                candidate.pages[index].inkSHA256 = blob.digest
            } else {
                candidate.pages[index].drawingSHA256 = blob.digest
            }
            blobs[blob.digest] = blob.data
            completedPages += 1
        }
        // A save asked for only to add ink documents, with none to add
        // (their ink cannot be read), stores no revision.
        if rendered.isEmpty, completedPages == 0, !metadataDirty {
            hasUnsavedChanges = !dirtyPages.isEmpty
            return false
        }
        // Picture files added since the last commit travel with the first
        // revision that names them.
        let pictureDigests = candidate.pages.flatMap { $0.pictures.map(\.sha256) }
        blobs.merge(pictures.pending(among: pictureDigests)) { current, _ in current }
        do {
            let previousID = note.id
            let stored = try library.commit(candidate, blobs: blobs)
            pictures.stored(pictureDigests, noteID: stored.id)
            dirtyPages.subtract(settled)
            dirtyInk.subtract(settled)
            if stored.id != previousID {
                // The edit was kept as a conflict copy with ids of its own.
                var remapped: [String: PKDrawing] = [:]
                var renamed: [String: String] = [:]
                var selected = stored.pages.first?.id ?? selectedPageID
                for (old, new) in zip(note.pages, stored.pages) {
                    remapped[new.id] = drawings[old.id]
                    renamed[old.id] = new.id
                    if old.id == selectedPageID { selected = new.id }
                    if let reading = toRecognize.removeValue(forKey: old.id) { toRecognize[new.id] = reading }
                }
                drawings = remapped
                // Pages still waiting for their turn stay dirty in the copy.
                dirtyPages = Set(dirtyPages.compactMap { renamed[$0] })
                dirtyInk = Set(dirtyInk.compactMap { renamed[$0] })
                pageVersions = [:]
                reached = [:]
                unreadableInkPages = Set(unreadableInkPages.compactMap { renamed[$0] })
                recognition.values.forEach { $0.cancel() }
                recognition = [:]
                note = stored
                selectedPageID = selected
            } else {
                note = stored
                for (pageID, result) in rendered where result.version != nil { reached[pageID] = result.reaches }
            }
            metadataDirty = false
            hasUnsavedChanges = !dirtyPages.isEmpty
            saveError = nil
            onCommit(stored)
            for (pageID, reading) in toRecognize { recognize(pageID: pageID, reading: reading) }
            return true
        } catch {
            saveError = NotesSyncEngine.message(error)
            return false
        }
    }

    private func ink(of pageID: String) -> PKDrawing? {
        note.pages.first { $0.id == pageID }.flatMap { loadedDrawing(for: $0) }
    }

    /// The neighbours a page's ink or pictures reach into as the library
    /// holds it: what their stored images may show of it, for a page this
    /// editor has not rendered yet.
    private func storedReach(of pageID: String) -> Set<String> {
        guard let stored = library.note(id: note.id),
              let page = stored.pages.first(where: { $0.id == pageID }) else { return [] }
        return NoteDocumentLayout(pages: stored.pages).reach(of: pageID, pages: stored.pages) { _ in
            guard !page.drawingSHA256.isEmpty || !page.inkSHA256.isEmpty else { return nil }
            // Unchanged ink is the ink in memory; changed ink is read once
            // more as it was.
            if !dirtyInk.contains(pageID), let current = drawings[pageID] { return current }
            return NotePageInk.drawing(of: page, noteID: stored.id, library: library)
        }
    }

    /// What is read for a page's recognized text, and the page image the
    /// text belongs to.
    private struct Reading {
        enum Source {
            /// The page image.
            case page(Data)
            /// Ink to be drawn alone on an empty sheet.
            case added(PKDrawing, sheet: NotePage)
        }

        var image: String
        var source: Source
    }

    /// Follows the text Notability recognized on an imported page; what is
    /// read from ink added in Base comes after it.
    static let addedInkMarker = "\n\n[Added in Base]\n"

    private func reading(of page: NotePage, ink: PKDrawing, image: String, png: Data) -> Reading {
        // The text an imported page came with is far better than what is
        // read from its image: it stays, and only ink added since is read.
        guard !page.recognizedText.isEmpty, NotabilityImporter.isImportedPage(page, noteID: note.id) else {
            return Reading(image: image, source: .page(png))
        }
        // The import dates every stroke it makes with the note's creation.
        let created = note.created
        let added = ink.strokes.filter { abs($0.path.creationDate.timeIntervalSince(created)) > 1 }
        var sheet = page
        sheet.paper = .blank
        sheet.paperColor = .white
        sheet.pictures = []
        return Reading(image: image, source: .added(PKDrawing(strokes: added), sheet: sheet))
    }

    private func recognize(pageID: String, reading: Reading) {
        recognition[pageID]?.cancel()
        let task = Task { [weak self, services] in
            var read: String?
            switch reading.source {
            case .page(let png):
                read = try? await services.recognize(png)
            case .added(let ink, let sheet):
                if ink.strokes.isEmpty {
                    read = ""
                } else if let png = await services.render(sheet, ink, []) {
                    read = try? await services.recognize(png)
                }
            }
            guard let self, !Task.isCancelled else { return }
            self.recognition[pageID] = nil
            // Ink drawn since belongs to a later image, with its own pass.
            guard var text = read, let index = self.note.pages.firstIndex(where: { $0.id == pageID }),
                  self.note.pages[index].imageSHA256 == reading.image else { return }
            if case .added = reading.source {
                let current = self.note.pages[index].recognizedText
                let marker = NoteEditorModel.addedInkMarker
                let imported = current.range(of: marker).map { String(current[..<$0.lowerBound]) } ?? current
                let added = text.trimmingCharacters(in: .whitespacesAndNewlines)
                text = (added.isEmpty ? imported : imported + marker + added)
                    .truncatedUTF8(maximumBytes: NoteLimits.maximumRecognizedTextBytes)
            }
            guard self.note.pages[index].recognizedText != text else { return }
            self.note.pages[index].recognizedText = text
            self.metadataChanged()
        }
        recognition[pageID] = task
    }
}
