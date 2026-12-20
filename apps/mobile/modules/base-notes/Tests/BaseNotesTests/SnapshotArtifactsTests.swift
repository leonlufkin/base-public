#if canImport(AppKit)
import AppKit
import PencilKit
import SwiftUI
import XCTest
@testable import BaseNotes

/// Writes pictures of the notes feature for a person to look at. Runs only
/// when `BASE_SNAPSHOT_DIR` names the directory to write into; it asserts
/// that each file is a real PNG, not what the pixels are.
@MainActor
final class SnapshotArtifactsTests: XCTestCase {
    private var directory: URL!
    private var manifest: [String] = []

    override func setUp() async throws {
        guard let path = ProcessInfo.processInfo.environment["BASE_SNAPSHOT_DIR"], !path.isEmpty else {
            throw XCTSkip("Set BASE_SNAPSHOT_DIR to a directory to receive the snapshot images.")
        }
        directory = URL(fileURLWithPath: path, isDirectory: true)
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
        manifest = []
    }

    // MARK: Ink

    private static let ink = PKInk(.pen, color: NSColor(srgbRed: 0.05, green: 0.13, blue: 0.48, alpha: 1))

    /// One pen stroke through `points`, given in units of `scale` from
    /// `origin`, with the slight width variation of a hand-held pen.
    private func stroke(_ points: [(CGFloat, CGFloat)], origin: CGPoint, scale: CGFloat, width: CGFloat = 3.6) -> PKStroke {
        // Points between the corners give the spline something to round.
        var dense: [CGPoint] = []
        for (a, b) in zip(points, points.dropFirst()) {
            for step in 0..<4 {
                let t = CGFloat(step) / 4
                dense.append(CGPoint(
                    x: origin.x + (a.0 + (b.0 - a.0) * t) * scale,
                    y: origin.y + (a.1 + (b.1 - a.1) * t) * scale
                ))
            }
        }
        if let last = points.last {
            dense.append(CGPoint(x: origin.x + last.0 * scale, y: origin.y + last.1 * scale))
        }
        let control = dense.enumerated().map { index, point -> PKStrokePoint in
            let size = width * (0.85 + 0.3 * abs(sin(CGFloat(index) * 0.7)))
            return PKStrokePoint(
                location: point, timeOffset: TimeInterval(index) * 0.012,
                size: CGSize(width: size, height: size), opacity: 1, force: 1, azimuth: 0, altitude: .pi / 2
            )
        }
        return PKStroke(ink: Self.ink, path: PKStrokePath(controlPoints: control, creationDate: Date(timeIntervalSince1970: 0)))
    }

    private func circle(center: (CGFloat, CGFloat), radius: CGFloat, turns: CGFloat = 1.05) -> [(CGFloat, CGFloat)] {
        (0...14).map { step in
            let angle = -CGFloat.pi / 2 + turns * 2 * .pi * CGFloat(step) / 14
            return (center.0 + radius * cos(angle), center.1 + radius * sin(angle))
        }
    }

    /// The word "hello", an underline and a small box-arrow-circle sketch.
    private func handwriting() -> PKDrawing {
        let letters: [[(CGFloat, CGFloat)]] = [
            [(0, 0), (0.02, 1), (0.02, 0.66), (0.18, 0.5), (0.34, 0.55), (0.4, 0.72), (0.42, 1)],
            [(0, 0.76), (0.38, 0.74), (0.36, 0.58), (0.2, 0.5), (0.05, 0.6), (0, 0.8), (0.1, 0.96), (0.27, 1), (0.42, 0.9)],
            [(0.04, 0), (0, 0.5), (0.02, 0.9), (0.1, 1)],
            [(0.04, 0), (0, 0.5), (0.02, 0.9), (0.1, 1)],
            circle(center: (0.22, 0.76), radius: 0.22),
        ]
        let advances: [CGFloat] = [0.62, 0.62, 0.3, 0.3, 0.6]
        var strokes: [PKStroke] = []
        var x: CGFloat = 110
        for (letter, advance) in zip(letters, advances) {
            strokes.append(stroke(letter, origin: CGPoint(x: x, y: 150), scale: 120, width: 4.2))
            x += advance * 120
        }
        strokes.append(stroke(
            [(0, 0), (0.25, 0.04), (0.5, -0.02), (0.75, 0.03), (1, 0)],
            origin: CGPoint(x: 105, y: 296), scale: 300
        ))
        // A box, an arrow and a circle: "note -> agent".
        strokes.append(stroke([(0, 0), (1, 0.02), (1, 0.62), (0.02, 0.6), (0, 0)], origin: CGPoint(x: 120, y: 420), scale: 170))
        strokes.append(stroke([(0, 0), (1, 0)], origin: CGPoint(x: 310, y: 472), scale: 130))
        strokes.append(stroke([(0.8, -0.12), (1, 0), (0.8, 0.12)], origin: CGPoint(x: 310, y: 472), scale: 130))
        strokes.append(stroke(circle(center: (0.5, 0.5), radius: 0.5), origin: CGPoint(x: 462, y: 414), scale: 116))
        strokes.append(stroke([(0, 0.5), (0.3, 0.9), (1, 0)], origin: CGPoint(x: 496, y: 448), scale: 48))
        return PKDrawing(strokes: strokes)
    }

