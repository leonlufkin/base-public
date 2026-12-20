import CoreGraphics
import Foundation

/// The paths of Notability's shapes: lines and polygons exactly, ellipses as
/// a Bézier chain for `fit(chain:)`.
extension NotabilityCurveFitter {
    /// A polyline, exactly: straight between its vertices and sharp at each.
    static func polyline(_ vertices: [CGPoint], closed: Bool) -> NotabilityPath {
        var corners: [CGPoint] = []
        var sources: [Double] = []
        for (index, vertex) in vertices.enumerated() where corners.last != vertex {
            corners.append(vertex)
            sources.append(Double(index))
        }
        if closed, let first = corners.first, corners.count > 2, corners.last != first {
            corners.append(first)
            sources.append(Double(vertices.count))
        }
        var path = NotabilityPath(controls: [], positions: [], anchorParameters: [], error: 0)
        for (index, (corner, source)) in zip(corners, sources).enumerated() {
            // Three coincident control points make the spline pass through
            // the vertex; its ends pass through their control point anyway.
            let copies = index == 0 || index == corners.count - 1 ? 1 : 3
            path.anchorParameters.append(Double(path.controls.count + copies / 2))
            path.controls.append(contentsOf: Array(repeating: corner, count: copies))
            path.positions.append(contentsOf: Array(repeating: source, count: copies))
        }
        return path
    }

    /// The ellipse inscribed in the rectangle with these corners, in order
    /// around it, as a chain of eight Bézier arcs (each within 4·10⁻⁶ of
    /// the radius of the true curve).
    static func ellipse(corners: [CGPoint]) -> [CGPoint] {
        guard corners.count == 4 else { return [] }
        let c = corners.map { Vector(Double($0.x), Double($0.y)) }
        let centre = (c[0] + c[2]) / 2
        let u = (c[1] - c[0]) / 2, v = (c[3] - c[0]) / 2
        let arcs = 8
        let step = 2 * Double.pi / Double(arcs)
        let handle = 4.0 / 3.0 * tan(step / 4)
        func at(_ angle: Double) -> Vector { centre + u * cos(angle) + v * sin(angle) }
        func tangent(_ angle: Double) -> Vector { v * cos(angle) - u * sin(angle) }
        var chain = [at(0)]
        for arc in 0..<arcs {
            let from = Double(arc) * step, to = Double(arc + 1) * step
            let end = arc == arcs - 1 ? at(0) : at(to)
            chain.append(at(from) + tangent(from) * handle)
            chain.append(end - tangent(to) * handle)
            chain.append(end)
        }
        return chain.map { CGPoint(x: $0.x, y: $0.y) }
    }
}
