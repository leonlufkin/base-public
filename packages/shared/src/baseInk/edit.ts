import {
  INK_LIMITS,
  INK_POINT_STRIDE,
  type InkColor,
  type InkDocument,
  type InkKind,
  type InkRange,
  type InkStroke,
  type InkTransform,
} from "./format.ts";
import {
  INK_RUN_STRIDE,
  type InkRect,
  pathValue,
  pointWidthFor,
  strokeBounds,
  strokeRanges,
  strokeRunsOnPage,
} from "./spline.ts";

/**
 * Making and changing ink without PencilKit. Every function takes a document
 * and gives back another; none changes what it was given. An edit that
 * changes nothing gives back the same document, so `===` tells whether there
 * is anything to save.
 */

/** One reading of a pointer, in page points. */
export interface InkInputPoint {
  readonly x: number;
  readonly y: number;
  /** 0 to 1; 0.5 from a device that does not measure pressure. */
  readonly pressure: number;
  /** Milliseconds, on any clock that only moves forward. */
  readonly time: number;
}

export interface InkPen {
  readonly ink: InkKind;
  readonly color: InkColor;
  /** Width of the drawn line in page points. */
  readonly width: number;
  /** Whether pressure changes the width. A marker never does. */
  readonly pressureSensitive: boolean;
}

export interface InkPoint {
  readonly x: number;
  readonly y: number;
}

// MARK: Fitting a stroke to pointer input

/**
 * Input closer than this to the last point kept is jitter and is dropped.
 * With `FIT_TOLERANCE` it bounds how far the stroke can be from any reading:
 * a dropped one is this close to a kept one, and the curve passes that close
 * to every kept one.
 */
const MINIMUM_SPACING = 0.15;
/** Largest distance, in points, between a kept reading and the fitted curve. */
const FIT_TOLERANCE = 0.1;
/** Spacing along the stroke of the readings the curve is first put through. */
const FIRST_SPACING = 6;
const MAXIMUM_ROUNDS = 12;
/** Points of the fitted curve compared on each interval. */
const PROBES = 4;
/**
 * Readings kept from one stroke. Each becomes at most three control points
 * (a corner is written three times), which keeps a stroke within
 * `INK_LIMITS.maximumPointsPerStroke`.
 */
const MAXIMUM_READINGS = Math.floor(INK_LIMITS.maximumPointsPerStroke / 3);
/** Length of stroke looked at on either side of a reading to decide whether it is a corner. */
const CORNER_REACH = 2.5;
/** A turn sharper than this between the two sides is a corner (cosine of 60°). */
const CORNER_COSINE = 0.5;
/**
 * Each side of a corner is straight: no reading on it is further from its
 * chord than this fraction of the chord. An arc that turns 60° bulges 0.134 of
 * its chord, so a tight loop is never taken for a corner.
 */
const CORNER_STRAIGHTNESS = 0.1;
const CORNER_MINIMUM_SIDE = 1;
/**
 * Neighbouring stretches of one smooth run differ in length by no more than
 * this, so a closely fitted turn does not make the curve overshoot beside it.
 */
const GRADING = 2.5;
const MAXIMUM_GRADING_SWEEPS = 32;
/** The most stroke on either side that `smoothing` averages a reading over. */
const MAXIMUM_SMOOTHING = 16;
/** Drawn width at no pressure and at full pressure, as multiples of the pen's width; 0.5 draws the pen's width. */
const PRESSURE_WIDTH_FLOOR = 0.4;
const PRESSURE_WIDTH_SPAN = 1.2;

interface Readings {
  readonly x: ReadonlyArray<number>;
  readonly y: ReadonlyArray<number>;
  readonly pressure: ReadonlyArray<number>;
  readonly time: ReadonlyArray<number>;
  /** Length of the polyline from the first reading to each. */
  readonly along: ReadonlyArray<number>;
}

/** The readings worth keeping: on the page, and not jitter. */
function keptReadings(points: ReadonlyArray<InkInputPoint>): Readings {
  for (let spacing = MINIMUM_SPACING; ; spacing *= 2) {
    const x: Array<number> = [];
    const y: Array<number> = [];
    const pressure: Array<number> = [];
    const time: Array<number> = [];
    const along: Array<number> = [];
    for (const point of points) {
      if (
        !Number.isFinite(point.x) ||
        !Number.isFinite(point.y) ||
        Math.abs(point.x) > INK_LIMITS.maximumMagnitude ||
        Math.abs(point.y) > INK_LIMITS.maximumMagnitude
      ) {
        continue;
      }
      const last = x.length - 1;
      const distance = last < 0 ? 0 : Math.hypot(point.x - x[last]!, point.y - y[last]!);
      if (last >= 0 && distance < spacing) continue;
      x.push(point.x);
      y.push(point.y);
      pressure.push(
        Number.isFinite(point.pressure) ? Math.min(Math.max(point.pressure, 0), 1) : 0.5,
      );
      // A clock that steps back does not take the stroke back in time.
      const earlier = last < 0 ? Number.NEGATIVE_INFINITY : time[last]!;
      time.push(Number.isFinite(point.time) ? Math.max(point.time, earlier) : Math.max(earlier, 0));
      along.push(last < 0 ? 0 : along[last]! + distance);
    }
    // A stroke with more readings than a path may hold is thinned evenly.
    if (x.length <= MAXIMUM_READINGS) return { x, y, pressure, time, along };
  }
}

