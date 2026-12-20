import type { NotePagePicture } from "@t3tools/contracts";
import {
  erasePath,
  removeStrokes,
  strokeFromInput,
  strokesInsidePolygon,
  strokesTouching,
  transformStrokes,
  type InkInputPoint,
  type InkPen,
} from "@t3tools/shared/baseInk/edit";
import type { InkDocument } from "@t3tools/shared/baseInk/format";

import { pageLoosePictures } from "./noteDocument";
import type { NoteEditorController } from "./noteEditorController";
import { rectContainsPoint, strokesBounds } from "./noteInkSelection";
import {
  clampToPage,
  documentToPage,
  pageAtDocumentPoint,
  screenToDocument,
  type NoteLayout,
  type NotePageFrame,
  type NotePoint,
  type NoteView,
} from "./noteLayout";
import {
  NO_PAGE_TRANSIENT,
  SELECTION_HANDLE_RADIUS,
  SELECTION_MARGIN,
  type NotePageLayers,
  type PageTransient,
} from "./notePageLayers";
import {
  highlighterStrokeOnTextLine,
  inkPenFor,
  isNoteInkTool,
  pointerPressure,
  type NoteToolSettings,
} from "./noteTools";
import {
  PICTURE_ROTATE_HANDLE_OFFSET,
  movePicture,
  pictureAtPoint,
  pictureContainsPoint,
  pictureHandleAt,
  resizePicture,
  rotatePicture,
  type PictureHandle,
} from "./pictureGeometry";

/** Readings after which a stroke is committed and the next begins, so one stroke stays quick to fit. */
const MAXIMUM_STROKE_READINGS = 8_000;
/** Screen pixels a pointer may move and still count as a click. */
const CLICK_SLOP = 4;
/** Smoothing for pointers that report whole pixels, in screen pixels. */
const COARSE_POINTER_SMOOTHING = 3;

/** The pages on screen and when they are drawn. */
export class NoteCanvasStage {
  readonly #layers = new Map<string, NotePageLayers>();
  #frame: number | null = null;

