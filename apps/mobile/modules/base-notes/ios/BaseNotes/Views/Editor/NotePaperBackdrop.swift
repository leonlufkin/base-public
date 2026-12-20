import CoreGraphics
import Foundation
#if os(iOS)
import PencilKit
import UIKit
#endif

/// The lines of a paper style as paths, laid out exactly as `NotePaper.draw`
/// lays them out for the rendered page image: both take the place of the
/// first line and the distance between lines from `NotePaper.metrics`.
enum NotePaperRuling {
    /// `NotePaper.metrics` keeps a damaged page from asking for more than
    /// about 400 lines or 160 dots along a side. These hold whatever it
    /// returns and are not reached while it keeps to that.
    static let mostLines = 512
    static let mostDots = 256

    static func paths(_ style: PaperStyle, size: CGSize, lineSpacing custom: Double) -> (lines: CGPath, dots: CGPath) {
        let lines = CGMutablePath()
        let dots = CGMutablePath()
        let (first, step) = NotePaper.metrics(style, size: size, lineSpacing: custom)
        // `stride` traps on a step of zero and does not end on one that is
        // not a number.
        guard step.isFinite, step > 0, first.isFinite, size.width.isFinite, size.height.isFinite else {
            return (lines, dots)
        }
        switch style {
        case .blank:
            break
        case .ruled:
            for y in stride(from: first, to: size.height, by: step).prefix(mostLines) {
                lines.move(to: CGPoint(x: 0, y: y))
                lines.addLine(to: CGPoint(x: size.width, y: y))
            }
        case .grid:
            for y in stride(from: first, to: size.height, by: step).prefix(mostLines) {
                lines.move(to: CGPoint(x: 0, y: y))
                lines.addLine(to: CGPoint(x: size.width, y: y))
            }
            for x in stride(from: first, to: size.width, by: step).prefix(mostLines) {
                lines.move(to: CGPoint(x: x, y: 0))
                lines.addLine(to: CGPoint(x: x, y: size.height))
            }
        case .dots:
            for y in stride(from: first, to: size.height, by: step).prefix(mostDots) {
                for x in stride(from: first, to: size.width, by: step).prefix(mostDots) {
                    dots.addEllipse(in: CGRect(x: x - 1.5, y: y - 1.5, width: 3, height: 3))
                }
            }
        }
        return (lines, dots)
    }
}

/// Which pages of the document have their lines and pictures: those on
/// the screen or within a screen's height of it get them, those more than
/// four screens away lose them, and the pages between keep what they have,
/// so scrolling a little back and forth builds and drops nothing.
struct NotePageReach {
    private let near: CGRect
    private let far: CGRect

    /// `visible` is what the screen shows, in document points.
    init(visible: CGRect) {
        near = visible.insetBy(dx: 0, dy: -visible.height)
        far = visible.insetBy(dx: 0, dy: -visible.height * 4)
    }

    func isNear(_ frame: CGRect) -> Bool { frame.intersects(near) }
    func isFar(_ frame: CGRect) -> Bool { !frame.intersects(far) }
}

#if os(iOS)

/// Decoded pictures, shared by the canvas and the page thumbnails so a
/// picture file is decoded once however often its page is drawn.
final class NotePictureCache: @unchecked Sendable {
    static let shared = NotePictureCache()
    private final class Box { let image: CGImage; init(_ image: CGImage) { self.image = image } }
    private let cache = NSCache<NSString, Box>()

    init() {
        // Decoded bitmaps; a full-size picture is about 16 MB.
        cache.totalCostLimit = 192 << 20
    }

    func cached(_ digest: String) -> CGImage? {
        cache.object(forKey: digest as NSString)?.image
    }

    /// The picture with digest `digest`, decoded on the calling thread when
    /// it is not in the cache. Call it off the main thread.
    func image(_ digest: String, load: (String) -> Data?) -> CGImage? {
        if let image = cached(digest) { return image }
        guard let data = load(digest), let image = NotePageRenderer.picture(data: data) else { return nil }
        cache.setObject(Box(image), forKey: digest as NSString, cost: image.bytesPerRow * image.height)
        return image
    }
}

extension NotePagePicture {
    /// The frame when every number in it can be drawn; a picture from a
    /// damaged note with a missing, infinite or absurd frame is left out.
    var drawableFrame: CGRect? {
        let limit = NoteDocumentLayout.sideRange.upperBound * 4
        guard [x, y, width, height].allSatisfy({ $0.isFinite && abs($0) <= Double(limit) }),
              width > 0, height > 0 else { return nil }
        return CGRect(x: x, y: y, width: width, height: height)
    }

    var drawableRotation: CGFloat {
        rotation.isFinite ? CGFloat(rotation.truncatingRemainder(dividingBy: 360)) * .pi / 180 : 0
    }
}

