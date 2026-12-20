import { describe, expect, it } from "vite-plus/test";

import { EMPTY_INK_DOCUMENT, type InkDocument, type InkStroke } from "./format.ts";
import { drawInkDocument, drawStroke, inkCssColor, type InkCanvas } from "./render.ts";

type Call = readonly [name: string, ...values: ReadonlyArray<unknown>];

/** A canvas that draws nothing and remembers what it was asked to do, in order. */
class RecordingCanvas implements InkCanvas {
  readonly calls: Array<Call> = [];

  set fillStyle(value: string | object) {
    this.calls.push(["fillStyle", value]);
  }
  set strokeStyle(value: string | object) {
    this.calls.push(["strokeStyle", value]);
  }
  set lineWidth(value: number) {
    this.calls.push(["lineWidth", value]);
  }
  set globalCompositeOperation(value: string) {
    this.calls.push(["globalCompositeOperation", value]);
  }
  save(): void {
    this.calls.push(["save"]);
  }
  restore(): void {
    this.calls.push(["restore"]);
  }
  transform(a: number, b: number, c: number, d: number, e: number, f: number): void {
    this.calls.push(["transform", a, b, c, d, e, f]);
  }
  beginPath(): void {
    this.calls.push(["beginPath"]);
  }
  moveTo(x: number, y: number): void {
    this.calls.push(["moveTo", x, y]);
  }
  lineTo(x: number, y: number): void {
    this.calls.push(["lineTo", x, y]);
  }
  arc(x: number, y: number, radius: number, startAngle: number, endAngle: number): void {
    this.calls.push(["arc", x, y, radius, startAngle, endAngle]);
  }
  closePath(): void {
    this.calls.push(["closePath"]);
  }
  fill(): void {
    this.calls.push(["fill"]);
  }
  stroke(): void {
    this.calls.push(["stroke"]);
  }
  fillRect(x: number, y: number, width: number, height: number): void {
    this.calls.push(["fillRect", x, y, width, height]);
  }

  named(name: string): ReadonlyArray<Call> {
    return this.calls.filter((call) => call[0] === name);
  }
  names(): ReadonlyArray<string> {
    return this.calls.map((call) => call[0]);
  }
}

const IDS = [
  "8c1f0b1e-5a4d-4a8e-9d0c-2b7f3e6a1c55",
  "0d3c9a52-77aa-4c1b-8f1e-6f2f6f0f4b10",
  "5b0b6f0a-0c61-4b7c-a1d3-0e2a54c5d9e7",
] as const;

function stroke(
  controls: ReadonlyArray<readonly [x: number, y: number, width?: number]>,
  rest: Partial<InkStroke> = {},
): InkStroke {
  return {
    id: IDS[0],
    ink: "pen",
    color: [0, 0, 0, 1],
    created: 0,
    points: controls.flatMap(([x, y, width = 4]) => [x, y, 0, width, width, 1, 1, 0, 1.5708]),
    ...rest,
  };
}

