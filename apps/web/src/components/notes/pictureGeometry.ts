import type { NotePagePicture } from "@t3tools/contracts";

import type { NotePageSize, NotePoint } from "./noteLayout";

/**
 * Geometry of a picture on a page: a frame in page points, turned clockwise
 * by `rotation` degrees about its centre.
 */

export const PICTURE_MINIMUM_SIDE = 16;
const PICTURE_MAXIMUM_SIDE = 16_384;
/** Distance from the top edge to the rotate handle, in page points at zoom 1. */
export const PICTURE_ROTATE_HANDLE_OFFSET = 28;
const PICTURE_MAXIMUM_OFFSET = 100_000;
const ROTATION_SNAP_DEGREES = 45;
const ROTATION_SNAP_TOLERANCE = 3;

export type PictureFrame = Pick<NotePagePicture, "x" | "y" | "width" | "height" | "rotation">;
export type PictureCorner = "nw" | "ne" | "se" | "sw";
export type PictureHandle = PictureCorner | "rotate";

const CORNER_SIGNS: Record<PictureCorner, NotePoint> = {
  nw: { x: -1, y: -1 },
  ne: { x: 1, y: -1 },
  se: { x: 1, y: 1 },
  sw: { x: -1, y: 1 },
};

function finiteWithin(value: number, minimum: number, maximum: number, fallback: number): number {
  return Number.isFinite(value) ? Math.min(maximum, Math.max(minimum, value)) : fallback;
}

/** Degrees in (-180, 180]. */
export function normalizeRotation(degrees: number): number {
  if (!Number.isFinite(degrees)) return 0;
  const turned = ((degrees % 360) + 360) % 360;
  return turned > 180 ? turned - 360 : turned;
}

/** A stored picture with every number finite and within what a canvas can draw. */
export function sanitizePicture(picture: NotePagePicture): NotePagePicture {
  return {
    ...picture,
    x: finiteWithin(picture.x, -PICTURE_MAXIMUM_OFFSET, PICTURE_MAXIMUM_OFFSET, 0),
    y: finiteWithin(picture.y, -PICTURE_MAXIMUM_OFFSET, PICTURE_MAXIMUM_OFFSET, 0),
    width: finiteWithin(
      picture.width,
      PICTURE_MINIMUM_SIDE,
      PICTURE_MAXIMUM_SIDE,
      PICTURE_MINIMUM_SIDE,
    ),
    height: finiteWithin(
      picture.height,
      PICTURE_MINIMUM_SIDE,
      PICTURE_MAXIMUM_SIDE,
      PICTURE_MINIMUM_SIDE,
    ),
    rotation: normalizeRotation(picture.rotation),
  };
}

function pictureCenter(frame: PictureFrame): NotePoint {
  return { x: frame.x + frame.width / 2, y: frame.y + frame.height / 2 };
}

/** `offset` from the picture's centre, in its own axes, as a page point. */
function fromLocal(frame: PictureFrame, offset: NotePoint): NotePoint {
  const radians = (frame.rotation * Math.PI) / 180;
  const cos = Math.cos(radians);
  const sin = Math.sin(radians);
  const center = pictureCenter(frame);
  return {
    x: center.x + offset.x * cos - offset.y * sin,
    y: center.y + offset.x * sin + offset.y * cos,
  };
}

/** A page point as an offset from the picture's centre, in its own axes. */
function toLocal(frame: PictureFrame, point: NotePoint): NotePoint {
  const radians = (-frame.rotation * Math.PI) / 180;
  const cos = Math.cos(radians);
  const sin = Math.sin(radians);
  const center = pictureCenter(frame);
  const dx = point.x - center.x;
  const dy = point.y - center.y;
  return { x: dx * cos - dy * sin, y: dx * sin + dy * cos };
}

export function pictureCorner(frame: PictureFrame, corner: PictureCorner): NotePoint {
  const sign = CORNER_SIGNS[corner];
  return fromLocal(frame, { x: (sign.x * frame.width) / 2, y: (sign.y * frame.height) / 2 });
}

/** The four corners on the page, clockwise from the top left. */
export function pictureCorners(frame: PictureFrame): ReadonlyArray<NotePoint> {
  return (["nw", "ne", "se", "sw"] as const).map((corner) => pictureCorner(frame, corner));
}

export function pictureContainsPoint(frame: PictureFrame, point: NotePoint): boolean {
  const local = toLocal(frame, point);
  return Math.abs(local.x) <= frame.width / 2 && Math.abs(local.y) <= frame.height / 2;
}

/** The topmost picture under a point; pictures are stored bottom first. */
export function pictureAtPoint<T extends PictureFrame>(
  pictures: ReadonlyArray<T>,
  point: NotePoint,
): T | null {
  return pictures.findLast((picture) => pictureContainsPoint(picture, point)) ?? null;
}