/** Distance from a point to the line through two others, or to the first when they coincide. */
function offLine(px: number, py: number, ax: number, ay: number, bx: number, by: number): number {
  const dx = bx - ax;
  const dy = by - ay;
  const length = Math.hypot(dx, dy);
  if (length < 1e-12) return Math.hypot(px - ax, py - ay);
  return Math.abs((px - ax) * dy - (py - ay) * dx) / length;
}

/**
 * Readings where the stroke turns sharply between two straight sides, in
 * order. Where several readings around one turn qualify, the sharpest is it.
 */
function cornersOf(readings: Readings): ReadonlyArray<number> {
  const { x, y, along } = readings;
  const last = x.length - 1;
  const corners: Array<number> = [];
  let before = 0;
  let after = 0;
  let sharpest = Number.POSITIVE_INFINITY;
  for (let index = 1; index < last; index += 1) {
    // The readings one reach back and one reach on, or the ends of the stroke.
    while (before + 1 < index && along[index]! - along[before + 1]! >= CORNER_REACH) before += 1;
    after = Math.max(after, index + 1);
    while (after < last && along[after]! - along[index]! < CORNER_REACH) after += 1;
    const inX = x[index]! - x[before]!;
    const inY = y[index]! - y[before]!;
    const outX = x[after]! - x[index]!;
    const outY = y[after]! - y[index]!;
    const inLength = Math.hypot(inX, inY);
    const outLength = Math.hypot(outX, outY);
    if (inLength < CORNER_MINIMUM_SIDE || outLength < CORNER_MINIMUM_SIDE) continue;
    const cosine = (inX * outX + inY * outY) / (inLength * outLength);
    if (cosine >= CORNER_COSINE) continue;
    let straight = true;
    for (let other = before + 1; other < index && straight; other += 1) {
      straight =
        offLine(x[other]!, y[other]!, x[before]!, y[before]!, x[index]!, y[index]!) <=
        CORNER_STRAIGHTNESS * inLength;
    }
    for (let other = index + 1; other < after && straight; other += 1) {
      straight =
        offLine(x[other]!, y[other]!, x[index]!, y[index]!, x[after]!, y[after]!) <=
        CORNER_STRAIGHTNESS * outLength;
    }
    if (!straight) continue;
    const previous = corners.at(-1);
    if (previous !== undefined && along[index]! - along[previous]! < CORNER_REACH / 2) {
      if (cosine < sharpest) {
        corners[corners.length - 1] = index;
        sharpest = cosine;
      }
    } else {
      corners.push(index);
      sharpest = cosine;
    }
  }
  return corners;
}

/**
 * Control values of the spline through `samples` that ends on the first and
 * the last of them: P₀ = S₀, Pₙ = Sₙ and Pᵢ₋₁ + 4Pᵢ + Pᵢ₊₁ = 6Sᵢ between,
 * solved by elimination. The same system as `NotabilityCurveFitter.interpolate`.
 */
function interpolated(samples: ReadonlyArray<number>): Array<number> {
  const controls = [...samples];
  const last = samples.length - 1;
  if (last < 2) return controls;
  const unknowns = last - 1;
  const upper = new Float64Array(unknowns);
  const value = new Float64Array(unknowns);
  for (let row = 0; row < unknowns; row += 1) {
    let right = samples[row + 1]! * 6;
    if (row === 0) right -= samples[0]!;
    if (row === unknowns - 1) right -= samples[last]!;
    const pivot = row === 0 ? 4 : 4 - upper[row - 1]!;
    upper[row] = 1 / pivot;
    value[row] = (row === 0 ? right : right - value[row - 1]!) / pivot;
  }
  for (let row = unknowns - 1; row >= 0; row -= 1) {
    const below = row === unknowns - 1 ? 0 : controls[row + 2]! * upper[row]!;
    controls[row + 1] = value[row]! - below;
  }
  return controls;
}

/** The stretch of readings between two the curve passes through, and the intervals of the path that stand for it. */
interface Piece {
  readonly from: number;
  readonly to: number;
  readonly firstInterval: number;
  endInterval: number;
}

interface Fitted {
  /** The path, `INK_POINT_STRIDE` numbers per control point; only x and y are set. */
  readonly points: Array<number>;
  /** The reading each control point stands on. */
  readonly readingOf: Array<number>;
  readonly pieces: Array<Piece>;
}

/**
 * The path through the readings marked in `through`. Between corners it is
 * one smooth run; a corner is written as three coincident control points,
 * which makes the path pass through it and leave in a new direction.
 */
