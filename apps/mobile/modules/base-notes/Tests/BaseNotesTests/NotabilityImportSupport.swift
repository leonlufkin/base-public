import CoreGraphics
import Foundation
import PencilKit
import XCTest
@testable import BaseNotes

// Support for NotabilityImportTests.

// MARK: - A Notability note built in the test

/// Builds an `NSKeyedArchiver` property list by hand: a table of objects
/// that name each other by index. Written through XML, where a reference is
/// the dictionary {"CF$UID": index}, the binary file holds real references
/// like the ones Notability writes.
final class NotabilityArchiveBuilder {
    private var objects: [Any] = ["$null"]
    private var classes: [String: [String: Any]] = [:]

    func add(_ value: Any) -> [String: Any] {
        objects.append(value)
        return ["CF$UID": objects.count - 1]
    }

    func object(_ className: String, _ fields: [String: Any]) -> [String: Any] {
        let named = classes[className] ?? add(["$classname": className, "$classes": [className, "NSObject"]])
        classes[className] = named
        return add(fields.merging(["$class": named]) { _, new in new })
    }

    func array(_ items: [[String: Any]]) -> [String: Any] {
        object("NSMutableArray", ["NS.objects": items])
    }

    func dictionary(_ pairs: [(String, [String: Any])]) -> [String: Any] {
        object("NSMutableDictionary", ["NS.keys": pairs.map { add($0.0) }, "NS.objects": pairs.map(\.1)])
    }

    func data(root: [String: Any]) throws -> Data {
        let plist: [String: Any] = [
            "$version": 100_000, "$archiver": "NSKeyedArchiver", "$top": ["$0": root], "$objects": objects,
        ]
        let xml = try PropertyListSerialization.data(fromPropertyList: plist, format: .xml, options: 0)
        let referenced = try PropertyListSerialization.propertyList(from: xml, options: [], format: nil)
        return try PropertyListSerialization.data(fromPropertyList: referenced, format: .binary, options: 0)
    }
}

struct SyntheticNotabilityStroke {
    var points: [CGPoint]
    var factors: [Float]
    var width: Float = 1
    var color: [UInt8] = [0, 0, 0, 255]
    var style: UInt8 = 3
}

struct SyntheticNotabilityPicture {
    var path = "Images/Image .png"
    var origin = "{100, 1100}"
    var size = "{200, 100}"
    var crop = "{{0, 0}, {0, 0}}"
    var rotation = 0.0
}

func littleEndianBytes(_ values: [Float]) -> Data {
    values.reduce(into: Data()) { data, value in
        withUnsafeBytes(of: value.bitPattern.littleEndian) { data.append(contentsOf: $0) }
    }
}

func littleEndianBytes(_ values: [Int32]) -> Data {
    values.reduce(into: Data()) { data, value in
        withUnsafeBytes(of: value.littleEndian) { data.append(contentsOf: $0) }
    }
}

struct SyntheticNotabilityNote {
    static let pageHeight = 927.62
    static let inset = 716.8 * 20 / 768

    var pageWidth: Double? = 716.8
    var lineStyle = "Lines:false:false:0.5"
    var strokes: [SyntheticNotabilityStroke] = SyntheticNotabilityNote.standardStrokes
    var shapes: [[String: Any]] = SyntheticNotabilityNote.standardShapes
    var pictures: [SyntheticNotabilityPicture] = [
        SyntheticNotabilityPicture(),
        SyntheticNotabilityPicture(origin: "{100, 1300}", size: "{100, 50}", crop: "{{10, 5}, {20, 10}}"),
    ]
    var typedText = "Typed in Notability"
    var recognized: Any = ["1": ["text": "first page"], "2": ["text": "second page\n"]]
    /// Changes the ink object before it is archived, to damage it.
    var damage: (inout [String: Any]) -> Void = { _ in }

