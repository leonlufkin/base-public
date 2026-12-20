import CryptoKit
import Foundation

// The document model is the wire format of the daemon's Notes API
// (`/v1/notes`): the same JSON is stored on the device, sent to the daemon and
// read back, so a note never passes through a lossy conversion.

/// Limits the daemon enforces; the client checks them before a request is
/// refused.
public enum NoteLimits {
    public static let maximumPages = 200
    public static let maximumTextBytes = 256 << 10
    public static let maximumRecognizedTextBytes = 64 << 10
    public static let maximumInstructionBytes = 16 << 10
    public static let maximumBlobBytes = 24 << 20
    public static let maximumPicturesPerPage = 64
    public static let maximumTextLinesPerPage = 600
    public static let previewCharacters = 280
}

/// The background drawn behind a page's ink.
public enum PaperStyle: String, Codable, CaseIterable, Sendable {
    case blank, ruled, grid, dots
}

/// The sheet's fill, independent of its ruling, pictures and ink.
public enum NotePaperColor: String, Codable, CaseIterable, Sendable {
    case white, cream, yellow, pink, blue, green, gray
}

/// A picture placed on a page, under the ink. The file (PNG, JPEG or HEIC, as
/// it was added) is a content-addressed blob like the page's drawing.
public struct NotePagePicture: Codable, Equatable, Identifiable, Sendable {
    public var id: String
    /// Digest of the picture file.
    public var sha256: String
    /// Frame in page points, origin at the page's top-left corner.
    public var x: Double
    public var y: Double
    public var width: Double
    public var height: Double
    /// Degrees clockwise about the frame's centre.
    public var rotation: Double

    public init(
        id: String = NoteID.make(),
        sha256: String,
        x: Double,
        y: Double,
        width: Double,
        height: Double,
        rotation: Double = 0
    ) {
        self.id = id
        self.sha256 = sha256
        self.x = x
        self.y = y
        self.width = width
        self.height = height
        self.rotation = rotation
    }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        id = try c.decode(String.self, forKey: .id)
        sha256 = try c.decode(String.self, forKey: .sha256)
        x = try c.decodeIfPresent(Double.self, forKey: .x) ?? 0
        y = try c.decodeIfPresent(Double.self, forKey: .y) ?? 0
        width = try c.decode(Double.self, forKey: .width)
        height = try c.decode(Double.self, forKey: .height)
        rotation = try c.decodeIfPresent(Double.self, forKey: .rotation) ?? 0
    }
}

/// The box of one line of printed text on a page that came from a document,
/// in page points with the origin at the page's top-left corner. A
/// highlighter stroke drawn along it becomes a straight band over it.
public struct NotePageTextLine: Codable, Equatable, Sendable {
    public var x: Double
    public var y: Double
    public var width: Double
    public var height: Double

    public init(x: Double, y: Double, width: Double, height: Double) {
        self.x = x
        self.y = y
        self.width = width
        self.height = height
    }

    /// A box no client can draw or snap to: a number that is not finite or
    /// a side that is not positive.
    var isUsable: Bool {
        x.isFinite && y.isFinite && width.isFinite && height.isFinite && width > 0 && height > 0
    }
}

/// One page of a note. Ink, pictures and the page's rendered image live in
/// content-addressed blobs; the page carries their SHA-256 digests.
public struct NotePage: Codable, Equatable, Identifiable, Sendable {
    /// US Letter-like portrait page in points; every new page uses it so
    /// rendered images have one predictable size.
    public static let defaultWidth: Double = 768
    public static let defaultHeight: Double = 1024

