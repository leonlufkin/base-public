import PencilKit
import XCTest
@testable import BaseNotes
#if canImport(UIKit)
import UIKit
#elseif canImport(AppKit)
import AppKit
#endif

/// The `base-ink` document and its conversion to and from PencilKit.
final class NoteInkCodecTests: XCTestCase {
    /// What rounding a coordinate to two decimals may move it by.
    private let coordinateStep = 0.0051
    /// Rounding to four decimals moves a value by at most 0.00005, and
    /// PencilKit, which stores a point's values compressed, by as much again
    /// when it takes the rounded value back.
    private let valueStep = 0.0001

    private func color(_ red: CGFloat, _ green: CGFloat, _ blue: CGFloat, _ alpha: CGFloat = 1) -> PKInkColor {
        #if canImport(UIKit)
        return UIColor(red: red, green: green, blue: blue, alpha: alpha)
        #else
        return NSColor(srgbRed: red, green: green, blue: blue, alpha: alpha)
        #endif
    }

    /// Points with a different value in every field at every index.
    private func points(_ count: Int, shift: Double = 0) -> [PKStrokePoint] {
        (0..<count).map { index in
            let i = Double(index)
            return PKStrokePoint(
                location: CGPoint(x: 100.126 + shift + i * 7.3, y: 220.574 + shift - i * 1.7),
                timeOffset: i * 0.0137,
                size: CGSize(width: 4.21 + Double(index % 3), height: 3.137),
                opacity: 0.85 - Double(index % 4) * 0.05,
                force: 0.4 + Double(index % 5) * 0.11,
                azimuth: 0.6 + i * 0.013,
                altitude: 1.1 - Double(index % 2) * 0.2
            )
        }
    }

    private func components(_ ink: PKInk) throws -> [CGFloat] {
        let space = try XCTUnwrap(CGColorSpace(name: CGColorSpace.sRGB))
        let converted = try XCTUnwrap(ink.color.cgColor.converted(to: space, intent: .defaultIntent, options: nil))
        return try XCTUnwrap(converted.components)
    }

    // MARK: Round trip

    func testADrawingSurvivesTheDocumentAndBack() throws {
        let inks: [PKInk.InkType] = [.pen, .pencil, .marker, .monoline, .fountainPen, .watercolor, .crayon]
        var strokes: [PKStroke] = []
        for (index, type) in inks.enumerated() {
            let shade = CGFloat(index) / 10
            let ink = PKInk(type, color: color(0.1 + shade, 0.9 - shade, 0.25, 1 - shade / 2))
            let path = PKStrokePath(
                controlPoints: points(4 + index * 3, shift: Double(index) * 11),
                creationDate: Date(timeIntervalSince1970: 1_795_000_000.123 + Double(index) * 60.001))
            let transform = index == 0 ? .identity : CGAffineTransform(
                a: 1 - CGFloat(index) * 0.05, b: 0.25, c: -0.25, d: 1 + CGFloat(index) * 0.05,
                tx: 500.126 * CGFloat(index), ty: -12.5 * CGFloat(index))
            strokes.append(PKStroke(ink: ink, path: path, transform: transform, mask: nil, randomSeed: UInt32(index) * 613_566_757 + 7))
        }
        let drawing = PKDrawing(strokes: strokes)

        let document = NoteInkCodec.document(from: drawing)
        XCTAssertEqual(
            document.strokes.map(\.ink),
            ["pen", "pencil", "marker", "monoline", "fountainPen", "watercolor", "crayon"])
        // The document that is stored is the document that is read.
        XCTAssertEqual(try NoteInkDocument(data: document.data()), document)

        let rebuilt = NoteInkCodec.drawing(from: document).strokes
        let original = drawing.strokes
        XCTAssertEqual(rebuilt.count, original.count)
        for (index, (a, b)) in zip(original, rebuilt).enumerated() {
            XCTAssertEqual(b.ink.inkType, a.ink.inkType, "stroke \(index)")
            for (was, now) in zip(try components(a.ink), try components(b.ink)) {
                XCTAssertEqual(now, was, accuracy: valueStep, "colour of stroke \(index)")
            }
            XCTAssertEqual(b.randomSeed, a.randomSeed, "stroke \(index)")
            XCTAssertEqual(
                b.path.creationDate.timeIntervalSince1970, a.path.creationDate.timeIntervalSince1970,
                accuracy: 0.0005, "stroke \(index)")
            XCTAssertEqual(b.transform.a, a.transform.a, accuracy: valueStep)
            XCTAssertEqual(b.transform.b, a.transform.b, accuracy: valueStep)
            XCTAssertEqual(b.transform.c, a.transform.c, accuracy: valueStep)
            XCTAssertEqual(b.transform.d, a.transform.d, accuracy: valueStep)
            XCTAssertEqual(b.transform.tx, a.transform.tx, accuracy: coordinateStep)
            XCTAssertEqual(b.transform.ty, a.transform.ty, accuracy: coordinateStep)
            XCTAssertNil(b.mask)
            XCTAssertEqual(b.path.count, a.path.count, "stroke \(index)")
            for (p, q) in zip(a.path, b.path) {
                XCTAssertEqual(q.location.x, p.location.x, accuracy: coordinateStep)
                XCTAssertEqual(q.location.y, p.location.y, accuracy: coordinateStep)
                XCTAssertEqual(q.timeOffset, p.timeOffset, accuracy: valueStep)
                XCTAssertEqual(q.size.width, p.size.width, accuracy: valueStep)
                XCTAssertEqual(q.size.height, p.size.height, accuracy: valueStep)
                XCTAssertEqual(q.opacity, p.opacity, accuracy: valueStep)
                XCTAssertEqual(q.force, p.force, accuracy: valueStep)
                XCTAssertEqual(q.azimuth, p.azimuth, accuracy: valueStep)
                XCTAssertEqual(q.altitude, p.altitude, accuracy: valueStep)
            }
        }
        // The first stroke has no transform, and the document says nothing of one.
        XCTAssertNil(document.strokes.first?.transform)
        XCTAssertNotNil(document.strokes.last?.transform)
    }

