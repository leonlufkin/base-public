import CoreGraphics
import Foundation
import PencilKit

/// What importing one Notability note did.
public struct NotabilityImportResult: Sendable {
    /// Something in the Notability note that is not in the Base note.
    public struct Skipped: Equatable, Sendable {
        public enum Item: String, Sendable {
            case stroke, shape, picture
            case pdf = "PDF"
            case textBox = "text box"
            case recognizedText = "page of recognized text"

            var plural: String {
                switch self {
                case .textBox: return "text boxes"
                case .recognizedText: return "pages of recognized text"
                case .stroke, .shape, .picture, .pdf: return rawValue + "s"
                }
            }
        }

        public var item: Item
        public var count: Int
        public var reason: String

        /// For example "3 strokes: the ink data ends early".
        public var description: String {
            "\(NotabilityImportResult.counted(count, item.rawValue, item.plural)): \(reason)"
        }
    }

    /// The Base note, as stored.
    public var note: Note
    /// The same Notability note was imported before; `note` is that import
    /// and nothing was written.
    public var alreadyImported = false
    /// With `alreadyImported`: the folder has pictures the note lacks, and
    /// they were not added because the note was edited in Base since.
    public var editedSinceImport = false
    /// Ink strokes imported, each one `PKStroke`.
    public var strokes = 0
    /// Shapes imported, each one `PKStroke` of constant width.
    public var shapes = 0
    public var pictures = 0
    /// Pictures added to a note imported before, when their files were
    /// missing; `note` is then the next revision of that import.
    public var addedPictures = 0
    public var skipped: [Skipped] = []
    /// Largest distance, in points, between a curve Notability stored and
    /// the stroke drawn for it.
    public var largestCurveError = 0.0

    /// One plain sentence for the library, for example
    /// "Imported Stats 300a: 4 pages, 2,297 strokes, 2 pictures".
    public var summary: String {
        if alreadyImported {
            return editedSinceImport
                ? "“\(note.displayTitle)” was imported before and edited in Base since, so its missing photos were not added"
                : "“\(note.displayTitle)” was imported before and is already in your notes"
        }
        var parts = [
            Self.counted(note.pages.count, "page", "pages"), Self.counted(strokes + shapes, "stroke", "strokes"),
        ]
        if pictures > 0 { parts.append(Self.counted(pictures, "picture", "pictures")) }
        var text = "Imported \(note.displayTitle)"
        if addedPictures > 0 {
            text += " again with \(Self.counted(addedPictures, "photo", "photos")) that "
                + (addedPictures == 1 ? "was" : "were") + " missing before"
        }
        text += ": \(parts.joined(separator: ", "))"
        if !skipped.isEmpty {
            text += ". Left out: " + skipped.map(\.description).joined(separator: "; ")
        }
        return text
    }

    static func counted(_ count: Int, _ one: String, _ many: String) -> String {
        "\(count.formatted(.number)) \(count == 1 ? one : many)"
    }
}

/// Builds a Base note from a Notability `.nbn` folder.
///
/// Every stroke stays ink: one Notability stroke is one `PKStroke` on the
/// page that holds the middle of its height, never a picture of it.
enum NotabilityImporter {
    /// One import runs at a time, so two requests for the same folder
    /// cannot both find the note absent and store it twice.
    static let lock = NSLock()

    struct Built {
        var result: NotabilityImportResult
        var blobs: [String: Data]
    }

    /// The identifier of the Base note for a `Session.plist`: a function of
    /// its bytes, so importing the same file again finds the first import.
    /// An edit in Notability changes the bytes and so imports as a new note.
    static func noteID(session: Data) -> String {
        NoteID.derived(from: "notability", salt: NoteDigest.sha256(session))
    }