function built(readings: Readings, corners: ReadonlyArray<number>, through: Uint8Array): Fitted {
  const fitted: Fitted = { points: [], readingOf: [], pieces: [] };
  const last = readings.x.length - 1;
  const add = (x: number, y: number, reading: number): void => {
    const at = fitted.points.length;
    for (let offset = 0; offset < INK_POINT_STRIDE; offset += 1) fitted.points.push(0);
    fitted.points[at] = x;
    fitted.points[at + 1] = y;
    fitted.readingOf.push(reading);
  };
  if (last === 0) {
    add(readings.x[0]!, readings.y[0]!, 0);
    return fitted;
  }
  let start = 0;
  for (let run = 0; run <= corners.length; run += 1) {
    const end = corners[run] ?? last;
    const knots: Array<number> = [];
    for (let index = start; index <= end; index += 1) {
      if (index === start || index === end || through[index] === 1) knots.push(index);
    }
    const xs = interpolated(knots.map((knot) => readings.x[knot]!));
    const ys = interpolated(knots.map((knot) => readings.y[knot]!));
    if (run > 0) {
      // The previous run ended on this corner; with one more copy it is a
      // triple control point. The two short intervals around the middle
      // copy belong to the pieces on either side.
      add(readings.x[start]!, readings.y[start]!, start);
      const previous = fitted.pieces.at(-1);
      if (previous !== undefined) previous.endInterval += 1;
    }
    const base = fitted.readingOf.length;
    for (let offset = 0; offset + 1 < knots.length; offset += 1) {
      fitted.pieces.push({
        from: knots[offset]!,
        to: knots[offset + 1]!,
        firstInterval: base + offset - (offset === 0 && run > 0 ? 1 : 0),
        endInterval: base + offset + 1,
      });
    }
    for (const [offset, knot] of knots.entries()) add(xs[offset]!, ys[offset]!, knot);
    start = end;
  }
  return fitted;
}

function distanceToChord(
  px: number,
  py: number,
  ax: number,
  ay: number,
  bx: number,
  by: number,
): number {
  const dx = bx - ax;
  const dy = by - ay;
  const lengthSquared = dx * dx + dy * dy;
  const t =
    lengthSquared > 1e-18
      ? Math.min(Math.max(((px - ax) * dx + (py - ay) * dy) / lengthSquared, 0), 1)
      : 0;
  return Math.hypot(px - (ax + dx * t), py - (ay + dy * t));
}

/** Largest distance from a reading inside the piece to the part of the path that stands for it. */
function pieceError(fitted: Fitted, piece: Piece, readings: Readings): number {
  if (piece.to - piece.from < 2) return 0;
  const line: Array<number> = [];
  for (let interval = piece.firstInterval; interval < piece.endInterval; interval += 1) {
    for (let probe = interval === piece.firstInterval ? 0 : 1; probe <= PROBES; probe += 1) {
      const parameter = interval + probe / PROBES;
      line.push(pathValue(fitted.points, 0, parameter), pathValue(fitted.points, 1, parameter));
    }
  }
  let worst = 0;
  for (let index = piece.from + 1; index < piece.to; index += 1) {
    let nearest = Number.POSITIVE_INFINITY;
    for (let at = 0; at + 3 < line.length; at += 2) {
      nearest = Math.min(
        nearest,
        distanceToChord(
          readings.x[index]!,
          readings.y[index]!,
          line[at]!,
          line[at + 1]!,
          line[at + 2]!,
          line[at + 3]!,
        ),
      );
    }
    if (Number.isFinite(nearest)) worst = Math.max(worst, nearest);
  }
  return worst;
}

/**
 * The readings with the steps of a coarse pointer evened out: each is the
 * average of the stroke within `reach` of it, weighted towards itself. The
 * ends of the stroke and its corners stay where they are, and no average
 * reaches past one, so a corner is not rounded.
 */
function evened(readings: Readings, corners: ReadonlyArray<number>, reach: number): Readings {
  const { along } = readings;
  const last = along.length - 1;
  const x = [...readings.x];
  const y = [...readings.y];
  let start = 0;
  for (let run = 0; run <= corners.length; run += 1) {
    const end = corners[run] ?? last;
    for (let index = start + 1; index < end; index += 1) {
      const at = along[index]!;
      let from = index;
      while (from > start && at - along[from - 1]! < reach) from -= 1;
      let to = index;
      while (to < end && along[to + 1]! - at < reach) to += 1;
      let weights = 0;
      let sumX = 0;
      let sumY = 0;
      for (let other = from; other <= to; other += 1) {
        // A reading counts for the length of stroke it stands for, so slow
        // parts with many readings do not pull the average their way.
        const before = along[Math.max(other - 1, start)]!;
        const after = along[Math.min(other + 1, end)]!;
        const weight = (1 - Math.abs(along[other]! - at) / reach) * ((after - before) / 2);
        weights += weight;
        sumX += readings.x[other]! * weight;
        sumY += readings.y[other]! * weight;
      }
      if (!(weights > 0)) continue;
      x[index] = sumX / weights;
      y[index] = sumY / weights;
    }
    start = end;
  }
  const evenedAlong = [0];
  for (let index = 1; index <= last; index += 1) {
    evenedAlong.push(
      evenedAlong[index - 1]! + Math.hypot(x[index]! - x[index - 1]!, y[index]! - y[index - 1]!),
    );
  }
  return { ...readings, x, y, along: evenedAlong };
}

