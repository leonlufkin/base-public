import { describe, expect, it } from "vite-plus/test";

import {
  isSafeVaultPath,
  resolveVaultRelativePath,
  validVaultNoteTitle,
  vaultConflictCopyTitle,
  vaultDirectoryPaths,
  vaultFolderOf,
  vaultNoteTitle,
  vaultRenamedPath,
  vaultTreeEntries,
} from "./vaultPaths";

describe("isSafeVaultPath", () => {
  it("accepts vault-relative paths", () => {
    expect(isSafeVaultPath("note.md")).toBe(true);
    expect(isSafeVaultPath("ideas/free energy.md")).toBe(true);
  });

  it("rejects anything that could leave the vault or is not a path", () => {
    for (const path of [
      "",
      "/etc/passwd",
      "../secrets.md",
      "ideas/../../secrets.md",
      "ideas//note.md",
      "./note.md",
      "ideas\\note.md",
      "note\u0000.md",
      "a/".repeat(400),
    ]) {
      expect(isSafeVaultPath(path)).toBe(false);
    }
  });
});

describe("note names", () => {
  it("reads the folder and title out of a path", () => {
    expect(vaultFolderOf("ideas/physics/free energy.md")).toBe("ideas/physics");
    expect(vaultFolderOf("inbox.md")).toBe("");
    expect(vaultNoteTitle("ideas/free energy.md")).toBe("free energy");
    expect(vaultNoteTitle("Shouting.MD")).toBe("Shouting");
  });

  it("refuses titles a file name cannot carry", () => {
    expect(validVaultNoteTitle("  Free energy  ")).toBe("Free energy");
    for (const title of ["", "   ", "a/b", "a\\b", "what?", "x:y", ".hidden", "a[b]", "a#b"]) {
      expect(validVaultNoteTitle(title)).toBeNull();
    }
  });

  it("renames in place, keeping the folder and the extension", () => {
    expect(vaultRenamedPath("ideas/old.md", "new name")).toBe("ideas/new name.md");
    expect(vaultRenamedPath("old.md", "new")).toBe("new.md");
    expect(vaultRenamedPath("ideas/old.md", "../escape")).toBeNull();
  });

  it("names a conflict copy by the minute it was made", () => {
    expect(vaultConflictCopyTitle("Plan", new Date("2026-11-23T10:30:45.000Z"))).toBe(
      "Plan (conflict 2026-11-23 1030)",
    );
    expect(
      validVaultNoteTitle(vaultConflictCopyTitle("x".repeat(400), new Date(0))),
    ).not.toBeNull();
  });
});

describe("resolveVaultRelativePath", () => {
  it("resolves against the folder of the note", () => {
    expect(resolveVaultRelativePath("ideas/a.md", "b.md")).toBe("ideas/b.md");
    expect(resolveVaultRelativePath("ideas/a.md", "./img/x.png")).toBe("ideas/img/x.png");
    expect(resolveVaultRelativePath("ideas/deep/a.md", "../b.md")).toBe("ideas/b.md");
    expect(resolveVaultRelativePath("a.md", "b.md")).toBe("b.md");
  });

  it("starts at the vault root for a leading slash", () => {
    expect(resolveVaultRelativePath("ideas/a.md", "/attachments/x.png")).toBe("attachments/x.png");
  });

  it("is null when the destination leaves the vault", () => {
    expect(resolveVaultRelativePath("a.md", "../b.md")).toBeNull();
    expect(resolveVaultRelativePath("ideas/a.md", "../../b.md")).toBeNull();
    expect(resolveVaultRelativePath("ideas/a.md", "/../b.md")).toBeNull();
    expect(resolveVaultRelativePath("ideas/a.md", "..")).toBeNull();
  });
});

describe("vault tree", () => {
  const index = {
    folders: ["ideas", "ideas/empty", "../outside", ""],
    notes: [
      { path: "inbox.md", title: "inbox", modifiedAt: null, sizeBytes: 1 },
      { path: "ideas/a.md", title: "a", modifiedAt: null, sizeBytes: 1 },
      { path: "/etc/passwd", title: "passwd", modifiedAt: null, sizeBytes: 1 },
    ],
  };

  it("lists folders, empty ones included, and notes, dropping unsafe paths", () => {
    expect(vaultTreeEntries(index)).toEqual([
      { path: "ideas", kind: "directory" },
      { path: "ideas/empty", kind: "directory" },
      { path: "inbox.md", kind: "file" },
      { path: "ideas/a.md", kind: "file" },
    ]);
  });

  it("knows every folder the entries imply", () => {
    expect([
      ...vaultDirectoryPaths([
        { path: "a/b/c.md", kind: "file" },
        { path: "d", kind: "directory" },
      ]),
    ]).toEqual(["a", "a/b", "d"]);
  });
});