    /// PencilKit keeps some of a point's values in steps and rounds them
    /// down, so a value the document rounded could come back a whole step
    /// lower. Many points, every field anywhere in its range.
    func testEveryPointValueComesBackWithinTheDocumentsRounding() throws {
        var state: UInt64 = 0x9E37_79B9_7F4A_7C15
        func next(_ range: ClosedRange<Double>) -> Double {
            state = state &* 6_364_136_223_846_793_005 &+ 1_442_695_040_888_963_407
            let unit = Double(state >> 11) / Double(1 << 53)
            return range.lowerBound + (range.upperBound - range.lowerBound) * unit
        }
        let made = (0..<4_000).map { _ -> PKStrokePoint in
            let width = next(0.5...30)
            return PKStrokePoint(
                location: CGPoint(x: next(-2_000...6_000), y: next(-2_000...6_000)),
                timeOffset: next(0...20),
                size: CGSize(width: width, height: width * next(0.2...3)),
                opacity: next(0...1), force: next(0...2), azimuth: next(-3.1...3.1), altitude: next(0...1.57))
        }
        let stroke = PKStroke(
            ink: PKInk(.fountainPen, color: color(0, 0, 0)),
            path: PKStrokePath(controlPoints: made, creationDate: Date(timeIntervalSince1970: 1_795_000_000)))
        let drawing = PKDrawing(strokes: [stroke])
        let original = try XCTUnwrap(drawing.strokes.first)
        let document = NoteInkCodec.document(from: drawing)
        let rebuiltDrawing = NoteInkCodec.drawing(from: document)
        let rebuilt = try XCTUnwrap(rebuiltDrawing.strokes.first)
        XCTAssertEqual(rebuilt.path.count, original.path.count)
        var worst = [Double](repeating: 0, count: 9)
        for (p, q) in zip(original.path, rebuilt.path) {
            // PencilKit keeps a height as a share of the width, so what
            // rounding moves the width by, the height moves by in proportion.
            let aspect = max(1, Double(p.size.height / p.size.width))
            let differences: [Double] = [
                Double(q.location.x - p.location.x), Double(q.location.y - p.location.y),
                q.timeOffset - p.timeOffset,
                Double(q.size.width - p.size.width), Double(q.size.height - p.size.height) / aspect,
                Double(q.opacity - p.opacity), Double(q.force - p.force),
                Double(q.azimuth - p.azimuth), Double(q.altitude - p.altitude),
            ]
            for (index, difference) in differences.enumerated() { worst[index] = max(worst[index], abs(difference)) }
        }
        let names = ["x", "y", "timeOffset", "width", "height", "opacity", "force", "azimuth", "altitude"]
        for (index, (name, difference)) in zip(names, worst).enumerated() {
            XCTAssertLessThanOrEqual(difference, index < 2 ? coordinateStep : valueStep, name)
        }
        // And there they stay. The rebuilt drawing's document differs from
        // the first only in heights, by what the width's rounding moved
        // them; from then on a page converted back and forth does not drift.
        let settled = NoteInkCodec.document(from: rebuiltDrawing)
        for (was, now) in zip(document.strokes.first?.points ?? [], settled.strokes.first?.points ?? []) {
            var same = now
            same.height = was.height
            XCTAssertEqual(same, was)
        }
        XCTAssertEqual(NoteInkCodec.document(from: NoteInkCodec.drawing(from: settled)), settled)
    }

