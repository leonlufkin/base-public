import {
  INK_POINT_STRIDE,
  type InkDocument,
  type InkRange,
  type InkStroke,
  type InkTransform,
  strokePointCount,
} from "./format.ts";

/**
 * The curve of a stroke. `PKStrokePath` is a uniform cubic B-spline: with
 * control points P₀ … Pₙ it passes through (Pᵢ₋₁ + 4Pᵢ + Pᵢ₊₁) / 6 at
 * parameter i and through P₀ and Pₙ at its ends, where it continues the
 * control polygon by reflection. Everything here evaluates it the way the
 * Swift side does (`NotabilityCurveFitter.location`), so a stroke is the same
 * curve on every device.
 */

/** A point of a stroke, every per-point value interpolated along the curve. */
export interface InkSample {
  /** On the page: `transform` is applied. */
  readonly x: number;
  readonly y: number;
  /** PencilKit's point size, not the drawn width: see `renderedWidth`. */
  readonly width: number;
  readonly height: number;
  readonly opacity: number;
  readonly force: number;
  readonly azimuth: number;
  readonly altitude: number;
  /** Position along the path in control-point units. */
  readonly parameter: number;
}

export interface InkRect {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

const X = 0;
const Y = 1;
const WIDTH = 3;
const HEIGHT = 4;
const OPACITY = 5;
const FORCE = 6;
const AZIMUTH = 7;
const ALTITUDE = 8;

/**
 * Largest distance, in page points, between the curve and the chords that
 * stand for it: a tenth of a pixel on a page shown at four times its size, so
 * a zoomed-in curve does not show its chords.
 */
const CHORD_TOLERANCE = 0.025;
/** Most chords one interval between two control points is cut into for flatness. */
const MAXIMUM_CHORDS_PER_INTERVAL = 64;
/** The same when the caller asks for a step of its own. */
const MAXIMUM_STEPS_PER_INTERVAL = 4096;
/** Past this many samples the rest of a stroke gets one chord per interval: a damaged stroke cannot ask for unbounded work. */
const MAXIMUM_SAMPLES_PER_STROKE = 262_144;
/** A transform's scale is taken within these when it sets how finely a stroke is cut. */
const MINIMUM_SCALE = 1e-3;
const MAXIMUM_SCALE = 1e3;
/** The largest drawn width `pointWidthFor` produces; `NotabilityInk.pointSize` has the same bound. */
const MAXIMUM_RENDERED_WIDTH = 200;

const MARKER_SLOPE = 0.487;
const MARKER_OFFSET = 0.14;
const PEN_SLOPE = 2;
const PEN_OFFSET = 2;

/**
 * Width in page points that PencilKit draws a point of size `pointWidth`,
 * measured from `PKDrawing.image`: a marker draws 0.487 × size − 0.14, every
 * other ink 2 × (size − 2) and nothing below size 2.
 */
export function renderedWidth(ink: string, pointWidth: number): number {
  if (!Number.isFinite(pointWidth)) return 0;
  const drawn =
    ink === "marker"
      ? MARKER_SLOPE * pointWidth - MARKER_OFFSET
      : PEN_SLOPE * (pointWidth - PEN_OFFSET);
  return Math.max(drawn, 0);
}

/**
 * The point size PencilKit draws `width` page points wide: the inverse of
 * `renderedWidth` for widths from 0 to 200, which is where it clamps.
 */
export function pointWidthFor(ink: string, width: number): number {
  const wanted = Math.min(Math.max(Number.isFinite(width) ? width : 0, 0), MAXIMUM_RENDERED_WIDTH);
  return ink === "marker"
    ? (wanted + MARKER_OFFSET) / MARKER_SLOPE
    : PEN_OFFSET + wanted / PEN_SLOPE;
}

/** One value of control point `index`; past either end the polygon continues by reflection. */
function control(
  points: ReadonlyArray<number>,
  count: number,
  index: number,
  channel: number,
): number {
  if (index < 0) {
    return 2 * points[channel]! - points[Math.min(1, count - 1) * INK_POINT_STRIDE + channel]!;
  }
  if (index >= count) {
    return (
      2 * points[(count - 1) * INK_POINT_STRIDE + channel]! -
      points[Math.max(count - 2, 0) * INK_POINT_STRIDE + channel]!
    );
  }
  return points[index * INK_POINT_STRIDE + channel]!;
}

/** Bézier form of one value between control points `interval` and `interval + 1`, written to `out[at … at + 3]`. */
function bezier(
  points: ReadonlyArray<number>,
  count: number,
  interval: number,
  channel: number,
  out: Float64Array,
  at: number,
): void {
  const before = control(points, count, interval - 1, channel);
  const a = control(points, count, interval, channel);
  const b = control(points, count, interval + 1, channel);
  const after = control(points, count, interval + 2, channel);
  out[at] = (before + a * 4 + b) / 6;
  out[at + 1] = (a * 2 + b) / 3;
  out[at + 2] = (a + b * 2) / 3;
  out[at + 3] = (a + b * 4 + after) / 6;
}

function cubic(curve: Float64Array, at: number, t: number): number {
  const s = 1 - t;
  return (
    curve[at]! * (s * s * s) +
    curve[at + 1]! * (3 * s * s * t) +
    curve[at + 2]! * (3 * s * t * t) +
    curve[at + 3]! * (t * t * t)
  );
}

const scratch = new Float64Array(12);

/** One value of the path at `parameter`, which is already within 0 … count − 1. */
function valueAt(
  points: ReadonlyArray<number>,
  count: number,
  parameter: number,
  channel: number,
): number {
  if (count === 1) return points[channel]!;
  const interval = Math.min(Math.trunc(parameter), count - 2);
  bezier(points, count, interval, channel, scratch, 0);
  return cubic(scratch, 0, parameter - interval);
}

/**
 * One of the nine values of a path at `parameter`, for control points given
 * as `INK_POINT_STRIDE` numbers each; `channel` 0 is x and 1 is y. Outside
 * 0 … count − 1 it is the nearer end. This is the curve `evaluateStroke`
 * follows, without a stroke around it.
 */
export function pathValue(
  points: ReadonlyArray<number>,
  channel: number,
  parameter: number,
): number {
  const count = Math.floor(points.length / INK_POINT_STRIDE);
  if (count === 0) return 0;
  const clamped = Number.isFinite(parameter) ? Math.min(Math.max(parameter, 0), count - 1) : 0;
  return valueAt(points, count, clamped, channel);
}

function sampleAt(stroke: InkStroke, count: number, parameter: number): InkSample {
  const { points, transform } = stroke;
  const x = valueAt(points, count, parameter, X);
  const y = valueAt(points, count, parameter, Y);
  return {
    x: transform === undefined ? x : transform[0] * x + transform[2] * y + transform[4],
    y: transform === undefined ? y : transform[1] * x + transform[3] * y + transform[5],
    width: valueAt(points, count, parameter, WIDTH),
    height: valueAt(points, count, parameter, HEIGHT),
    opacity: valueAt(points, count, parameter, OPACITY),
    force: valueAt(points, count, parameter, FORCE),
    azimuth: valueAt(points, count, parameter, AZIMUTH),
    altitude: valueAt(points, count, parameter, ALTITUDE),
    parameter,
  };
}

/**
 * The stroke at `parameter`, 0 … count − 1; outside that it is the nearer
 * end. A stroke with no points, which no parsed document holds, is all zeros.
 */
export function evaluateStroke(stroke: InkStroke, parameter: number): InkSample {
  const count = strokePointCount(stroke);
  if (count === 0) {
    return {
      x: 0,
      y: 0,
      width: 0,
      height: 0,
      opacity: 0,
      force: 0,
      azimuth: 0,
      altitude: 0,
      parameter: 0,
    };
  }
  const clamped = Number.isFinite(parameter) ? Math.min(Math.max(parameter, 0), count - 1) : 0;
  return sampleAt(stroke, count, clamped);
}

/**
 * How much the transform stretches lengths at most. A stroke is drawn through
 * its transform, so its width grows by this too (exactly, when the transform
 * scales both axes alike).
 */
function transformScale(transform: InkTransform | undefined): number {
  if (transform === undefined) return 1;
  const [a, b, c, d] = transform;
  const squares = a * a + b * b + c * c + d * d;
  const determinant = a * d - b * c;
  const spread = Math.sqrt(Math.max(squares * squares - 4 * determinant * determinant, 0));
  return Math.sqrt((squares + spread) / 2);
}

/**
 * The point size a marker stroke is drawn at along its whole length: the mean
 * of its control points. PencilKit's marker does not change width with
 * pressure.
 */
function meanPointWidth(stroke: InkStroke, count: number): number {
  let total = 0;
  for (let index = 0; index < count; index += 1) {
    total += stroke.points[index * INK_POINT_STRIDE + WIDTH]!;
  }
  return count === 0 ? 0 : total / count;
}

/** Numbers per sample of a run: x, y, half the drawn width, parameter. */
export const INK_RUN_STRIDE = 4;

/** The visible ranges of a stroke, each within its path: all of it when it has no `ranges`. */
export function strokeRanges(stroke: InkStroke): ReadonlyArray<InkRange> {
  const last = strokePointCount(stroke) - 1;
  if (last < 0) return [];
  if (stroke.ranges === undefined) return [[0, last]];
  const ranges: Array<InkRange> = [];
  for (const [from, to] of stroke.ranges) {
    const start = Math.max(from, 0);
    const end = Math.min(to, last);
    if (start <= end) ranges.push([start, end]);
  }
  return ranges;
}

/**
 * Cuts each visible range into chords no further than `tolerance` from the
 * curve (and no longer than `maximumStep`, when given), both in the stroke's
 * own space.
 */
function cut(
  stroke: InkStroke,
  tolerance: number,
  maximumStep: number | undefined,
): ReadonlyArray<Float64Array> {
  const count = strokePointCount(stroke);
  if (count === 0) return [];
  const { points, ink } = stroke;
  const marker = ink === "marker";
  const markerRadius = marker ? renderedWidth(ink, meanPointWidth(stroke, count)) / 2 : 0;
  const curve = new Float64Array(12);
  const runs: Array<Float64Array> = [];
  let budget = MAXIMUM_SAMPLES_PER_STROKE;

  for (const [from, to] of strokeRanges(stroke)) {
    const run: Array<number> = [];
    if (count === 1 || to <= from) {
      const width = valueAt(points, count, from, WIDTH);
      run.push(
        valueAt(points, count, from, X),
        valueAt(points, count, from, Y),
        marker ? markerRadius : renderedWidth(ink, width) / 2,
        from,
      );
      runs.push(Float64Array.from(run));
      continue;
    }
    const first = Math.min(Math.floor(from), count - 2);
    const last = Math.min(Math.ceil(to) - 1, count - 2);
    for (let interval = first; interval <= last; interval += 1) {
      const start = Math.max(from - interval, 0);
      const end = Math.min(to - interval, 1);
      const span = end - start;
      if (span <= 0) continue;
      bezier(points, count, interval, X, curve, 0);
      bezier(points, count, interval, Y, curve, 4);
      bezier(points, count, interval, WIDTH, curve, 8);
      // A cubic is within |B″|/8 · h² of a chord over a parameter step h, and
      // |B″| is at most six times the larger second difference of its
      // control points. A pen's half width changes one for one with its
      // point width, so it is flattened as a third coordinate.
      let bend = 0;
      for (let offset = 0; offset < 2; offset += 1) {
        const dx = curve[offset]! - 2 * curve[offset + 1]! + curve[offset + 2]!;
        const dy = curve[4 + offset]! - 2 * curve[5 + offset]! + curve[6 + offset]!;
        const dw = marker ? 0 : curve[8 + offset]! - 2 * curve[9 + offset]! + curve[10 + offset]!;
        bend = Math.max(bend, Math.sqrt(dx * dx + dy * dy + dw * dw));
      }
      let steps = Math.ceil(span * Math.sqrt((0.75 * bend) / tolerance));
      steps = Math.min(Math.max(steps, 1), MAXIMUM_CHORDS_PER_INTERVAL);
      if (maximumStep !== undefined) {
        // The curve moves no faster than three times its longest control edge.
        let edge = 0;
        for (let offset = 0; offset < 3; offset += 1) {
          const dx = curve[offset + 1]! - curve[offset]!;
          const dy = curve[5 + offset]! - curve[4 + offset]!;
          edge = Math.max(edge, Math.hypot(dx, dy));
        }
        const wanted = Math.ceil((span * 3 * edge) / maximumStep);
        steps = Math.min(Math.max(steps, wanted), MAXIMUM_STEPS_PER_INTERVAL);
      }
      if (!(steps <= budget)) steps = 1;
      budget -= steps;
      for (let step = run.length === 0 ? 0 : 1; step <= steps; step += 1) {
        const t = step === steps ? end : start + (span * step) / steps;
        run.push(
          cubic(curve, 0, t),
          cubic(curve, 4, t),
          marker ? markerRadius : renderedWidth(ink, cubic(curve, 8, t)) / 2,
          interval + t,
        );
      }
    }
    if (run.length > 0) runs.push(Float64Array.from(run));
  }
  return runs;
}

function boundedScale(stroke: InkStroke): number {
  const scale = transformScale(stroke.transform);
  return Number.isFinite(scale) ? Math.min(Math.max(scale, MINIMUM_SCALE), MAXIMUM_SCALE) : 1;
}

// Strokes are never mutated: an edit makes a new stroke object. So what was
// computed for one stays true for as long as it exists.
const localRuns = new WeakMap<InkStroke, ReadonlyArray<Float64Array>>();
const pageRuns = new WeakMap<InkStroke, ReadonlyArray<Float64Array>>();
const bounds = new WeakMap<InkStroke, InkRect>();

/**
 * The stroke as chords, one run per visible range, `INK_RUN_STRIDE` numbers
 * per sample: x, y, half the drawn width, parameter. Coordinates are the
 * stroke's own, before `transform`: draw them through the transform. Dense
 * enough that the chords stay within 0.025 pt of the curve on the page. Kept
 * for the stroke object, so a stroke must not be changed in place.
 */
export function strokeRuns(stroke: InkStroke): ReadonlyArray<Float64Array> {
  const known = localRuns.get(stroke);
  if (known !== undefined) return known;
  const runs = cut(stroke, CHORD_TOLERANCE / boundedScale(stroke), undefined);
  localRuns.set(stroke, runs);
  return runs;
}

/**
 * `strokeRuns` on the page: `transform` is applied, and the half width is
 * scaled by the most the transform stretches. For hit testing and bounds.
 */
export function strokeRunsOnPage(stroke: InkStroke): ReadonlyArray<Float64Array> {
  const { transform } = stroke;
  if (transform === undefined) return strokeRuns(stroke);
  const known = pageRuns.get(stroke);
  if (known !== undefined) return known;
  const [a, b, c, d, tx, ty] = transform;
  const scale = transformScale(transform);
  const runs = strokeRuns(stroke).map((local) => {
    const run = new Float64Array(local.length);
    for (let at = 0; at < local.length; at += INK_RUN_STRIDE) {
      const x = local[at]!;
      const y = local[at + 1]!;
      run[at] = a * x + c * y + tx;
      run[at + 1] = b * x + d * y + ty;
      run[at + 2] = local[at + 2]! * scale;
      run[at + 3] = local[at + 3]!;
    }
    return run;
  });
  pageRuns.set(stroke, runs);
  return runs;
}

/**
 * The visible parts of a stroke as polylines on the page, one per visible
 * range, dense enough that chords stay within 0.025 pt of the curve.
 * `maximumStep` also keeps consecutive samples no further apart than that many
 * page points, for callers that need even coverage rather than a faithful
 * outline.
 */
export function sampleStroke(
  stroke: InkStroke,
  options?: { readonly maximumStep?: number },
): ReadonlyArray<ReadonlyArray<InkSample>> {
  const count = strokePointCount(stroke);
  const step = options?.maximumStep;
  const scale = boundedScale(stroke);
  const runs =
    step !== undefined && step > 0
      ? cut(stroke, CHORD_TOLERANCE / scale, step / scale)
      : strokeRuns(stroke);
  return runs.map((run) => {
    const samples: Array<InkSample> = [];
    for (let at = 0; at < run.length; at += INK_RUN_STRIDE) {
      samples.push(sampleAt(stroke, count, run[at + 3]!));
    }
    return samples;
  });
}

/**
 * The box around what the stroke draws on the page, half its drawn width
 * included. A stroke with nothing visible has an empty box at its first point.
 */
export function strokeBounds(stroke: InkStroke): InkRect {
  const known = bounds.get(stroke);
  if (known !== undefined) return known;
  let left = Number.POSITIVE_INFINITY;
  let top = Number.POSITIVE_INFINITY;
  let right = Number.NEGATIVE_INFINITY;
  let bottom = Number.NEGATIVE_INFINITY;
  for (const run of strokeRunsOnPage(stroke)) {
    for (let at = 0; at < run.length; at += INK_RUN_STRIDE) {
      const x = run[at]!;
      const y = run[at + 1]!;
      const radius = run[at + 2]!;
      left = Math.min(left, x - radius);
      top = Math.min(top, y - radius);
      right = Math.max(right, x + radius);
      bottom = Math.max(bottom, y + radius);
    }
  }
  let rect: InkRect;
  if (left <= right && top <= bottom) {
    rect = { x: left, y: top, width: right - left, height: bottom - top };
  } else {
    const origin = evaluateStroke(stroke, 0);
    rect = { x: origin.x, y: origin.y, width: 0, height: 0 };
  }
  bounds.set(stroke, rect);
  return rect;
}

/** Whether any part of the stroke is visible: an erased-away stroke has none. */
function strokeIsVisible(stroke: InkStroke): boolean {
  return strokeRuns(stroke).length > 0;
}

/** The box around every visible stroke, or null for a page with no ink. */
export function documentBounds(document: InkDocument): InkRect | null {
  let left = Number.POSITIVE_INFINITY;
  let top = Number.POSITIVE_INFINITY;
  let right = Number.NEGATIVE_INFINITY;
  let bottom = Number.NEGATIVE_INFINITY;
  for (const stroke of document.strokes) {
    if (!strokeIsVisible(stroke)) continue;
    const rect = strokeBounds(stroke);
    left = Math.min(left, rect.x);
    top = Math.min(top, rect.y);
    right = Math.max(right, rect.x + rect.width);
    bottom = Math.max(bottom, rect.y + rect.height);
  }
  if (!(left <= right && top <= bottom)) return null;
  return { x: left, y: top, width: right - left, height: bottom - top };
}
