import PencilKit
import XCTest
@testable import BaseNotes

/// The lines the canvas puts under the ink: where they are, and for which
/// pages of a long note they exist at all.
final class NoteEditorPaperRulingTests: XCTestCase {
    /// Where the lines of a path start: one point per line or dot.
    private func starts(_ path: CGPath) -> [CGPoint] {
        var points: [CGPoint] = []
        path.applyWithBlock { element in
            if element.pointee.type == .moveToPoint { points.append(element.pointee.points[0]) }
        }
        return points
    }

    private func assertEqual(_ got: [CGFloat], _ expected: [CGFloat], _ message: String, line: UInt = #line) {
        XCTAssertEqual(got.count, expected.count, message, line: line)
        for (a, b) in zip(got, expected) { XCTAssertEqual(a, b, accuracy: 0.0001, message, line: line) }
    }

    func testRuledPaperIsRuledAsTheStoredImageIs() {
        // A page of Base's own keeps its heading band; an imported one
        // has its lines at multiples of its own spacing.
        for page in [NotePage(paper: .ruled), NotePage(paper: .ruled, width: 716.8, height: 927.62, lineSpacing: 27)] {
            let size = NoteDocumentLayout.size(of: page)
            let metrics = NotePaper.metrics(.ruled, size: size, lineSpacing: page.lineSpacing)
            let ruling = NotePaperRuling.paths(.ruled, size: size, lineSpacing: page.lineSpacing)
            let lines = starts(ruling.lines)
            XCTAssertTrue(lines.allSatisfy { $0.x == 0 })
            assertEqual(lines.map(\.y), Array(stride(from: metrics.first, to: size.height, by: metrics.step)), "\(page.lineSpacing)")
            XCTAssertTrue(ruling.dots.isEmpty)
        }
        let own = starts(NotePaperRuling.paths(.ruled, size: CGSize(width: 768, height: 1024), lineSpacing: 0).lines).map(\.y)
        XCTAssertEqual(own.first, NotePaper.firstRuleOffset)
        XCTAssertEqual(own.count, 29)
        XCTAssertEqual(own.last, 96 + 28 * NotePaper.lineSpacing)
        let imported = starts(NotePaperRuling.paths(.ruled, size: CGSize(width: 716.8, height: 927.62), lineSpacing: 27).lines).map(\.y)
        assertEqual(Array(imported.prefix(3)), [27, 54, 81], "an imported page starts one line down")
    }

    func testGridAndDotsStartOneStepInOnBothSides() {
        let size = CGSize(width: 768, height: 1024)
        for spacing in [0.0, 20] {
            let grid = NotePaper.metrics(.grid, size: size, lineSpacing: spacing)
            let lines = starts(NotePaperRuling.paths(.grid, size: size, lineSpacing: spacing).lines)
            assertEqual(
                lines.filter { $0.x == 0 }.map(\.y), Array(stride(from: grid.first, to: size.height, by: grid.step)), "rows at \(spacing)"
            )
            assertEqual(
                lines.filter { $0.y == 0 }.map(\.x), Array(stride(from: grid.first, to: size.width, by: grid.step)), "columns at \(spacing)"
            )
            XCTAssertEqual(grid.first, spacing > 0 ? CGFloat(spacing) : NotePaper.lineSpacing)

            let dotted = NotePaper.metrics(.dots, size: size, lineSpacing: spacing)
            let dots = NotePaperRuling.paths(.dots, size: size, lineSpacing: spacing).dots
            let across = Array(stride(from: dotted.first, to: size.width, by: dotted.step))
            let down = Array(stride(from: dotted.first, to: size.height, by: dotted.step))
            XCTAssertEqual(starts(dots).count, across.count * down.count, "one dot at every crossing")
            // Dots are 3 points across, centred on the crossings.
            let box = dots.boundingBoxOfPath
            XCTAssertEqual(box.minX, (across.first ?? 0) - 1.5, accuracy: 0.001)
            XCTAssertEqual(box.minY, (down.first ?? 0) - 1.5, accuracy: 0.001)
            XCTAssertEqual(box.maxX, (across.last ?? 0) + 1.5, accuracy: 0.001)
            XCTAssertEqual(box.maxY, (down.last ?? 0) + 1.5, accuracy: 0.001)
        }
    }

