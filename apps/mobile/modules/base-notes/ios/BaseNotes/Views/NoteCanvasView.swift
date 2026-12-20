#if os(iOS)
import PencilKit
import SwiftUI
import UIKit

/// The one PencilKit canvas of an open note. Its content is the whole
/// document: every page stacked top to bottom, the paper and pictures in a
/// view under the transparent ink. Scrolling, pinching and the sharpness of
/// the ink are PencilKit's own. Open fitted, then allow an overview or
/// a close-up without refitting when the fingers lift.
final class NoteDocumentCanvasView: PKCanvasView {
    static let minimumZoomOverFit: CGFloat = 0.25
    static let maximumZoomOverFit: CGFloat = 5
    /// Room to scroll the last page's end clear of the screen's bottom edge.
    static let bottomMargin: CGFloat = 24

    let backdrop = NoteDocumentBackdropView()
    private(set) var documentLayout = NoteDocumentLayout(pages: [])
    private var lastFitZoom: CGFloat = 0
    private var appliedZoom: CGFloat = 0
    private var appliedSize = CGSize.zero

    init() {
        super.init(frame: .zero)
        // PencilKit paints the canvas's background colour over everything
        // beneath its ink, so the canvas is clear: the pages are a subview
        // under the ink and the desk between them is behind the canvas.
        isOpaque = false
        backgroundColor = .clear
        alwaysBounceVertical = true
        showsHorizontalScrollIndicator = false
        contentInsetAdjustmentBehavior = .never
        contentInset.bottom = Self.bottomMargin
        insertSubview(backdrop, at: 0)
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) { return nil }

    /// The system's three-finger undo, redo and edit-menu gestures would
    /// compete with the editor's own two- and three-finger taps.
    override var editingInteractionConfiguration: UIEditingInteractionConfiguration { .none }

    /// Replaces the pages the canvas scrolls. The scroll position stays on
    /// the same document point when there is still content there.
    func setDocumentLayout(_ layout: NoteDocumentLayout) {
        guard layout != documentLayout else { return }
        documentLayout = layout
        appliedSize = .zero
        setNeedsLayout()
        layoutIfNeeded()
    }

    /// The zoom at which the document is as wide as the view.
    var fitZoom: CGFloat {
        bounds.width > 0 && documentLayout.size.width > 0 ? bounds.width / documentLayout.size.width : 1
    }

    /// What the view shows, in document points.
    var visibleDocumentRect: CGRect {
        let zoom = max(zoomScale, 0.0001)
        return CGRect(
            x: contentOffset.x / zoom, y: contentOffset.y / zoom,
            width: bounds.width / zoom, height: bounds.height / zoom
        )
    }

    /// Scrolls so that document height `y` is at the top of the view.
    /// Returns false when the view is already there.
    @discardableResult
    func scroll(toDocumentY y: CGFloat, animated: Bool) -> Bool {
        layoutIfNeeded()
        let lowest = max(0, contentSize.height + contentInset.bottom - bounds.height)
        let target = CGPoint(x: contentOffset.x, y: min(max(0, y * zoomScale), lowest))
        guard target != contentOffset else { return false }
        setContentOffset(target, animated: animated)
        return true
    }

    override func layoutSubviews() {
        super.layoutSubviews()
        guard bounds.width > 0, documentLayout.size.width > 0 else { return }
        let fit = fitZoom
        if fit != lastFitZoom {
            // Keep the owner's zoom relative to page width across a resize.
            let relative = lastFitZoom > 0 ? zoomScale / lastFitZoom : 1
            let visible = visibleDocumentRect
            let firstLayout = lastFitZoom == 0
            lastFitZoom = fit
            maximumZoomScale = fit * Self.maximumZoomOverFit
            minimumZoomScale = fit * Self.minimumZoomOverFit
            zoomScale = min(max(relative * fit, minimumZoomScale), maximumZoomScale)
            applyZoom()
            let left = -contentInset.left
            let right = max(left, contentSize.width + contentInset.right - bounds.width)
            let bottom = max(0, contentSize.height + contentInset.bottom - bounds.height)
            contentOffset = CGPoint(
                x: firstLayout ? left : min(max(visible.midX * zoomScale - bounds.width / 2, left), right),
                y: firstLayout ? 0 : min(max(visible.minY * zoomScale, 0), bottom)
            )
        }
        if zoomScale != appliedZoom || appliedSize != documentLayout.size { applyZoom() }
        if backdrop.superview === self, subviews.first !== backdrop { sendSubviewToBack(backdrop) }
        // A scroll reaches the pages through the delegate as well; the
        // first size, a new one and a pinch show other pages without one.
        backdrop.showPages(around: visibleDocumentRect)
    }

    /// Sizes the content and the pages under it for the current zoom.
    private func applyZoom() {
        appliedZoom = zoomScale
        appliedSize = documentLayout.size
        let size = CGSize(width: appliedSize.width * zoomScale, height: appliedSize.height * zoomScale)
        if contentSize != size { contentSize = size }
        // Insets move ink and backing paper together; neither changes its
        // origin in document coordinates when there is desk on either side.
        let margin = max(0, (bounds.width - size.width) / 2)
        if contentInset.left != margin || contentInset.right != margin {
            contentInset = UIEdgeInsets(top: 0, left: margin, bottom: Self.bottomMargin, right: margin)
        }
        // The backdrop keeps document coordinates and is scaled as a whole;
        // its lines are shapes and stay sharp.
        backdrop.transform = .identity
        backdrop.bounds = CGRect(origin: .zero, size: appliedSize)
        backdrop.center = .zero
        backdrop.transform = CGAffineTransform(scaleX: zoomScale, y: zoomScale)
    }
}

/// The note's canvas in SwiftUI. The view belongs to the controller, which
/// outlives view updates; this only places it and passes state down.
struct NoteCanvasView: UIViewRepresentable {
    @ObservedObject var model: NoteEditorModel
    let controller: NoteCanvasController
    let toolbox: NoteToolbox
    let allowsFingerDrawing: Bool

    func makeUIView(context: Context) -> NoteDocumentCanvasView {
        controller.canvas
    }

    func updateUIView(_ canvas: NoteDocumentCanvasView, context: Context) {
        controller.follow(model.note)
        controller.apply(toolbox, allowsFingerDrawing: allowsFingerDrawing)
    }
}
#endif
