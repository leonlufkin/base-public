import CoreGraphics
import Foundation
import ImageIO
import PencilKit
#if canImport(UIKit)
import UIKit
#elseif canImport(AppKit)
import AppKit
#endif

extension NotePaperColor {
    /// Fixed sRGB fills: exported pages are always light, independent of the
    /// appearance of the screen that happened to render them.
    var lightFill: CGColor {
        switch self {
        case .white: NotePaper.white
        case .cream: NotePaper.cream
        case .yellow: NotePaper.yellow
        case .pink: NotePaper.pink
        case .blue: NotePaper.blue
        case .green: NotePaper.green
        case .gray: NotePaper.gray
        }
    }
}

/// The paper drawn behind a page's ink, shared by the rendered image and the
/// live canvas so both show the same lines.
enum NotePaper {
    static let lineSpacing: CGFloat = 32
    /// Ruled paper leaves a heading band above its first line.
    static let firstRuleOffset: CGFloat = 96
    fileprivate static let white = CGColor(srgbRed: 1, green: 1, blue: 1, alpha: 1)
    fileprivate static let cream = CGColor(srgbRed: 1, green: 0.966, blue: 0.876, alpha: 1)
    fileprivate static let yellow = CGColor(srgbRed: 1, green: 0.940, blue: 0.720, alpha: 1)
    fileprivate static let pink = CGColor(srgbRed: 1, green: 0.891, blue: 0.909, alpha: 1)
    fileprivate static let blue = CGColor(srgbRed: 0.858, green: 0.927, blue: 1, alpha: 1)
    fileprivate static let green = CGColor(srgbRed: 0.876, green: 0.954, blue: 0.876, alpha: 1)
    fileprivate static let gray = CGColor(srgbRed: 0.910, green: 0.917, blue: 0.929, alpha: 1)
    static let line = CGColor(srgbRed: 0.72, green: 0.80, blue: 0.90, alpha: 1)

    /// Draws `style` for a page of `size` points. The context's origin is the
    /// page's top-left corner with y growing downwards, one unit per point.
    /// `lineSpacing` 0 is the style's own spacing; another value puts the
    /// lines at its multiples from the top edge, the way an imported page
    /// was ruled.
    static func draw(_ style: PaperStyle, color: NotePaperColor, size: CGSize, lineSpacing custom: Double = 0, in context: CGContext) {
        let (first, step) = metrics(style, size: size, lineSpacing: custom)
        context.setFillColor(color.lightFill)
        context.fill(CGRect(origin: .zero, size: size))
        context.setStrokeColor(line)
        context.setFillColor(line)
        context.setLineWidth(1)
        switch style {
        case .blank:
            break
        case .ruled:
            for y in stride(from: first, to: size.height, by: step) {
                context.move(to: CGPoint(x: 0, y: y))
                context.addLine(to: CGPoint(x: size.width, y: y))
            }
            context.strokePath()
        case .grid:
            for y in stride(from: first, to: size.height, by: step) {
                context.move(to: CGPoint(x: 0, y: y))
                context.addLine(to: CGPoint(x: size.width, y: y))
            }
            for x in stride(from: first, to: size.width, by: step) {
                context.move(to: CGPoint(x: x, y: 0))
                context.addLine(to: CGPoint(x: x, y: size.height))
            }
            context.strokePath()
        case .dots:
            for y in stride(from: first, to: size.height, by: step) {
                for x in stride(from: first, to: size.width, by: step) {
                    context.fillEllipse(in: CGRect(x: x - 1.5, y: y - 1.5, width: 3, height: 3))
                }
            }
        }
    }
}

extension NotePaper {
    /// A page's own spacing below this is ignored: a damaged note cannot ask
    /// for millions of lines.
    static let minimumLineSpacing: Double = 4

    /// Offset of the first line and distance between lines, the same for
    /// the stored page image and the live canvas. Grid and dots start one
    /// step in; so does ruled paper with a spacing of its own, while at the
    /// default spacing it keeps its heading band.
    static func metrics(_ style: PaperStyle, size: CGSize, lineSpacing custom: Double) -> (first: CGFloat, step: CGFloat) {
        let own = custom.isFinite && custom >= minimumLineSpacing
        // No real page comes near these counts; they bound the work a
        // damaged one can ask for.
        let fewest = max(size.width, size.height) / (style == .dots ? 160 : 400)
        // A side that is not a number bounds nothing and must not become
        // the spacing.
        let least = fewest.isNaN ? 0 : fewest
        let step = max(own ? CGFloat(custom) : lineSpacing, least)
        let first = style == .ruled && !own ? max(firstRuleOffset, least) : step
        return (first, step)
    }
}

