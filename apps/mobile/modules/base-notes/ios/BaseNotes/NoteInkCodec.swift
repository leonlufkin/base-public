import CoreGraphics
import Foundation
import PencilKit
#if canImport(UIKit)
import UIKit
#elseif canImport(AppKit)
import AppKit
#endif

/// Converts between a `PKDrawing` and the `base-ink` document.
///
/// A document's control points are a `PKStrokePath`'s control points, one to
/// one, so nothing is fitted or resampled in either direction. What differs
/// is precision: the document rounds (two decimals for coordinates, four for
/// the rest) and PencilKit stores a point's values compressed.
public enum NoteInkCodec {
    // MARK: Ink names

    /// The document's ink names and PencilKit's raw values for them. Looked
    /// up by raw value, so an ink the running system does not have is simply
    /// not found, whatever SDK this was built with.
    private static let inkNames: [(name: String, rawValue: String)] = [
        ("pen", "com.apple.ink.pen"),
        ("pencil", "com.apple.ink.pencil"),
        ("marker", "com.apple.ink.marker"),
        ("monoline", "com.apple.ink.monoline"),
        ("fountainPen", "com.apple.ink.fountainpen"),
        ("watercolor", "com.apple.ink.watercolor"),
        ("crayon", "com.apple.ink.crayon"),
        ("reed", "com.apple.ink.reedcalligraphy"),
    ]

    /// The document's name for a PencilKit ink; `pen` for one it has no name for.
    public static func inkName(of type: PKInk.InkType) -> String {
        inkNames.first { $0.rawValue == type.rawValue }?.name ?? "pen"
    }

    /// The PencilKit ink of a document's ink name. An unknown name, and an
    /// ink the running system does not have, is the pen.
    public static func inkType(named name: String) -> PKInk.InkType {
        guard let known = inkNames.first(where: { $0.name == name }) else { return .pen }
        return PKInk.InkType(rawValue: known.rawValue) ?? .pen
    }

    // MARK: Drawing to document

    /// The document of `drawing`, with an identifier for each stroke that is
    /// a function of the stroke: the same drawing gives the same document.
    public static func document(from drawing: PKDrawing) -> NoteInkDocument {
        document(from: drawing, identities: nil)
    }

    /// The document of `drawing`. A stroke that `previous` also holds keeps
    /// the identifier it has there, so an identifier another client gave a
    /// stroke survives an edit of the page on this one.
    public static func document(from drawing: PKDrawing, keepingIdentifiersOf previous: NoteInkDocument?) -> NoteInkDocument {
        document(from: drawing, identities: previous.map(NoteInkIdentities.init(document:)))
    }

    static func document(from drawing: PKDrawing, identities: NoteInkIdentities?) -> NoteInkDocument {
        var identities = identities ?? NoteInkIdentities()
        var used = Set<String>()
        var strokes: [NoteInkDocument.Stroke] = []
        let source = drawing.strokes
        strokes.reserveCapacity(source.count)
        for stroke in source {
            let path = stroke.path
            // PencilKit does not draw a path without points, and a stroke
            // without points cannot be told from no stroke.
            guard path.count > 0 else { continue }
            var points: [NoteInkDocument.Point] = []
            points.reserveCapacity(path.count)
            for point in path {
                points.append(NoteInkJSON.rounded(NoteInkDocument.Point(
                    x: Double(point.location.x), y: Double(point.location.y),
                    timeOffset: point.timeOffset,
                    width: Double(point.size.width), height: Double(point.size.height),
                    opacity: Double(point.opacity), force: Double(point.force),
                    azimuth: Double(point.azimuth), altitude: Double(point.altitude)
                )))
            }
            let created = milliseconds(path.creationDate)
            let seed = stroke.randomSeed
            let key = NoteInkIdentities.Key(created: created, seed: seed, points: points)
            strokes.append(NoteInkDocument.Stroke(
                id: identities.take(key, unlessIn: &used),
                ink: inkName(of: stroke.ink.inkType),
                color: color(of: stroke.ink),
                created: created,
                points: points,
                transform: transform(of: stroke),
                seed: seed,
                ranges: visibleRanges(of: stroke, pointCount: points.count)
            ))
        }
        return NoteInkDocument(strokes: strokes)
    }

    private static func milliseconds(_ date: Date) -> Int64 {
        let value = (date.timeIntervalSince1970 * 1000).rounded()
        guard value.isFinite, abs(value) <= 8.64e15 else { return 0 }
        return Int64(value)
    }

