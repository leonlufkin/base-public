import { describe, expect, it } from "vite-plus/test";

import { makeNoteLookup, parseVaultLinks, resolveVaultLink } from "./vaultLinks.ts";

const targetsOf = (text: string) =>
  parseVaultLinks(text).map((link) => [link.line, link.target, link.markdown]);

describe("vault link parsing", () => {
  it("reads wiki links, embeds and relative Markdown links", () => {
    const text = [
      "[[Note]] [[Folder/Note|alias]] ![[Embedded#Heading]]",
      "| [[In table\\|alias]] |",
      "[a](other.md) [b](<with space.md>) [c](sub/n%20ame.markdown#part 'title')",
      "[d](image.png) [e](mailto:x@example.com) [f](#heading) [g](//host/x.md)",
    ].join("\r\n");
    expect(targetsOf(text)).toEqual([
      [1, "Note", false],
      [1, "Folder/Note", false],
      [1, "Embedded#Heading", false],
      [2, "In table", false],
      [3, "other.md", true],
      [3, "with space.md", true],
      [3, "sub/n%20ame.markdown#part", true],
    ]);
  });

  it("treats links inside code as text", () => {
    const text = [
      "`[[inline]]` then [[real]] then ``a ` [[double]] b``",
      "an unclosed ` leaves [[after tick]] a link",
      "````",
      "```",
      "[[fenced]]",
      "````",
      "~~~",
      "[x](fenced.md)",
      "~~~",
      "[[last]]",
    ].join("\n");
    expect(targetsOf(text)).toEqual([
      [1, "real", false],
      [2, "after tick", false],
      [10, "last", false],
    ]);
  });

  it("keeps one excerpt per line however many links it holds", () => {
    const links = parseVaultLinks(`  ${"[[a]] ".repeat(3)}  `);
    expect(links.map((link) => link.excerpt)).toEqual(Array(3).fill("[[a]] [[a]] [[a]]"));
  });
});

describe("vault link resolution", () => {
  const lookup = makeNoteLookup([
    "Index.md",
    "Projects/Index.md",
    "Projects/Alpha/Index.md",
    "Projects/Alpha/Plan.md",
    "Projects/Beta/Plan.md",
    "Archive/Old/Plan.md",
    "Journal/v1.2 notes.md",
    "Journal/Day.markdown",
  ]);
  const resolve = (from: string, target: string, markdown = false) =>
    resolveVaultLink(lookup, from, { target, markdown });

  it("prefers the exact vault path, then the nearest note of that name", () => {
    expect(resolve("Projects/Alpha/Plan.md", "Index")).toBe("Index.md");
    expect(resolve("Index.md", "projects/alpha/index")).toBe("Projects/Alpha/Index.md");
    expect(resolve("Projects/Alpha/Index.md", "Plan")).toBe("Projects/Alpha/Plan.md");
    expect(resolve("Projects/Beta/Plan.md", "plan#Goals")).toBe("Projects/Beta/Plan.md");
    // Equally far from both project plans, so the shorter path, then the earlier one.
    expect(resolve("Projects/Index.md", "Plan")).toBe("Projects/Alpha/Plan.md");
    expect(resolve("Index.md", "Old/Plan")).toBe("Archive/Old/Plan.md");
    expect(resolve("Index.md", "Beta/Plan.md")).toBe("Projects/Beta/Plan.md");
    expect(resolve("Index.md", "v1.2 notes")).toBe("Journal/v1.2 notes.md");
    expect(resolve("Index.md", "Day")).toBe("Journal/Day.markdown");
    expect(resolve("Index.md", "Gamma/Plan")).toBeNull();
    expect(resolve("Index.md", "Plan.png")).toBeNull();
  });

  it("counts a Markdown link from its note's folder", () => {
    expect(resolve("Projects/Alpha/Plan.md", "Index.md", true)).toBe("Projects/Alpha/Index.md");
    expect(resolve("Projects/Alpha/Plan.md", "../Beta/Plan.md#x", true)).toBe(
      "Projects/Beta/Plan.md",
    );
    expect(resolve("Projects/Alpha/Plan.md", "/Index.md", true)).toBe("Index.md");
    expect(resolve("Index.md", "Journal/v1.2%20notes.md", true)).toBe("Journal/v1.2 notes.md");
    // A path that climbs out of the vault names nothing in it.
    expect(resolve("Index.md", "../../../etc/Plan.md", true)).toBeNull();
    expect(resolve("Index.md", "../outside.md", true)).toBeNull();
  });
});
