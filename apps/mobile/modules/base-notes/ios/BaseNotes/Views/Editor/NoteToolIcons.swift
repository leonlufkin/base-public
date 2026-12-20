#if os(iOS)
import CoreText
import SwiftUI
import UIKit

/// The toolbox's own icons, drawn here as vector shapes: outlined, the
/// writing tools tilted with the tip at the lower left and the tip filled
/// with the colour the tool draws in. The active tool is filled and dark.
struct NoteToolIcon: View {
    enum Kind {
        case pen, pencil, highlighter, eraser, text, select, pages
    }

    let kind: Kind
    var active = false
    /// The colour on the tip of a writing tool.
    var tip: Color?
    var side: CGFloat = 28

    /// Every shape is laid out in a square of this many units.
    private static let unit: CGFloat = 28
    private static let line: CGFloat = 1.5

    var body: some View {
        Canvas { context, size in
            let scale = min(size.width, size.height) / Self.unit
            context.scaleBy(x: scale, y: scale)
            switch kind {
            case .pen: tilted(&context, drawPen)
            case .pencil: tilted(&context, drawPencil)
            case .highlighter: tilted(&context, drawHighlighter)
            case .eraser: tilted(&context, drawEraser)
            case .text: drawText(&context)
            case .select: drawSelect(&context)
            case .pages: drawPages(&context)
            }
        }
        .frame(width: side, height: side)
        .accessibilityHidden(true)
    }

    private var outline: Color { active ? .noteActive : .noteOutline }
    private var body_: Color { active ? .noteActive : .noteIconFill }
    private var band: Color { active ? .noteActiveBand : .noteIconFill }
    private var stroke: StrokeStyle { StrokeStyle(lineWidth: Self.line, lineCap: .round, lineJoin: .round) }

    /// Draws a tool that stands upright around the origin, tip down, turned
    /// so the tip points to the lower left of the square.
    private func tilted(_ context: inout GraphicsContext, _ draw: (inout GraphicsContext) -> Void) {
        var turned = context
        turned.translateBy(x: Self.unit / 2, y: Self.unit / 2)
        turned.rotate(by: .degrees(45))
        draw(&turned)
    }

    private func paint(_ context: inout GraphicsContext, _ path: Path, fill: Color?) {
        if let fill { context.fill(path, with: .color(fill)) }
        context.stroke(path, with: .color(outline), style: stroke)
    }

    private func drawPen(_ context: inout GraphicsContext) {
        let cap = Path(roundedRect: CGRect(x: -3.2, y: -13.5, width: 6.4, height: 4.5), cornerRadius: 1.4)
        paint(&context, cap, fill: body_)
        var cone = Path()
        cone.move(to: CGPoint(x: -5, y: 4.5))
        cone.addLine(to: CGPoint(x: 5, y: 4.5))
        cone.addLine(to: CGPoint(x: 1.7, y: 12))
        cone.addQuadCurve(to: CGPoint(x: -1.7, y: 12), control: CGPoint(x: 0, y: 14.6))
        cone.closeSubpath()
        paint(&context, cone, fill: .noteIconFill)
        var nib = Path()
        nib.move(to: CGPoint(x: -3.1, y: 8.8))
        nib.addLine(to: CGPoint(x: 3.1, y: 8.8))
        nib.addLine(to: CGPoint(x: 1.7, y: 12))
        nib.addQuadCurve(to: CGPoint(x: -1.7, y: 12), control: CGPoint(x: 0, y: 14.6))
        nib.closeSubpath()
        paint(&context, nib, fill: tip ?? outline)
        let barrel = Path(roundedRect: CGRect(x: -5, y: -10, width: 10, height: 14.5), cornerRadius: 2)
        paint(&context, barrel, fill: body_)
        // The grip: a lighter band on the barrel of the active pen.
        let grip = Path(CGRect(x: -5, y: -0.8, width: 10, height: 3))
        if active { context.fill(grip, with: .color(band)) }
        context.stroke(grip, with: .color(outline), style: stroke)
    }