/** The reading strictly between two others that is nearest the middle of the stretch, or -1. */
function middleReading(along: ReadonlyArray<number>, from: number, to: number): number {
  if (to - from < 2) return -1;
  const middle = (along[from]! + along[to]!) / 2;
  let nearest = from + 1;
  for (let index = from + 2; index < to; index += 1) {
    if (Math.abs(along[index]! - middle) < Math.abs(along[nearest]! - middle)) nearest = index;
  }
  return nearest;
}

/**
 * Puts the path through more readings until, between two corners, no stretch
 * is more than `GRADING` times as long as the one beside it. A stretch with
 * no reading inside it stays as it is.
 */
function grade(
  along: ReadonlyArray<number>,
  corners: ReadonlyArray<number>,
  through: Uint8Array,
): void {
  const last = along.length - 1;
  // Halving one stretch can leave it too short for the next one along, so
  // this goes round until nothing changes.
  for (let sweep = 0; sweep < MAXIMUM_GRADING_SWEEPS; sweep += 1) {
    let changed = false;
    let corner = 0;
    // The two readings the path goes through before the one being looked at.
    let first = -1;
    let second = 0;
    for (let index = 1; index <= last; index += 1) {
      const atCorner = corners[corner] === index;
      if (!atCorner && index !== last && through[index] !== 1) continue;
      if (first >= 0) {
        const earlier = along[second]! - along[first]!;
        const later = along[index]! - along[second]!;
        const middle =
          earlier > GRADING * later
            ? middleReading(along, first, second)
            : later > GRADING * earlier
              ? middleReading(along, second, index)
              : -1;
        if (middle >= 0 && through[middle] !== 1) {
          through[middle] = 1;
          changed = true;
        }
      }
      first = second;
      second = index;
      if (atCorner) {
        // A corner is the start of a run of its own.
        corner += 1;
        first = -1;
      }
    }
    if (!changed) return;
  }
}

/**
 * The path fitted to the readings: put through every `FIRST_SPACING` of them
 * first, then through one more in the middle of each stretch that strays from
 * its readings by more than `FIT_TOLERANCE`, until none does. `smoothing`
 * above 0 evens the readings out over that much stroke first.
 */
function fit(given: Readings, smoothing: number): Fitted {
  const corners = cornersOf(given);
  const readings = smoothing > 0 ? evened(given, corners, smoothing) : given;
  const { along } = readings;
  const last = along.length - 1;
  const through = new Uint8Array(last + 1);
  let start = 0;
  for (let run = 0; run <= corners.length; run += 1) {
    const end = corners[run] ?? last;
    let previous = start;
    for (let index = start + 1; index < end; index += 1) {
      if (along[index]! - along[previous]! >= FIRST_SPACING) {
        through[index] = 1;
        previous = index;
      }
    }
    // A stretch much shorter than its neighbour makes the curve overshoot.
    if (previous !== start && along[end]! - along[previous]! < FIRST_SPACING / 2) {
      through[previous] = 0;
    }
    start = end;
  }
  grade(along, corners, through);
  let fitted = built(readings, corners, through);
  for (let round = 0; round <= MAXIMUM_ROUNDS; round += 1) {
    let refined = false;
    for (const piece of fitted.pieces) {
      if (pieceError(fitted, piece, readings) <= FIT_TOLERANCE) continue;
      refined = true;
      if (round === MAXIMUM_ROUNDS) {
        // Out of rounds: the path goes through every reading of the stretch.
        through.fill(1, piece.from + 1, piece.to);
      } else {
        through[middleReading(along, piece.from, piece.to)] = 1;
      }
    }
    if (!refined) break;
    grade(along, corners, through);
    fitted = built(readings, corners, through);
  }
  return fitted;
}

/**
 * A stroke from the readings of one pen-down to pen-up, or null when there is
 * nothing to draw (no reading on the page, or a pen with no width).
 *
 * The curve passes within 0.25 pt of every reading: jitter is dropped, the
 * path is fitted through the rest, and sharp corners stay corners. (A single
 * stroke of more than 20,000 kept readings is thinned, and follows them less
 * closely.) Point widths are the ones PencilKit draws at the pen's width,
 * wider and narrower with pressure when the pen is pressure sensitive. A tap
 * is a dot.
 *
 * Readings are followed as given, so the steps of a mouse, which reports
 * whole pixels, are drawn. `smoothing` evens them out: each reading becomes
 * the average of the stroke within that many page points of it, corners and
 * ends excepted. About three times the size of one pixel on the page removes
 * the steps. The curve then follows the evened readings and can be further
 * than 0.25 pt from the ones given, and it cuts inside turns tighter than the
 * smoothing, so a pen that reports fractions of a pixel wants none.
 */
