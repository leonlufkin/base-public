import { describe, expect, it } from "vite-plus/test";

import { type TextLineBox, snapStrokeToTextLine } from "./textLineSnap.ts";

/** A line of text 12 points high whose vertical centre is at y = 106. */
const LINE: TextLineBox = { x: 100, y: 100, width: 300, height: 12 };

function path(
  from: readonly [x: number, y: number],
  to: readonly [x: number, y: number],
  steps = 20,
): ReadonlyArray<{ readonly x: number; readonly y: number }> {
  return Array.from({ length: steps + 1 }, (_, index) => ({
    x: from[0] + ((to[0] - from[0]) * index) / steps,
    y: from[1] + ((to[1] - from[1]) * index) / steps,
  }));
}

describe("snapStrokeToTextLine", () => {
  it("snaps a stroke drawn along a line to the line's centre and height", () => {
    expect(snapStrokeToTextLine(path([150, 104], [320, 109]), [LINE])).toEqual({
      x0: 150,
      x1: 320,
      y: 106,
      width: 12,
    });
  });

  it("clips the snapped stroke to the line's x range", () => {
    expect(snapStrokeToTextLine(path([60, 105], [450, 107]), [LINE])).toEqual({
      x0: 100,
      x1: 400,
      y: 106,
      width: 12,
    });
  });

  it("takes the first line the stroke's middle is in, among several", () => {
    const lines = [
      { x: 100, y: 80, width: 300, height: 12 },
      LINE,
      { x: 100, y: 120, width: 300, height: 12 },
    ];
    expect(snapStrokeToTextLine(path([120, 106], [200, 106]), lines)?.y).toBe(106);
    // A line at the same height in another column is passed over for the one under the stroke.
    const columns = [{ x: 500, y: 100, width: 200, height: 12 }, LINE];
    expect(snapStrokeToTextLine(path([120, 106], [200, 106]), columns)).toMatchObject({
      x0: 120,
      x1: 200,
    });
  });

  it("leaves a diagonal stroke and a vertical stroke as drawn", () => {
    expect(snapStrokeToTextLine(path([150, 60], [250, 152]), [LINE])).toBeNull();
    expect(snapStrokeToTextLine(path([200, 90], [201, 122]), [LINE])).toBeNull();
    // Shorter than the line is high: a dot or a tick, not a stroke along the line.
    expect(snapStrokeToTextLine(path([200, 106], [208, 106]), [LINE])).toBeNull();
  });

  it("allows a long stroke the slope of a hand, and no more", () => {
    // 200 points wide: up to 70 points of height run along the line.
    const along = snapStrokeToTextLine(
      [
        { x: 150, y: 76 },
        { x: 250, y: 106 },
        { x: 350, y: 136 },
      ],
      [LINE],
    );
    expect(along).toMatchObject({ x0: 150, x1: 350, y: 106 });
    expect(
      snapStrokeToTextLine(
        [
          { x: 150, y: 66 },
          { x: 250, y: 106 },
          { x: 350, y: 146 },
        ],
        [LINE],
      ),
    ).toBeNull();
  });

  it("picks a line just above or below the stroke only within 0.6 of its height", () => {
    // 7 points from the centre is within 0.6 × 12; 8 points is not.
    expect(snapStrokeToTextLine(path([150, 99], [300, 99]), [LINE])).toEqual({
      x0: 150,
      x1: 300,
      y: 106,
      width: 12,
    });
    expect(snapStrokeToTextLine(path([150, 98], [300, 98]), [LINE])).toBeNull();
    expect(snapStrokeToTextLine(path([150, 113], [300, 113]), [LINE])).not.toBeNull();
    expect(snapStrokeToTextLine(path([150, 114.5], [300, 114.5]), [LINE])).toBeNull();
  });

  it("leaves a stroke that lies over the line for less than half its width", () => {
    // 100 points wide, 40 of them over the line.
    expect(snapStrokeToTextLine(path([360, 106], [460, 106]), [LINE])).toBeNull();
    // Exactly half is enough.
    expect(snapStrokeToTextLine(path([350, 106], [450, 106]), [LINE])).toMatchObject({
      x0: 350,
      x1: 400,
    });
    expect(snapStrokeToTextLine(path([420, 106], [520, 106]), [LINE])).toBeNull();
  });

  it("never snaps on a page without text lines", () => {
    expect(snapStrokeToTextLine(path([150, 106], [300, 106]), [])).toBeNull();
    expect(snapStrokeToTextLine([], [LINE])).toBeNull();
  });

  it("ignores numbers that are not finite instead of throwing", () => {
    const hostile: ReadonlyArray<TextLineBox> = [
      { x: Number.NaN, y: 100, width: 300, height: 12 },
      { x: 100, y: Number.POSITIVE_INFINITY, width: 300, height: 12 },
      { x: 100, y: 100, width: Number.NEGATIVE_INFINITY, height: 12 },
      { x: 100, y: 100, width: 300, height: Number.NaN },
      { x: 100, y: 100, width: 0, height: 12 },
      { x: 100, y: 100, width: 300, height: -12 },
    ];
    const stroke = path([150, 106], [300, 106]);
    expect(snapStrokeToTextLine(stroke, hostile)).toBeNull();
    expect(snapStrokeToTextLine(stroke, [...hostile, LINE])).toMatchObject({ y: 106 });

    const broken = [
      { x: Number.NaN, y: 106 },
      { x: 150, y: Number.POSITIVE_INFINITY },
      { x: Number.NEGATIVE_INFINITY, y: Number.NaN },
    ];
    expect(snapStrokeToTextLine(broken, [LINE])).toBeNull();
    expect(snapStrokeToTextLine([...broken, ...stroke], [LINE])).toEqual({
      x0: 150,
      x1: 300,
      y: 106,
      width: 12,
    });
    expect(
      snapStrokeToTextLine(
        [
          { x: -Number.MAX_VALUE, y: 106 },
          { x: Number.MAX_VALUE, y: 106 },
        ],
        [LINE],
      ),
    ).toBeNull();
  });

  it("looks at no more than the first 600 lines", () => {
    const elsewhere: TextLineBox = { x: 100, y: 900, width: 300, height: 12 };
    const stroke = path([150, 106], [300, 106]);
    expect(
      snapStrokeToTextLine(stroke, [...Array.from({ length: 599 }, () => elsewhere), LINE]),
    ).not.toBeNull();
    expect(
      snapStrokeToTextLine(stroke, [...Array.from({ length: 600 }, () => elsewhere), LINE]),
    ).toBeNull();
  });
});
