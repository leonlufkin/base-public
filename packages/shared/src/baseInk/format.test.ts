import { describe, expect, it } from "vite-plus/test";

import {
  BASE_INK_FORMAT,
  BASE_INK_VERSION,
  EMPTY_INK_DOCUMENT,
  INK_LIMITS,
  INK_POINT_STRIDE,
  InkFormatError,
  type InkDocument,
  inkKindOf,
  parseInkDocument,
  serializeInkDocument,
  strokePointCount,
} from "./format.ts";

const ID = "8c1f0b1e-5a4d-4a8e-9d0c-2b7f3e6a1c55";
const OTHER_ID = "0d3c9a52-77aa-4c1b-8f1e-6f2f6f0f4b10";

function point(x: number, y: number, width = 4): Array<number> {
  return [x, y, 0, width, width, 1, 1, 0, 1.5708];
}

const document: InkDocument = {
  format: BASE_INK_FORMAT,
  version: BASE_INK_VERSION,
  strokes: [
    {
      id: ID,
      ink: "pen",
      color: [0, 0, 0, 1],
      created: 1_795_000_000_000,
      points: [...point(120.5, 88.25), ...point(130, 90), ...point(140.125, 95.5)],
    },
    {
      id: OTHER_ID,
      ink: "airbrush",
      color: [0.25, 0.5, 0.75, 0.5],
      created: 1_795_000_000_123.5,
      points: [...point(1, 2), ...point(3, 4), ...point(5, 6), ...point(7, 8)],
      transform: [1, 0, 0, 1, 12.5, -3],
      seed: 4_000_000_000,
      ranges: [
        [0, 1.25],
        [2, 3],
      ],
    },
  ],
};

/** The text of a document with one stroke, each named field replaced. */
function withStroke(fields: Record<string, unknown>): string {
  return JSON.stringify({
    format: BASE_INK_FORMAT,
    version: BASE_INK_VERSION,
    strokes: [
      {
        id: ID,
        ink: "pen",
        color: [0, 0, 0, 1],
        created: 1,
        points: [...point(0, 0), ...point(1, 1), ...point(2, 2)],
        ...fields,
      },
    ],
  });
}

describe("serializeInkDocument", () => {
  it("writes keys in a fixed order and leaves absent optionals out", () => {
    expect(
      serializeInkDocument({
        ...EMPTY_INK_DOCUMENT,
        strokes: [{ points: point(1, 2), created: 5, color: [1, 0, 0, 1], ink: "marker", id: ID }],
      }),
    ).toBe(
      `{"format":"base-ink","version":1,"strokes":[{"id":"${ID}","ink":"marker","color":[1,0,0,1],"created":5,"points":[1,2,0,4,4,1,1,0,1.5708]}]}`,
    );
    expect(serializeInkDocument(EMPTY_INK_DOCUMENT)).toBe(
      '{"format":"base-ink","version":1,"strokes":[]}',
    );
  });

  it("rounds coordinates to two decimals and other numbers to four", () => {
    const text = serializeInkDocument({
      ...EMPTY_INK_DOCUMENT,
      strokes: [
        {
          id: ID,
          ink: "pen",
          color: [0.123456, 1, 0, 0.99996],
          created: 10.00004,
          points: [120.456, -0.001, 0.123456, 4.00006, 3.99994, 1, 1, 0, Math.PI / 2],
          transform: [0.333333, 0, 0, 1.5, 10.006, -4.444],
          ranges: [[0, 0]],
        },
        {
          id: OTHER_ID,
          ink: "pen",
          color: [0, 0, 0, 1],
          created: 1,
          points: [...point(0, 0), ...point(9, 9), ...point(1, 1)],
          ranges: [[0.123449, 1.99996]],
        },
      ],
    });
    const [first, second] = parseInkDocument(text).strokes;
    expect(first?.points).toEqual([120.46, 0, 0.1235, 4.0001, 3.9999, 1, 1, 0, 1.5708]);
    expect(first?.color).toEqual([0.1235, 1, 0, 1]);
    expect(first?.created).toBe(10);
    expect(first?.transform).toEqual([0.3333, 0, 0, 1.5, 10.01, -4.44]);
    expect(second?.ranges).toEqual([[0.1234, 2]]);
    expect(text).not.toContain("-0");
  });

  it("is stable through a parse", () => {
    const text = serializeInkDocument(document);
    const parsed = parseInkDocument(text);
    expect(serializeInkDocument(parsed)).toBe(text);
    expect(parseInkDocument(new TextEncoder().encode(text))).toEqual(parsed);
    expect(parsed.strokes[1]?.created).toBe(1_795_000_000_123.5);
    expect(parsed.strokes[1]?.seed).toBe(4_000_000_000);
  });

  it("refuses a document that could not be read back", () => {
    expect(() =>
      serializeInkDocument({
        ...EMPTY_INK_DOCUMENT,
        strokes: [
          { id: ID, ink: "pen", color: [0, 0, 0, 1], created: 1, points: point(Number.NaN, 0) },
        ],
      }),
    ).toThrow(InkFormatError);
  });
});