    // MARK: Files

    private func write(_ image: CGImage, as name: String, note: String) throws {
        let data = try XCTUnwrap(NotePageRenderer.pngData(image), name)
        try data.write(to: directory.appendingPathComponent(name))
        let decoded = try XCTUnwrap(NotePageRenderer.decode(png: data), "\(name) is not a decodable PNG")
        XCTAssertGreaterThan(data.count, 2_000, "\(name) is too small to show anything")
        manifest.append("\(name)\t\(decoded.width)x\(decoded.height)\t\(data.count) bytes\t\(note)")
    }

    /// Share of sampled pixels that differ from the top-left pixel: near
    /// zero for a blank or single-colour picture.
    private func variety(_ image: CGImage) -> Double {
        let (width, height) = (image.width, image.height)
        var bytes = [UInt8](repeating: 0, count: width * height * 4)
        guard let context = CGContext(
            data: &bytes, width: width, height: height, bitsPerComponent: 8, bytesPerRow: width * 4,
            space: CGColorSpace(name: CGColorSpace.sRGB)!, bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue
        ) else { return 0 }
        context.draw(image, in: CGRect(x: 0, y: 0, width: width, height: height))
        var different = 0
        var sampled = 0
        for y in stride(from: 0, to: height, by: 7) {
            for x in stride(from: 0, to: width, by: 7) {
                let i = (y * width + x) * 4
                sampled += 1
                if abs(Int(bytes[i]) - Int(bytes[0])) + abs(Int(bytes[i + 1]) - Int(bytes[1]))
                    + abs(Int(bytes[i + 2]) - Int(bytes[2])) > 24 { different += 1 }
            }
        }
        return sampled == 0 ? 0 : Double(different) / Double(sampled)
    }

    /// Each test lists what it wrote in a file of its own.
    private func finish(_ name: String) throws {
        let text = manifest.joined(separator: "\n") + "\n"
        try text.write(to: directory.appendingPathComponent(name), atomically: true, encoding: .utf8)
        print("SNAPSHOTS in \(directory.path)\n\(text)")
    }

    // MARK: Pages

    func testPageImages() throws {
        let drawing = handwriting()
        for paper in PaperStyle.allCases {
            let page = NotePage(paper: paper)
            let image = try XCTUnwrap(NotePageRenderer.image(page: page, drawing: drawing))
            try write(image, as: "page-\(paper.rawValue).png", note: "NotePageRenderer, export scale \(NotePageRenderer.pageScale)")
        }
        let thumbnail = try XCTUnwrap(NotePageRenderer.thumbnail(page: NotePage(paper: .ruled), drawing: drawing))
        try write(thumbnail, as: "thumbnail.png", note: "NotePageRenderer thumbnail of the ruled page")
        try finish("manifest-pages.txt")
    }

    // MARK: Views

    private final class Targets: NoteHandoffTargets {
        func handoffSessions() async -> [NoteHandoffSession] {
            [
                NoteHandoffSession(id: "chat-parser", name: "parser-refactor", host: "mini"),
                NoteHandoffSession(id: "chat-paper", name: "paper-draft", host: "mini"),
            ]
        }

        func handoffHosts() async -> [NoteHandoffHost] {
            [NoteHandoffHost(id: "mini", name: "Mac Mini", defaultDirectory: "~/src")]
        }
    }

