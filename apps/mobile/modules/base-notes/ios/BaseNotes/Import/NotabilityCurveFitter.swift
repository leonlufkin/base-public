import CoreGraphics
import Foundation

/// The geometry of one PencilKit stroke path fitted to a Notability curve.
struct NotabilityPath {
    /// Control points of the path, in the source's coordinates.
    var controls: [CGPoint]
    /// Where each control point belongs along the source: segment index
    /// plus the Bézier parameter within it. Per-anchor values (width, force)
    /// are interpolated at this position.
    var positions: [Double]
    /// Parameter of the fitted path at which it passes exactly through each
    /// anchor of the source.
    var anchorParameters: [Double]
    /// Largest distance found between the source and the fitted path.
    var error: Double
}

/// Turns Notability's curves into the control points PencilKit draws.
///
/// Notability stores a stroke as a chain of cubic Béziers. `PKStrokePath` is
/// a uniform cubic B-spline: with control points P₀ … Pₙ it passes through
/// (Pᵢ₋₁ + 4Pᵢ + Pᵢ₊₁) / 6 at parameter i, and through P₀ and Pₙ themselves
/// at its ends (it continues the control polygon by reflection). Such a
/// spline has continuous curvature, a Bézier chain need not, so there is no
/// exact conversion. The fit is made as follows:
///
/// 1. Points are sampled along each Bézier at equal arc length and the
///    spline that passes through all of them is solved for (a tridiagonal
///    system). Every anchor of the chain is a sample, so the path passes
///    through every anchor.
/// 2. Where the chain turns sharply at an anchor the spline is cut: the
///    anchor is written as three coincident control points, which makes the
///    path pass through it and leave in a new direction.
/// 3. The fitted path is compared with the source piece by piece (each
///    piece runs between the same two samples on both curves) and segments
///    that deviate by more than `tolerance` are sampled twice as densely,
///    until none does.
enum NotabilityCurveFitter {
    /// Largest distance, in points, accepted between a curve and its fit.
    static let tolerance = 0.05
    /// Sample spacing tried first, in points.
    private static let firstSpacing = 3.0
    /// Samples are never closer than this.
    private static let minimumSpacing = 0.01
    /// Neighbouring segments are sampled at spacings within this ratio, so a
    /// densely sampled turn does not make the spline overshoot beside it.
    private static let grading = 2.5
    /// A turn sharper than this at an anchor is a corner (cosine of 20°).
    private static let cornerCosine = 0.9397
    private static let maximumRounds = 12
    private static let maximumStepsPerSegment = 4096
    private static let maximumControls = 60_000
    /// Points compared on each piece.
    private static let probes = 5
    /// Coordinates beyond this are not fitted: their lengths overflow.
    private static let coordinateLimit = 1e9

    typealias Vector = SIMD2<Double>

    // MARK: Entry points

