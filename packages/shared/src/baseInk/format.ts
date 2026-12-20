/**
 * The `base-ink` document: a page's handwriting in a form every client can
 * read. `docs/internals/base-surfaces.md` specifies it. A document comes from
 * another device or from an agent, so nothing here is used before it is
 * checked.
 */

export const BASE_INK_FORMAT = "base-ink";
export const BASE_INK_VERSION = 1;

/** Numbers per control point: x, y, timeOffset, width, height, opacity, force, azimuth, altitude. */
export const INK_POINT_STRIDE = 9;

/** The `PKInkingTool.InkType` names this build draws. */
const INK_KINDS = [
  "pen",
  "pencil",
  "marker",
  "monoline",
  "fountainPen",
  "watercolor",
  "crayon",
] as const;
export type InkKind = (typeof INK_KINDS)[number];

/** sRGB red, green, blue, alpha, each 0 to 1. */
export type InkColor = readonly [red: number, green: number, blue: number, alpha: number];

/** `x' = a·x + c·y + tx`, `y' = b·x + d·y + ty`: the order of `CGAffineTransform` and of a canvas. */
export type InkTransform = readonly [
  a: number,
  b: number,
  c: number,
  d: number,
  tx: number,
  ty: number,
];

/** A visible part of a stroke, in control-point units. */
export type InkRange = readonly [from: number, to: number];

export interface InkStroke {
  /** Lowercase UUID, stable while the stroke exists. */
  readonly id: string;
  /** An ink name. One this build does not know is kept and drawn as a pen. */
  readonly ink: string;
  readonly color: InkColor;
  /** Milliseconds since 1970. */
  readonly created: number;
  /** Control points of a uniform cubic B-spline, `INK_POINT_STRIDE` numbers each. */
  readonly points: ReadonlyArray<number>;
  /** Applied to the drawn stroke, its width included. Absent is identity. */
  readonly transform?: InkTransform;
  /** `PKStroke.randomSeed`. */
  readonly seed?: number;
  /** What is left after erasing. Absent is the whole path; empty is nothing. */
  readonly ranges?: ReadonlyArray<InkRange>;
}

export interface InkDocument {
  readonly format: typeof BASE_INK_FORMAT;
  readonly version: typeof BASE_INK_VERSION;
  /** In drawing order, bottom first. */
  readonly strokes: ReadonlyArray<InkStroke>;
}

export const EMPTY_INK_DOCUMENT: InkDocument = {
  format: BASE_INK_FORMAT,
  version: BASE_INK_VERSION,
  strokes: [],
};

/** What a document may hold. One past any of these is refused, read or written. */
export const INK_LIMITS = {
  /** The size of a note blob. */
  maximumBytes: 24 * 1024 * 1024,
  maximumStrokes: 100_000,
  maximumPointsPerStroke: 60_000,
  maximumTotalPoints: 1_000_000,
  maximumRangesPerStroke: 4096,
  /** Largest magnitude of a coordinate or of any other number of a point or transform. */
  maximumMagnitude: 1e9,
  maximumInkNameLength: 64,
} as const;

/** The only error this module throws. `path` names the offending part, such as `strokes[3].points`. */
export class InkFormatError extends Error {
  override readonly name = "InkFormatError";
  readonly path: string;

  constructor(message: string, path = "") {
    super(path.length === 0 ? message : `${path}: ${message}`);
    this.path = path;
  }
}

const LOWERCASE_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const MAXIMUM_SEED = 0xffff_ffff;
/** The range of a JavaScript date, in milliseconds. */
const MAXIMUM_CREATED = 8.64e15;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isBoundedNumber(value: unknown, limit: number): value is number {
  return typeof value === "number" && Number.isFinite(value) && Math.abs(value) <= limit;
}

function checkedPoints(value: unknown, path: string): ReadonlyArray<number> {
  if (!Array.isArray(value)) throw new InkFormatError("must be an array of numbers", path);
  const points: ReadonlyArray<unknown> = value;
  if (points.length === 0) throw new InkFormatError("a stroke has at least one point", path);
  if (points.length % INK_POINT_STRIDE !== 0) {
    throw new InkFormatError(`length must be a multiple of ${INK_POINT_STRIDE}`, path);
  }
  if (points.length / INK_POINT_STRIDE > INK_LIMITS.maximumPointsPerStroke) {
    throw new InkFormatError(`more than ${INK_LIMITS.maximumPointsPerStroke} points`, path);
  }
  for (let index = 0; index < points.length; index += 1) {
    if (!isBoundedNumber(points[index], INK_LIMITS.maximumMagnitude)) {
      throw new InkFormatError("is not a number a page can hold", `${path}[${index}]`);
    }
  }
  // Every element was just checked to be a number.
  return value;
}