    public var id: String
    public var index: Int
    public var paper: PaperStyle
    // Keep an unfamiliar future tint when the note is edited or synced.
    // This client displays it as white until the owner chooses another.
    private var paperColorName: String
    public var paperColor: NotePaperColor {
        get { NotePaperColor(rawValue: paperColorName) ?? .white }
        set { paperColorName = newValue.rawValue }
    }
    var hasPaperColor: Bool { paperColorName != NotePaperColor.white.rawValue }
    /// True when `other` has this page's pictures, line spacing, paper
    /// color and ink document: what a server from before they existed
    /// drops without an error.
    func hasSameOptionalFeatures(as other: NotePage) -> Bool {
        pictures == other.pictures && lineSpacing == other.lineSpacing && paperColorName == other.paperColorName
            && inkSHA256 == other.inkSHA256 && backdropPictureID == other.backdropPictureID
            && textLines == other.textLines
    }
    public var width: Double
    public var height: Double
    /// Distance between the paper's lines in points; 0 means the paper
    /// style's own spacing. A note brought in from another app keeps the
    /// spacing its handwriting was written on.
    public var lineSpacing: Double
    /// Digest of `PKDrawing.dataRepresentation()`: PencilKit's own data for
    /// the strokes of `inkSHA256`, kept because loading it is faster than
    /// rebuilding them. Empty for a page with no ink, and for one whose ink
    /// was last edited where PencilKit does not exist.
    public var drawingSHA256: String
    /// Digest of the page's `base-ink` document (`NoteInkDocument`), the ink
    /// every client can draw. Empty for a page with no ink, and for one
    /// written before ink documents existed.
    public var inkSHA256: String
    /// Digest of the PNG render of the page, empty for a page with nothing on it.
    public var imageSHA256: String
    /// On-device handwriting recognition of the page's ink.
    public var recognizedText: String
    /// Pictures on the page, bottom first. Ink is drawn over all of them.
    public var pictures: [NotePagePicture]
    /// The id of the picture that is the page itself, as for a page of a
    /// PDF; empty for a page without one. It is drawn under every other
    /// picture and is never moved or removed on its own.
    public var backdropPictureID: String
    /// Lines of printed text in the backdrop, top to bottom.
    public var textLines: [NotePageTextLine]

    public init(
        id: String = NoteID.make(),
        index: Int = 0,
        paper: PaperStyle = .ruled,
        paperColor: NotePaperColor = .white,
        width: Double = NotePage.defaultWidth,
        height: Double = NotePage.defaultHeight,
        lineSpacing: Double = 0,
        drawingSHA256: String = "",
        inkSHA256: String = "",
        imageSHA256: String = "",
        recognizedText: String = "",
        pictures: [NotePagePicture] = [],
        backdropPictureID: String = "",
        textLines: [NotePageTextLine] = []
    ) {
        self.id = id
        self.index = index
        self.paper = paper
        self.paperColorName = paperColor.rawValue
        self.width = width
        self.height = height
        self.lineSpacing = lineSpacing
        self.drawingSHA256 = drawingSHA256
        self.inkSHA256 = inkSHA256
        self.imageSHA256 = imageSHA256
        self.recognizedText = recognizedText
        self.pictures = pictures
        self.backdropPictureID = backdropPictureID
        self.textLines = textLines
    }

    /// A page with neither ink nor pictures has no blobs.
    public var isEmpty: Bool { drawingSHA256.isEmpty && inkSHA256.isEmpty && pictures.isEmpty }

    /// Digests of the blobs this page needs to be complete.
    public var blobDigests: [String] {
        ([drawingSHA256, inkSHA256, imageSHA256] + pictures.map(\.sha256)).filter { !$0.isEmpty }
    }

    /// The page's backdrop, nil for a page without one.
    public var backdrop: NotePagePicture? {
        backdropPictureID.isEmpty ? nil : pictures.first { $0.id == backdropPictureID }
    }

    /// The pictures the owner placed: every one but the backdrop, bottom first.
    public var loosePictures: [NotePagePicture] {
        backdropPictureID.isEmpty ? pictures : pictures.filter { $0.id != backdropPictureID }
    }

    /// The pictures in the order they are drawn: the backdrop, then the rest bottom first.
    public var picturesInDrawingOrder: [NotePagePicture] {
        guard let backdrop else { return pictures }
        return [backdrop] + loosePictures
    }

    /// An empty sheet with the same template, even when a newer client
    /// chose a color this one can only display as white.
    func emptyPageWithSamePaper() -> NotePage {
        var page = NotePage(paper: paper, width: width, height: height, lineSpacing: lineSpacing)
        page.paperColorName = paperColorName
        return page
    }

