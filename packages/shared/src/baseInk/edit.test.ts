import { describe, expect, it } from "vite-plus/test";

import {
  type InkInputPoint,
  type InkPen,
  appendStroke,
  erasePath,
  recolorStrokes,
  removeStrokes,
  strokeFromInput,
  strokesInsidePolygon,
  strokesTouching,
  transformStrokes,
} from "./edit.ts";
import {
  EMPTY_INK_DOCUMENT,
  INK_POINT_STRIDE,
  type InkDocument,
  type InkStroke,
  parseInkDocument,
  serializeInkDocument,
  strokePointCount,
} from "./format.ts";
import { evaluateStroke, renderedWidth, sampleStroke } from "./spline.ts";

const IDS = [
  "8c1f0b1e-5a4d-4a8e-9d0c-2b7f3e6a1c55",
  "0d3c9a52-77aa-4c1b-8f1e-6f2f6f0f4b10",
  "5b0b6f0a-0c61-4b7c-a1d3-0e2a54c5d9e7",
] as const;

const pen: InkPen = { ink: "pen", color: [0.1, 0.2, 0.3, 1], width: 3, pressureSensitive: false };

function readings(
  places: ReadonlyArray<readonly [x: number, y: number]>,
  pressure = 0.5,
): ReadonlyArray<InkInputPoint> {
  return places.map(([x, y], index) => ({ x, y, pressure, time: 1000 + index * 8 }));
}

function drawn(
  places: ReadonlyArray<readonly [x: number, y: number]>,
  using: InkPen = pen,
  pressure = 0.5,
): InkStroke {
  const stroke = strokeFromInput({
    id: IDS[0],
    created: 1_795_000_000_000,
    pen: using,
    points: readings(places, pressure),
  });
  if (stroke === null) throw new Error("expected a stroke");
  return stroke;
}

/** Largest distance from any of `places` to the stroke's curve. */
function furthest(stroke: InkStroke, places: ReadonlyArray<readonly [number, number]>): number {
  const curve = sampleStroke(stroke, { maximumStep: 0.05 }).flat();
  let worst = 0;
  for (const [x, y] of places) {
    let nearest = Number.POSITIVE_INFINITY;
    for (const sample of curve) nearest = Math.min(nearest, Math.hypot(sample.x - x, sample.y - y));
    worst = Math.max(worst, nearest);
  }
  return worst;
}

function expectDrawnWidth(stroke: InkStroke, width: number): void {
  for (const sample of sampleStroke(stroke).flat()) {
    expect(renderedWidth(stroke.ink, sample.width)).toBeCloseTo(width, 9);
  }
}

/** Whether three control points in a row sit on the same place. */
function hasTripleAt(stroke: InkStroke, x: number, y: number): boolean {
  const count = strokePointCount(stroke);
  const sits = (index: number): boolean =>
    stroke.points[index * INK_POINT_STRIDE] === x &&
    stroke.points[index * INK_POINT_STRIDE + 1] === y;
  for (let index = 0; index + 2 < count; index += 1) {
    if (sits(index) && sits(index + 1) && sits(index + 2)) return true;
  }
  return false;
}

function along(
  from: readonly [number, number],
  to: readonly [number, number],
  step: number,
): Array<readonly [number, number]> {
  const length = Math.hypot(to[0] - from[0], to[1] - from[1]);
  const steps = Math.round(length / step);
  return Array.from({ length: steps + 1 }, (_, index) => {
    const t = index / steps;
    return [from[0] + (to[0] - from[0]) * t, from[1] + (to[1] - from[1]) * t] as const;
  });
}

