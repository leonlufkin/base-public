import type { NotePagePicture } from "@t3tools/contracts";
import { NOTE_LIMITS } from "@t3tools/contracts";
import { drawPaper } from "@t3tools/shared/baseInk/paper";
import { drawInkDocument } from "@t3tools/shared/baseInk/render";

import type { NoteBlobBytes } from "./noteBlobs";
import { picturesInDrawingOrder, type DocPage, type EditableDocPage } from "./noteDocument";
import { canvasBackingScale } from "./noteLayout";
import { canvasPngBytes, type NotePictureCache } from "./notePictureCache";

/** Resolution of the page image a save uploads, in pixels per page point. */
const PAGE_IMAGE_SCALE = 2;
const PAGE_IMAGE_MAXIMUM_PIXELS = 16_000_000;

/**
 * Draws one picture in page points. Without its image (still loading, or a
 * format this browser cannot decode) it draws the frame the picture occupies.
 */
export function drawPicture(
  context: CanvasRenderingContext2D,
  picture: NotePagePicture,
  image: ImageBitmap | null,
): void {
  context.save();
  context.translate(picture.x + picture.width / 2, picture.y + picture.height / 2);
  context.rotate((picture.rotation * Math.PI) / 180);
  if (image === null) {
    context.fillStyle = "rgba(127, 127, 127, 0.12)";
    context.strokeStyle = "rgba(127, 127, 127, 0.55)";
    context.lineWidth = 1;
    context.fillRect(-picture.width / 2, -picture.height / 2, picture.width, picture.height);
    context.strokeRect(-picture.width / 2, -picture.height / 2, picture.width, picture.height);
  } else {
    context.drawImage(
      image,
      -picture.width / 2,
      -picture.height / 2,
      picture.width,
      picture.height,
    );
  }
  context.restore();
}

/**
 * Draws what lies under a page's ink, in page points: the paper, then the
 * page's backdrop, then its other pictures bottom first. A page that cannot
 * be edited here shows the image its last editor rendered, which already
 * contains its ink.
 */
export function drawPageSurface(
  context: CanvasRenderingContext2D,
  page: DocPage,
  pictures: NotePictureCache,
  options?: { readonly exceptPicture?: string | null },
): void {
  drawPaper(context, page);
  if (page.frozen !== null) {
    const image = page.frozen.imageSha256.length > 0 ? pictures.get(page.frozen.imageSha256) : null;
    if (image !== null) context.drawImage(image, 0, 0, page.width, page.height);
    return;
  }
  for (const picture of picturesInDrawingOrder(page)) {
    if (picture.id === options?.exceptPicture) continue;
    drawPicture(context, picture, pictures.get(picture.sha256));
  }
}

/** Sizes a canvas for `scale` backing pixels per page point and returns its context, cleared and scaled. */
export function preparePageCanvas(
  canvas: HTMLCanvasElement,
  page: { readonly width: number; readonly height: number },
  scale: number,
): CanvasRenderingContext2D | null {
  const width = Math.max(1, Math.round(page.width * scale));
  const height = Math.max(1, Math.round(page.height * scale));
  // Assigning a canvas's size clears it and drops its state, even to the same value.
  if (canvas.width !== width) canvas.width = width;
  if (canvas.height !== height) canvas.height = height;
  const context = canvas.getContext("2d");
  if (context === null) return null;
  context.setTransform(1, 0, 0, 1, 0, 0);
  context.clearRect(0, 0, width, height);
  context.setTransform(width / page.width, 0, 0, height / page.height, 0, 0);
  return context;
}

/**
 * The whole page (paper, pictures, ink) as a PNG, which lists and agents read.
 * Waits for the page's pictures first; one that cannot be decoded here is
 * drawn as its frame.
 */
export async function renderPagePng(
  page: EditableDocPage,
  pictures: NotePictureCache,
): Promise<NoteBlobBytes> {
  await Promise.all(page.pictures.map((picture) => pictures.ensure(picture.sha256)));
  for (const resolution of [PAGE_IMAGE_SCALE, 1, 0.5]) {
    const canvas = document.createElement("canvas");
    const scale = canvasBackingScale(page, resolution, 1, PAGE_IMAGE_MAXIMUM_PIXELS);
    const context = preparePageCanvas(canvas, page, scale);
    if (context === null) break;
    drawPageSurface(context, page, pictures);
    drawInkDocument(context, page.ink);
    const bytes = await canvasPngBytes(canvas);
    if (bytes !== null && bytes.byteLength <= NOTE_LIMITS.maximumBlobBytes) return bytes;
  }
  throw new Error("This browser could not render the page to an image.");
}