    func testADamagedPageCannotAskForUnboundedRuling() {
        // The closest spacing a page may have, on the largest page there is.
        let side = NoteDocumentLayout.sideRange.upperBound
        let large = CGSize(width: side, height: side)
        XCTAssertLessThanOrEqual(starts(NotePaperRuling.paths(.dots, size: large, lineSpacing: 4).dots).count, 160 * 160)
        XCTAssertLessThanOrEqual(starts(NotePaperRuling.paths(.grid, size: large, lineSpacing: 4).lines).count, 2 * 400)
        // Sizes and spacings that are not numbers rule nothing, or rule
        // as the style does; none of them traps or runs on.
        for spacing in [Double.nan, .infinity, -.infinity, -3, 0, 1e-300, 1e300] {
            for size in [large, CGSize(width: CGFloat.nan, height: 100), CGSize(width: 100, height: CGFloat.infinity), .zero] {
                for style in PaperStyle.allCases {
                    let ruling = NotePaperRuling.paths(style, size: size, lineSpacing: spacing)
                    XCTAssertLessThanOrEqual(starts(ruling.lines).count, 2 * NotePaperRuling.mostLines)
                    XCTAssertLessThanOrEqual(starts(ruling.dots).count, NotePaperRuling.mostDots * NotePaperRuling.mostDots)
                }
            }
        }
    }

    func testPagesNearTheScreenHaveTheirLinesAndPagesFarFromItDoNot() {
        let screen = CGRect(x: 0, y: 10_000, width: 768, height: 1000)
        let reach = NotePageReach(visible: screen)
        func page(at y: CGFloat) -> CGRect { CGRect(x: 0, y: y, width: 768, height: 1024) }
        XCTAssertTrue(reach.isNear(page(at: 10_200)), "on the screen")
        XCTAssertTrue(reach.isNear(page(at: 11_900)), "within a screen below")
        XCTAssertTrue(reach.isNear(page(at: 8_100)), "within a screen above")
        // Between the two distances a page keeps what it has.
        XCTAssertFalse(reach.isNear(page(at: 12_100)))
        XCTAssertFalse(reach.isFar(page(at: 12_100)))
        XCTAssertFalse(reach.isFar(page(at: 14_900)))
        XCTAssertTrue(reach.isFar(page(at: 15_100)), "more than four screens below")
        XCTAssertTrue(reach.isFar(page(at: 4_900)), "more than four screens above")
        XCTAssertFalse(reach.isNear(page(at: 4_900)))
    }

    #if os(iOS)
    @MainActor
    func testALongNoteRulesOnlyThePagesAroundTheScreen() throws {
        var pages = (0..<40).map { _ in NotePage(paper: .dots) }
        let layout = NoteDocumentLayout(pages: pages)
        let backdrop = NoteDocumentBackdropView(frame: CGRect(origin: .zero, size: layout.size))
        func view(_ index: Int) throws -> NotePageBackdropView {
            let frame = layout.slots[index].frame
            return try XCTUnwrap(backdrop.subviews.compactMap { $0 as? NotePageBackdropView }.first { $0.frame == frame })
        }
        let screen = CGSize(width: 768, height: 1024)
        let expected = NotePaperRuling.paths(.dots, size: layout.slots[0].frame.size, lineSpacing: 0).dots

        backdrop.update(layout: layout, pages: pages)
        XCTAssertNil(try view(0).ruling.dots, "laying the note out builds no lines")
        // Before the canvas has a size it shows no page.
        backdrop.showPages(around: .zero)
        XCTAssertNil(try view(0).ruling.dots)

        backdrop.showPages(around: CGRect(origin: .zero, size: screen))
        XCTAssertEqual(try view(0).ruling.dots, expected)
        XCTAssertEqual(try view(1).ruling.dots, expected, "the next page is ready before it scrolls in")
        XCTAssertNil(try view(39).ruling.dots)
        XCTAssertEqual(backdrop.subviews.compactMap { $0 as? NotePageBackdropView }.filter(\.isRuled).count, 2)

        // Scrolled to the end: the last pages get their lines, the first
        // lose theirs.
        backdrop.showPages(around: CGRect(origin: CGPoint(x: 0, y: layout.slots[39].frame.minY), size: screen))
        XCTAssertEqual(try view(39).ruling.dots, expected)
        XCTAssertNil(try view(0).ruling.dots)
        XCTAssertNil(try view(1).ruling.dots)

        // Another paper for a page on the screen shows at once, and never
        // the old lines.
        pages[39].paper = .ruled
        backdrop.update(layout: layout, pages: pages)
        XCTAssertNil(try view(39).ruling.lines)
        XCTAssertNil(try view(39).ruling.dots)
        backdrop.showPages(around: CGRect(origin: CGPoint(x: 0, y: layout.slots[39].frame.minY), size: screen))
        XCTAssertEqual(
            try view(39).ruling.lines,
            NotePaperRuling.paths(.ruled, size: layout.slots[39].frame.size, lineSpacing: 0).lines
        )
    }
    #endif
}