/** Where the rotate handle sits: above the middle of the top edge. */
export function pictureRotateHandle(frame: PictureFrame, offset: number): NotePoint {
  return fromLocal(frame, { x: 0, y: -frame.height / 2 - offset });
}

/**
 * The handle within `radius` of a point, the rotate handle first. `offset` is
 * the rotate handle's distance from the top edge; both are in page points, so
 * the caller divides its screen sizes by the zoom.
 */
export function pictureHandleAt(
  frame: PictureFrame,
  point: NotePoint,
  radius: number,
  offset: number,
): PictureHandle | null {
  const near = (handle: NotePoint) => Math.hypot(handle.x - point.x, handle.y - point.y) <= radius;
  if (near(pictureRotateHandle(frame, offset))) return "rotate";
  return (
    (["nw", "ne", "se", "sw"] as const).find((corner) => near(pictureCorner(frame, corner))) ?? null
  );
}

export function movePicture<T extends PictureFrame>(picture: T, dx: number, dy: number): T {
  return dx === 0 && dy === 0 ? picture : { ...picture, x: picture.x + dx, y: picture.y + dy };
}

/**
 * The picture after dragging `corner` to `point`. The opposite corner stays
 * where it is on the page and the picture keeps its proportions.
 */
export function resizePicture<T extends PictureFrame>(
  picture: T,
  corner: PictureCorner,
  point: NotePoint,
): T {
  const sign = CORNER_SIGNS[corner];
  const anchorOffset = { x: (-sign.x * picture.width) / 2, y: (-sign.y * picture.height) / 2 };
  const anchor = fromLocal(picture, anchorOffset);
  const local = toLocal(picture, point);
  const reach = {
    x: (local.x - anchorOffset.x) * sign.x,
    y: (local.y - anchorOffset.y) * sign.y,
  };
  const minimum = PICTURE_MINIMUM_SIDE / Math.min(picture.width, picture.height);
  const maximum = PICTURE_MAXIMUM_SIDE / Math.max(picture.width, picture.height);
  const scale = Math.min(
    maximum,
    Math.max(minimum, reach.x / picture.width, reach.y / picture.height),
  );
  const width = picture.width * scale;
  const height = picture.height * scale;
  // The centre is half the new diagonal away from the anchored corner, along the picture's axes.
  const radians = (picture.rotation * Math.PI) / 180;
  const half = { x: (sign.x * width) / 2, y: (sign.y * height) / 2 };
  const center = {
    x: anchor.x + half.x * Math.cos(radians) - half.y * Math.sin(radians),
    y: anchor.y + half.x * Math.sin(radians) + half.y * Math.cos(radians),
  };
  return { ...picture, x: center.x - width / 2, y: center.y - height / 2, width, height };
}

/**
 * The picture turned so its rotate handle points at `point`, snapping to
 * eighths of a turn when close.
 */
export function rotatePicture<T extends PictureFrame>(picture: T, point: NotePoint): T {
  const center = pictureCenter(picture);
  if (point.x === center.x && point.y === center.y) return picture;
  const degrees = (Math.atan2(point.y - center.y, point.x - center.x) * 180) / Math.PI + 90;
  const snapped = Math.round(degrees / ROTATION_SNAP_DEGREES) * ROTATION_SNAP_DEGREES;
  const rotation = normalizeRotation(
    Math.abs(degrees - snapped) <= ROTATION_SNAP_TOLERANCE ? snapped : degrees,
  );
  return { ...picture, rotation };
}

/** The upright box that encloses the turned picture. */
export function pictureBounds(frame: PictureFrame): {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
} {
  const corners = pictureCorners(frame);
  const xs = corners.map((corner) => corner.x);
  const ys = corners.map((corner) => corner.y);
  const x = Math.min(...xs);
  const y = Math.min(...ys);
  return { x, y, width: Math.max(...xs) - x, height: Math.max(...ys) - y };
}

/**
 * The frame of a newly placed picture: its natural size, scaled down to fit
 * within the page's margins, centred on `center` and kept on the page.
 */
export function placePictureFrame(
  natural: NotePageSize,
  page: NotePageSize,
  center?: NotePoint,
): PictureFrame {
  const naturalWidth = finiteWithin(natural.width, 1, PICTURE_MAXIMUM_SIDE, 320);
  const naturalHeight = finiteWithin(natural.height, 1, PICTURE_MAXIMUM_SIDE, 240);
  const scale = Math.min(1, (page.width * 0.8) / naturalWidth, (page.height * 0.8) / naturalHeight);
  const width = Math.max(PICTURE_MINIMUM_SIDE, naturalWidth * scale);
  const height = Math.max(PICTURE_MINIMUM_SIDE, naturalHeight * scale);
  const wanted = center ?? { x: page.width / 2, y: page.height / 2 };
  return {
    x: Math.min(Math.max(0, page.width - width), Math.max(0, wanted.x - width / 2)),
    y: Math.min(Math.max(0, page.height - height), Math.max(0, wanted.y - height / 2)),
    width,
    height,
    rotation: 0,
  };
}
