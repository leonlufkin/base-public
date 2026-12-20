import CoreGraphics
import Foundation
import PencilKit
import XCTest
@testable import BaseNotes

/// The tests of a real note read two environment variables:
/// `BASE_NOTABILITY_NOTE`, the path of a `.nbn` folder, and
/// `BASE_NOTABILITY_OUT`, a directory the imported pages are written to as
/// PNG. `tools/hermetic.sh` starts its command with an empty environment, so
/// they must be given after it:
///
///     ../../../tools/hermetic.sh env BASE_NOTABILITY_NOTE=/path/Note.nbn \
///         BASE_NOTABILITY_OUT=/path/out swift test --disable-sandbox --filter NotabilityImportTests
///
/// Without `BASE_NOTABILITY_NOTE` those tests are skipped. The expectations
/// are those of the one note the importer was developed against.
final class NotabilityImportTests: XCTestCase {
    private func makeLibrary() throws -> NotesLibrary {
        try NotesLibrary(root: makeTemporaryRoot(self).appendingPathComponent("library"), device: "test")
    }

    private func storedDrawing(_ page: NotePage, of note: Note, in library: NotesLibrary) throws -> PKDrawing {
        try PKDrawing(data: try XCTUnwrap(library.blob(noteID: note.id, digest: page.drawingSHA256)))
    }

    // MARK: A whole note

