import PencilKit
import XCTest
@testable import BaseNotes
#if canImport(UIKit)
import UIKit
private typealias MaskPath = UIBezierPath
#elseif canImport(AppKit)
import AppKit
private typealias MaskPath = NSBezierPath
#endif

/// What tells the editor that a stroke changed, and when it looks.
final class NoteEditorInkSettlingTests: XCTestCase {
    private typealias Signature = NoteDocumentInk.StrokeSignature

    private let pages = [NotePage(paper: .ruled), NotePage(paper: .grid)]

    private func stroke(
        _ from: CGPoint = CGPoint(x: 40, y: 50),
        _ to: CGPoint = CGPoint(x: 300, y: 80),
        steps: Int = 8,
        at second: TimeInterval = 1,
        ink: PKInk = PKInk(.pen, color: .blue)
    ) -> PKStroke {
        let points = (0...steps).map { step -> PKStrokePoint in
            let t = CGFloat(step) / CGFloat(steps)
            return PKStrokePoint(
                location: CGPoint(x: from.x + (to.x - from.x) * t, y: from.y + (to.y - from.y) * t),
                timeOffset: TimeInterval(step) * 0.01, size: CGSize(width: 3, height: 3),
                opacity: 1, force: 1, azimuth: 0, altitude: .pi / 2
            )
        }
        return PKStroke(ink: ink, path: PKStrokePath(controlPoints: points, creationDate: Date(timeIntervalSince1970: second)))
    }

    /// The outline of what a partial erase left of a stroke. A hole is
    /// wound against the outline, so it is one under either fill rule.
    private func outline(_ rect: CGRect, hole: CGRect? = nil) -> CGPath {
        let path = CGMutablePath()
        path.addRect(rect)
        if let hole {
            path.move(to: CGPoint(x: hole.minX, y: hole.minY))
            path.addLine(to: CGPoint(x: hole.minX, y: hole.maxY))
            path.addLine(to: CGPoint(x: hole.maxX, y: hole.maxY))
            path.addLine(to: CGPoint(x: hole.maxX, y: hole.minY))
            path.closeSubpath()
        }
        return path
    }

    private let erased = CGRect(x: 30, y: 40, width: 300, height: 60)
    private let erasedAgain = CGRect(x: 150, y: 55, width: 20, height: 20)

    func testAnOutlineIsToldFromAnotherInsideTheSameBounds() {
        let once = outline(erased)
        let twice = outline(erased, hole: erasedAgain)
        XCTAssertEqual(once.boundingBoxOfPath, twice.boundingBoxOfPath)
        XCTAssertNotEqual(Signature.shape(of: once), Signature.shape(of: twice))
        XCTAssertEqual(Signature.shape(of: twice), Signature.shape(of: outline(erased, hole: erasedAgain)))
        // One point of the hole a little further on.
        XCTAssertNotEqual(
            Signature.shape(of: twice),
            Signature.shape(of: outline(erased, hole: erasedAgain.insetBy(dx: 0, dy: 0.25)))
        )
    }

    func testASecondEraseInsideTheSameStrokeChangesItsPage() throws {
        let layout = NoteDocumentLayout(pages: pages)
        var written = stroke()
        written.mask = MaskPath(cgPath: outline(erased))
        let original = PKDrawing(strokes: [written, stroke(CGPoint(x: 60, y: 300), CGPoint(x: 200, y: 310), at: 2)])
        var (document, ink) = NoteDocumentInk.merge(layout: layout) { $0 == self.pages[0].id ? original : PKDrawing() }
        XCTAssertTrue(ink.split(document).isEmpty)

        // The eraser goes through the middle of what the first erase left:
        // the mask keeps its bounds and gains a hole.
        var strokes = document.strokes
        guard strokes.count == 2 else { return XCTFail("the document holds \(strokes.count) strokes") }
        let before = strokes[0]
        strokes[0].mask = MaskPath(cgPath: outline(erased, hole: erasedAgain))
        document = PKDrawing(strokes: strokes)
        // Both as the drawing hands them back, the form a split reads.
        let after = try XCTUnwrap(document.strokes.first)
        XCTAssertEqual(before.mask?.bounds, after.mask?.bounds, "the two masks differ only inside their bounds")
        XCTAssertNotEqual(Signature(before), Signature(after))

        let changed = ink.split(document)
        XCTAssertEqual(Array(changed.keys), [pages[0].id], "the page of the erased stroke is stored again")
        XCTAssertEqual(changed[pages[0].id]?.strokes.count, 2)
        XCTAssertTrue(ink.split(document).isEmpty, "a second reading of the same ink changes nothing")
    }

