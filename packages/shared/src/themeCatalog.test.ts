import { assert, describe, it } from "@effect/vitest";

import { APP_THEME_CATALOG, WORKBENCH_THEMES } from "./themeCatalog.ts";
import { BUILT_IN_THEMES, RESERVED_THEME_IDS, WORKBENCH_THEME_IDS } from "./themePalettes.ts";

describe("app theme catalog", () => {
  it("adds the curated workbench themes without expanding the mobile core catalog", () => {
    assert.deepEqual(
      WORKBENCH_THEMES.map((theme) => theme.id),
      [...WORKBENCH_THEME_IDS],
    );
    assert.deepEqual(APP_THEME_CATALOG.slice(0, BUILT_IN_THEMES.length), BUILT_IN_THEMES);
    assert.equal(APP_THEME_CATALOG.length, BUILT_IN_THEMES.length + WORKBENCH_THEME_IDS.length);
  });

  it("has unique reserved ids for every bundled app theme", () => {
    const ids = APP_THEME_CATALOG.map((theme) => theme.id);
    assert.equal(new Set(ids).size, ids.length);
    for (const id of ids) assert.isTrue(RESERVED_THEME_IDS.has(id));
  });

  it("ships High Contrast with both super-light and super-dark variants", () => {
    const highContrast = WORKBENCH_THEMES.find((theme) => theme.id === "high-contrast");
    assert.isDefined(highContrast);
    assert.equal(highContrast.appearance, "light");
    assert.equal(highContrast.colors.canvas, "oklch(1 0 0)");
    assert.equal(highContrast.colors.text, "oklch(0 0 0)");
    assert.isDefined(highContrast.variants?.dark);
    assert.equal(highContrast.variants.dark.canvas, "oklch(0 0 0)");
    assert.equal(highContrast.variants.dark.text, "oklch(1 0 0)");
  });

  it("ships The Grid with dark obsidian and light ENCOM variants", () => {
    const theGrid = WORKBENCH_THEMES.find((theme) => theme.id === "the-grid");
    assert.isDefined(theGrid);
    assert.equal(theGrid.label, "The Grid");
    assert.equal(theGrid.appearance, "dark");
    assert.equal(theGrid.colors.canvas, "oklch(0 0 0)");
    assert.isDefined(theGrid.variants?.light);
    assert.equal(theGrid.variants.light.surface, "oklch(1 0 0)");
  });
});