    func testImportsInkShapesPicturesAndTextOntoTheirPages() throws {
        let library = try makeLibrary()
        let folder = try SyntheticNotabilityNote().write(in: makeTemporaryRoot(self))
        let result = try library.importNotability(folder: folder)
        let note = result.note
        XCTAssertEqual(library.note(id: note.id), note)
        XCTAssertFalse(result.alreadyImported)
        XCTAssertEqual([result.strokes, result.shapes, result.pictures], [5, 3, 2])
        XCTAssertEqual(result.skipped, [.init(item: .shape, count: 1, reason: "arrows and curved shapes are not imported")])
        XCTAssertEqual(
            result.summary,
            "Imported Lecture 1: 2 pages, 8 strokes, 2 pictures. Left out: 1 shape: arrows and curved shapes are not imported")
        XCTAssertLessThanOrEqual(result.largestCurveError, NotabilityCurveFitter.tolerance)

        XCTAssertEqual(note.title, "Lecture 1")
        XCTAssertEqual(note.text, "Typed in Notability")
        XCTAssertEqual(note.created, Date(timeIntervalSinceReferenceDate: 700_000_000))
        XCTAssertEqual(note.updated, Date(timeIntervalSinceReferenceDate: 700_003_600))
        XCTAssertEqual(note.pages.map(\.recognizedText), ["first page", "second page"])
        XCTAssertEqual(note.pages.count, 2)
        for page in note.pages {
            XCTAssertEqual(page.width, 716.8)
            XCTAssertEqual(page.height, SyntheticNotabilityNote.pageHeight)
            XCTAssertEqual(page.paper, .ruled)
            // Half an inch of a page 8.5 inches wide.
            XCTAssertEqual(page.lineSpacing, 716.8 / 17, accuracy: 1e-9)
        }

        // Page 1: the smooth stroke, the dot, the highlighter, then shapes.
        let first = try storedDrawing(note.pages[0], of: note, in: library).strokes
        XCTAssertEqual(first.count, 6)
        let inset = SyntheticNotabilityNote.inset
        let smooth = first[0]
        XCTAssertEqual(smooth.ink.inkType, .pen)
        XCTAssertEqual(smooth.rgb, [0, 0, 0])
        let start = try XCTUnwrap(smooth.path.first), end = try XCTUnwrap(smooth.path.last)
        XCTAssertEqual(Double(start.location.x), 100 + inset, accuracy: 1e-3)
        XCTAssertEqual(Double(start.location.y), 50, accuracy: 1e-3)
        XCTAssertEqual(Double(end.location.x), 180 + inset, accuracy: 1e-3)
        // Width is base × factor: 1 at both ends and 2 at the middle anchor.
        let pen = { NotabilityInk.pointSize(thickness: $0, type: .pen) }
        XCTAssertEqual(start.size.width, pen(1), accuracy: 1e-3)
        XCTAssertEqual(end.size.width, pen(1), accuracy: 1e-3)
        XCTAssertEqual(smooth.path.map(\.size.width).max() ?? 0, pen(2), accuracy: 1e-3)
        XCTAssertEqual(Double(start.force), 0.5, accuracy: 1e-3)
        XCTAssertEqual(Double(start.altitude), 1, accuracy: 1e-3)
        XCTAssertEqual(Double(start.azimuth), .pi / 2, accuracy: 1e-3)

        let dot = first[1]
        XCTAssertEqual(dot.path.count, 1)
        XCTAssertEqual(Double(dot.path.first?.location.x ?? 0), 300 + inset, accuracy: 1e-3)
        XCTAssertEqual(Double(dot.path.first?.location.y ?? 0), 300, accuracy: 1e-3)
        XCTAssertEqual(dot.path.first?.size.width ?? 0, pen(3), accuracy: 1e-3)
        XCTAssertEqual(dot.rgb, [255, 255, 255])

        let highlighter = first[2]
        XCTAssertEqual(highlighter.ink.inkType, .marker)
        XCTAssertEqual(Double(highlighter.ink.color.cgColor.alpha), 128.0 / 255, accuracy: 0.01)
        XCTAssertEqual(
            highlighter.path.first?.size.width ?? 0, NotabilityInk.pointSize(thickness: 10, type: .marker),
            accuracy: 1e-3)

        // Shapes are strokes of one width in the shape's colour.
        for shape in first[3...] {
            XCTAssertEqual(shape.path.map(\.size.width).min() ?? 0, pen(2), accuracy: 1e-3)
            XCTAssertEqual(shape.path.map(\.size.width).max() ?? 0, pen(2), accuracy: 1e-3)
            XCTAssertEqual(shape.rgb, [255, 0, 0])
        }
        let line = first[3].path
        XCTAssertEqual(line.count, 2)
        XCTAssertEqual(Double(line.last?.location.x ?? 0), 120 + inset, accuracy: 1e-3)
        XCTAssertEqual(Double(line.last?.location.y ?? 0), 760, accuracy: 1e-3)
        // A polygon passes through each corner and is straight between.
        let triangle = first[4].path
        let corners = [(200, 700), (260, 700), (230, 760), (200, 700)].map { CGPoint(x: $0.0 + inset, y: $0.1) }
        for (index, corner) in corners.enumerated() {
            // Each inner corner is three control points; the path is on it
            // at the middle one.
            let parameter = index == 0 ? 0 : index == corners.count - 1 ? triangle.count - 1 : 3 * index - 1
            let reached = triangle.interpolatedLocation(at: CGFloat(parameter))
            XCTAssertEqual(hypot(reached.x - corner.x, reached.y - corner.y), 0, accuracy: 1e-3)
        }
        let outline = stride(from: 0.0, through: Double(triangle.count - 1), by: 0.05)
            .map { triangle.interpolatedLocation(at: CGFloat($0)) }
        XCTAssertLessThan(NotabilityCurveCheck.distance(from: outline, to: corners), 1e-3)
        // An ellipse stays on its equation: centre (350, 730), radii 50 and 30.
        let ellipse = first[5].path
        for parameter in stride(from: 0.0, through: Double(ellipse.count - 1), by: 0.1) {
            let p = ellipse.interpolatedLocation(at: CGFloat(parameter))
            let radial = hypot((Double(p.x) - 350 - inset) / 50, (Double(p.y) - 730) / 30)
            XCTAssertEqual(radial, 1, accuracy: 0.1 / 30)
        }

        // Page 2: the corner, and the stroke whose middle is below the fold.
        let second = try storedDrawing(note.pages[1], of: note, in: library).strokes
        XCTAssertEqual(second.count, 2)
        XCTAssertEqual(second[0].rgb, [0, 111, 255])
        XCTAssertEqual(Double(second[0].path.first?.location.y ?? 0), 1000 - SyntheticNotabilityNote.pageHeight, accuracy: 1e-3)
        XCTAssertEqual(Double(second[1].path.first?.location.y ?? 0), 900 - SyntheticNotabilityNote.pageHeight, accuracy: 1e-3)
        XCTAssertEqual(second[0].path.first?.size.width ?? 0, pen(2 * Double(Float(0.9333))), accuracy: 1e-3)

        // Pictures sit on the page that holds their top edge.
        XCTAssertTrue(note.pages[0].pictures.isEmpty)
        let pictures = note.pages[1].pictures
        XCTAssertEqual(pictures.count, 2)
        XCTAssertEqual(pictures[0].x, 100 + inset, accuracy: 1e-9)
        XCTAssertEqual(pictures[0].y, 1100 - SyntheticNotabilityNote.pageHeight, accuracy: 1e-9)
        XCTAssertEqual([pictures[0].width, pictures[0].height, pictures[0].rotation], [200, 100, 0])
        // Shown whole, the file is stored as it is.
        XCTAssertEqual(library.blob(noteID: note.id, digest: pictures[0].sha256), try SyntheticNotabilityNote.picture())
        // Cropped, only the part that shows is stored: columns 10 to 30,
        // red then green.
        let cropped = try XCTUnwrap(library.blob(noteID: note.id, digest: pictures[1].sha256).flatMap(NotePageRenderer.decode))
        XCTAssertEqual([cropped.width, cropped.height], [20, 10])
        XCTAssertEqual(try pixelColor(of: cropped, x: 5, y: 5), [255, 0, 0])
        XCTAssertEqual(try pixelColor(of: cropped, x: 15, y: 5), [0, 255, 0])
        XCTAssertEqual([pictures[1].width, pictures[1].height], [100, 50])

        // Each page has its rendered image, with the ink and the picture.
        for page in note.pages {
            let image = try XCTUnwrap(library.blob(noteID: note.id, digest: page.imageSHA256).flatMap(NotePageRenderer.decode))
            XCTAssertEqual([image.width, image.height], [1434, 1855])
        }
        let rendered = try XCTUnwrap(
            library.blob(noteID: note.id, digest: note.pages[1].imageSHA256).flatMap(NotePageRenderer.decode))
        // The left (red) half of the first picture, 50 points in from its
        // corner, and the ruled paper beside it.
        let x = Int((pictures[0].x + 50) * 2), y = Int((pictures[0].y + 50) * 2)
        XCTAssertEqual(try pixelColor(of: rendered, x: x, y: y), [255, 0, 0])
        XCTAssertEqual(try pixelColor(of: rendered, x: x - 200, y: y), [255, 255, 255])
    }

    func testAStrokeIsDrawnAsWideAsNotabilityStoredIt() throws {
        // One level stroke 4 points wide (base 2 × factor 2), between two
        // ruled lines.
        var synthetic = SyntheticNotabilityNote(shapes: [], pictures: [])
        synthetic.strokes = [SyntheticNotabilityStroke(
            points: [(100, 63), (200, 63), (300, 63), (400, 63)].map { CGPoint(x: $0.0, y: $0.1) },
            factors: [2, 2], width: 2)]
        let library = try makeLibrary()
        let note = try library.importNotability(folder: synthetic.write(in: makeTemporaryRoot(self))).note
        let image = try XCTUnwrap(library.blob(noteID: note.id, digest: note.pages[0].imageSHA256).flatMap(NotePageRenderer.decode))
        let ink = try InkMap(image)
        let column = Int((250 + SyntheticNotabilityNote.inset) * 2)
        XCTAssertEqual(ink.column(column, rows: 100..<152) / 2, 4, accuracy: 0.15)
    }

