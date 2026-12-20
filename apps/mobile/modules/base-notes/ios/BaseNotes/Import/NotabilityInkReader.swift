import CoreGraphics
import Foundation

/// Reads the ink of a Notability note: the `InkedSpatialHash` object of
/// `Session.plist`.
///
/// Strokes are parallel little-endian arrays stored as raw bytes:
///
///     curvesnumpoints          int32            per stroke
///     curvespoints             float32 x, y     per point
///     curveswidth              float32          per stroke
///     curvescolors             4 bytes R G B A  per stroke
///     curvesstyles             1 byte           per stroke
///     curvesfractionalwidths   float32          per anchor
///     curvesforces             float32          per anchor
///     curvesaltitudeangles     float32          per anchor
///     curvesazimuthunitvector  float32 x, y     per anchor
///     shapes                   an embedded property list
///
/// A stroke of n points is a chain of (n - 1) / 3 cubic Béziers and has
/// (n + 2) / 3 anchors; the per-anchor arrays are consumed in stroke order.
enum NotabilityInkReader {
    /// No stroke of a real note is anywhere near this far from the page.
    private static let coordinateLimit = 1e7

    static func read(_ ink: [String: Any], archive: NotabilityArchive, into document: inout NotabilityDocument) {
        readStrokes(ink, archive: archive, into: &document)
        if let shapes = archive.bytes(ink["shapes"]) {
            readShapes(shapes, into: &document)
        }
    }

    // MARK: Strokes

    private static func readStrokes(
        _ ink: [String: Any],
        archive: NotabilityArchive,
        into document: inout NotabilityDocument
    ) {
        let counts = int32s(archive.bytes(ink["curvesnumpoints"]))
        let coordinates = floats(archive.bytes(ink["curvespoints"]))
        let widths = floats(archive.bytes(ink["curveswidth"]))
        let colors = archive.bytes(ink["curvescolors"]).map { [UInt8]($0) } ?? []
        let styles = archive.bytes(ink["curvesstyles"]).map { [UInt8]($0) } ?? []
        let factors = floats(archive.bytes(ink["curvesfractionalwidths"]))
        let forces = floats(archive.bytes(ink["curvesforces"]))
        let altitudes = floats(archive.bytes(ink["curvesaltitudeangles"]))
        let azimuths = floats(archive.bytes(ink["curvesazimuthunitvector"]))

        // The stated count and the arrays can disagree in a damaged file:
        // only strokes both of them hold are read.
        var strokeCount = counts.count
        if let stated = archive.number(ink["numcurves"]), stated >= 0 {
            if stated < Double(strokeCount) {
                strokeCount = Int(stated)
            } else if stated > Double(strokeCount) {
                let lost = min(stated - Double(strokeCount), 1e9)
                document.skipped.add(.stroke, "the ink data ends early", count: Int(lost))
            }
        }
        let pointCount = coordinates.count / 2
        var pointAt = 0
        var anchorAt = 0
        for index in 0..<strokeCount {
            let count = Int(counts[index])
            let anchorCount = (count + 2) / 3
            guard count >= 1, count <= pointCount - pointAt, anchorCount <= factors.count - anchorAt else {
                document.skipped.add(.stroke, "the ink data ends early", count: strokeCount - index)
                break
            }
            let firstPoint = pointAt
            let firstAnchor = anchorAt
            pointAt += count
            anchorAt += anchorCount
            guard count % 3 == 1 else {
                document.skipped.add(.stroke, "its points are not a chain of curves")
                continue
            }
            guard index < widths.count, index * 4 + 3 < colors.count else {
                document.skipped.add(.stroke, "its width or colour is missing")
                continue
            }
            let baseWidth = Double(widths[index])
            guard baseWidth.isFinite, baseWidth > 0 else {
                document.skipped.add(.stroke, "its width is not a number")
                continue
            }
            var points: [CGPoint] = []
            points.reserveCapacity(count)
            var valid = true
            for point in firstPoint..<(firstPoint + count) {
                let x = Double(coordinates[point * 2]), y = Double(coordinates[point * 2 + 1])
                guard x.isFinite, y.isFinite, abs(x) <= coordinateLimit, abs(y) <= coordinateLimit else {
                    valid = false
                    break
                }
                points.append(CGPoint(x: x, y: y))
            }
            var anchors: [NotabilityDocument.Anchor] = []
            anchors.reserveCapacity(anchorCount)
            for anchor in firstAnchor..<(firstAnchor + anchorCount) where valid {
                let factor = Double(factors[anchor])
                guard factor.isFinite, factor >= 0 else {
                    valid = false
                    break
                }
                var read = NotabilityDocument.Anchor(widthFactor: factor)
                if anchor < forces.count, forces[anchor].isFinite {
                    read.force = Double(min(max(forces[anchor], 0), 8))
                }
                if anchor < altitudes.count, altitudes[anchor].isFinite {
                    read.altitude = Double(min(max(altitudes[anchor], 0), .pi / 2))
                }
                if anchor * 2 + 1 < azimuths.count {
                    let x = Double(azimuths[anchor * 2]), y = Double(azimuths[anchor * 2 + 1])
                    if x.isFinite, y.isFinite, x != 0 || y != 0 { read.azimuth = atan2(y, x) }
                }
                anchors.append(read)
            }
            guard valid else {
                document.skipped.add(.stroke, "its points are not numbers on the paper")
                continue
            }
            let color = NotabilityDocument.Color(
                red: Double(colors[index * 4]) / 255,
                green: Double(colors[index * 4 + 1]) / 255,
                blue: Double(colors[index * 4 + 2]) / 255,
                alpha: Double(colors[index * 4 + 3]) / 255
            )
            document.strokes.append(.init(
                points: points,
                anchors: anchors,
                baseWidth: baseWidth,
                color: color,
                style: index < styles.count ? styles[index] : NotabilityDocument.penStyle
            ))
        }
    }