    private static func color(of ink: PKInk) -> NoteInkDocument.Color {
        let source = ink.color.cgColor
        guard let space = CGColorSpace(name: CGColorSpace.sRGB),
              let converted = source.converted(to: space, intent: .defaultIntent, options: nil),
              let components = converted.components, components.count == 4 else {
            return NoteInkDocument.Color(red: 0, green: 0, blue: 0, alpha: 1)
        }
        func unit(_ value: CGFloat) -> Double {
            NoteInkJSON.rounded(value.isFinite ? min(max(Double(value), 0), 1) : 0, .value)
        }
        var channels = components.makeIterator()
        return NoteInkDocument.Color(
            red: unit(channels.next() ?? 0), green: unit(channels.next() ?? 0),
            blue: unit(channels.next() ?? 0), alpha: unit(channels.next() ?? 1)
        )
    }

    private static func transform(of stroke: PKStroke) -> NoteInkDocument.Transform? {
        let t = stroke.transform
        guard !t.isIdentity else { return nil }
        let rounded = NoteInkDocument.Transform(
            a: NoteInkJSON.rounded(Double(t.a), .value), b: NoteInkJSON.rounded(Double(t.b), .value),
            c: NoteInkJSON.rounded(Double(t.c), .value), d: NoteInkJSON.rounded(Double(t.d), .value),
            tx: NoteInkJSON.rounded(Double(t.tx), .coordinate), ty: NoteInkJSON.rounded(Double(t.ty), .coordinate)
        )
        return rounded == .identity ? nil : rounded
    }

    /// The parts of a partly erased stroke that still show, nil for all of
    /// it. PencilKit keeps an erased stroke's path whole and clips it with a
    /// mask. A mask that yields no usable range (PencilKit computes them,
    /// and not for every mask) leaves the stroke fully visible rather than
    /// dropping ink the owner can see.
    private static func visibleRanges(of stroke: PKStroke, pointCount: Int) -> [NoteInkDocument.Span]? {
        guard stroke.mask != nil, pointCount > 1 else { return nil }
        let last = Double(pointCount - 1)
        var spans: [NoteInkDocument.Span] = []
        for range in stroke.maskedPathRanges.prefix(NoteInkLimits.maximumRangesPerStroke) {
            let from = Double(range.lowerBound), to = Double(range.upperBound)
            guard from.isFinite, to.isFinite else { continue }
            let span = NoteInkDocument.Span(
                from: NoteInkJSON.rounded(min(max(from, 0), last), .value),
                to: NoteInkJSON.rounded(min(max(to, 0), last), .value)
            )
            if span.from < span.to { spans.append(span) }
        }
        guard !spans.isEmpty else { return nil }
        if spans.count == 1, let only = spans.first, only.from <= 0, only.to >= last { return nil }
        return spans
    }

    // MARK: Document to drawing

    // What a point may hold when it is handed to PencilKit. A document is
    // checked when it is read from a blob, but one built in memory is not,
    // so the values are bounded here too. The bounds are far outside what
    // any page or pencil produces.
    private static let farthest = 1_000_000.0
    private static let largestSize = 4_096.0
    private static let longestOffset = 1_000_000.0
    /// A little over half the document's last decimal: what its rounding
    /// can take off a value.
    private static let roundingSlack = 0.00006
    /// PencilKit keeps an azimuth as one of 65,536 directions.
    private static let azimuthStep = 2 * Double.pi / 65_536

    private static func bounded(_ value: Double, _ low: Double, _ high: Double, else fallback: Double = 0) -> CGFloat {
        CGFloat(value.isFinite ? min(max(value, low), high) : fallback)
    }

