import Foundation

// The `base-ink` document: a page's ink in a form every client can draw and
// edit, PencilKit or not. `NotePage.inkSHA256` names its blob. The format is
// specified in `docs/internals/base-surfaces.md`; `NoteInkCodec` converts
// between it and a `PKDrawing`.

/// The most a `base-ink` document may hold. A document comes from the
/// server or another device, so everything in it is counted before it is
/// kept, and its size is what bounds the memory reading it takes. A page
/// with more ink than this is stored without a document (`blobData`); it
/// then has only its PencilKit data.
public enum NoteInkLimits {
    public static let maximumDocumentBytes = 16 << 20
    public static let maximumStrokes = 20_000
    public static let maximumPointsPerStroke = 100_000
    /// Control points of all strokes together.
    public static let maximumPoints = 1_000_000
    public static let maximumRangesPerStroke = 1_024
    public static let maximumInkNameBytes = 64
}

public enum NoteInkError: Error, LocalizedError, Equatable {
    case tooLarge(bytes: Int)
    /// Not a `base-ink` document, or one of a version this build cannot read.
    case unsupported(format: String, version: Int)
    case malformed(String)

    public var errorDescription: String? {
        switch self {
        case .tooLarge(let bytes):
            return "The page's ink is \(bytes >> 20) MB; the limit is \(NoteInkLimits.maximumDocumentBytes >> 20) MB."
        case .unsupported(let format, let version):
            return "The page's ink is stored as “\(format.prefix(32))” version \(version), which this app cannot read."
        case .malformed(let detail):
            return "The page's ink could not be read (\(detail.prefix(200)))."
        }
    }
}

/// The strokes of one page, bottom first, in page points with the origin at
/// the page's top-left corner.
public struct NoteInkDocument: Codable, Equatable, Sendable {
    public static let format = "base-ink"
    public static let version = 1

    /// A control point of the stroke's uniform cubic B-spline, which is what
    /// a `PKStrokePoint` of a `PKStrokePath` is.
    public struct Point: Equatable, Sendable {
        public var x: Double
        public var y: Double
        /// Seconds since the stroke began.
        public var timeOffset: Double
        /// PencilKit's point size, not the width of the line on the page.
        public var width: Double
        public var height: Double
        public var opacity: Double
        public var force: Double
        public var azimuth: Double
        public var altitude: Double

        public init(
            x: Double, y: Double, timeOffset: Double = 0, width: Double, height: Double,
            opacity: Double = 1, force: Double = 1, azimuth: Double = 0, altitude: Double = .pi / 2
        ) {
            self.x = x
            self.y = y
            self.timeOffset = timeOffset
            self.width = width
            self.height = height
            self.opacity = opacity
            self.force = force
            self.azimuth = azimuth
            self.altitude = altitude
        }

        /// Numbers per point in the document's `points` array.
        static let numberCount = 9
    }

    /// sRGB components, each 0 to 1.
    public struct Color: Equatable, Sendable {
        public var red: Double
        public var green: Double
        public var blue: Double
        public var alpha: Double

        public init(red: Double, green: Double, blue: Double, alpha: Double = 1) {
            self.red = red
            self.green = green
            self.blue = blue
            self.alpha = alpha
        }
    }

    /// An affine transform applied to the stroke's path: `[a, b, c, d, tx, ty]`.
    public struct Transform: Equatable, Sendable {
        public var a: Double
        public var b: Double
        public var c: Double
        public var d: Double
        public var tx: Double
        public var ty: Double

        public init(a: Double, b: Double, c: Double, d: Double, tx: Double, ty: Double) {
            self.a = a
            self.b = b
            self.c = c
            self.d = d
            self.tx = tx
            self.ty = ty
        }

        public static let identity = Transform(a: 1, b: 0, c: 0, d: 1, tx: 0, ty: 0)
    }

    /// A visible stretch of a stroke, in control-point units: 0 is the first
    /// control point, `count - 1` the last.
    public struct Span: Equatable, Sendable {
        public var from: Double
        public var to: Double

        public init(from: Double, to: Double) {
            self.from = from
            self.to = to
        }
    }

