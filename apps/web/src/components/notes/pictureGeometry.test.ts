import type { NotePagePicture } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  PICTURE_MINIMUM_SIDE,
  movePicture,
  normalizeRotation,
  pictureAtPoint,
  pictureBounds,
  pictureContainsPoint,
  pictureCorner,
  pictureHandleAt,
  pictureRotateHandle,
  placePictureFrame,
  resizePicture,
  rotatePicture,
  sanitizePicture,
  type PictureFrame,
} from "./pictureGeometry";

const upright: PictureFrame = { x: 100, y: 200, width: 200, height: 100, rotation: 0 };
const quarter: PictureFrame = { ...upright, rotation: 90 };

function expectPoint(actual: { x: number; y: number }, expected: { x: number; y: number }) {
  expect(actual.x).toBeCloseTo(expected.x, 6);
  expect(actual.y).toBeCloseTo(expected.y, 6);
}

describe("hit testing", () => {
  it("contains points of an upright picture", () => {
    expect(pictureContainsPoint(upright, { x: 101, y: 201 })).toBe(true);
    expect(pictureContainsPoint(upright, { x: 99, y: 201 })).toBe(false);
  });

  it("follows rotation about the centre", () => {
    // Turned a quarter, the 200x100 frame covers 150..250 by 150..350.
    expect(pictureContainsPoint(quarter, { x: 200, y: 340 })).toBe(true);
    expect(pictureContainsPoint(quarter, { x: 110, y: 250 })).toBe(false);
    expectPoint(pictureCorner(quarter, "nw"), { x: 250, y: 150 });
    const bounds = pictureBounds(quarter);
    expectPoint(bounds, { x: 150, y: 150 });
    expect(bounds.width).toBeCloseTo(100);
    expect(bounds.height).toBeCloseTo(200);
  });

  it("picks the topmost picture", () => {
    const below = { ...upright, id: "below" };
    const above = { ...upright, id: "above", x: 150 };
    expect(pictureAtPoint([below, above], { x: 200, y: 250 })?.id).toBe("above");
    expect(pictureAtPoint([below, above], { x: 110, y: 250 })?.id).toBe("below");
    expect(pictureAtPoint([below, above], { x: 0, y: 0 })).toBeNull();
  });

  it("finds handles within reach, the rotate handle first", () => {
    expect(pictureHandleAt(upright, { x: 101, y: 199 }, 6, 28)).toBe("nw");
    expect(pictureHandleAt(upright, { x: 300, y: 300 }, 6, 28)).toBe("se");
    expectPoint(pictureRotateHandle(upright, 28), { x: 200, y: 172 });
    expect(pictureHandleAt(upright, { x: 200, y: 170 }, 6, 28)).toBe("rotate");
    expect(pictureHandleAt(upright, { x: 200, y: 250 }, 6, 28)).toBeNull();
    // A quarter turn puts the rotate handle to the right of the frame.
    expect(pictureHandleAt(quarter, { x: 278, y: 250 }, 6, 28)).toBe("rotate");
  });
});

describe("transforms", () => {
  it("moves without touching size or rotation", () => {
    expect(movePicture(quarter, 5, -7)).toEqual({ ...quarter, x: 105, y: 193 });
    expect(movePicture(quarter, 0, 0)).toBe(quarter);
  });

  it("resizes from a corner, keeping proportions and the opposite corner", () => {
    const resized = resizePicture(upright, "se", { x: 500, y: 400 });
    expect(resized.width / resized.height).toBeCloseTo(2);
    expect(resized).toMatchObject({ x: 100, y: 200, width: 400, height: 200 });
    const fromTopLeft = resizePicture(upright, "nw", { x: 200, y: 250 });
    expectPoint(pictureCorner(fromTopLeft, "se"), { x: 300, y: 300 });
    expect(fromTopLeft.width).toBeCloseTo(100);
  });

  it("keeps the opposite corner fixed when the picture is turned", () => {
    const tilted: PictureFrame = { ...upright, rotation: 30 };
    const anchor = pictureCorner(tilted, "nw");
    const resized = resizePicture(tilted, "se", { x: 420, y: 480 });
    expectPoint(pictureCorner(resized, "nw"), anchor);
    expect(resized.rotation).toBe(30);
    expect(resized.width / resized.height).toBeCloseTo(2);
  });

  it("never shrinks below the minimum side", () => {
    const tiny = resizePicture(upright, "se", { x: 0, y: 0 });
    expect(tiny.height).toBeCloseTo(PICTURE_MINIMUM_SIDE);
    expect(tiny.width).toBeCloseTo(PICTURE_MINIMUM_SIDE * 2);
  });

  it("rotates toward the pointer and snaps near eighths of a turn", () => {
    expect(rotatePicture(upright, { x: 200, y: 0 }).rotation).toBe(0);
    expect(rotatePicture(upright, { x: 500, y: 251 }).rotation).toBe(90);
    expect(rotatePicture(upright, { x: 200, y: 900 }).rotation).toBe(180);
    const free = rotatePicture(upright, { x: 300, y: 200 }).rotation;
    expect(free).toBeCloseTo(63.435, 2);
    expect(rotatePicture(upright, { x: 200, y: 250 })).toBe(upright);
  });
});

describe("bounding hostile and new pictures", () => {
  it("normalises rotation into one turn", () => {
    expect(normalizeRotation(450)).toBe(90);
    expect(normalizeRotation(-270)).toBe(90);
    expect(normalizeRotation(270)).toBe(-90);
    expect(normalizeRotation(Number.NaN)).toBe(0);
  });

  it("replaces numbers a canvas cannot draw", () => {
    const hostile = {
      id: "p",
      sha256: "0".repeat(64),
      x: Number.POSITIVE_INFINITY,
      y: Number.NaN,
      width: -5,
      height: 1e12,
      rotation: Number.NaN,
    } as unknown as NotePagePicture;
    const safe = sanitizePicture(hostile);
    expect(safe).toMatchObject({ x: 0, y: 0, width: PICTURE_MINIMUM_SIDE, rotation: 0 });
    expect(Number.isFinite(safe.height)).toBe(true);
  });

  it("fits a new picture inside the page and centres it", () => {
    const page = { width: 768, height: 1024 };
    const frame = placePictureFrame({ width: 4000, height: 3000 }, page);
    expect(frame.width).toBeCloseTo(768 * 0.8);
    expect(frame.width / frame.height).toBeCloseTo(4 / 3);
    expect(frame.x + frame.width / 2).toBeCloseTo(384);
    expect(frame.y + frame.height / 2).toBeCloseTo(512);
  });

  it("keeps a picture dropped near an edge on the page", () => {
    const page = { width: 768, height: 1024 };
    const frame = placePictureFrame({ width: 200, height: 100 }, page, { x: 760, y: 5 });
    expect(frame).toMatchObject({ x: 568, y: 0, width: 200, height: 100 });
  });

  it("gives a picture of unknown size a default frame", () => {
    const frame = placePictureFrame({ width: Number.NaN, height: 0 }, { width: 768, height: 1024 });
    expect(frame.width).toBeGreaterThan(0);
    expect(frame.height).toBeGreaterThan(0);
  });
});
