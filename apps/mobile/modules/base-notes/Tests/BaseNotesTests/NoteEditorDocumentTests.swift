import PencilKit
import XCTest
@testable import BaseNotes

/// The editor shows a note as one tall drawing and stores it per page.
final class NoteEditorDocumentTests: XCTestCase {
    /// An imported Notability page, then two of Base's own.
    private let pages = [
        NotePage(paper: .ruled, width: 716.8, height: 927.62, lineSpacing: 27),
        NotePage(paper: .grid),
        NotePage(paper: .blank),
    ]

    private func stroke(_ from: CGPoint, _ to: CGPoint, at second: TimeInterval) -> PKStroke {
        let points = (0...8).map { step -> PKStrokePoint in
            let t = CGFloat(step) / 8
            return PKStrokePoint(
                location: CGPoint(x: from.x + (to.x - from.x) * t, y: from.y + (to.y - from.y) * t),
                timeOffset: TimeInterval(step) * 0.01, size: CGSize(width: 3, height: 3),
                opacity: 1, force: 1, azimuth: 0, altitude: .pi / 2
            )
        }
        return PKStroke(
            ink: PKInk(.pen, color: .black),
            path: PKStrokePath(controlPoints: points, creationDate: Date(timeIntervalSince1970: second))
        )
    }

    /// Stored drawings, as an editor reads them back from the library.
    private func stored(_ strokes: [PKStroke]) throws -> PKDrawing {
        try PKDrawing(data: PKDrawing(strokes: strokes).dataRepresentation())
    }

    private func locations(_ drawing: PKDrawing) -> [[CGPoint]] {
        drawing.strokes.map { stroke in stroke.path.map { $0.location.applying(stroke.transform) } }
    }

    func testPagesAreStackedWithAGapAndCentredAcrossTheWidestPage() {
        let layout = NoteDocumentLayout(pages: pages)
        XCTAssertEqual(layout.slots.map(\.id), pages.map(\.id))
        XCTAssertEqual(layout.size.width, 768)
        XCTAssertEqual(layout.slots[0].frame, CGRect(x: 25, y: 0, width: 716.8, height: 927.62))
        // Origins are whole points; the gap is at least the nominal one.
        XCTAssertEqual(layout.slots[1].frame, CGRect(x: 0, y: 928 + NoteDocumentLayout.gap, width: 768, height: 1024))
        XCTAssertEqual(layout.slots[2].frame.minY, 928 + 1024 + 2 * NoteDocumentLayout.gap)
        XCTAssertEqual(layout.size.height, layout.slots[2].frame.maxY)
    }

    func testAHeightBelongsToThePageThatHoldsItOrTheNearestOne() {
        let layout = NoteDocumentLayout(pages: pages)
        let second = layout.slots[1].frame
        XCTAssertEqual(layout.index(atY: -50), 0)
        XCTAssertEqual(layout.index(atY: 400), 0)
        XCTAssertEqual(layout.index(atY: 927.62 + 2), 0, "the upper part of a gap goes with the page above")
        XCTAssertEqual(layout.index(atY: second.minY - 2), 1, "the lower part with the page below")
        XCTAssertEqual(layout.index(atY: second.midY), 1)
        XCTAssertEqual(layout.index(atY: layout.size.height + 500), 2)
        XCTAssertNil(NoteDocumentLayout(pages: []).index(atY: 0))
    }

    func testAPageWithImpossibleSizesStillGetsARoom() {
        let layout = NoteDocumentLayout(pages: [
            NotePage(width: .nan, height: -4), NotePage(width: 1e12, height: 0), NotePage(width: .infinity, height: 3),
        ])
        for slot in layout.slots {
            XCTAssertTrue(NoteDocumentLayout.sideRange.contains(slot.frame.width))
            XCTAssertTrue(NoteDocumentLayout.sideRange.contains(slot.frame.height))
        }
        XCTAssertTrue(layout.size.height.isFinite)
    }