describe("strokeFromInput", () => {
  it("follows a straight line with far fewer points than readings", () => {
    const places = along([10, 10], [210, 90], 0.7);
    const stroke = drawn(places);
    expect(furthest(stroke, places)).toBeLessThanOrEqual(0.25);
    expectDrawnWidth(stroke, 3);
    expect(strokePointCount(stroke)).toBeLessThan(places.length / 5);
    expect(evaluateStroke(stroke, 0).x).toBeCloseTo(10, 9);
    expect(evaluateStroke(stroke, 0).y).toBeCloseTo(10, 9);
  });

  it("follows an arc", () => {
    const places = Array.from({ length: 236 }, (_, index) => {
      const angle = (index * 0.4) / 20;
      return [100 + 20 * Math.cos(angle), 100 + 20 * Math.sin(angle)] as const;
    });
    const stroke = drawn(places);
    expect(furthest(stroke, places)).toBeLessThanOrEqual(0.25);
    expectDrawnWidth(stroke, 3);
    expect(strokePointCount(stroke)).toBeLessThan(places.length / 3);
    // A round turn is not a corner.
    for (const [x, y] of places) expect(hasTripleAt(stroke, x, y)).toBe(false);
  });

  it("follows loops as tight as small handwriting", () => {
    const places = Array.from({ length: 120 }, (_, index) => {
      const angle = index / 8;
      return [250 + 2 * Math.cos(angle) + index * 0.1, 130 + 2 * Math.sin(angle)] as const;
    });
    const stroke = drawn(places);
    expect(furthest(stroke, places)).toBeLessThanOrEqual(0.25);
    for (const [x, y] of places) expect(hasTripleAt(stroke, x, y)).toBe(false);
  });

  it("keeps a sharp corner a corner", () => {
    const places = [...along([0, 0], [60, 0], 0.5), ...along([60, 0], [60, 50], 0.5).slice(1)];
    const stroke = drawn(places);
    expect(furthest(stroke, places)).toBeLessThanOrEqual(0.25);
    expectDrawnWidth(stroke, 3);
    expect(hasTripleAt(stroke, 60, 0)).toBe(true);
    expect(furthest(stroke, [[60, 0]])).toBeLessThan(1e-6);
    // Nothing bulges past the corner on either side of it.
    for (const sample of sampleStroke(stroke).flat()) {
      expect(sample.x).toBeLessThanOrEqual(60 + 1e-6);
      expect(sample.y).toBeGreaterThanOrEqual(-0.1);
    }
  });

  it("stays on readings that a mouse rounded to whole points", () => {
    const places = Array.from({ length: 150 }, (_, index) => {
      const x = index * 1.3;
      return [Math.round(x), Math.round(100 + 30 * Math.sin(x / 20))] as const;
    });
    const stroke = drawn(places);
    expect(furthest(stroke, places)).toBeLessThanOrEqual(0.25);
  });

  it("evens out a mouse's steps when asked to, and keeps its corners", () => {
    // A straight line and then a sharp turn back, read in whole points.
    const truth = [
      ...along([10, 20], [142, 64], 1.2),
      ...along([142, 64], [160, 10], 1.2).slice(1),
    ];
    const input = {
      id: IDS[0],
      created: 0,
      pen,
      points: readings(truth.map(([x, y]) => [Math.round(x), Math.round(y)] as const)),
    };
    /** How far the curve strays from the line the hand drew, and how much it wiggles. */
    const measured = (stroke: InkStroke | null): { off: number; turning: number } => {
      const curve = stroke === null ? [] : sampleStroke(stroke, { maximumStep: 0.1 }).flat();
      let off = 0;
      let turning = 0;
      for (const [index, sample] of curve.entries()) {
        if (sample.x > 138) break;
        off = Math.max(off, Math.abs((sample.x - 10) / 3 - (sample.y - 20)) / Math.hypot(1, 1 / 3));
        const before = curve[index - 1];
        const after = curve[index + 1];
        if (before === undefined || after === undefined) continue;
        const turn =
          Math.atan2(after.y - sample.y, after.x - sample.x) -
          Math.atan2(sample.y - before.y, sample.x - before.x);
        turning += Math.abs(Math.atan2(Math.sin(turn), Math.cos(turn)));
      }
      return { off, turning };
    };
    const stepped = measured(strokeFromInput(input));
    const smoothed = strokeFromInput({ ...input, smoothing: 3 });
    const evened = measured(smoothed);
    expect(stepped.turning).toBeGreaterThan(20);
    expect(evened.turning).toBeLessThan(stepped.turning / 5);
    expect(evened.off).toBeLessThan(stepped.off);
    expect(evened.off).toBeLessThan(0.4);
    expect(smoothed !== null && hasTripleAt(smoothed, 142, 64)).toBe(true);
    expect(smoothed === null ? null : evaluateStroke(smoothed, 0)).toMatchObject({ x: 10, y: 20 });
  });

  it("passes through readings that are far apart", () => {
    const places = Array.from({ length: 12 }, (_, index) => {
      const angle = (index * 12) / 40;
      return [200 + 40 * Math.cos(angle), 200 + 40 * Math.sin(angle)] as const;
    });
    const stroke = drawn(places);
    expect(furthest(stroke, places)).toBeLessThan(0.05);
    // Between the readings the curve keeps to the circle they came from.
    for (const sample of sampleStroke(stroke).flat()) {
      expect(Math.abs(Math.hypot(sample.x - 200, sample.y - 200) - 40)).toBeLessThan(0.5);
    }
  });

  it("makes a tap a dot", () => {
    const stroke = drawn([
      [5, 5],
      [5.05, 5],
      [5, 5.05],
    ]);
    expect(strokePointCount(stroke)).toBe(1);
    expect(evaluateStroke(stroke, 0)).toMatchObject({ x: 5, y: 5 });
    expectDrawnWidth(stroke, 3);
  });

  it("writes points PencilKit can read", () => {
    const stroke = drawn(along([0, 0], [30, 40], 1));
    expect(stroke).toMatchObject({
      id: IDS[0],
      ink: "pen",
      color: [0.1, 0.2, 0.3, 1],
      created: 1_795_000_000_000,
    });
    expect(stroke.transform).toBeUndefined();
    expect(stroke.ranges).toBeUndefined();
    const count = strokePointCount(stroke);
    let earlier = -1;
    for (let index = 0; index < count; index += 1) {
      const [, , time, width, height, opacity, force, azimuth, altitude] = stroke.points.slice(
        index * INK_POINT_STRIDE,
        (index + 1) * INK_POINT_STRIDE,
      );
      expect(time).toBeGreaterThanOrEqual(Math.max(earlier, 0));
      earlier = time ?? 0;
      expect([width, height, opacity, force, azimuth, altitude]).toEqual([
        3.5,
        3.5,
        1,
        1,
        0,
        Math.PI / 2,
      ]);
    }
    expect(stroke.points[2]).toBe(0);
    expect(stroke.points.at(-7)).toBeCloseTo(0.4, 9);
    const stored = serializeInkDocument(appendStroke(EMPTY_INK_DOCUMENT, stroke));
    expect(parseInkDocument(stored).strokes).toHaveLength(1);
  });

  it("widens a pressure-sensitive pen with pressure, around its own width", () => {
    const places = along([0, 0], [80, 0], 1);
    const sensitive: InkPen = { ...pen, pressureSensitive: true };
    expectDrawnWidth(drawn(places, sensitive, 0.5), 3);
    expectDrawnWidth(drawn(places, sensitive, 1), 3 * 1.6);
    expectDrawnWidth(drawn(places, sensitive, 0), 3 * 0.4);
    expectDrawnWidth(drawn(places, pen, 1), 3);
    const marker: InkPen = { ...sensitive, ink: "marker", width: 12 };
    expectDrawnWidth(drawn(places, marker, 1), 12);
  });

  it("makes nothing of no readings or a pen with no width", () => {
    const base = { id: IDS[0], created: 0, pen };
    expect(strokeFromInput({ ...base, points: [] })).toBeNull();
    expect(
      strokeFromInput({ ...base, points: [{ x: Number.NaN, y: 0, pressure: 0.5, time: 0 }] }),
    ).toBeNull();
    expect(
      strokeFromInput({ ...base, pen: { ...pen, width: 0 }, points: readings([[1, 1]]) }),
    ).toBeNull();
  });
});