describe("drawStroke", () => {
  it("takes a browser's 2D context as it stands", () => {
    // The check is the compiler's: this file does not build unless a real
    // context has every member `InkCanvas` asks for.
    const asInkCanvas = (context: CanvasRenderingContext2D): InkCanvas => context;
    const canvas = new RecordingCanvas();
    expect(asInkCanvas).toBeTypeOf("function");
    drawStroke(canvas, stroke([[1, 1]]));
    expect(canvas.named("fill")).toHaveLength(1);
  });

  it("fills a marker once, multiplied onto the page, even where it crosses itself", () => {
    const canvas = new RecordingCanvas();
    const loop = stroke(
      [
        [0, 0, 16],
        [80, 80, 16],
        [80, 0, 16],
        [0, 80, 16],
      ],
      { ink: "marker", color: [1, 1, 0, 0.5] },
    );
    drawStroke(canvas, loop);

    expect(canvas.named("fill")).toHaveLength(1);
    expect(canvas.named("beginPath")).toHaveLength(1);
    expect(canvas.named("globalCompositeOperation")).toEqual([
      ["globalCompositeOperation", "multiply"],
    ]);
    expect(canvas.named("fillStyle")).toEqual([["fillStyle", "rgba(255, 255, 0, 0.5)"]]);
    const names = canvas.names();
    expect(names[0]).toBe("save");
    expect(names.at(-1)).toBe("restore");
    expect(names.indexOf("globalCompositeOperation")).toBeLessThan(names.indexOf("fill"));

    // One width along the whole stroke. Its turns are rounded on the outside
    // only, a slice of a circle each, and nothing round sits on either end.
    const half = (0.487 * 16 - 0.14) / 2;
    const arcs = canvas.named("arc");
    expect(arcs.length).toBeGreaterThan(4);
    for (const [, x, y, radius, from, to] of arcs) {
      expect(radius).toBeCloseTo(half, 10);
      expect(Number(to) - Number(from)).toBeLessThan(Math.PI / 2);
      expect([x, y]).not.toEqual([0, 0]);
      expect([x, y]).not.toEqual([0, 80]);
    }
  });

  it("ends a marker square: a straight one covers exactly its length", () => {
    const canvas = new RecordingCanvas();
    drawStroke(
      canvas,
      stroke(
        [
          [10, 20, 16],
          [40, 20, 16],
          [90, 20, 16],
        ],
        { ink: "marker" },
      ),
    );
    const half = (0.487 * 16 - 0.14) / 2;
    expect(canvas.named("arc")).toHaveLength(0);
    const corners = [...canvas.named("moveTo"), ...canvas.named("lineTo")];
    const xs = corners.map((call) => Number(call[1]));
    const ys = corners.map((call) => Number(call[2]));
    expect(Math.min(...xs)).toBeCloseTo(10, 9);
    expect(Math.max(...xs)).toBeCloseTo(90, 9);
    expect(Math.min(...ys)).toBeCloseTo(20 - half, 9);
    expect(Math.max(...ys)).toBeCloseTo(20 + half, 9);
  });

  it("draws nothing at all for a stroke with no width", () => {
    const canvas = new RecordingCanvas();
    drawStroke(
      canvas,
      stroke([
        [0, 0, 2],
        [50, 10, 1],
        [90, 40, 2],
      ]),
    );
    drawStroke(canvas, stroke([[5, 5, 0]], { ink: "marker" }));
    drawStroke(canvas, stroke([[5, 5, 9]], { ranges: [] }));
    expect(canvas.calls).toEqual([]);
  });

  it("draws a single point as a dot of the drawn width", () => {
    const canvas = new RecordingCanvas();
    drawStroke(canvas, stroke([[30, 40, 5]], { color: [1, 0, 0, 1] }));
    expect(canvas.calls).toEqual([
      ["fillStyle", "rgba(255, 0, 0, 1)"],
      ["beginPath"],
      ["moveTo", 33, 40],
      ["arc", 30, 40, 3, 0, 2 * Math.PI],
      ["closePath"],
      ["fill"],
    ]);
  });

  it("fills a pen once, following the width of each sample with round ends", () => {
    const canvas = new RecordingCanvas();
    drawStroke(
      canvas,
      stroke([
        [0, 0, 3],
        [40, 30, 6],
        [80, 0, 4],
        [80, 60, 8],
      ]),
    );
    expect(canvas.named("fill")).toHaveLength(1);
    expect(canvas.named("save")).toHaveLength(0);
    expect(canvas.named("globalCompositeOperation")).toHaveLength(0);
    expect(canvas.named("lineTo")).toHaveLength(0);
    const arcs = canvas.named("arc");
    expect(arcs.length).toBeGreaterThan(8);
    // Half of 2 × (size − 2) for sizes from 3 to 8.
    for (const [, , , radius] of arcs) {
      expect(radius).toBeGreaterThanOrEqual(1 - 1e-9);
      expect(radius).toBeLessThanOrEqual(6 + 1e-9);
    }
    expect(arcs[0]?.slice(1, 4)).toEqual([0, 0, 1]);
    expect(arcs.at(-1)?.slice(1, 4)).toEqual([80, 60, 6]);
    // Every piece of the outline is traced the same way round, so one
    // non-zero fill is their union.
    for (const [, , , , from, to] of arcs) expect(Number(to)).toBeGreaterThan(Number(from));
  });

  it("draws through the stroke's transform and puts the canvas back", () => {
    const canvas = new RecordingCanvas();
    drawStroke(
      canvas,
      stroke(
        [
          [0, 0],
          [10, 0],
        ],
        { transform: [2, 0, 0, 2, 30, 40] },
      ),
    );
    expect(canvas.names().slice(0, 2)).toEqual(["save", "transform"]);
    expect(canvas.named("transform")).toEqual([["transform", 2, 0, 0, 2, 30, 40]]);
    expect(canvas.names().slice(-2)).toEqual(["fill", "restore"]);
  });

  it("draws textured inks lighter, by the opacity of their points", () => {
    const canvas = new RecordingCanvas();
    const points = [0, 0, 0, 4, 4, 0.5, 1, 0, 1.5708, 10, 0, 0, 4, 4, 0.5, 1, 0, 1.5708];
    drawStroke(canvas, stroke([], { ink: "pencil", points, color: [0, 0, 1, 0.8] }));
    drawStroke(canvas, stroke([], { ink: "pen", points, color: [0, 0, 1, 0.8] }));
    expect(canvas.named("fillStyle")).toEqual([
      ["fillStyle", inkCssColor([0, 0, 1, 0.8], 0.75 * 0.5)],
      ["fillStyle", "rgba(0, 0, 255, 0.8)"],
    ]);
    expect(inkCssColor([0, 0, 1, 0.8], 0.75 * 0.5)).toBe("rgba(0, 0, 255, 0.3)");
  });
});

describe("drawInkDocument", () => {
  const colors = ["rgba(255, 0, 0, 1)", "rgba(0, 255, 0, 1)", "rgba(0, 0, 255, 1)"] as const;
  const document: InkDocument = {
    ...EMPTY_INK_DOCUMENT,
    strokes: [
      stroke([[10, 10]], { id: IDS[0], color: [1, 0, 0, 1] }),
      stroke([[20, 20]], { id: IDS[1], color: [0, 1, 0, 1] }),
      stroke([[30, 30]], { id: IDS[2], color: [0, 0, 1, 1] }),
    ],
  };
  const drawn = (options?: Parameters<typeof drawInkDocument>[2]): ReadonlyArray<unknown> => {
    const canvas = new RecordingCanvas();
    drawInkDocument(canvas, document, options);
    return canvas.named("fillStyle").map((call) => call[1]);
  };

  it("draws every stroke, bottom first", () => {
    expect(drawn()).toEqual(colors);
  });

  it("draws only the strokes named", () => {
    expect(drawn({ only: new Set([IDS[2], IDS[0]]) })).toEqual([colors[0], colors[2]]);
    expect(drawn({ only: new Set() })).toEqual([]);
  });

  it("leaves out the strokes excepted", () => {
    expect(drawn({ except: new Set([IDS[1]]) })).toEqual([colors[0], colors[2]]);
    expect(drawn({ only: new Set([IDS[0], IDS[1]]), except: new Set([IDS[0]]) })).toEqual([
      colors[1],
    ]);
  });
});