    func testImportingTheSameNoteAgainDoesNotDuplicateIt() throws {
        let library = try makeLibrary()
        let directory = makeTemporaryRoot(self)
        let folder = try SyntheticNotabilityNote().write(in: directory)
        let first = try library.importNotability(folder: folder)
        let again = try library.importNotability(folder: folder)
        XCTAssertTrue(again.alreadyImported)
        XCTAssertEqual(again.note, first.note)
        XCTAssertEqual(again.summary, "“Lecture 1” was imported before and is already in your notes")
        XCTAssertEqual(library.notes().count, 1)
        // The same note under another folder name is still the same note.
        let renamed = try SyntheticNotabilityNote().write(named: "Copy", in: directory)
        XCTAssertEqual(try library.importNotability(folder: renamed).note.id, first.note.id)

        // Edited in Notability, it is a different note.
        var edited = SyntheticNotabilityNote()
        edited.strokes.removeLast()
        let second = try library.importNotability(folder: edited.write(named: "Lecture 1 edited", in: directory))
        XCTAssertNotEqual(second.note.id, first.note.id)
        XCTAssertEqual(library.notes().count, 2)

        // Deleted here and imported again, it comes back as itself.
        try library.delete(id: first.note.id)
        let restored = try library.importNotability(folder: folder)
        XCTAssertFalse(restored.alreadyImported)
        XCTAssertNotEqual(restored.note.id, first.note.id)
        XCTAssertEqual(restored.note.title, "Lecture 1")
        XCTAssertEqual(try library.importNotability(folder: folder).note.id, restored.note.id)
        XCTAssertEqual(library.notes().count, 2)
    }

    // MARK: Curves

    func testTheSplineModelIsPencilKits() {
        let controls = [(0, 0), (10, 0), (20, 10), (30, 10), (40, 0), (55, 5), (70, 20)]
            .map { CGPoint(x: $0.0, y: $0.1) }
        let path = NotabilityCurveCheck.strokePath(NotabilityPath(controls: controls, positions: [], anchorParameters: [], error: 0))
        for parameter in stride(from: 0.0, through: 6.0, by: 0.125) {
            let ours = NotabilityCurveFitter.location(in: controls, at: parameter)
            let theirs = path.interpolatedLocation(at: CGFloat(parameter))
            XCTAssertEqual(Double(ours?.x ?? .nan), Double(theirs.x), accuracy: 1e-9)
            XCTAssertEqual(Double(ours?.y ?? .nan), Double(theirs.y), accuracy: 1e-9)
        }
    }

    /// Chains that are hard to fit: corners, a reversal, a hook a fraction
    /// of a point long, straight runs, segments of no length, uneven
    /// handles, and handwriting-like wandering.
    private static func hardChains() -> [String: [CGPoint]] {
        func chain(_ points: [(Double, Double)]) -> [CGPoint] { points.map { CGPoint(x: $0.0, y: $0.1) } }
        var chains: [String: [CGPoint]] = [
            "one segment": chain([(0, 0), (10, 30), (40, 30), (50, 0)]),
            "right angle": chain([(0, 0), (10, 0), (20, 0), (30, 0), (30, 10), (30, 20), (30, 30)]),
            "reversal": chain([(0, 0), (10, 5), (20, 5), (30, 0), (20, 5), (10, 5), (0, 0.5)]),
            "tiny hook": chain([(71.3, 198.6), (71.14, 198.61), (70.87, 198.57), (70.85, 198.49),
                                (70.84, 198.48), (71.7, 198.34), (72.6, 198.2), (80, 197), (90, 197), (120, 200)]),
            "long straight": chain([(0, 0), (100, 0), (200, 0), (300, 0), (400, 0), (500, 0), (600, 0)]),
            "no length": chain([(5, 5), (5, 5), (5, 5), (5, 5), (15, 5), (25, 15), (35, 15),
                                (35, 15), (35, 15), (35, 15), (45, 15), (50, 5), (60, 5)]),
            "uneven handles": chain([(0, 0), (0.01, 0), (40, 30), (50, 30), (90, 30), (99.9, 0.1), (100, 0)]),
            "loop": chain([(0, 0), (60, 0), (60, 40), (30, 40), (0, 40), (0, 0), (60, 0)]),
        ]
        // Deterministic pseudo-random strokes: smooth joins mixed with corners.
        var seed: UInt64 = 0x9E37_79B9_7F4A_7C15
        func random() -> Double {
            seed = seed &* 6_364_136_223_846_793_005 &+ 1_442_695_040_888_963_407
            return Double(seed >> 11) / Double(1 << 53)
        }
        for index in 0..<40 {
            var points = [CGPoint(x: 100, y: 100)]
            var direction = random() * 2 * .pi
            for _ in 0..<(2 + Int(random() * 12)) {
                let from = points[points.count - 1]
                if random() < 0.25 { direction += (random() - 0.5) * 2 * .pi }
                let length = 0.3 + random() * 8
                let turn = (random() - 0.5) * 2.5
                let a = CGPoint(x: from.x + cos(direction) * length * (0.1 + random()) / 3,
                                y: from.y + sin(direction) * length * (0.1 + random()) / 3)
                direction += turn
                let end = CGPoint(x: from.x + cos(direction - turn / 2) * length, y: from.y + sin(direction - turn / 2) * length)
                let b = CGPoint(x: end.x - cos(direction) * length * (0.1 + random()) / 3,
                                y: end.y - sin(direction) * length * (0.1 + random()) / 3)
                points += [a, b, end]
            }
            chains["random \(index)"] = points
        }
        return chains
    }

