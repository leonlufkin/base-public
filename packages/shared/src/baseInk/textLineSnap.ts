/**
 * Snapping a highlighter stroke to a line of printed text. A page that came
 * from a document carries the boxes of its text lines; a stroke drawn along
 * one of them becomes a straight band over it. The Swift editor
 * (`BaseNotes`) applies the same arithmetic, so a stroke snaps the same way
 * on every device.
 */

/** The box of one line of text, in page points with the origin at the page's top-left corner. */
export interface TextLineBox {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

/** A straight stroke from `x0` to `x1` at height `y`, `width` page points wide. */
export interface TextLineSnap {
  readonly x0: number;
  readonly x1: number;
  readonly y: number;
  readonly width: number;
}

/** Lines looked at on one page, which is all a note may store for it; the rest are ignored. */
const MAXIMUM_TEXT_LINES = 600;
/** How far from a line's vertical centre, in line heights, a stroke outside every line may be. */
const NEAREST_LINE_REACH = 0.6;
/** A stroke along a line is no taller than this many line heights, or this share of its own width. */
const MAXIMUM_HEIGHT_IN_LINES = 1.5;
const MAXIMUM_SLOPE = 0.35;
/** The share of the stroke's width that must lie over the line. */
const MINIMUM_OVERLAP = 0.5;

function usable(line: TextLineBox): boolean {
  return (
    Number.isFinite(line.x) &&
    Number.isFinite(line.y) &&
    Number.isFinite(line.width) &&
    Number.isFinite(line.height) &&
    line.width > 0 &&
    line.height > 0
  );
}

/**
 * Where a finished highlighter stroke through `points` lands when it runs
 * along one of `lines`, null when it is left as drawn. Points and lines are
 * in page points. Nothing here throws: a point or a line with a number that
 * is not finite is skipped.
 */
export function snapStrokeToTextLine(
  points: ReadonlyArray<{ readonly x: number; readonly y: number }>,
  lines: ReadonlyArray<TextLineBox>,
): TextLineSnap | null {
  if (lines.length === 0) return null;
  let minX = Number.POSITIVE_INFINITY;
  let maxX = Number.NEGATIVE_INFINITY;
  let minY = Number.POSITIVE_INFINITY;
  let maxY = Number.NEGATIVE_INFINITY;
  let sumY = 0;
  let count = 0;
  for (const point of points) {
    if (!Number.isFinite(point.x) || !Number.isFinite(point.y)) continue;
    minX = Math.min(minX, point.x);
    maxX = Math.max(maxX, point.x);
    minY = Math.min(minY, point.y);
    maxY = Math.max(maxY, point.y);
    sumY += point.y;
    count += 1;
  }
  if (count === 0) return null;
  const midY = sumY / count;
  const w = maxX - minX;
  const h = maxY - minY;
  if (!Number.isFinite(midY) || !Number.isFinite(w) || !Number.isFinite(h)) return null;

  const overlapsX = (line: TextLineBox): boolean => line.x <= maxX && line.x + line.width >= minX;

  let candidate: TextLineBox | null = null;
  let nearest: TextLineBox | null = null;
  let nearestDistance = Number.POSITIVE_INFINITY;
  const considered = Math.min(lines.length, MAXIMUM_TEXT_LINES);
  for (let index = 0; index < considered; index += 1) {
    const line = lines[index];
    if (line === undefined || !usable(line)) continue;
    if (line.y <= midY && midY <= line.y + line.height && overlapsX(line)) {
      candidate = line;
      break;
    }
    const distance = Math.abs(line.y + line.height / 2 - midY);
    if (distance < nearestDistance) {
      nearest = line;
      nearestDistance = distance;
    }
  }
  if (
    candidate === null &&
    nearest !== null &&
    nearestDistance <= NEAREST_LINE_REACH * nearest.height &&
    overlapsX(nearest)
  ) {
    candidate = nearest;
  }
  if (candidate === null) return null;

  const line = candidate;
  if (w < line.height) return null;
  if (h > Math.max(MAXIMUM_HEIGHT_IN_LINES * line.height, MAXIMUM_SLOPE * w)) return null;
  const x0 = Math.max(minX, line.x);
  const x1 = Math.min(maxX, line.x + line.width);
  if (!(x1 - x0 >= MINIMUM_OVERLAP * w)) return null;
  const y = line.y + line.height / 2;
  if (!Number.isFinite(x0) || !Number.isFinite(x1) || !Number.isFinite(y)) return null;
  return { x0, x1, y, width: line.height };
}