    private func drawPencil(_ context: inout GraphicsContext) {
        var point = Path()
        point.move(to: CGPoint(x: -4.7, y: 5))
        point.addLine(to: CGPoint(x: 4.7, y: 5))
        point.addLine(to: CGPoint(x: 0, y: 13.8))
        point.closeSubpath()
        paint(&context, point, fill: .noteIconFill)
        var lead = Path()
        lead.move(to: CGPoint(x: -1.9, y: 10.2))
        lead.addLine(to: CGPoint(x: 1.9, y: 10.2))
        lead.addLine(to: CGPoint(x: 0, y: 13.8))
        lead.closeSubpath()
        paint(&context, lead, fill: tip ?? outline)
        let shaft = Path(CGRect(x: -4.7, y: -9.3, width: 9.4, height: 14.3))
        paint(&context, shaft, fill: body_)
        // The facets of the wood.
        var facets = Path()
        for x in [-1.6, 1.6] {
            facets.move(to: CGPoint(x: x, y: -9.3))
            facets.addLine(to: CGPoint(x: x, y: 5))
        }
        context.stroke(facets, with: .color(active ? .noteActiveBand : outline), style: StrokeStyle(lineWidth: 1.1))
        let rubber = Path(
            roundedRect: CGRect(x: -4.7, y: -13.5, width: 9.4, height: 4.2),
            cornerRadii: RectangleCornerRadii(topLeading: 2, bottomLeading: 0, bottomTrailing: 0, topTrailing: 2)
        )
        paint(&context, rubber, fill: band)
    }

    private func drawHighlighter(_ context: inout GraphicsContext) {
        var nib = Path()
        nib.move(to: CGPoint(x: -3.2, y: 6.2))
        nib.addLine(to: CGPoint(x: 3.2, y: 6.2))
        nib.addLine(to: CGPoint(x: 3.2, y: 10.2))
        nib.addLine(to: CGPoint(x: -3.2, y: 13.6))
        nib.closeSubpath()
        paint(&context, nib, fill: tip ?? outline)
        var neck = Path()
        neck.move(to: CGPoint(x: -5.3, y: 2))
        neck.addLine(to: CGPoint(x: 5.3, y: 2))
        neck.addLine(to: CGPoint(x: 3.2, y: 6.2))
        neck.addLine(to: CGPoint(x: -3.2, y: 6.2))
        neck.closeSubpath()
        paint(&context, neck, fill: band)
        let barrel = Path(roundedRect: CGRect(x: -5.3, y: -13.5, width: 10.6, height: 15.5), cornerRadius: 2.2)
        paint(&context, barrel, fill: body_)
        var capLine = Path()
        capLine.move(to: CGPoint(x: -5.3, y: -8.6))
        capLine.addLine(to: CGPoint(x: 5.3, y: -8.6))
        context.stroke(capLine, with: .color(active ? .noteActiveBand : outline), style: stroke)
    }

    private func drawEraser(_ context: inout GraphicsContext) {
        let slab = Path(roundedRect: CGRect(x: -6.2, y: -11.5, width: 12.4, height: 23), cornerRadius: 3)
        paint(&context, slab, fill: body_)
        // The end that rubs: the lower third.
        let end = Path(
            roundedRect: CGRect(x: -6.2, y: 4.2, width: 12.4, height: 7.3),
            cornerRadii: RectangleCornerRadii(topLeading: 0, bottomLeading: 3, bottomTrailing: 3, topTrailing: 0)
        )
        paint(&context, end, fill: band)
    }