export function strokeFromInput(input: {
  readonly id: string;
  readonly created: number;
  readonly pen: InkPen;
  readonly points: ReadonlyArray<InkInputPoint>;
  readonly smoothing?: number;
}): InkStroke | null {
  const { pen } = input;
  if (!Number.isFinite(pen.width) || pen.width <= 0) return null;
  const readings = keptReadings(input.points);
  if (readings.x.length === 0) return null;
  const smoothing = input.smoothing ?? 0;
  const { points, readingOf } = fit(
    readings,
    Number.isFinite(smoothing) ? Math.min(Math.max(smoothing, 0), MAXIMUM_SMOOTHING) : 0,
  );
  const sensitive = pen.pressureSensitive && pen.ink !== "marker";
  const { pressure, time } = readings;
  const last = pressure.length - 1;
  for (const [index, reading] of readingOf.entries()) {
    // A reading's pressure is evened out with its neighbours'.
    const pressed =
      (pressure[Math.max(reading - 1, 0)]! +
        2 * pressure[reading]! +
        pressure[Math.min(reading + 1, last)]!) /
      4;
    const drawn = sensitive
      ? pen.width * (PRESSURE_WIDTH_FLOOR + PRESSURE_WIDTH_SPAN * pressed)
      : pen.width;
    const size = pointWidthFor(pen.ink, drawn);
    const at = index * INK_POINT_STRIDE;
    points[at + 2] = (time[reading]! - time[0]!) / 1000;
    points[at + 3] = size;
    points[at + 4] = size;
    points[at + 5] = 1;
    // PencilKit's force is 1 for an ordinary press.
    points[at + 6] = sensitive ? 2 * pressed : 1;
    points[at + 7] = 0;
    points[at + 8] = Math.PI / 2;
  }
  return {
    id: input.id,
    ink: pen.ink,
    color: clampedColor(pen.color),
    created: input.created,
    points,
  };
}

// MARK: Editing

function clampedColor(color: InkColor): InkColor {
  const clamp = (value: number): number =>
    Number.isFinite(value) ? Math.min(Math.max(value, 0), 1) : 0;
  return [clamp(color[0]), clamp(color[1]), clamp(color[2]), clamp(color[3])];
}

/** The document with `change` applied to the strokes named by `ids`; a stroke `change` returns null for is removed. */
function changed(
  document: InkDocument,
  ids: Iterable<string>,
  change: (stroke: InkStroke) => InkStroke | null,
): InkDocument {
  const named: ReadonlySet<string> = ids instanceof Set ? ids : new Set(ids);
  if (named.size === 0) return document;
  let different = false;
  const strokes: Array<InkStroke> = [];
  for (const stroke of document.strokes) {
    const next = named.has(stroke.id) ? change(stroke) : stroke;
    if (next !== stroke) different = true;
    if (next !== null) strokes.push(next);
  }
  return different ? { ...document, strokes } : document;
}

/** The document with `stroke` on top. */
export function appendStroke(document: InkDocument, stroke: InkStroke): InkDocument {
  return { ...document, strokes: [...document.strokes, stroke] };
}

export function removeStrokes(document: InkDocument, ids: Iterable<string>): InkDocument {
  return changed(document, ids, () => null);
}

export function recolorStrokes(
  document: InkDocument,
  ids: Iterable<string>,
  color: InkColor,
): InkDocument {
  const next = clampedColor(color);
  return changed(document, ids, (stroke) => ({ ...stroke, color: next }));
}

const IDENTITY_TOLERANCE = 1e-9;

/**
 * Moves, scales or turns strokes: `matrix` is applied on the page, after any
 * transform a stroke already has. A matrix that is not finite or that
 * flattens the page to a line changes nothing.
 */
export function transformStrokes(
  document: InkDocument,
  ids: Iterable<string>,
  matrix: InkTransform,
): InkDocument {
  const [a, b, c, d, tx, ty] = matrix;
  if (!matrix.every(Number.isFinite) || Math.abs(a * d - b * c) < 1e-12) return document;
  return changed(document, ids, (stroke) => {
    const [pa, pb, pc, pd, px, py] = stroke.transform ?? [1, 0, 0, 1, 0, 0];
    const composed: InkTransform = [
      a * pa + c * pb,
      b * pa + d * pb,
      a * pc + c * pd,
      b * pc + d * pd,
      a * px + c * py + tx,
      b * px + d * py + ty,
    ];
    const identity = composed.every(
      (entry, index) => Math.abs(entry - (index === 0 || index === 3 ? 1 : 0)) < IDENTITY_TOLERANCE,
    );
    if (!identity) return { ...stroke, transform: composed };
    if (stroke.transform === undefined) return stroke;
    const { transform: _, ...rest } = stroke;
    return rest;
  });
}