    func testFittedPathsStayWithinATenthOfAPointOfTheirCurves() {
        var worst = (0.0, "")
        for (name, chain) in Self.hardChains() {
            let fit = NotabilityCurveFitter.fit(chain: chain)
            let path = NotabilityCurveCheck.strokePath(fit)
            XCTAssertEqual(fit.anchorParameters.count, (chain.count - 1) / 3 + 1, name)
            // The path passes through every anchor, the two ends included
            // (PencilKit keeps locations in single precision).
            for (anchor, parameter) in fit.anchorParameters.enumerated() {
                let reached = path.interpolatedLocation(at: CGFloat(parameter))
                XCTAssertEqual(hypot(reached.x - chain[3 * anchor].x, reached.y - chain[3 * anchor].y), 0,
                               accuracy: 1e-4, "\(name), anchor \(anchor)")
            }
            XCTAssertEqual(fit.anchorParameters.first, 0, name)
            XCTAssertEqual(fit.anchorParameters.last, Double(fit.controls.count - 1), name)
            XCTAssertEqual(fit.positions.count, fit.controls.count, name)
            let measured = NotabilityCurveCheck.deviation(of: path, from: chain, fit: fit)
            // The fitter's own estimate (a few probes per piece) is close
            // to what dense sampling finds.
            XCTAssertLessThanOrEqual(fit.error, NotabilityCurveFitter.tolerance, name)
            XCTAssertLessThan(measured, 0.1, name)
            if measured > worst.0 { worst = (measured, name) }
        }
        print("Notability curve fit, synthetic chains: worst deviation \(worst.0) points (\(worst.1))")
    }

    func testFittingIsBoundedForDegenerateChains() {
        XCTAssertTrue(NotabilityCurveFitter.fit(chain: []).controls.isEmpty)
        XCTAssertEqual(NotabilityCurveFitter.fit(chain: [CGPoint(x: 3, y: 4)]).controls, [CGPoint(x: 3, y: 4)])
        // Fewer points than a segment, or all on one spot: a dot.
        XCTAssertEqual(NotabilityCurveFitter.fit(chain: [.zero, CGPoint(x: 1, y: 1)]).controls, [.zero])
        XCTAssertEqual(NotabilityCurveFitter.fit(chain: Array(repeating: CGPoint(x: 7, y: 7), count: 7)).controls.count, 1)
        // Numbers no curve can have.
        for bad in [CGFloat.nan, .infinity, -.infinity, 1e300] {
            let chain = [CGPoint.zero, CGPoint(x: bad, y: 0), CGPoint(x: 1, y: bad), CGPoint(x: 2, y: 2)]
            XCTAssertTrue(NotabilityCurveFitter.fit(chain: chain).controls.isEmpty)
        }
        // A huge stroke is fitted with a bounded number of control points.
        let huge = (0..<301).map { CGPoint(x: Double($0) * 1e6, y: Double($0 % 7) * 1e6) }
        XCTAssertLessThan(NotabilityCurveFitter.fit(chain: huge).controls.count, 200_000)
        XCTAssertNil(NotabilityCurveFitter.location(in: [], at: 0))
        XCTAssertNil(NotabilityCurveFitter.location(in: [.zero, .zero], at: .nan))
    }

    // MARK: Damaged and hostile notes

    private func importing(_ note: SyntheticNotabilityNote, session: Data? = nil) throws -> NotabilityImportResult {
        try makeLibrary().importNotability(folder: note.write(in: makeTemporaryRoot(self), session: session))
    }

    func testFoldersThatAreNotNotesAreRefused() throws {
        let library = try makeLibrary()
        let directory = makeTemporaryRoot(self)
        let empty = directory.appendingPathComponent("Empty.nbn")
        try FileManager.default.createDirectory(at: empty, withIntermediateDirectories: true)
        XCTAssertThrowsError(try library.importNotability(folder: empty)) {
            XCTAssertEqual($0 as? NotabilityImportError, .missing("Session.plist"))
        }
        XCTAssertThrowsError(try library.importNotability(folder: directory)) {
            XCTAssertEqual($0 as? NotabilityImportError, .notANote(directory.lastPathComponent))
        }
        XCTAssertThrowsError(try library.importNotability(folder: directory.appendingPathComponent("Absent.nbn")))
        let note = SyntheticNotabilityNote()
        for garbage in [Data(), Data("not a property list".utf8), Data(repeating: 0xFF, count: 4096)] {
            XCTAssertThrowsError(try importing(note, session: garbage))
        }
        // A property list that is not an archive.
        let plain = try PropertyListSerialization.data(fromPropertyList: ["a": 1], format: .binary, options: 0)
        XCTAssertThrowsError(try importing(note, session: plain))
        // Nothing in it.
        XCTAssertThrowsError(try importing(SyntheticNotabilityNote(strokes: [], shapes: [], pictures: [], typedText: " "))) {
            XCTAssertEqual($0 as? NotabilityImportError, .nothingToImport)
        }
        XCTAssertTrue(library.notes().isEmpty)
    }

