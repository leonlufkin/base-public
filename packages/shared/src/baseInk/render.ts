import {
  INK_POINT_STRIDE,
  type InkColor,
  type InkDocument,
  type InkKind,
  type InkStroke,
  inkKindOf,
  strokePointCount,
} from "./format.ts";
import { INK_RUN_STRIDE, strokeRuns } from "./spline.ts";

/**
 * The part of `CanvasRenderingContext2D` that ink and paper are drawn with.
 * A browser's 2D context is one as it stands; anything else that implements
 * these members can be drawn on too.
 */
export interface InkCanvas {
  fillStyle: string | object;
  strokeStyle: string | object;
  lineWidth: number;
  globalCompositeOperation: string;
  save(): void;
  restore(): void;
  transform(a: number, b: number, c: number, d: number, e: number, f: number): void;
  beginPath(): void;
  moveTo(x: number, y: number): void;
  lineTo(x: number, y: number): void;
  arc(x: number, y: number, radius: number, startAngle: number, endAngle: number): void;
  closePath(): void;
  fill(): void;
  stroke(): void;
  fillRect(x: number, y: number, width: number, height: number): void;
}

const FULL_TURN = 2 * Math.PI;
/** Chords shorter than this have no direction. */
const NO_LENGTH = 1e-9;
/** Chords this close to one line leave no gap between them to fill. */
const NO_TURN = 1e-6;
const OPACITY = 5;

// PencilKit draws these inks as grain from a texture this renderer does not
// have. They are drawn as a pen's shape instead, in one fill whose alpha is
// the colour's times this factor times the mean opacity of the stroke's
// points: about as dark as the real ink over its length, without its texture
// or its change of darkness along the stroke.
const TEXTURED_ALPHA: Partial<Record<InkKind, number>> = {
  pencil: 0.75,
  crayon: 0.85,
  watercolor: 0.45,
};

/** A CSS colour for an ink colour, its alpha multiplied by `alpha`. */
export function inkCssColor(color: InkColor, alpha = 1): string {
  const channel = (value: number): number =>
    Math.round(Math.min(Math.max(Number.isFinite(value) ? value : 0, 0), 1) * 255);
  const scaled = color[3] * alpha;
  const opacity = Math.min(Math.max(Number.isFinite(scaled) ? scaled : 0, 0), 1);
  const [red, green, blue] = color;
  return `rgba(${channel(red)}, ${channel(green)}, ${channel(blue)}, ${
    Math.round(opacity * 10_000) / 10_000
  })`;
}

function meanOpacity(stroke: InkStroke): number {
  const count = strokePointCount(stroke);
  let total = 0;
  for (let index = 0; index < count; index += 1) {
    total += Math.min(Math.max(stroke.points[index * INK_POINT_STRIDE + OPACITY]!, 0), 1);
  }
  return count === 0 ? 0 : total / count;
}

function dot(canvas: InkCanvas, x: number, y: number, radius: number): void {
  if (!(radius > 0)) return;
  canvas.moveTo(x + radius, y);
  canvas.arc(x, y, radius, 0, FULL_TURN);
  canvas.closePath();
}

/**
 * Adds the shape a round nib sweeps from one sample to the next: the two
 * circles and the band between their common tangents. Every shape added to a
 * stroke's path is traced the same way round, so a non-zero fill of all of
 * them is their union.
 */
function sweep(
  canvas: InkCanvas,
  x0: number,
  y0: number,
  r0: number,
  x1: number,
  y1: number,
  r1: number,
): void {
  const dx = x1 - x0;
  const dy = y1 - y0;
  const distance = Math.hypot(dx, dy);
  if (!(distance > Math.abs(r1 - r0) + NO_LENGTH)) {
    // One circle holds the other.
    if (r0 >= r1) dot(canvas, x0, y0, r0);
    else dot(canvas, x1, y1, r1);
    return;
  }
  const heading = Math.atan2(dy, dx);
  // The tangents touch both circles this far round from the heading: a
  // quarter turn when the radii are equal.
  const lean = Math.acos((r0 - r1) / distance);
  const left = heading + lean;
  const right = heading - lean;
  canvas.moveTo(x0 + r0 * Math.cos(left), y0 + r0 * Math.sin(left));
  canvas.arc(x0, y0, r0, left, right + FULL_TURN);
  canvas.arc(x1, y1, r1, right, left);
  canvas.closePath();
}

