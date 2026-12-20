import type { VaultNoteSummary } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  buildVaultTree,
  flattenVaultTree,
  isVaultNotePathShape,
  rankVaultNotes,
  vaultAncestorFolders,
  vaultNotePathIn,
  vaultNoteTitle,
  vaultNoteTitleProblem,
  vaultParentFolder,
} from "./vaultTree.ts";

const note = (path: string, modifiedAt: string | null = null): VaultNoteSummary => ({
  path,
  title: vaultNoteTitle(path),
  modifiedAt,
  sizeBytes: 1,
});

describe("vault paths", () => {
  it("splits a path into folder, title and ancestors", () => {
    expect(vaultParentFolder("a/b/Note.md")).toBe("a/b");
    expect(vaultParentFolder("Note.md")).toBe("");
    expect(vaultNoteTitle("a/b/Free energy.MD")).toBe("Free energy");
    expect(vaultAncestorFolders("a/b/c.md")).toEqual(["a", "a/b"]);
    expect(vaultNotePathIn("", "Idea")).toBe("Idea.md");
    expect(vaultNotePathIn("a/b", "Idea")).toBe("a/b/Idea.md");
  });

  it("rejects paths that could leave the vault or are not paths", () => {
    expect(isVaultNotePathShape("ideas/free energy.md")).toBe(true);
    for (const path of ["", "/etc/passwd", "../x.md", "a/../x.md", "a//b.md", "a\\b.md", " a.md"]) {
      expect(isVaultNotePathShape(path)).toBe(false);
    }
    expect(isVaultNotePathShape("a\u0000.md")).toBe(false);
    expect(isVaultNotePathShape(`${"a".repeat(600)}.md`)).toBe(false);
    expect(isVaultNotePathShape(42)).toBe(false);
  });

  it("explains a name that cannot be a note title", () => {
    expect(vaultNoteTitleProblem("Free energy")).toBeNull();
    expect(vaultNoteTitleProblem("  ")).not.toBeNull();
    expect(vaultNoteTitleProblem("a/b")).not.toBeNull();
    expect(vaultNoteTitleProblem("a[[b")).not.toBeNull();
    expect(vaultNoteTitleProblem(".hidden")).not.toBeNull();
  });
});

describe("buildVaultTree", () => {
  const tree = buildVaultTree({
    notes: [note("zeta.md"), note("ideas/b10.md"), note("ideas/b2.md"), note("Alpha.md")],
    folders: ["ideas", "empty", "ideas/deep/er"],
  });

  it("puts folders first, sorts names naturally, and keeps empty folders", () => {
    const rows = flattenVaultTree(tree, new Set(["ideas", "ideas/deep"]));
    expect(rows.map((row) => `${"  ".repeat(row.depth)}${row.kind}:${row.name}`)).toEqual([
      "folder:empty",
      "folder:ideas",
      "  folder:deep",
      "    folder:er",
      "  note:b2",
      "  note:b10",
      "note:Alpha",
      "note:zeta",
    ]);
  });

  it("hides the contents of collapsed folders and counts notes below each folder", () => {
    const rows = flattenVaultTree(tree, new Set());
    expect(rows.map((row) => row.path)).toEqual(["empty", "ideas", "Alpha.md", "zeta.md"]);
    expect(rows.find((row) => row.path === "ideas")).toMatchObject({ noteCount: 2 });
    expect(tree.noteCount).toBe(4);
  });

  it("creates the folders a note needs when the index does not list them", () => {
    const sparse = buildVaultTree({ notes: [note("x/y/z.md")], folders: [] });
    expect(flattenVaultTree(sparse, new Set(["x", "x/y"])).map((row) => row.path)).toEqual([
      "x",
      "x/y",
      "x/y/z.md",
    ]);
  });

  it("drops entries whose path is not a vault path", () => {
    const hostile = buildVaultTree({
      notes: [note("../escape.md"), note("ok.md")],
      folders: ["/abs"],
    });
    expect(flattenVaultTree(hostile, new Set()).map((row) => row.path)).toEqual(["ok.md"]);
  });
});

describe("rankVaultNotes", () => {
  const notes = [
    note("Free energy.md", "2026-01-01T00:00:00.000Z"),
    note("ideas/Energy.md", "2026-03-01T00:00:00.000Z"),
    note("Renewable energy sources.md", "2026-02-01T00:00:00.000Z"),
    note("energetics/Notes.md"),
    note("Synergy.md"),
    note("Eons of rhyme.md"),
  ];

  it("orders exact, prefix, word start, substring, path and scattered matches", () => {
    expect(rankVaultNotes("energy", notes, 10).map((entry) => entry.title)).toEqual([
      "Energy",
      "Free energy",
      "Renewable energy sources",
    ]);
    expect(rankVaultNotes("energet", notes, 10).map((entry) => entry.path)).toEqual([
      "energetics/Notes.md",
    ]);
    expect(rankVaultNotes("eor", notes, 10).map((entry) => entry.title)).toContain("Eons of rhyme");
  });

  it("shows the most recently changed notes when nothing is typed, up to the limit", () => {
    expect(rankVaultNotes("  ", notes, 2).map((entry) => entry.title)).toEqual([
      "Energy",
      "Renewable energy sources",
    ]);
    expect(rankVaultNotes("energy", notes, 0)).toEqual([]);
  });
});
