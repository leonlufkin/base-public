import { describe, expect, it } from "vite-plus/test";

import { EMPTY_INK_DOCUMENT, INK_POINT_STRIDE, type InkStroke } from "./format.ts";
import {
  documentBounds,
  evaluateStroke,
  pathValue,
  pointWidthFor,
  renderedWidth,
  sampleStroke,
  strokeBounds,
  strokeRuns,
} from "./spline.ts";

const ID = "8c1f0b1e-5a4d-4a8e-9d0c-2b7f3e6a1c55";

function stroke(
  controls: ReadonlyArray<readonly [x: number, y: number, width?: number]>,
  rest: Partial<InkStroke> = {},
): InkStroke {
  return {
    id: ID,
    ink: "pen",
    color: [0, 0, 0, 1],
    created: 0,
    points: controls.flatMap(([x, y, width = 4]) => [x, y, 0, width, width, 1, 1, 0, 1.5708]),
    ...rest,
  };
}

const wiggle = stroke([
  [10, 10, 3],
  [40, 80, 5],
  [90, 20, 9],
  [130, 60, 4],
  [150, 150, 6],
  [200, 40, 3],
]);

describe("evaluateStroke", () => {
  it("passes through (P[i-1] + 4P[i] + P[i+1]) / 6 at whole parameters", () => {
    const count = wiggle.points.length / INK_POINT_STRIDE;
    for (let index = 1; index < count - 1; index += 1) {
      const sample = evaluateStroke(wiggle, index);
      for (const [channel, value] of [
        [0, sample.x],
        [1, sample.y],
        [3, sample.width],
      ] as const) {
        const at = index * INK_POINT_STRIDE + channel;
        const expected =
          (wiggle.points[at - INK_POINT_STRIDE]! +
            4 * wiggle.points[at]! +
            wiggle.points[at + INK_POINT_STRIDE]!) /
          6;
        expect(value).toBeCloseTo(expected, 10);
      }
    }
  });

  it("starts and ends on the end control points", () => {
    expect(evaluateStroke(wiggle, 0)).toMatchObject({ x: 10, y: 10, width: 3, parameter: 0 });
    expect(evaluateStroke(wiggle, 5)).toMatchObject({ x: 200, y: 40, width: 3, parameter: 5 });
    expect(evaluateStroke(wiggle, -3)).toMatchObject({ x: 10, y: 10, parameter: 0 });
    expect(evaluateStroke(wiggle, 99)).toMatchObject({ x: 200, y: 40, parameter: 5 });
    expect(evaluateStroke(wiggle, Number.NaN)).toMatchObject({ x: 10, y: 10, parameter: 0 });
  });

  it("matches values worked out by hand", () => {
    // Controls (0,0) (6,0) (6,6). The first interval has the Bézier points
    // (0,0) (2,0) (4,0) (5,1): its phantom control before the start is
    // (-6,0). The second has (5,1) (6,2) (6,4) (6,6).
    const corner = stroke([
      [0, 0],
      [6, 0],
      [6, 6],
    ]);
    expect(evaluateStroke(corner, 0.5)).toMatchObject({ x: 2.875, y: 0.125 });
    expect(evaluateStroke(corner, 1)).toMatchObject({ x: 5, y: 1 });
    expect(evaluateStroke(corner, 1.5)).toMatchObject({ x: 5.875, y: 3.125 });
    expect(pathValue(corner.points, 0, 0.5)).toBe(2.875);
    expect(pathValue(corner.points, 1, 1.5)).toBe(3.125);
  });

  it("is a straight line between two points and a point for one", () => {
    const line = stroke([
      [0, 0, 2],
      [10, 20, 6],
    ]);
    const quarter = evaluateStroke(line, 0.25);
    expect(quarter.x).toBeCloseTo(2.5, 12);
    expect(quarter.y).toBeCloseTo(5, 12);
    expect(quarter.width).toBeCloseTo(3, 12);
    expect(evaluateStroke(stroke([[7, 8, 5]]), 0.5)).toMatchObject({ x: 7, y: 8, width: 5 });
  });

  it("applies the transform to the position and not to the point size", () => {
    const moved = stroke(
      [
        [0, 0],
        [6, 0],
        [6, 6],
      ],
      { transform: [2, 0, 0, 3, 10, 20] },
    );
    expect(evaluateStroke(moved, 0.5)).toMatchObject({ x: 15.75, y: 20.375, width: 4 });
    const turned = stroke([[3, 4]], { transform: [0, 1, -1, 0, 0, 0] });
    expect(evaluateStroke(turned, 0)).toMatchObject({ x: -4, y: 3 });
  });
});