/// What a page next to the one being rendered shows inside it.
public struct NotePageNeighbour: Sendable {
    /// The neighbour's ink, nil when none of it crosses the page break.
    public var drawing: PKDrawing?
    /// The neighbour's pictures that cross the page break, bottom first.
    public var pictures: [NotePagePicture]
    /// The neighbour's origin minus the rendered page's, in document points.
    public var offset: CGPoint

    public init(drawing: PKDrawing?, pictures: [NotePagePicture], offset: CGPoint) {
        self.drawing = drawing
        self.pictures = pictures
        self.offset = offset
    }
}

private extension NotePagePicture {
    /// Frame and rotation in radians when every number can be drawn; a
    /// picture from a damaged note with a missing, infinite or absurd frame
    /// is left out, as the canvas leaves it out.
    var placement: (frame: CGRect, rotation: CGFloat)? {
        let limit = Double(NoteDocumentLayout.sideRange.upperBound) * 4
        guard [x, y, width, height].allSatisfy({ $0.isFinite && abs($0) <= limit }),
              width > 0, height > 0 else { return nil }
        let turn = rotation.isFinite ? CGFloat(rotation.truncatingRemainder(dividingBy: 360)) * .pi / 180 : 0
        return (CGRect(x: x, y: y, width: width, height: height), turn)
    }

    /// The box the picture covers once it is turned.
    var reach: CGRect? {
        guard let (frame, rotation) = placement else { return nil }
        return CGRect(x: -frame.width / 2, y: -frame.height / 2, width: frame.width, height: frame.height)
            .applying(CGAffineTransform(rotationAngle: rotation))
            .offsetBy(dx: frame.midX, dy: frame.midY)
    }
}

extension NoteDocumentLayout {
    /// The pages directly before and after `pageID` whose ink or pictures
    /// reach into it, each with what it shows there. `drawing` returns the
    /// ink of a page, nil for none.
    func neighbours(of pageID: String, pages: [NotePage], drawing: (String) -> PKDrawing?) -> [NotePageNeighbour] {
        guard let index = slots.firstIndex(where: { $0.id == pageID }) else { return [] }
        let frame = slots[index].frame
        var found: [NotePageNeighbour] = []
        for other in [index - 1, index + 1] where slots.indices.contains(other) {
            let slot = slots[other]
            guard let page = pages.first(where: { $0.id == slot.id }),
                  let crossing = Self.crossing(page, ink: drawing(slot.id), from: slot.frame, into: frame) else { continue }
            found.append(crossing)
        }
        return found
    }

    /// The ids of the pages directly before and after `pageID` that its own
    /// ink or pictures reach into.
    func reach(of pageID: String, pages: [NotePage], drawing: (String) -> PKDrawing?) -> Set<String> {
        guard let index = slots.firstIndex(where: { $0.id == pageID }),
              let page = pages.first(where: { $0.id == pageID }) else { return [] }
        let ink = drawing(pageID)
        var reached = Set<String>()
        for other in [index - 1, index + 1] where slots.indices.contains(other) {
            if Self.crossing(page, ink: ink, from: slots[index].frame, into: slots[other].frame) != nil {
                reached.insert(slots[other].id)
            }
        }
        return reached
    }

    /// What a page at `source` shows inside the page at `target`, nil when
    /// nothing of it lies there.
    private static func crossing(_ page: NotePage, ink: PKDrawing?, from source: CGRect, into target: CGRect) -> NotePageNeighbour? {
        let offset = CGPoint(x: source.minX - target.minX, y: source.minY - target.minY)
        // The target page's frame in the source page's own coordinates.
        let window = CGRect(x: -offset.x, y: -offset.y, width: target.width, height: target.height)
        var crossingInk: PKDrawing?
        if let ink, ink.strokes.contains(where: { $0.renderBounds.intersects(window) }) { crossingInk = ink }
        let pictures = page.pictures.filter { $0.reach?.intersects(window) == true }
        guard crossingInk != nil || !pictures.isEmpty else { return nil }
        return NotePageNeighbour(drawing: crossingInk, pictures: pictures, offset: offset)
    }
}

