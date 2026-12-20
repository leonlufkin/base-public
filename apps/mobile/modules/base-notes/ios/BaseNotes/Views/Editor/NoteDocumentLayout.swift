import CoreGraphics
import Foundation
import PencilKit

/// Where each page of a note sits in the one tall document the editor
/// scrolls: pages stacked top to bottom with a gap, each centred across the
/// widest page. All values are document points.
struct NoteDocumentLayout: Equatable {
    struct Slot: Equatable {
        let id: String
        let frame: CGRect
    }

    /// The strip of desk that shows between two pages.
    static let gap: CGFloat = 12
    /// A page from a damaged or hostile note cannot ask for an unbounded
    /// canvas or a degenerate one.
    static let sideRange: ClosedRange<CGFloat> = 32...8192

    let slots: [Slot]
    let size: CGSize

    init(pages: [NotePage]) {
        let sizes = pages.map(Self.size(of:))
        let width = sizes.map(\.width).max() ?? CGFloat(NotePage.defaultWidth)
        var slots: [Slot] = []
        var y: CGFloat = 0
        for (page, size) in zip(pages, sizes) {
            // Whole-point origins: moving a stroke into the document and
            // back then adds and subtracts an integer, which loses nothing.
            let x = ((width - size.width) / 2).rounded(.down)
            slots.append(Slot(id: page.id, frame: CGRect(x: x, y: y, width: size.width, height: size.height)))
            y = (y + size.height).rounded(.up) + Self.gap
        }
        self.slots = slots
        self.size = CGSize(width: width, height: max(1, y - Self.gap))
    }

    /// The size a page is laid out and drawn at: its own, unless that is
    /// not a usable size.
    static func size(of page: NotePage) -> CGSize {
        CGSize(width: side(page.width, NotePage.defaultWidth), height: side(page.height, NotePage.defaultHeight))
    }

    private static func side(_ value: Double, _ fallback: Double) -> CGFloat {
        let side = value.isFinite && value > 0 ? value : fallback
        return min(max(CGFloat(side), sideRange.lowerBound), sideRange.upperBound)
    }

    func frame(of pageID: String) -> CGRect? {
        slots.first { $0.id == pageID }?.frame
    }

    /// The page at height `y`: the one that contains it, or the nearest one
    /// for a point in a gap or beyond either end. Nil only without pages.
    func index(atY y: CGFloat) -> Int? {
        guard !slots.isEmpty else { return nil }
        // First slot whose bottom edge is at or below `y`.
        var low = 0
        var high = slots.count - 1
        while low < high {
            let middle = (low + high) / 2
            if slots[middle].frame.maxY < y { low = middle + 1 } else { high = middle }
        }
        guard low > 0, y < slots[low].frame.minY else { return low }
        // In the gap above `low`: whichever page edge is closer.
        return y - slots[low - 1].frame.maxY <= slots[low].frame.minY - y ? low - 1 : low
    }

    /// The same pages under other ids, in order, when every frame is where
    /// it was: what a note looks like after it was stored as a conflict copy.
    func renamed(to other: NoteDocumentLayout) -> [String: String]? {
        guard slots.count == other.slots.count, size == other.size,
              zip(slots, other.slots).allSatisfy({ $0.frame == $1.frame }) else { return nil }
        return Dictionary(zip(slots.map(\.id), other.slots.map(\.id)), uniquingKeysWith: { first, _ in first })
    }
}

