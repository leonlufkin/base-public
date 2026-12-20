import { notePaperFill } from "@t3tools/shared/baseInk/paper";
import {
  memo,
  useCallback,
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type DragEvent as ReactDragEvent,
  type Ref,
} from "react";

import { cn, randomUUID } from "~/lib/utils";

import { NoteCanvasInput, NoteCanvasStage } from "./noteCanvasInput";
import type { NoteEditorController, NoteSelection } from "./noteEditorController";
import type { DocPage, NoteDoc } from "./noteDocument";
import {
  canvasBackingScale,
  documentToPage,
  fitWidthZoom,
  focusedPageIndex,
  layoutNotePages,
  pageAtDocumentPoint,
  screenToDocument,
  scrollTopForPage,
  visiblePageRange,
  wheelZoomFactor,
  zoomAboutPoint,
  type NotePoint,
  type NoteView,
} from "./noteLayout";
import { NotePageLayers } from "./notePageLayers";
import type { NotePictureCache } from "./notePictureCache";
import type { NoteToolSettings } from "./noteTools";

/** Screen pixels beyond the viewport within which pages keep their canvases. */
const PAGE_OVERSCAN = 600;
/** Quiet time after the last zoom step before pages are drawn again at the new resolution. */
const RASTER_SETTLE_MS = 140;
/** The widest a note opens at; `fitWidth` goes further when asked. */
const INITIAL_ZOOM_MAXIMUM = 1.5;

export interface NoteCanvasHandle {
  /** Zooms about the middle of the viewport. */
  readonly zoomBy: (factor: number) => void;
  /** Makes the pages as wide as the viewport. */
  readonly fitWidth: () => void;
  /** Brings a page to the top of the viewport, once it exists. */
  readonly scrollToPage: (pageId: string) => void;
  /** The page in the middle of the viewport and the page point there. */
  readonly viewportCenter: () => { readonly pageId: string; readonly point: NotePoint } | null;
}

/** The canvases of one page near the viewport. The parent sizes and places it. */
const NotePageView = memo(function NotePageView(props: {
  readonly page: DocPage;
  /** Backing pixels per page point. */
  readonly scale: number;
  readonly zoom: number;
  readonly selection: NoteSelection | null;
  readonly stage: NoteCanvasStage;
  readonly pictures: NotePictureCache;
}) {
  const { page, scale, zoom, selection, stage, pictures } = props;
  const committedRef = useRef<HTMLCanvasElement>(null);
  const overlayRef = useRef<HTMLCanvasElement>(null);
  const mounted = useRef<{ layers: NotePageLayers; unregister: () => void } | null>(null);

  // Runs after every render: the layers decide what, if anything, to draw again.
  useLayoutEffect(() => {
    const committed = committedRef.current;
    const overlay = overlayRef.current;
    if (committed === null || overlay === null) return;
    if (mounted.current === null) {
      const layers = new NotePageLayers(committed, overlay, pictures, page);
      mounted.current = { layers, unregister: stage.register(page.id, layers) };
    }
    mounted.current.layers.update({ page, scale, zoom, selection });
    mounted.current.layers.paint();
  });
  useLayoutEffect(
    () => () => {
      mounted.current?.unregister();
      mounted.current = null;
    },
    [],
  );

  return (
    <>
      <canvas ref={committedRef} className="pointer-events-none absolute inset-0 size-full" />
      <canvas ref={overlayRef} className="pointer-events-none absolute inset-0 size-full" />
    </>
  );
});

/**
 * The note's pages in a scrolling, zoomable viewport. Pages near the viewport
 * hold canvases; pointer input is handled outside React and reaches the note
 * through the controller when a gesture ends.
 */