    /// A library of three notes with rendered pages, synced to a fake daemon.
    private func makeEnvironment() async throws -> (NotesEnvironment, [Note]) {
        let root = makeTemporaryRoot(self)
        let daemon = FakeDaemon()
        let environment = NotesEnvironment(
            libraryRoot: root, deviceName: "Snapshot Mac",
            syncHost: { "mini" }, transport: { _ in daemon },
            dictation: nil, handoffTargets: Targets(), openChat: { _ in }
        )
        let library = try environment.library.get()
        let drawing = handwriting()
        let specs: [(String, PaperStyle, String, String)] = [
            ("Parser refactor", .ruled, "# Parser refactor\n\n- split the tokenizer\n- keep the old entry point\n", "hello"),
            ("Sync flow sketch", .grid, "", "note agent"),
            ("Reading list", .dots, "Three papers on diffusion guidance.\n", "hello"),
        ]
        var notes: [Note] = []
        for (title, paper, text, recognized) in specs {
            var note = try library.createNote(title: title, paper: paper)
            note.text = text
            let data = drawing.dataRepresentation()
            let png = try XCTUnwrap(NotePageRenderer.png(page: note.pages[0], drawing: drawing))
            note.pages[0].drawingSHA256 = NoteDigest.sha256(data)
            note.pages[0].imageSHA256 = NoteDigest.sha256(png)
            note.pages[0].recognizedText = recognized
            if title == "Parser refactor" { note.pages.append(NotePage(paper: .blank)) }
            notes.append(try library.commit(
                note, blobs: [note.pages[0].drawingSHA256: data, note.pages[0].imageSHA256: png]
            ))
        }
        await environment.sync()
        // One delivered handoff, so the sheet has a history to show.
        _ = try await daemon.handoff(noteID: notes[0].id, request: HandoffRequest(
            id: NoteID.make(), revision: notes[0].revision, instruction: "Work through it.",
            target: .session("chat-parser")
        ))
        // The third note stays unsynced to show the other badge.
        var edit = notes[2]
        edit.text += "Added offline.\n"
        notes[2] = try library.commit(edit)
        return (environment, notes)
    }

    /// The view drawn once by SwiftUI's `ImageRenderer`: no window, so no
    /// toolbar, and nothing that loads asynchronously.
    private func imageRendererSnapshot<V: View>(_ view: V, size: CGSize) -> CGImage? {
        let renderer = ImageRenderer(
            content: view.frame(width: size.width, height: size.height).environment(\.colorScheme, .light)
        )
        renderer.scale = 2
        renderer.proposedSize = ProposedViewSize(size)
        return renderer.cgImage
    }

    /// The view hosted in a real window that is never put on screen, with
    /// time for its tasks to load, then drawn into a bitmap at twice the
    /// point size: the window frame (title bar and toolbar) first, and the
    /// content over it. Drawing the frame alone leaves the content of some
    /// views (the editor's split panes) empty.
    private func windowSnapshot<V: View>(_ view: V, size: CGSize) async throws -> CGImage {
        _ = NSApplication.shared
        let window = NSWindow(
            contentRect: CGRect(origin: CGPoint(x: -30_000, y: -30_000), size: size),
            styleMask: [.titled, .closable, .resizable], backing: .buffered, defer: false
        )
        window.isReleasedWhenClosed = false
        window.appearance = NSAppearance(named: .aqua)
        // A fixed frame: a hosting view otherwise resizes its window to
        // the content's ideal size.
        let hosting = NSHostingView(
            rootView: view.frame(width: size.width, height: size.height).environment(\.colorScheme, .light)
        )
        window.contentView = hosting
        window.setContentSize(size)
        defer { window.close() }
        for _ in 0..<4 {
            hosting.layoutSubtreeIfNeeded()
            try await Task.sleep(nanoseconds: 400_000_000)
        }
        let frameView = hosting.superview ?? hosting
        frameView.layoutSubtreeIfNeeded()
        func bitmap(of view: NSView) throws -> CGImage {
            let rep = try XCTUnwrap(NSBitmapImageRep(
                bitmapDataPlanes: nil, pixelsWide: Int(view.bounds.width * 2), pixelsHigh: Int(view.bounds.height * 2),
                bitsPerSample: 8, samplesPerPixel: 4, hasAlpha: true, isPlanar: false,
                colorSpaceName: .deviceRGB, bytesPerRow: 0, bitsPerPixel: 0
            ))
            rep.size = view.bounds.size
            view.cacheDisplay(in: view.bounds, to: rep)
            return try XCTUnwrap(rep.cgImage)
        }
        let frameImage = try bitmap(of: frameView)
        let contentImage = try bitmap(of: hosting)
        let context = try XCTUnwrap(CGContext(
            data: nil, width: frameImage.width, height: frameImage.height, bitsPerComponent: 8, bytesPerRow: 0,
            space: CGColorSpace(name: CGColorSpace.sRGB)!, bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue
        ))
        context.setFillColor(CGColor(srgbRed: 1, green: 1, blue: 1, alpha: 1))
        context.fill(CGRect(x: 0, y: 0, width: frameImage.width, height: frameImage.height))
        context.draw(frameImage, in: CGRect(x: 0, y: 0, width: frameImage.width, height: frameImage.height))
        var place = hosting.convert(hosting.bounds, to: frameView)
        // CoreGraphics counts y from the bottom.
        if frameView.isFlipped { place.origin.y = frameView.bounds.height - place.maxY }
        context.draw(contentImage, in: CGRect(
            x: place.minX * 2, y: place.minY * 2, width: place.width * 2, height: place.height * 2
        ))
        return try XCTUnwrap(context.makeImage())
    }

