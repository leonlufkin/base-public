import { describe, expect, it } from "vite-plus/test";

import {
  NOTE_DOCUMENT_MARGIN,
  NOTE_PAGE_GAP,
  NOTE_ZOOM_MAXIMUM,
  canvasBackingScale,
  clampToPage,
  documentToPage,
  documentToScreen,
  fitWidthZoom,
  focusedPageIndex,
  layoutNotePages,
  pageAtDocumentPoint,
  pageToDocument,
  screenToDocument,
  scrollTopForPage,
  visiblePageRange,
  wheelZoomFactor,
  zoomAboutPoint,
  type NoteView,
} from "./noteLayout";

const pages = [
  { width: 768, height: 1024 },
  { width: 400, height: 500 },
  { width: 768, height: 1024 },
];
const layout = layoutNotePages(pages);

function view(overrides: Partial<NoteView> = {}): NoteView {
  return {
    zoom: 1,
    scrollLeft: 0,
    scrollTop: 0,
    viewportWidth: 1000,
    viewportHeight: 800,
    ...overrides,
  };
}

describe("layoutNotePages", () => {
  it("stacks pages with a gap and centres narrower ones", () => {
    expect(layout.width).toBe(768 + NOTE_DOCUMENT_MARGIN * 2);
    expect(layout.frames[0]).toMatchObject({ x: NOTE_DOCUMENT_MARGIN, y: NOTE_DOCUMENT_MARGIN });
    expect(layout.frames[1]).toMatchObject({
      x: (layout.width - 400) / 2,
      y: NOTE_DOCUMENT_MARGIN + 1024 + NOTE_PAGE_GAP,
    });
    expect(layout.height).toBe(NOTE_DOCUMENT_MARGIN * 2 + 1024 + 500 + 1024 + NOTE_PAGE_GAP * 2);
  });

  it("gives an empty note only its margins", () => {
    expect(layoutNotePages([])).toEqual({
      frames: [],
      width: NOTE_DOCUMENT_MARGIN * 2,
      height: NOTE_DOCUMENT_MARGIN * 2,
    });
  });
});

describe("coordinate spaces", () => {
  it("round-trips screen and document points at any zoom and scroll", () => {
    const zoomed = view({ zoom: 1.7, scrollLeft: 120, scrollTop: 900 });
    const screen = { x: 333, y: 421 };
    const back = documentToScreen(layout, zoomed, screenToDocument(layout, zoomed, screen));
    expect(back.x).toBeCloseTo(screen.x);
    expect(back.y).toBeCloseTo(screen.y);
  });

  it("accounts for the inset of a document narrower than the viewport", () => {
    const wide = view({ viewportWidth: 2000 });
    const inset = (2000 - layout.width) / 2;
    expect(screenToDocument(layout, wide, { x: inset, y: 0 })).toEqual({ x: 0, y: 0 });
  });

  it("round-trips document and page points", () => {
    const frame = layout.frames[1]!;
    expect(documentToPage(frame, pageToDocument(frame, { x: 10, y: 20 }))).toEqual({
      x: 10,
      y: 20,
    });
  });

  it("finds the page under a point and nothing in the gaps", () => {
    const second = layout.frames[1]!;
    expect(pageAtDocumentPoint(layout, { x: second.x + 1, y: second.y + 1 })?.index).toBe(1);
    expect(pageAtDocumentPoint(layout, { x: second.x - 5, y: second.y + 1 })).toBeNull();
    expect(pageAtDocumentPoint(layout, { x: second.x + 1, y: second.y - 5 })).toBeNull();
    expect(pageAtDocumentPoint(layout, { x: 100, y: layout.height + 10 })).toBeNull();
  });

  it("holds a point inside its page", () => {
    expect(clampToPage(pages[1]!, { x: -4, y: 900 })).toEqual({ x: 0, y: 500 });
  });
});

describe("visiblePageRange", () => {
  it("includes only pages near the viewport", () => {
    expect(visiblePageRange(layout, view(), 0)).toEqual({ first: 0, last: 0 });
    expect(visiblePageRange(layout, view({ scrollTop: 600 }), 0)).toEqual({ first: 0, last: 1 });
    expect(visiblePageRange(layout, view({ scrollTop: 600 }), 600)).toEqual({ first: 0, last: 2 });
  });

  it("follows zoom", () => {
    expect(visiblePageRange(layout, view({ zoom: 0.25 }), 0)).toEqual({ first: 0, last: 2 });
  });

  it("is null for a note without pages", () => {
    expect(visiblePageRange(layoutNotePages([]), view(), 100)).toBeNull();
  });
});

describe("focusedPageIndex", () => {
  it("is the page across the middle of the viewport", () => {
    expect(focusedPageIndex(layout, view())).toBe(0);
    expect(focusedPageIndex(layout, view({ scrollTop: layout.frames[1]!.y - 100 }))).toBe(1);
    expect(focusedPageIndex(layout, view({ scrollTop: layout.height }))).toBe(2);
  });
});

describe("zoomAboutPoint", () => {
  it("keeps the document point under the cursor in place", () => {
    const before = view({ scrollLeft: 0, scrollTop: 500, viewportWidth: 600 });
    const anchor = { x: 300, y: 250 };
    const held = screenToDocument(layout, before, anchor);
    const after = zoomAboutPoint(layout, before, 2, anchor);
    const now = documentToScreen(layout, after, held);
    expect(after.zoom).toBe(2);
    expect(now.x).toBeCloseTo(anchor.x);
    expect(now.y).toBeCloseTo(anchor.y);
  });

  it("clamps zoom and scroll to their ranges", () => {
    const after = zoomAboutPoint(layout, view(), 100, { x: 0, y: 0 });
    expect(after.zoom).toBe(NOTE_ZOOM_MAXIMUM);
    expect(after.scrollLeft).toBe(0);
    const out = zoomAboutPoint(layout, view({ scrollTop: 2000 }), 0.25, { x: 500, y: 400 });
    expect(out.scrollTop).toBe(0);
    expect(out.scrollLeft).toBe(0);
  });
});

describe("fitWidthZoom", () => {
  it("makes the document as wide as the viewport", () => {
    expect(fitWidthZoom(layout, layout.width * 1.5)).toBeCloseTo(1.5);
    expect(fitWidthZoom(layout, 0)).toBe(1);
  });
});

describe("scrollTopForPage", () => {
  it("puts the page at the top of the viewport", () => {
    const top = scrollTopForPage(layout, view({ zoom: 2 }), 1);
    expect(top).toBe((layout.frames[1]!.y - NOTE_PAGE_GAP / 2) * 2);
  });

  it("leaves the scroll alone for a page that does not exist", () => {
    expect(scrollTopForPage(layout, view({ scrollTop: 77 }), 9)).toBe(77);
  });
});

describe("wheelZoomFactor", () => {
  it("zooms in on negative deltas and bounds one event", () => {
    expect(wheelZoomFactor(-10, 0)).toBeGreaterThan(1);
    expect(wheelZoomFactor(10, 0)).toBeLessThan(1);
    expect(wheelZoomFactor(-10_000, 0)).toBeCloseTo(Math.exp(1.2));
  });
});

describe("canvasBackingScale", () => {
  it("is the device scale when the canvas fits", () => {
    expect(canvasBackingScale({ width: 768, height: 1024 }, 1, 2)).toBe(2);
  });

  it("lowers the scale so the canvas stays within its pixel bound", () => {
    const scale = canvasBackingScale({ width: 768, height: 1024 }, 5, 2, 4_000_000);
    expect(768 * 1024 * scale * scale).toBeCloseTo(4_000_000);
  });
});
