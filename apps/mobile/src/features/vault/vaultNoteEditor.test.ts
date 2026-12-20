import { describe, expect, it } from "vite-plus/test";

import {
  vaultEditorEdited,
  vaultEditorIsDirty,
  vaultEditorOpened,
  vaultEditorOverwriting,
  vaultEditorSaveConflicted,
  vaultEditorSaveFailed,
  vaultEditorSaveRequest,
  vaultEditorSaveStarted,
  vaultEditorSaveSucceeded,
  vaultEditorServerChanged,
} from "./vaultNoteEditor";

const r1 = "1".repeat(64);
const r2 = "2".repeat(64);
const r3 = "3".repeat(64);
const opened = vaultEditorOpened({ text: "one", revision: r1 });

describe("vault note editor", () => {
  it("has nothing to save until the text differs from the file", () => {
    expect(vaultEditorSaveRequest(opened)).toBeNull();
    const edited = vaultEditorEdited(opened, "one two");
    expect(vaultEditorSaveRequest(edited)).toEqual({ text: "one two", baseRevision: r1 });
    expect(vaultEditorSaveRequest(vaultEditorEdited(edited, "one"))).toBeNull();
  });

  it("writes the next save from the revision the last one produced", () => {
    const saving = vaultEditorSaveStarted(vaultEditorEdited(opened, "two"));
    expect(vaultEditorSaveRequest(saving)).toBeNull();
    const saved = vaultEditorSaveSucceeded(saving, "two", r2);
    expect(vaultEditorIsDirty(saved)).toBe(false);
    expect(vaultEditorSaveRequest(vaultEditorEdited(saved, "three"))).toEqual({
      text: "three",
      baseRevision: r2,
    });
  });

  it("stays dirty when text was typed while a save was in flight", () => {
    const saving = vaultEditorSaveStarted(vaultEditorEdited(opened, "two"));
    const typed = vaultEditorEdited(saving, "two more");
    const saved = vaultEditorSaveSucceeded(typed, "two", r2);
    expect(vaultEditorSaveRequest(saved)).toEqual({ text: "two more", baseRevision: r2 });
  });

  it("keeps the text on a conflict and saves nothing until the owner chooses", () => {
    const conflicted = vaultEditorSaveConflicted(
      vaultEditorSaveStarted(vaultEditorEdited(opened, "mine")),
    );
    expect(conflicted.text).toBe("mine");
    expect(vaultEditorSaveRequest(conflicted)).toBeNull();
    // Typing on does not sneak a write past the conflict.
    const typed = vaultEditorEdited(conflicted, "mine again");
    expect(typed.phase).toBe("conflict");
    expect(vaultEditorSaveRequest(typed)).toBeNull();
    // Nor does the file changing again.
    expect(vaultEditorServerChanged(typed, { text: "theirs", revision: r3 })).toBe(typed);
  });

  it("overwrites from the revision the file has now", () => {
    const conflicted = vaultEditorSaveConflicted(
      vaultEditorSaveStarted(vaultEditorEdited(opened, "mine")),
    );
    expect(vaultEditorSaveRequest(vaultEditorOverwriting(conflicted, r2))).toEqual({
      text: "mine",
      baseRevision: r2,
    });
  });

  it("retries a failed save on the next edit", () => {
    const failed = vaultEditorSaveFailed(
      vaultEditorSaveStarted(vaultEditorEdited(opened, "two")),
      "offline",
    );
    expect(failed.failure).toBe("offline");
    expect(vaultEditorSaveRequest(failed)).toEqual({ text: "two", baseRevision: r1 });
    const edited = vaultEditorEdited(failed, "two!");
    expect(edited.phase).toBe("idle");
    expect(edited.failure).toBeNull();
  });

  it("follows a change made elsewhere only when nothing is unsaved", () => {
    expect(vaultEditorServerChanged(opened, { text: "theirs", revision: r2 })).toEqual(
      vaultEditorOpened({ text: "theirs", revision: r2 }),
    );
    const edited = vaultEditorEdited(opened, "mine");
    const kept = vaultEditorServerChanged(edited, { text: "theirs", revision: r2 });
    expect(kept).toBe(edited);
    // The stale base revision is what makes the next write a conflict.
    expect(vaultEditorSaveRequest(kept)?.baseRevision).toBe(r1);
  });

  it("ignores a re-read of the revision it already has", () => {
    expect(vaultEditorServerChanged(opened, { text: "one", revision: r1 })).toBe(opened);
  });
});