    private func drawSelect(_ context: inout GraphicsContext) {
        let box = CGRect(x: 5, y: 5, width: 18, height: 18)
        context.fill(Path(box), with: .color(active ? .noteActiveBand : .noteIconFill))
        context.stroke(
            Path(box), with: .color(outline),
            style: StrokeStyle(lineWidth: Self.line, lineCap: .butt, dash: [2.4, 2.1], dashPhase: 1.2)
        )
        for corner in [box.origin, CGPoint(x: box.maxX, y: box.minY), CGPoint(x: box.minX, y: box.maxY), CGPoint(x: box.maxX, y: box.maxY)] {
            let handle = Path(
                roundedRect: CGRect(x: corner.x - 2.4, y: corner.y - 2.4, width: 4.8, height: 4.8), cornerRadius: 1.3)
            context.fill(handle, with: .color(active ? .noteActive : .noteControl))
            context.stroke(handle, with: .color(outline), style: stroke)
        }
    }

    private func drawText(_ context: inout GraphicsContext) {
        let glyphs = Self.letters
        let bounds = glyphs.boundingRect
        guard bounds.width > 0, bounds.height > 0 else { return }
        // Fit the two letters into the square with a little air around them.
        let fit = min(24 / bounds.width, 22 / bounds.height)
        let placed = glyphs
            .applying(CGAffineTransform(translationX: -bounds.midX, y: -bounds.midY))
            .applying(CGAffineTransform(scaleX: fit, y: fit))
            .applying(CGAffineTransform(translationX: Self.unit / 2, y: Self.unit / 2))
        context.fill(placed, with: .color(active ? .noteActive : .noteIconFill))
        context.stroke(placed, with: .color(outline), style: StrokeStyle(lineWidth: 1.3, lineJoin: .round))
    }

    /// The outlines of a heavy, slanted "Tt", y growing downwards.
    private static let letters: Path = {
        let base = UIFont.systemFont(ofSize: 40, weight: .black)
        let font = base.fontDescriptor.withDesign(.rounded).map { UIFont(descriptor: $0, size: 40) } ?? base
        let line = CTLineCreateWithAttributedString(NSAttributedString(string: "Tt", attributes: [.font: font]))
        let path = CGMutablePath()
        for run in (CTLineGetGlyphRuns(line) as? [CTRun]) ?? [] {
            let count = CTRunGetGlyphCount(run)
            guard count > 0 else { continue }
            var glyphs = [CGGlyph](repeating: 0, count: count)
            var positions = [CGPoint](repeating: .zero, count: count)
            CTRunGetGlyphs(run, CFRange(location: 0, length: count), &glyphs)
            CTRunGetPositions(run, CFRange(location: 0, length: count), &positions)
            for (glyph, position) in zip(glyphs, positions) {
                // CoreText outlines grow upwards; flip, slant, then place.
                var place = CGAffineTransform(a: 1, b: 0, c: 0.22, d: -1, tx: position.x, ty: -position.y)
                if let outline = CTFontCreatePathForGlyph(font, glyph, &place) { path.addPath(outline) }
            }
        }
        return Path(path)
    }()

    private func drawPages(_ context: inout GraphicsContext) {
        let back = Path(roundedRect: CGRect(x: 3.5, y: 8, width: 13.5, height: 16.5), cornerRadius: 2.6)
        context.fill(back, with: .color(active ? .noteAccent : .noteControl))
        context.stroke(back, with: .color(active ? .noteAccent : outline), style: stroke)
        var front = context
        front.translateBy(x: 17.2, y: 12.8)
        front.rotate(by: .degrees(13))
        let sheet = Path(roundedRect: CGRect(x: -6.5, y: -8.5, width: 13, height: 17), cornerRadius: 2.6)
        front.fill(sheet, with: .color(active ? .noteAccentSoft : .noteControl))
        front.stroke(sheet, with: .color(outline), style: stroke)
    }
}

/// One glyph of the bar that is a standard symbol (arrows, plus, microphone).
struct NoteBarSymbol: View {
    let name: String
    var color: Color = .noteOutline
    var size: CGFloat = 20
    var mirrored = false

    var body: some View {
        Image(systemName: name)
            .font(.system(size: size, weight: .light))
            .foregroundStyle(color)
            .scaleEffect(x: mirrored ? -1 : 1, y: 1)
            .frame(width: 28, height: 28)
            .accessibilityHidden(true)
    }
}
#endif