    /// The drawing of `document`: one `PKStroke` per stroke, with the same
    /// control points, in the same order. A stroke with `ranges` becomes one
    /// stroke per visible stretch. A stroke without points is left out, and
    /// what is beyond `NoteInkLimits` is not drawn.
    public static func drawing(from document: NoteInkDocument) -> PKDrawing {
        var strokes: [PKStroke] = []
        var budget = NoteInkLimits.maximumPoints
        for stroke in document.strokes.prefix(NoteInkLimits.maximumStrokes) {
            let count = min(stroke.points.count, NoteInkLimits.maximumPointsPerStroke, budget)
            guard count > 0 else { continue }
            budget -= count
            let points = stroke.points.prefix(count).map(strokePoint)
            let ink = PKInk(inkType(named: stroke.ink), color: platformColor(stroke.color))
            let created = Date(timeIntervalSince1970: Double(min(max(stroke.created, -8_640_000_000_000_000), 8_640_000_000_000_000)) / 1000)
            let transform = affineTransform(stroke.transform)
            let seed = stroke.seed ?? NoteInkIdentities.seed(forStrokeID: stroke.id)
            let whole = PKStrokePath(controlPoints: points, creationDate: created)
            guard let ranges = stroke.ranges else {
                strokes.append(PKStroke(ink: ink, path: whole, transform: transform, mask: nil, randomSeed: seed))
                continue
            }
            for stretch in stretches(of: ranges, pointCount: count) {
                guard let path = stretch.isWhole ? whole : part(of: whole, points: points, from: stretch.from, to: stretch.to, created: created) else { continue }
                strokes.append(PKStroke(ink: ink, path: path, transform: transform, mask: nil, randomSeed: seed))
            }
        }
        return PKDrawing(strokes: strokes)
    }

    /// PencilKit keeps a point's force, and its height as a share of its
    /// width, in steps of a thousandth, rounded down. A value read from
    /// PencilKit sits exactly on a step, so the little the document's
    /// rounding takes off would cost it a whole step. That little is added
    /// back first; a value from elsewhere moves by no more than the
    /// document's own precision. The azimuth's steps are rounded down too
    /// and are as wide as the document's last decimal, so it is given the
    /// nearest step instead of the one below. With both, converting a page
    /// again and again does not walk its values downwards: the document of
    /// a drawing built from a document differs from it at most in heights
    /// (PencilKit derives a height from the width, which was rounded), and
    /// only the first time.
    private static func strokePoint(_ point: NoteInkDocument.Point) -> PKStrokePoint {
        let width = bounded(point.width, 0, largestSize)
        var height = bounded(point.height, 0, largestSize)
        if width > 0 { height += CGFloat(roundingSlack) * (1 + height / width) }
        return PKStrokePoint(
            location: CGPoint(x: bounded(point.x, -farthest, farthest), y: bounded(point.y, -farthest, farthest)),
            timeOffset: TimeInterval(bounded(point.timeOffset, 0, longestOffset)),
            size: CGSize(width: width, height: height),
            opacity: bounded(point.opacity, 0, 2, else: 1),
            force: bounded(point.force + roundingSlack, 0, 64, else: 1),
            azimuth: bounded(point.azimuth.truncatingRemainder(dividingBy: 2 * .pi) + azimuthStep / 2, -2 * .pi, 2 * .pi),
            altitude: bounded(point.altitude, 0, .pi / 2, else: .pi / 2)
        )
    }

    private static func platformColor(_ color: NoteInkDocument.Color) -> PKInkColor {
        let red = bounded(color.red, 0, 1), green = bounded(color.green, 0, 1)
        let blue = bounded(color.blue, 0, 1), alpha = bounded(color.alpha, 0, 1, else: 1)
        #if canImport(UIKit)
        return UIColor(red: red, green: green, blue: blue, alpha: alpha)
        #else
        return NSColor(srgbRed: red, green: green, blue: blue, alpha: alpha)
        #endif
    }

    /// A transform PencilKit can invert, or the identity.
    private static func affineTransform(_ transform: NoteInkDocument.Transform?) -> CGAffineTransform {
        guard let t = transform,
              [t.a, t.b, t.c, t.d, t.tx, t.ty].allSatisfy(\.isFinite),
              [t.a, t.b, t.c, t.d].allSatisfy({ abs($0) <= 10_000 }),
              abs(t.a * t.d - t.b * t.c) >= 1e-9 else { return .identity }
        return CGAffineTransform(
            a: CGFloat(t.a), b: CGFloat(t.b), c: CGFloat(t.c), d: CGFloat(t.d),
            tx: bounded(t.tx, -farthest, farthest), ty: bounded(t.ty, -farthest, farthest)
        )
    }

    private struct Stretch {
        var from: Double
        var to: Double
        var isWhole: Bool
    }

