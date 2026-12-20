import { describe, expect, it } from "vite-plus/test";

import {
  applyVaultWikiCompletion,
  createVaultLinkResolver,
  parseVaultWikiLinkBody,
  resolveVaultRelativePath,
  vaultLinkAtOffset,
  vaultNewNoteLocationForLink,
  vaultRelativeLinkDestination,
  vaultWikiCompletionAt,
  vaultWikiLinkLabel,
} from "./vaultLinks.ts";

const notes = [
  { path: "Energy.md", title: "Energy" },
  { path: "ideas/Energy.md", title: "Energy" },
  { path: "ideas/Free energy.md", title: "Free energy" },
  { path: "ideas/deep/Notes.md", title: "Notes" },
  { path: "journal/2026/Notes.md", title: "Notes" },
];

describe("parseVaultWikiLinkBody", () => {
  it("separates note, heading and alias", () => {
    expect(parseVaultWikiLinkBody("Free energy#Bounds|the bound")).toEqual({
      target: "Free energy",
      heading: "Bounds",
      alias: "the bound",
    });
    expect(parseVaultWikiLinkBody("Note")).toEqual({ target: "Note", heading: null, alias: null });
    expect(parseVaultWikiLinkBody("#Only heading")).toMatchObject({
      target: "",
      heading: "Only heading",
    });
    expect(parseVaultWikiLinkBody("Note\\|alias in a table")).toMatchObject({
      target: "Note",
      alias: "alias in a table",
    });
  });

  it("labels a link by alias, then note and heading", () => {
    expect(vaultWikiLinkLabel(parseVaultWikiLinkBody("A#B|C"))).toBe("C");
    expect(vaultWikiLinkLabel(parseVaultWikiLinkBody("A#B"))).toBe("A > B");
    expect(vaultWikiLinkLabel(parseVaultWikiLinkBody("#B"))).toBe("B");
  });
});

describe("relative link destinations", () => {
  it("accepts only paths beside the note", () => {
    expect(vaultRelativeLinkDestination("sub/My%20note.md#Heading")).toBe("sub/My note.md");
    expect(vaultRelativeLinkDestination("<sub/My note.md>")).toBe("sub/My note.md");
    for (const destination of [
      "https://x.test/a.md",
      "#heading",
      "/abs/a.md",
      "mailto:a@b.c",
      "//host/a.md",
      "",
    ]) {
      expect(vaultRelativeLinkDestination(destination)).toBeNull();
    }
  });

  it("resolves against the note's folder and refuses to leave the vault", () => {
    expect(resolveVaultRelativePath("../Energy.md", "ideas/Free energy.md")).toBe("Energy.md");
    expect(resolveVaultRelativePath("./deep/Notes.md", "ideas/Free energy.md")).toBe(
      "ideas/deep/Notes.md",
    );
    expect(resolveVaultRelativePath("../../etc/passwd", "ideas/Free energy.md")).toBeNull();
  });
});

describe("createVaultLinkResolver", () => {
  const resolver = createVaultLinkResolver(notes);

  it("resolves a bare title, preferring the linking note's folder, then the shortest path", () => {
    expect(resolver.resolve("energy", "ideas/Free energy.md")).toBe("ideas/Energy.md");
    expect(resolver.resolve("Energy", "journal/2026/Notes.md")).toBe("Energy.md");
    expect(resolver.resolve("Free energy.md", "Energy.md")).toBe("ideas/Free energy.md");
  });

  it("ignores heading and alias, and resolves a heading-only link to the note itself", () => {
    expect(resolver.resolve("Free energy#Bounds|alias", "Energy.md")).toBe("ideas/Free energy.md");
    expect(resolver.resolve("#Bounds", "ideas/Free energy.md")).toBe("ideas/Free energy.md");
  });

  it("resolves paths from the note, from the root, and by their tail", () => {
    expect(resolver.resolve("deep/Notes", "ideas/Free energy.md")).toBe("ideas/deep/Notes.md");
    expect(resolver.resolve("ideas/Energy", "journal/2026/Notes.md")).toBe("ideas/Energy.md");
    expect(resolver.resolve("2026/Notes", "Energy.md")).toBe("journal/2026/Notes.md");
    expect(resolver.resolve("../Energy.md", "ideas/Free energy.md")).toBe("Energy.md");
  });

  it("returns null for a note that does not exist or a path outside the vault", () => {
    expect(resolver.resolve("Missing", "Energy.md")).toBeNull();
    expect(resolver.resolve("../../Energy", "ideas/Free energy.md")).toBeNull();
  });

  it("writes a link by title unless another note shares it", () => {
    expect(resolver.linkTextFor({ path: "ideas/Free energy.md", title: "Free energy" })).toBe(
      "Free energy",
    );
    expect(resolver.linkTextFor({ path: "ideas/Energy.md", title: "Energy" })).toBe("ideas/Energy");
  });
});