/// One page behind the ink: its paper and its pictures. The lines are
/// shape layers and the pictures image layers, so both stay sharp at any
/// zoom without a page-sized bitmap.
final class NotePageBackdropView: UIView {
    private let lines = CAShapeLayer()
    private let dots = CAShapeLayer()
    private var pictureLayers: [CALayer] = []
    private var paperKey = ""
    /// What the page's lines are built from. The paths exist only while
    /// the page is near the screen: a long note on dotted paper would
    /// otherwise build hundreds of thousands of dots when it is opened.
    private var paper: PaperStyle = .blank
    private var lineSpacing: Double = 0
    private var paperSize = CGSize.zero
    private(set) var isRuled = false
    private var paperColor: NotePaperColor = .white
    private(set) var pictures: [NotePagePicture] = []

    override init(frame: CGRect) {
        super.init(frame: frame)
        clipsToBounds = true
        isUserInteractionEnabled = false
        lines.fillColor = nil
        lines.lineWidth = 1
        dots.strokeColor = nil
        layer.addSublayer(lines)
        layer.addSublayer(dots)
        registerForTraitChanges([UITraitUserInterfaceStyle.self]) { (view: NotePageBackdropView, _) in
            view.applyColors()
        }
        applyColors()
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) { return nil }

    private func applyColors() {
        let dark = traitCollection.userInterfaceStyle == .dark
        backgroundColor = paperColor.uiColor(dark: dark)
        let color = paperColor.rulingColor(dark: dark)
        lines.strokeColor = color
        dots.fillColor = color
    }

    func update(page: NotePage, size: CGSize) {
        // No implicit animations, and no transaction of its own: this runs
        // inside SwiftUI's update, where committing one would lay the
        // hosting view out in the middle of it.
        let actionsWereDisabled = CATransaction.disableActions()
        CATransaction.setDisableActions(true)
        defer { CATransaction.setDisableActions(actionsWereDisabled) }
        if paperColor != page.paperColor {
            paperColor = page.paperColor
            applyColors()
        }
        let key = "\(page.paper.rawValue)|\(page.lineSpacing)|\(size.width)x\(size.height)"
        if key != paperKey {
            paperKey = key
            paper = page.paper
            lineSpacing = page.lineSpacing
            paperSize = size
            // Only noted here: `showRuling` builds the lines once the page
            // is near the screen. Those of the paper it had go now.
            releaseRuling()
        }
        guard page.picturesInDrawingOrder != pictures else { return }
        pictures = page.picturesInDrawingOrder
        pictureLayers.forEach { $0.removeFromSuperlayer() }
        pictureLayers = []
        // Bottom first, as the rendered page image draws them.
        for picture in pictures.prefix(NoteLimits.maximumPicturesPerPage) {
            let pictureLayer = CALayer()
            pictureLayer.name = picture.sha256
            pictureLayer.contentsGravity = .resize
            pictureLayer.minificationFilter = .trilinear
            if let frame = picture.drawableFrame {
                pictureLayer.bounds = CGRect(origin: .zero, size: frame.size)
                pictureLayer.position = CGPoint(x: frame.midX, y: frame.midY)
                pictureLayer.setAffineTransform(CGAffineTransform(rotationAngle: picture.drawableRotation))
            } else {
                pictureLayer.isHidden = true
            }
            layer.addSublayer(pictureLayer)
            pictureLayers.append(pictureLayer)
        }
    }

    /// Digests of the pictures that are placed but not shown yet.
    var missingPictures: [String] {
        pictureLayers.compactMap { $0.contents == nil && !$0.isHidden ? $0.name : nil }
    }

    func show(_ image: CGImage, for digest: String) {
        let actionsWereDisabled = CATransaction.disableActions()
        CATransaction.setDisableActions(true)
        for pictureLayer in pictureLayers where pictureLayer.name == digest { pictureLayer.contents = image }
        CATransaction.setDisableActions(actionsWereDisabled)
    }

    /// The lines as built, nil for a page that is not near the screen.
    var ruling: (lines: CGPath?, dots: CGPath?) { (lines.path, dots.path) }

    /// Builds the lines of a page that is on or near the screen.
    func showRuling() {
        guard !isRuled else { return }
        isRuled = true
        guard paper != .blank else { return }
        let paths = NotePaperRuling.paths(paper, size: paperSize, lineSpacing: lineSpacing)
        let actionsWereDisabled = CATransaction.disableActions()
        CATransaction.setDisableActions(true)
        lines.path = paths.lines
        dots.path = paths.dots
        CATransaction.setDisableActions(actionsWereDisabled)
    }

    /// Lets go of the lines of a page that scrolled far away.
    func releaseRuling() {
        guard isRuled else { return }
        isRuled = false
        let actionsWereDisabled = CATransaction.disableActions()
        CATransaction.setDisableActions(true)
        lines.path = nil
        dots.path = nil
        CATransaction.setDisableActions(actionsWereDisabled)
    }

    /// Lets go of the bitmaps of a page that scrolled far away.
    func releasePictures() {
        for pictureLayer in pictureLayers { pictureLayer.contents = nil }
    }
}

