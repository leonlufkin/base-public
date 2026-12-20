import CoreGraphics
import Foundation
import PencilKit
#if canImport(UIKit)
import UIKit
#elseif canImport(AppKit)
import AppKit
#endif

/// Turns Notability ink into PencilKit strokes: one Notability stroke or
/// shape becomes exactly one `PKStroke`, in the stroke's own colour.
enum NotabilityInk {
    /// Thickness of a pen stroke in points is this times its base width
    /// times the width factor at the anchor: the stored product is the
    /// width, unscaled.
    ///
    /// Calibrated on the real note against Notability's own render of its
    /// page 1 (`thumb12x.png`, 576 px for 716.8 points). Page 1 was drawn
    /// by `NotePageRenderer` at four times that scale and averaged down to
    /// the same 576 × 745 pixels, and the ink of the two compared (ink of a
    /// pixel = 1 - min(R, G, B) / 255, summed over the 657 rows more than
    /// 2 px from a ruled line, leaving out the outlines of the two
    /// circles). Notability's render holds 17,049 px² of handwriting and
    /// Base's 16,726 at this scale of 1.0, a ratio of 0.981. At other
    /// scales the ratio was 0.502 (0.5), 0.792 (0.8), 0.887 (0.9),
    /// 1.074 (1.1) and 1.165 (1.2), and each ninth of the page agreed with
    /// the whole within 0.6 %.
    ///
    /// The averaging matters: drawn directly at the thumbnail's scale,
    /// PencilKit thickens lines under a pixel wide (the circles come out
    /// 1.14 of Notability's instead of 1.01).
    /// `NotabilityImportTests.testRealNoteWidthCalibration` repeats the
    /// measurement.
    static let strokeWidthScale = 1.0
    /// A shape's line is its `strokeWidth` thick. In the same comparison
    /// the outlines of the two circles (strokeWidth 0.933) hold 351 px² in
    /// Notability's render and 354 in Base's, and 120 radial cuts through
    /// each circle of Notability's give a median line 0.94 and 0.93 points
    /// across.
    static let shapeWidthScale = 1.0

    struct Converted {
        var stroke: PKStroke
        /// Largest distance found between the stored curve and the stroke's
        /// path, in points.
        var error: Double
    }

    /// The path PencilKit draws for `stroke` moved by `offset`. Arithmetic on
    /// values only, with no PencilKit object made.
    static func path(of stroke: NotabilityDocument.Stroke, offset: CGVector) -> NotabilityPath {
        NotabilityCurveFitter.fit(chain: stroke.points.map { $0.moved(by: offset) })
    }

    /// `path(of:offset:)` for every stroke with an offset, fitted on all
    /// cores: fitting is most of the time an import takes. Each result is
    /// what fitting that stroke alone gives, at the stroke's own index.
    static func paths(of strokes: [NotabilityDocument.Stroke], offsets: [CGVector?]) -> [NotabilityPath?] {
        var paths = [NotabilityPath?](repeating: nil, count: strokes.count)
        paths.withUnsafeMutableBufferPointer { buffer in
            let fitted = FittedPaths(buffer: buffer)
            DispatchQueue.concurrentPerform(iterations: strokes.count) { index in
                guard index < offsets.count, let offset = offsets[index] else { return }
                fitted.buffer[index] = path(of: strokes[index], offset: offset)
            }
        }
        return paths
    }

    /// The results of a concurrent fit: every stroke writes only the element
    /// at its own index.
    private struct FittedPaths: @unchecked Sendable {
        let buffer: UnsafeMutableBufferPointer<NotabilityPath?>
    }

    /// `stroke` moved by `offset`, nil when it has no drawable points.
    static func convert(_ stroke: NotabilityDocument.Stroke, offset: CGVector, date: Date) -> Converted? {
        convert(stroke, along: path(of: stroke, offset: offset), date: date)
    }

    /// `stroke` drawn along `path`, the path fitted to it where it is to
    /// lie; nil when it has no drawable points.
    static func convert(_ stroke: NotabilityDocument.Stroke, along path: NotabilityPath, date: Date) -> Converted? {
        guard !path.controls.isEmpty, let lastAnchor = stroke.anchors.indices.last else { return nil }
        let type = inkType(style: stroke.style)
        let points = zip(path.controls, path.positions).enumerated().map { index, control -> PKStrokePoint in
            // The values at the two anchors around the control point, mixed
            // by how far along the segment between them it lies.
            let position = min(max(control.1, 0), Double(lastAnchor))
            let before = min(Int(position), max(lastAnchor - 1, 0))
            let after = min(before + 1, lastAnchor)
            let mix = position - Double(before)
            let a = stroke.anchors[before], b = stroke.anchors[after]
            let thickness = strokeWidthScale * stroke.baseWidth
                * (a.widthFactor + (b.widthFactor - a.widthFactor) * mix)
            return point(
                at: control.0, index: index, thickness: thickness, type: type,
                force: a.force + (b.force - a.force) * mix,
                azimuth: a.azimuth + angleDifference(from: a.azimuth, to: b.azimuth) * mix,
                altitude: a.altitude + (b.altitude - a.altitude) * mix
            )
        }
        return Converted(stroke: make(points, type: type, color: stroke.color, date: date), error: path.error)
    }

