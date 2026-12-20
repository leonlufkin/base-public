import Foundation
import PencilKit

/// A stored page's ink as PencilKit draws it, and a drawing as the two blobs
/// a page stores for it.
///
/// A page's ink of record is its `base-ink` document (`inkSHA256`);
/// `drawingSHA256` is PencilKit's own data for the same strokes, which loads
/// faster. A page edited where PencilKit does not exist has only the
/// document, and a page written before ink documents existed has only the
/// PencilKit data.
enum NotePageInk {
    /// What is remembered of an ink document, by its digest: the drawing
    /// built from it, so a page edited on a desktop is converted once and
    /// not at every opening, and its strokes' identifiers, so the next
    /// document written for the page keeps them.
    private final class Entry {
        let drawing: PKDrawing?
        let identities: NoteInkIdentities

        init(drawing: PKDrawing?, identities: NoteInkIdentities) {
            self.drawing = drawing
            self.identities = identities
        }
    }

    private static let cache: NSCache<NSString, Entry> = {
        let cache = NSCache<NSString, Entry>()
        // Counted in control points and strokes kept; memory pressure
        // empties it sooner.
        cache.totalCostLimit = NoteInkLimits.maximumPoints
        return cache
    }()

    private static func remember(_ document: NoteInkDocument, drawing: PKDrawing?, digest: String) {
        let points = drawing == nil ? 0 : document.strokes.reduce(0) { $0 + $1.points.count }
        cache.setObject(
            Entry(drawing: drawing, identities: NoteInkIdentities(document: document)),
            forKey: digest as NSString, cost: points + document.strokes.count)
    }

    /// The ink of `page` as the library holds it: an empty drawing for a
    /// page without ink, nil when its ink cannot be read. PencilKit's data
    /// is preferred; without it, or when it is damaged, the drawing is built
    /// from the ink document. Nothing is stored for that: showing a page
    /// must not make a revision of its note.
    ///
    /// PencilKit reads some damaged data as a drawing without strokes
    /// instead of refusing it, and a stored drawing always has strokes, so
    /// an empty one counts as unreadable.
    static func drawing(of page: NotePage, noteID: String, library: NotesLibrary) -> PKDrawing? {
        if !page.drawingSHA256.isEmpty,
           let data = library.blob(noteID: noteID, digest: page.drawingSHA256),
           let drawing = try? PKDrawing(data: data), !drawing.strokes.isEmpty {
            return drawing
        }
        guard !page.inkSHA256.isEmpty else { return page.drawingSHA256.isEmpty ? PKDrawing() : nil }
        if let drawing = cache.object(forKey: page.inkSHA256 as NSString)?.drawing { return drawing }
        guard let data = library.blob(noteID: noteID, digest: page.inkSHA256),
              let document = try? NoteInkDocument(data: data) else { return nil }
        let drawing = NoteInkCodec.drawing(from: document)
        remember(document, drawing: drawing, digest: page.inkSHA256)
        return drawing
    }

    struct Blob: Sendable {
        var digest: String
        var data: Data
    }

    /// The ink document of `drawing` as a blob. `storedDigest` names the
    /// document the page has now (empty: none); strokes it also holds keep
    /// their identifiers. Nil when the page has more ink than a document
    /// may hold: it then keeps only its PencilKit data.
    ///
    /// Reading every point of a full page takes a while, so call it off the
    /// main thread.
    static func documentBlob(
        of drawing: PKDrawing, replacing storedDigest: String, noteID: String, library: NotesLibrary
    ) -> Blob? {
        var identities: NoteInkIdentities?
        if !storedDigest.isEmpty {
            identities = cache.object(forKey: storedDigest as NSString)?.identities
            if identities == nil, let data = library.blob(noteID: noteID, digest: storedDigest),
               let stored = try? NoteInkDocument(data: data) {
                identities = NoteInkIdentities(document: stored)
            }
        }
        let document = NoteInkCodec.document(from: drawing, identities: identities)
        guard let data = document.blobData() else { return nil }
        let digest = NoteDigest.sha256(data)
        if cache.object(forKey: digest as NSString) == nil { remember(document, drawing: nil, digest: digest) }
        return Blob(digest: digest, data: data)
    }

    /// One page that has only one of its two ink blobs.
    struct Incomplete: Sendable {
        var pageID: String
        /// The page's digests when it was found incomplete.
        var drawingSHA256: String
        var inkSHA256: String
        var drawing: PKDrawing
    }

    /// The blob each of `pages` lacks, by page id: the ink document of a
    /// page written before ink documents existed, PencilKit's data of a
    /// page edited without PencilKit. Converts off the calling thread.
    static func missingBlobs(for pages: [Incomplete], noteID: String, library: NotesLibrary) async -> [String: Blob] {
        guard !pages.isEmpty else { return [:] }
        return await Task.detached(priority: .userInitiated) {
            var blobs: [String: Blob] = [:]
            for page in pages {
                if page.inkSHA256.isEmpty {
                    blobs[page.pageID] = documentBlob(of: page.drawing, replacing: "", noteID: noteID, library: library)
                } else {
                    let data = page.drawing.dataRepresentation()
                    blobs[page.pageID] = Blob(digest: NoteDigest.sha256(data), data: data)
                }
            }
            return blobs
        }.value
    }
}
