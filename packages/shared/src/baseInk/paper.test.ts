import { describe, expect, it } from "vite-plus/test";

import {
  NOTE_PAPER_FILLS,
  NOTE_PAPER_LINE_COLOR,
  drawPaper,
  notePaperFill,
  notePaperMetrics,
} from "./paper.ts";
import type { InkCanvas } from "./render.ts";

type Call = readonly [name: string, ...values: ReadonlyArray<unknown>];

/** A canvas that only remembers the calls and settings paper is drawn with. */
function recordingCanvas(): { readonly canvas: InkCanvas; readonly calls: Array<Call> } {
  const calls: Array<Call> = [];
  const record =
    (name: string) =>
    (...values: ReadonlyArray<unknown>): void => {
      calls.push([name, ...values]);
    };
  const canvas: InkCanvas = {
    set fillStyle(value: string | object) {
      calls.push(["fillStyle", value]);
    },
    set strokeStyle(value: string | object) {
      calls.push(["strokeStyle", value]);
    },
    set lineWidth(value: number) {
      calls.push(["lineWidth", value]);
    },
    set globalCompositeOperation(value: string) {
      calls.push(["globalCompositeOperation", value]);
    },
    save: record("save"),
    restore: record("restore"),
    transform: record("transform"),
    beginPath: record("beginPath"),
    moveTo: record("moveTo"),
    lineTo: record("lineTo"),
    arc: record("arc"),
    closePath: record("closePath"),
    fill: record("fill"),
    stroke: record("stroke"),
    fillRect: record("fillRect"),
  };
  return { canvas, calls };
}

function paper(page: Partial<Parameters<typeof drawPaper>[1]>): ReadonlyArray<Call> {
  const { canvas, calls } = recordingCanvas();
  drawPaper(canvas, {
    paper: "ruled",
    paperColor: "white",
    width: 768,
    height: 1024,
    lineSpacing: 0,
    ...page,
  });
  return calls;
}

const named = (calls: ReadonlyArray<Call>, name: string): ReadonlyArray<Call> =>
  calls.filter((call) => call[0] === name);

describe("drawPaper", () => {
  it("fills the page with the colour the Swift editor uses", () => {
    expect(NOTE_PAPER_FILLS).toEqual({
      white: "#ffffff",
      cream: "#fff6df",
      yellow: "#fff0b8",
      pink: "#ffe3e8",
      blue: "#dbecff",
      green: "#dff3df",
      gray: "#e8eaed",
    });
    const calls = paper({ paper: "blank", paperColor: "cream" });
    expect(calls).toEqual([
      ["save"],
      ["fillStyle", "#fff6df"],
      ["fillRect", 0, 0, 768, 1024],
      ["restore"],
    ]);
  });

  it("shows a colour it does not know as white", () => {
    expect(notePaperFill("teal")).toBe("#ffffff");
    expect(notePaperFill("toString")).toBe("#ffffff");
    expect(notePaperFill("gray")).toBe("#e8eaed");
    expect(named(paper({ paper: "blank", paperColor: "teal" }), "fillStyle")).toEqual([
      ["fillStyle", "#ffffff"],
    ]);
  });

  it("rules a page every 32 points below a 96 point heading band", () => {
    const calls = paper({ paper: "ruled" });
    const rules = named(calls, "moveTo");
    expect(rules).toHaveLength(29);
    expect(rules.slice(0, 3)).toEqual([
      ["moveTo", 0, 96],
      ["moveTo", 0, 128],
      ["moveTo", 0, 160],
    ]);
    expect(rules.at(-1)).toEqual(["moveTo", 0, 992]);
    expect(named(calls, "lineTo")[0]).toEqual(["lineTo", 768, 96]);
    expect(named(calls, "strokeStyle")).toEqual([["strokeStyle", NOTE_PAPER_LINE_COLOR]]);
    expect(named(calls, "lineWidth")).toEqual([["lineWidth", 1]]);
    expect(named(calls, "stroke")).toHaveLength(1);
    expect(calls.at(-1)).toEqual(["restore"]);
  });

  it("rules a page with a spacing of its own from the top edge", () => {
    const rules = named(paper({ paper: "ruled", lineSpacing: 20, height: 100 }), "moveTo");
    expect(rules).toEqual([
      ["moveTo", 0, 20],
      ["moveTo", 0, 40],
      ["moveTo", 0, 60],
      ["moveTo", 0, 80],
    ]);
    // A spacing too small to be meant is not the page's own.
    expect(named(paper({ paper: "ruled", lineSpacing: 1, height: 200 }), "moveTo")).toEqual([
      ["moveTo", 0, 96],
      ["moveTo", 0, 128],
      ["moveTo", 0, 160],
      ["moveTo", 0, 192],
    ]);
  });

  it("draws a grid one step in from the top and the left", () => {
    const calls = paper({ paper: "grid", width: 100, height: 70 });
    expect(named(calls, "moveTo")).toEqual([
      ["moveTo", 0, 32],
      ["moveTo", 0, 64],
      ["moveTo", 32, 0],
      ["moveTo", 64, 0],
      ["moveTo", 96, 0],
    ]);
    expect(named(calls, "lineTo")).toEqual([
      ["lineTo", 100, 32],
      ["lineTo", 100, 64],
      ["lineTo", 32, 70],
      ["lineTo", 64, 70],
      ["lineTo", 96, 70],
    ]);
    expect(named(calls, "stroke")).toHaveLength(1);
  });

  it("draws dots three points wide where the grid lines would cross", () => {
    const calls = paper({ paper: "dots", width: 100, height: 70 });
    expect(named(calls, "arc")).toEqual([
      ["arc", 32, 32, 1.5, 0, 2 * Math.PI],
      ["arc", 64, 32, 1.5, 0, 2 * Math.PI],
      ["arc", 96, 32, 1.5, 0, 2 * Math.PI],
      ["arc", 32, 64, 1.5, 0, 2 * Math.PI],
      ["arc", 64, 64, 1.5, 0, 2 * Math.PI],
      ["arc", 96, 64, 1.5, 0, 2 * Math.PI],
    ]);
    expect(named(calls, "fillStyle").at(-1)).toEqual(["fillStyle", NOTE_PAPER_LINE_COLOR]);
    expect(named(calls, "fill")).toHaveLength(1);
  });

  it("bounds the lines a damaged page can ask for", () => {
    expect(named(paper({ paper: "grid", width: 1e9, height: 1e9 }), "moveTo").length).toBeLessThan(
      800,
    );
    expect(named(paper({ paper: "dots", width: 1e9, height: 1e9 }), "arc").length).toBeLessThan(
      160 * 160,
    );
    expect(paper({ width: Number.NaN })).toEqual([]);
    expect(paper({ height: Number.POSITIVE_INFINITY })).toEqual([]);
    expect(paper({ width: 0 })).toEqual([]);
    expect(notePaperMetrics({ paper: "ruled", width: 768, height: 1024, lineSpacing: 0 })).toEqual({
      first: 96,
      step: 32,
    });
    expect(
      notePaperMetrics({ paper: "dots", width: 768, height: 1024, lineSpacing: Number.NaN }),
    ).toEqual({ first: 32, step: 32 });
  });
});