    /// Fits a chain of cubic Béziers: 3k + 1 points for k segments. One
    /// point is a dot. Points beyond the last whole segment are ignored, and
    /// a chain with a point that is not a sensible number has no path.
    static func fit(chain points: [CGPoint]) -> NotabilityPath {
        let vectors = points.map { Vector(Double($0.x), Double($0.y)) }
        guard let first = vectors.first,
              vectors.allSatisfy({ abs($0.x) <= coordinateLimit && abs($0.y) <= coordinateLimit }) else {
            return NotabilityPath(controls: [], positions: [], anchorParameters: [], error: 0)
        }
        let segmentCount = (vectors.count - 1) / 3
        var segments: [Segment] = []
        for index in 0..<segmentCount {
            let segment = Segment(
                source: index,
                p0: vectors[3 * index], p1: vectors[3 * index + 1],
                p2: vectors[3 * index + 2], p3: vectors[3 * index + 3]
            )
            // A segment of no length draws nothing and has no direction.
            if segment.length > 1e-6 { segments.append(segment) }
        }
        guard !segments.isEmpty else {
            return NotabilityPath(
                controls: [CGPoint(x: first.x, y: first.y)],
                positions: [0],
                anchorParameters: Array(repeating: 0, count: segmentCount + 1),
                error: 0
            )
        }
        for index in segments.indices.dropFirst() {
            let incoming = segments[index - 1].endDirection, outgoing = segments[index].startDirection
            segments[index].cornerBefore = (incoming * outgoing).sum() < cornerCosine
        }
        let total = segments.reduce(0) { $0 + $1.length }
        let spacing = max(firstSpacing, total / Double(maximumControls / 2))
        for index in segments.indices {
            segments[index].steps = min(max(1, Int((segments[index].length / spacing).rounded(.up))), maximumStepsPerSegment)
        }
        grade(&segments)

        var built = build(segments)
        for _ in 0..<maximumRounds {
            let errors = measure(built, segments)
            built.error = errors.max() ?? 0
            if built.error <= tolerance { break }
            var refined = false
            for index in segments.indices where errors[index] > tolerance && segments[index].canRefine {
                segments[index].steps *= 2
                refined = true
            }
            grade(&segments)
            guard refined, segments.reduce(0, { $0 + $1.steps }) <= maximumControls else { break }
            built = build(segments)
            built.error = .infinity
        }
        if built.error == .infinity { built.error = measure(built, segments).max() ?? 0 }

        // An anchor between two segments of no length sits where the kept
        // segment after them starts.
        var anchorParameters: [Double] = []
        anchorParameters.reserveCapacity(segmentCount + 1)
        var kept = 0
        for index in 0...segmentCount {
            while kept < segments.count, segments[kept].source < index { kept += 1 }
            anchorParameters.append(kept < built.anchors.count ? built.anchors[kept] : built.anchors.last ?? 0)
        }
        return NotabilityPath(
            controls: built.controls.map { CGPoint(x: $0.x, y: $0.y) },
            positions: built.positions,
            anchorParameters: anchorParameters,
            error: built.error
        )
    }

    /// The point of the spline with these control points at `parameter`,
    /// 0 … count - 1, computed the way PencilKit does.
    static func location(in controls: [CGPoint], at parameter: Double) -> CGPoint? {
        guard let first = controls.first, parameter.isFinite else { return nil }
        guard controls.count > 1 else { return first }
        let interval = min(Int(min(max(parameter, 0), Double(controls.count - 1))), controls.count - 2)
        // The four control points around the interval; fewer at an end,
        // where the spline reflects the ones it has.
        let window = max(0, interval - 1)...min(controls.count - 1, interval + 2)
        let vectors = controls[window].map { Vector(Double($0.x), Double($0.y)) }
        let point = bezier(interval: interval - window.lowerBound, of: vectors)
            .point(min(max(parameter, 0), Double(controls.count - 1)) - Double(interval))
        return CGPoint(x: point.x, y: point.y)
    }

    // MARK: Sampling

    private struct Cubic {
        var p0: Vector, p1: Vector, p2: Vector, p3: Vector

        func point(_ t: Double) -> Vector {
            let s = 1 - t
            return p0 * (s * s * s) + p1 * (3 * s * s * t) + p2 * (3 * s * t * t) + p3 * (t * t * t)
        }
    }

    private struct Segment {
        /// Index of the segment in the chain it came from.
        let source: Int
        let curve: Cubic
        /// Arc length from the start to parameter i / (count - 1).
        private let lengths: [Double]
        let length: Double
        let startDirection: Vector
        let endDirection: Vector
        /// Number of equal lengths the segment is sampled in.
        var steps = 1
        /// The chain turns sharply where this segment starts.
        var cornerBefore = false

        init(source: Int, p0: Vector, p1: Vector, p2: Vector, p3: Vector) {
            self.source = source
            curve = Cubic(p0: p0, p1: p1, p2: p2, p3: p3)
            let chords = 16
            var lengths = [0.0]
            var previous = p0
            for index in 1...chords {
                let point = curve.point(Double(index) / Double(chords))
                lengths.append((lengths.last ?? 0) + Self.distance(previous, point))
                previous = point
            }
            self.lengths = lengths
            length = lengths.last ?? 0
            // A control point on top of its end point gives no direction;
            // the next one along does.
            startDirection = Self.direction(from: p0, toFirstOf: [p1, p2, p3])
            endDirection = Self.direction(from: p3, toFirstOf: [p2, p1, p0]) * -1
        }