    public struct Stroke: Codable, Equatable, Identifiable, Sendable {
        /// Lowercase UUID, stable while the stroke exists.
        public var id: String
        /// A `PKInkingTool.InkType` name. One this build does not know draws as `pen`.
        public var ink: String
        public var color: Color
        /// Milliseconds since 1970.
        public var created: Int64
        public var points: [Point]
        /// Nil is the identity.
        public var transform: Transform?
        /// `PKStroke.randomSeed`: fixes the grain of textured inks.
        public var seed: UInt32?
        /// What is left after part of the stroke was erased. Nil is all of it.
        public var ranges: [Span]?

        public init(
            id: String,
            ink: String,
            color: Color,
            created: Int64,
            points: [Point],
            transform: Transform? = nil,
            seed: UInt32? = nil,
            ranges: [Span]? = nil
        ) {
            self.id = id
            self.ink = ink
            self.color = color
            self.created = created
            self.points = points
            self.transform = transform
            self.seed = seed
            self.ranges = ranges
        }

        enum CodingKeys: String, CodingKey {
            case id, ink, color, created, points, transform, seed, ranges
        }

        public init(from decoder: Decoder) throws {
            let c = try decoder.container(keyedBy: CodingKeys.self)
            id = try c.decode(String.self, forKey: .id)
            guard NoteID.isValid(id) else { throw NoteInkDocument.corrupted(c, "a stroke id is not a lowercase UUID") }
            ink = try c.decode(String.self, forKey: .ink)
            guard ink.utf8.count <= NoteInkLimits.maximumInkNameBytes else {
                throw NoteInkDocument.corrupted(c, "an ink name is too long")
            }
            var rgba = try c.nestedUnkeyedContainer(forKey: .color)
            color = Color(
                red: try NoteInkDocument.number(&rgba), green: try NoteInkDocument.number(&rgba),
                blue: try NoteInkDocument.number(&rgba), alpha: try NoteInkDocument.number(&rgba)
            )
            guard rgba.isAtEnd else { throw NoteInkDocument.corrupted(c, "a color is not four numbers") }
            let stamp = try c.decode(Double.self, forKey: .created)
            // The range of an ECMAScript date; it also keeps the conversion from trapping.
            guard stamp.isFinite, abs(stamp) <= 8.64e15 else { throw NoteInkDocument.corrupted(c, "a creation time is out of range") }
            created = Int64(stamp.rounded())

            var list = try c.nestedUnkeyedContainer(forKey: .points)
            if let count = list.count {
                guard count % Point.numberCount == 0 else {
                    throw NoteInkDocument.corrupted(c, "a stroke's points are not nine numbers each")
                }
                guard count / Point.numberCount <= NoteInkLimits.maximumPointsPerStroke else {
                    throw NoteInkDocument.corrupted(c, "a stroke has too many points")
                }
            }
            var points: [Point] = []
            points.reserveCapacity(min((list.count ?? 0) / Point.numberCount, NoteInkLimits.maximumPointsPerStroke))
            while !list.isAtEnd {
                guard points.count < NoteInkLimits.maximumPointsPerStroke else {
                    throw NoteInkDocument.corrupted(c, "a stroke has too many points")
                }
                points.append(Point(
                    x: try NoteInkDocument.number(&list), y: try NoteInkDocument.number(&list),
                    timeOffset: try NoteInkDocument.number(&list),
                    width: try NoteInkDocument.number(&list), height: try NoteInkDocument.number(&list),
                    opacity: try NoteInkDocument.number(&list), force: try NoteInkDocument.number(&list),
                    azimuth: try NoteInkDocument.number(&list), altitude: try NoteInkDocument.number(&list)
                ))
            }
            self.points = points

            if c.contains(.transform), try !c.decodeNil(forKey: .transform) {
                var m = try c.nestedUnkeyedContainer(forKey: .transform)
                transform = Transform(
                    a: try NoteInkDocument.number(&m), b: try NoteInkDocument.number(&m),
                    c: try NoteInkDocument.number(&m), d: try NoteInkDocument.number(&m),
                    tx: try NoteInkDocument.number(&m), ty: try NoteInkDocument.number(&m)
                )
                guard m.isAtEnd else { throw NoteInkDocument.corrupted(c, "a transform is not six numbers") }
            } else {
                transform = nil
            }
            seed = try c.decodeIfPresent(UInt32.self, forKey: .seed)
            if c.contains(.ranges), try !c.decodeNil(forKey: .ranges) {
                var spans = try c.nestedUnkeyedContainer(forKey: .ranges)
                var ranges: [Span] = []
                while !spans.isAtEnd {
                    guard ranges.count < NoteInkLimits.maximumRangesPerStroke else {
                        throw NoteInkDocument.corrupted(c, "a stroke has too many ranges")
                    }
                    var pair = try spans.nestedUnkeyedContainer()
                    let from = try NoteInkDocument.number(&pair)
                    let to = try NoteInkDocument.number(&pair)
                    guard pair.isAtEnd else { throw NoteInkDocument.corrupted(c, "a range is not two numbers") }
                    ranges.append(Span(from: from, to: to))
                }
                self.ranges = ranges
            } else {
                ranges = nil
            }
        }

