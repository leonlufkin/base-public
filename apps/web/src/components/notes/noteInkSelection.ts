import { transformStrokes } from "@t3tools/shared/baseInk/edit";
import {
  EMPTY_INK_DOCUMENT,
  type InkDocument,
  type InkStroke,
} from "@t3tools/shared/baseInk/format";
import { documentBounds, type InkRect } from "@t3tools/shared/baseInk/spline";

import type { NotePageSize, NotePoint } from "./noteLayout";

/** The box around the strokes of a page with these identifiers, null when none of them is visible. */
export function strokesBounds(ink: InkDocument, ids: ReadonlySet<string>): InkRect | null {
  return documentBounds({
    ...EMPTY_INK_DOCUMENT,
    strokes: ink.strokes.filter((stroke) => ids.has(stroke.id)),
  });
}

/** Whether a point is inside a box grown by `margin` on every side. */
export function rectContainsPoint(rect: InkRect, point: NotePoint, margin = 0): boolean {
  return (
    point.x >= rect.x - margin &&
    point.x <= rect.x + rect.width + margin &&
    point.y >= rect.y - margin &&
    point.y <= rect.y + rect.height + margin
  );
}

/**
 * Copies of strokes under new identifiers, moved by `offset` along both axes
 * and then held inside a page of `size`, so a paste is never out of reach.
 */
export function placedStrokeCopies(
  strokes: ReadonlyArray<InkStroke>,
  offset: number,
  size: NotePageSize,
  mintId: () => string,
): ReadonlyArray<InkStroke> {
  const copies: InkDocument = {
    ...EMPTY_INK_DOCUMENT,
    strokes: strokes.map((stroke) => ({ ...stroke, id: mintId() })),
  };
  const bounds = documentBounds(copies);
  if (bounds === null) return [];
  const shift = (start: number, extent: number, limit: number) =>
    Math.min(Math.max(0, limit - extent), Math.max(0, start + offset)) - start;
  return transformStrokes(
    copies,
    copies.strokes.map((stroke) => stroke.id),
    [
      1,
      0,
      0,
      1,
      shift(bounds.x, bounds.width, size.width),
      shift(bounds.y, bounds.height, size.height),
    ],
  ).strokes;
}
