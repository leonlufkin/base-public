import type { NotePagePicture } from "@t3tools/contracts";
import type { InkDocument, InkStroke } from "@t3tools/shared/baseInk/format";
import { inkKindOf } from "@t3tools/shared/baseInk/format";
import { drawInkDocument, drawStroke } from "@t3tools/shared/baseInk/render";

import type { NoteSelection } from "./noteEditorController";
import type { DocPage } from "./noteDocument";
import { strokesBounds } from "./noteInkSelection";
import type { NotePoint } from "./noteLayout";
import { drawPageSurface, drawPicture, preparePageCanvas } from "./notePageRender";
import type { NotePictureCache } from "./notePictureCache";
import {
  PICTURE_ROTATE_HANDLE_OFFSET,
  pictureCorners,
  pictureRotateHandle,
} from "./pictureGeometry";

/** Screen pixels: size of a picture's handles and the margin of a selection's box. */
export const SELECTION_HANDLE_RADIUS = 5;
export const SELECTION_MARGIN = 6;
/**
 * Colour of selection outlines, handles, the lasso and the eraser's ring.
 * Paper is light in every theme, so this is one colour that reads on all of
 * the paper fills rather than a theme token.
 */
const SELECTION_COLOR = "#1a73e8";

/** What a gesture in progress shows on a page before it becomes part of the note. */
export interface PageTransient {
  /** The stroke being drawn. */
  readonly liveStroke: InkStroke | null;
  /** The lasso's path so far, in page points. */
  readonly lasso: ReadonlyArray<NotePoint> | null;
  /** Where the eraser is, in page points. */
  readonly eraser: { readonly x: number; readonly y: number; readonly radius: number } | null;
  /** The page's ink as an eraser pass has left it so far. */
  readonly inkPreview: InkDocument | null;
  /** Selected strokes being dragged, and how far. */
  readonly moving: {
    readonly ids: ReadonlySet<string>;
    readonly dx: number;
    readonly dy: number;
  } | null;
  /** A picture being moved, resized or turned, as it is now. */
  readonly picture: NotePagePicture | null;
}

export const NO_PAGE_TRANSIENT: PageTransient = {
  liveStroke: null,
  lasso: null,
  eraser: null,
  inkPreview: null,
  moving: null,
  picture: null,
};

/**
 * The strokes `next` has on top of `previous` when that is the only
 * difference between the two pages, null otherwise.
 */
function appendedStrokes(previous: DocPage, next: DocPage): ReadonlyArray<InkStroke> | null {
  if (
    previous.frozen !== null ||
    next.frozen !== null ||
    previous.paper !== next.paper ||
    previous.paperColor !== next.paperColor ||
    previous.width !== next.width ||
    previous.height !== next.height ||
    previous.lineSpacing !== next.lineSpacing ||
    previous.pictures !== next.pictures
  ) {
    return null;
  }
  const before = previous.ink.strokes;
  const after = next.ink.strokes;
  if (after.length < before.length) return null;
  for (let index = 0; index < before.length; index += 1) {
    if (after[index] !== before[index]) return null;
  }
  return after.slice(before.length);
}

/**
 * The two canvases of one page on screen. `committed` holds the page as the
 * note has it (paper, pictures, ink) and is drawn only when that changes;
 * `overlay` holds what moves with the pointer. Paper and ink share a canvas so
 * a highlighter multiplies onto what is under it, as it does in the page's image.
 */
export class NotePageLayers {
  readonly #committed: HTMLCanvasElement;
  readonly #overlay: HTMLCanvasElement;
  readonly #pictures: NotePictureCache;
  #page: DocPage;
  #scale = 1;
  #zoom = 1;
  #selection: NoteSelection | null = null;
  #transient = NO_PAGE_TRANSIENT;
  #committedDirty = true;
  #overlayDirty = true;
  /** The page the committed canvas shows, when it shows it without any gesture's changes. */
  #painted: { readonly page: DocPage; readonly scale: number } | null = null;

  constructor(
    committed: HTMLCanvasElement,
    overlay: HTMLCanvasElement,
    pictures: NotePictureCache,
    page: DocPage,
  ) {
    this.#committed = committed;
    this.#overlay = overlay;
    this.#pictures = pictures;
    this.#page = page;
  }