function line(id: string, y: number, rest: Partial<InkStroke> = {}): InkStroke {
  const points: Array<number> = [];
  for (let x = 0; x <= 100; x += 10) points.push(x, y, 0, 4, 4, 1, 1, 0, 1.5708);
  return { id, ink: "pen", color: [0, 0, 0, 1], created: 0, points, ...rest };
}

function deepFreeze<Value>(value: Value): Value {
  if (typeof value === "object" && value !== null && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const inner of Object.values(value)) deepFreeze(inner);
  }
  return value;
}

/** The x of every visible sample of a stroke. */
function visibleXs(stroke: InkStroke | undefined): ReadonlyArray<number> {
  return stroke === undefined
    ? []
    : sampleStroke(stroke, { maximumStep: 0.5 })
        .flat()
        .map((sample) => sample.x);
}

const top = line(IDS[0], 50);
const bottom = line(IDS[1], 200);
const page: InkDocument = deepFreeze({ ...EMPTY_INK_DOCUMENT, strokes: [top, bottom] });

describe("erasePath", () => {
  it("cuts a stroke in two where the eraser crosses it", () => {
    const before = JSON.stringify(page);
    const erased = erasePath(page, [{ x: 50, y: 50 }], 5);
    const [cut, untouched] = erased.strokes;

    expect(erased.strokes).toHaveLength(2);
    expect(untouched).toBe(bottom);
    expect(cut?.id).toBe(top.id);
    expect(cut?.points).toBe(top.points);
    // The line is 4 wide, so the eraser reaches ink 7 either side of its centre.
    expect(cut?.ranges).toHaveLength(2);
    expect(cut?.ranges?.[0]?.[0]).toBe(0);
    expect(cut?.ranges?.[0]?.[1]).toBeCloseTo(4.3, 6);
    expect(cut?.ranges?.[1]?.[0]).toBeCloseTo(5.7, 6);
    expect(cut?.ranges?.[1]?.[1]).toBe(10);
    const xs = visibleXs(cut);
    expect(xs.some((x) => x < 43)).toBe(true);
    expect(xs.some((x) => x > 57)).toBe(true);
    expect(xs.every((x) => x <= 43 + 1e-6 || x >= 57 - 1e-6)).toBe(true);

    expect(JSON.stringify(page)).toBe(before);
    expect(top.ranges).toBeUndefined();
  });

  it("narrows what an earlier pass left", () => {
    const once = erasePath(page, [{ x: 50, y: 50 }], 5);
    const twice = erasePath(
      once,
      [
        { x: 20, y: 40 },
        { x: 20, y: 60 },
      ],
      1,
    );
    expect(twice.strokes[0]?.ranges).toHaveLength(3);
    const xs = visibleXs(twice.strokes[0]);
    const kept = (x: number): boolean =>
      x <= 17 + 1e-6 || (x >= 23 - 1e-6 && x <= 43 + 1e-6) || x >= 57 - 1e-6;
    expect(xs.every(kept)).toBe(true);
    // From an end inwards there is still one piece.
    const end = erasePath(page, [{ x: 0, y: 50 }], 5);
    expect(end.strokes[0]?.ranges).toHaveLength(1);
    expect(end.strokes[0]?.ranges?.[0]?.[0]).toBeCloseTo(0.7, 6);
  });

  it("removes a stroke with nothing left", () => {
    const erased = erasePath(
      page,
      [
        { x: -5, y: 50 },
        { x: 105, y: 50 },
      ],
      1,
    );
    expect(erased.strokes).toEqual([bottom]);
    const dot: InkStroke = { ...top, points: top.points.slice(0, INK_POINT_STRIDE) };
    const dots = { ...EMPTY_INK_DOCUMENT, strokes: [dot] };
    expect(erasePath(dots, [{ x: 3, y: 52 }], 2).strokes).toEqual([]);
    expect(erasePath(dots, [{ x: 30, y: 52 }], 2)).toBe(dots);
  });

  it("gives back the same document when the eraser touches nothing", () => {
    expect(erasePath(page, [{ x: 50, y: 120 }], 5)).toBe(page);
    expect(erasePath(page, [{ x: 50, y: 58 }], 0.5)).toBe(page);
    expect(erasePath(page, [], 5)).toBe(page);
    expect(erasePath(page, [{ x: Number.NaN, y: 50 }], 5)).toBe(page);
  });

  it("erases a moved stroke where it is drawn", () => {
    const moved = {
      ...EMPTY_INK_DOCUMENT,
      strokes: [line(IDS[2], 50, { transform: [1, 0, 0, 1, 0, 100] })],
    };
    expect(erasePath(moved, [{ x: 50, y: 50 }], 5)).toBe(moved);
    expect(erasePath(moved, [{ x: 50, y: 150 }], 5).strokes[0]?.ranges).toHaveLength(2);
  });
});