    func testTheSameDrawingGivesTheSameDocument() throws {
        let path = PKStrokePath(controlPoints: points(6), creationDate: Date(timeIntervalSince1970: 1_795_000_000))
        // Two strokes alike in everything: each still gets an identifier of its own.
        let stroke = PKStroke(ink: PKInk(.pen, color: color(0, 0, 0)), path: path, transform: .identity, mask: nil, randomSeed: 3)
        let drawing = PKDrawing(strokes: [stroke, stroke])
        let first = NoteInkCodec.document(from: drawing)
        XCTAssertEqual(NoteInkCodec.document(from: drawing).data(), first.data())
        XCTAssertEqual(Set(first.strokes.map(\.id)).count, 2)
        XCTAssertTrue(first.strokes.allSatisfy { NoteID.isValid($0.id) })
    }

    // MARK: The stored form

    func testTheDocumentIsTheSpecifiedJSONByteForByte() throws {
        func point(_ x: CGFloat, _ y: CGFloat, _ time: TimeInterval) -> PKStrokePoint {
            PKStrokePoint(
                location: CGPoint(x: x, y: y), timeOffset: time, size: CGSize(width: 4, height: 4),
                opacity: 1, force: 1, azimuth: 0, altitude: .pi / 2)
        }
        let pen = PKStroke(
            ink: PKInk(.pen, color: color(0, 0, 0)),
            path: PKStrokePath(
                controlPoints: [point(120.5, 88.25, 0), point(130.25, 90, 0.05)],
                creationDate: Date(timeIntervalSince1970: 1_795_000_000)),
            transform: .identity, mask: nil, randomSeed: 7)
        let marker = PKStroke(
            ink: PKInk(.marker, color: color(1, 0.5, 0.25, 0.5)),
            path: PKStrokePath(
                controlPoints: [point(-3, 0.125, 0), point(8, 16, 0.25), point(12, 24.5, 0.5)],
                creationDate: Date(timeIntervalSince1970: 1_795_000_001.5)),
            transform: CGAffineTransform(translationX: 10, y: 20.5), mask: nil, randomSeed: 4_000_000_000)
        let document = NoteInkCodec.document(from: PKDrawing(strokes: [pen, marker]))
        let ids = document.strokes.map(\.id)
        XCTAssertEqual(ids.count, 2)
        let expected = """
        {"format":"base-ink","version":1,"strokes":[\
        {"id":"\(ids.first ?? "")","ink":"pen","color":[0,0,0,1],"created":1795000000000,\
        "points":[120.5,88.25,0,4,4,1,1,0,1.5708,130.25,90,0.05,4,4,1,1,0,1.5708],"seed":7},\
        {"id":"\(ids.last ?? "")","ink":"marker","color":[1,0.5,0.25,0.5],"created":1795000001500,\
        "points":[-3,0.13,0,4,4,1,1,0,1.5708,8,16,0.25,4,4,1,1,0,1.5708,12,24.5,0.5,4,4,1,1,0,1.5708],\
        "transform":[1,0,0,1,10,20.5],"seed":4000000000}]}
        """
        XCTAssertEqual(String(decoding: document.data(), as: UTF8.self), expected)
    }