// MARK: Hit testing

function rectsMeet(a: InkRect, b: InkRect, margin: number): boolean {
  return (
    a.x - margin <= b.x + b.width &&
    b.x <= a.x + a.width + margin &&
    a.y - margin <= b.y + b.height &&
    b.y <= a.y + a.height + margin
  );
}

function boxOf(points: ReadonlyArray<InkPoint>): InkRect | null {
  let left = Number.POSITIVE_INFINITY;
  let top = Number.POSITIVE_INFINITY;
  let right = Number.NEGATIVE_INFINITY;
  let bottom = Number.NEGATIVE_INFINITY;
  for (const point of points) {
    if (!Number.isFinite(point.x) || !Number.isFinite(point.y)) continue;
    left = Math.min(left, point.x);
    top = Math.min(top, point.y);
    right = Math.max(right, point.x);
    bottom = Math.max(bottom, point.y);
  }
  if (!(left <= right && top <= bottom)) return null;
  return { x: left, y: top, width: right - left, height: bottom - top };
}

/**
 * Ids of the strokes whose visible ink comes within `radius` of `center`, in
 * drawing order: what a tap selects and what a stroke eraser removes.
 */
export function strokesTouching(
  document: InkDocument,
  center: InkPoint,
  radius: number,
): ReadonlyArray<string> {
  if (!Number.isFinite(center.x) || !Number.isFinite(center.y) || !(radius >= 0)) return [];
  const spot: InkRect = { x: center.x, y: center.y, width: 0, height: 0 };
  const touched: Array<string> = [];
  for (const stroke of document.strokes) {
    if (!rectsMeet(strokeBounds(stroke), spot, radius)) continue;
    if (touches(stroke, center, radius)) touched.push(stroke.id);
  }
  return touched;
}

function touches(stroke: InkStroke, center: InkPoint, radius: number): boolean {
  for (const run of strokeRunsOnPage(stroke)) {
    if (run.length === INK_RUN_STRIDE) {
      if (Math.hypot(center.x - run[0]!, center.y - run[1]!) <= radius + run[2]!) return true;
      continue;
    }
    for (let at = 0; at + INK_RUN_STRIDE < run.length; at += INK_RUN_STRIDE) {
      const reach = radius + Math.max(run[at + 2]!, run[at + INK_RUN_STRIDE + 2]!);
      const distance = distanceToChord(
        center.x,
        center.y,
        run[at]!,
        run[at + 1]!,
        run[at + INK_RUN_STRIDE]!,
        run[at + INK_RUN_STRIDE + 1]!,
      );
      if (distance <= reach) return true;
    }
  }
  return false;
}

// MARK: Erasing part of a stroke

/** The part of a chord found to be within reach, as fractions of the chord. */
const span = { from: 0, to: 0 };

function widen(from: number, to: number): void {
  if (to < 0 || from > 1) return;
  span.from = Math.min(span.from, Math.max(from, 0));
  span.to = Math.max(span.to, Math.min(to, 1));
}

/** Adds the part of the chord from (sx, sy) along (dx, dy) that is within `reach` of (cx, cy). */
function withinCircle(
  sx: number,
  sy: number,
  dx: number,
  dy: number,
  cx: number,
  cy: number,
  reach: number,
): void {
  const fx = sx - cx;
  const fy = sy - cy;
  const a = dx * dx + dy * dy;
  const c = fx * fx + fy * fy - reach * reach;
  if (a < 1e-18) {
    if (c <= 0) widen(0, 1);
    return;
  }
  const b = 2 * (fx * dx + fy * dy);
  const discriminant = b * b - 4 * a * c;
  if (discriminant < 0) return;
  const root = Math.sqrt(discriminant);
  widen((-b - root) / (2 * a), (-b + root) / (2 * a));
}

/**
 * Finds the part of a chord within `reach` of the segment from (ax, ay) to
 * (bx, by), leaving it in `span`. The distance to a segment is convex along a
 * line, so that part is one stretch: the union of what lies within reach of
 * each end and of what lies in the band between them.
 */
