import type { NotePaperColor, NotePaperStyle } from "@t3tools/contracts";

import type { InkCanvas } from "./render.ts";

/**
 * The paper behind a page's ink, the same as `NotePaper` in the Swift editor
 * draws it, so a page looks alike in every client and in its stored image.
 * Pages are always light, whatever the appearance of the screen.
 */
export const NOTE_PAPER_FILLS: Readonly<Record<NotePaperColor, string>> = {
  white: "#ffffff",
  cream: "#fff6df",
  yellow: "#fff0b8",
  pink: "#ffe3e8",
  blue: "#dbecff",
  green: "#dff3df",
  gray: "#e8eaed",
};

/** Colour of rules, grid lines and dots. */
export const NOTE_PAPER_LINE_COLOR = "#b8cce6";

const LINE_SPACING = 32;
/** Ruled paper leaves a heading band above its first line. */
const FIRST_RULE_OFFSET = 96;
/** A page's own spacing below this is ignored: a damaged note cannot ask for millions of lines. */
const MINIMUM_LINE_SPACING = 4;
const DOT_RADIUS = 1.5;

/** The fill for a paper colour name; a name this build does not know is white. */
export function notePaperFill(paperColor: string): string {
  return Object.hasOwn(NOTE_PAPER_FILLS, paperColor)
    ? NOTE_PAPER_FILLS[paperColor as NotePaperColor]
    : NOTE_PAPER_FILLS.white;
}

/**
 * Offset of the first line and the distance between lines. `lineSpacing` 0 is
 * the style's own spacing; another value puts the lines at its multiples from
 * the top edge, the way an imported page was ruled. Grid and dots start one
 * step in; so does ruled paper with a spacing of its own, while at the default
 * spacing it keeps its heading band.
 */
export function notePaperMetrics(page: {
  readonly paper: NotePaperStyle;
  readonly width: number;
  readonly height: number;
  readonly lineSpacing: number;
}): { readonly first: number; readonly step: number } {
  const own = Number.isFinite(page.lineSpacing) && page.lineSpacing >= MINIMUM_LINE_SPACING;
  // No real page comes near these counts; they bound the work a damaged one
  // can ask for.
  const fewest = Math.max(page.width, page.height) / (page.paper === "dots" ? 160 : 400);
  const least = Number.isFinite(fewest) ? fewest : 0;
  const step = Math.max(own ? page.lineSpacing : LINE_SPACING, least);
  const first = page.paper === "ruled" && !own ? Math.max(FIRST_RULE_OFFSET, least) : step;
  return { first, step };
}

/**
 * Fills the page with its paper and draws its lines, from the origin in page
 * points: scale the canvas to the page first. Leaves the canvas state as it
 * found it. A page whose size is not a positive number draws nothing.
 */
export function drawPaper(
  canvas: InkCanvas,
  page: {
    readonly paper: NotePaperStyle;
    readonly paperColor: string;
    readonly width: number;
    readonly height: number;
    readonly lineSpacing: number;
  },
): void {
  const { paper, width, height } = page;
  if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) return;
  canvas.save();
  canvas.fillStyle = notePaperFill(page.paperColor);
  canvas.fillRect(0, 0, width, height);
  const { first, step } = notePaperMetrics(page);
  if (paper === "ruled" || paper === "grid") {
    canvas.strokeStyle = NOTE_PAPER_LINE_COLOR;
    canvas.lineWidth = 1;
    canvas.beginPath();
    for (let y = first; y < height; y += step) {
      canvas.moveTo(0, y);
      canvas.lineTo(width, y);
    }
    if (paper === "grid") {
      for (let x = first; x < width; x += step) {
        canvas.moveTo(x, 0);
        canvas.lineTo(x, height);
      }
    }
    canvas.stroke();
  } else if (paper === "dots") {
    canvas.fillStyle = NOTE_PAPER_LINE_COLOR;
    canvas.beginPath();
    for (let y = first; y < height; y += step) {
      for (let x = first; x < width; x += step) {
        canvas.moveTo(x + DOT_RADIUS, y);
        canvas.arc(x, y, DOT_RADIUS, 0, 2 * Math.PI);
        canvas.closePath();
      }
    }
    canvas.fill();
  }
  canvas.restore();
}