    static func build(folder: URL, session: Data, id: String) throws -> Built {
        var document = try NotabilityReader.read(folder: folder, session: session)
        guard !document.isEmpty else { throw NotabilityImportError.nothingToImport }
        let layout = NotabilityLayout(pageWidth: document.pageWidth, paper: document.paper)
        let created = document.created ?? Date()
        var result = NotabilityImportResult(note: Note(id: id))
        var blobs: [String: Data] = [:]
        var contents: [Int: PageContent] = [:]

        // Fitting the curves is most of an import's time and is arithmetic
        // only, so every stroke is fitted at once. The strokes are then made
        // and placed one at a time, in the note's order.
        let strokePages = document.strokes.map { layout.page(at: middle(ofChain: $0.points)) }
        let paths = NotabilityInk.paths(
            of: document.strokes, offsets: strokePages.map { $0.map(layout.offset(toPage:)) })
        for (index, stroke) in document.strokes.enumerated() {
            guard let page = strokePages[index] else {
                document.skipped.add(.stroke, "it lies below the last page a note can have")
                continue
            }
            guard let path = paths[index], let converted = NotabilityInk.convert(stroke, along: path, date: created) else {
                document.skipped.add(.stroke, "it has no points")
                continue
            }
            contents[page, default: PageContent()].strokes.append(converted.stroke)
            result.strokes += 1
            result.largestCurveError = max(result.largestCurveError, converted.error)
        }
        // Notability keeps shapes apart from strokes and does not say which
        // lies on top; they go above the page's handwriting.
        for shape in document.shapes {
            guard let page = layout.page(at: middle(of: shape.geometry.outline)) else {
                document.skipped.add(.shape, "it lies below the last page a note can have")
                continue
            }
            guard let converted = NotabilityInk.convert(shape, offset: layout.offset(toPage: page), date: created) else {
                document.skipped.add(.shape, "it has no points")
                continue
            }
            contents[page, default: PageContent()].strokes.append(converted.stroke)
            result.shapes += 1
            result.largestCurveError = max(result.largestCurveError, converted.error)
        }
        // The last page a picture reaches down into from the page above.
        var lastPageReached = 0
        for (index, picture) in document.pictures.enumerated() {
            do {
                // A picture belongs to the page that holds its top edge.
                guard let page = layout.page(of: picture) else {
                    throw NotabilityPictures.Failure.skipped("its place is not on a page")
                }
                guard contents[page, default: PageContent()].pictures.count < NoteLimits.maximumPicturesPerPage else {
                    throw NotabilityPictures.Failure.skipped(
                        "a page holds at most \(NoteLimits.maximumPicturesPerPage) pictures")
                }
                let file = try NotabilityPictures.file(for: picture, in: folder)
                let digest = NoteDigest.sha256(file)
                blobs[digest] = file
                let origin = layout.point(picture.origin, onPage: page)
                contents[page, default: PageContent()].pictures.append(NotePagePicture(
                    id: NoteID.derived(from: id, salt: "picture|\(index)"),
                    sha256: digest,
                    x: origin.x, y: origin.y,
                    width: picture.size.width, height: picture.size.height,
                    rotation: picture.rotation
                ))
                result.pictures += 1
                // What hangs below the page's edge shows on the next page,
                // which therefore exists.
                if picture.bottom > Double(page + 1) * layout.pageHeight, page + 1 < NoteLimits.maximumPages {
                    lastPageReached = max(lastPageReached, page + 1)
                }
            } catch NotabilityPictures.Failure.skipped(let reason) {
                document.skipped.add(.picture, reason)
            }
        }

        let pageCount = max(contents.keys.max() ?? 0, lastPageReached) + 1
        var pages: [NotePage] = []
        var drawings: [String: PKDrawing] = [:]
        for index in 0..<pageCount {
            let content = contents[index] ?? PageContent()
            var page = NotePage(
                id: NoteID.derived(from: id, salt: "page|\(index)"),
                index: index,
                paper: layout.paper,
                width: layout.pageWidth,
                height: layout.pageHeight,
                lineSpacing: layout.lineSpacing,
                recognizedText: document.recognizedText[index] ?? "",
                pictures: content.pictures
            )
            if !content.strokes.isEmpty {
                autoreleasepool {
                    let drawing = PKDrawing(strokes: content.strokes)
                    let data = drawing.dataRepresentation()
                    page.drawingSHA256 = NoteDigest.sha256(data)
                    blobs[page.drawingSHA256] = data
                    // The same strokes as the ink document other clients draw.
                    if let ink = NoteInkCodec.document(from: drawing).blobData() {
                        page.inkSHA256 = NoteDigest.sha256(ink)
                        blobs[page.inkSHA256] = ink
                    }
                    drawings[page.id] = drawing
                }
            }
            pages.append(page)
        }
        // A page's image also shows the ink and pictures that reach into it
        // from the pages beside it, as the editor's canvas does, so every
        // page's ink exists before the first page is drawn.
        let pageLayout = NoteDocumentLayout(pages: pages)
        for index in pages.indices {
            // Each page's bitmap is released before the next is drawn.
            try autoreleasepool {
                let page = pages[index]
                let neighbours = pageLayout.neighbours(of: page.id, pages: pages, drawing: { drawings[$0] })
                guard !page.isEmpty || !neighbours.isEmpty else { return }
                let image = try render(page, drawing: drawings[page.id], neighbours: neighbours, blobs: blobs)
                pages[index].imageSHA256 = NoteDigest.sha256(image)
                blobs[pages[index].imageSHA256] = image
            }
        }
        document.skipped.add(
            .recognizedText, "its page has nothing else on it",
            count: document.recognizedText.keys.filter { $0 >= pageCount }.count)

        result.note = Note(
            id: id,
            title: document.title,
            created: created,
            updated: document.modified ?? created,
            text: document.typedText,
            pages: pages
        )
        result.skipped = document.skipped.entries
        return Built(result: result, blobs: blobs)
    }