describe("selecting", () => {
  it("finds the strokes an eraser or a tap touches", () => {
    expect(strokesTouching(page, { x: 50, y: 53 }, 2)).toEqual([IDS[0]]);
    expect(strokesTouching(page, { x: 50, y: 60 }, 2)).toEqual([]);
    expect(strokesTouching(page, { x: 110, y: 125 }, 80)).toEqual([IDS[0], IDS[1]]);
    const erased = erasePath(page, [{ x: 50, y: 50 }], 5);
    expect(strokesTouching(erased, { x: 50, y: 50 }, 2)).toEqual([]);
    expect(strokesTouching(erased, { x: 30, y: 50 }, 2)).toEqual([IDS[0]]);
  });

  it("lassoes the strokes that are mostly inside", () => {
    const box = (left: number, right: number) => [
      { x: left, y: 30 },
      { x: right, y: 30 },
      { x: right, y: 70 },
      { x: left, y: 70 },
    ];
    expect(strokesInsidePolygon(page, box(-10, 110))).toEqual([IDS[0]]);
    expect(strokesInsidePolygon(page, box(-10, 70))).toEqual([IDS[0]]);
    expect(strokesInsidePolygon(page, box(-10, 40))).toEqual([]);
    expect(strokesInsidePolygon(page, box(300, 400))).toEqual([]);
    expect(
      strokesInsidePolygon(page, [
        { x: -10, y: 0 },
        { x: 110, y: 0 },
        { x: 110, y: 300 },
        { x: -10, y: 300 },
      ]),
    ).toEqual([IDS[0], IDS[1]]);
    expect(strokesInsidePolygon(page, box(-10, 110).slice(0, 2))).toEqual([]);
    // What was erased does not count: only the left piece is inside.
    const erased = erasePath(
      page,
      [
        { x: 30, y: 50 },
        { x: 110, y: 50 },
      ],
      1,
    );
    expect(strokesInsidePolygon(erased, box(-10, 40))).toEqual([IDS[0]]);
  });
});