    enum CodingKeys: String, CodingKey {
        case id, index, paper, width, height, pictures
        case paperColor = "paper_color"
        case lineSpacing = "line_spacing"
        case drawingSHA256 = "drawing_sha256"
        case inkSHA256 = "ink_sha256"
        case imageSHA256 = "image_sha256"
        case recognizedText = "recognized_text"
        case backdropPictureID = "backdrop_picture_id"
        case textLines = "text_lines"
    }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        id = try c.decode(String.self, forKey: .id)
        index = try c.decodeIfPresent(Int.self, forKey: .index) ?? 0
        paper = try c.decodeIfPresent(PaperStyle.self, forKey: .paper) ?? .blank
        paperColorName = try c.decodeIfPresent(String.self, forKey: .paperColor) ?? NotePaperColor.white.rawValue
        width = try c.decodeIfPresent(Double.self, forKey: .width) ?? NotePage.defaultWidth
        height = try c.decodeIfPresent(Double.self, forKey: .height) ?? NotePage.defaultHeight
        lineSpacing = try c.decodeIfPresent(Double.self, forKey: .lineSpacing) ?? 0
        drawingSHA256 = try c.decodeIfPresent(String.self, forKey: .drawingSHA256) ?? ""
        inkSHA256 = try c.decodeIfPresent(String.self, forKey: .inkSHA256) ?? ""
        imageSHA256 = try c.decodeIfPresent(String.self, forKey: .imageSHA256) ?? ""
        recognizedText = try c.decodeIfPresent(String.self, forKey: .recognizedText) ?? ""
        // A Go nil slice encodes as null.
        pictures = try c.decodeIfPresent([NotePagePicture].self, forKey: .pictures) ?? []
        // Kept only when it names a picture here: an environment refuses any other.
        let backdrop = try c.decodeIfPresent(String.self, forKey: .backdropPictureID) ?? ""
        backdropPictureID = pictures.contains { $0.id == backdrop } ? backdrop : ""
        // Lines come from another device; ones no client can use are left
        // out rather than refusing the note.
        let lines = (try? c.decodeIfPresent([NotePageTextLine].self, forKey: .textLines)) ?? nil
        textLines = Array((lines ?? []).filter(\.isUsable).prefix(NoteLimits.maximumTextLinesPerPage))
    }

    /// Omit optional page features at their defaults so existing payloads stay unchanged.
    public func encode(to encoder: Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(id, forKey: .id)
        try c.encode(index, forKey: .index)
        try c.encode(paper, forKey: .paper)
        if hasPaperColor { try c.encode(paperColorName, forKey: .paperColor) }
        try c.encode(width, forKey: .width)
        try c.encode(height, forKey: .height)
        if lineSpacing != 0 { try c.encode(lineSpacing, forKey: .lineSpacing) }
        try c.encode(drawingSHA256, forKey: .drawingSHA256)
        if !inkSHA256.isEmpty { try c.encode(inkSHA256, forKey: .inkSHA256) }
        try c.encode(imageSHA256, forKey: .imageSHA256)
        try c.encode(recognizedText, forKey: .recognizedText)
        if !pictures.isEmpty { try c.encode(pictures, forKey: .pictures) }
        if !backdropPictureID.isEmpty { try c.encode(backdropPictureID, forKey: .backdropPictureID) }
        if !textLines.isEmpty { try c.encode(textLines, forKey: .textLines) }
    }
}

/// A notebook: a title, typed Markdown text and handwritten pages.
public struct Note: Codable, Equatable, Identifiable, Sendable {
    public var id: String
    public var title: String
    public var created: Date
    public var updated: Date
    /// Counts committed edits. The daemon refuses a revision lower than the
    /// one it holds, which is how two devices notice they diverged.
    public var revision: Int
    /// Name of the device that committed this revision.
    public var device: String
    /// Typed text, Markdown source.
    public var text: String
    public var pages: [NotePage]

    public init(
        id: String = NoteID.make(),
        title: String = "",
        created: Date = Date(),
        updated: Date? = nil,
        revision: Int = 1,
        device: String = "",
        text: String = "",
        pages: [NotePage] = [NotePage()]
    ) {
        self.id = id
        self.title = title
        self.created = NoteTimestamp.normalized(created)
        self.updated = NoteTimestamp.normalized(updated ?? created)
        self.revision = revision
        self.device = device
        self.text = text
        self.pages = pages
        renumberPages()
    }

    /// Page `index` always equals the page's position, so the daemon and the
    /// agent see pages in the order the owner arranged them.
    public mutating func renumberPages() {
        for i in pages.indices { pages[i].index = i }
    }