    func testDamagedInkIsSkippedStrokeByStroke() throws {
        func skipped(_ damage: @escaping (inout [String: Any]) -> Void) throws -> (Int, [NotabilityImportResult.Skipped]) {
            var note = SyntheticNotabilityNote(shapes: [], pictures: [], recognized: [String: Any]())
            note.damage = damage
            let result = try importing(note)
            return (result.strokes, result.skipped)
        }
        func cut(_ key: String, to count: Int) -> (inout [String: Any]) -> Void {
            { ink in ink[key] = (ink[key] as? Data)?.prefix(count) }
        }
        let early = "the ink data ends early"
        // The points run out inside the second stroke.
        var outcome = try skipped(cut("curvespoints", to: 8 * 9))
        XCTAssertEqual(outcome.0, 1)
        XCTAssertEqual(outcome.1, [.init(item: .stroke, count: 4, reason: early)])
        // The width factors run out before the last stroke.
        outcome = try skipped(cut("curvesfractionalwidths", to: 4 * 9))
        XCTAssertEqual(outcome.0, 4)
        XCTAssertEqual(outcome.1, [.init(item: .stroke, count: 1, reason: early)])
        // Widths or colours for fewer strokes than there are.
        outcome = try skipped(cut("curveswidth", to: 4 * 3))
        XCTAssertEqual(outcome.0, 3)
        outcome = try skipped(cut("curvescolors", to: 4 * 2 + 1))
        XCTAssertEqual(outcome.0, 2)
        XCTAssertEqual(outcome.1, [.init(item: .stroke, count: 3, reason: "its width or colour is missing")])
        // The stated count disagrees with the arrays, either way.
        outcome = try skipped { $0["numcurves"] = 2 }
        XCTAssertEqual(outcome.0, 2)
        XCTAssertEqual(outcome.1, [])
        outcome = try skipped { $0["numcurves"] = 9 }
        XCTAssertEqual(outcome.0, 5)
        XCTAssertEqual(outcome.1, [.init(item: .stroke, count: 4, reason: early)])
        for absurd in [-3.0, 1e300, .infinity, .nan] as [Double] {
            XCTAssertNoThrow(try skipped { $0["numcurves"] = absurd })
        }
        // A point count that is not 3k + 1: that stroke only. The strokes
        // after it still find their own points.
        outcome = try skipped { ink in
            ink["curvesnumpoints"] = littleEndianBytes([7, 5, 3, 4, 4] as [Int32])
            ink["curvespoints"] = littleEndianBytes([Float](repeating: 10, count: 2 * 23))
            ink["curvesfractionalwidths"] = littleEndianBytes([Float](repeating: 1, count: 3 + 2 + 1 + 2 + 2))
        }
        XCTAssertEqual(outcome.0, 3)
        XCTAssertEqual(outcome.1, [.init(item: .stroke, count: 2, reason: "its points are not a chain of curves")])
        // Counts no stroke has.
        for count in [0, -1, Int32.min, Int32.max] as [Int32] {
            outcome = try skipped { $0["curvesnumpoints"] = littleEndianBytes([7, count, 1, 4, 4]) }
            XCTAssertEqual(outcome.0, 1, "\(count)")
        }
        // Coordinates and widths that are not numbers on any paper.
        for bad in [Float.nan, .infinity, -.infinity, 1e30] {
            outcome = try skipped { ink in
                var floats = [Float](repeating: 10, count: 2 * 23)
                floats[3] = bad
                ink["curvespoints"] = littleEndianBytes(floats)
            }
            XCTAssertEqual(outcome.0, 4, "\(bad)")
            XCTAssertEqual(outcome.1, [.init(item: .stroke, count: 1, reason: "its points are not numbers on the paper")])
        }
        for bad in [Float.nan, .infinity, -1] {
            outcome = try skipped { ink in ink["curvesfractionalwidths"] = littleEndianBytes([1, bad, 1, 2, 2, 2, 3, 1, 1, 2, 2]) }
            XCTAssertEqual(outcome.0, 4, "\(bad)")
            outcome = try skipped { ink in ink["curveswidth"] = littleEndianBytes([1, bad, 1, 1, 1]) }
            XCTAssertEqual(outcome.0, 4, "\(bad)")
        }
        // An absurd width is a wide stroke, not a failure.
        outcome = try skipped { ink in ink["curveswidth"] = littleEndianBytes([1, 1e30, 1, 1, 1]) }
        XCTAssertEqual(outcome.0, 5)
        // Ink below the last page a note can have.
        outcome = try skipped { ink in
            var floats = [Float](repeating: 10, count: 2 * 23)
            for index in 0..<7 { floats[2 * index + 1] = 400_000 }
            ink["curvespoints"] = littleEndianBytes(floats)
        }
        XCTAssertEqual(outcome.0, 4)
        XCTAssertEqual(outcome.1, [.init(item: .stroke, count: 1, reason: "it lies below the last page a note can have")])
        // Arrays that are not bytes at all, and no arrays.
        XCTAssertNoThrow(try skipped { $0["curvespoints"] = "text"; $0["curvesnumpoints"] = 12 })
        XCTAssertNoThrow(try skipped { $0["shapes"] = Data("not a property list".utf8) })
    }

    func testDamagedShapesPicturesAndTextAreSkipped() throws {
        var note = SyntheticNotabilityNote()
        note.shapes = [
            ["appearance": SyntheticNotabilityNote.appearance(), "startPt": [1.0], "endPt": ["x", "y"]],
            ["appearance": SyntheticNotabilityNote.appearance(), "points": [[1.0, 2.0], [Double.nan, 4.0]]],
            ["appearance": SyntheticNotabilityNote.appearance(), "rotatedRect": ["corners": [[1.0, 2.0]]]],
            ["appearance": ["strokeWidth": -1.0], "startPt": [1.0, 1.0], "endPt": [5.0, 5.0]],
            ["appearance": SyntheticNotabilityNote.appearance(), "startPt": [1e30, 1.0], "endPt": [5.0, 5.0]],
            ["appearance": "none", "points": 7],
        ]
        let outside = makeTemporaryRoot(self)
        try FileManager.default.createDirectory(at: outside, withIntermediateDirectories: true)
        try SyntheticNotabilityNote.picture().write(to: outside.appendingPathComponent("x.png"))
        note.pictures = [
            SyntheticNotabilityPicture(path: "../../x.png"),
            SyntheticNotabilityPicture(path: "/etc/hosts"),
            SyntheticNotabilityPicture(path: "Images/../../x.png"),
            SyntheticNotabilityPicture(path: "Images/link.png"),
            SyntheticNotabilityPicture(path: "Images/absent.png"),
            SyntheticNotabilityPicture(path: "Session.plist"),
            SyntheticNotabilityPicture(path: ""),
            SyntheticNotabilityPicture(origin: "{nan, 5}"),
            SyntheticNotabilityPicture(size: "{-200, 100}"),
            SyntheticNotabilityPicture(origin: "{0, 1e9}"),
            SyntheticNotabilityPicture(size: "nonsense"),
            // A crop outside the picture is no crop.
            SyntheticNotabilityPicture(crop: "{{500, 500}, {10, 10}}"),
        ]
        note.recognized = ["1": ["text": String(repeating: "é", count: 40_000)], "2": 7, "x": ["text": "?"],
                           "9": ["text": "a page that is not there"], "-1": ["text": "?"]]
        note.typedText = String(repeating: "é", count: 200_000)
        let directory = makeTemporaryRoot(self)
        let folder = try note.write(in: directory)
        // A link inside the note that leads out of it.
        try FileManager.default.createSymbolicLink(
            at: folder.appendingPathComponent("Images/link.png"), withDestinationURL: outside.appendingPathComponent("x.png"))
        let library = try makeLibrary()
        let result = try library.importNotability(folder: folder)
        XCTAssertEqual([result.strokes, result.shapes, result.pictures], [5, 0, 1])
        let reasons = Dictionary(
            uniqueKeysWithValues: result.skipped.map { ("\($0.item.rawValue): \($0.reason)", $0.count) })
        XCTAssertEqual(reasons, [
            "shape: a kind of shape this version does not read": 3,
            "shape: its points are not numbers on the paper": 1,
            "shape: its line width is missing": 2,
            "picture: its file is outside the note": 4,
            "picture: its file is missing": 1,
            "picture: its file is not a picture": 1,
            "picture: it names no file": 1,
            "picture: its place on the page is missing": 2,
            "picture: its place is not on a page": 2,
            "page of recognized text: its page has nothing else on it": 1,
        ])
        // Nothing outside the note folder was stored.
        XCTAssertEqual(result.note.pages.flatMap(\.pictures).count, 1)
        // Text is cut to its limit between characters.
        let recognized = result.note.pages[0].recognizedText
        XCTAssertEqual(recognized.utf8.count, NoteLimits.maximumRecognizedTextBytes)
        XCTAssertTrue(recognized.allSatisfy { $0 == "é" })
        XCTAssertEqual(result.note.text.utf8.count, NoteLimits.maximumTextBytes)
        XCTAssertEqual(result.note.pages[1].recognizedText, "")
    }