export function NoteCanvas(props: {
  readonly controller: NoteEditorController;
  readonly doc: NoteDoc;
  readonly selection: NoteSelection | null;
  readonly tools: NoteToolSettings;
  /** False while the note cannot be edited: every drag then pans. */
  readonly editable: boolean;
  readonly handleRef: Ref<NoteCanvasHandle>;
  readonly onViewChange: (view: { readonly zoom: number; readonly pageIndex: number }) => void;
  /** Files dropped on a page, with the page point they were dropped at. */
  readonly onDropFiles: (pageId: string, files: ReadonlyArray<File>, point: NotePoint) => void;
}) {
  const { controller, doc, selection, tools, editable, onViewChange, onDropFiles } = props;
  const viewportRef = useRef<HTMLDivElement>(null);
  const stage = useMemo(() => new NoteCanvasStage(), []);
  const layout = useMemo(() => layoutNotePages(doc), [doc]);
  const [zoom, setZoom] = useState(1);
  const [rasterZoom, setRasterZoom] = useState(1);
  const [devicePixelRatio, setDevicePixelRatio] = useState(() => window.devicePixelRatio);
  const [visible, setVisible] = useState<{ first: number; last: number } | null>(null);
  const [pageIndex, setPageIndex] = useState(0);
  const [panHeld, setPanHeld] = useState(false);

  // What the pointer input and the wheel read between renders.
  const live = useRef({ layout, doc, zoom, tools, panHeld });
  /** Zoom asked for but not yet rendered, and the scroll offsets that go with it. */
  const pending = useRef<{ zoom: number; left: number; top: number } | null>(null);
  const pendingPage = useRef<string | null>(null);
  const fitted = useRef(false);
  const inputRef = useRef<NoteCanvasInput | null>(null);

  /**
   * The viewport as it will be once a zoom that was asked for is rendered.
   * A zoom that is rendered already has its scroll offsets applied here.
   */
  const readView = useCallback((): NoteView | null => {
    const element = viewportRef.current;
    if (element === null) return null;
    const target = pending.current;
    if (target !== null && target.zoom === live.current.zoom) {
      pending.current = null;
      element.scrollLeft = target.left;
      element.scrollTop = target.top;
    }
    return {
      zoom: pending.current?.zoom ?? live.current.zoom,
      scrollLeft: pending.current?.left ?? element.scrollLeft,
      scrollTop: pending.current?.top ?? element.scrollTop,
      viewportWidth: element.clientWidth,
      viewportHeight: element.clientHeight,
    };
  }, []);

  /** Recomputes which pages are near the viewport and which one is in its middle. */
  const measure = useCallback(() => {
    const view = readView();
    if (view === null) return;
    const range = visiblePageRange(live.current.layout, view, PAGE_OVERSCAN);
    setVisible((current) =>
      current?.first === range?.first && current?.last === range?.last ? current : range,
    );
    setPageIndex(focusedPageIndex(live.current.layout, view));
  }, [readView]);

  const applyZoom = useCallback(
    (next: number, anchor?: NotePoint) => {
      const view = readView();
      if (view === null) return;
      const target = zoomAboutPoint(
        live.current.layout,
        view,
        next,
        anchor ?? { x: view.viewportWidth / 2, y: view.viewportHeight / 2 },
      );
      if (target.zoom === view.zoom) return;
      pending.current = { zoom: target.zoom, left: target.scrollLeft, top: target.scrollTop };
      setZoom(target.zoom);
    },
    [readView],
  );

  const showPendingPage = useCallback(() => {
    const element = viewportRef.current;
    const view = readView();
    if (element === null || view === null || pendingPage.current === null) return;
    const index = live.current.doc.findIndex((page) => page.id === pendingPage.current);
    if (index === -1) return;
    pendingPage.current = null;
    element.scrollTop = scrollTopForPage(live.current.layout, view, index);
  }, [readView]);

  // `readView` inside these applies the scroll offsets that go with a zoom once it is rendered.
  useLayoutEffect(() => {
    live.current = { layout, doc, zoom, tools, panHeld };
    showPendingPage();
    measure();
  }, [layout, doc, zoom, tools, panHeld, measure, showPendingPage]);

  const erasing = editable && tools.tool === "eraser";
  useEffect(() => {
    if (!erasing) inputRef.current?.clearHover();
  }, [erasing]);

  useEffect(() => {
    onViewChange({ zoom, pageIndex });
  }, [onViewChange, zoom, pageIndex]);

  // Pages keep their pixels while a pinch is under way and are drawn again once it rests.
  useEffect(() => {
    const timer = setTimeout(() => setRasterZoom(zoom), RASTER_SETTLE_MS);
    return () => clearTimeout(timer);
  }, [zoom]);

  useEffect(
    () => controller.pictures.subscribe(() => stage.invalidatePictures()),
    [controller, stage],
  );
  useEffect(() => () => stage.dispose(), [stage]);

  useEffect(() => {
    const element = viewportRef.current;
    if (element === null) return;
    const input = new NoteCanvasInput({
      controller,
      stage,
      element,
      layout: () => live.current.layout,
      zoom: () => live.current.zoom,
      tools: () => live.current.tools,
      panHeld: () => live.current.panHeld,
      mintId: randomUUID,
    });
    inputRef.current = input;
    const detach = input.attach();
    return () => {
      detach();
      inputRef.current = null;
    };
  }, [controller, stage]);

  useEffect(() => {
    const element = viewportRef.current;
    if (element === null) return;
    const abort = new AbortController();
    const anchorOf = (event: { readonly clientX: number; readonly clientY: number }) => {
      const rect = element.getBoundingClientRect();
      return { x: event.clientX - rect.left, y: event.clientY - rect.top };
    };
    let frame: number | null = null;
    element.addEventListener(
      "scroll",
      () => {
        frame ??= requestAnimationFrame(() => {
          frame = null;
          measure();
        });
      },
      { passive: true, signal: abort.signal },
    );
    // A trackpad pinch arrives as a wheel event with the Control key set.
    element.addEventListener(
      "wheel",
      (event) => {
        if (!event.ctrlKey && !event.metaKey) return;
        event.preventDefault();
        const current = pending.current?.zoom ?? live.current.zoom;
        applyZoom(current * wheelZoomFactor(event.deltaY, event.deltaMode), anchorOf(event));
      },
      { passive: false, signal: abort.signal },
    );
    // Safari reports a pinch as gesture events instead.
    let gestureZoom = 1;
    element.addEventListener(
      "gesturestart",
      (event) => {
        event.preventDefault();
        gestureZoom = pending.current?.zoom ?? live.current.zoom;
      },
      { signal: abort.signal },
    );
    element.addEventListener(
      "gesturechange",
      (event) => {
        event.preventDefault();
        if (!("scale" in event) || typeof event.scale !== "number") return;
        const at =
          "clientX" in event &&
          typeof event.clientX === "number" &&
          "clientY" in event &&
          typeof event.clientY === "number"
            ? anchorOf({ clientX: event.clientX, clientY: event.clientY })
            : undefined;
        applyZoom(gestureZoom * event.scale, at);
      },
      { signal: abort.signal },
    );
    const observer = new ResizeObserver(() => {
      setDevicePixelRatio(window.devicePixelRatio);
      if (!fitted.current && element.clientWidth > 0 && live.current.layout.frames.length > 0) {
        fitted.current = true;
        const fit = Math.min(
          fitWidthZoom(live.current.layout, element.clientWidth),
          INITIAL_ZOOM_MAXIMUM,
        );
        // `pending` is cleared by the render the new zoom causes, so it is set only when there is one.
        if (fit !== live.current.zoom) {
          pending.current = { zoom: fit, left: 0, top: 0 };
          setZoom(fit);
          setRasterZoom(fit);
        }
      }
      measure();
    });
    observer.observe(element);
    return () => {
      abort.abort();
      observer.disconnect();
      if (frame !== null) cancelAnimationFrame(frame);
    };
  }, [applyZoom, measure]);

  // Holding Space turns any drag into a pan, as in drawing programs.
  useEffect(() => {
    const abort = new AbortController();
    const typing = (target: EventTarget | null) =>
      target instanceof HTMLElement &&
      (target.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(target.tagName));
    window.addEventListener(
      "keydown",
      (event) => {
        if (event.code !== "Space" || typing(event.target) || event.defaultPrevented) return;
        if (event.target instanceof HTMLElement && event.target.closest("button, [role=menu]")) {
          return;
        }
        event.preventDefault();
        setPanHeld(true);
      },
      { signal: abort.signal },
    );
    window.addEventListener(
      "keyup",
      (event) => {
        if (event.code === "Space") setPanHeld(false);
      },
      { signal: abort.signal },
    );
    window.addEventListener("blur", () => setPanHeld(false), { signal: abort.signal });
    return () => abort.abort();
  }, []);

  useImperativeHandle(
    props.handleRef,
    () => ({
      zoomBy: (factor) => applyZoom((pending.current?.zoom ?? live.current.zoom) * factor),
      fitWidth: () => {
        const element = viewportRef.current;
        if (element !== null) applyZoom(fitWidthZoom(live.current.layout, element.clientWidth));
      },
      scrollToPage: (pageId) => {
        // The caller has usually just added or moved the page: scroll once the pages are laid out again.
        pendingPage.current = pageId;
        requestAnimationFrame(showPendingPage);
      },
      viewportCenter: () => {
        const view = readView();
        if (view === null) return null;
        const { layout: current, doc: pages } = live.current;
        const center = screenToDocument(current, view, {
          x: view.viewportWidth / 2,
          y: view.viewportHeight / 2,
        });
        const frame =
          pageAtDocumentPoint(current, center) ?? current.frames[focusedPageIndex(current, view)];
        const page = frame === undefined ? undefined : pages[frame.index];
        if (frame === undefined || page === undefined) return null;
        const point = documentToPage(frame, center);
        const inside =
          point.x >= 0 && point.x <= frame.width && point.y >= 0 && point.y <= frame.height;
        return {
          pageId: page.id,
          point: inside ? point : { x: frame.width / 2, y: frame.height / 2 },
        };
      },
    }),
    [applyZoom, readView],
  );

  const handleDrop = (event: ReactDragEvent<HTMLDivElement>) => {
    const element = viewportRef.current;
    const view = readView();
    const files = Array.from(event.dataTransfer.files);
    if (element === null || view === null || files.length === 0) return;
    event.preventDefault();
    const rect = element.getBoundingClientRect();
    const dropped = screenToDocument(layout, view, {
      x: event.clientX - rect.left - element.clientLeft,
      y: event.clientY - rect.top - element.clientTop,
    });
    const frame = pageAtDocumentPoint(layout, dropped) ?? layout.frames[pageIndex];
    const page = frame === undefined ? undefined : doc[frame.index];
    if (frame === undefined || page === undefined) return;
    onDropFiles(page.id, files, documentToPage(frame, dropped));
  };

  const panning = panHeld || tools.tool === "pan" || !editable;
  return (
    <div
      ref={viewportRef}
      tabIndex={-1}
      aria-label="Note pages"
      className={cn(
        "relative min-h-0 min-w-0 flex-1 overflow-auto overscroll-contain bg-muted/50 outline-none select-none",
        panning ? "cursor-grab touch-auto" : "cursor-crosshair touch-none",
      )}
      data-t3-surface="note-canvas"
      onDragOver={(event) => {
        if (editable && event.dataTransfer.types.includes("Files")) event.preventDefault();
      }}
      onDrop={editable ? handleDrop : undefined}
    >
      <div
        className="relative mx-auto"
        style={{ width: layout.width * zoom, height: layout.height * zoom }}
      >
        {layout.frames.map((frame) => {
          const page = doc[frame.index];
          if (page === undefined) return null;
          const near =
            visible !== null && frame.index >= visible.first && frame.index <= visible.last;
          return (
            <div
              key={page.id}
              className="absolute overflow-hidden rounded-xs shadow-sm ring-1 ring-border/70"
              style={{
                left: frame.x * zoom,
                top: frame.y * zoom,
                width: frame.width * zoom,
                height: frame.height * zoom,
                backgroundColor: notePaperFill(page.paperColor),
              }}
            >
              {near ? (
                <NotePageView
                  page={page}
                  scale={canvasBackingScale(page, rasterZoom, devicePixelRatio)}
                  zoom={zoom}
                  selection={selection?.pageId === page.id ? selection : null}
                  stage={stage}
                  pictures={controller.pictures}
                />
              ) : null}
              {page.frozen === null ? null : (
                <p className="absolute inset-x-2 top-2 rounded-md border border-warning/32 bg-warning-surface px-2.5 py-1.5 text-xs text-warning-foreground shadow-xs">
                  <span className="font-medium">Read-only page. </span>
                  {page.frozen.reason}
                </p>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}