    static let standardStrokes: [SyntheticNotabilityStroke] = [
        // Two smooth segments on page 1, widest in the middle.
        SyntheticNotabilityStroke(
            points: [(100, 50), (110, 40), (130, 40), (140, 50), (150, 60), (170, 60), (180, 50)]
                .map { CGPoint(x: $0.0, y: $0.1) },
            factors: [1, 2, 1]),
        // A right angle on page 2, blue.
        SyntheticNotabilityStroke(
            points: [(50, 1000), (70, 1000), (90, 1000), (110, 1000), (110, 1020), (110, 1040), (110, 1060)]
                .map { CGPoint(x: $0.0, y: $0.1) },
            factors: [2, 2, 2], width: 0.9333, color: [0, 111, 255, 255]),
        // A dot, white.
        SyntheticNotabilityStroke(points: [CGPoint(x: 300, y: 300)], factors: [3], color: [255, 255, 255, 255]),
        // A highlighter line.
        SyntheticNotabilityStroke(
            points: [(100, 500), (150, 500), (200, 500), (250, 500)].map { CGPoint(x: $0.0, y: $0.1) },
            factors: [1, 1], width: 10, color: [255, 235, 0, 128], style: 4),
        // Crosses from page 1 to page 2 with its middle on page 2.
        SyntheticNotabilityStroke(
            points: [(400, 900), (400, 920), (400, 960), (400, 980)].map { CGPoint(x: $0.0, y: $0.1) },
            factors: [2, 2]),
    ]

    static func appearance(width: Double = 2) -> [String: Any] {
        ["style": 3, "strokeWidth": width, "strokeColor": ["rgba": [1.0, 0.0, 0.0, 1.0]]]
    }

    static let standardShapes: [[String: Any]] = [
        ["appearance": appearance(), "startPt": [20.0, 700.0], "endPt": [120.0, 760.0]],
        ["appearance": appearance(), "isClosed": true, "points": [[200.0, 700.0], [260.0, 700.0], [230.0, 760.0]]],
        ["appearance": appearance(), "rotatedRect": ["corners": [[300.0, 760.0], [400.0, 760.0], [400.0, 700.0], [300.0, 700.0]]]],
        ["appearance": appearance(), "outlinePath": Data([1, 2, 3]), "strokePath": Data(),
         "rotatedRect": ["corners": [[0.0, 0.0], [1.0, 0.0], [1.0, 1.0], [0.0, 1.0]]]],
    ]

    func session() throws -> Data {
        let archive = NotabilityArchiveBuilder()
        var ink: [String: Any] = [
            "numcurves": strokes.count,
            "numpoints": strokes.reduce(0) { $0 + $1.points.count },
            "curvesnumpoints": littleEndianBytes(strokes.map { Int32($0.points.count) }),
            "curvespoints": littleEndianBytes(strokes.flatMap { $0.points.flatMap { [Float($0.x), Float($0.y)] } }),
            "curveswidth": littleEndianBytes(strokes.map(\.width)),
            "curvescolors": Data(strokes.flatMap(\.color)),
            "curvesstyles": Data(strokes.map(\.style)),
            "curvesfractionalwidths": littleEndianBytes(strokes.flatMap(\.factors)),
            "curvesforces": littleEndianBytes(strokes.flatMap { $0.factors.map { _ in Float(0.5) } }),
            "curvesaltitudeangles": littleEndianBytes(strokes.flatMap { $0.factors.map { _ in Float(1) } }),
            "curvesazimuthunitvector": littleEndianBytes(strokes.flatMap { $0.factors.flatMap { _ in [Float(0), Float(1)] } }),
            "shapes": archive.add(try PropertyListSerialization.data(
                fromPropertyList: ["shapes": shapes], format: .binary, options: 0)),
        ]
        damage(&ink)
        let media = pictures.map { picture -> [String: Any] in
            let snapshot = archive.object("GLSnapshot", ["relativePath": archive.add(picture.path)])
            let image = archive.object("ImageObject", ["kImageObjectSnapshotKey": snapshot])
            let figure = archive.object("Figure", [
                "FigureBackgroundObjectKey": image, "FigureCropRectKey": archive.add(picture.crop),
            ])
            return archive.object("ImageMediaObject", [
                "documentOrigin": archive.add(picture.origin),
                "unscaledContentSize": archive.add(picture.size),
                "rotationDegrees": picture.rotation,
                "isFlippedHorizontal": false,
                "figure": figure,
            ])
        }
        var formatted: [String: Any] = [
            "Handwriting Overlay": archive.object("HandwritingObject", [
                "SpatialHash": archive.object("InkedSpatialHash", ink),
            ]),
            "mediaObjects": archive.array(media),
            "attributedString": archive.dictionary([
                ("stringKey", archive.object("NSMutableString", ["NS.bytes": Data(typedText.utf8)])),
            ]),
        ]
        if let pageWidth {
            formatted["reflowState"] = archive.object("NBReflowStateLocked", ["pageWidthInDocumentCoordsKey": pageWidth])
        }
        let paper = archive.object("GLModel.PaperAttributes", [
            "paperSize": archive.add("letter"), "paperOrientation": archive.add("portrait"),
            "lineStyle2": archive.add(lineStyle),
        ])
        return try archive.data(root: archive.object("NoteTakingSession", [
            "richText": archive.object("FormattedString", formatted),
            "NBNoteTakingSessionDocumentPaperLayoutModelKey": paper,
        ]))
    }