    func testAbsurdPageSizesFallBackToAnIPadPage() throws {
        for width in [nil, 0, -5, 1e12, Double.nan] as [Double?] {
            var note = SyntheticNotabilityNote(pictures: [])
            note.pageWidth = width
            note.lineStyle = "Grid:true:false:900"
            let page = try XCTUnwrap(try importing(note).note.pages.first)
            XCTAssertEqual([page.width, page.height], [716.8, 927.62])
            XCTAssertEqual(page.paper, .grid)
            XCTAssertEqual(page.lineSpacing, 716.8 / 17, accuracy: 1e-9)
        }
        var blank = SyntheticNotabilityNote(pictures: [])
        blank.lineStyle = "No Lines:false:false:0.5"
        XCTAssertEqual(try importing(blank).note.pages.first?.paper, .blank)
    }

    func testCorruptedSessionsNeverCrash() throws {
        let session = try SyntheticNotabilityNote(pictures: []).session()
        var seed: UInt64 = 42
        func random(_ bound: Int) -> Int {
            seed = seed &* 6_364_136_223_846_793_005 &+ 1_442_695_040_888_963_407
            return Int(seed >> 33) % bound
        }
        let folder = URL(fileURLWithPath: "/nonexistent/Fuzz.nbn")
        var read = 0
        for round in 0..<400 {
            var damaged = session
            if round % 4 == 0 {
                damaged = damaged.prefix(random(damaged.count))
            } else {
                for _ in 0...random(6) { damaged[random(damaged.count)] = UInt8(random(256)) }
            }
            // Reading and laying out every stroke is where a bad count or
            // index would trap.
            guard let document = try? NotabilityReader.read(folder: folder, session: damaged) else { continue }
            read += 1
            let layout = NotabilityLayout(pageWidth: document.pageWidth, paper: document.paper)
            for stroke in document.strokes {
                _ = NotabilityInk.convert(stroke, offset: layout.offset(toPage: 0), date: Date())
            }
            for shape in document.shapes {
                _ = NotabilityInk.convert(shape, offset: layout.offset(toPage: 0), date: Date())
            }
        }
        XCTAssertGreaterThan(read, 50)
    }

    // MARK: The inbox

    func testTheInboxImportsEveryNoteAndKeepsTheOnesThatFail() async throws {
        let library = try makeLibrary()
        let inbox = makeTemporaryRoot(self).appendingPathComponent(NotabilityInbox.folderName)
        try NotabilityInbox.prepare(inbox)
        try SyntheticNotabilityNote(shapes: Array(SyntheticNotabilityNote.standardShapes.prefix(3)), pictures: [])
            .write(named: "Good", in: inbox)
        let bad = try SyntheticNotabilityNote().write(named: "Bad", in: inbox, session: Data("broken".utf8))
        try Data().write(to: inbox.appendingPathComponent("stray.nbn"))
        try FileManager.default.createDirectory(at: inbox.appendingPathComponent("Other"), withIntermediateDirectories: true)
        XCTAssertEqual(NotabilityInbox.noteFolders(in: inbox).map(\.lastPathComponent), ["Bad.nbn", "Good.nbn"])

        let model = await NotabilityImportModel(library: library, inbox: inbox)
        await model.scanInbox()
        for _ in 0..<600 {
            if await model.messages.count == 2, await model.importing.isEmpty { break }
            try await Task.sleep(nanoseconds: 20_000_000)
        }
        let messages = await model.messages
        XCTAssertEqual(messages.map(\.isError), [true, false])
        XCTAssertEqual(messages.last?.text, "Imported Good: 2 pages, 8 strokes")
        XCTAssertEqual(messages.first?.text, "“Bad” was not imported. The note cannot be read: Session.plist is not a keyed archive.")
        XCTAssertEqual(library.notes().map(\.title), ["Good"])
        // The imported folder moved; the failed one stayed.
        let imported = inbox.appendingPathComponent(NotabilityInbox.importedFolderName)
        XCTAssertTrue(FileManager.default.fileExists(atPath: imported.appendingPathComponent("Good.nbn/Session.plist").path))
        XCTAssertTrue(FileManager.default.fileExists(atPath: bad.path))
        XCTAssertEqual(NotabilityInbox.noteFolders(in: inbox).map(\.lastPathComponent), ["Bad.nbn"])

        // A second note of the same name is filed beside the first.
        try SyntheticNotabilityNote(shapes: [], pictures: []).write(named: "Good", in: inbox)
        let outcome = NotabilityInbox.run(inbox.appendingPathComponent("Good.nbn"), library: library, inbox: inbox)
        XCTAssertEqual(outcome.text, "Imported Good: 2 pages, 5 strokes")
        XCTAssertTrue(FileManager.default.fileExists(atPath: imported.appendingPathComponent("Good 2.nbn").path))

        // A picked folder of notes imports the notes directly inside it.
        let picked = makeTemporaryRoot(self)
        try SyntheticNotabilityNote(
            strokes: [SyntheticNotabilityNote.standardStrokes[0]], shapes: [], pictures: [],
            recognized: ["1": ["text": "first page"]]
        ).write(named: "Picked", in: picked)
        await model.importPicked(picked)
        await model.importPicked(imported.appendingPathComponent("Good.nbn"))
        await model.importPicked(inbox.appendingPathComponent("Other"))
        for _ in 0..<600 {
            if await model.messages.count == 5, await model.importing.isEmpty { break }
            try await Task.sleep(nanoseconds: 20_000_000)
        }
        let later = await model.messages.map(\.text)
        XCTAssertTrue(later.contains("Imported Picked: 1 page, 1 stroke"), "\(later)")
        XCTAssertTrue(later.contains("“Good” was imported before and is already in your notes"), "\(later)")
        XCTAssertTrue(later.contains { $0.hasPrefix("“Other” is not a Notability note") }, "\(later)")
        XCTAssertTrue(FileManager.default.fileExists(atPath: picked.appendingPathComponent("Picked.nbn").path))
    }