    func testSplittingAnUntouchedDocumentChangesNoPage() throws {
        let layout = NoteDocumentLayout(pages: pages)
        let drawings = [
            pages[0].id: try stored([
                stroke(CGPoint(x: 40.3, y: 51.7), CGPoint(x: 300.1, y: 80.9), at: 1),
                // A stroke that hangs over the bottom edge, as an imported
                // one may: its middle is beyond its own page.
                stroke(CGPoint(x: 100, y: 920), CGPoint(x: 120, y: 990), at: 2),
                stroke(CGPoint(x: 10, y: 10), CGPoint(x: 12, y: 12), at: 3),
            ]),
            pages[1].id: try stored([
                // And one that starts above the top edge of its page.
                stroke(CGPoint(x: 200, y: -60), CGPoint(x: 210, y: -20), at: 4),
                stroke(CGPoint(x: 5.25, y: 700.125), CGPoint(x: 700, y: 1000), at: 5),
            ]),
        ]
        var (document, ink) = NoteDocumentInk.merge(layout: layout) { drawings[$0] ?? PKDrawing() }

        XCTAssertEqual(document.strokes.count, 5)
        XCTAssertEqual(ink.strokeCount(pageID: pages[0].id), 3)
        XCTAssertEqual(ink.strokeCount(pageID: pages[1].id), 2)
        XCTAssertEqual(ink.strokeCount(pageID: pages[2].id), 0)
        // In the document a stroke sits at its page's place.
        let first = try XCTUnwrap(document.strokes.first)
        XCTAssertEqual(first.renderBounds.minX, drawings[pages[0].id]!.strokes[0].renderBounds.minX + 25, accuracy: 0.001)
        let fourth = document.strokes[3]
        XCTAssertEqual(
            fourth.renderBounds.midY,
            drawings[pages[1].id]!.strokes[0].renderBounds.midY + layout.slots[1].frame.minY, accuracy: 0.001
        )

        XCTAssertTrue(ink.split(document).isEmpty, "nothing was drawn, so no page is rewritten")
        // The canvas hands back an equal drawing of its own.
        let again = try PKDrawing(data: document.dataRepresentation())
        XCTAssertTrue(ink.split(again).isEmpty)
    }

    func testAnEditRewritesOnlyItsPageAndKeepsTheOtherStrokesExactly() throws {
        let layout = NoteDocumentLayout(pages: pages)
        let original = [
            pages[0].id: try stored([
                stroke(CGPoint(x: 40.3, y: 51.7), CGPoint(x: 300.1, y: 80.9), at: 1),
                stroke(CGPoint(x: 100, y: 920), CGPoint(x: 120, y: 990), at: 2),
            ]),
            pages[1].id: try stored([
                stroke(CGPoint(x: 5.25, y: 700.125), CGPoint(x: 700, y: 1000), at: 3),
                stroke(CGPoint(x: 33.3, y: 44.4), CGPoint(x: 55.5, y: 66.6), at: 4),
            ]),
        ]
        var (document, ink) = NoteDocumentInk.merge(layout: layout) { original[$0] ?? PKDrawing() }
        let second = layout.slots[1].frame
        let third = layout.slots[2].frame

        // A stroke drawn on page 2, between its two, and one on page 3.
        var strokes = document.strokes
        strokes.insert(stroke(CGPoint(x: 100, y: second.minY + 300), CGPoint(x: 400, y: second.minY + 310), at: 10), at: 3)
        strokes.append(stroke(CGPoint(x: 50, y: third.minY + 20), CGPoint(x: 90, y: third.minY + 60), at: 11))
        document = PKDrawing(strokes: strokes)

        var changed = ink.split(document)
        XCTAssertEqual(Set(changed.keys), [pages[1].id, pages[2].id], "page 1 was not touched")
        let page2 = try XCTUnwrap(changed[pages[1].id])
        XCTAssertEqual(page2.strokes.map(\.path.creationDate.timeIntervalSince1970), [3, 10, 4], "order within the page is kept")
        // Strokes that were there come back exactly as they were stored.
        let before = locations(original[pages[1].id]!)
        let after = locations(page2)
        XCTAssertEqual(after[0], before[0])
        XCTAssertEqual(after[2], before[1])
        XCTAssertEqual(page2.strokes[0].transform, original[pages[1].id]!.strokes[0].transform)
        // The new one is in page coordinates.
        XCTAssertEqual(after[1].first?.x ?? 0, 100, accuracy: 0.001)
        XCTAssertEqual(after[1].first?.y ?? 0, 300, accuracy: 0.001)
        let page3 = try XCTUnwrap(changed[pages[2].id])
        XCTAssertEqual(locations(page3).first?.first?.y ?? 0, 20, accuracy: 0.001)
        XCTAssertTrue(ink.split(document).isEmpty, "a second reading of the same ink changes nothing")

        // Erasing the stroke on page 1 that hangs into the gap rewrites
        // page 1 only.
        strokes.remove(at: 1)
        document = PKDrawing(strokes: strokes)
        changed = ink.split(document)
        XCTAssertEqual(Array(changed.keys), [pages[0].id])
        XCTAssertEqual(changed[pages[0].id]?.strokes.count, 1)
        XCTAssertEqual(locations(changed[pages[0].id]!)[0], locations(original[pages[0].id]!)[0])

        // Erasing the last stroke of a page hands back an empty drawing.
        strokes.removeLast()
        changed = ink.split(PKDrawing(strokes: strokes))
        XCTAssertEqual(changed[pages[2].id]?.strokes.count, 0)
    }

