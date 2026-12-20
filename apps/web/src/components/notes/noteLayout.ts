/**
 * Where a note's pages sit in the scrolling document, and the arithmetic
 * between the three coordinate spaces the editor uses:
 *
 * - page points: origin at a page's top-left corner, what ink and pictures store;
 * - document points: every page stacked vertically, unzoomed;
 * - screen pixels: relative to the scroll viewport's top-left corner.
 */

export interface NotePoint {
  readonly x: number;
  readonly y: number;
}

export interface NotePageSize {
  readonly width: number;
  readonly height: number;
}

/** A page's rectangle in document points. */
export interface NotePageFrame extends NotePageSize {
  readonly index: number;
  readonly x: number;
  readonly y: number;
}

export interface NoteLayout {
  readonly frames: ReadonlyArray<NotePageFrame>;
  readonly width: number;
  readonly height: number;
}

/** The scroll viewport: its zoom, scroll offsets and size in screen pixels. */
export interface NoteView {
  readonly zoom: number;
  readonly scrollLeft: number;
  readonly scrollTop: number;
  readonly viewportWidth: number;
  readonly viewportHeight: number;
}

export const NOTE_PAGE_GAP = 20;
export const NOTE_DOCUMENT_MARGIN = 24;
const NOTE_ZOOM_MINIMUM = 0.25;
export const NOTE_ZOOM_MAXIMUM = 5;
export const NOTE_ZOOM_STEP = 1.25;

/** Backing pixels one page canvas may hold; three canvases are stacked per page. */
const NOTE_CANVAS_MAXIMUM_PIXELS = 12_000_000;

/** Stacks pages top to bottom, each centred on the widest one. */
export function layoutNotePages(pages: ReadonlyArray<NotePageSize>): NoteLayout {
  const widest = pages.reduce((width, page) => Math.max(width, page.width), 0);
  const width = widest + NOTE_DOCUMENT_MARGIN * 2;
  let y = NOTE_DOCUMENT_MARGIN;
  const frames = pages.map((page, index): NotePageFrame => {
    const frame = { index, x: (width - page.width) / 2, y, width: page.width, height: page.height };
    y += page.height + NOTE_PAGE_GAP;
    return frame;
  });
  const height =
    pages.length === 0 ? NOTE_DOCUMENT_MARGIN * 2 : y - NOTE_PAGE_GAP + NOTE_DOCUMENT_MARGIN;
  return { frames, width, height };
}

function clampNoteZoom(zoom: number): number {
  if (!Number.isFinite(zoom)) return 1;
  return Math.min(NOTE_ZOOM_MAXIMUM, Math.max(NOTE_ZOOM_MINIMUM, zoom));
}

/** The zoom at which the document is exactly as wide as the viewport. */
export function fitWidthZoom(layout: NoteLayout, viewportWidth: number): number {
  if (layout.width <= 0 || viewportWidth <= 0) return 1;
  return clampNoteZoom(viewportWidth / layout.width);
}

/** Screen pixels the document is pushed right by when it is narrower than the viewport. */
function documentInsetX(layout: NoteLayout, view: Pick<NoteView, "zoom" | "viewportWidth">) {
  return Math.max(0, (view.viewportWidth - layout.width * view.zoom) / 2);
}

export function screenToDocument(layout: NoteLayout, view: NoteView, screen: NotePoint): NotePoint {
  return {
    x: (screen.x + view.scrollLeft - documentInsetX(layout, view)) / view.zoom,
    y: (screen.y + view.scrollTop) / view.zoom,
  };
}

export function documentToScreen(layout: NoteLayout, view: NoteView, point: NotePoint): NotePoint {
  return {
    x: point.x * view.zoom + documentInsetX(layout, view) - view.scrollLeft,
    y: point.y * view.zoom - view.scrollTop,
  };
}

export function documentToPage(frame: NotePageFrame, point: NotePoint): NotePoint {
  return { x: point.x - frame.x, y: point.y - frame.y };
}

export function pageToDocument(frame: NotePageFrame, point: NotePoint): NotePoint {
  return { x: point.x + frame.x, y: point.y + frame.y };
}

/** The page under a document point, null in the gaps and margins. */
export function pageAtDocumentPoint(layout: NoteLayout, point: NotePoint): NotePageFrame | null {
  let low = 0;
  let high = layout.frames.length - 1;
  while (low <= high) {
    const middle = (low + high) >> 1;
    const frame = layout.frames[middle]!;
    if (point.y < frame.y) high = middle - 1;
    else if (point.y > frame.y + frame.height) low = middle + 1;
    else return point.x >= frame.x && point.x <= frame.x + frame.width ? frame : null;
  }
  return null;
}

