import { describe, expect, it } from "vite-plus/test";

import {
  BASE_HOME_SECTIONS,
  decodeBaseHomePreferences,
  resolveBaseHomeSection,
  visibleBaseHomeSections,
} from "./homeSection";

describe("resolveBaseHomeSection", () => {
  it.each(["agents", "notes", "vault", "lab", "library"])(
    "keeps %s off the Home switch outside Base",
    (stored) => {
      const decoded = decodeBaseHomePreferences(stored, undefined);
      expect(
        resolveBaseHomeSection({ isBaseProduct: false, stored: decoded.baseHomeSection }),
      ).toBe("agents");
    },
  );

  it.each(["notes", "vault"])(
    "migrates %s into Library without changing the selection",
    (source) => {
      const migrated = decodeBaseHomePreferences(source, undefined);
      expect(migrated).toEqual({ baseHomeSection: "library", baseLibrarySource: source });
      expect(
        decodeBaseHomePreferences(migrated.baseHomeSection, migrated.baseLibrarySource),
      ).toEqual(migrated);
      expect(
        resolveBaseHomeSection({ isBaseProduct: true, stored: migrated.baseHomeSection }),
      ).toBe("library");
    },
  );

  it("keeps the Library source while Lab is active", () => {
    expect(BASE_HOME_SECTIONS.map((section) => section.label)).toEqual(["Library", "Lab", "Code"]);
    expect(decodeBaseHomePreferences("lab", "vault")).toEqual({
      baseHomeSection: "lab",
      baseLibrarySource: "vault",
    });
    expect(resolveBaseHomeSection({ isBaseProduct: true, stored: "lab" })).toBe("lab");
  });

  it("hides Lab and falls back to Agents when Aperture is disabled", () => {
    expect(visibleBaseHomeSections(false).map((section) => section.label)).toEqual([
      "Library",
      "Code",
    ]);
    expect(visibleBaseHomeSections(true).map((section) => section.label)).toEqual([
      "Library",
      "Lab",
      "Code",
    ]);
    expect(resolveBaseHomeSection({ isBaseProduct: true, stored: "lab", showLab: false })).toBe(
      "agents",
    );
  });

  it("reads a missing or unknown value as Agents", () => {
    expect(resolveBaseHomeSection({ isBaseProduct: true, stored: undefined })).toBe("agents");
    expect(resolveBaseHomeSection({ isBaseProduct: true, stored: "tasks" })).toBe("agents");
    expect(resolveBaseHomeSection({ isBaseProduct: true, stored: 1 })).toBe("agents");
  });
});