        public func encode(to encoder: Encoder) throws {
            var c = encoder.container(keyedBy: CodingKeys.self)
            try c.encode(id, forKey: .id)
            try c.encode(ink, forKey: .ink)
            try c.encode(NoteInkJSON.numbers(of: color), forKey: .color)
            try c.encode(created, forKey: .created)
            var flat: [Double] = []
            flat.reserveCapacity(points.count * Point.numberCount)
            for point in points { NoteInkJSON.append(point, to: &flat) }
            try c.encode(flat, forKey: .points)
            if let transform { try c.encode(NoteInkJSON.numbers(of: transform), forKey: .transform) }
            try c.encodeIfPresent(seed, forKey: .seed)
            if let ranges {
                try c.encode(ranges.map { [NoteInkJSON.rounded($0.from, .value), NoteInkJSON.rounded($0.to, .value)] }, forKey: .ranges)
            }
        }
    }

    public var strokes: [Stroke]

    public init(strokes: [Stroke] = []) {
        self.strokes = strokes
    }

    /// Reads a document from its blob. Throws for anything that is not a
    /// `base-ink` version 1 document within `NoteInkLimits`; never traps.
    public init(data: Data) throws {
        guard data.count <= NoteInkLimits.maximumDocumentBytes else {
            throw NoteInkError.tooLarge(bytes: data.count)
        }
        do {
            self = try JSONDecoder().decode(NoteInkDocument.self, from: data)
        } catch let error as NoteInkError {
            throw error
        } catch DecodingError.dataCorrupted(let context) {
            throw NoteInkError.malformed(context.debugDescription)
        } catch {
            throw NoteInkError.malformed("it is not the JSON of an ink document")
        }
    }

    /// The document's blob: compact UTF-8 JSON with the keys in the order of
    /// the specification and every number rounded as it says (coordinates
    /// to two decimals, the rest to four), so the same strokes always give
    /// the same bytes and the same digest.
    public func data() -> Data {
        NoteInkJSON.data(of: self)
    }

    /// `data()` for storing as a page's ink, or nil when the document is
    /// beyond `NoteInkLimits`: no reader would accept it.
    public func blobData() -> Data? {
        guard strokes.count <= NoteInkLimits.maximumStrokes else { return nil }
        var points = 0
        for stroke in strokes {
            guard stroke.points.count <= NoteInkLimits.maximumPointsPerStroke,
                  (stroke.ranges?.count ?? 0) <= NoteInkLimits.maximumRangesPerStroke else { return nil }
            points += stroke.points.count
        }
        guard points <= NoteInkLimits.maximumPoints else { return nil }
        let data = data()
        return data.count <= NoteInkLimits.maximumDocumentBytes ? data : nil
    }

