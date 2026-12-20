import { describe, expect, it } from "vite-plus/test";

import { previewSnippetOfLine } from "./previewReveal";

describe("previewSnippetOfLine", () => {
  it("drops the markers a rendered line does not show", () => {
    expect(previewSnippetOfLine("## Units of energy")).toBe("Units of energy");
    expect(previewSnippetOfLine("  - [x] buy more notebooks")).toBe("buy more notebooks");
    expect(previewSnippetOfLine("> 3. quoted and numbered")).toBe("quoted and numbered");
  });

  it("takes the longest run of plain text between pieces of markup", () => {
    expect(previewSnippetOfLine("see [[Free energy|FE]] for the derivation of the bound")).toBe(
      "for the derivation of the bound",
    );
    expect(previewSnippetOfLine("**bold** then `code` and a longer plain ending")).toBe(
      "and a longer plain ending",
    );
    expect(previewSnippetOfLine("read this https://example.test/a/very/long/path?x=1 first")).toBe(
      "read this",
    );
  });

  it("gives up on a line with nothing distinctive to look for", () => {
    expect(previewSnippetOfLine("")).toBeNull();
    expect(previewSnippetOfLine("---")).toBeNull();
    expect(previewSnippetOfLine("$$")).toBeNull();
    expect(previewSnippetOfLine("- [ ] ab")).toBeNull();
  });

  it("bounds what it searches for", () => {
    expect(previewSnippetOfLine("x".repeat(5_000))?.length).toBe(80);
  });
});