    func testOptionalFieldsAndRoundingAreWrittenAsSpecified() throws {
        let stroke = NoteInkDocument.Stroke(
            id: "8c1f0b7e-3d0a-4e0f-9b1a-2f6f5d1c7a10", ink: "new \"ink\"\n",
            color: .init(red: 0.123456, green: 1, blue: 0, alpha: 0.99996),
            created: -1,
            points: [.init(x: 1.006, y: -0.004, timeOffset: 0.00004, width: 2.50006, height: 1e-9, opacity: 1, force: 0.5, azimuth: -0.00001, altitude: 1.570796)],
            transform: .init(a: 0.70711, b: 0.70711, c: -0.70711, d: 0.70711, tx: 3.14159, ty: -2.5),
            ranges: [.init(from: 0, to: 1.5), .init(from: 3.00004, to: 4)]
        )
        let text = String(decoding: NoteInkDocument(strokes: [stroke]).data(), as: UTF8.self)
        XCTAssertEqual(text, """
        {"format":"base-ink","version":1,"strokes":[\
        {"id":"8c1f0b7e-3d0a-4e0f-9b1a-2f6f5d1c7a10","ink":"new \\"ink\\"\\u000a","color":[0.1235,1,0,1],"created":-1,\
        "points":[1.01,0,0,2.5001,0,1,0.5,0,1.5708],\
        "transform":[0.7071,0.7071,-0.7071,0.7071,3.14,-2.5],"ranges":[[0,1.5],[3,4]]}]}
        """)
        // What was written is a document, and JSONEncoder's form of one reads back the same.
        let read = try NoteInkDocument(data: Data(text.utf8))
        XCTAssertEqual(read.strokes.first?.ink, stroke.ink)
        XCTAssertNil(read.strokes.first?.seed)
        XCTAssertEqual(try NoteInkDocument(data: JSONEncoder().encode(read)), read)
    }

    // MARK: Documents from elsewhere

    func testADocumentAuthoredElsewhereBuildsADrawing() throws {
        // Spaced and ordered as another writer might: no seed, an ink name
        // from the future, ranges, a key this build does not know.
        let json = """
        {
          "version": 1,
          "strokes": [
            {
              "points": [10,10,0,4,4,1,1,0,1.5708, 20,10,0.01,4,4,1,1,0,1.5708, 30,10,0.02,4,4,1,1,0,1.5708,
                         40,10,0.03,4,4,1,1,0,1.5708, 50,10,0.04,4,4,1,1,0,1.5708, 60,10,0.05,4,4,1,1,0,1.5708],
              "ranges": [[3, 5], [0, 1.5]],
              "created": 1795000000000,
              "color": [0.1, 0.2, 0.3, 1],
              "ink": "airbrush",
              "id": "8c1f0b7e-3d0a-4e0f-9b1a-2f6f5d1c7a10",
              "pressureCurve": {"kind": "soft"}
            },
            {
              "id": "0b0f2a53-6a4f-4f0e-8d0f-0d6a3a3b9c11",
              "ink": "pencil",
              "color": [1, 0, 0, 0.5],
              "created": 1.7950000005e12,
              "points": [5.5, 6.25, 0, 3, 3, 1, 0.5, 0, 1.2, 9, 12, 0.1, 3, 3, 1, 0.5, 0, 1.2],
              "transform": [1, 0, 0, 1, 100, 200],
              "seed": null
            }
          ],
          "format": "base-ink"
        }
        """
        let document = try NoteInkDocument(data: Data(json.utf8))
        XCTAssertEqual(document.strokes.map(\.points.count), [6, 2])
        XCTAssertEqual(document.strokes.last?.created, 1_795_000_000_500)
        XCTAssertNil(document.strokes.last?.seed)

        let strokes = NoteInkCodec.drawing(from: document).strokes
        // The erased stroke shows as its two visible stretches, in order.
        XCTAssertEqual(strokes.count, 3)
        guard strokes.count == 3 else { return }
        let (head, tail, pencil) = (strokes[0], strokes[1], strokes[2])
        XCTAssertEqual(head.ink.inkType, .pen, "an unknown ink draws as the pen")
        XCTAssertEqual(tail.ink.inkType, .pen)
        for (path, expected) in [(head.path, [10.0, 20, 25]), (tail.path, [40.0, 50, 60])] {
            XCTAssertEqual(path.count, expected.count)
            for (point, x) in zip(path, expected) {
                XCTAssertEqual(Double(point.location.x), x, accuracy: 0.001)
                XCTAssertEqual(Double(point.location.y), 10, accuracy: 0.001)
            }
        }
        XCTAssertEqual(head.path.creationDate, Date(timeIntervalSince1970: 1_795_000_000))
        // No seed in the document: one that depends only on the stroke.
        XCTAssertEqual(head.randomSeed, tail.randomSeed)
        XCTAssertEqual(NoteInkCodec.drawing(from: document).strokes.map(\.randomSeed), strokes.map(\.randomSeed))

        XCTAssertEqual(pencil.ink.inkType, .pencil)
        XCTAssertEqual(pencil.transform, CGAffineTransform(translationX: 100, y: 200))
        XCTAssertEqual(pencil.path.count, 2)
        XCTAssertEqual(pencil.path.first?.location, CGPoint(x: 5.5, y: 6.25))
        for (component, expected) in zip(try components(pencil.ink), [1, 0, 0, 0.5]) {
            XCTAssertEqual(Double(component), expected, accuracy: 0.0001)
        }
        XCTAssertEqual(pencil.renderBounds.intersects(CGRect(x: 100, y: 200, width: 20, height: 20)), true)
    }