/// Everything behind the ink of the whole note: one `NotePageBackdropView`
/// per page at its place in the document. The canvas scales this view with
/// its zoom.
final class NoteDocumentBackdropView: UIView {
    private var pageViews: [String: NotePageBackdropView] = [:]
    private var frames: [String: CGRect] = [:]
    private var loading = Set<String>()
    /// The file of a picture by digest; read off the main thread.
    var pictureFile: (@Sendable (String) -> Data?)?

    override init(frame: CGRect) {
        super.init(frame: frame)
        isUserInteractionEnabled = false
        backgroundColor = .clear
        // The canvas scales this view about its top-left corner.
        layer.anchorPoint = .zero
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) { return nil }

    func update(layout: NoteDocumentLayout, pages: [NotePage]) {
        var stale = pageViews
        frames = [:]
        for (slot, page) in zip(layout.slots, pages) where slot.id == page.id {
            let view = stale.removeValue(forKey: slot.id) ?? {
                let view = NotePageBackdropView(frame: slot.frame)
                addSubview(view)
                pageViews[slot.id] = view
                return view
            }()
            if view.frame != slot.frame { view.frame = slot.frame }
            view.update(page: page, size: slot.frame.size)
            frames[slot.id] = slot.frame
        }
        for (id, view) in stale {
            view.removeFromSuperview()
            pageViews[id] = nil
        }
    }

    /// Builds the lines and shows the pictures of the pages on and around
    /// `visible` (document points) and drops those of pages far from it.
    func showPages(around visible: CGRect) {
        // A canvas that has no size yet shows nothing: no page is near it,
        // and none has scrolled away from it.
        guard !visible.isEmpty else { return }
        let reach = NotePageReach(visible: visible)
        for (id, view) in pageViews {
            guard let frame = frames[id] else { continue }
            if reach.isNear(frame) {
                view.showRuling()
                for digest in Set(view.missingPictures) { load(digest) }
            } else if reach.isFar(frame) {
                view.releaseRuling()
                view.releasePictures()
            }
        }
    }

    private func load(_ digest: String) {
        if let image = NotePictureCache.shared.cached(digest) {
            pageViews.values.forEach { $0.show(image, for: digest) }
            return
        }
        guard let pictureFile, loading.insert(digest).inserted else { return }
        Task { [weak self] in
            // Decoding a photograph takes far longer than a frame.
            let image = await Task.detached(priority: .userInitiated) {
                NotePictureCache.shared.image(digest, load: pictureFile)
            }.value
            guard let self else { return }
            self.loading.remove(digest)
            if let image { self.pageViews.values.forEach { $0.show(image, for: digest) } }
        }
    }
}

/// A page as the editor shows it, for the page manager's thumbnails: the
/// paper and ink of the current appearance, unlike the stored page image,
/// which is always light.
enum NotePageSnapshot {
    static func image(
        page: NotePage,
        drawing: PKDrawing,
        dark: Bool,
        maxPixel: CGFloat,
        pictures: (String) -> Data?
    ) -> UIImage? {
        let layout = NoteDocumentLayout(pages: [page])
        guard let size = layout.slots.first?.frame.size else { return nil }
        let scale = maxPixel / max(size.width, size.height)
        let format = UIGraphicsImageRendererFormat()
        format.scale = 1
        format.opaque = true
        let traits = UITraitCollection(userInterfaceStyle: dark ? .dark : .light)
        let pixels = CGSize(width: (size.width * scale).rounded(), height: (size.height * scale).rounded())
        var ink: UIImage?
        if !drawing.strokes.isEmpty {
            traits.performAsCurrent {
                ink = drawing.image(from: CGRect(origin: .zero, size: size), scale: scale)
            }
        }
        return UIGraphicsImageRenderer(size: pixels, format: format).image { renderer in
            let context = renderer.cgContext
            context.setFillColor(page.paperColor.uiColor(dark: dark).cgColor)
            context.fill(CGRect(origin: .zero, size: pixels))
            context.saveGState()
            context.scaleBy(x: scale, y: scale)
            let line = page.paperColor.rulingColor(dark: dark)
            let ruling = NotePaperRuling.paths(page.paper, size: size, lineSpacing: page.lineSpacing)
            context.setStrokeColor(line)
            context.setFillColor(line)
            // Thinner than on the page would vanish at thumbnail size.
            context.setLineWidth(max(1, 0.75 / scale))
            context.addPath(ruling.lines)
            context.strokePath()
            context.addPath(ruling.dots)
            context.fillPath()
            for picture in page.picturesInDrawingOrder.prefix(NoteLimits.maximumPicturesPerPage) {
                guard let frame = picture.drawableFrame,
                      let image = NotePictureCache.shared.image(picture.sha256, load: pictures) else { continue }
                context.saveGState()
                context.translateBy(x: frame.midX, y: frame.midY)
                context.rotate(by: picture.drawableRotation)
                // CoreGraphics draws images bottom-up; the page runs top-down.
                context.scaleBy(x: 1, y: -1)
                context.draw(image, in: CGRect(x: -frame.width / 2, y: -frame.height / 2, width: frame.width, height: frame.height))
                context.restoreGState()
            }
            context.restoreGState()
            ink?.draw(in: CGRect(origin: .zero, size: pixels))
        }
    }
}
#endif