  register(pageId: string, layers: NotePageLayers): () => void {
    this.#layers.set(pageId, layers);
    return () => {
      if (this.#layers.get(pageId) === layers) this.#layers.delete(pageId);
    };
  }

  layers(pageId: string): NotePageLayers | undefined {
    return this.#layers.get(pageId);
  }

  /** Draws every page whose content changed, now. */
  paint(): void {
    if (this.#frame !== null) cancelAnimationFrame(this.#frame);
    this.#frame = null;
    for (const layers of this.#layers.values()) layers.paint();
  }

  /** Draws changed pages in the next frame; any number of calls make one drawing. */
  schedule(): void {
    this.#frame ??= requestAnimationFrame(() => {
      this.#frame = null;
      this.paint();
    });
  }

  /** Pictures loaded: every page is drawn again with them. */
  invalidatePictures(): void {
    for (const layers of this.#layers.values()) layers.invalidateCommitted();
    this.schedule();
  }

  dispose(): void {
    if (this.#frame !== null) cancelAnimationFrame(this.#frame);
    this.#layers.clear();
  }
}

/** What the input needs from the component that owns the scrolling viewport. */
export interface NoteCanvasHost {
  readonly controller: NoteEditorController;
  readonly stage: NoteCanvasStage;
  /** The scrolling element the pages are in. */
  readonly element: HTMLElement;
  readonly layout: () => NoteLayout;
  readonly zoom: () => number;
  readonly tools: () => NoteToolSettings;
  /** Whether a drag pans whatever the tool, as while Space is held. */
  readonly panHeld: () => boolean;
  /** A new lowercase UUID. */
  readonly mintId: () => string;
}

interface PageGesture {
  readonly pointerId: number;
  readonly pageId: string;
  readonly frame: NotePageFrame;
}

type Gesture =
  | {
      readonly kind: "pan";
      readonly pointerId: number;
      readonly x: number;
      readonly y: number;
      readonly left: number;
      readonly top: number;
    }
  | (PageGesture & {
      readonly kind: "draw";
      readonly pen: InkPen;
      readonly smoothing: number;
      id: string;
      created: number;
      points: Array<InkInputPoint>;
      /** Part of the stroke was committed already, so what is left is not the whole of it. */
      split: boolean;
    })
  | (PageGesture & {
      readonly kind: "erase";
      readonly partial: boolean;
      readonly radius: number;
      readonly original: InkDocument;
      working: InkDocument;
      last: NotePoint;
    })
  | (PageGesture & {
      readonly kind: "lasso";
      readonly startX: number;
      readonly startY: number;
      moved: boolean;
      points: Array<NotePoint>;
    })
  | (PageGesture & {
      readonly kind: "move-strokes";
      readonly ids: ReadonlySet<string>;
      readonly start: NotePoint;
      dx: number;
      dy: number;
    })
  | (PageGesture & {
      readonly kind: "picture";
      readonly handle: PictureHandle | "move";
      readonly original: NotePagePicture;
      readonly start: NotePoint;
      current: NotePagePicture;
    });

/**
 * Turns pointer input on the note's viewport into strokes, erasures,
 * selections and moves. Everything between pointer down and up lives here and
 * is drawn straight to the page's overlay canvas; the note changes once, when
 * the gesture ends.
 */
export class NoteCanvasInput {
  readonly #host: NoteCanvasHost;
  #gesture: Gesture | null = null;
  /** The page showing the eraser's outline while no button is down. */
  #hoverPageId: string | null = null;
  #frame: number | null = null;

  constructor(host: NoteCanvasHost) {
    this.#host = host;
  }

  /** Starts listening on the viewport; the returned function stops and drops any gesture. */
  attach(): () => void {
    const { element } = this.#host;
    const controller = new AbortController();
    const options = { signal: controller.signal };
    element.addEventListener("pointerdown", this.#down, options);
    element.addEventListener("pointermove", this.#move, options);
    element.addEventListener("pointerup", this.#up, options);
    element.addEventListener("pointercancel", this.#cancel, options);
    element.addEventListener("lostpointercapture", this.#cancel, options);
    element.addEventListener("pointerleave", this.#leave, options);
    return () => {
      controller.abort();
      if (this.#frame !== null) cancelAnimationFrame(this.#frame);
      this.#frame = null;
      this.#abandon();
    };
  }

  /** Removes the eraser's outline from the page, for when the eraser is put away. */
  clearHover(): void {
    this.#hover(null, null);
  }

  #view(): NoteView {
    const { element } = this.#host;
    return {
      zoom: this.#host.zoom(),
      scrollLeft: element.scrollLeft,
      scrollTop: element.scrollTop,
      viewportWidth: element.clientWidth,
      viewportHeight: element.clientHeight,
    };
  }

  #documentPoint(event: { readonly clientX: number; readonly clientY: number }): NotePoint {
    const { element } = this.#host;
    const rect = element.getBoundingClientRect();
    return screenToDocument(this.#host.layout(), this.#view(), {
      x: event.clientX - rect.left - element.clientLeft,
      y: event.clientY - rect.top - element.clientTop,
    });
  }

  #pagePoint(frame: NotePageFrame, event: { readonly clientX: number; readonly clientY: number }) {
    return documentToPage(frame, this.#documentPoint(event));
  }

  #reading(frame: NotePageFrame, event: PointerEvent): InkInputPoint {
    const point = clampToPage(frame, this.#pagePoint(frame, event));
    return { ...point, pressure: pointerPressure(event), time: event.timeStamp };
  }

  readonly #down = (event: PointerEvent): void => {
    if (this.#gesture !== null) return;
    const mouse = event.pointerType === "mouse";
    if (mouse && event.button !== 0 && event.button !== 1) return;
    const { controller, element } = this.#host;
    // A press on the viewport's own scrollbar is the browser's to handle.
    const bounds = element.getBoundingClientRect();
    if (
      event.clientX - bounds.left - element.clientLeft >= element.clientWidth ||
      event.clientY - bounds.top - element.clientTop >= element.clientHeight
    ) {
      return;
    }
    const settings = this.#host.tools();
    const pan =
      settings.tool === "pan" ||
      this.#host.panHeld() ||
      (mouse && event.button === 1) ||
      !controller.editable;
    if (pan) {
      // A finger scrolls the viewport natively; a mouse or pen needs the drag.
      if (event.pointerType === "touch") return;
      this.#begin(event, {
        kind: "pan",
        pointerId: event.pointerId,
        x: event.clientX,
        y: event.clientY,
        left: element.scrollLeft,
        top: element.scrollTop,
      });
      return;
    }
    const frame = pageAtDocumentPoint(this.#host.layout(), this.#documentPoint(event));
    const page = frame === null ? undefined : controller.doc[frame.index];
    if (frame === null || page === undefined || page.frozen !== null) {
      if (settings.tool === "lasso") controller.select(null);
      return;
    }
    const base = { pointerId: event.pointerId, pageId: page.id, frame };
    const point = this.#pagePoint(frame, event);
    const pixel = 1 / this.#host.zoom();
    this.#hover(null, null);

    // The eraser end of a stylus, or its eraser button, erases whatever tool is chosen.
    const stylusEraser = event.pointerType === "pen" && (event.buttons & 32) !== 0;
    if (isNoteInkTool(settings.tool) && !stylusEraser) {
      controller.select(null);
      this.#begin(event, {
        ...base,
        kind: "draw",
        pen: inkPenFor(settings, settings.tool),
        smoothing: event.pointerType === "pen" ? 0 : COARSE_POINTER_SMOOTHING * pixel,
        id: this.#host.mintId(),
        created: Date.now(),
        points: [this.#reading(frame, event)],
        split: false,
      });
      return;
    }
    if (settings.tool === "eraser" || stylusEraser) {
      controller.select(null);
      const gesture: Gesture = {
        ...base,
        kind: "erase",
        partial: settings.eraser.mode === "partial",
        radius: settings.eraser.size,
        original: page.ink,
        working: page.ink,
        last: point,
      };
      this.#eraseTo(gesture, point);
      this.#begin(event, gesture);
      return;
    }

    const { selection } = controller.getSnapshot();
    if (selection?.pageId === page.id && selection.kind === "picture") {
      const picture = pageLoosePictures(page).find((entry) => entry.id === selection.pictureId);
      const handle =
        picture === undefined
          ? null
          : (pictureHandleAt(
              picture,
              point,
              (SELECTION_HANDLE_RADIUS + 5) * pixel,
              PICTURE_ROTATE_HANDLE_OFFSET * pixel,
            ) ?? (pictureContainsPoint(picture, point) ? "move" : null));
      if (picture !== undefined && handle !== null) {
        this.#begin(event, {
          ...base,
          kind: "picture",
          handle,
          original: picture,
          start: point,
          current: picture,
        });
        return;
      }
    }
    if (selection?.pageId === page.id && selection.kind === "strokes") {
      const bounds = strokesBounds(page.ink, selection.ids);
      if (bounds !== null && rectContainsPoint(bounds, point, SELECTION_MARGIN * pixel)) {
        this.#begin(event, {
          ...base,
          kind: "move-strokes",
          ids: selection.ids,
          start: point,
          dx: 0,
          dy: 0,
        });
        return;
      }
    }
    controller.select(null);
    this.#begin(event, {
      ...base,
      kind: "lasso",
      startX: event.clientX,
      startY: event.clientY,
      moved: false,
      points: [point],
    });
  };

  #begin(event: PointerEvent, gesture: Gesture): void {
    const { element } = this.#host;
    event.preventDefault();
    // Keys go to the canvas from here on, not to a text field that had the focus.
    element.focus({ preventScroll: true });
    element.setPointerCapture(event.pointerId);
    this.#gesture = gesture;
    this.#invalidate();
  }

  readonly #move = (event: PointerEvent): void => {
    const gesture = this.#gesture;
    if (gesture === null) {
      this.#hoverAt(event);
      return;
    }
    if (gesture.pointerId !== event.pointerId) return;
    if (gesture.kind === "pan") {
      const { element } = this.#host;
      element.scrollLeft = gesture.left - (event.clientX - gesture.x);
      element.scrollTop = gesture.top - (event.clientY - gesture.y);
      return;
    }
    // The browser delivers one event per frame; the readings between frames are in here.
    const coalesced = event.getCoalescedEvents?.() ?? [];
    const events = coalesced.length > 0 ? coalesced : [event];
    switch (gesture.kind) {
      case "draw":
        for (const reading of events) gesture.points.push(this.#reading(gesture.frame, reading));
        if (gesture.points.length >= MAXIMUM_STROKE_READINGS) this.#splitStroke(gesture);
        break;
      case "erase":
        for (const reading of events) {
          this.#eraseTo(gesture, this.#pagePoint(gesture.frame, reading));
        }
        break;
      case "lasso":
        for (const reading of events) gesture.points.push(this.#pagePoint(gesture.frame, reading));
        gesture.moved ||=
          Math.hypot(event.clientX - gesture.startX, event.clientY - gesture.startY) > CLICK_SLOP;
        break;
      case "move-strokes": {
        const point = this.#pagePoint(gesture.frame, event);
        gesture.dx = point.x - gesture.start.x;
        gesture.dy = point.y - gesture.start.y;
        break;
      }
      case "picture": {
        const point = this.#pagePoint(gesture.frame, event);
        gesture.current =
          gesture.handle === "move"
            ? movePicture(gesture.original, point.x - gesture.start.x, point.y - gesture.start.y)
            : gesture.handle === "rotate"
              ? rotatePicture(gesture.original, point)
              : resizePicture(gesture.original, gesture.handle, point);
        break;
      }
    }
    this.#invalidate();
  };

  readonly #up = (event: PointerEvent): void => {
    const gesture = this.#gesture;
    if (gesture === null || gesture.pointerId !== event.pointerId) return;
    this.#gesture = null;
    if (this.#host.element.hasPointerCapture(event.pointerId)) {
      this.#host.element.releasePointerCapture(event.pointerId);
    }
    if (gesture.kind !== "pan") this.#finish(gesture);
  };

  readonly #cancel = (event: PointerEvent): void => {
    const gesture = this.#gesture;
    if (gesture === null || gesture.pointerId !== event.pointerId) return;
    this.#gesture = null;
    // A stroke cut short by the system is still what the owner wrote; a
    // finger's is not, because the browser took the touch over to scroll.
    if (gesture.kind === "draw" && event.pointerType !== "touch") this.#finish(gesture);
    else if (gesture.kind !== "pan") this.#settle(gesture.pageId);
  };

  readonly #leave = (): void => {
    if (this.#gesture === null) this.#hover(null, null);
  };

  #abandon(): void {
    const gesture = this.#gesture;
    this.#gesture = null;
    this.#hover(null, null);
    if (gesture !== null && gesture.kind !== "pan") this.#settle(gesture.pageId);
  }

  /** Commits what a gesture did to the note and shows the page as it now is. */
  #finish(gesture: Exclude<Gesture, { readonly kind: "pan" }>): void {
    const { controller } = this.#host;
    const page = controller.editablePage(gesture.pageId);
    if (page !== null) {
      switch (gesture.kind) {
        case "draw":
          this.#commitStroke(gesture, true);
          break;
        case "erase":
          if (gesture.working !== gesture.original) {
            // The eraser worked on the ink the page had when it went down. If
            // the page's ink was replaced meanwhile, only whole strokes the
            // pass removed are taken from the new ink.
            controller.setInk(
              gesture.pageId,
              page.ink === gesture.original ? gesture.working : this.#reerase(gesture, page.ink),
              null,
            );
          }
          break;
        case "lasso":
          this.#finishLasso(gesture);
          break;
        case "move-strokes":
          if (gesture.dx !== 0 || gesture.dy !== 0) {
            controller.setInk(
              gesture.pageId,
              transformStrokes(page.ink, gesture.ids, [1, 0, 0, 1, gesture.dx, gesture.dy]),
            );
          }
          break;
        case "picture":
          if (gesture.current !== gesture.original) {
            controller.setPicture(gesture.pageId, gesture.current);
          }
          break;
      }
    }
    this.#settle(gesture.pageId);
  }

  /** Ink that changed under an eraser pass: the strokes the pass removed are removed from it too. */
  #reerase(gesture: Extract<Gesture, { readonly kind: "erase" }>, ink: InkDocument): InkDocument {
    const kept = new Set(gesture.working.strokes.map((stroke) => stroke.id));
    return removeStrokes(
      ink,
      gesture.original.strokes.filter((stroke) => !kept.has(stroke.id)).map((stroke) => stroke.id),
    );
  }

  /** Clears what the gesture showed and draws the page from the note, in this frame. */
  #settle(pageId: string): void {
    const { controller, stage } = this.#host;
    const layers = stage.layers(pageId);
    if (layers === undefined) return;
    const page = controller.doc.find((entry) => entry.id === pageId);
    if (page !== undefined) layers.setPage(page);
    layers.setTransient(NO_PAGE_TRANSIENT);
    stage.paint();
  }

  /**
   * Adds the gesture's stroke to its page. A highlighter stroke that ends
   * along a line of the page's printed text goes in as a straight band over
   * that line instead, in the same single step.
   */
  #commitStroke(gesture: Extract<Gesture, { readonly kind: "draw" }>, ended: boolean): void {
    const { controller } = this.#host;
    const input = {
      id: gesture.id,
      created: gesture.created,
      pen: gesture.pen,
      points: gesture.points,
    };
    // A piece of a stroke that was split for its length is not judged as a stroke along a line.
    const page = ended && !gesture.split ? controller.editablePage(gesture.pageId) : null;
    const stroke =
      (page === null
        ? null
        : highlighterStrokeOnTextLine({ ...input, textLines: page.textLines })) ??
      strokeFromInput({ ...input, smoothing: gesture.smoothing });
    if (stroke !== null) controller.addStrokes(gesture.pageId, [stroke], false);
  }

  /** Ends a very long stroke where it is and continues with a new one from the same point. */
  #splitStroke(gesture: Extract<Gesture, { readonly kind: "draw" }>): void {
    const last = gesture.points.at(-1);
    this.#commitStroke(gesture, false);
    gesture.split = true;
    gesture.id = this.#host.mintId();
    gesture.created = Date.now();
    gesture.points = last === undefined ? [] : [last];
    const page = this.#host.controller.doc.find((entry) => entry.id === gesture.pageId);
    if (page !== undefined) this.#host.stage.layers(gesture.pageId)?.setPage(page);
  }

  #eraseTo(gesture: Extract<Gesture, { readonly kind: "erase" }>, point: NotePoint): void {
    const { last, radius } = gesture;
    if (gesture.partial) {
      gesture.working = erasePath(gesture.working, [last, point], radius);
    } else {
      // Sample along the move so a fast pass does not skip the strokes between two readings.
      const steps = Math.max(
        1,
        Math.ceil(Math.hypot(point.x - last.x, point.y - last.y) / Math.max(1, radius / 2)),
      );
      const touched = new Set<string>();
      for (let step = 1; step <= Math.min(steps, 256); step += 1) {
        const at = {
          x: last.x + ((point.x - last.x) * step) / steps,
          y: last.y + ((point.y - last.y) * step) / steps,
        };
        for (const id of strokesTouching(gesture.working, at, radius)) touched.add(id);
      }
      if (touched.size > 0) gesture.working = removeStrokes(gesture.working, touched);
    }
    gesture.last = point;
  }

  #finishLasso(gesture: Extract<Gesture, { readonly kind: "lasso" }>): void {
    const { controller } = this.#host;
    const page = controller.editablePage(gesture.pageId);
    if (page === null) return;
    if (!gesture.moved) {
      // A click selects the picture under it; a drag over a picture still lassos ink.
      const picture = pictureAtPoint(
        pageLoosePictures(page),
        gesture.points[0] ?? { x: -1, y: -1 },
      );
      controller.select(
        picture === null ? null : { kind: "picture", pageId: page.id, pictureId: picture.id },
      );
      return;
    }
    const ids = strokesInsidePolygon(page.ink, gesture.points);
    controller.select(
      ids.length === 0 ? null : { kind: "strokes", pageId: page.id, ids: new Set(ids) },
    );
  }

  /** Shows the eraser's outline under a pointer that is not pressed. */
  #hoverAt(event: PointerEvent): void {
    const settings = this.#host.tools();
    if (settings.tool !== "eraser" || !this.#host.controller.editable || this.#host.panHeld()) {
      this.#hover(null, null);
      return;
    }
    const frame = pageAtDocumentPoint(this.#host.layout(), this.#documentPoint(event));
    const page = frame === null ? undefined : this.#host.controller.doc[frame.index];
    if (frame === null || page === undefined || page.frozen !== null) {
      this.#hover(null, null);
      return;
    }
    const point = this.#pagePoint(frame, event);
    this.#hover(page.id, {
      ...NO_PAGE_TRANSIENT,
      eraser: { ...point, radius: settings.eraser.size },
    });
  }

  #hover(pageId: string | null, transient: PageTransient | null): void {
    const { stage } = this.#host;
    if (this.#hoverPageId !== null && this.#hoverPageId !== pageId) {
      stage.layers(this.#hoverPageId)?.setTransient(NO_PAGE_TRANSIENT);
      stage.schedule();
    }
    this.#hoverPageId = pageId;
    if (pageId === null || transient === null) return;
    stage.layers(pageId)?.setTransient(transient);
    stage.schedule();
  }

  /** Shows the gesture as it stands in the next frame, however many readings arrive before it. */
  #invalidate(): void {
    this.#frame ??= requestAnimationFrame(() => {
      this.#frame = null;
      const gesture = this.#gesture;
      if (gesture === null || gesture.kind === "pan") return;
      const layers = this.#host.stage.layers(gesture.pageId);
      if (layers === undefined) return;
      layers.setTransient(this.#transient(gesture));
      this.#host.stage.paint();
    });
  }

  #transient(gesture: Exclude<Gesture, { readonly kind: "pan" }>): PageTransient {
    switch (gesture.kind) {
      case "draw":
        return {
          ...NO_PAGE_TRANSIENT,
          liveStroke: strokeFromInput({
            id: gesture.id,
            created: gesture.created,
            pen: gesture.pen,
            points: gesture.points,
            smoothing: gesture.smoothing,
          }),
        };
      case "erase":
        return {
          ...NO_PAGE_TRANSIENT,
          inkPreview: gesture.working === gesture.original ? null : gesture.working,
          eraser: { ...gesture.last, radius: gesture.radius },
        };
      case "lasso":
        return { ...NO_PAGE_TRANSIENT, lasso: gesture.points };
      case "move-strokes":
        return {
          ...NO_PAGE_TRANSIENT,
          moving: { ids: gesture.ids, dx: gesture.dx, dy: gesture.dy },
        };
      case "picture":
        return { ...NO_PAGE_TRANSIENT, picture: gesture.current };
    }
  }
}