describe("changing strokes", () => {
  it("appends on top and removes by id", () => {
    const added = line(IDS[2], 300);
    const more = appendStroke(page, added);
    expect(more.strokes).toEqual([top, bottom, added]);
    expect(page.strokes).toHaveLength(2);
    expect(removeStrokes(more, [IDS[0], IDS[2]]).strokes).toEqual([bottom]);
    expect(removeStrokes(more, new Set([IDS[1]])).strokes).toEqual([top, added]);
    expect(removeStrokes(page, [IDS[2]])).toBe(page);
    expect(removeStrokes(page, [])).toBe(page);
  });

  it("composes a transform with the one a stroke has", () => {
    const moved = transformStrokes(page, [IDS[0]], [1, 0, 0, 1, 10, 20]);
    expect(moved.strokes[0]?.transform).toEqual([1, 0, 0, 1, 10, 20]);
    expect(moved.strokes[1]).toBe(bottom);
    const scaled = transformStrokes(moved, [IDS[0]], [2, 0, 0, 3, 1, 1]);
    expect(scaled.strokes[0]?.transform).toEqual([2, 0, 0, 3, 21, 61]);
    // The point (0, 50) moved to (10, 70), then scaled to (21, 211).
    expect(evaluateStroke(scaled.strokes[0] ?? top, 0)).toMatchObject({ x: 21, y: 211 });
    const turned = transformStrokes(scaled, [IDS[0]], [0, 1, -1, 0, 0, 0]);
    expect(turned.strokes[0]?.transform).toEqual([0, 2, -3, 0, -61, 21]);
    expect(evaluateStroke(turned.strokes[0] ?? top, 0)).toMatchObject({ x: -211, y: 21 });

    const back = transformStrokes(moved, [IDS[0]], [1, 0, 0, 1, -10, -20]);
    expect(back.strokes[0]).toEqual(top);
    expect(back.strokes[0] !== undefined && "transform" in back.strokes[0]).toBe(false);

    expect(transformStrokes(page, [IDS[0]], [1, 0, 0, 1, Number.NaN, 0])).toBe(page);
    expect(transformStrokes(page, [IDS[0]], [1, 2, 2, 4, 0, 0])).toBe(page);
    expect(transformStrokes(page, [IDS[0]], [1, 0, 0, 1, 0, 0])).toBe(page);
    expect(transformStrokes(page, [IDS[2]], [2, 0, 0, 2, 0, 0])).toBe(page);
  });

  it("recolours the strokes named and no others", () => {
    const recolored = recolorStrokes(page, new Set([IDS[1]]), [1, 0.5, 0, 0.25]);
    expect(recolored.strokes[0]).toBe(top);
    expect(recolored.strokes[1]).toEqual({ ...bottom, color: [1, 0.5, 0, 0.25] });
    expect(recolorStrokes(page, [IDS[0]], [2, -1, Number.NaN, 0.5]).strokes[0]?.color).toEqual([
      1, 0, 0, 0.5,
    ]);
    expect(bottom.color).toEqual([0, 0, 0, 1]);
  });

  it("changes only the strokes under the eraser on a full page", () => {
    const strokes: Array<InkStroke> = [];
    for (let index = 0; index < 4000; index += 1) {
      const id = `00000000-0000-4000-8000-${index.toString(16).padStart(12, "0")}`;
      const x = (index % 80) * 9;
      const y = Math.floor(index / 80) * 20;
      strokes.push({
        id,
        ink: "pen",
        color: [0, 0, 0, 1],
        created: index,
        points: [
          ...[x, y, 0, 4, 4, 1, 1, 0, 1.5708],
          ...[x + 4, y + 12, 0, 4, 4, 1, 1, 0, 1.5708],
          ...[x + 8, y, 0, 4, 4, 1, 1, 0, 1.5708],
        ],
      });
    }
    const full: InkDocument = { ...EMPTY_INK_DOCUMENT, strokes };
    // Only the strokes under the eraser are looked at closely, so one pass
    // over a full page changes just those and keeps every other stroke as is.
    const erased = erasePath(
      full,
      [
        { x: 364, y: 406 },
        { x: 368, y: 410 },
      ],
      3,
    );
    const changed = erased.strokes.filter((stroke, index) => stroke !== strokes[index]);
    expect(erased.strokes.length).toBeLessThanOrEqual(4000);
    expect(changed.length + (4000 - erased.strokes.length)).toBeGreaterThan(0);
    expect(changed.length + (4000 - erased.strokes.length)).toBeLessThan(6);
    expect(strokesTouching(full, { x: 364, y: 406 }, 3).length).toBeLessThan(6);
  });
});