  /**
   * Takes the page as React has it. `scale` is backing pixels per page point,
   * `zoom` screen pixels per page point, and `selection` the note's selection
   * when it is on this page.
   */
  update(input: {
    readonly page: DocPage;
    readonly scale: number;
    readonly zoom: number;
    readonly selection: NoteSelection | null;
  }): void {
    if (input.page !== this.#page || input.scale !== this.#scale) this.#committedDirty = true;
    if (
      input.page !== this.#page ||
      input.scale !== this.#scale ||
      input.zoom !== this.#zoom ||
      input.selection !== this.#selection
    ) {
      this.#overlayDirty = true;
    }
    this.#page = input.page;
    this.#scale = input.scale;
    this.#zoom = input.zoom;
    this.#selection = input.selection;
  }

  /** Replaces what the gesture in progress shows. Nothing is drawn until `paint`. */
  setTransient(next: PageTransient): void {
    const previous = this.#transient;
    if (next === previous) return;
    if (
      next.inkPreview !== previous.inkPreview ||
      next.moving?.ids !== previous.moving?.ids ||
      next.picture?.id !== previous.picture?.id
    ) {
      this.#committedDirty = true;
    }
    this.#overlayDirty = true;
    this.#transient = next;
  }

  /** Takes a page ahead of React, so a finished gesture is drawn in the frame it ends in. */
  setPage(page: DocPage): void {
    if (page === this.#page) return;
    this.#page = page;
    this.#committedDirty = true;
    this.#overlayDirty = true;
  }

  /** A picture finished loading: the page is drawn again with it. */
  invalidateCommitted(): void {
    this.#committedDirty = true;
    this.#painted = null;
  }

  /** Draws the layers whose content changed since the last call. */
  paint(): void {
    if (this.#committedDirty) {
      this.#committedDirty = false;
      this.#paintCommitted();
    }
    if (this.#overlayDirty) {
      this.#overlayDirty = false;
      this.#paintOverlay();
    }
  }

  #paintCommitted(): void {
    const page = this.#page;
    const { inkPreview, moving, picture } = this.#transient;
    const plain = inkPreview === null && moving === null && picture === null;
    const painted = this.#painted;
    this.#painted = plain ? { page, scale: this.#scale } : null;
    if (plain && painted !== null && painted.scale === this.#scale) {
      // The usual change is one more stroke: draw it over what is there
      // instead of drawing the whole page again.
      const added = appendedStrokes(painted.page, page);
      const context = added === null ? null : this.#committed.getContext("2d");
      if (added !== null && context !== null) {
        for (const stroke of added) drawStroke(context, stroke);
        return;
      }
    }
    const context = preparePageCanvas(this.#committed, page, this.#scale);
    if (context === null) return;
    drawPageSurface(context, page, this.#pictures, { exceptPicture: picture?.id ?? null });
    if (page.frozen !== null) return;
    drawInkDocument(
      context,
      inkPreview ?? page.ink,
      moving === null ? undefined : { except: moving.ids },
    );
  }

  #paintOverlay(): void {
    const page = this.#page;
    const context = preparePageCanvas(this.#overlay, page, this.#scale);
    if (context === null) return;
    const { liveStroke, lasso, eraser, moving, picture } = this.#transient;
    // A highlighter being drawn multiplies onto the page like one already there.
    this.#overlay.style.mixBlendMode =
      liveStroke !== null && inkKindOf(liveStroke) === "marker" ? "multiply" : "";
    if (page.frozen !== null) return;
    // One screen pixel in page points, so chrome keeps its size at any zoom.
    const pixel = 1 / this.#zoom;

    if (picture !== null) drawPicture(context, picture, this.#pictures.get(picture.sha256));
    if (moving !== null) {
      context.save();
      context.translate(moving.dx, moving.dy);
      drawInkDocument(context, page.ink, { only: moving.ids });
      context.restore();
    }
    if (liveStroke !== null) drawStroke(context, liveStroke);

    context.strokeStyle = SELECTION_COLOR;
    context.fillStyle = SELECTION_COLOR;
    context.lineWidth = 1.5 * pixel;
    const selection = this.#selection;
    if (selection?.kind === "strokes" && liveStroke === null) {
      const bounds = strokesBounds(page.ink, selection.ids);
      if (bounds !== null) {
        const margin = SELECTION_MARGIN * pixel;
        context.setLineDash([6 * pixel, 4 * pixel]);
        context.strokeRect(
          bounds.x - margin + (moving?.dx ?? 0),
          bounds.y - margin + (moving?.dy ?? 0),
          bounds.width + margin * 2,
          bounds.height + margin * 2,
        );
        context.setLineDash([]);
      }
    }
    if (selection?.kind === "picture") {
      const frame =
        picture?.id === selection.pictureId
          ? picture
          : page.pictures.find((entry) => entry.id === selection.pictureId);
      if (frame !== undefined) this.#paintPictureChrome(context, frame, pixel);
    }
    if (lasso !== null && lasso.length > 1) {
      context.setLineDash([5 * pixel, 4 * pixel]);
      context.beginPath();
      context.moveTo(lasso[0]!.x, lasso[0]!.y);
      for (const point of lasso) context.lineTo(point.x, point.y);
      context.stroke();
      context.setLineDash([]);
    }
    if (eraser !== null) {
      context.beginPath();
      context.arc(eraser.x, eraser.y, eraser.radius, 0, Math.PI * 2);
      context.stroke();
    }
  }

  #paintPictureChrome(
    context: CanvasRenderingContext2D,
    frame: NotePagePicture,
    pixel: number,
  ): void {
    const corners = pictureCorners(frame);
    const handle = pictureRotateHandle(frame, PICTURE_ROTATE_HANDLE_OFFSET * pixel);
    const stem = pictureRotateHandle(frame, 0);
    context.beginPath();
    context.moveTo(corners[0]!.x, corners[0]!.y);
    for (const corner of corners.slice(1)) context.lineTo(corner.x, corner.y);
    context.closePath();
    context.moveTo(stem.x, stem.y);
    context.lineTo(handle.x, handle.y);
    context.stroke();
    for (const point of [...corners, handle]) {
      context.beginPath();
      context.arc(point.x, point.y, SELECTION_HANDLE_RADIUS * pixel, 0, Math.PI * 2);
      context.fill();
    }
  }
}