function withinSegment(
  sx: number,
  sy: number,
  dx: number,
  dy: number,
  ax: number,
  ay: number,
  bx: number,
  by: number,
  reach: number,
): boolean {
  span.from = Number.POSITIVE_INFINITY;
  span.to = Number.NEGATIVE_INFINITY;
  withinCircle(sx, sy, dx, dy, ax, ay, reach);
  const ux = bx - ax;
  const uy = by - ay;
  const length = Math.hypot(ux, uy);
  if (length > 1e-9) {
    withinCircle(sx, sy, dx, dy, bx, by, reach);
    const nx = ux / length;
    const ny = uy / length;
    // Along the segment the chord runs from `along` at `alongRate`, across
    // it from `across` at `acrossRate`; the band is 0 … length by ±reach.
    const along = (sx - ax) * nx + (sy - ay) * ny;
    const alongRate = dx * nx + dy * ny;
    const across = (sy - ay) * nx - (sx - ax) * ny;
    const acrossRate = dy * nx - dx * ny;
    // Each pair of edges keeps the stretch of the chord between them.
    let from = 0;
    let to = 1;
    if (Math.abs(alongRate) >= 1e-12) {
      const first = -along / alongRate;
      const second = (length - along) / alongRate;
      from = Math.max(from, Math.min(first, second));
      to = Math.min(to, Math.max(first, second));
    } else if (along < 0 || along > length) {
      to = -1;
    }
    if (Math.abs(acrossRate) >= 1e-12) {
      const first = (-reach - across) / acrossRate;
      const second = (reach - across) / acrossRate;
      from = Math.max(from, Math.min(first, second));
      to = Math.min(to, Math.max(first, second));
    } else if (Math.abs(across) > reach) {
      to = -1;
    }
    if (from <= to) widen(from, to);
  }
  return span.from <= span.to;
}

/** Pieces shorter than this, in control-point units, are not kept: they would be written as nothing. */
const SLIVER = 1e-4;

/** What is left of `visible` once the stretches in `erased` (pairs, sorted by start) are taken out. */
function remaining(
  visible: ReadonlyArray<InkRange>,
  erased: ReadonlyArray<number>,
): Array<InkRange> {
  const kept: Array<InkRange> = [];
  for (const range of visible) {
    let from = range[0];
    const to = range[1];
    let whole = true;
    let gone = false;
    for (let at = 0; at < erased.length && !gone; at += 2) {
      const start = erased[at]!;
      const end = erased[at + 1]!;
      if (end < from || start > to) continue;
      whole = false;
      if (start - from >= SLIVER) kept.push([from, start]);
      if (end >= to) gone = true;
      else from = Math.max(from, end);
    }
    if (whole) kept.push(range);
    else if (!gone && to - from >= SLIVER) kept.push([from, to]);
  }
  return kept;
}

/**
 * The document with the ink within `radius` of `path` rubbed out. A stroke
 * that is crossed keeps its id and its points and loses part of `ranges`; one
 * with nothing left is removed. The eraser counts as touching ink when it
 * reaches the edge of the drawn line, not only its middle.
 */
export function erasePath(
  document: InkDocument,
  path: ReadonlyArray<InkPoint>,
  radius: number,
): InkDocument {
  const rubbed = path.filter((point) => Number.isFinite(point.x) && Number.isFinite(point.y));
  const box = boxOf(rubbed);
  if (box === null || !(radius >= 0)) return document;
  let different = false;
  const strokes: Array<InkStroke> = [];
  for (const stroke of document.strokes) {
    const next = rectsMeet(strokeBounds(stroke), box, radius)
      ? erased(stroke, rubbed, radius)
      : stroke;
    if (next !== stroke) different = true;
    if (next !== null) strokes.push(next);
  }
  return different ? { ...document, strokes } : document;
}

/** The stroke without what `path` rubs out: itself when untouched, null when nothing is left. */
function erased(
  stroke: InkStroke,
  path: ReadonlyArray<InkPoint>,
  radius: number,
): InkStroke | null {
  const bounds = strokeBounds(stroke);
  // The parts of the eraser's path that come near the stroke at all.
  const near: Array<number> = [];
  const segments = Math.max(path.length - 1, 1);
  for (let index = 0; index < segments; index += 1) {
    const a = path[index]!;
    const b = path[Math.min(index + 1, path.length - 1)]!;
    if (
      Math.min(a.x, b.x) - radius <= bounds.x + bounds.width &&
      Math.max(a.x, b.x) + radius >= bounds.x &&
      Math.min(a.y, b.y) - radius <= bounds.y + bounds.height &&
      Math.max(a.y, b.y) + radius >= bounds.y
    ) {
      near.push(index);
    }
  }
  if (near.length === 0) return stroke;

  const cuts: Array<[number, number]> = [];
  for (const run of strokeRunsOnPage(stroke)) {
    const single = run.length === INK_RUN_STRIDE;
    // A range of no length is one sample: a chord from it to itself.
    const chords = single ? 1 : run.length / INK_RUN_STRIDE - 1;
    for (let chord = 0; chord < chords; chord += 1) {
      const at = chord * INK_RUN_STRIDE;
      const next = single ? at : at + INK_RUN_STRIDE;
      const sx = run[at]!;
      const sy = run[at + 1]!;
      const ex = run[next]!;
      const ey = run[next + 1]!;
      const reach = radius + Math.max(run[at + 2]!, run[next + 2]!);
      const left = Math.min(sx, ex) - reach;
      const right = Math.max(sx, ex) + reach;
      const top = Math.min(sy, ey) - reach;
      const bottom = Math.max(sy, ey) + reach;
      for (const index of near) {
        const a = path[index]!;
        const b = path[Math.min(index + 1, path.length - 1)]!;
        if (
          Math.max(a.x, b.x) < left ||
          Math.min(a.x, b.x) > right ||
          Math.max(a.y, b.y) < top ||
          Math.min(a.y, b.y) > bottom
        ) {
          continue;
        }
        if (!withinSegment(sx, sy, ex - sx, ey - sy, a.x, a.y, b.x, b.y, reach)) continue;
        // Touching the eraser's edge at one point takes nothing off a line.
        if (!single && span.to <= span.from) continue;
        const from = run[at + 3]!;
        const length = run[next + 3]! - from;
        cuts.push([from + span.from * length, from + span.to * length]);
      }
    }
  }
  if (cuts.length === 0) return stroke;

  cuts.sort((first, second) => first[0] - second[0]);
  const merged: Array<number> = [];
  for (const [from, to] of cuts) {
    const open = merged.length - 1;
    if (open >= 0 && from <= merged[open]!) merged[open] = Math.max(merged[open]!, to);
    else merged.push(from, to);
  }
  const visible = strokeRanges(stroke);
  const ranges = remaining(visible, merged);
  if (ranges.length === 0) return null;
  if (ranges.length === visible.length && ranges.every((range, at) => range === visible[at])) {
    return stroke;
  }
  // No hand rubs one stroke into this many pieces; a path made to do so loses the last of them.
  return { ...stroke, ranges: ranges.slice(0, INK_LIMITS.maximumRangesPerStroke) };
}