    /// Digests of every blob the note references, without duplicates, in page
    /// order.
    public var blobDigests: [String] {
        var seen = Set<String>()
        return pages.flatMap(\.blobDigests).filter { seen.insert($0).inserted }
    }

    /// Recognized handwriting of every page, in page order.
    public var recognizedText: String {
        pages.map(\.recognizedText).filter { !$0.isEmpty }.joined(separator: "\n")
    }

    /// What a list shows under the title: the start of the typed text, or of
    /// the recognized handwriting when nothing is typed.
    public var previewText: String {
        let typed = text.trimmingCharacters(in: .whitespacesAndNewlines)
        let source = typed.isEmpty
            ? recognizedText.trimmingCharacters(in: .whitespacesAndNewlines)
            : typed
        return String(source.prefix(NoteLimits.previewCharacters))
    }

    /// Title shown when the owner has not named the note.
    public var displayTitle: String {
        let trimmed = title.trimmingCharacters(in: .whitespacesAndNewlines)
        return trimmed.isEmpty ? "Untitled note" : trimmed
    }

    enum CodingKeys: String, CodingKey {
        case id, title, created, updated, revision, device, text, pages
    }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        id = try c.decode(String.self, forKey: .id)
        title = try c.decodeIfPresent(String.self, forKey: .title) ?? ""
        created = try NoteTimestamp.decode(c, forKey: .created)
        updated = try NoteTimestamp.decode(c, forKey: .updated)
        revision = try c.decode(Int.self, forKey: .revision)
        device = try c.decodeIfPresent(String.self, forKey: .device) ?? ""
        text = try c.decodeIfPresent(String.self, forKey: .text) ?? ""
        // A Go nil slice encodes as null.
        pages = try c.decodeIfPresent([NotePage].self, forKey: .pages) ?? []
    }

    public func encode(to encoder: Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(id, forKey: .id)
        try c.encode(title, forKey: .title)
        try c.encode(NoteTimestamp.string(from: created), forKey: .created)
        try c.encode(NoteTimestamp.string(from: updated), forKey: .updated)
        try c.encode(revision, forKey: .revision)
        try c.encode(device, forKey: .device)
        try c.encode(text, forKey: .text)
        try c.encode(pages, forKey: .pages)
    }
}

extension Note {
    /// The highest revision accepted from a file or a daemon, the daemon's
    /// own limit: every integer up to it survives JSON, and counting on from
    /// it cannot overflow.
    static let maximumRevision = 1 << 53

    /// The note as the library holds one that comes from outside the app (a
    /// daemon's answer, a file found at launch): pages ordered by their
    /// stored `index` and renumbered from 0, so a page's position and index
    /// agree wherever either is used. Throws for a revision or a page count
    /// no client writes; arithmetic on them must never trap.
    func sanitized() throws -> Note {
        guard revision >= 0, revision <= Self.maximumRevision else {
            throw NotesLibraryError.invalidRevision(revision)
        }
        guard pages.count <= NoteLimits.maximumPages else {
            throw NotesLibraryError.tooManyPages(pages.count)
        }
        var note = self
        // Position breaks ties: the standard sort does not promise to keep
        // equal elements in order.
        note.pages = pages.enumerated().sorted { a, b in
            a.element.index != b.element.index ? a.element.index < b.element.index : a.offset < b.offset
        }.map(\.element)
        note.renumberPages()
        return note
    }

    /// False when `echo`, the note a daemon stored and sent back, lost a
    /// page's pictures, line spacing, paper color or ink document. Pages are matched by id
    /// and only these fields are compared: the rest of an echo may differ
    /// harmlessly, in the precision of a timestamp for one.
    func pageFeaturesSurvive(in echo: Note?) -> Bool {
        let echoed = Dictionary((echo?.pages ?? []).map { ($0.id, $0) }, uniquingKeysWith: { first, _ in first })
        // A page the echo lacks kept nothing.
        return pages.allSatisfy { page in
            page.hasSameOptionalFeatures(as: echoed[page.id] ?? NotePage(id: page.id))
        }
    }
}