describe("parseInkDocument", () => {
  it("keeps an ink name it does not know and draws it as a pen", () => {
    const parsed = parseInkDocument(serializeInkDocument(document));
    expect(parsed.strokes[1]?.ink).toBe("airbrush");
    expect(inkKindOf({ ink: "airbrush" })).toBe("pen");
    expect(inkKindOf({ ink: "marker" })).toBe("marker");
    expect(inkKindOf({ ink: "fountainPen" })).toBe("fountainPen");
  });

  it("ignores keys the format does not define", () => {
    const parsed = parseInkDocument(
      JSON.stringify({
        format: "base-ink",
        version: 1,
        writer: "a newer client",
        strokes: [
          {
            id: ID,
            ink: "pen",
            color: [0, 0, 0, 1],
            created: 1,
            points: point(1, 2),
            tilt: [1, 2, 3],
          },
        ],
      }),
    );
    expect(parsed).toEqual({
      format: "base-ink",
      version: 1,
      strokes: [{ id: ID, ink: "pen", color: [0, 0, 0, 1], created: 1, points: point(1, 2) }],
    });
  });

  it("counts whole points only", () => {
    expect(strokePointCount({ points: [...point(0, 0), ...point(1, 1)] })).toBe(2);
    expect(strokePointCount({ points: [1, 2, 3] })).toBe(0);
    expect(INK_POINT_STRIDE).toBe(9);
  });

  it.each([
    ["text that is not JSON", "{"],
    ["a JSON array", "[]"],
    ["a JSON null", "null"],
    ["another format", JSON.stringify({ format: "pk-drawing", version: 1, strokes: [] })],
    ["a later version", JSON.stringify({ format: "base-ink", version: 2, strokes: [] })],
    ["strokes that are not an array", JSON.stringify({ format: "base-ink", version: 1 })],
    [
      "a stroke that is not an object",
      JSON.stringify({ format: "base-ink", version: 1, strokes: [7] }),
    ],
    ["an id that is not a UUID", withStroke({ id: "../../etc/passwd" })],
    ["an uppercase id", withStroke({ id: ID.toUpperCase() })],
    ["an empty ink name", withStroke({ ink: "" })],
    ["an ink name that is not text", withStroke({ ink: 3 })],
    ["an ink name that is too long", withStroke({ ink: "x".repeat(65) })],
    ["a colour of three components", withStroke({ color: [0, 0, 0] })],
    ["a colour component above one", withStroke({ color: [0, 0, 1.5, 1] })],
    ["a negative colour component", withStroke({ color: [0, -0.1, 0, 1] })],
    ["a colour component that is not a number", withStroke({ color: [0, "0", 0, 1] })],
    ["a creation time that is not a number", withStroke({ created: "today" })],
    ["a missing creation time", withStroke({ created: undefined })],
    ["points that are not an array", withStroke({ points: "1,2,3" })],
    ["no points", withStroke({ points: [] })],
    ["a partial point", withStroke({ points: [...point(0, 0), 1, 2] })],
    ["a point value that is not a number", withStroke({ points: [0, 0, 0, 4, 4, 1, 1, 0, null] })],
    ["a coordinate off any page", withStroke({ points: point(1e12, 0) })],
    [
      "more points than a stroke may have",
      withStroke({
        points: Array.from<number>({
          length: (INK_LIMITS.maximumPointsPerStroke + 1) * INK_POINT_STRIDE,
        }).fill(1),
      }),
    ],
    ["a transform of five numbers", withStroke({ transform: [1, 0, 0, 1, 0] })],
    [
      "a transform with a value that is not a number",
      withStroke({ transform: [1, 0, 0, 1, 0, "0"] }),
    ],
    ["a negative seed", withStroke({ seed: -1 })],
    ["a fractional seed", withStroke({ seed: 1.5 })],
    ["a seed past 32 bits", withStroke({ seed: 2 ** 32 })],
    ["ranges that are not an array", withStroke({ ranges: [0, 1] })],
    ["a range that runs backwards", withStroke({ ranges: [[1.5, 1]] })],
    [
      "ranges out of order",
      withStroke({
        ranges: [
          [1, 2],
          [0, 0.5],
        ],
      }),
    ],
    [
      "ranges that overlap",
      withStroke({
        ranges: [
          [0, 1.5],
          [1, 2],
        ],
      }),
    ],
    ["a range past the end of the path", withStroke({ ranges: [[0, 2.5]] })],
    ["a range before the start of the path", withStroke({ ranges: [[-1, 1]] })],
    ["a range with a value that is not a number", withStroke({ ranges: [[0, "1"]] })],
  ])("refuses %s", (_, source) => {
    expect(() => parseInkDocument(source)).toThrow(InkFormatError);
  });

  it("refuses a blob that is too large or not UTF-8 before reading it", () => {
    expect(() => parseInkDocument(new Uint8Array(INK_LIMITS.maximumBytes + 1))).toThrow(
      InkFormatError,
    );
    expect(() => parseInkDocument(Uint8Array.of(0xff, 0xfe, 0x7b))).toThrow(InkFormatError);
  });

  it("names where a document is wrong", () => {
    let caught: unknown;
    try {
      parseInkDocument(withStroke({ color: [0, 0, 2, 1] }));
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(InkFormatError);
    expect(caught instanceof InkFormatError ? caught.path : "").toBe("strokes[0].color");
  });
});