    // MARK: A real note

    private func realNote() throws -> URL {
        guard let path = ProcessInfo.processInfo.environment["BASE_NOTABILITY_NOTE"], !path.isEmpty else {
            throw XCTSkip("BASE_NOTABILITY_NOTE is not set; see the comment on this class")
        }
        return URL(fileURLWithPath: path)
    }

    func testRealNote() throws {
        let folder = try realNote()
        let library = try makeLibrary()
        let started = Date()
        let result = try library.importNotability(folder: folder)
        print("Notability real note: \(result.summary) in \(Date().timeIntervalSince(started)) s;",
              "largest curve error by the fitter's estimate \(result.largestCurveError) points")
        let note = result.note
        XCTAssertEqual(note.title, folder.deletingPathExtension().lastPathComponent)
        XCTAssertEqual([result.strokes, result.shapes, result.pictures], [2295, 2, 2])
        XCTAssertEqual(result.skipped, [])
        XCTAssertEqual(note.pages.count, 4)
        XCTAssertEqual(note.text, "")
        XCTAssertEqual(note.created.timeIntervalSinceReferenceDate, 816_211_882.427, accuracy: 0.001)
        XCTAssertGreaterThan(note.updated, note.created)

        // The page each stroke belongs on, worked out here from the stored
        // points: the page that holds the middle of its height.
        let document = try NotabilityReader.read(folder: folder, session: NotabilityReader.session(in: folder))
        var expected = [Int](repeating: 0, count: 4)
        for points in document.strokes.map(\.points) + document.shapes.map(\.geometry.outline) {
            let ys = points.map { Double($0.y) }
            let middle = ((ys.min() ?? 0) + (ys.max() ?? 0)) / 2
            expected[Int(middle / 927.62)] += 1
        }
        XCTAssertEqual(expected.reduce(0, +), 2297)

        var colors: [[Int]: Int] = [:]
        var controlPoints = 0
        var drawingBytes = 0
        for page in note.pages {
            XCTAssertEqual(page.width, 716.8)
            XCTAssertEqual(page.height, 927.62)
            XCTAssertEqual(page.paper, .ruled)
            XCTAssertEqual(page.lineSpacing, 42.165, accuracy: 0.001)
            XCTAssertFalse(page.recognizedText.isEmpty)
            let data = try XCTUnwrap(library.blob(noteID: note.id, digest: page.drawingSHA256))
            let strokes = try PKDrawing(data: data).strokes
            XCTAssertEqual(strokes.count, expected[page.index], "page \(page.index + 1)")
            drawingBytes += data.count
            for stroke in strokes {
                XCTAssertEqual(stroke.ink.inkType, .pen)
                controlPoints += stroke.path.count
                colors[stroke.rgb, default: 0] += 1
            }
            let image = try XCTUnwrap(library.blob(noteID: note.id, digest: page.imageSHA256))
            XCTAssertEqual(NotePageRenderer.decode(png: image).map { [$0.width, $0.height] }, [1434, 1855])
            if let out = ProcessInfo.processInfo.environment["BASE_NOTABILITY_OUT"], !out.isEmpty {
                try FileManager.default.createDirectory(atPath: out, withIntermediateDirectories: true)
                try image.write(to: URL(fileURLWithPath: out).appendingPathComponent("page-0\(page.index + 1).png"))
            }
        }
        // 2,170 black strokes and the two black circles; blue; white.
        XCTAssertEqual(colors, [[0, 0, 0]: 2172, [0, 111, 255]: 74, [255, 255, 255]: 51])
        print("Notability real note: \(controlPoints) control points, \(drawingBytes) bytes of drawings")

        // The two photos, at their place on the canvas moved to their page:
        // right by the canvas inset, up by the pages above.
        let inset = 716.8 * 20 / 768
        XCTAssertEqual(note.pages.map(\.pictures.count), [0, 0, 1, 1])
        let frames = note.pages.flatMap(\.pictures).map { [$0.x, $0.y, $0.width, $0.height, $0.rotation] }
        let stored = [
            [9.7086 + inset, 2076.6754 - 2 * 927.62, 650.6110, 284.1856, 0],
            [39.0728 + inset, 3301.4341 - 3 * 927.62, 626.2282, 274.0755, 0],
        ]
        for (frame, wanted) in zip(frames, stored) {
            for (value, wantedValue) in zip(frame, wanted) { XCTAssertEqual(value, wantedValue, accuracy: 0.001) }
        }
        // Each is the part of its photo Notability shows: 1379 × 602 and
        // 1346 × 590 of 2400 × 1800 pixels (the crop taken out to whole pixels).
        let sizes = note.pages.flatMap(\.pictures).map { picture in
            library.blob(noteID: note.id, digest: picture.sha256).flatMap(NotePageRenderer.decode).map { [$0.width, $0.height] }
        }
        XCTAssertEqual(sizes, [[1380, 603], [1346, 590]])

        // Importing it again finds it.
        XCTAssertTrue(try library.importNotability(folder: folder).alreadyImported)
        XCTAssertEqual(library.notes().count, 1)
    }