function checkedColor(value: unknown, path: string): InkColor {
  if (!Array.isArray(value) || value.length !== 4) {
    throw new InkFormatError("must be [red, green, blue, alpha]", path);
  }
  const [red, green, blue, alpha]: ReadonlyArray<unknown> = value;
  for (const component of [red, green, blue, alpha]) {
    if (!isBoundedNumber(component, 1) || component < 0) {
      throw new InkFormatError("each component must be between 0 and 1", path);
    }
  }
  return [red as number, green as number, blue as number, alpha as number];
}

function checkedTransform(value: unknown, path: string): InkTransform {
  if (!Array.isArray(value) || value.length !== 6) {
    throw new InkFormatError("must be [a, b, c, d, tx, ty]", path);
  }
  const numbers: Array<number> = [];
  for (const entry of value as ReadonlyArray<unknown>) {
    if (!isBoundedNumber(entry, INK_LIMITS.maximumMagnitude)) {
      throw new InkFormatError("each entry must be a number a page can hold", path);
    }
    numbers.push(entry);
  }
  const [a = 1, b = 0, c = 0, d = 1, tx = 0, ty = 0] = numbers;
  return [a, b, c, d, tx, ty];
}

function checkedRanges(value: unknown, pointCount: number, path: string): ReadonlyArray<InkRange> {
  if (!Array.isArray(value)) throw new InkFormatError("must be an array of [from, to]", path);
  if (value.length > INK_LIMITS.maximumRangesPerStroke) {
    throw new InkFormatError(`more than ${INK_LIMITS.maximumRangesPerStroke} ranges`, path);
  }
  const last = pointCount - 1;
  const ranges: Array<InkRange> = [];
  let previousEnd = 0;
  for (const [index, entry] of (value as ReadonlyArray<unknown>).entries()) {
    const at = `${path}[${index}]`;
    if (!Array.isArray(entry) || entry.length !== 2) {
      throw new InkFormatError("must be [from, to]", at);
    }
    const [from, to]: ReadonlyArray<unknown> = entry;
    if (!isBoundedNumber(from, last) || !isBoundedNumber(to, last) || from < 0 || to < from) {
      throw new InkFormatError(`must satisfy 0 <= from <= to <= ${last}`, at);
    }
    if (from < previousEnd) throw new InkFormatError("ranges must be in order and apart", at);
    previousEnd = to;
    ranges.push([from, to]);
  }
  return ranges;
}

/** The stroke with only the fields this format defines, each one checked. */
function checkedStroke(value: unknown, path: string): InkStroke {
  if (!isRecord(value)) throw new InkFormatError("must be an object", path);
  const { id, ink, created, seed } = value;
  if (typeof id !== "string" || !LOWERCASE_UUID.test(id)) {
    throw new InkFormatError("must be a lowercase UUID", `${path}.id`);
  }
  if (typeof ink !== "string" || ink.length === 0 || ink.length > INK_LIMITS.maximumInkNameLength) {
    throw new InkFormatError("must be an ink name", `${path}.ink`);
  }
  if (!isBoundedNumber(created, MAXIMUM_CREATED)) {
    throw new InkFormatError("must be milliseconds since 1970", `${path}.created`);
  }
  const color = checkedColor(value.color, `${path}.color`);
  const points = checkedPoints(value.points, `${path}.points`);
  const stroke: {
    -readonly [Key in keyof InkStroke]: InkStroke[Key];
  } = { id, ink, color, created, points };
  if (value.transform !== undefined) {
    stroke.transform = checkedTransform(value.transform, `${path}.transform`);
  }
  if (seed !== undefined) {
    if (typeof seed !== "number" || !Number.isInteger(seed) || seed < 0 || seed > MAXIMUM_SEED) {
      throw new InkFormatError("must be an unsigned 32-bit integer", `${path}.seed`);
    }
    stroke.seed = seed;
  }
  if (value.ranges !== undefined) {
    stroke.ranges = checkedRanges(value.ranges, points.length / INK_POINT_STRIDE, `${path}.ranges`);
  }
  return stroke;
}

function checkedDocument(value: unknown): InkDocument {
  if (!isRecord(value)) throw new InkFormatError("an ink document is a JSON object");
  if (value.format !== BASE_INK_FORMAT) {
    throw new InkFormatError(`must be "${BASE_INK_FORMAT}"`, "format");
  }
  if (value.version !== BASE_INK_VERSION) {
    throw new InkFormatError(`this build reads version ${BASE_INK_VERSION} only`, "version");
  }
  const { strokes } = value;
  if (!Array.isArray(strokes)) throw new InkFormatError("must be an array", "strokes");
  if (strokes.length > INK_LIMITS.maximumStrokes) {
    throw new InkFormatError(`more than ${INK_LIMITS.maximumStrokes} strokes`, "strokes");
  }
  const checked: Array<InkStroke> = [];
  let totalPoints = 0;
  for (const [index, entry] of (strokes as ReadonlyArray<unknown>).entries()) {
    const stroke = checkedStroke(entry, `strokes[${index}]`);
    totalPoints += stroke.points.length / INK_POINT_STRIDE;
    if (totalPoints > INK_LIMITS.maximumTotalPoints) {
      throw new InkFormatError(`more than ${INK_LIMITS.maximumTotalPoints} points`, "strokes");
    }
    checked.push(stroke);
  }
  return { format: BASE_INK_FORMAT, version: BASE_INK_VERSION, strokes: checked };
}