describe("vaultLinkAtOffset", () => {
  const text =
    "intro\nsee [[Free energy|FE]] and [the note](sub/Other%20note.md) or [site](https://x.test)\nend";
  const at = (needle: string, delta = 1) => vaultLinkAtOffset(text, text.indexOf(needle) + delta);

  it("finds the wiki link the cursor is in", () => {
    const link = at("[[Free");
    expect(link).toMatchObject({ kind: "wiki", target: "Free energy|FE" });
    expect(text.slice(link?.from, link?.to)).toBe("[[Free energy|FE]]");
    expect(at("FE]]", 4)).toMatchObject({ kind: "wiki" });
  });

  it("finds a relative Markdown link and decodes its path", () => {
    expect(at("the note")).toMatchObject({ kind: "markdown", target: "sub/Other note.md" });
  });

  it("ignores external links, plain text and other lines", () => {
    expect(at("[site]")).toBeNull();
    expect(at("intro")).toBeNull();
    expect(at("end")).toBeNull();
    expect(vaultLinkAtOffset(text, -1)).toBeNull();
  });
});

describe("wiki link completion", () => {
  it("is active while a title is being typed after [[", () => {
    const text = "see [[Free en";
    expect(vaultWikiCompletionAt(text, text.length)).toEqual({ from: 6, to: 13, query: "Free en" });
    expect(vaultWikiCompletionAt("see [[", 6)).toEqual({ from: 6, to: 6, query: "" });
  });

  it("stops at an alias, a heading, a closed link or another line", () => {
    for (const text of [
      "see [[Note|al",
      "see [[Note#he",
      "see [[Note]] x",
      "see [[Note\nnext",
      "plain [text",
    ]) {
      expect(vaultWikiCompletionAt(text, text.length)).toBeNull();
    }
  });

  it("replaces the typed title and closes the link once", () => {
    const text = "see [[Free en and more";
    const completion = vaultWikiCompletionAt(text, 13);
    expect(completion).not.toBeNull();
    if (completion === null) return;
    const applied = applyVaultWikiCompletion(text, completion, "Free energy");
    expect(applied.text).toBe("see [[Free energy]] and more");
    expect(applied.text.slice(0, applied.cursor)).toBe("see [[Free energy]]");

    const closed = "see [[Fr]] tail";
    const inside = vaultWikiCompletionAt(closed, 8);
    expect(inside).not.toBeNull();
    if (inside === null) return;
    expect(applyVaultWikiCompletion(closed, inside, "Free energy")).toEqual({
      text: "see [[Free energy]] tail",
      cursor: 19,
    });
  });
});

describe("vaultNewNoteLocationForLink", () => {
  it("puts a bare name beside the linking note", () => {
    expect(vaultNewNoteLocationForLink("Missing#Part|alias", "ideas/A.md")).toEqual({
      folder: "ideas",
      title: "Missing",
    });
    expect(vaultNewNoteLocationForLink("Missing", "A.md")).toEqual({
      folder: "",
      title: "Missing",
    });
  });

  it("reads a wiki path from the vault root and a Markdown path from the note", () => {
    expect(vaultNewNoteLocationForLink("people/Ada", "ideas/A.md")).toEqual({
      folder: "people",
      title: "Ada",
    });
    expect(vaultNewNoteLocationForLink("../people/Ada.md", "ideas/deep/A.md")).toEqual({
      folder: "ideas/people",
      title: "Ada",
    });
    expect(vaultNewNoteLocationForLink("sub/New.md", "ideas/A.md")).toEqual({
      folder: "ideas/sub",
      title: "New",
    });
  });

  it("stays inside the vault when the link climbs out of it", () => {
    expect(vaultNewNoteLocationForLink("../../../Escape.md", "ideas/A.md")).toEqual({
      folder: "ideas",
      title: "Escape",
    });
  });
});