    func testAStrokeKeepsTheIdentifierAnotherClientGaveIt() throws {
        let authored = NoteInkDocument(strokes: [
            .init(id: "0b0f2a53-6a4f-4f0e-8d0f-0d6a3a3b9c11", ink: "pen", color: .init(red: 0, green: 0, blue: 0),
                  created: 1_795_000_000_000,
                  points: [.init(x: 5.5, y: 6.25, width: 3, height: 3), .init(x: 9, y: 12, timeOffset: 0.1, width: 3, height: 3)]),
            .init(id: "8c1f0b7e-3d0a-4e0f-9b1a-2f6f5d1c7a10", ink: "marker", color: .init(red: 1, green: 1, blue: 0),
                  created: 1_795_000_000_000,
                  points: [.init(x: 50, y: 60, width: 8, height: 8), .init(x: 90, y: 60, timeOffset: 0.1, width: 8, height: 8)],
                  seed: 99),
        ])
        var strokes = NoteInkCodec.drawing(from: authored).strokes
        // The page is edited on the iPad: a stroke is added between the two.
        let added = PKStroke(
            ink: PKInk(.pen, color: color(0, 0, 1)),
            path: PKStrokePath(controlPoints: points(5), creationDate: Date(timeIntervalSince1970: 1_795_000_100)))
        strokes.insert(added, at: 1)
        let edited = NoteInkCodec.document(from: PKDrawing(strokes: strokes), keepingIdentifiersOf: authored)
        XCTAssertEqual(edited.strokes.count, 3)
        XCTAssertEqual(edited.strokes.first?.id, authored.strokes.first?.id)
        XCTAssertEqual(edited.strokes.last?.id, authored.strokes.last?.id)
        XCTAssertEqual(Set(edited.strokes.map(\.id)).count, 3)
        XCTAssertTrue(edited.strokes.allSatisfy { NoteID.isValid($0.id) })
    }

    // MARK: Erased strokes

    func testAnErasedStrokeIsExportedWithItsVisibleRanges() throws {
        let line = (0...10).map { step in
            PKStrokePoint(
                location: CGPoint(x: 100 + CGFloat(step) * 20, y: 200), timeOffset: TimeInterval(step) * 0.01,
                size: CGSize(width: 6, height: 6), opacity: 1, force: 1, azimuth: 0, altitude: .pi / 2)
        }
        let path = PKStrokePath(controlPoints: line, creationDate: Date(timeIntervalSince1970: 1_795_000_000))
        let ink = PKInk(.pen, color: color(0, 0, 0))
        // What is left of a stroke after its right half was erased.
        let half = PKStroke(
            ink: ink, path: path, transform: .identity,
            mask: PKBezierPath(rect: CGRect(x: 90, y: 150, width: 110, height: 100)), randomSeed: 1)
        try XCTSkipIf(half.maskedPathRanges.isEmpty, "PencilKit computes no ranges for a mask here")
        // A mask PencilKit finds no part of the path under.
        let unusable = PKStroke(
            ink: ink, path: path, transform: .identity,
            mask: PKBezierPath(rect: CGRect(x: 5_000, y: 5_000, width: 10, height: 10)), randomSeed: 2)
        XCTAssertEqual(unusable.maskedPathRanges, [])

        let document = NoteInkCodec.document(from: PKDrawing(strokes: [half, unusable]))
        XCTAssertEqual(document.strokes.count, 2, "a stroke whose mask yields no range is kept")
        let ranges = try XCTUnwrap(document.strokes.first?.ranges)
        XCTAssertEqual(ranges.count, 1)
        XCTAssertEqual(ranges.first?.from ?? -1, 0, accuracy: 0.01)
        XCTAssertEqual(ranges.first?.to ?? -1, 5, accuracy: 0.1)
        XCTAssertEqual(document.strokes.first?.points.count, 11, "the path stays whole")
        XCTAssertNil(document.strokes.last?.ranges, "and is exported as fully visible")

        // Built again, the half stroke ends where it was cut.
        let rebuilt = NoteInkCodec.drawing(from: document).strokes
        XCTAssertEqual(rebuilt.count, 2)
        XCTAssertEqual(Double(rebuilt.first?.path.last?.location.x ?? 0), 200, accuracy: 2)
        XCTAssertEqual(rebuilt.last?.path.count, 11)
    }