    private struct PageContent {
        var strokes: [PKStroke] = []
        var pictures: [NotePagePicture] = []
    }

    /// The page as the PNG stored beside its ink, at the usual scale or the
    /// largest lower one whose file fits a blob.
    private static func render(
        _ page: NotePage,
        drawing: PKDrawing?,
        neighbours: [NotePageNeighbour],
        blobs: [String: Data]
    ) throws -> Data {
        for scale in [NotePageRenderer.pageScale, 1.5, 1] {
            if let png = NotePageRenderer.png(
                page: page, drawing: drawing, scale: scale, neighbours: neighbours, pictures: { blobs[$0] }),
               png.count <= NoteLimits.maximumBlobBytes {
                return png
            }
        }
        throw NotabilityImportError.unreadable("page \(page.index + 1) cannot be drawn")
    }

    /// Height halfway between the highest and lowest points the curve of a
    /// Bézier chain passes through: every third point from the first. The
    /// handles between them can lie far from the curve. A list that is not
    /// 3k + 1 points long is no such chain and is judged by all its points.
    private static func middle(ofChain points: [CGPoint]) -> Double {
        guard points.count % 3 == 1 else { return middle(of: points) }
        return middle(of: stride(from: 0, to: points.count, by: 3).lazy.map { points[$0] })
    }

    /// Height halfway between the highest and lowest of `points`.
    private static func middle<Points: Sequence>(of points: Points) -> Double where Points.Element == CGPoint {
        var low = Double.infinity, high = -Double.infinity
        for point in points {
            low = min(low, Double(point.y))
            high = max(high, Double(point.y))
        }
        return low <= high ? (low + high) / 2 : .nan
    }

    /// How many pictures an import of the note would place now, judged
    /// without decoding any: each has a place on a page and a file to read.
    static func offeredPictures(folder: URL, session: Data) -> Int {
        guard let document = try? NotabilityReader.read(folder: folder, session: session) else { return 0 }
        let layout = NotabilityLayout(pageWidth: document.pageWidth, paper: document.paper)
        var placed: [Int: Int] = [:]
        for picture in document.pictures {
            guard let page = layout.page(of: picture), placed[page, default: 0] < NoteLimits.maximumPicturesPerPage,
                  NotabilityPictures.hasFile(for: picture, in: folder) else { continue }
            placed[page, default: 0] += 1
        }
        return placed.values.reduce(0, +)
    }
}

// MARK: What an import left in a note

extension NotabilityImporter {
    /// True when `page` carries the identifier an import of note `noteID`
    /// gives one of its pages.
    static func isImportedPage(_ page: NotePage, noteID: String) -> Bool {
        func isPage(_ index: Int) -> Bool { NoteID.derived(from: noteID, salt: "page|\(index)") == page.id }
        // An import's pages are in order, so the page's own place answers
        // for nearly every imported page with one derivation.
        let own = page.index
        if own >= 0, own < NoteLimits.maximumPages, isPage(own) { return true }
        for index in 0..<NoteLimits.maximumPages where index != own && isPage(index) { return true }
        return false
    }

    /// True when `note` is what an import stored and nothing was done to it
    /// since: its first revision, every page one the import made.
    static func isUntouchedImport(_ note: Note) -> Bool {
        note.revision == 1 && !note.pages.isEmpty && note.pages.allSatisfy { isImportedPage($0, noteID: note.id) }
    }
}

