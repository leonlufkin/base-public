// @vitest-environment jsdom

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

import { RollingText } from "./RollingText";

let root: Root;
let container: HTMLDivElement;
// jsdom lays nothing out: the label clips at 100px, and each test says where
// the changed word ends.
let textRight = 50;
let textLeft = 0;
let resolveRight: ((node: Node) => number) | null = null;

function rangeContainsSrOnly(range: Range): boolean {
  const fragment = range.cloneContents();
  return fragment.querySelector(".sr-only") !== null;
}

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("matchMedia", () => ({ matches: false }));
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (
    this: HTMLElement,
  ) {
    if (this.dataset.testid === "label") {
      return new DOMRect(textLeft, 0, 100, 20);
    }
    const right = resolveRight ? resolveRight(this) : textRight;
    return new DOMRect(textLeft, 0, right - textLeft, 20);
  });
  Range.prototype.getBoundingClientRect = function (this: Range) {
    // Tailwind's `.sr-only` sets `margin: -1px`, pulling a Range that spans it
    // 1px left of the visible text.
    const left = rangeContainsSrOnly(this) ? textLeft - 1 : textLeft;
    const right = resolveRight ? resolveRight(this.commonAncestorContainer) : textRight;
    return new DOMRect(left, 0, right - left, 20);
  };
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  textRight = 50;
  textLeft = 0;
  resolveRight = null;
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function render(text: string) {
  act(() =>
    root.render(<RollingText text={text} data-testid="label" style={{ overflowX: "hidden" }} />),
  );
}

describe("RollingText", () => {
  it("rolls a changed word on a line that fits", () => {
    render("Editing src/app");
    render("Editing src/app.ts");

    expect(container.querySelector(".roll-slot")).not.toBeNull();
  });

  // A rolled word is one block, which the ellipsis cannot cut, so it would
  // draw past the ellipsis of a truncated line.
  it("shows a truncated line's change as plain text", () => {
    textRight = 200;
    render("Editing /Users/me/projects/glw/artifacts/report");
    render("Editing /Users/me/projects/glw/artifacts/report.md");

    expect(container.querySelector(".roll-slot")).toBeNull();
    expect(container.textContent).toBe("Editing /Users/me/projects/glw/artifacts/report.md");
  });

  it("ignores .sr-only negative margin when measuring a numeric roll with an empty prefix", () => {
    const animateSpy = vi.fn();
    Element.prototype.animate = animateSpy;

    textLeft = 40;
    textRight = 64;
    render("18s");
    render("19s");

    expect(container.querySelector(".digit-roll")).not.toBeNull();
    expect(animateSpy).not.toHaveBeenCalled();
  });

  it("glides only the suffix when a numeric roll changes width without shifting left", () => {
    const animatedTargets: Array<{ target: Element; keyframes: Keyframe[] }> = [];
    Element.prototype.animate = vi.fn(function (this: Element, keyframes: Keyframe[]) {
      animatedTargets.push({ target: this, keyframes });
      return {} as Animation;
    }) as typeof Element.prototype.animate;

    textLeft = 40;
    resolveRight = (node) =>
      node instanceof Element && node.classList.contains("roll-suffix") ? 64 : 56;
    render("9s");
    render("10s");

    expect(animatedTargets).toHaveLength(1);
    expect(animatedTargets[0]?.target.classList.contains("roll-suffix")).toBe(true);
    expect(animatedTargets[0]?.keyframes[0]).toEqual({ transform: "translateX(-8px)" });
  });
});