    // MARK: Hostile documents

    private func stroke(points: String, extra: String = "") -> String {
        """
        {"id":"8c1f0b7e-3d0a-4e0f-9b1a-2f6f5d1c7a10","ink":"pen","color":[0,0,0,1],"created":0,"points":[\(points)]\(extra)}
        """
    }

    private func document(_ strokes: String) -> Data {
        Data("{\"format\":\"base-ink\",\"version\":1,\"strokes\":[\(strokes)]}".utf8)
    }

    func testMalformedDocumentsAreRefused() throws {
        let nine = "1,2,0,4,4,1,1,0,1.5"
        // The well-formed one these are variations of.
        XCTAssertEqual(try NoteInkDocument(data: document(stroke(points: nine))).strokes.count, 1)

        let malformed: [(String, Data)] = [
            ("empty", Data()),
            ("not JSON", Data("base-ink".utf8)),
            ("truncated", Data("{\"format\":\"base-ink\",\"version\":1,\"strokes\":[".utf8)),
            ("an array", Data("[]".utf8)),
            ("no strokes", Data("{\"format\":\"base-ink\",\"version\":1}".utf8)),
            ("strokes not a list", Data("{\"format\":\"base-ink\",\"version\":1,\"strokes\":{}}".utf8)),
            ("a stroke that is a number", document("7")),
            ("eight numbers", document(stroke(points: "1,2,0,4,4,1,1,0"))),
            ("ten numbers", document(stroke(points: nine + ",3"))),
            ("a string among the points", document(stroke(points: "1,2,0,4,4,1,1,0,\"1.5\""))),
            ("null among the points", document(stroke(points: "1,2,0,4,4,1,1,0,null"))),
            ("a number too large for a double", document(stroke(points: "1e999,2,0,4,4,1,1,0,1.5"))),
            ("points not a list", document("{\"id\":\"8c1f0b7e-3d0a-4e0f-9b1a-2f6f5d1c7a10\",\"ink\":\"pen\",\"color\":[0,0,0,1],\"created\":0,\"points\":{}}")),
            ("no id", document("{\"ink\":\"pen\",\"color\":[0,0,0,1],\"created\":0,\"points\":[]}")),
            ("an id that is a path", document("{\"id\":\"../../etc/passwd\",\"ink\":\"pen\",\"color\":[0,0,0,1],\"created\":0,\"points\":[]}")),
            ("an uppercase id", document("{\"id\":\"8C1F0B7E-3D0A-4E0F-9B1A-2F6F5D1C7A10\",\"ink\":\"pen\",\"color\":[0,0,0,1],\"created\":0,\"points\":[]}")),
            ("an endless ink name", document("{\"id\":\"8c1f0b7e-3d0a-4e0f-9b1a-2f6f5d1c7a10\",\"ink\":\"\(String(repeating: "x", count: 65))\",\"color\":[0,0,0,1],\"created\":0,\"points\":[]}")),
            ("three colour components", document("{\"id\":\"8c1f0b7e-3d0a-4e0f-9b1a-2f6f5d1c7a10\",\"ink\":\"pen\",\"color\":[0,0,0],\"created\":0,\"points\":[]}")),
            ("five colour components", document("{\"id\":\"8c1f0b7e-3d0a-4e0f-9b1a-2f6f5d1c7a10\",\"ink\":\"pen\",\"color\":[0,0,0,1,1],\"created\":0,\"points\":[]}")),
            ("a creation time out of range", document("{\"id\":\"8c1f0b7e-3d0a-4e0f-9b1a-2f6f5d1c7a10\",\"ink\":\"pen\",\"color\":[0,0,0,1],\"created\":1e300,\"points\":[]}")),
            ("five transform numbers", document(stroke(points: nine, extra: ",\"transform\":[1,0,0,1,0]"))),
            ("a transform that is a string", document(stroke(points: nine, extra: ",\"transform\":\"identity\""))),
            ("a negative seed", document(stroke(points: nine, extra: ",\"seed\":-1"))),
            ("a seed beyond 32 bits", document(stroke(points: nine, extra: ",\"seed\":4294967296"))),
            ("a range of one number", document(stroke(points: nine, extra: ",\"ranges\":[[0]]"))),
            ("a range of three numbers", document(stroke(points: nine, extra: ",\"ranges\":[[0,1,2]]"))),
            ("ranges that are numbers", document(stroke(points: nine, extra: ",\"ranges\":[0,1]"))),
            ("too many ranges", document(stroke(
                points: nine,
                extra: ",\"ranges\":[\(Array(repeating: "[0,1]", count: NoteInkLimits.maximumRangesPerStroke + 1).joined(separator: ","))]"))),
            ("nesting without end", Data((String(repeating: "[", count: 100_000)).utf8)),
        ]
        for (name, data) in malformed {
            XCTAssertThrowsError(try NoteInkDocument(data: data), name) { error in
                XCTAssertTrue(error is NoteInkError, "\(name): \(error)")
            }
        }

        // Another format, or a version from the future, says so.
        for (format, version) in [("base-ink", 2), ("base-ink", 0), ("svg", 1)] {
            let data = Data("{\"format\":\"\(format)\",\"version\":\(version),\"strokes\":[]}".utf8)
            XCTAssertThrowsError(try NoteInkDocument(data: data)) { error in
                XCTAssertEqual(error as? NoteInkError, .unsupported(format: format, version: version))
            }
        }
    }