extension NotabilityLayout {
    /// What moves a canvas point into `page`'s own coordinates.
    func offset(toPage page: Int) -> CGVector {
        CGVector(dx: inset, dy: -Double(page) * pageHeight)
    }

    /// The page a picture belongs to, the one that holds its top edge; nil
    /// for a picture without a size or a place on a page.
    func page(of picture: NotabilityDocument.Picture) -> Int? {
        guard picture.size.width > 0, picture.size.height > 0, picture.rotation.isFinite else { return nil }
        return page(at: picture.origin.y)
    }
}

extension NotabilityDocument.Picture {
    /// Canvas height of the picture's lowest point, turned as it is.
    var bottom: Double {
        let turn = rotation * .pi / 180
        let width = Double(size.width), height = Double(size.height)
        return Double(origin.y) + (height + abs(width * sin(turn)) + abs(height * cos(turn))) / 2
    }
}

extension NotabilityDocument.Shape.Geometry {
    /// Points whose bounds are the shape's.
    var outline: [CGPoint] {
        switch self {
        case .line(let start, let end): return [start, end]
        case .polyline(let points, _): return points
        case .ellipse(let corners): return corners
        }
    }
}

extension NotesLibrary {
    /// Imports the Notability note in `folder` (a `.nbn` folder) as a new
    /// Base note with its handwriting as editable ink.
    ///
    /// The note's identifier is a function of the folder's `Session.plist`:
    /// importing the same note again returns the note already stored
    /// (`alreadyImported`) and changes nothing, unless the folder now has
    /// pictures whose files were missing the first time: those are added as
    /// the note's next revision when it was not edited here since. A note
    /// edited in Notability in between has a different `Session.plist` and
    /// becomes a second Base note; a note imported, deleted here and
    /// imported again comes back under a new identifier.
    ///
    /// Safe to call from any thread; it reads the folder, converts and
    /// renders, so call it off the main thread.
    public func importNotability(folder: URL) throws -> NotabilityImportResult {
        try NotabilityImporter.lock.withLock {
            let session = try NotabilityReader.session(in: folder)
            var id = NotabilityImporter.noteID(session: session)
            // A deleted note's identifier stays reserved by its tombstone.
            var deletions = 0
            while let tombstone = tombstone(id: id), deletions < 16 {
                id = NoteID.derived(from: id, salt: "reimport|\(NoteTimestamp.string(from: tombstone.deleted))")
                deletions += 1
            }
            if let existing = note(id: id) {
                return try importAgain(over: existing, folder: folder, session: session)
            }
            var built = try NotabilityImporter.build(folder: folder, session: session, id: id)
            // Building takes seconds, and a sync can bring the same note in
            // from a daemon meanwhile (another device imported it first).
            // That is the note: committing over it would make a conflict copy.
            let stored = try commitUnlessPresent(built.result.note, blobs: built.blobs)
            if stored.wasPresent {
                return NotabilityImportResult(note: stored.note, alreadyImported: true)
            }
            built.result.note = stored.note
            return built.result
        }
    }

    /// A second import of a note. The first one may have run while the
    /// note's pictures were not there to read (a folder still being copied);
    /// the identifier does not depend on them, so they are looked for here.
    private func importAgain(over existing: Note, folder: URL, session: Data) throws -> NotabilityImportResult {
        var unchanged = NotabilityImportResult(note: existing, alreadyImported: true)
        let held = existing.pages.reduce(0) { $0 + $1.pictures.count }
        guard NotabilityImporter.offeredPictures(folder: folder, session: session) > held else { return unchanged }
        guard NotabilityImporter.isUntouchedImport(existing) else {
            unchanged.editedSinceImport = true
            return unchanged
        }
        var built = try NotabilityImporter.build(folder: folder, session: session, id: existing.id)
        // A file that is there but is no picture adds nothing, and an edit
        // made while this import was built is not written over.
        guard built.result.pictures > held, note(id: existing.id) == existing else { return unchanged }
        var next = built.result.note
        // The same note, built on the stored revision: the library takes it
        // as an edit.
        next.title = existing.title
        next.created = existing.created
        next.revision = existing.revision
        next.updated = existing.updated
        next.device = existing.device
        built.result.note = try commit(next, blobs: built.blobs)
        built.result.addedPictures = built.result.pictures - held
        return built.result
    }
}