/** A page point held inside its page, for a stroke that runs off the edge. */
export function clampToPage(size: NotePageSize, point: NotePoint): NotePoint {
  return {
    x: Math.min(size.width, Math.max(0, point.x)),
    y: Math.min(size.height, Math.max(0, point.y)),
  };
}

/**
 * Inclusive indexes of the pages within `overscan` screen pixels of the
 * viewport, null when no page is. Pages outside it hold no canvases.
 */
export function visiblePageRange(
  layout: NoteLayout,
  view: NoteView,
  overscan: number,
): { readonly first: number; readonly last: number } | null {
  const top = (view.scrollTop - overscan) / view.zoom;
  const bottom = (view.scrollTop + view.viewportHeight + overscan) / view.zoom;
  let first = -1;
  let last = -1;
  for (const frame of layout.frames) {
    if (frame.y + frame.height < top) continue;
    if (frame.y > bottom) break;
    if (first === -1) first = frame.index;
    last = frame.index;
  }
  return first === -1 ? null : { first, last };
}

/** Index of the page that covers the middle of the viewport, or the nearest to it. */
export function focusedPageIndex(layout: NoteLayout, view: NoteView): number {
  const middle = (view.scrollTop + view.viewportHeight / 2) / view.zoom;
  let nearest = 0;
  let nearestDistance = Number.POSITIVE_INFINITY;
  for (const frame of layout.frames) {
    const distance =
      middle < frame.y ? frame.y - middle : Math.max(0, middle - (frame.y + frame.height));
    if (distance < nearestDistance) {
      nearest = frame.index;
      nearestDistance = distance;
    }
  }
  return nearest;
}

function maximumScroll(layout: NoteLayout, view: Omit<NoteView, "scrollLeft" | "scrollTop">) {
  return {
    left: Math.max(0, layout.width * view.zoom - view.viewportWidth),
    top: Math.max(0, layout.height * view.zoom - view.viewportHeight),
  };
}

/**
 * The view after zooming to `zoom` with the document point under `anchor`
 * (screen pixels) kept where it is, as far as the scroll range allows.
 */
export function zoomAboutPoint(
  layout: NoteLayout,
  view: NoteView,
  zoom: number,
  anchor: NotePoint,
): NoteView {
  const nextZoom = clampNoteZoom(zoom);
  const held = screenToDocument(layout, view, anchor);
  const next = { ...view, zoom: nextZoom };
  const limit = maximumScroll(layout, next);
  return {
    ...next,
    scrollLeft: Math.min(
      limit.left,
      Math.max(0, held.x * nextZoom + documentInsetX(layout, next) - anchor.x),
    ),
    scrollTop: Math.min(limit.top, Math.max(0, held.y * nextZoom - anchor.y)),
  };
}

/** The scroll offset that puts a page's top edge just under the viewport's. */
export function scrollTopForPage(layout: NoteLayout, view: NoteView, index: number): number {
  const frame = layout.frames[index];
  if (frame === undefined) return view.scrollTop;
  const limit = maximumScroll(layout, view);
  return Math.min(limit.top, Math.max(0, (frame.y - NOTE_PAGE_GAP / 2) * view.zoom));
}

/** Zoom factor for one wheel event of a pinch or a Ctrl/Cmd scroll. */
export function wheelZoomFactor(deltaY: number, deltaMode: number): number {
  const pixels = deltaMode === 1 ? deltaY * 16 : deltaMode === 2 ? deltaY * 400 : deltaY;
  return Math.exp(-Math.max(-120, Math.min(120, pixels)) * 0.01);
}

/**
 * Backing pixels per page point for a page canvas: the device's resolution at
 * this zoom, lowered when the canvas would exceed `maximumPixels`.
 */
export function canvasBackingScale(
  size: NotePageSize,
  zoom: number,
  devicePixelRatio: number,
  maximumPixels = NOTE_CANVAS_MAXIMUM_PIXELS,
): number {
  const wanted = Math.max(0.1, zoom * (devicePixelRatio > 0 ? devicePixelRatio : 1));
  const area = size.width * size.height;
  if (area <= 0) return wanted;
  return Math.min(wanted, Math.sqrt(maximumPixels / area));
}
