import { strokeFromInput } from "@t3tools/shared/baseInk/edit";
import type { InkStroke } from "@t3tools/shared/baseInk/format";
import { strokeBounds } from "@t3tools/shared/baseInk/spline";
import * as Schema from "effect/Schema";
import { describe, expect, it } from "vite-plus/test";

import { placedStrokeCopies, rectContainsPoint, strokesBounds } from "./noteInkSelection";
import {
  DEFAULT_NOTE_TOOL_SETTINGS,
  NOTE_CUSTOM_COLOR_LIMIT,
  NoteToolSettings,
  inkColorFromHex,
  inkPenFor,
  pointerPressure,
  rememberCustomColor,
} from "./noteTools";

function strokeAt(id: string, x: number, y: number): InkStroke {
  const stroke = strokeFromInput({
    id,
    created: 1,
    pen: { ink: "pen", color: [0, 0, 0, 1], width: 2, pressureSensitive: false },
    points: [
      { x, y, pressure: 0.5, time: 0 },
      { x: x + 40, y: y + 20, pressure: 0.5, time: 20 },
    ],
  });
  if (stroke === null) throw new Error("no stroke");
  return stroke;
}

describe("tool settings", () => {
  it("accepts its defaults and refuses what storage may hold instead", () => {
    const decode = Schema.decodeUnknownOption(NoteToolSettings);
    expect(decode(DEFAULT_NOTE_TOOL_SETTINGS)._tag).toBe("Some");
    expect(decode({ ...DEFAULT_NOTE_TOOL_SETTINGS, tool: "airbrush" })._tag).toBe("None");
    expect(decode({ ...DEFAULT_NOTE_TOOL_SETTINGS, pen: { color: "red", width: 2 } })._tag).toBe(
      "None",
    );
    expect(
      decode({ ...DEFAULT_NOTE_TOOL_SETTINGS, pen: { color: "#000000", width: 1e9 } })._tag,
    ).toBe("None");
  });

  it("turns a hex colour into the colour a stroke stores", () => {
    expect(inkColorFromHex("#ff8000")).toEqual([1, 128 / 255, 0, 1]);
    expect(inkColorFromHex("javascript:alert(1)")).toEqual([0, 0, 0, 1]);
  });

  it("makes the pen each ink tool draws with", () => {
    expect(inkPenFor(DEFAULT_NOTE_TOOL_SETTINGS, "pencil")).toMatchObject({
      ink: "pencil",
      width: DEFAULT_NOTE_TOOL_SETTINGS.pencil.width,
      pressureSensitive: true,
    });
    expect(inkPenFor(DEFAULT_NOTE_TOOL_SETTINGS, "marker").pressureSensitive).toBe(false);
  });

  it("remembers mixed colours newest first, without swatches or repeats, up to a limit", () => {
    let settings = DEFAULT_NOTE_TOOL_SETTINGS;
    expect(rememberCustomColor(settings, "#000000")).toBe(settings);
    for (let index = 0; index < NOTE_CUSTOM_COLOR_LIMIT + 2; index += 1) {
      settings = rememberCustomColor(settings, `#12345${index}`);
    }
    settings = rememberCustomColor(settings, "#123453");
    expect(settings.customColors).toHaveLength(NOTE_CUSTOM_COLOR_LIMIT);
    expect(settings.customColors[0]).toBe("#123453");
    expect(new Set(settings.customColors).size).toBe(NOTE_CUSTOM_COLOR_LIMIT);
  });

  it("uses a pen's pressure and the middle of the range for everything else", () => {
    expect(pointerPressure({ pointerType: "pen", pressure: 0.8 })).toBe(0.8);
    expect(pointerPressure({ pointerType: "pen", pressure: 7 })).toBe(1);
    expect(pointerPressure({ pointerType: "pen", pressure: Number.NaN })).toBe(0.5);
    expect(pointerPressure({ pointerType: "mouse", pressure: 0 })).toBe(0.5);
    expect(pointerPressure({ pointerType: "touch", pressure: 1 })).toBe(0.5);
  });
});

describe("ink selections", () => {
  const first = strokeAt("33333333-3333-4333-8333-333333333333", 100, 100);
  const second = strokeAt("44444444-4444-4444-8444-444444444444", 300, 400);
  const ink = { format: "base-ink", version: 1, strokes: [first, second] } as const;

  it("bounds only the selected strokes", () => {
    const bounds = strokesBounds(ink, new Set([first.id]));
    expect(bounds).toEqual(strokeBounds(first));
    expect(strokesBounds(ink, new Set(["missing"]))).toBeNull();
  });

  it("tests a point against a box with a margin", () => {
    const box = { x: 10, y: 10, width: 20, height: 20 };
    expect(rectContainsPoint(box, { x: 15, y: 15 })).toBe(true);
    expect(rectContainsPoint(box, { x: 33, y: 15 })).toBe(false);
    expect(rectContainsPoint(box, { x: 33, y: 15 }, 4)).toBe(true);
  });

  it("copies strokes under new identifiers, offset from the originals", () => {
    let minted = 0;
    const copies = placedStrokeCopies([first], 16, { width: 768, height: 1024 }, () => {
      minted += 1;
      return `00000000-0000-4000-8000-00000000000${minted}`;
    });
    expect(copies).toHaveLength(1);
    expect(copies[0]?.id).toBe("00000000-0000-4000-8000-000000000001");
    const from = strokeBounds(first);
    const to = strokeBounds(copies[0]!);
    expect(to.x - from.x).toBeCloseTo(16);
    expect(to.y - from.y).toBeCloseTo(16);
    expect(first.transform).toBeUndefined();
  });

  it("keeps a copy on the page it is pasted on", () => {
    const copies = placedStrokeCopies(
      [second],
      16,
      { width: 320, height: 300 },
      () => "00000000-0000-4000-8000-000000000009",
    );
    const bounds = strokeBounds(copies[0]!);
    expect(bounds.x + bounds.width).toBeLessThanOrEqual(320 + 1e-6);
    expect(bounds.y + bounds.height).toBeLessThanOrEqual(300 + 1e-6);
    expect(bounds.x).toBeGreaterThanOrEqual(0);
  });
});