describe("sampleStroke", () => {
  it("keeps chords within a tenth of a point of the curve", () => {
    const [polyline = []] = sampleStroke(wiggle);
    expect(polyline.length).toBeGreaterThan(10);
    expect(polyline[0]).toMatchObject({ x: 10, y: 10 });
    expect(polyline.at(-1)).toMatchObject({ x: 200, y: 40, parameter: 5 });
    for (let index = 0; index + 1 < polyline.length; index += 1) {
      const a = polyline[index]!;
      const b = polyline[index + 1]!;
      expect(b.parameter).toBeGreaterThan(a.parameter);
      for (const fraction of [0.25, 0.5, 0.75]) {
        const on = evaluateStroke(wiggle, a.parameter + (b.parameter - a.parameter) * fraction);
        const length = Math.hypot(b.x - a.x, b.y - a.y);
        const off = Math.abs((on.x - a.x) * (b.y - a.y) - (on.y - a.y) * (b.x - a.x)) / length;
        expect(off).toBeLessThanOrEqual(0.1);
      }
    }
  });

  it("gives one polyline per visible range and nothing outside them", () => {
    const erased = {
      ...wiggle,
      ranges: [
        [0.5, 1.25],
        [3, 4.5],
      ] as const,
    };
    const polylines = sampleStroke(erased);
    expect(polylines).toHaveLength(2);
    expect(polylines[0]?.[0]?.parameter).toBe(0.5);
    expect(polylines[0]?.at(-1)?.parameter).toBe(1.25);
    expect(polylines[1]?.[0]?.parameter).toBe(3);
    expect(polylines[1]?.at(-1)?.parameter).toBe(4.5);
    const start = evaluateStroke(wiggle, 0.5);
    expect(polylines[0]?.[0]).toMatchObject({ x: start.x, y: start.y });
    expect(sampleStroke({ ...wiggle, ranges: [] })).toEqual([]);
    expect(sampleStroke({ ...wiggle, ranges: [[2, 2]] })).toHaveLength(1);
    expect(sampleStroke({ ...wiggle, ranges: [[2, 2]] })[0]).toHaveLength(1);
  });

  it("applies the transform", () => {
    const transform = [0.5, 0, 0, 0.5, 100, -50] as const;
    const plain = sampleStroke(wiggle, { maximumStep: 1 })[0] ?? [];
    const moved = sampleStroke({ ...wiggle, transform }, { maximumStep: 0.5 })[0] ?? [];
    expect(moved.length).toBe(plain.length);
    for (const [index, sample] of moved.entries()) {
      expect(sample.x).toBeCloseTo(plain[index]!.x * 0.5 + 100, 9);
      expect(sample.y).toBeCloseTo(plain[index]!.y * 0.5 - 50, 9);
      expect(sample.width).toBeCloseTo(plain[index]!.width, 9);
    }
  });

  it("keeps samples no further apart than the step asked for", () => {
    const [polyline = []] = sampleStroke(wiggle, { maximumStep: 1 });
    for (let index = 0; index + 1 < polyline.length; index += 1) {
      const a = polyline[index]!;
      const b = polyline[index + 1]!;
      expect(Math.hypot(b.x - a.x, b.y - a.y)).toBeLessThanOrEqual(1);
    }
  });

  it("bounds the work a damaged stroke can ask for", () => {
    const wild = stroke(
      Array.from({ length: 5000 }, (_, index) => [index % 2 === 0 ? -1e9 : 1e9, index] as const),
    );
    const samples = strokeRuns(wild).reduce((total, run) => total + run.length / 4, 0);
    expect(samples).toBeLessThanOrEqual(262_144 + 5000);
  });
});