/// A note as the daemon lists it.
public struct NoteSummary: Codable, Equatable, Identifiable, Sendable {
    public var id: String
    public var title: String
    public var created: Date
    public var updated: Date
    public var revision: Int
    public var device: String
    public var pageCount: Int
    public var previewText: String
    public var coverImageSHA256: String
    public var lastHandoff: Handoff?

    public init(
        id: String,
        title: String,
        created: Date,
        updated: Date,
        revision: Int,
        device: String,
        pageCount: Int,
        previewText: String,
        coverImageSHA256: String,
        lastHandoff: Handoff?
    ) {
        self.id = id
        self.title = title
        self.created = NoteTimestamp.normalized(created)
        self.updated = NoteTimestamp.normalized(updated)
        self.revision = revision
        self.device = device
        self.pageCount = pageCount
        self.previewText = previewText
        self.coverImageSHA256 = coverImageSHA256
        self.lastHandoff = lastHandoff
    }

    /// The summary the daemon derives from a note.
    public init(note: Note, lastHandoff: Handoff? = nil) {
        self.init(
            id: note.id,
            title: note.title,
            created: note.created,
            updated: note.updated,
            revision: note.revision,
            device: note.device,
            pageCount: note.pages.count,
            previewText: note.previewText,
            coverImageSHA256: note.pages.first?.imageSHA256 ?? "",
            lastHandoff: lastHandoff
        )
    }

    enum CodingKeys: String, CodingKey {
        case id, title, created, updated, revision, device
        case pageCount = "page_count"
        case previewText = "preview_text"
        case coverImageSHA256 = "cover_image_sha256"
        case lastHandoff = "last_handoff"
    }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        id = try c.decode(String.self, forKey: .id)
        title = try c.decodeIfPresent(String.self, forKey: .title) ?? ""
        created = try NoteTimestamp.decode(c, forKey: .created)
        updated = try NoteTimestamp.decode(c, forKey: .updated)
        revision = try c.decode(Int.self, forKey: .revision)
        device = try c.decodeIfPresent(String.self, forKey: .device) ?? ""
        pageCount = try c.decodeIfPresent(Int.self, forKey: .pageCount) ?? 0
        previewText = try c.decodeIfPresent(String.self, forKey: .previewText) ?? ""
        coverImageSHA256 = try c.decodeIfPresent(String.self, forKey: .coverImageSHA256) ?? ""
        lastHandoff = try c.decodeIfPresent(Handoff.self, forKey: .lastHandoff)
    }

    public func encode(to encoder: Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(id, forKey: .id)
        try c.encode(title, forKey: .title)
        try c.encode(NoteTimestamp.string(from: created), forKey: .created)
        try c.encode(NoteTimestamp.string(from: updated), forKey: .updated)
        try c.encode(revision, forKey: .revision)
        try c.encode(device, forKey: .device)
        try c.encode(pageCount, forKey: .pageCount)
        try c.encode(previewText, forKey: .previewText)
        try c.encode(coverImageSHA256, forKey: .coverImageSHA256)
        // The contract spells an absent handoff as null, not a missing key.
        try c.encode(lastHandoff, forKey: .lastHandoff)
    }
}

/// The agents the daemon can start a session with.
public enum HandoffAgentKind: String, Codable, CaseIterable, Sendable {
    case omp, claude, codex

    public var displayName: String {
        switch self {
        case .omp: return "OMP"
        case .claude: return "Claude"
        case .codex: return "Codex"
        }
    }
}

/// A session the daemon creates to receive a note.
public struct HandoffNewSession: Codable, Equatable, Sendable {
    public var name: String
    public var agent: HandoffAgentKind
    /// Working directory on the daemon host.
    public var dir: String
    /// Model identifier; empty selects the agent's default.
    public var model: String

    public init(name: String, agent: HandoffAgentKind, dir: String, model: String) {
        self.name = name
        self.agent = agent
        self.dir = dir
        self.model = model
    }
}

/// Where a note goes: a session that exists, or one created for it.
public enum HandoffTarget: Codable, Equatable, Sendable {
    /// Chat id or name of an existing session.
    case session(String)
    case create(HandoffNewSession)

