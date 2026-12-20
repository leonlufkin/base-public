import CoreGraphics
import Foundation

/// What a Notability note holds, read from its `.nbn` folder and not yet
/// turned into anything of Base's.
///
/// Coordinates are Notability's "document coordinates": one canvas as wide
/// as the writing area whose y grows downwards without bound. Pages are
/// slices of it (`NotabilityLayout`).
struct NotabilityDocument {
    var title: String
    var created: Date?
    var modified: Date?
    /// Width of a page in document units, 0 when the note does not say.
    var pageWidth: Double = 0
    var paper = Paper()
    var strokes: [Stroke] = []
    var shapes: [Shape] = []
    var pictures: [Picture] = []
    var typedText = ""
    /// Notability's own handwriting recognition by page, first page 0.
    var recognizedText: [Int: String] = [:]
    var skipped = NotabilitySkipList()

    struct Paper {
        /// "letter", "a4", …
        var size = "letter"
        var landscape = false
        /// `lineStyle2`, for example "Lines:false:false:0.5".
        var lineStyle = ""
    }

    struct Color: Equatable {
        var red: Double
        var green: Double
        var blue: Double
        var alpha: Double

        static let black = Color(red: 0, green: 0, blue: 0, alpha: 1)
    }

    /// What Notability recorded where two Bézier segments of a stroke meet,
    /// and at the stroke's two ends.
    struct Anchor: Equatable {
        /// Multiplies the stroke's base width.
        var widthFactor: Double
        var force: Double = 1
        /// Radians above the page, π/2 for a pen held upright.
        var altitude: Double = .pi / 2
        /// Radians, direction the pen leans in.
        var azimuth: Double = 0
    }

    /// A chain of cubic Béziers: `points.count` is 3k + 1 for k segments
    /// (1 for a dot) and there are k + 1 anchors.
    struct Stroke {
        var points: [CGPoint]
        var anchors: [Anchor]
        var baseWidth: Double
        var color: Color
        var style: UInt8
    }

    struct Shape {
        enum Geometry {
            case line(CGPoint, CGPoint)
            case polyline([CGPoint], closed: Bool)
            /// The ellipse inscribed in the rectangle with these four
            /// corners, in order around it.
            case ellipse([CGPoint])
        }

        var geometry: Geometry
        var strokeWidth: Double
        var color: Color
        var style: UInt8
    }

    struct Picture {
        /// Path of the file inside the note folder, as the note names it.
        var relativePath: String
        /// Frame on the canvas of the part of the picture that shows.
        var origin: CGPoint
        var size: CGSize
        /// Degrees clockwise about the frame's centre.
        var rotation: Double
        /// The part of the file that shows, in the file's pixels from its
        /// top-left corner; nil for all of it.
        var crop: CGRect?
        var flippedHorizontally = false
        var flippedVertically = false
    }

    /// Style byte of a pen stroke and, as far as is known, of a highlighter.
    static let penStyle: UInt8 = 3
    static let highlighterStyle: UInt8 = 4

    var isEmpty: Bool {
        strokes.isEmpty && shapes.isEmpty && pictures.isEmpty
            && typedText.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
    }
}

/// What an import left out, counted by kind and reason.
struct NotabilitySkipList {
    private(set) var entries: [NotabilityImportResult.Skipped] = []

    mutating func add(_ item: NotabilityImportResult.Skipped.Item, _ reason: String, count: Int = 1) {
        guard count > 0 else { return }
        if let index = entries.firstIndex(where: { $0.item == item && $0.reason == reason }) {
            entries[index].count += count
        } else {
            entries.append(.init(item: item, count: count, reason: reason))
        }
    }

    mutating func add(contentsOf other: NotabilitySkipList) {
        for entry in other.entries { add(entry.item, entry.reason, count: entry.count) }
    }
}

/// Where Notability puts its canvas on paper.
struct NotabilityLayout {
    /// Page size in points. Ink is never rescaled: a Notability unit is a
    /// point.
    let pageWidth: Double
    let pageHeight: Double
    /// Distance from the page's left edge to x = 0 of the canvas.
    let inset: Double
    let paper: PaperStyle
    let lineSpacing: Double

    /// Width used when a note names none: an iPad page.
    static let defaultPageWidth = 716.8
    /// Notability lays an iPad page out 768 units wide and scales it to the
    /// page width; a letter page here is 716.8 wide, 14/15 of that.
    static let nativeWidth = 768.0
    /// The canvas starts 20 native units right of the page's edge. Measured
    /// on Notability's own render of the real note's page 1 (`thumb12x.png`,
    /// 576 px for 716.8 points): fitting its two circles gives centres at
    /// x = 198.39 and 198.35 px where their stored centre 228.17 maps to
    /// 183.35 px, so 15.0 px = 18.67 points = 20/768 of the width; the
    /// vertical offset is 0.0 px and the radii agree to 0.04 px.
    static let nativeInset = 20.0
    /// Distance between ruled lines when `lineStyle2` names none. The same
    /// render has its lines at 33.5, 67.5, … 745.5 px, multiples of 33.88 px
    /// = 42.16 points from the top edge: half an inch of a letter page
    /// 8.5 inches wide, the "0.5" that ends "Lines:false:false:0.5".
    static let defaultLineSpacingInches = 0.5

    /// Paper sizes in inches, portrait.
    private static let paperSizes: [String: (width: Double, height: Double)] = [
        "letter": (8.5, 11), "legal": (8.5, 14), "tabloid": (11, 17),
        "a3": (297 / 25.4, 420 / 25.4), "a4": (210 / 25.4, 297 / 25.4), "a5": (148 / 25.4, 210 / 25.4),
    ]

    init(pageWidth stored: Double, paper: NotabilityDocument.Paper) {
        let width = stored.isFinite && stored >= 100 && stored <= 4096 ? stored : Self.defaultPageWidth
        var inches = Self.paperSizes[paper.size.lowercased()] ?? (8.5, 11)
        if paper.landscape { inches = (inches.height, inches.width) }
        pageWidth = (width * 100).rounded() / 100
        pageHeight = (width * inches.height / inches.width * 100).rounded() / 100
        inset = width * Self.nativeInset / Self.nativeWidth

        let fields = paper.lineStyle.split(separator: ":", omittingEmptySubsequences: false)
        let name = fields.first.map { $0.lowercased() } ?? ""
        if name.hasPrefix("grid") {
            self.paper = .grid
        } else if name.hasPrefix("dot") {
            self.paper = .dots
        } else if name.hasPrefix("lines") {
            self.paper = .ruled
        } else {
            self.paper = .blank
        }
        var spacing = Self.defaultLineSpacingInches
        if let last = fields.last, fields.count > 1, let stated = Double(last), stated >= 0.1, stated <= 2 {
            spacing = stated
        }
        lineSpacing = self.paper == .blank ? 0 : width / inches.width * spacing
    }

    /// Page holding canvas height `y`, first page 0. Nil beyond the pages a
    /// note may have.
    func page(at y: Double) -> Int? {
        guard y.isFinite else { return nil }
        let index = (max(0, y) / pageHeight).rounded(.down)
        return index < Double(NoteLimits.maximumPages) ? Int(index) : nil
    }

    /// The canvas point on `page`, in that page's points from its top-left
    /// corner.
    func point(_ point: CGPoint, onPage page: Int) -> CGPoint {
        CGPoint(x: point.x + inset, y: point.y - Double(page) * pageHeight)
    }
}
