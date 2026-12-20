import { NoteId, type Note } from "@t3tools/contracts";
import { strokeFromInput } from "@t3tools/shared/baseInk/edit";
import {
  EMPTY_INK_DOCUMENT,
  serializeInkDocument,
  type InkDocument,
} from "@t3tools/shared/baseInk/format";
import { emptyNotePage } from "@t3tools/shared/baseNotes";
import { describe, expect, it } from "vite-plus/test";

import { docPageFromNote, noteBaselineOf, updateDocPage, type NoteDoc } from "./noteDocument";
import { restoreUnsavedInk } from "./unsavedInkJournal";
import { unsavedInkKey, unsavedInkNoteKey, type UnsavedInkRecord } from "./unsavedInkStore";

const noteId = NoteId.make("11111111-1111-4111-8111-111111111111");

function inkWith(id: string): InkDocument {
  const stroke = strokeFromInput({
    id,
    created: 1,
    pen: { ink: "pen", color: [0, 0, 0, 1], width: 2, pressureSensitive: false },
    points: [
      { x: 10, y: 10, pressure: 0.5, time: 0 },
      { x: 90, y: 50, pressure: 0.5, time: 20 },
    ],
  });
  if (stroke === null) throw new Error("no stroke");
  return { ...EMPTY_INK_DOCUMENT, strokes: [stroke] };
}

const stored = [emptyNotePage({ id: "p1", index: 0 }), emptyNotePage({ id: "p2", index: 1 })];
const note: Note = {
  id: noteId,
  title: "",
  created: "2026-01-01T00:00:00.000Z",
  updated: "2026-01-01T00:00:00.000Z",
  revision: 5,
  device: "iPad",
  text: "",
  pages: stored,
};
const doc: NoteDoc = stored.map((page) =>
  docPageFromNote(page, { type: "ink", document: EMPTY_INK_DOCUMENT }),
);
const baseline = noteBaselineOf(note, doc);
const unsaved = inkWith("33333333-3333-4333-8333-333333333333");

function record(pageId: string, overrides: Partial<UnsavedInkRecord> = {}): UnsavedInkRecord {
  return {
    key: unsavedInkKey("env", noteId, pageId),
    noteKey: unsavedInkNoteKey("env", noteId),
    pageId,
    baseRevision: 5,
    updatedAt: 1,
    index: 0,
    paper: { paper: "grid", paperColor: "cream", width: 768, height: 1024, lineSpacing: 0 },
    ink: serializeInkDocument(unsaved),
    ...overrides,
  };
}

describe("restoreUnsavedInk", () => {
  it("puts ink back on its page", () => {
    const result = restoreUnsavedInk(doc, baseline, [record("p2")]);
    expect(result).toMatchObject({ restored: 1, staleRevision: null, settled: [] });
    expect(result.doc[1]?.ink?.strokes.map((stroke) => stroke.id)).toEqual([
      "33333333-3333-4333-8333-333333333333",
    ]);
    expect(result.doc[0]).toBe(doc[0]);
  });

  it("names the revision of ink the environment has moved on from", () => {
    const result = restoreUnsavedInk(doc, baseline, [record("p1", { baseRevision: 3 })]);
    expect(result).toMatchObject({ restored: 1, staleRevision: 3 });
  });

  it("puts back a page the environment never stored, with its paper", () => {
    const result = restoreUnsavedInk(doc, baseline, [record("p-new", { index: 1 })]);
    expect(result.doc.map((page) => page.id)).toEqual(["p1", "p-new", "p2"]);
    expect(result.doc[1]).toMatchObject({ paper: "grid", paperColor: "cream" });
    expect(result.restored).toBe(1);
  });

  it("settles records the environment already has or that cannot be read", () => {
    const saved = restoreUnsavedInk(doc, baseline, [
      record("p1", { ink: serializeInkDocument(EMPTY_INK_DOCUMENT) }),
      record("p2", { ink: "{not ink" }),
    ]);
    expect(saved).toMatchObject({ restored: 0, settled: ["p1", "p2"] });
    expect(saved.doc).toBe(doc);
  });

  it("leaves a page the owner has drawn on since alone", () => {
    const drawn = updateDocPage(doc, "p1", (page) => ({
      ...page,
      ink: inkWith("44444444-4444-4444-8444-444444444444"),
    }));
    const result = restoreUnsavedInk(drawn, baseline, [record("p1")]);
    expect(result).toMatchObject({ restored: 0, settled: [] });
    expect(result.doc).toBe(drawn);
  });

  it("never draws on a page this editor cannot edit", () => {
    const frozen: NoteDoc = [
      docPageFromNote(stored[0]!, { type: "frozen", kind: "legacy", reason: "old" }),
    ];
    const result = restoreUnsavedInk(frozen, noteBaselineOf(note, frozen), [record("p1")]);
    expect(result).toMatchObject({ restored: 0, settled: ["p1"] });
  });
});