/// Renders a page (paper, then ink) to a bitmap or PNG.
///
/// The output depends only on the page and the drawing: the pixel size is
/// the page size times `scale`, never the screen's scale, and ink is resolved
/// for the light appearance so black ink stays black when the system runs
/// in dark mode.
public enum NotePageRenderer {
    /// Scale of the page image that is synced and handed to agents.
    public static let pageScale: CGFloat = 2
    /// Longest side, in pixels, of a thumbnail.
    public static let thumbnailMaxPixel = 480

    /// Most pixels a page image may have. A larger one is refused before
    /// any memory is asked for.
    public static let maximumPixels = 64_000_000

    /// The size is the one the editor lays the page out at, so a damaged
    /// page's own numbers never size a bitmap.
    public static func pixelSize(of page: NotePage, scale: CGFloat) -> (width: Int, height: Int) {
        let size = NoteDocumentLayout.size(of: page)
        return (pixels(size.width, scale), pixels(size.height, scale))
    }

    /// The scale a page's stored image is rendered at: `pageScale`, or the
    /// largest lower one whose image stays within `maximumPixels`.
    public static func storedScale(of page: NotePage) -> CGFloat {
        let size = NoteDocumentLayout.size(of: page)
        // Each side is rounded to whole pixels, which can add up to half a
        // pixel along the other one; twice that is left free.
        let room = CGFloat(maximumPixels) - 2 * pageScale * NoteDocumentLayout.sideRange.upperBound
        return min(pageScale, (room / (size.width * size.height)).squareRoot())
    }

    /// `pictures` returns the file of a picture on the page by its digest;
    /// a picture it cannot supply is left out. `neighbours` are the pages
    /// next to this one whose ink or pictures cross the page break: the part
    /// of them inside this page is drawn under this page's own ink.
    public static func image(
        page: NotePage,
        drawing: PKDrawing?,
        scale: CGFloat = pageScale,
        neighbours: [NotePageNeighbour] = [],
        pictures: (String) -> Data? = { _ in nil }
    ) -> CGImage? {
        let pixels = pixelSize(of: page, scale: scale)
        guard pixels.width <= maximumPixels / pixels.height,
              let space = CGColorSpace(name: CGColorSpace.sRGB),
              let context = CGContext(
                data: nil,
                width: pixels.width,
                height: pixels.height,
                bitsPerComponent: 8,
                bytesPerRow: 0,
                space: space,
                bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue
              ) else { return nil }
        let size = NoteDocumentLayout.size(of: page)
        context.saveGState()
        // CoreGraphics bitmaps start at the bottom-left; the page starts at
        // the top-left.
        context.translateBy(x: 0, y: CGFloat(pixels.height))
        context.scaleBy(x: CGFloat(pixels.width) / size.width, y: -CGFloat(pixels.height) / size.height)
        NotePaper.draw(page.paper, color: page.paperColor, size: size, lineSpacing: page.lineSpacing, in: context)
        drawPictures(page.picturesInDrawingOrder, load: pictures, in: context)
        for neighbour in neighbours where !neighbour.pictures.isEmpty {
            context.saveGState()
            context.translateBy(x: neighbour.offset.x, y: neighbour.offset.y)
            drawPictures(neighbour.pictures, load: pictures, in: context)
            context.restoreGState()
        }
        context.restoreGState()
        let frame = CGRect(origin: .zero, size: size)
        let bitmap = CGRect(x: 0, y: 0, width: pixels.width, height: pixels.height)
        for neighbour in neighbours {
            guard let crossing = neighbour.drawing, !crossing.strokes.isEmpty else { continue }
            // This page's frame as the neighbour's ink sees it. Ink that
            // cannot be drawn is left out: it is not this page's own.
            let window = frame.offsetBy(dx: -neighbour.offset.x, dy: -neighbour.offset.y)
            guard let ink = inkImage(crossing, rect: window, scale: scale) else { continue }
            context.interpolationQuality = .high
            context.draw(ink, in: bitmap)
        }
        if let drawing, !drawing.strokes.isEmpty {
            guard let ink = inkImage(drawing, rect: frame, scale: scale) else {
                return nil
            }
            context.interpolationQuality = .high
            context.draw(ink, in: bitmap)
        }
        return context.makeImage()
    }

    /// The page as PNG data, the form stored as the page's image blob.
    public static func png(
        page: NotePage,
        drawing: PKDrawing?,
        scale: CGFloat = pageScale,
        neighbours: [NotePageNeighbour] = [],
        pictures: (String) -> Data? = { _ in nil }
    ) -> Data? {
        image(page: page, drawing: drawing, scale: scale, neighbours: neighbours, pictures: pictures).flatMap(pngData)
    }