    func testEveryKindOfEditGivesAStrokeAnotherSignature() {
        let written = stroke()
        let signature = Signature(written)
        XCTAssertEqual(signature, Signature(written))
        XCTAssertEqual(signature.hashValue, Signature(written).hashValue)

        var recoloured = written
        recoloured.ink = PKInk(.pen, color: .red)
        var highlighted = written
        highlighted.ink = PKInk(.marker, color: .blue)
        var moved = written
        moved.transform = CGAffineTransform(translationX: 0, y: 7)
        var stretched = written
        stretched.transform = CGAffineTransform(scaleX: 1, y: 1.5)
        var reseeded = written
        reseeded.randomSeed = written.randomSeed &+ 1
        var erasedOnce = written
        erasedOnce.mask = MaskPath(cgPath: outline(erased))
        let edits = [
            "recoloured": recoloured, "another tool": highlighted, "moved": moved, "stretched": stretched,
            "another seed": reseeded, "partly erased": erasedOnce,
            "written later": stroke(at: 2), "more points": stroke(steps: 9),
            "written elsewhere": stroke(CGPoint(x: 41, y: 50), CGPoint(x: 301, y: 80)),
        ]
        for (edit, edited) in edits {
            XCTAssertNotEqual(Signature(edited), signature, edit)
        }
    }

    // MARK: When the ink is split

    func testAPauseInTheWritingSplitsTheInk() {
        var schedule = NoteInkSettleSchedule()
        XCTAssertNil(schedule.deadline)
        XCTAssertEqual(schedule.changed(at: 10), 10.3, accuracy: 1e-9)
        // Each stroke that follows quickly puts the split off.
        XCTAssertEqual(schedule.changed(at: 10.1), 10.4, accuracy: 1e-9)
        XCTAssertEqual(schedule.deadline ?? 0, 10.4, accuracy: 1e-9)
        schedule.settled()
        XCTAssertNil(schedule.deadline)
        XCTAssertEqual(schedule.changed(at: 20), 20.3, accuracy: 1e-9, "after a split the next stroke starts over")
    }

    func testWritingWithoutAPauseIsSplitWithinASecondOfItsFirstStroke() {
        var schedule = NoteInkSettleSchedule()
        var deadline: TimeInterval?
        var splits: [TimeInterval] = []
        // The pen lifts every 200 ms for five seconds: never the 300 ms
        // pause that alone used to split the ink.
        for lift in 0..<25 {
            let now = TimeInterval(lift * 200) / 1000
            if let due = deadline, due <= now {
                splits.append(due)
                schedule.settled()
            }
            let first = schedule.firstChange ?? now
            let next = schedule.changed(at: now)
            XCTAssertLessThanOrEqual(next, first + 1 + 1e-9, "no stroke waits more than a second")
            XCTAssertGreaterThanOrEqual(next, now, "and none is split before it was drawn")
            deadline = next
        }
        XCTAssertEqual(splits.count, 4)
        for (split, second) in zip(splits, [1.0, 2.0, 3.0, 4.0]) {
            XCTAssertEqual(split, second, accuracy: 1e-9)
        }
    }

    func testInkThatBackgroundSplitsKeepMissingIsOverdue() {
        var schedule = NoteInkSettleSchedule()
        XCTAssertFalse(schedule.isOverdue(at: 100), "nothing is waiting")
        schedule.changed(at: 100)
        // Newer strokes overtake every split: none is ever applied.
        for lift in 1...14 {
            let now = 100 + TimeInterval(lift * 200) / 1000
            XCTAssertFalse(schedule.isOverdue(at: now))
            let next = schedule.changed(at: now)
            if now >= 101 { XCTAssertLessThanOrEqual(next, now, "past the longest wait every stroke asks for a split at once") }
        }
        XCTAssertTrue(schedule.isOverdue(at: 103))
        schedule.settled()
        XCTAssertFalse(schedule.isOverdue(at: 103))
    }
}