    enum CodingKeys: String, CodingKey { case session, create }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        if let create = try c.decodeIfPresent(HandoffNewSession.self, forKey: .create) {
            self = .create(create)
        } else {
            self = .session(try c.decode(String.self, forKey: .session))
        }
    }

    public func encode(to encoder: Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        switch self {
        case .session(let session): try c.encode(session, forKey: .session)
        case .create(let create): try c.encode(create, forKey: .create)
        }
    }
}

/// Body of `POST /v1/notes/{id}/handoff`. The daemon is idempotent on `id`.
public struct HandoffRequest: Codable, Equatable, Sendable {
    public var id: String
    /// The note revision to hand off; the daemon must already hold it.
    public var revision: Int
    public var instruction: String
    public var target: HandoffTarget

    public init(id: String, revision: Int, instruction: String, target: HandoffTarget) {
        self.id = id
        self.revision = revision
        self.instruction = instruction
        self.target = target
    }
}

/// One delivery of a note to an agent session, as the daemon records it.
public struct Handoff: Codable, Equatable, Identifiable, Sendable {
    public enum State: String, Codable, Sendable { case sent, failed }

    public var id: String
    public var noteID: String
    public var revision: Int
    public var created: Date
    public var state: State
    /// The daemon's reason when `state` is `failed`.
    public var error: String
    /// Chat id the note went to.
    public var session: String
    public var sessionName: String
    /// Directory on the daemon host holding the materialised note.
    public var bundle: String

    public init(
        id: String,
        noteID: String,
        revision: Int,
        created: Date,
        state: State,
        error: String = "",
        session: String = "",
        sessionName: String = "",
        bundle: String = ""
    ) {
        self.id = id
        self.noteID = noteID
        self.revision = revision
        self.created = NoteTimestamp.normalized(created)
        self.state = state
        self.error = error
        self.session = session
        self.sessionName = sessionName
        self.bundle = bundle
    }

    enum CodingKeys: String, CodingKey {
        case id, revision, created, state, error, session, bundle
        case noteID = "note_id"
        case sessionName = "session_name"
    }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        id = try c.decode(String.self, forKey: .id)
        noteID = try c.decodeIfPresent(String.self, forKey: .noteID) ?? ""
        revision = try c.decodeIfPresent(Int.self, forKey: .revision) ?? 0
        created = try NoteTimestamp.decode(c, forKey: .created)
        state = try c.decode(State.self, forKey: .state)
        error = try c.decodeIfPresent(String.self, forKey: .error) ?? ""
        session = try c.decodeIfPresent(String.self, forKey: .session) ?? ""
        sessionName = try c.decodeIfPresent(String.self, forKey: .sessionName) ?? ""
        bundle = try c.decodeIfPresent(String.self, forKey: .bundle) ?? ""
    }

    public func encode(to encoder: Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(id, forKey: .id)
        try c.encode(noteID, forKey: .noteID)
        try c.encode(revision, forKey: .revision)
        try c.encode(NoteTimestamp.string(from: created), forKey: .created)
        try c.encode(state, forKey: .state)
        try c.encode(error, forKey: .error)
        try c.encode(session, forKey: .session)
        try c.encode(sessionName, forKey: .sessionName)
        try c.encode(bundle, forKey: .bundle)
    }
}

/// Note, page and handoff identifiers: lowercase UUIDs.
public enum NoteID {
    public static func make() -> String { UUID().uuidString.lowercased() }

    /// True for a canonical lowercase UUID. Identifiers become directory
    /// names and URL path components, so nothing else is accepted from disk
    /// or from the daemon.
    public static func isValid(_ id: String) -> Bool {
        id.utf8.count == 36 && id == id.lowercased() && UUID(uuidString: id) != nil
    }

    /// An identifier that is a pure function of `id` and `salt`, so repeating
    /// an interrupted operation that mints one lands on the same note.
    static func derived(from id: String, salt: String) -> String {
        var bytes = Array(SHA256.hash(data: Data("\(id)\u{0}\(salt)".utf8)).prefix(16))
        bytes[6] = (bytes[6] & 0x0F) | 0x50  // version 5 layout: name-based
        bytes[8] = (bytes[8] & 0x3F) | 0x80
        let uuid = UUID(uuid: (
            bytes[0], bytes[1], bytes[2], bytes[3], bytes[4], bytes[5], bytes[6], bytes[7],
            bytes[8], bytes[9], bytes[10], bytes[11], bytes[12], bytes[13], bytes[14], bytes[15]
        ))
        return uuid.uuidString.lowercased()
    }
}