    func testADocumentIsBoundedBeforeItIsKept() throws {
        // Larger than a blob may be: refused before it is parsed.
        let oversized = Data(count: NoteInkLimits.maximumDocumentBytes + 1)
        XCTAssertThrowsError(try NoteInkDocument(data: oversized)) { error in
            XCTAssertEqual(error as? NoteInkError, .tooLarge(bytes: oversized.count))
        }
        XCTAssertLessThanOrEqual(NoteInkLimits.maximumDocumentBytes, NoteLimits.maximumBlobBytes)
        // More strokes than a page holds.
        let empty = stroke(points: "")
        let crowd = Array(repeating: empty, count: NoteInkLimits.maximumStrokes + 1).joined(separator: ",")
        XCTAssertThrowsError(try NoteInkDocument(data: document(crowd))) { XCTAssertTrue($0 is NoteInkError) }
        XCTAssertEqual(
            try NoteInkDocument(data: document(Array(repeating: empty, count: 50).joined(separator: ","))).strokes.count, 50)
        // More points than a stroke holds.
        let numbers = String(repeating: "0,", count: (NoteInkLimits.maximumPointsPerStroke + 1) * 9).dropLast()
        XCTAssertThrowsError(try NoteInkDocument(data: document(stroke(points: String(numbers))))) {
            XCTAssertTrue($0 is NoteInkError)
        }

        // What no reader would accept is not stored as a page's ink.
        let point = NoteInkDocument.Point(x: 1, y: 2, width: 4, height: 4, altitude: 1.5)
        func strokes(_ count: Int, points: Int) -> NoteInkDocument {
            NoteInkDocument(strokes: Array(repeating: .init(
                id: "8c1f0b7e-3d0a-4e0f-9b1a-2f6f5d1c7a10", ink: "pen", color: .init(red: 0, green: 0, blue: 0),
                created: 0, points: Array(repeating: point, count: points)), count: count))
        }
        XCTAssertNil(strokes(NoteInkLimits.maximumStrokes + 1, points: 0).blobData())
        XCTAssertNil(strokes(1, points: NoteInkLimits.maximumPointsPerStroke + 1).blobData())
        let fits = strokes(3, points: 5)
        XCTAssertEqual(fits.blobData(), fits.data())
        XCTAssertEqual(try NoteInkDocument(data: try XCTUnwrap(fits.blobData())), fits)
    }