    /// A shape as a stroke of constant width.
    static func convert(_ shape: NotabilityDocument.Shape, offset: CGVector, date: Date) -> Converted? {
        let path: NotabilityPath
        switch shape.geometry {
        case .line(let start, let end):
            path = NotabilityCurveFitter.polyline([start, end].map { $0.moved(by: offset) }, closed: false)
        case .polyline(let points, let closed):
            path = NotabilityCurveFitter.polyline(points.map { $0.moved(by: offset) }, closed: closed)
        case .ellipse(let corners):
            path = NotabilityCurveFitter.fit(
                chain: NotabilityCurveFitter.ellipse(corners: corners.map { $0.moved(by: offset) }))
        }
        guard !path.controls.isEmpty else { return nil }
        let type = inkType(style: shape.style)
        let points = path.controls.enumerated().map { index, control in
            point(at: control, index: index, thickness: shapeWidthScale * shape.strokeWidth, type: type)
        }
        return Converted(stroke: make(points, type: type, color: shape.color, date: date), error: path.error)
    }

    // MARK: PencilKit

    /// Style 3 is the pen. Style 4 is taken to be the highlighter and drawn
    /// with the marker; no note with one has been checked against
    /// Notability.
    static func inkType(style: UInt8) -> PKInkingTool.InkType {
        style == NotabilityDocument.highlighterStyle ? .marker : .pen
    }

    /// Size of a stroke point that PencilKit draws `thickness` points wide.
    ///
    /// Measured by rendering straight strokes with `PKDrawing.image` (macOS
    /// 26 and the iOS 26.5 simulator agree) and summing their darkness
    /// across the line: the pen draws 2 × (size - 2) points for sizes from
    /// 2 up (sizes 2.5, 3, 4, 6, 8, 16 give 1.00, 2.00, 4.00, 8.00, 12.00,
    /// 28.00) and nothing below; the marker draws 0.487 × size - 0.14 (sizes
    /// 4, 8, 12, 16 give 1.81, 3.69, 5.63, 7.65). Force, azimuth and
    /// altitude do not change what the pen draws.
    static func pointSize(thickness: Double, type: PKInkingTool.InkType) -> CGFloat {
        let wanted = min(max(thickness.isFinite ? thickness : 0, 0), 200)
        return type == .marker ? CGFloat((wanted + 0.14) / 0.487) : CGFloat(2 + wanted / 2)
    }

    private static func point(
        at location: CGPoint,
        index: Int,
        thickness: Double,
        type: PKInkingTool.InkType,
        force: Double = 1,
        azimuth: Double = 0,
        altitude: Double = .pi / 2
    ) -> PKStrokePoint {
        let size = pointSize(thickness: thickness, type: type)
        return PKStrokePoint(
            location: location,
            // Notability stores no times; the order along the stroke is kept.
            timeOffset: TimeInterval(index) * 0.005,
            size: CGSize(width: size, height: size),
            opacity: 1,
            force: CGFloat(force),
            azimuth: CGFloat(azimuth),
            altitude: CGFloat(altitude)
        )
    }

    private static func make(
        _ points: [PKStrokePoint],
        type: PKInkingTool.InkType,
        color: NotabilityDocument.Color,
        date: Date
    ) -> PKStroke {
        let (red, green, blue) = (CGFloat(color.red), CGFloat(color.green), CGFloat(color.blue))
        #if canImport(UIKit)
        let inkColor = UIColor(red: red, green: green, blue: blue, alpha: CGFloat(color.alpha))
        #else
        let inkColor = NSColor(srgbRed: red, green: green, blue: blue, alpha: CGFloat(color.alpha))
        #endif
        return PKStroke(
            ink: PKInk(type, color: inkColor),
            path: PKStrokePath(controlPoints: points, creationDate: date))
    }

    /// The shorter way round from one direction to another, in radians.
    private static func angleDifference(from: Double, to: Double) -> Double {
        var difference = (to - from).truncatingRemainder(dividingBy: 2 * .pi)
        if difference > .pi { difference -= 2 * .pi }
        if difference < -.pi { difference += 2 * .pi }
        return difference
    }
}

private extension CGPoint {
    func moved(by offset: CGVector) -> CGPoint {
        CGPoint(x: x + offset.dx, y: y + offset.dy)
    }
}