    func testAStrokeMovedToAnotherPageChangesBothPages() throws {
        let layout = NoteDocumentLayout(pages: pages)
        let original = [pages[0].id: try stored([stroke(CGPoint(x: 40, y: 50), CGPoint(x: 300, y: 80), at: 1)])]
        var (document, ink) = NoteDocumentInk.merge(layout: layout) { original[$0] ?? PKDrawing() }
        var moved = document.strokes
        // The selection tool drags it down onto page 2.
        moved[0].transform = moved[0].transform.concatenating(CGAffineTransform(translationX: 0, y: 1200))
        document = PKDrawing(strokes: moved)

        let changed = ink.split(document)
        XCTAssertEqual(Set(changed.keys), [pages[0].id, pages[1].id])
        XCTAssertEqual(changed[pages[0].id]?.strokes.count, 0)
        let landed = try XCTUnwrap(changed[pages[1].id]?.strokes.first)
        XCTAssertEqual(landed.renderBounds.midY, 65 + 1200 - layout.slots[1].frame.minY, accuracy: 2)
    }

    func testMergingWhatWasSplitGivesTheSameDocument() throws {
        let layout = NoteDocumentLayout(pages: pages)
        var (document, ink) = NoteDocumentInk.merge(layout: layout) { _ in PKDrawing() }
        let second = layout.slots[1].frame
        document = PKDrawing(strokes: [
            stroke(CGPoint(x: 60.5, y: 70.25), CGPoint(x: 90, y: 300), at: 1),
            stroke(CGPoint(x: 10, y: second.minY + 12.5), CGPoint(x: 700, y: second.minY + 900), at: 2),
        ])
        let perPage = ink.split(document)
        XCTAssertEqual(perPage.count, 2)
        // Through the library and back into a new editor.
        let reopened = try perPage.mapValues { try PKDrawing(data: $0.dataRepresentation()) }
        let (again, _) = NoteDocumentInk.merge(layout: layout) { reopened[$0] ?? PKDrawing() }
        let was = locations(document)
        let now = locations(again)
        XCTAssertEqual(now.count, was.count)
        for (a, b) in zip(now, was) {
            for (p, q) in zip(a, b) {
                XCTAssertEqual(p.x, q.x, accuracy: 0.001)
                XCTAssertEqual(p.y, q.y, accuracy: 0.001)
            }
        }
    }

    func testPagesRenamedByAConflictCopyKeepTheirInk() throws {
        let layout = NoteDocumentLayout(pages: pages)
        let original = [pages[0].id: try stored([stroke(CGPoint(x: 40, y: 50), CGPoint(x: 300, y: 80), at: 1)])]
        var (document, ink) = NoteDocumentInk.merge(layout: layout) { original[$0] ?? PKDrawing() }
        var copies = pages
        for index in copies.indices { copies[index].id = NoteID.make() }
        let renamed = NoteDocumentLayout(pages: copies)
        let ids = try XCTUnwrap(layout.renamed(to: renamed))
        ink.rename(ids, layout: renamed)

        XCTAssertTrue(ink.split(document).isEmpty)
        XCTAssertEqual(ink.strokeCount(pageID: copies[0].id), 1)
        document = PKDrawing(strokes: document.strokes + [stroke(CGPoint(x: 5, y: 5), CGPoint(x: 9, y: 9), at: 2)])
        XCTAssertEqual(Array(ink.split(document).keys), [copies[0].id])
        XCTAssertNil(layout.renamed(to: NoteDocumentLayout(pages: Array(copies.dropLast()))), "a page fewer is not a renaming")
    }
}