/** Whether `text` is longer than `limit` bytes as UTF-8. */
function exceedsUtf8Bytes(text: string, limit: number): boolean {
  if (text.length > limit) return true;
  // A UTF-16 code unit is at most three bytes of UTF-8.
  if (text.length * 3 <= limit) return false;
  let bytes = text.length;
  for (let index = 0; index < text.length; index += 1) {
    const unit = text.charCodeAt(index);
    if (unit >= 0x800) bytes += 2;
    else if (unit >= 0x80) bytes += 1;
  }
  return bytes > limit;
}

/**
 * Reads a document from a blob or its text. Every field is checked against
 * the format and `INK_LIMITS`; keys the format does not define are ignored.
 * Throws `InkFormatError` and nothing else.
 */
export function parseInkDocument(source: string | Uint8Array): InkDocument {
  let text: string;
  if (typeof source === "string") {
    if (exceedsUtf8Bytes(source, INK_LIMITS.maximumBytes)) {
      throw new InkFormatError(`larger than ${INK_LIMITS.maximumBytes} bytes`);
    }
    text = source;
  } else {
    if (source.byteLength > INK_LIMITS.maximumBytes) {
      throw new InkFormatError(`larger than ${INK_LIMITS.maximumBytes} bytes`);
    }
    try {
      text = new TextDecoder("utf-8", { fatal: true }).decode(source);
    } catch {
      throw new InkFormatError("not UTF-8");
    }
  }
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    throw new InkFormatError("not JSON");
  }
  return checkedDocument(value);
}

/** Below this, scaling and rounding a double gives the same number when repeated. */
const FAST_ROUNDING_LIMIT = 1e9;

function rounded(value: number, digits: 2 | 4): number {
  if (Math.abs(value) < FAST_ROUNDING_LIMIT) {
    const scale = digits === 2 ? 100 : 10_000;
    return Math.round(value * scale) / scale;
  }
  return Number(value.toFixed(digits));
}

/** `String` writes negative zero as `0`, so a rounded value never differs by its sign alone. */
function written(value: number, digits: 2 | 4): string {
  return String(rounded(value, digits));
}

function writtenStroke(stroke: InkStroke): string {
  const points: Array<string> = [];
  for (const [index, value] of stroke.points.entries()) {
    points.push(written(value, index % INK_POINT_STRIDE < 2 ? 2 : 4));
  }
  const fields = [
    `"id":${JSON.stringify(stroke.id)}`,
    `"ink":${JSON.stringify(stroke.ink)}`,
    `"color":[${stroke.color.map((component) => written(component, 4)).join(",")}]`,
    `"created":${written(stroke.created, 4)}`,
    `"points":[${points.join(",")}]`,
  ];
  if (stroke.transform !== undefined) {
    const entries = stroke.transform.map((entry, index) => written(entry, index < 4 ? 4 : 2));
    fields.push(`"transform":[${entries.join(",")}]`);
  }
  if (stroke.seed !== undefined) fields.push(`"seed":${String(stroke.seed)}`);
  if (stroke.ranges !== undefined) {
    const ranges = stroke.ranges.map(([from, to]) => `[${written(from, 4)},${written(to, 4)}]`);
    fields.push(`"ranges":[${ranges.join(",")}]`);
  }
  return `{${fields.join(",")}}`;
}

/**
 * The document as the JSON every client stores: keys in a fixed order,
 * coordinates to two decimals and other numbers to four, absent optionals left
 * out. Writing what `parseInkDocument` read of this output gives the same
 * text. Throws `InkFormatError` for a document `parseInkDocument` would
 * refuse, so nothing unreadable is ever stored.
 */
export function serializeInkDocument(document: InkDocument): string {
  const checked = checkedDocument(document);
  const strokes = checked.strokes.map(writtenStroke).join(",");
  const text = `{"format":"${BASE_INK_FORMAT}","version":${BASE_INK_VERSION},"strokes":[${strokes}]}`;
  if (exceedsUtf8Bytes(text, INK_LIMITS.maximumBytes)) {
    throw new InkFormatError(`larger than ${INK_LIMITS.maximumBytes} bytes`);
  }
  return text;
}

/** The ink a stroke is drawn as: its own when this build knows it, a pen otherwise. */
export function inkKindOf(stroke: Pick<InkStroke, "ink">): InkKind {
  return INK_KINDS.find((kind) => kind === stroke.ink) ?? "pen";
}

/** Number of control points; a trailing partial point is not one. */
export function strokePointCount(stroke: Pick<InkStroke, "points">): number {
  return Math.floor(stroke.points.length / INK_POINT_STRIDE);
}