    private static func floats(_ data: Data?) -> [Float] {
        guard let data else { return [] }
        return data.withUnsafeBytes { raw in
            (0..<(raw.count / 4)).map {
                Float(bitPattern: UInt32(littleEndian: raw.loadUnaligned(fromByteOffset: $0 * 4, as: UInt32.self)))
            }
        }
    }

    private static func int32s(_ data: Data?) -> [Int32] {
        guard let data else { return [] }
        return data.withUnsafeBytes { raw in
            (0..<(raw.count / 4)).map {
                Int32(littleEndian: raw.loadUnaligned(fromByteOffset: $0 * 4, as: Int32.self))
            }
        }
    }

    // MARK: Shapes

    /// `shapes` is a property list `{"shapes": [entry, …]}`. Every entry has
    /// `appearance` (`strokeColor.rgba`, `strokeWidth`, `style`) and one of
    /// four sets of geometry keys:
    ///
    ///     startPt, endPt                 a line
    ///     points, isClosed               a polyline or polygon
    ///     rotatedRect.corners            an ellipse inscribed in that rectangle
    ///     outlinePath, strokePath, …     an arrow or curve, not decoded
    private static func readShapes(_ data: Data, into document: inout NotabilityDocument) {
        guard let root = try? PropertyListSerialization.propertyList(from: data, options: [], format: nil)
                as? [String: Any],
              let entries = root["shapes"] as? [Any] else {
            document.skipped.add(.shape, "the shape data cannot be read")
            return
        }
        for case let entry as [String: Any] in entries {
            let appearance = entry["appearance"] as? [String: Any] ?? [:]
            let rgba = ((appearance["strokeColor"] as? [String: Any])?["rgba"] as? [Any] ?? []).map(number)
            var color = NotabilityDocument.Color.black
            if rgba.count == 4, let red = rgba[0], let green = rgba[1], let blue = rgba[2], let alpha = rgba[3] {
                let unit = { (value: Double) in min(max(value, 0), 1) }
                color = .init(red: unit(red), green: unit(green), blue: unit(blue), alpha: unit(alpha))
            }
            guard let width = number(appearance["strokeWidth"]), width > 0 else {
                document.skipped.add(.shape, "its line width is missing")
                continue
            }
            let geometry: NotabilityDocument.Shape.Geometry
            if entry["outlinePath"] != nil || entry["strokePath"] != nil {
                document.skipped.add(.shape, "arrows and curved shapes are not imported")
                continue
            } else if let start = point(entry["startPt"]), let end = point(entry["endPt"]) {
                geometry = .line(start, end)
            } else if let list = entry["points"] as? [Any] {
                let points = list.compactMap(point)
                guard points.count == list.count, points.count >= 2 else {
                    document.skipped.add(.shape, "its points are not numbers on the paper")
                    continue
                }
                geometry = .polyline(points, closed: (entry["isClosed"] as? NSNumber)?.boolValue ?? false)
            } else if let corners = ((entry["rotatedRect"] as? [String: Any])?["corners"] as? [Any])?
                        .compactMap(point), corners.count == 4 {
                geometry = .ellipse(corners)
            } else {
                document.skipped.add(.shape, "a kind of shape this version does not read")
                continue
            }
            let style = number(appearance["style"]).map { UInt8(min(max($0, 0), 255)) }
            document.shapes.append(.init(
                geometry: geometry,
                strokeWidth: width,
                color: color,
                style: style ?? NotabilityDocument.penStyle
            ))
        }
    }

    private static func number(_ value: Any?) -> Double? {
        guard let number = value as? NSNumber, CFGetTypeID(number) != CFBooleanGetTypeID() else { return nil }
        let double = number.doubleValue
        return double.isFinite ? double : nil
    }

    /// `[x, y]` as a point on the paper.
    private static func point(_ value: Any?) -> CGPoint? {
        guard let pair = value as? [Any], pair.count >= 2, let x = number(pair[0]), let y = number(pair[1]),
              abs(x) <= coordinateLimit, abs(y) <= coordinateLimit else { return nil }
        return CGPoint(x: x, y: y)
    }
}