        var canRefine: Bool {
            steps < maximumStepsPerSegment && length / Double(steps) > 2 * minimumSpacing
        }

        var spacing: Double { length / Double(steps) }

        /// Bézier parameter at `fraction` of the segment's length.
        func parameter(atFraction fraction: Double) -> Double {
            let target = fraction * length
            let chords = lengths.count - 1
            var index = 0
            while index < chords - 1, lengths[index + 1] < target { index += 1 }
            let span = lengths[index + 1] - lengths[index]
            let within = span > 1e-12 ? (target - lengths[index]) / span : 0
            return min(max((Double(index) + within) / Double(chords), 0), 1)
        }

        private static func distance(_ a: Vector, _ b: Vector) -> Double {
            let d = a - b
            return (d * d).sum().squareRoot()
        }

        private static func direction(from origin: Vector, toFirstOf points: [Vector]) -> Vector {
            for point in points {
                let d = point - origin
                let length = (d * d).sum().squareRoot()
                if length > 1e-9 { return d / length }
            }
            return Vector(0, 0)
        }
    }

    /// Makes neighbouring segments of one smooth run differ in sample
    /// spacing by no more than `grading`.
    private static func grade(_ segments: inout [Segment]) {
        func limit(_ index: Int, by neighbour: Int) {
            let allowed = grading * segments[neighbour].spacing
            guard segments[index].spacing > allowed, allowed > 0 else { return }
            let steps = (segments[index].length / allowed).rounded(.up)
            segments[index].steps = Int(min(steps, Double(maximumStepsPerSegment)))
        }
        guard segments.count > 1 else { return }
        for index in 1..<segments.count where !segments[index].cornerBefore { limit(index, by: index - 1) }
        for index in (0..<(segments.count - 1)).reversed() where !segments[index + 1].cornerBefore {
            limit(index, by: index + 1)
        }
    }

    // MARK: Fitting

    /// The part of one source segment between two consecutive samples, and
    /// the intervals of the fitted spline that stand for it.
    private struct Piece {
        var segment: Int
        var from: Double, to: Double
        var firstInterval: Int, endInterval: Int
    }

    private struct Built {
        var controls: [Vector] = []
        var positions: [Double] = []
        var pieces: [Piece] = []
        /// Spline parameter where each segment starts, then where the last
        /// one ends.
        var anchors: [Double] = []
        var error = Double.infinity
    }

    private static func build(_ segments: [Segment]) -> Built {
        var built = Built()
        var start = 0
        while start < segments.count {
            var end = start + 1
            while end < segments.count, !segments[end].cornerBefore { end += 1 }
            var samples: [Vector] = []
            var positions: [Double] = []
            var pieces: [Piece] = []
            var segmentStarts: [Int] = []
            for index in start..<end {
                let segment = segments[index]
                segmentStarts.append(samples.count)
                var from = 0.0
                for step in 0..<segment.steps {
                    let to = step == segment.steps - 1
                        ? 1 : segment.parameter(atFraction: Double(step + 1) / Double(segment.steps))
                    samples.append(segment.curve.point(from))
                    positions.append(Double(segment.source) + from)
                    pieces.append(Piece(segment: index, from: from, to: to, firstInterval: 0, endInterval: 0))
                    from = to
                }
            }
            let last = segments[end - 1]
            samples.append(last.curve.p3)
            positions.append(Double(last.source) + 1)

            let run = interpolate(samples)
            if !built.controls.isEmpty, let corner = run.first, let position = positions.first {
                // The previous run ended on this corner; with one more copy
                // the corner is a triple control point. The two short
                // intervals around its middle copy belong to the pieces on
                // either side.
                built.controls.append(corner)
                built.positions.append(position)
                if let previous = built.pieces.indices.last { built.pieces[previous].endInterval += 1 }
            }
            let base = built.controls.count
            for offset in pieces.indices {
                pieces[offset].firstInterval = base + offset - (offset == 0 && base > 0 ? 1 : 0)
                pieces[offset].endInterval = base + offset + 1
            }
            for offset in segmentStarts {
                built.anchors.append(Double(base + offset - (offset == 0 && base > 0 ? 1 : 0)))
            }
            built.controls.append(contentsOf: run)
            built.positions.append(contentsOf: positions)
            built.pieces.append(contentsOf: pieces)
            start = end
        }
        built.anchors.append(Double(built.controls.count - 1))
        return built
    }