    /// Longest side, in pixels, a picture is decoded at. A photo straight
    /// from a camera is far larger than a page ever shows it.
    public static let pictureMaxPixel = 3072

    /// Decodes a picture file upright and no larger than `maxPixel`.
    public static func picture(data: Data, maxPixel: Int = pictureMaxPixel) -> CGImage? {
        guard let source = CGImageSourceCreateWithData(data as CFData, nil) else { return nil }
        let options: [CFString: Any] = [
            kCGImageSourceCreateThumbnailFromImageAlways: true,
            kCGImageSourceCreateThumbnailWithTransform: true,
            kCGImageSourceThumbnailMaxPixelSize: max(1, maxPixel),
        ]
        return CGImageSourceCreateThumbnailAtIndex(source, 0, options as CFDictionary)
    }

    /// Draws a page's pictures, bottom first, into a context whose origin is
    /// the page's top-left corner with y growing downwards.
    public static func drawPictures(
        _ placements: [NotePagePicture],
        load: (String) -> Data?,
        in context: CGContext
    ) {
        for placed in placements {
            guard let (frame, rotation) = placed.placement,
                  let data = load(placed.sha256), let picture = picture(data: data) else { continue }
            context.saveGState()
            context.translateBy(x: frame.midX, y: frame.midY)
            context.rotate(by: rotation)
            // CoreGraphics draws images bottom-up; the page runs top-down.
            context.scaleBy(x: 1, y: -1)
            context.interpolationQuality = .high
            context.draw(picture, in: CGRect(
                x: -frame.width / 2, y: -frame.height / 2, width: frame.width, height: frame.height))
            context.restoreGState()
        }
    }

    /// The page scaled so its longest side is `maxPixel` pixels.
    public static func thumbnail(
        page: NotePage,
        drawing: PKDrawing?,
        maxPixel: Int = thumbnailMaxPixel
    ) -> CGImage? {
        let size = NoteDocumentLayout.size(of: page)
        return image(page: page, drawing: drawing, scale: CGFloat(max(1, maxPixel)) / max(size.width, size.height))
    }

    /// A thumbnail of an already rendered page image, decoded at the reduced
    /// size so a grid of notes never holds full-size bitmaps.
    public static func thumbnail(png: Data, maxPixel: Int = thumbnailMaxPixel) -> CGImage? {
        guard let source = CGImageSourceCreateWithData(png as CFData, nil) else { return nil }
        let options: [CFString: Any] = [
            kCGImageSourceCreateThumbnailFromImageAlways: true,
            kCGImageSourceThumbnailMaxPixelSize: maxPixel,
            kCGImageSourceShouldCacheImmediately: true,
        ]
        return CGImageSourceCreateThumbnailAtIndex(source, 0, options as CFDictionary)
    }

    public static func pngData(_ image: CGImage) -> Data? {
        let data = NSMutableData()
        guard let destination = CGImageDestinationCreateWithData(data, "public.png" as CFString, 1, nil) else {
            return nil
        }
        CGImageDestinationAddImage(destination, image, nil)
        return CGImageDestinationFinalize(destination) ? data as Data : nil
    }

    public static func decode(png: Data) -> CGImage? {
        guard let source = CGImageSourceCreateWithData(png as CFData, nil) else { return nil }
        return CGImageSourceCreateImageAtIndex(source, 0, nil)
    }

    private static func pixels(_ points: CGFloat, _ scale: CGFloat) -> Int {
        let value = (points * scale).rounded()
        // A scale that is not a number sizes no bitmap: far past the budget.
        guard value.isFinite else { return Int(Int32.max) }
        return Int(min(max(value, 1), CGFloat(Int32.max)))
    }

    private static func inkImage(_ drawing: PKDrawing, rect: CGRect, scale: CGFloat) -> CGImage? {
        #if canImport(UIKit)
        var image: UIImage?
        UITraitCollection(userInterfaceStyle: .light).performAsCurrent {
            image = drawing.image(from: rect, scale: scale)
        }
        return image?.cgImage
        #else
        var image: NSImage?
        let render = { image = drawing.image(from: rect, scale: scale) }
        if let light = NSAppearance(named: .aqua) {
            light.performAsCurrentDrawingAppearance(render)
        } else {
            render()
        }
        return image?.cgImage(forProposedRect: nil, context: nil, hints: nil)
        #endif
    }
}
