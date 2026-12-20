import CoreGraphics
import Foundation

/// Snapping a highlighter stroke to a line of printed text. A page that came
/// from a document carries the boxes of its text lines; a stroke drawn along
/// one of them becomes a straight band over it. The web and desktop editor
/// (`@t3tools/shared/baseInk/textLineSnap`) applies the same arithmetic, so a
/// stroke snaps the same way on every device.
public enum NoteTextLineSnap {
    /// A straight stroke from `x0` to `x1` at height `y`, `width` page points wide.
    public struct Segment: Equatable, Sendable {
        public var x0: Double
        public var x1: Double
        public var y: Double
        public var width: Double
    }

    /// How far from a line's vertical centre, in line heights, a stroke outside every line may be.
    static let nearestLineReach = 0.6
    /// A stroke along a line is no taller than this many line heights, or this share of its own width.
    static let maximumHeightInLines = 1.5
    static let maximumSlope = 0.35
    /// The share of the stroke's width that must lie over the line.
    static let minimumOverlap = 0.5

    /// Where a finished highlighter stroke through `points` lands when it
    /// runs along one of `lines`, nil when it is left as drawn. Points and
    /// lines are in page points. A point or a line with a number that is not
    /// finite is skipped.
    public static func segment(points: [CGPoint], lines: [NotePageTextLine]) -> Segment? {
        guard !lines.isEmpty else { return nil }
        var minX = Double.infinity, maxX = -Double.infinity
        var minY = Double.infinity, maxY = -Double.infinity
        var sumY = 0.0
        var count = 0
        for point in points {
            let x = Double(point.x), y = Double(point.y)
            guard x.isFinite, y.isFinite else { continue }
            minX = min(minX, x)
            maxX = max(maxX, x)
            minY = min(minY, y)
            maxY = max(maxY, y)
            sumY += y
            count += 1
        }
        guard count > 0 else { return nil }
        let midY = sumY / Double(count)
        let w = maxX - minX
        let h = maxY - minY
        guard midY.isFinite, w.isFinite, h.isFinite else { return nil }

        func overlapsX(_ line: NotePageTextLine) -> Bool {
            line.x <= maxX && line.x + line.width >= minX
        }

        var candidate: NotePageTextLine?
        var nearest: NotePageTextLine?
        var nearestDistance = Double.infinity
        for line in lines.prefix(NoteLimits.maximumTextLinesPerPage) where line.isUsable {
            if line.y <= midY, midY <= line.y + line.height, overlapsX(line) {
                candidate = line
                break
            }
            let distance = abs(line.y + line.height / 2 - midY)
            if distance < nearestDistance {
                nearest = line
                nearestDistance = distance
            }
        }
        if candidate == nil, let nearest, nearestDistance <= nearestLineReach * nearest.height, overlapsX(nearest) {
            candidate = nearest
        }
        guard let line = candidate else { return nil }

        guard w >= line.height, h <= max(maximumHeightInLines * line.height, maximumSlope * w) else { return nil }
        let x0 = max(minX, line.x)
        let x1 = min(maxX, line.x + line.width)
        guard x1 - x0 >= minimumOverlap * w else { return nil }
        let y = line.y + line.height / 2
        guard x0.isFinite, x1.isFinite, y.isFinite else { return nil }
        return Segment(x0: x0, x1: x1, y: y, width: line.height)
    }
}