    /// Both ways of drawing a view, each on its own, recording what came out.
    private func snapshot<V: View>(_ name: String, size: CGSize, _ view: V) async {
        do {
            if let image = imageRendererSnapshot(view, size: size) {
                let share = variety(image)
                if share < 0.002 {
                    manifest.append("\(name)-imagerenderer.png\tnot written\tImageRenderer drew a blank picture")
                } else {
                    // Not blank does not mean faithful: ImageRenderer leaves
                    // scroll views empty and draws a yellow placeholder for
                    // every control that AppKit backs.
                    try write(image, as: "\(name)-imagerenderer.png",
                              note: String(format: "ImageRenderer (no scroll content, AppKit controls as placeholders), %.1f%% of samples differ from the background", share * 100))
                }
            } else {
                manifest.append("\(name)-imagerenderer.png\tnot written\tImageRenderer returned no image")
            }
        } catch {
            manifest.append("\(name)-imagerenderer.png\tnot written\t\(error)")
        }
        do {
            let image = try await windowSnapshot(view, size: size)
            let share = variety(image)
            if share < 0.002 {
                manifest.append("\(name)-window.png\tnot written\tthe hosted window drew a blank picture")
            } else {
                try write(image, as: "\(name)-window.png",
                          note: String(format: "offscreen NSWindow, %.1f%% of samples differ from the background", share * 100))
            }
        } catch {
            manifest.append("\(name)-window.png\tnot written\t\(error)")
        }
    }

    func testViewSnapshots() async throws {
        let (environment, notes) = try await makeEnvironment()
        let library = try environment.library.get()
        let size = CGSize(width: 1100, height: 800)

        await snapshot("library", size: size, NotesLibraryView(environment: environment))
        await snapshot("editor", size: size, NavigationStack {
            NoteEditorView(environment: environment, noteID: notes[0].id)
        })
        await snapshot("handoff-sheet", size: CGSize(width: 560, height: 720), NoteHandoffSheet(
            environment: environment, noteID: notes[0].id, noteTitle: notes[0].displayTitle
        ))
        // The stored page pictures as the grid and the page strip show them.
        await snapshot("page-thumbnails", size: CGSize(width: 760, height: 360), HStack(spacing: 24) {
            ForEach(notes) { note in
                VStack(alignment: .leading, spacing: 8) {
                    NotePageImage(library: library, noteID: note.id, page: note.pages[0])
                        .clipShape(RoundedRectangle(cornerRadius: 10))
                        .shadow(radius: 3, y: 1)
                    HStack {
                        Text(note.displayTitle).font(.headline).lineLimit(1)
                        Spacer(minLength: 0)
                        NoteSyncBadge(state: environment.syncEngine?.states[note.id])
                    }
                    Text(note.previewText).font(.caption).foregroundStyle(.secondary).lineLimit(2)
                }
                .frame(width: 210)
            }
        }
        .padding(24)
        .background(Color.white))
        try finish("manifest-views.txt")
    }
}
#endif