/// The ink of a whole note as one drawing, and the way back to pages.
///
/// The canvas edits one `PKDrawing` in document coordinates; the note keeps
/// one per page in page coordinates. `merge` builds the first from the
/// second; `split` hands back the pages whose ink changed since. A stroke
/// stays on the page it came from for as long as nothing about it changes;
/// a new or altered stroke goes to the page that holds the vertical middle
/// of its bounds. A page nothing happened to is never rebuilt, so its
/// stored drawing stays byte for byte what it was.
struct NoteDocumentInk {
    /// What identifies a stroke between two readings of the drawing.
    /// PencilKit gives strokes no public identity, and `PKDrawing` equality
    /// is by instance, so a stroke is known by everything that an edit
    /// (erase, move, recolour) alters.
    ///
    /// Every stroke of the note gets one at each split, so it holds plain
    /// numbers: no array or string is kept per stroke.
    struct StrokeSignature: Hashable {
        let created: Date
        let points: Int
        let seed: UInt32
        let ink: PKInk.InkType
        /// The colour's components as its colour space gives them: how
        /// many, the first four, and a hash of any beyond those.
        let colorCount: Int
        let color0: CGFloat
        let color1: CGFloat
        let color2: CGFloat
        let color3: CGFloat
        let colorRest: Int
        let a: CGFloat
        let b: CGFloat
        let c: CGFloat
        let d: CGFloat
        let tx: CGFloat
        let ty: CGFloat
        let x: CGFloat
        let y: CGFloat
        let width: CGFloat
        let height: CGFloat
        let masked: Bool
        let maskX: CGFloat
        let maskY: CGFloat
        let maskWidth: CGFloat
        let maskHeight: CGFloat
        /// The mask's outline. Its bounds alone do not tell a second
        /// partial erase inside the first from no change at all.
        let maskShape: Int

        init(_ stroke: PKStroke) {
            let path = stroke.path
            created = path.creationDate
            points = path.count
            seed = stroke.randomSeed
            let ink = stroke.ink
            self.ink = ink.inkType
            let color = ink.color.cgColor.components ?? []
            colorCount = color.count
            color0 = color.count > 0 ? color[0] : 0
            color1 = color.count > 1 ? color[1] : 0
            color2 = color.count > 2 ? color[2] : 0
            color3 = color.count > 3 ? color[3] : 0
            if color.count > 4 {
                var rest = Hasher()
                for component in color.dropFirst(4) { rest.combine(component) }
                colorRest = rest.finalize()
            } else {
                colorRest = 0
            }
            let t = stroke.transform
            a = t.a
            b = t.b
            c = t.c
            d = t.d
            tx = t.tx
            ty = t.ty
            let bounds = stroke.renderBounds
            x = bounds.minX
            y = bounds.minY
            width = bounds.width
            height = bounds.height
            if let mask = stroke.mask {
                let m = mask.bounds
                masked = true
                maskX = m.minX
                maskY = m.minY
                maskWidth = m.width
                maskHeight = m.height
                maskShape = Self.shape(of: mask.cgPath)
            } else {
                masked = false
                maskX = 0
                maskY = 0
                maskWidth = 0
                maskHeight = 0
                maskShape = 0
            }
        }

        /// A number that differs for outlines that differ in any element
        /// or point. Only erased strokes carry a mask, so this is paid for
        /// few of them.
        static func shape(of outline: CGPath) -> Int {
            var hasher = Hasher()
            outline.applyWithBlock { element in
                let type = element.pointee.type
                let count: Int
                switch type {
                case .moveToPoint, .addLineToPoint: count = 1
                case .addQuadCurveToPoint: count = 2
                case .addCurveToPoint: count = 3
                case .closeSubpath: count = 0
                @unknown default: count = 0
                }
                hasher.combine(type.rawValue)
                for index in 0..<count {
                    let point = element.pointee.points[index]
                    hasher.combine(point.x)
                    hasher.combine(point.y)
                }
            }
            return hasher.finalize()
        }

        /// Equality compares every field; the hash needs only enough of
        /// them to tell the strokes of a note apart.
        func hash(into hasher: inout Hasher) {
            hasher.combine(created)
            hasher.combine(points)
            hasher.combine(seed)
            hasher.combine(tx)
            hasher.combine(ty)
            hasher.combine(x)
            hasher.combine(y)
        }
    }

    private(set) var layout: NoteDocumentLayout
    /// The strokes of each page as last read, in drawing order.
    private var pages: [String: [StrokeSignature]] = [:]
    private var home: [StrokeSignature: String] = [:]

