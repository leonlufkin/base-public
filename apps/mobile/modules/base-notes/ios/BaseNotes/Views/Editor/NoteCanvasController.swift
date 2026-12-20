#if os(iOS)
import PencilKit
import SwiftUI
import UIKit

/// Connects the one canvas of an open note to its per-page model.
///
/// The canvas holds the ink of every page as one drawing in document
/// coordinates. When the ink changes it is split back into pages a moment
/// later and the pages that changed go to the model, which autosaves them.
/// Anything that moves pages (add, delete, reorder) first settles the ink
/// under the old arrangement, changes the model, then lays the document out
/// again. The controller also carries what the chrome around the canvas
/// needs: undo and redo, the page in view, scrolling to a page.
@MainActor
final class NoteCanvasController: NSObject, ObservableObject, PKCanvasViewDelegate, UIGestureRecognizerDelegate,
    UIPencilInteractionDelegate {
    @Published private(set) var canUndo = false
    @Published private(set) var canRedo = false
    /// Position of the page under the middle of the view.
    @Published private(set) var pageIndex = 0
    /// True while the document is being scrolled and shortly after.
    @Published private(set) var showsPageNumber = false
    /// The zoom as a percentage of the fitted document, while it is being
    /// pinched and shortly after; nil otherwise.
    @Published private(set) var zoomPercent: Int?

    let canvas = NoteDocumentCanvasView()
    private let model: NoteEditorModel
    private var ink: NoteDocumentInk
    /// True while the controller itself replaces the canvas's drawing.
    private var isLoading = false
    /// Strokes the canvas held after its last change: one more now is a
    /// stroke that was just drawn.
    private var canvasStrokeCount = 0
    /// The split that follows a pause in the writing: waiting for the
    /// pause, or reading the ink off the main thread.
    private var pendingSplit: Task<Void, Never>?
    private var settleSchedule = NoteInkSettleSchedule()
    /// Counts every change of the ink and everything else that makes a
    /// reading of it taken earlier stale. A split off the main thread is
    /// applied only if this still is what it was when the split began.
    private var inkGeneration = 0
    private var pageNumberTimer: Task<Void, Never>?
    private var zoomTimer: Task<Void, Never>?
    private var appliedTool: NoteToolbox?
    private var isScrollingToPage = false
    private let tools: NoteToolSettings

    init(model: NoteEditorModel, tools: NoteToolSettings) {
        self.tools = tools
        self.model = model
        let layout = NoteDocumentLayout(pages: model.note.pages)
        let merged = NoteDocumentInk.merge(layout: layout) { model.drawing(for: $0) }
        ink = merged.ink
        super.init()
        canvas.backdrop.pictureFile = model.pictureFile
        canvas.setDocumentLayout(layout)
        canvas.backdrop.update(layout: layout, pages: model.note.pages)
        // Set before the delegate: loading stored ink is not an edit.
        canvas.drawing = merged.document
        canvasStrokeCount = merged.document.strokes.count
        canvas.delegate = self
        // A drawing surface has no text of its own: say what it is and how
        // much ink it holds.
        canvas.isAccessibilityElement = true
        canvas.accessibilityIdentifier = "note.canvas"
        canvas.accessibilityLabel = "Note pages"
        describeInk()
        addTap(touches: 2, action: #selector(undoTapped))
        addTap(touches: 3, action: #selector(redoTapped))
        canvas.addInteraction(UIPencilInteraction(delegate: self))
        canvas.registerForTraitChanges([UITraitUserInterfaceStyle.self]) { [weak self] (_: NoteDocumentCanvasView, _) in
            self?.redrawInkForAppearance()
        }
        // Lasso moves and deletions change what can be undone without a
        // stroke being drawn.
        for name in [Notification.Name.NSUndoManagerDidCloseUndoGroup, .NSUndoManagerDidUndoChange, .NSUndoManagerDidRedoChange] {
            NotificationCenter.default.addObserver(self, selector: #selector(undoChanged), name: name, object: nil)
        }
    }

    // MARK: Following the model

    /// Brings the canvas in line with the note's pages after any change of
    /// the model: paper, pictures, and pages that were added, removed,
    /// moved or (in a conflict copy) renamed.
    func follow(_ note: Note) {
        let layout = NoteDocumentLayout(pages: note.pages)
        if layout != canvas.documentLayout {
            restartSplit()
            if let ids = canvas.documentLayout.renamed(to: layout) {
                ink.rename(ids, layout: layout)
                canvas.setDocumentLayout(layout)
            } else {
                // Every page operation of the editor lays the document
                // out itself. This is a change from elsewhere, seen in the
                // middle of a view update: lay out after it.
                DispatchQueue.main.async { [weak self] in
                    guard let self, NoteDocumentLayout(pages: self.model.note.pages) != self.canvas.documentLayout else { return }
                    self.reload()
                }
                return
            }
        }
        canvas.backdrop.update(layout: layout, pages: note.pages)
        canvas.backdrop.showPages(around: canvas.visibleDocumentRect)
    }

    /// Lays the document out from the model's pages and their ink. The
    /// undo history refers to the ink as it was arranged before, so it ends
    /// here.
    private func reload() {
        pendingSplit?.cancel()
        pendingSplit = nil
        inkGeneration &+= 1
        settleSchedule.settled()
        let pages = model.note.pages
        let layout = NoteDocumentLayout(pages: pages)
        let merged = NoteDocumentInk.merge(layout: layout) { model.drawing(for: $0) }
        ink = merged.ink
        isLoading = true
        canvas.setDocumentLayout(layout)
        canvas.backdrop.update(layout: layout, pages: pages)
        canvas.drawing = merged.document
        canvasStrokeCount = merged.document.strokes.count
        canvas.undoManager?.removeAllActions()
        isLoading = false
        canvas.backdrop.showPages(around: canvas.visibleDocumentRect)
        describeInk()
        refreshUndo()
        refreshPageIndex()
    }

    // MARK: Ink

    /// Hands the pages whose ink changed to the model now, without waiting
    /// for the pause after the last stroke. The model is exact when this
    /// returns: a split still at work off the main thread is superseded
    /// and never applied afterwards.
    func settleInk() {
        pendingSplit?.cancel()
        pendingSplit = nil
        inkGeneration &+= 1
        settleSchedule.settled()
        for (pageID, drawing) in ink.split(canvas.drawing) {
            model.setDrawing(drawing, pageID: pageID)
        }
    }

    func strokeCount(pageID: String) -> Int {
        ink.strokeCount(pageID: pageID)
    }

    func canvasViewDrawingDidChange(_ canvasView: PKCanvasView) {
        guard !isLoading else { return }
        let count = canvas.drawing.strokes.count
        let drawn = count == canvasStrokeCount + 1
        canvasStrokeCount = count
        let replaying = canvas.undoManager?.isUndoing == true || canvas.undoManager?.isRedoing == true
        if drawn, !replaying, appliedTool?.tool == .highlighter, let snapped = drawingWithLastStrokeOnTextLine() {
            replaceDrawingUndoably(with: snapped)
            return
        }
        inkChanged()
    }

    private func inkChanged() {
        describeInk()
        refreshUndo()
        // Splitting reads every stroke; once per pause in the writing is
        // enough, and the model's own autosave follows it.
        inkGeneration &+= 1
        scheduleSplit(at: settleSchedule.changed(at: ProcessInfo.processInfo.systemUptime))
    }

    /// The canvas's drawing with its last stroke, a highlighter stroke just
    /// drawn along a line of a page's printed text, replaced by a straight
    /// band over that line. Nil when the stroke stays as drawn.
    private func drawingWithLastStrokeOnTextLine() -> PKDrawing? {
        var drawing = canvas.drawing
        guard let stroke = drawing.strokes.last, stroke.ink.inkType == .marker, !stroke.path.isEmpty else { return nil }
        let points = stroke.path.map { $0.location.applying(stroke.transform) }
        let middle = points.reduce(0) { $0 + $1.y } / CGFloat(points.count)
        guard let index = canvas.documentLayout.index(atY: middle) else { return nil }
        let slot = canvas.documentLayout.slots[index]
        guard let page = model.note.pages.first(where: { $0.id == slot.id }), !page.textLines.isEmpty else { return nil }
        let origin = slot.frame.origin
        let onPage = points.map { CGPoint(x: $0.x - origin.x, y: $0.y - origin.y) }
        guard let segment = NoteTextLineSnap.segment(points: onPage, lines: page.textLines) else { return nil }

        let y = origin.y + CGFloat(segment.y)
        let x0 = origin.x + CGFloat(segment.x0)
        let x1 = origin.x + CGFloat(segment.x1)
        let size = CGSize(width: segment.width, height: segment.width)
        let first = stroke.path.first
        let duration = stroke.path.last?.timeOffset ?? 0
        func point(_ x: CGFloat, _ time: TimeInterval) -> PKStrokePoint {
            PKStrokePoint(
                location: CGPoint(x: x, y: y), timeOffset: time, size: size,
                opacity: first?.opacity ?? 1, force: first?.force ?? 1, azimuth: 0, altitude: .pi / 2)
        }
        let path = PKStrokePath(
            controlPoints: [point(x0, 0), point((x0 + x1) / 2, duration / 2), point(x1, duration)],
            creationDate: stroke.path.creationDate)
        drawing.strokes[drawing.strokes.count - 1] = PKStroke(ink: stroke.ink, path: path, transform: .identity, mask: nil)
        return drawing
    }

    /// Replaces the canvas's drawing as one step the owner can undo and redo.
    private func replaceDrawingUndoably(with next: PKDrawing) {
        let previous = canvas.drawing
        isLoading = true
        canvas.drawing = next
        isLoading = false
        canvasStrokeCount = next.strokes.count
        canvas.undoManager?.registerUndo(withTarget: self) { controller in
            // Undo and redo run on the main thread, where the canvas lives.
            MainActor.assumeIsolated { controller.replaceDrawingUndoably(with: previous) }
        }
        inkChanged()
    }

    /// Splits the ink at `deadline` (seconds of system uptime) unless a
    /// newer change, a page operation or `settleInk()` gets there first.
    private func scheduleSplit(at deadline: TimeInterval) {
        let superseded = pendingSplit
        superseded?.cancel()
        pendingSplit = Task { [weak self] in
            // One reading at a time: a superseded split that is already at
            // work off the main thread ends, unused, before the next begins.
            _ = await superseded?.value
            let wait = deadline - ProcessInfo.processInfo.systemUptime
            if wait > 0 {
                try? await Task.sleep(nanoseconds: UInt64(min(wait, NoteInkSettleSchedule.pause) * 1_000_000_000))
            }
            guard let self, !Task.isCancelled else { return }
            await self.splitOffMainThread()
        }
    }

    /// The split after a pause. The canvas is read here; its strokes are
    /// compared off the main thread against a copy of the book-keeping;
    /// the result reaches the model only if nothing happened to the ink or
    /// the pages meanwhile. Whatever did happen has split the ink itself
    /// or started a pass of its own.
    private func splitOffMainThread() async {
        guard !settleSchedule.isOverdue(at: ProcessInfo.processInfo.systemUptime) else {
            settleInk()
            return
        }
        let generation = inkGeneration
        let reading = InkReading(ink: ink, drawing: canvas.drawing)
        let split = await Task.detached(priority: .userInitiated) { reading.split() }.value
        guard generation == inkGeneration, !Task.isCancelled else { return }
        pendingSplit = nil
        settleSchedule.settled()
        ink = split.ink
        for (pageID, drawing) in split.changed {
            model.setDrawing(drawing, pageID: pageID)
        }
    }

    /// Drops a split in flight, which read pages that are no longer the
    /// note's, and reads the ink it would have settled again.
    private func restartSplit() {
        inkGeneration &+= 1
        if let deadline = settleSchedule.deadline { scheduleSplit(at: deadline) }
    }

    private func describeInk() {
        let count = canvas.drawing.strokes.count
        canvas.accessibilityValue = count == 1 ? "1 stroke" : "\(count) strokes"
    }

    /// PencilKit keeps the ink it has already drawn for pages out of view.
    /// When the appearance flips while a note is open those pages would
    /// keep black ink on what is now black paper, so the drawing is handed
    /// to the canvas again. The undo history refers to the ink that was
    /// replaced and ends here.
    private func redrawInkForAppearance() {
        settleInk()
        let drawing = canvas.drawing
        guard !drawing.strokes.isEmpty else { return }
        isLoading = true
        canvas.drawing = PKDrawing()
        canvas.drawing = drawing
        canvas.undoManager?.removeAllActions()
        isLoading = false
        refreshUndo()
    }

    // MARK: Tools

    func apply(_ toolbox: NoteToolbox, allowsFingerDrawing: Bool) {
        let policy: PKCanvasViewDrawingPolicy = allowsFingerDrawing ? .anyInput : .pencilOnly
        if canvas.drawingPolicy != policy { canvas.drawingPolicy = policy }
        guard toolbox != appliedTool else { return }
        appliedTool = toolbox
        canvas.tool = Self.tool(for: toolbox)
    }

    static func tool(for toolbox: NoteToolbox) -> PKTool {
        func inking(_ type: PKInkingTool.InkType, _ style: NoteInkStyle) -> PKInkingTool {
            let range = type.validWidthRange
            let width = min(max(CGFloat(style.width), range.lowerBound), range.upperBound)
            let color = UIColor(red: style.color.red, green: style.color.green, blue: style.color.blue, alpha: 1)
            return PKInkingTool(type, color: color, width: width)
        }
        switch toolbox.tool {
        case .pen: return inking(.pen, toolbox.pen.style)
        case .pencil: return inking(.pencil, toolbox.pencil.style)
        case .highlighter: return inking(.marker, toolbox.highlighter.style)
        case .select: return PKLassoTool()
        case .eraser:
            guard toolbox.eraserMode == .partial else { return PKEraserTool(.vector) }
            let range = PKEraserTool.EraserType.bitmap.validWidthRange
            return PKEraserTool(.bitmap, width: min(max(CGFloat(toolbox.eraserWidth), range.lowerBound), range.upperBound))
        }
    }

    // MARK: Apple Pencil

    func pencilInteraction(_ interaction: UIPencilInteraction, didReceiveTap tap: UIPencilInteraction.Tap) {
        // Without the system tool picker nothing else answers a double
        // tap; it does what the owner set it to do in Settings.
        switch UIPencilInteraction.preferredTapAction {
        case .switchEraser: tools.toggleEraser()
        case .switchPrevious: tools.switchToPreviousTool()
        default: return
        }
        apply(tools.effectiveToolbox, allowsFingerDrawing: canvas.drawingPolicy == .anyInput)
    }

    func pencilInteraction(_ interaction: UIPencilInteraction, didReceiveSqueeze squeeze: UIPencilInteraction.Squeeze) {
        switch squeeze.phase {
        case .began, .ended:
            // A squeeze the owner switched off or gave to the system is
            // not the editor's, whichever of its phases arrive.
            let action = UIPencilInteraction.preferredSqueezeAction
            guard action != .ignore, action != .runSystemShortcut else { return }
            if squeeze.phase == .began {
                tools.beginSqueeze(at: squeeze.timestamp)
            } else {
                tools.endSqueeze(at: squeeze.timestamp)
            }
        case .changed: return
        case .cancelled: tools.cancelSqueeze()
        @unknown default: tools.cancelSqueeze()
        }
        // Change PencilKit's actual tool before the next Pencil sample,
        // without waiting for the toolbar's SwiftUI update.
        apply(tools.effectiveToolbox, allowsFingerDrawing: canvas.drawingPolicy == .anyInput)
    }

    // MARK: Undo

    func undo() {
        canvas.undoManager?.undo()
        refreshUndo()
    }

    func redo() {
        canvas.undoManager?.redo()
        refreshUndo()
    }

    private func refreshUndo() {
        let manager = canvas.undoManager
        if canUndo != (manager?.canUndo ?? false) { canUndo = manager?.canUndo ?? false }
        if canRedo != (manager?.canRedo ?? false) { canRedo = manager?.canRedo ?? false }
    }

    /// Two fingers tapped: undo. Three: redo.
    private func addTap(touches: Int, action: Selector) {
        let tap = UITapGestureRecognizer(target: self, action: action)
        tap.numberOfTouchesRequired = touches
        tap.allowedTouchTypes = [NSNumber(value: UITouch.TouchType.direct.rawValue)]
        tap.delegate = self
        canvas.addGestureRecognizer(tap)
    }

    @objc private func undoTapped() { undo() }
    @objc private func redoTapped() { redo() }
    @objc private func undoChanged() { refreshUndo() }

    func gestureRecognizer(
        _ gestureRecognizer: UIGestureRecognizer,
        shouldRecognizeSimultaneouslyWith otherGestureRecognizer: UIGestureRecognizer
    ) -> Bool {
        true
    }

    // MARK: Pages

    /// Adds an empty page after `pageID` and scrolls to it.
    func addPage(after pageID: String) {
        settleInk()
        guard let page = model.addPage(after: pageID) else { return }
        reload()
        scroll(toPage: page.id, animated: true)
    }

    func deletePage(_ pageID: String) {
        settleInk()
        model.deletePage(pageID)
        reload()
        scroll(toPage: model.selectedPageID, animated: false)
    }

    /// Moves a page `offset` places down the note (negative: up).
    func movePage(_ pageID: String, by offset: Int) {
        guard let index = model.note.pages.firstIndex(where: { $0.id == pageID }) else { return }
        settleInk()
        model.movePage(pageID, to: index + offset)
        reload()
        scroll(toPage: pageID, animated: false)
    }

    /// Removes all ink from a page.
    func erasePage(_ pageID: String) {
        settleInk()
        model.setDrawing(PKDrawing(), pageID: pageID)
        reload()
    }

    func scroll(toPage pageID: String, animated: Bool) {
        guard let frame = canvas.documentLayout.frame(of: pageID) else { return }
        isScrollingToPage = canvas.scroll(toDocumentY: frame.minY, animated: animated) && animated
        if !animated { refreshPageIndex() }
        model.selectedPageID = pageID
        showPageNumber()
    }

    func scroll(toPageAt index: Int, animated: Bool) {
        guard canvas.documentLayout.slots.indices.contains(index) else { return }
        scroll(toPage: canvas.documentLayout.slots[index].id, animated: animated)
    }

    // MARK: Scrolling

    func scrollViewDidScroll(_ scrollView: UIScrollView) {
        canvas.backdrop.showPages(around: canvas.visibleDocumentRect)
        // A scroll to a chosen page keeps that page current even when a
        // short last page cannot reach the middle of the view.
        guard !isScrollingToPage else { return }
        refreshPageIndex()
        if scrollView.isTracking || scrollView.isDragging || scrollView.isDecelerating { showPageNumber() }
    }

    func scrollViewDidEndScrollingAnimation(_ scrollView: UIScrollView) {
        isScrollingToPage = false
        refreshUndo()
    }

    func scrollViewDidZoom(_ scrollView: UIScrollView) {
        let percent = Int((canvas.zoomScale / canvas.fitZoom * 100).rounded())
        // Said with the canvas itself, for VoiceOver and for tests: the
        // chip is only there for a moment.
        let label = percent == 100 ? "Note pages" : "Note pages, zoomed to \(percent) percent"
        if canvas.accessibilityLabel != label { canvas.accessibilityLabel = label }
        guard scrollView.isZooming || scrollView.isZoomBouncing else { return }
        if zoomPercent != percent { zoomPercent = percent }
        zoomTimer?.cancel()
        zoomTimer = Task { [weak self] in
            try? await Task.sleep(nanoseconds: 2_000_000_000)
            guard let self, !Task.isCancelled else { return }
            self.zoomPercent = nil
        }
    }

    func scrollViewWillBeginDragging(_ scrollView: UIScrollView) {
        isScrollingToPage = false
    }

    private func refreshPageIndex() {
        let visible = canvas.visibleDocumentRect
        guard let index = canvas.documentLayout.index(atY: visible.midY) else { return }
        let id = canvas.documentLayout.slots[index].id
        if index != pageIndex { pageIndex = index }
        if model.selectedPageID != id, !isLoading { model.selectedPageID = id }
    }

    private func showPageNumber() {
        if !showsPageNumber { showsPageNumber = true }
        if let index = canvas.documentLayout.slots.firstIndex(where: { $0.id == model.selectedPageID }), index != pageIndex {
            pageIndex = index
        }
        pageNumberTimer?.cancel()
        pageNumberTimer = Task { [weak self] in
            try? await Task.sleep(nanoseconds: 1_800_000_000)
            guard let self, !Task.isCancelled else { return }
            self.showsPageNumber = false
        }
    }
}

/// What a split off the main thread reads and hands back: the canvas's
/// drawing as it was, and a copy of the book-keeping that becomes the new
/// one. All of it is values the pass alone owns; only PencilKit's ink type,
/// held by the stroke signatures, is not declared `Sendable`.
private struct InkReading: @unchecked Sendable {
    var ink: NoteDocumentInk
    let drawing: PKDrawing
    var changed: [String: PKDrawing] = [:]

    func split() -> InkReading {
        var next = self
        next.changed = next.ink.split(drawing)
        return next
    }
}
#endif