describe("drawn width", () => {
  it("is what PencilKit was measured to draw", () => {
    const pen = [
      [2.5, 1],
      [3, 2],
      [4, 4],
      [6, 8],
      [8, 12],
      [16, 28],
    ] as const;
    for (const [size, width] of pen) {
      expect(renderedWidth("pen", size)).toBeCloseTo(width, 10);
      expect(pointWidthFor("pen", width)).toBeCloseTo(size, 10);
    }
    expect(renderedWidth("pen", 2)).toBe(0);
    expect(renderedWidth("pen", 1)).toBe(0);
    expect(renderedWidth("pen", Number.NaN)).toBe(0);
    // The marker's line fits its measurements at the ends of the range to
    // 0.02 pt and in the middle to 0.08 pt; the two middle sizes drew 3.69 and
    // 5.63.
    const marker = [
      [4, 1.81, 0.02],
      [8, 3.69, 0.08],
      [12, 5.63, 0.08],
      [16, 7.65, 0.02],
    ] as const;
    for (const [size, width, within] of marker) {
      expect(Math.abs(renderedWidth("marker", size) - width)).toBeLessThanOrEqual(within);
    }
    expect(renderedWidth("marker", 4)).toBeCloseTo(0.487 * 4 - 0.14, 12);
  });

  it("maps a width to a point size and back", () => {
    for (const ink of ["pen", "pencil", "marker", "monoline", "fountainPen", "an ink from later"]) {
      for (const width of [0, 0.5, 1, 2.25, 7, 40, 200]) {
        expect(renderedWidth(ink, pointWidthFor(ink, width))).toBeCloseTo(width, 10);
      }
      for (const size of [2, 2.5, 3, 10, 50]) {
        expect(pointWidthFor(ink, renderedWidth(ink, size))).toBeCloseTo(size, 10);
      }
    }
    expect(pointWidthFor("pen", -5)).toBe(2);
    expect(pointWidthFor("pen", 1e6)).toBe(102);
  });
});

describe("bounds", () => {
  it("include half the drawn width", () => {
    const line = stroke([
      [0, 0, 4],
      [10, 0, 4],
    ]);
    expect(strokeBounds(line)).toEqual({ x: -2, y: -2, width: 14, height: 4 });
    const scaled = { ...line, transform: [2, 0, 0, 2, 5, 5] as const };
    expect(strokeBounds(scaled)).toEqual({ x: 1, y: 1, width: 28, height: 8 });
    const marker = stroke(
      [
        [0, 0, 8],
        [10, 0, 8],
      ],
      { ink: "marker" },
    );
    const half = (0.487 * 8 - 0.14) / 2;
    expect(strokeBounds(marker).y).toBeCloseTo(-half, 10);
    expect(strokeBounds(marker).height).toBeCloseTo(2 * half, 10);
  });

  it("cover only what is visible", () => {
    const line = stroke(
      [
        [0, 0, 4],
        [10, 0, 4],
        [20, 0, 4],
        [30, 0, 4],
      ],
      { ranges: [[2, 3]] },
    );
    const from = evaluateStroke(line, 2).x;
    expect(strokeBounds(line).x).toBeCloseTo(from - 2, 10);
    expect(strokeBounds(line).width).toBeCloseTo(30 - from + 4, 10);
  });

  it("of a document join its visible strokes", () => {
    expect(documentBounds(EMPTY_INK_DOCUMENT)).toBeNull();
    const a = stroke([
      [0, 0, 4],
      [10, 0, 4],
    ]);
    const b = stroke([[50, 40, 3]]);
    const hidden = stroke([[500, 500, 4]], { ranges: [] });
    expect(documentBounds({ ...EMPTY_INK_DOCUMENT, strokes: [hidden] })).toBeNull();
    expect(documentBounds({ ...EMPTY_INK_DOCUMENT, strokes: [a, b, hidden] })).toEqual({
      x: -2,
      y: -2,
      width: 53,
      height: 43,
    });
  });
});