    /// Writes the note as `<name>.nbn` inside `directory`.
    @discardableResult
    func write(named name: String = "Lecture 1", in directory: URL, session: Data? = nil) throws -> URL {
        let folder = directory.appendingPathComponent("\(name).nbn", isDirectory: true)
        let files = FileManager.default
        try files.createDirectory(at: folder.appendingPathComponent("Images"), withIntermediateDirectories: true)
        try files.createDirectory(at: folder.appendingPathComponent("HandwritingIndex"), withIntermediateDirectories: true)
        try (session ?? self.session()).write(to: folder.appendingPathComponent("Session.plist"))
        try Self.picture().write(to: folder.appendingPathComponent("Images/Image .png"))
        try PropertyListSerialization.data(
            fromPropertyList: ["version": 7, "pages": recognized], format: .binary, options: 0
        ).write(to: folder.appendingPathComponent("HandwritingIndex/index.plist"))
        let metadata = NotabilityArchiveBuilder()
        try metadata.data(root: metadata.object("NBNoteMetadata", [
            "noteCreationDateKey": metadata.object("NSDate", ["NS.time": 700_000_000.0]),
            "noteModifiedDateKey": metadata.object("NSDate", ["NS.time": 700_003_600.0]),
        ])).write(to: folder.appendingPathComponent("metadata.plist"))
        return folder
    }

    /// A 40 × 20 PNG, red on the left half and green on the right.
    static func picture() throws -> Data {
        let context = try XCTUnwrap(CGContext(
            data: nil, width: 40, height: 20, bitsPerComponent: 8, bytesPerRow: 0,
            space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue))
        context.setFillColor(CGColor(srgbRed: 1, green: 0, blue: 0, alpha: 1))
        context.fill(CGRect(x: 0, y: 0, width: 20, height: 20))
        context.setFillColor(CGColor(srgbRed: 0, green: 1, blue: 0, alpha: 1))
        context.fill(CGRect(x: 20, y: 0, width: 20, height: 20))
        return try XCTUnwrap(context.makeImage().flatMap(NotePageRenderer.pngData))
    }
}

/// A rendered image as "ink" per pixel: 0 for white, 1 for black or any
/// saturated colour. Row 0 is the top.
struct InkMap {
    let width: Int
    let height: Int
    private(set) var values: [Double]

    init(_ image: CGImage, averaging block: Int = 1) throws {
        var raw = [UInt8](repeating: 0, count: image.width * image.height * 4)
        let context = try XCTUnwrap(CGContext(
            data: &raw, width: image.width, height: image.height, bitsPerComponent: 8, bytesPerRow: image.width * 4,
            space: try XCTUnwrap(CGColorSpace(name: CGColorSpace.sRGB)),
            bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue))
        context.setFillColor(CGColor(gray: 1, alpha: 1))
        context.fill(CGRect(x: 0, y: 0, width: image.width, height: image.height))
        context.draw(image, in: CGRect(x: 0, y: 0, width: image.width, height: image.height))
        width = image.width / block
        height = image.height / block
        values = [Double](repeating: 0, count: width * height)
        for y in 0..<(height * block) {
            for x in 0..<(width * block) {
                let i = (y * image.width + x) * 4
                let ink = 1 - Double(min(raw[i], raw[i + 1], raw[i + 2])) / 255
                values[(y / block) * width + x / block] += ink / Double(block * block)
            }
        }
    }