    /// Control points of the spline through `samples` that ends on the
    /// first and the last of them: P₀ = S₀, Pₙ = Sₙ and
    /// Pᵢ₋₁ + 4Pᵢ + Pᵢ₊₁ = 6Sᵢ between, solved by elimination.
    private static func interpolate(_ samples: [Vector]) -> [Vector] {
        let last = samples.count - 1
        guard last >= 2 else { return samples }
        let unknowns = last - 1
        var upper = [Double](repeating: 0, count: unknowns)
        var value = [Vector](repeating: Vector(0, 0), count: unknowns)
        for row in 0..<unknowns {
            var right = samples[row + 1] * 6
            if row == 0 { right -= samples[0] }
            if row == unknowns - 1 { right -= samples[last] }
            let pivot = row == 0 ? 4 : 4 - upper[row - 1]
            upper[row] = 1 / pivot
            value[row] = (row == 0 ? right : right - value[row - 1]) / pivot
        }
        var controls = samples
        for row in (0..<unknowns).reversed() {
            let below = row == unknowns - 1 ? Vector(0, 0) : controls[row + 2] * upper[row]
            controls[row + 1] = value[row] - below
        }
        return controls
    }

    /// The Bézier form of the spline between control points `interval` and
    /// `interval + 1`.
    private static func bezier(interval: Int, of controls: [Vector]) -> Cubic {
        let count = controls.count
        func control(_ index: Int) -> Vector {
            if index < 0 { return controls[0] * 2 - controls[min(1, count - 1)] }
            if index >= count { return controls[count - 1] * 2 - controls[max(count - 2, 0)] }
            return controls[index]
        }
        let before = control(interval - 1), a = control(interval), b = control(interval + 1)
        let after = control(interval + 2)
        return Cubic(
            p0: (before + a * 4 + b) / 6, p1: (a * 2 + b) / 3,
            p2: (a + b * 2) / 3, p3: (a + b * 4 + after) / 6
        )
    }

    /// Largest distance between each segment and the spline pieces that
    /// stand for it, both ways.
    private static func measure(_ built: Built, _ segments: [Segment]) -> [Double] {
        var errors = [Double](repeating: 0, count: segments.count)
        var source: [Vector] = []
        var fitted: [Vector] = []
        for piece in built.pieces where segments.indices.contains(piece.segment) {
            source.removeAll(keepingCapacity: true)
            fitted.removeAll(keepingCapacity: true)
            let curve = segments[piece.segment].curve
            for probe in 0...probes {
                source.append(curve.point(piece.from + (piece.to - piece.from) * Double(probe) / Double(probes)))
            }
            for interval in piece.firstInterval..<piece.endInterval {
                let cubic = bezier(interval: interval, of: built.controls)
                for probe in (interval == piece.firstInterval ? 0 : 1)...probes {
                    fitted.append(cubic.point(Double(probe) / Double(probes)))
                }
            }
            let error = max(distance(from: source, to: fitted), distance(from: fitted, to: source))
            errors[piece.segment] = max(errors[piece.segment], error)
        }
        return errors
    }

    /// Largest distance from a point of `points` to the polyline `line`.
    private static func distance(from points: [Vector], to line: [Vector]) -> Double {
        var worst = 0.0
        for point in points {
            var nearest = Double.infinity
            for index in line.indices.dropLast() {
                let a = line[index], ab = line[index + 1] - a
                let lengthSquared = (ab * ab).sum()
                let along = lengthSquared > 1e-18 ? min(max(((point - a) * ab).sum() / lengthSquared, 0), 1) : 0
                let offset = point - (a + ab * along)
                nearest = min(nearest, (offset * offset).sum())
            }
            if nearest.isFinite { worst = max(worst, nearest) }
        }
        return worst.squareRoot()
    }
}