/** Adds one visible range of a pen: round at both ends and at every turn. */
function traceRound(canvas: InkCanvas, run: Float64Array): void {
  if (run.length === INK_RUN_STRIDE) {
    dot(canvas, run[0]!, run[1]!, run[2]!);
    return;
  }
  for (let at = 0; at + INK_RUN_STRIDE < run.length; at += INK_RUN_STRIDE) {
    sweep(
      canvas,
      run[at]!,
      run[at + 1]!,
      run[at + 2]!,
      run[at + INK_RUN_STRIDE]!,
      run[at + INK_RUN_STRIDE + 1]!,
      run[at + INK_RUN_STRIDE + 2]!,
    );
  }
}

/**
 * Adds one visible range of a marker: a band of one width that ends square.
 * Each chord is a rectangle, and where the band turns the gap on the outside
 * of the turn is a slice of a circle. Whole circles would bulge past the
 * square ends.
 */
function traceFlat(canvas: InkCanvas, run: Float64Array): void {
  const radius = run[2]!;
  let drawn = false;
  let previous = 0;
  for (let at = 0; at + INK_RUN_STRIDE < run.length; at += INK_RUN_STRIDE) {
    const x0 = run[at]!;
    const y0 = run[at + 1]!;
    const x1 = run[at + INK_RUN_STRIDE]!;
    const y1 = run[at + INK_RUN_STRIDE + 1]!;
    const length = Math.hypot(x1 - x0, y1 - y0);
    if (!(length > NO_LENGTH)) continue;
    const heading = Math.atan2(y1 - y0, x1 - x0);
    if (drawn) {
      let turn = heading - previous;
      turn -= FULL_TURN * Math.round(turn / FULL_TURN);
      if (Math.abs(turn) > NO_TURN) {
        const start = turn > 0 ? previous - Math.PI / 2 : heading + Math.PI / 2;
        canvas.moveTo(x0, y0);
        canvas.arc(x0, y0, radius, start, start + Math.abs(turn));
        canvas.closePath();
      }
    }
    // Across the chord, a quarter turn on from its heading.
    const nx = (-(y1 - y0) / length) * radius;
    const ny = ((x1 - x0) / length) * radius;
    canvas.moveTo(x0 + nx, y0 + ny);
    canvas.lineTo(x0 - nx, y0 - ny);
    canvas.lineTo(x1 - nx, y1 - ny);
    canvas.lineTo(x1 + nx, y1 + ny);
    canvas.closePath();
    previous = heading;
    drawn = true;
  }
  // A tap has no direction to be square to.
  if (!drawn) dot(canvas, run[0]!, run[1]!, radius);
}

/**
 * Draws one stroke in page points: scale the canvas to the page first.
 *
 * Every ink is one filled outline, so a stroke never darkens where it crosses
 * itself. A pen follows the drawn width of each sample with round ends and
 * joins. A marker keeps one width, ends square, and is multiplied onto what
 * is under it. A stroke that draws no width makes no call at all.
 */
export function drawStroke(canvas: InkCanvas, stroke: InkStroke): void {
  const runs = strokeRuns(stroke);
  let widest = 0;
  for (const run of runs) {
    for (let at = 2; at < run.length; at += INK_RUN_STRIDE) widest = Math.max(widest, run[at]!);
  }
  if (!(widest > 0)) return;

  const kind = inkKindOf(stroke);
  const marker = kind === "marker";
  const textured = TEXTURED_ALPHA[kind];
  const { transform } = stroke;
  const scoped = marker || transform !== undefined;
  if (scoped) canvas.save();
  if (marker) canvas.globalCompositeOperation = "multiply";
  if (transform !== undefined) canvas.transform(...transform);
  canvas.fillStyle = inkCssColor(
    stroke.color,
    textured === undefined ? 1 : textured * meanOpacity(stroke),
  );
  canvas.beginPath();
  for (const run of runs) {
    if (marker) traceFlat(canvas, run);
    else traceRound(canvas, run);
  }
  canvas.fill();
  if (scoped) canvas.restore();
}

/**
 * Draws a page's ink in drawing order, in page points. `only` draws just
 * those strokes and `except` leaves those out, by id: a canvas of settled ink
 * under one of the strokes being moved, for instance.
 */
export function drawInkDocument(
  canvas: InkCanvas,
  document: InkDocument,
  options?: { readonly only?: ReadonlySet<string>; readonly except?: ReadonlySet<string> },
): void {
  const only = options?.only;
  const except = options?.except;
  for (const stroke of document.strokes) {
    if (only !== undefined && !only.has(stroke.id)) continue;
    if (except?.has(stroke.id) === true) continue;
    drawStroke(canvas, stroke);
  }
}