    func testRealNoteCurvesStayWithinATenthOfAPoint() throws {
        let folder = try realNote()
        let document = try NotabilityReader.read(folder: folder, session: NotabilityReader.session(in: folder))
        var worst = 0.0, estimated = 0.0, controls = 0
        for stroke in document.strokes {
            let fit = NotabilityCurveFitter.fit(chain: stroke.points)
            controls += fit.controls.count
            estimated = max(estimated, fit.error)
            worst = max(worst, NotabilityCurveCheck.deviation(of: NotabilityCurveCheck.strokePath(fit), from: stroke.points, fit: fit))
        }
        for shape in document.shapes {
            guard case .ellipse(let corners) = shape.geometry else { continue }
            let chain = NotabilityCurveFitter.ellipse(corners: corners)
            let fit = NotabilityCurveFitter.fit(chain: chain)
            worst = max(worst, NotabilityCurveCheck.deviation(of: NotabilityCurveCheck.strokePath(fit), from: chain, fit: fit))
        }
        print("Notability real note: worst curve deviation \(worst) points by dense sampling",
              "(\(estimated) by the fitter's estimate), \(controls) control points for",
              "\(document.strokes.reduce(0) { $0 + $1.points.count }) stored points")
        XCTAssertLessThan(worst, 0.1)
    }

    /// Repeats the measurement behind `NotabilityInk.strokeWidthScale` and
    /// `NotabilityLayout.nativeInset`: page 1 against `thumb12x.png`,
    /// Notability's own render of it.
    func testRealNoteWidthCalibration() throws {
        let folder = try realNote()
        let thumbnailData = try Data(contentsOf: folder.appendingPathComponent("thumb12x.png"))
        let thumbnail = try InkMap(try XCTUnwrap(NotePageRenderer.decode(png: thumbnailData)))
        let library = try makeLibrary()
        let note = try library.importNotability(folder: folder).note
        let page = note.pages[0]
        let drawing = try storedDrawing(page, of: note, in: library)
        // Four times the thumbnail's scale, averaged down: PencilKit draws
        // a line under a pixel wide heavier than it is.
        let scale = CGFloat(thumbnail.width) / CGFloat(page.width)
        let image = try XCTUnwrap(NotePageRenderer.image(page: page, drawing: drawing, scale: 4 * scale))
        let ours = try InkMap(image, averaging: 4)
        XCTAssertEqual(ours.width, thumbnail.width)

        // Away from the ruled lines, split into the circles' own outlines
        // (shapes) and everything else (handwriting).
        let document = try NotabilityReader.read(folder: folder, session: NotabilityReader.session(in: folder))
        let circles = document.shapes.compactMap { shape -> (x: Double, y: Double, radius: Double)? in
            guard case .ellipse(let c) = shape.geometry, c.count == 4 else { return nil }
            let inset = Double(page.width) * 20 / 768
            return ((Double(c[0].x + c[2].x) / 2 + inset) * Double(scale), Double(c[0].y + c[2].y) / 2 * Double(scale),
                    Double(abs(c[1].x - c[0].x)) / 2 * Double(scale))
        }
        let lineSpacing = page.lineSpacing * Double(scale)
        var handwriting = (ours: 0.0, theirs: 0.0), shapes = (ours: 0.0, theirs: 0.0)
        var rows = 0
        for y in 0..<min(ours.height, thumbnail.height) {
            let fromLine = abs((Double(y) + 0.5).remainder(dividingBy: lineSpacing))
            guard fromLine > 2 else { continue }
            rows += 1
            for x in 0..<ours.width {
                let onCircle = circles.contains { abs(hypot(Double(x) + 0.5 - $0.x, Double(y) + 0.5 - $0.y) - $0.radius) < 2.5 }
                if onCircle {
                    shapes.ours += ours.ink(x, y)
                    shapes.theirs += thumbnail.ink(x, y)
                } else {
                    handwriting.ours += ours.ink(x, y)
                    handwriting.theirs += thumbnail.ink(x, y)
                }
            }
        }
        print("Notability real note: ink on \(rows) rows of page 1 in px²: handwriting \(handwriting.ours) against",
              "Notability's \(handwriting.theirs) (\(handwriting.ours / handwriting.theirs)); circles \(shapes.ours)",
              "against \(shapes.theirs) (\(shapes.ours / shapes.theirs))")
        XCTAssertEqual(handwriting.ours / handwriting.theirs, 1, accuracy: 0.05)
        XCTAssertEqual(shapes.ours / shapes.theirs, 1, accuracy: 0.08)

        // The ink lies where Notability drew it: moving ours a pixel any
        // way makes the two renders agree less.
        func overlap(dx: Int, dy: Int) -> Double {
            var sum = 0.0
            for y in 2..<(min(ours.height, thumbnail.height) - 2) {
                for x in 2..<(ours.width - 2) { sum += ours.ink(x + dx, y + dy) * thumbnail.ink(x, y) }
            }
            return sum
        }
        let aligned = overlap(dx: 0, dy: 0)
        for (dx, dy) in [(1, 0), (-1, 0), (0, 1), (0, -1)] {
            XCTAssertGreaterThan(aligned, overlap(dx: dx, dy: dy) * 1.2, "moved by \(dx), \(dy)")
        }
    }
}
