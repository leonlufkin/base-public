import type { InkColor, InkStroke } from "@t3tools/shared/baseInk/format";
import { strokeFromInput, type InkInputPoint, type InkPen } from "@t3tools/shared/baseInk/edit";
import { snapStrokeToTextLine, type TextLineBox } from "@t3tools/shared/baseInk/textLineSnap";
import * as Schema from "effect/Schema";

import { useLocalStorage } from "../../hooks/useLocalStorage";

/**
 * The editor's tools and what each one remembers between sessions: the ink
 * tools their colour and width, the eraser its mode and size.
 */

const NOTE_INK_TOOLS = ["pen", "pencil", "marker"] as const;
export type NoteInkTool = (typeof NOTE_INK_TOOLS)[number];

export const NOTE_TOOLS = [...NOTE_INK_TOOLS, "eraser", "lasso", "pan"] as const;
export type NoteTool = (typeof NOTE_TOOLS)[number];

export function isNoteInkTool(tool: NoteTool): tool is NoteInkTool {
  return tool === "pen" || tool === "pencil" || tool === "marker";
}

const HexColor = Schema.String.check(Schema.isPattern(/^#[0-9a-f]{6}$/));

/** Colours every ink tool offers, as six-digit sRGB hex. */
export const NOTE_INK_SWATCHES = [
  "#000000",
  "#5f6368",
  "#d93025",
  "#f29900",
  "#188038",
  "#1a73e8",
  "#9334e6",
] as const;

/** Colours the highlighter offers instead: a marker multiplies onto the page, so light ones read best. */
export const NOTE_MARKER_SWATCHES = [
  "#ffe14d",
  "#9df29a",
  "#8fd3ff",
  "#ffa3c7",
  "#ffb86b",
  "#c9a7ff",
] as const;

/** Drawn widths in page points. */
export const NOTE_INK_WIDTHS: Record<NoteInkTool, ReadonlyArray<number>> = {
  pen: [1, 2, 3.5, 6],
  pencil: [1.5, 2.5, 4, 7],
  marker: [8, 14, 22, 32],
};

/** Eraser radii in page points. */
export const NOTE_ERASER_SIZES = [6, 12, 24] as const;

export const NOTE_CUSTOM_COLOR_LIMIT = 6;

const MINIMUM_WIDTH = 0.5;
const MAXIMUM_WIDTH = 64;
const BoundedWidth = Schema.Finite.check(
  Schema.isBetween({ minimum: MINIMUM_WIDTH, maximum: MAXIMUM_WIDTH }),
);

const InkToolSettings = Schema.Struct({ color: HexColor, width: BoundedWidth });

export const NoteToolSettings = Schema.Struct({
  tool: Schema.Literals(NOTE_TOOLS),
  pen: InkToolSettings,
  pencil: InkToolSettings,
  marker: InkToolSettings,
  eraser: Schema.Struct({
    /** `stroke` removes every stroke it touches; `partial` rubs out only what it passes over. */
    mode: Schema.Literals(["stroke", "partial"]),
    size: BoundedWidth,
  }),
  /** Colours the owner mixed, newest first. */
  customColors: Schema.Array(HexColor).check(Schema.isMaxLength(NOTE_CUSTOM_COLOR_LIMIT)),
});
export type NoteToolSettings = typeof NoteToolSettings.Type;

export const DEFAULT_NOTE_TOOL_SETTINGS: NoteToolSettings = {
  tool: "pen",
  pen: { color: "#000000", width: 2 },
  pencil: { color: "#5f6368", width: 2.5 },
  marker: { color: "#ffe14d", width: 14 },
  eraser: { mode: "stroke", size: 12 },
  customColors: [],
};

const NOTE_TOOL_SETTINGS_STORAGE_KEY = "t3code:base-notes:tools:v1";

/** The tool settings of this browser, kept in local storage. */
export function useNoteToolSettings() {
  return useLocalStorage(
    NOTE_TOOL_SETTINGS_STORAGE_KEY,
    DEFAULT_NOTE_TOOL_SETTINGS,
    NoteToolSettings,
  );
}

/** A six-digit hex colour as the opaque sRGB colour a stroke stores. */
export function inkColorFromHex(hex: string): InkColor {
  const numeric = Number.parseInt(hex.slice(1), 16);
  if (!/^#[0-9a-f]{6}$/i.test(hex) || Number.isNaN(numeric)) return [0, 0, 0, 1];
  return [((numeric >> 16) & 255) / 255, ((numeric >> 8) & 255) / 255, (numeric & 255) / 255, 1];
}

/** The pen an ink tool draws with at its remembered colour and width. */
export function inkPenFor(settings: NoteToolSettings, tool: NoteInkTool): InkPen {
  return {
    ink: tool,
    color: inkColorFromHex(settings[tool].color),
    width: settings[tool].width,
    pressureSensitive: tool !== "marker",
  };
}

/**
 * The straight band a highlighter stroke becomes when it was drawn along one
 * of the page's lines of printed text: over that line and as wide as it is
 * high, in the highlighter's own colour. Null when the stroke stays as drawn:
 * another tool, a page without text lines, or a stroke along none of them.
 */
export function highlighterStrokeOnTextLine(input: {
  readonly id: string;
  readonly created: number;
  readonly pen: InkPen;
  /** The readings of the finished stroke, in page points. */
  readonly points: ReadonlyArray<InkInputPoint>;
  readonly textLines: ReadonlyArray<TextLineBox>;
}): InkStroke | null {
  if (input.pen.ink !== "marker" || input.textLines.length === 0) return null;
  const snap = snapStrokeToTextLine(input.points, input.textLines);
  if (snap === null) return null;
  const began = input.points[0]?.time ?? 0;
  const ended = input.points.at(-1)?.time ?? began;
  return strokeFromInput({
    id: input.id,
    created: input.created,
    pen: { ...input.pen, width: snap.width },
    points: [
      { x: snap.x0, y: snap.y, pressure: 0.5, time: began },
      { x: snap.x1, y: snap.y, pressure: 0.5, time: ended },
    ],
  });
}

/** The settings with `color` remembered among the owner's mixed colours, newest first. */
export function rememberCustomColor(settings: NoteToolSettings, color: string): NoteToolSettings {
  const known: ReadonlyArray<string> = [...NOTE_INK_SWATCHES, ...NOTE_MARKER_SWATCHES];
  if (known.includes(color)) return settings;
  return {
    ...settings,
    customColors: [color, ...settings.customColors.filter((entry) => entry !== color)].slice(
      0,
      NOTE_CUSTOM_COLOR_LIMIT,
    ),
  };
}

/**
 * Pressure of one pointer reading. Only a pen measures it; a mouse reports
 * 0.5 while pressed and a finger an unreliable contact size, so both draw at
 * the middle of the range.
 */
export function pointerPressure(event: {
  readonly pointerType: string;
  readonly pressure: number;
}): number {
  if (event.pointerType !== "pen" || !Number.isFinite(event.pressure)) return 0.5;
  return Math.min(1, Math.max(0, event.pressure));
}