    enum CodingKeys: String, CodingKey {
        case format, version, strokes
    }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        let format = try c.decode(String.self, forKey: .format)
        let version = try c.decode(Int.self, forKey: .version)
        guard format == Self.format, version == Self.version else {
            throw NoteInkError.unsupported(format: format, version: version)
        }
        var list = try c.nestedUnkeyedContainer(forKey: .strokes)
        if let count = list.count, count > NoteInkLimits.maximumStrokes {
            throw Self.corrupted(c, "it has too many strokes")
        }
        var strokes: [Stroke] = []
        strokes.reserveCapacity(min(list.count ?? 0, NoteInkLimits.maximumStrokes))
        var points = 0
        while !list.isAtEnd {
            guard strokes.count < NoteInkLimits.maximumStrokes else { throw Self.corrupted(c, "it has too many strokes") }
            let stroke = try list.decode(Stroke.self)
            points += stroke.points.count
            guard points <= NoteInkLimits.maximumPoints else { throw Self.corrupted(c, "it has too many points") }
            strokes.append(stroke)
        }
        self.strokes = strokes
    }

    public func encode(to encoder: Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(Self.format, forKey: .format)
        try c.encode(Self.version, forKey: .version)
        try c.encode(strokes, forKey: .strokes)
    }

    // MARK: Reading numbers

    fileprivate static func corrupted<K: CodingKey>(_ container: KeyedDecodingContainer<K>, _ detail: String) -> DecodingError {
        .dataCorrupted(DecodingError.Context(codingPath: container.codingPath, debugDescription: detail))
    }

    /// The next number of a list, refused unless finite.
    fileprivate static func number(_ list: inout UnkeyedDecodingContainer) throws -> Double {
        let value = try list.decode(Double.self)
        guard value.isFinite else {
            throw DecodingError.dataCorrupted(DecodingError.Context(
                codingPath: list.codingPath, debugDescription: "a number is not finite"))
        }
        return value
    }
}

/// Writes `base-ink` JSON. `JSONEncoder` cannot: it has no key order but
/// the alphabet, and no say over how a number is printed.
enum NoteInkJSON {
    enum Precision {
        /// A coordinate in page points: two decimals.
        case coordinate
        /// Everything else: four decimals.
        case value

        var scale: Double { self == .coordinate ? 100 : 10_000 }
        var digits: Int { self == .coordinate ? 2 : 4 }
    }

    /// Larger magnitudes are written as this; scaled, it still fits `Int64`.
    private static let limit = 1e12

    private static func scaled(_ value: Double, _ precision: Precision) -> Int64 {
        guard value.isFinite else { return 0 }
        return Int64((min(max(value, -limit), limit) * precision.scale).rounded())
    }

    /// `value` as the document holds it.
    static func rounded(_ value: Double, _ precision: Precision) -> Double {
        Double(scaled(value, precision)) / precision.scale
    }

    static func rounded(_ point: NoteInkDocument.Point) -> NoteInkDocument.Point {
        NoteInkDocument.Point(
            x: rounded(point.x, .coordinate), y: rounded(point.y, .coordinate),
            timeOffset: rounded(point.timeOffset, .value),
            width: rounded(point.width, .value), height: rounded(point.height, .value),
            opacity: rounded(point.opacity, .value), force: rounded(point.force, .value),
            azimuth: rounded(point.azimuth, .value), altitude: rounded(point.altitude, .value)
        )
    }

    static func append(_ point: NoteInkDocument.Point, to numbers: inout [Double]) {
        let p = rounded(point)
        numbers.append(contentsOf: [p.x, p.y, p.timeOffset, p.width, p.height, p.opacity, p.force, p.azimuth, p.altitude])
    }

    static func numbers(of color: NoteInkDocument.Color) -> [Double] {
        [color.red, color.green, color.blue, color.alpha].map { rounded($0, .value) }
    }

    static func numbers(of transform: NoteInkDocument.Transform) -> [Double] {
        [
            rounded(transform.a, .value), rounded(transform.b, .value),
            rounded(transform.c, .value), rounded(transform.d, .value),
            rounded(transform.tx, .coordinate), rounded(transform.ty, .coordinate),
        ]
    }

    static func data(of document: NoteInkDocument) -> Data {
        var out: [UInt8] = []
        let points = document.strokes.reduce(0) { $0 + $1.points.count }
        out.reserveCapacity(64 + document.strokes.count * 128 + points * 48)
        text("{\"format\":", &out)
        string(NoteInkDocument.format, &out)
        text(",\"version\":", &out)
        integer(Int64(NoteInkDocument.version), &out)
        text(",\"strokes\":[", &out)
        for (index, stroke) in document.strokes.enumerated() {
            if index > 0 { out.append(0x2C) }
            write(stroke, &out)
        }
        text("]}", &out)
        return Data(out)
    }