    func testADocumentBuiltInMemoryCannotTrapTheConversion() throws {
        let wild = NoteInkDocument.Point(
            x: .nan, y: .infinity, timeOffset: -.infinity, width: 1e300, height: -5,
            opacity: .nan, force: -1e300, azimuth: .infinity, altitude: .nan)
        let fine = NoteInkDocument.Point(x: 10, y: 10, width: 4, height: 4)
        let far = NoteInkDocument.Point(x: 1e300, y: -1e300, timeOffset: 1e300, width: 4, height: 4)
        func stroke(
            _ points: [NoteInkDocument.Point], transform: NoteInkDocument.Transform? = nil,
            ranges: [NoteInkDocument.Span]? = nil, created: Int64 = 0
        ) -> NoteInkDocument.Stroke {
            .init(id: "not an id", ink: String(repeating: "ink", count: 1000),
                  color: .init(red: .nan, green: 7, blue: -3, alpha: .infinity),
                  created: created, points: points, transform: transform, seed: nil, ranges: ranges)
        }
        let document = NoteInkDocument(strokes: [
            stroke([]),
            stroke([wild]),
            stroke([wild, far, fine], created: .max),
            stroke([fine, fine, fine], transform: .init(a: 0, b: 0, c: 0, d: 0, tx: .nan, ty: 0), created: .min),
            stroke([fine, fine], transform: .init(a: .infinity, b: 0, c: 0, d: 1, tx: 0, ty: 0)),
            stroke([fine, fine], transform: .init(a: 1e300, b: 0, c: 0, d: 1e300, tx: 1e300, ty: -1e300)),
            stroke([fine, far, fine], ranges: [
                .init(from: .nan, to: 1), .init(from: -1e300, to: 1e300), .init(from: 2, to: 1),
                .init(from: 0.5, to: 0.5), .init(from: 7, to: 9),
            ]),
            stroke([fine, fine, fine], ranges: []),
            stroke([fine], ranges: [.init(from: 0, to: 0)]),
        ])
        let drawing = NoteInkCodec.drawing(from: document)
        // The stroke without points is left out; so is the one nothing shows of.
        XCTAssertEqual(drawing.strokes.count, 7)
        XCTAssertTrue(drawing.strokes.allSatisfy { $0.path.count > 0 })
        for stroke in drawing.strokes {
            for point in stroke.path {
                XCTAssertTrue(point.location.x.isFinite && point.location.y.isFinite)
                XCTAssertTrue(point.size.width.isFinite && point.size.height.isFinite)
            }
            XCTAssertTrue([stroke.transform.a, stroke.transform.d, stroke.transform.tx, stroke.transform.ty].allSatisfy(\.isFinite))
        }
        // PencilKit stores and draws it, and it goes back into a document.
        XCTAssertFalse(drawing.dataRepresentation().isEmpty)
        _ = drawing.image(from: CGRect(x: 0, y: 0, width: 64, height: 64), scale: 1)
        let again = NoteInkCodec.document(from: drawing)
        XCTAssertEqual(again.strokes.count, 7)
        XCTAssertNoThrow(try NoteInkDocument(data: again.data()))
        // Written as it is, wild values and all, it is still JSON.
        XCTAssertNoThrow(try JSONSerialization.jsonObject(with: document.data()))
    }

    func testInkNamesArePencilKits() {
        let names = ["pen", "pencil", "marker", "monoline", "fountainPen", "watercolor", "crayon"]
        let types: [PKInk.InkType] = [.pen, .pencil, .marker, .monoline, .fountainPen, .watercolor, .crayon]
        XCTAssertEqual(types.map(NoteInkCodec.inkName(of:)), names)
        XCTAssertEqual(names.map(NoteInkCodec.inkType(named:)), types)
        for unknown in ["", "Pen", "airbrush", "com.apple.ink.pencil", "pen\u{0}"] {
            XCTAssertEqual(NoteInkCodec.inkType(named: unknown), .pen, unknown)
        }
        // An ink newer than this build's list is the one PencilKit has, or the pen.
        let reed = NoteInkCodec.inkType(named: "reed")
        XCTAssertEqual(NoteInkCodec.inkName(of: reed), reed == .pen ? "pen" : "reed")
    }
}

#if canImport(UIKit)
private typealias PKBezierPath = UIBezierPath
#else
private typealias PKBezierPath = NSBezierPath
#endif