    func ink(_ x: Int, _ y: Int) -> Double { values[y * width + x] }

    /// Ink summed down the column at `x` between two rows.
    func column(_ x: Int, rows: Range<Int>) -> Double { rows.reduce(0) { $0 + ink(x, $1) } }
}

// MARK: - Curves

/// Sampling of curves, to compare a stored Bézier chain with the PencilKit
/// path fitted to it.
enum NotabilityCurveCheck {
    static func bezier(_ p: ArraySlice<CGPoint>, _ t: Double) -> CGPoint {
        let q = Array(p), s = 1 - t
        let a = s * s * s, b = 3 * s * s * t, c = 3 * s * t * t, d = t * t * t
        return CGPoint(
            x: a * q[0].x + b * q[1].x + c * q[2].x + d * q[3].x,
            y: a * q[0].y + b * q[1].y + c * q[2].y + d * q[3].y)
    }

    /// Largest distance from a point of `points` to the polyline `line`.
    static func distance(from points: [CGPoint], to line: [CGPoint]) -> Double {
        var worst = 0.0
        for p in points {
            var nearest = Double.infinity
            for i in 0..<(line.count - 1) {
                let a = line[i], b = line[i + 1]
                let abx = Double(b.x - a.x), aby = Double(b.y - a.y)
                let length = abx * abx + aby * aby
                let t = length > 1e-18 ? min(max((Double(p.x - a.x) * abx + Double(p.y - a.y) * aby) / length, 0), 1) : 0
                nearest = min(nearest, hypot(Double(p.x - a.x) - t * abx, Double(p.y - a.y) - t * aby))
            }
            worst = max(worst, nearest)
        }
        return worst
    }

    /// Largest distance between a Bézier chain and the PencilKit path fitted to
    /// it, found by sampling both curves densely, segment by segment: the path
    /// between the parameters where it passes through a segment's two anchors
    /// against that segment.
    static func deviation(of path: PKStrokePath, from chain: [CGPoint], fit: NotabilityPath) -> Double {
        var worst = 0.0
        for segment in 0..<((chain.count - 1) / 3) {
            let from = fit.anchorParameters[segment], to = fit.anchorParameters[segment + 1]
            let original = (0...48).map { bezier(chain[(3 * segment)...(3 * segment + 3)], Double($0) / 48) }
            let steps = max(8, Int(((to - from) * 16).rounded(.up)))
            let fitted = (0...steps).map {
                path.interpolatedLocation(at: CGFloat(from + (to - from) * Double($0) / Double(steps)))
            }
            worst = max(worst, distance(from: original, to: fitted), distance(from: fitted, to: original))
        }
        return worst
    }

    static func strokePath(_ fit: NotabilityPath) -> PKStrokePath {
        PKStrokePath(controlPoints: fit.controls.map {
            PKStrokePoint(location: $0, timeOffset: 0, size: CGSize(width: 3, height: 3), opacity: 1, force: 1,
                          azimuth: 0, altitude: .pi / 2)
        }, creationDate: Date(timeIntervalSince1970: 0))
    }
}

/// Red, green and blue (0 to 255) of one pixel of `image`, counted from its
/// top-left corner.
func pixelColor(of image: CGImage, x: Int, y: Int) throws -> [Int] {
    var pixel = [UInt8](repeating: 0, count: 4)
    let context = try XCTUnwrap(CGContext(
        data: &pixel, width: 1, height: 1, bitsPerComponent: 8, bytesPerRow: 4,
        space: try XCTUnwrap(CGColorSpace(name: CGColorSpace.sRGB)),
        bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue))
    context.draw(image, in: CGRect(x: -x, y: y - image.height + 1, width: image.width, height: image.height))
    return pixel.prefix(3).map(Int.init)
}

extension PKStroke {
    /// Red, green and blue (0 to 255) of the stroke's ink.
    var rgb: [Int] {
        (ink.color.cgColor.components ?? []).prefix(3).map { Int(($0 * 255).rounded()) }
    }
}