    private static func write(_ stroke: NoteInkDocument.Stroke, _ out: inout [UInt8]) {
        text("{\"id\":", &out)
        string(stroke.id, &out)
        text(",\"ink\":", &out)
        string(stroke.ink, &out)
        text(",\"color\":[", &out)
        let color = stroke.color
        for (index, component) in [color.red, color.green, color.blue, color.alpha].enumerated() {
            if index > 0 { out.append(0x2C) }
            number(component, .value, &out)
        }
        text("],\"created\":", &out)
        integer(stroke.created, &out)
        text(",\"points\":[", &out)
        for (index, point) in stroke.points.enumerated() {
            if index > 0 { out.append(0x2C) }
            number(point.x, .coordinate, &out)
            out.append(0x2C)
            number(point.y, .coordinate, &out)
            out.append(0x2C)
            number(point.timeOffset, .value, &out)
            out.append(0x2C)
            number(point.width, .value, &out)
            out.append(0x2C)
            number(point.height, .value, &out)
            out.append(0x2C)
            number(point.opacity, .value, &out)
            out.append(0x2C)
            number(point.force, .value, &out)
            out.append(0x2C)
            number(point.azimuth, .value, &out)
            out.append(0x2C)
            number(point.altitude, .value, &out)
        }
        out.append(0x5D)
        if let t = stroke.transform {
            text(",\"transform\":[", &out)
            for (index, value) in [t.a, t.b, t.c, t.d].enumerated() {
                if index > 0 { out.append(0x2C) }
                number(value, .value, &out)
            }
            out.append(0x2C)
            number(t.tx, .coordinate, &out)
            out.append(0x2C)
            number(t.ty, .coordinate, &out)
            out.append(0x5D)
        }
        if let seed = stroke.seed {
            text(",\"seed\":", &out)
            integer(Int64(seed), &out)
        }
        if let ranges = stroke.ranges {
            text(",\"ranges\":[", &out)
            for (index, span) in ranges.enumerated() {
                if index > 0 { out.append(0x2C) }
                out.append(0x5B)
                number(span.from, .value, &out)
                out.append(0x2C)
                number(span.to, .value, &out)
                out.append(0x5D)
            }
            out.append(0x5D)
        }
        out.append(0x7D)
    }

    private static func text(_ literal: StaticString, _ out: inout [UInt8]) {
        literal.withUTF8Buffer { out.append(contentsOf: $0) }
    }

    private static func integer(_ value: Int64, _ out: inout [UInt8]) {
        out.append(contentsOf: String(value).utf8)
    }

    /// The shortest decimal of `value` at `precision`: no exponent, no
    /// trailing zeros, no "-0".
    private static func number(_ value: Double, _ precision: Precision, _ out: inout [UInt8]) {
        let scaled = scaled(value, precision)
        let scale = Int64(precision.scale)
        let magnitude = scaled.magnitude
        if scaled < 0 { out.append(0x2D) }
        // Digit by digit: this runs for every number of every point.
        let whole = magnitude / UInt64(scale)
        var divisor: UInt64 = 1
        while whole / divisor >= 10 { divisor *= 10 }
        while divisor > 0 {
            out.append(0x30 + UInt8(whole / divisor % 10))
            divisor /= 10
        }
        var fraction = magnitude % UInt64(scale)
        guard fraction != 0 else { return }
        out.append(0x2E)
        var place = UInt64(scale) / 10
        while fraction != 0, place != 0 {
            out.append(0x30 + UInt8(fraction / place))
            fraction %= place
            place /= 10
        }
    }

    private static func string(_ value: String, _ out: inout [UInt8]) {
        func hex(_ nibble: UInt8) -> UInt8 { nibble < 10 ? 0x30 + nibble : 0x57 + nibble }
        out.append(0x22)
        for byte in value.utf8 {
            switch byte {
            case 0x22: out.append(contentsOf: [0x5C, 0x22])
            case 0x5C: out.append(contentsOf: [0x5C, 0x5C])
            case 0x00..<0x20:
                out.append(contentsOf: [0x5C, 0x75, 0x30, 0x30, hex(byte >> 4), hex(byte & 0x0F)])
            default: out.append(byte)
            }
        }
        out.append(0x22)
    }
}