    /// The visible stretches of a stroke with `pointCount` control points:
    /// inside the path, in order, not overlapping. None when nothing shows.
    private static func stretches(of ranges: [NoteInkDocument.Span], pointCount: Int) -> [Stretch] {
        let last = Double(pointCount - 1)
        var spans: [(from: Double, to: Double)] = []
        for span in ranges.prefix(NoteInkLimits.maximumRangesPerStroke) {
            guard span.from.isFinite, span.to.isFinite else { continue }
            let from = min(max(span.from, 0), last), to = min(max(span.to, 0), last)
            // A single point has no length to show a part of.
            if from < to || (pointCount == 1 && span.from <= span.to) { spans.append((from, to)) }
        }
        spans.sort { $0.from < $1.from }
        var merged: [Stretch] = []
        for span in spans {
            if let current = merged.last, span.from <= current.to {
                merged.removeLast()
                merged.append(Stretch(from: current.from, to: max(current.to, span.to), isWhole: false))
            } else {
                merged.append(Stretch(from: span.from, to: span.to, isWhole: false))
            }
        }
        return merged.map { Stretch(from: $0.from, to: $0.to, isWhole: $0.from <= 0 && $0.to >= last) }
    }

    /// The path of `whole` between two parametric values, as a path of its
    /// own: the points of the curve at both ends, and the control points
    /// strictly between them. Away from its ends the new curve is the old
    /// one, because a segment of a uniform B-spline depends only on the four
    /// control points around it.
    private static func part(
        of whole: PKStrokePath, points: [PKStrokePoint], from: Double, to: Double, created: Date
    ) -> PKStrokePath? {
        guard from < to, from >= 0, to <= Double(points.count - 1) else { return nil }
        var controls = [whole.interpolatedPoint(at: CGFloat(from))]
        let first = Int(from.rounded(.down)) + 1
        let end = Int(to.rounded(.up))
        if first < end {
            controls.append(contentsOf: points[max(first, 0)..<min(end, points.count)])
        }
        controls.append(whole.interpolatedPoint(at: CGFloat(to)))
        return PKStrokePath(controlPoints: controls, creationDate: created)
    }
}

#if canImport(UIKit)
typealias PKInkColor = UIColor
#else
typealias PKInkColor = NSColor
#endif

/// The identifiers of a document's strokes, by what a stroke keeps for as
/// long as it exists: when it was made, its seed, how many control points
/// it has and where it begins. PencilKit gives a stroke no identity of its
/// own, so this is how a stroke read from a drawing finds the identifier it
/// had in the document the drawing was built from or last stored as.
struct NoteInkIdentities: Sendable {
    struct Key: Hashable, Sendable {
        var created: Int64
        var seed: UInt32
        var count: Int
        /// The first control point, in hundredths of a point.
        var x: Int64
        var y: Int64

        init(created: Int64, seed: UInt32, points: [NoteInkDocument.Point]) {
            self.created = created
            self.seed = seed
            count = points.count
            x = Self.hundredths(points.first?.x ?? 0)
            y = Self.hundredths(points.first?.y ?? 0)
        }

        private static func hundredths(_ value: Double) -> Int64 {
            guard value.isFinite else { return 0 }
            return Int64((min(max(value, -1e12), 1e12) * 100).rounded())
        }
    }

    /// Identifiers not handed out yet, in document order. Two strokes can
    /// share a key (a stroke cut in two by the eraser, a duplicate).
    private var free: [Key: [String]] = [:]
    private var ordinals: [Key: Int] = [:]

    init() {}

    init(document: NoteInkDocument) {
        for stroke in document.strokes.reversed() where NoteID.isValid(stroke.id) {
            let seed = stroke.seed ?? Self.seed(forStrokeID: stroke.id)
            free[Key(created: stroke.created, seed: seed, points: stroke.points), default: []].append(stroke.id)
        }
    }

    /// The identifier of the next stroke with `key`: the one the document
    /// had for it, else one derived from the key. Never one in `used`.
    mutating func take(_ key: Key, unlessIn used: inout Set<String>) -> String {
        while let known = free[key]?.popLast() {
            if used.insert(known).inserted { return known }
        }
        while true {
            let ordinal = ordinals[key, default: 0]
            ordinals[key] = ordinal &+ 1
            let id = NoteID.derived(
                from: "\(key.created)|\(key.seed)|\(key.count)|\(key.x)|\(key.y)", salt: "base-ink stroke|\(ordinal)")
            if used.insert(id).inserted { return id }
        }
    }

    /// The seed of a stroke whose document gives none: a function of its
    /// identifier, so a textured ink has the same grain every time the
    /// document is drawn (FNV-1a).
    static func seed(forStrokeID id: String) -> UInt32 {
        var hash: UInt32 = 2_166_136_261
        for byte in id.utf8 {
            hash = (hash ^ UInt32(byte)) &* 16_777_619
        }
        return hash
    }
}
