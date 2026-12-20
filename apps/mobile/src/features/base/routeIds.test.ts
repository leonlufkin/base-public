import { describe, expect, it } from "vite-plus/test";

import { parseEnvironmentId, parseNoteId, parseProjectId, parseThreadId } from "./routeIds";

describe("route ids", () => {
  it("accepts a well-formed note id and nothing that could alter a blob URL", () => {
    const id = "8c1f0a52-3b7e-4c1d-9a55-0f2d6b1c7e90";
    expect(parseNoteId(id)).toBe(id);
    expect(parseNoteId(id.toUpperCase())).toBeNull();
    expect(parseNoteId(`${id}/../../secrets`)).toBeNull();
    expect(parseNoteId("..")).toBeNull();
  });

  it("takes the first value of a repeated route param", () => {
    expect(parseEnvironmentId(["mini", "other"])).toBe("mini");
  });

  it("rejects values that are not usable ids", () => {
    for (const value of [undefined, null, "", "   ", 7, {}, [], "x".repeat(300)]) {
      expect(parseEnvironmentId(value)).toBeNull();
      expect(parseProjectId(value)).toBeNull();
      expect(parseThreadId(value)).toBeNull();
    }
  });
});