    /// The document drawing of a note whose pages hold `drawing(pageID)`.
    static func merge(layout: NoteDocumentLayout, drawing: (String) -> PKDrawing) -> (document: PKDrawing, ink: NoteDocumentInk) {
        var strokes: [PKStroke] = []
        var counts: [Int] = []
        for slot in layout.slots {
            let page = drawing(slot.id).strokes
            counts.append(page.count)
            let move = CGAffineTransform(translationX: slot.frame.minX, y: slot.frame.minY)
            for var stroke in page {
                stroke.transform = stroke.transform.concatenating(move)
                strokes.append(stroke)
            }
        }
        let document = PKDrawing(strokes: strokes)
        var ink = NoteDocumentInk(layout: layout)
        // Signatures are taken from the strokes as the drawing returns
        // them, the form `split` will see.
        var merged = document.strokes[...]
        for (slot, count) in zip(layout.slots, counts) {
            let signatures = merged.prefix(count).map(StrokeSignature.init)
            merged = merged.dropFirst(count)
            ink.pages[slot.id] = signatures
            for signature in signatures { ink.home[signature] = slot.id }
        }
        return (document, ink)
    }

    private init(layout: NoteDocumentLayout) {
        self.layout = layout
    }

    /// The pages whose ink differs from the last `merge` or `split`, each
    /// with its new drawing in page coordinates.
    mutating func split(_ document: PKDrawing) -> [String: PKDrawing] {
        var strokes: [String: [PKStroke]] = [:]
        var signatures: [String: [StrokeSignature]] = [:]
        var nextHome: [StrokeSignature: String] = [:]
        for stroke in document.strokes {
            let signature = StrokeSignature(stroke)
            let pageID: String
            if let known = home[signature] {
                pageID = known
            } else if let index = layout.index(atY: stroke.renderBounds.midY), layout.slots.indices.contains(index) {
                pageID = layout.slots[index].id
            } else {
                continue
            }
            strokes[pageID, default: []].append(stroke)
            signatures[pageID, default: []].append(signature)
            nextHome[signature] = pageID
        }
        var changed: [String: PKDrawing] = [:]
        for slot in layout.slots where signatures[slot.id] ?? [] != pages[slot.id] ?? [] {
            let move = CGAffineTransform(translationX: -slot.frame.minX, y: -slot.frame.minY)
            changed[slot.id] = PKDrawing(strokes: (strokes[slot.id] ?? []).map { stroke in
                var stroke = stroke
                stroke.transform = stroke.transform.concatenating(move)
                return stroke
            })
        }
        pages = signatures
        home = nextHome
        return changed
    }

    /// Follows pages that were given new ids without moving.
    mutating func rename(_ ids: [String: String], layout: NoteDocumentLayout) {
        self.layout = layout
        pages = Dictionary(pages.compactMap { old, value in ids[old].map { ($0, value) } }, uniquingKeysWith: { first, _ in first })
        home = home.compactMapValues { ids[$0] }
    }

    func strokeCount(pageID: String) -> Int {
        pages[pageID]?.count ?? 0
    }
}

/// When the ink on the canvas is next split into pages.
///
/// A split reads every stroke of the note, so it waits for a pause in the
/// writing. Writing that never pauses is split all the same once its first
/// stroke has waited `longestWait`, or it would not reach the autosave
/// until the pen rests. Times are seconds on a clock that only runs
/// forward.
struct NoteInkSettleSchedule: Equatable {
    static let pause: TimeInterval = 0.3
    static let longestWait: TimeInterval = 1
    /// A split off the main thread is dropped when a newer stroke overtakes
    /// it. Ink that has waited this long is split on the main thread
    /// instead, where nothing can overtake it.
    static let longestBackgroundWait: TimeInterval = 3

    /// The oldest change that no split has handed to the model yet.
    private(set) var firstChange: TimeInterval?
    /// When the changes since are to be split; nil when there are none.
    private(set) var deadline: TimeInterval?

    /// Records a change of the ink at `now` and returns when to split.
    @discardableResult
    mutating func changed(at now: TimeInterval) -> TimeInterval {
        let first = firstChange ?? now
        firstChange = first
        let next = min(now + Self.pause, first + Self.longestWait)
        deadline = next
        return next
    }

    func isOverdue(at now: TimeInterval) -> Bool {
        guard let firstChange else { return false }
        return now - firstChange >= Self.longestBackgroundWait
    }

    /// Every change so far has reached the model.
    mutating func settled() {
        firstChange = nil
        deadline = nil
    }
}