// MARK: Lasso

/** Vertices of a lasso looked at; a longer one is thinned evenly. */
const MAXIMUM_LASSO_VERTICES = 2048;
/** Distance along a stroke between the points tested against the lasso, and the most of them per stroke. */
const LASSO_STEP = 2;
const MAXIMUM_LASSO_TESTS = 256;

/** Whether the point is inside the closed polygon given as x, y pairs (even-odd). */
function insidePolygon(polygon: ReadonlyArray<number>, x: number, y: number): boolean {
  let inside = false;
  for (let at = 0, before = polygon.length - 2; at < polygon.length; before = at, at += 2) {
    const ax = polygon[at]!;
    const ay = polygon[at + 1]!;
    const bx = polygon[before]!;
    const by = polygon[before + 1]!;
    if (ay > y !== by > y && x < ((bx - ax) * (y - ay)) / (by - ay) + ax) inside = !inside;
  }
  return inside;
}

/**
 * Ids of the strokes a lasso holds, in drawing order. `polygon` is closed
 * from its last vertex to its first. A stroke is held when more than half of
 * its visible length is inside.
 */
export function strokesInsidePolygon(
  document: InkDocument,
  polygon: ReadonlyArray<InkPoint>,
): ReadonlyArray<string> {
  const vertices = polygon.filter((point) => Number.isFinite(point.x) && Number.isFinite(point.y));
  const box = boxOf(vertices);
  if (box === null || vertices.length < 3) return [];
  const stride = Math.ceil(vertices.length / MAXIMUM_LASSO_VERTICES);
  const outline: Array<number> = [];
  for (let index = 0; index < vertices.length; index += stride) {
    outline.push(vertices[index]!.x, vertices[index]!.y);
  }
  const held: Array<string> = [];
  for (const stroke of document.strokes) {
    if (!rectsMeet(strokeBounds(stroke), box, 0)) continue;
    const runs = strokeRunsOnPage(stroke);
    let length = 0;
    for (const run of runs) {
      for (let at = 0; at + INK_RUN_STRIDE < run.length; at += INK_RUN_STRIDE) {
        length += Math.hypot(
          run[at + INK_RUN_STRIDE]! - run[at]!,
          run[at + INK_RUN_STRIDE + 1]! - run[at + 1]!,
        );
      }
    }
    const step = Math.max(LASSO_STEP, length / MAXIMUM_LASSO_TESTS);
    let total = 0;
    let inside = 0;
    for (const run of runs) {
      if (run.length === INK_RUN_STRIDE) {
        // A dot weighs as much as it is wide.
        const weight = Math.max(2 * run[2]!, 1e-3);
        total += weight;
        if (insidePolygon(outline, run[0]!, run[1]!)) inside += weight;
        continue;
      }
      for (let at = 0; at + INK_RUN_STRIDE < run.length; at += INK_RUN_STRIDE) {
        const sx = run[at]!;
        const sy = run[at + 1]!;
        const dx = run[at + INK_RUN_STRIDE]! - sx;
        const dy = run[at + INK_RUN_STRIDE + 1]! - sy;
        const chord = Math.hypot(dx, dy);
        const parts = Math.max(Math.ceil(chord / step), 1);
        const weight = Math.max(chord, 1e-3) / parts;
        for (let part = 0; part < parts; part += 1) {
          const t = (part + 0.5) / parts;
          total += weight;
          if (insidePolygon(outline, sx + dx * t, sy + dy * t)) inside += weight;
        }
      }
    }
    if (total > 0 && inside > total / 2) held.push(stroke.id);
  }
  return held;
}