/// SHA-256 as the lowercase hex the daemon uses for blob names.
public enum NoteDigest {
    public static func sha256(_ data: Data) -> String {
        SHA256.hash(data: data).map { String(format: "%02x", $0) }.joined()
    }

    /// True for 64 lowercase hex digits. Digests become file names.
    public static func isValid(_ digest: String) -> Bool {
        digest.utf8.count == 64 && digest.utf8.allSatisfy {
            ($0 >= 0x30 && $0 <= 0x39) || ($0 >= 0x61 && $0 <= 0x66)
        }
    }
}

/// RFC 3339 UTC timestamps with millisecond precision. Every date in the
/// model is a whole number of milliseconds, so a note survives encoding and
/// decoding unchanged and compares equal afterwards.
enum NoteTimestamp {
    static func normalized(_ date: Date) -> Date {
        Date(timeIntervalSince1970: Double(milliseconds(date)) / 1000)
    }

    static func string(from date: Date) -> String {
        let total = milliseconds(date)
        // Floor division keeps the fraction positive for dates before 1970.
        let seconds = Int64((Double(total) / 1000).rounded(.down))
        let fraction = total - seconds * 1000
        let whole = Date(timeIntervalSince1970: Double(seconds))
            .formatted(Date.ISO8601FormatStyle(timeZone: .gmt))
        // `whole` ends in "Z"; the fraction goes before it.
        return String(format: "%@.%03lldZ", String(whole.dropLast()), fraction)
    }

    /// Accepts any RFC 3339 timestamp: with or without fractional seconds of
    /// any length (Go emits up to nine digits), `Z` or a numeric offset.
    static func date(from string: String) -> Date? {
        var text = string
        var fractionMilliseconds: Int64 = 0
        if let dot = text.firstIndex(of: ".") {
            let digits = text[text.index(after: dot)...].prefix { $0.isASCII && $0.isNumber }
            guard !digits.isEmpty else { return nil }
            let padded = String(digits.prefix(3)).padding(toLength: 3, withPad: "0", startingAt: 0)
            guard let value = Int64(padded) else { return nil }
            fractionMilliseconds = value
            let end = text.index(dot, offsetBy: digits.count + 1)
            text.removeSubrange(dot..<end)
        }
        guard let whole = try? Date(text, strategy: Date.ISO8601FormatStyle(timeZone: .gmt)) else {
            return nil
        }
        let seconds = Int64(whole.timeIntervalSince1970.rounded())
        return Date(timeIntervalSince1970: Double(seconds * 1000 + fractionMilliseconds) / 1000)
    }

    static func decode<K: CodingKey>(
        _ container: KeyedDecodingContainer<K>,
        forKey key: K
    ) throws -> Date {
        let raw = try container.decode(String.self, forKey: key)
        guard let date = date(from: raw) else {
            throw DecodingError.dataCorruptedError(
                forKey: key,
                in: container,
                debugDescription: "not an RFC 3339 timestamp: \(raw)"
            )
        }
        return date
    }

    private static func milliseconds(_ date: Date) -> Int64 {
        Int64((date.timeIntervalSince1970 * 1000).rounded())
    }
}

/// One JSON coding for notes everywhere: on disk and on the wire.
enum NoteJSON {
    static func encode<T: Encodable>(_ value: T) throws -> Data {
        let encoder = JSONEncoder()
        // Stable key order keeps on-disk files diffable and bodies reproducible.
        encoder.outputFormatting = [.sortedKeys, .withoutEscapingSlashes]
        return try encoder.encode(value)
    }

    static func decode<T: Decodable>(_ type: T.Type, from data: Data) throws -> T {
        try JSONDecoder().decode(type, from: data)
    }
}

extension String {
    /// The longest prefix that fits `maximumBytes` of UTF-8 without splitting
    /// a character.
    func truncatedUTF8(maximumBytes: Int) -> String {
        guard utf8.count > maximumBytes else { return self }
        var end = utf8.index(utf8.startIndex, offsetBy: maximumBytes)
        while end > utf8.startIndex, String.Index(end, within: self) == nil {
            end = utf8.index(before: end)
        }
        return String(self[..<end])
    }
}
