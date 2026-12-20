import { NOTE_LIMITS, NoteId, type Note, type NotePage } from "@t3tools/contracts";
import type { InkDocument } from "@t3tools/shared/baseInk/format";
import { emptyNotePage } from "@t3tools/shared/baseNotes";
import { describe, expect, it } from "vite-plus/test";

import {
  conflictCopyTitle,
  deleteDocPage,
  docPageFromNote,
  draftAsNewNote,
  duplicateDocPage,
  emptyDocPage,
  insertDocPageAfter,
  moveDocPage,
  noteBaselineOf,
  noteForSave,
  notePageIsLegacy,
  pageLoosePictures,
  picturesInDrawingOrder,
  planNoteSave,
  sameCommittedEdit,
  truncateUtf8,
  updateDocPage,
  type EditableDocPage,
  type NoteDoc,
} from "./noteDocument";

const DIGEST_A = "a".repeat(64);
const DIGEST_B = "b".repeat(64);
const DIGEST_C = "c".repeat(64);
const DIGEST_D = "d".repeat(64);

function ink(...ids: ReadonlyArray<string>): InkDocument {
  return {
    format: "base-ink",
    version: 1,
    strokes: ids.map((id) => ({ id, ink: "pen", color: [0, 0, 0, 1], created: 0, points: [] })),
  };
}

function storedPage(id: string, overrides: Partial<NotePage> = {}): NotePage {
  return { ...emptyNotePage({ id, index: 0 }), ...overrides };
}

function noteOf(pages: ReadonlyArray<NotePage>): Note {
  return {
    id: NoteId.make("11111111-1111-4111-8111-111111111111"),
    title: "Lecture",
    created: "2026-01-01T00:00:00.000Z",
    updated: "2026-01-02T00:00:00.000Z",
    revision: 3,
    device: "iPad",
    text: "typed",
    pages: pages.map((page, index) => ({ ...page, index })),
  };
}

const firstStored = storedPage("p1", {
  drawingSha256: DIGEST_A,
  inkSha256: DIGEST_B,
  imageSha256: DIGEST_C,
  recognizedText: "hello",
});
const legacyStored = storedPage("p2", { drawingSha256: DIGEST_D, imageSha256: DIGEST_C });
const note = noteOf([firstStored, legacyStored]);
const doc: NoteDoc = [
  docPageFromNote(firstStored, { type: "ink", document: ink("s1") }),
  docPageFromNote(legacyStored, { type: "frozen", kind: "legacy", reason: "old" }),
];
const baseline = noteBaselineOf(note, doc);
const draft = { title: note.title, text: note.text, doc };

function withInk(page: EditableDocPage, document: InkDocument): EditableDocPage {
  return { ...page, ink: document };
}

describe("loading pages", () => {
  it("recognises a page written before ink documents", () => {
    expect(notePageIsLegacy(legacyStored)).toBe(true);
    expect(notePageIsLegacy(firstStored)).toBe(false);
    expect(notePageIsLegacy(storedPage("empty"))).toBe(false);
  });

  it("bounds hostile page numbers and picture counts", () => {
    const hostile = storedPage("p", {
      width: Number.NaN,
      height: 1e9,
      lineSpacing: -4,
      pictures: Array.from({ length: NOTE_LIMITS.maximumPicturesPerPage + 5 }, (_, index) => ({
        id: `picture-${index}`,
        sha256: DIGEST_A as never,
        x: 0,
        y: 0,
        width: 10,
        height: 10,
        rotation: 0,
      })),
    });
    const page = docPageFromNote(hostile, { type: "ink", document: ink() });
    expect(page.width).toBe(768);
    expect(page.height).toBe(4096);
    expect(page.lineSpacing).toBe(0);
    expect(page.pictures).toHaveLength(NOTE_LIMITS.maximumPicturesPerPage);
  });
});

describe("planNoteSave", () => {
  it("finds nothing to write when the draft is what the environment holds", () => {
    const plan = planNoteSave(baseline, draft);
    expect(plan.changed).toBe(false);
    expect(plan.pages.every((page) => !page.writeInk && !page.renderImage)).toBe(true);
  });

  it("renders a page's image again when asked, though nothing on it changed", () => {
    const plan = planNoteSave(baseline, draft, new Set(["p1"]));
    expect(plan.changed).toBe(true);
    expect(plan.pages[0]).toMatchObject({ writeInk: false, renderImage: true });
  });

  it("writes ink and image for a page whose ink changed, and only that page", () => {
    const edited = updateDocPage(doc, "p1", (page) => withInk(page, ink("s1", "s2")));
    const plan = planNoteSave(baseline, { ...draft, doc: edited });
    expect(plan.changed).toBe(true);
    expect(plan.pages.map((page) => [page.writeInk, page.renderImage])).toEqual([
      [true, true],
      [false, false],
    ]);
  });

  it("renders the image again without rewriting ink when only the paper or pictures changed", () => {
    const edited = updateDocPage(doc, "p1", (page) => ({ ...page, paper: "grid" }));
    const plan = planNoteSave(baseline, { ...draft, doc: edited });
    expect(plan.pages[0]).toMatchObject({ writeInk: false, renderImage: true });
  });

  it("is unchanged again after an edit is undone", () => {
    const edited = updateDocPage(doc, "p1", (page) => withInk(page, ink("s1", "s2")));
    const undone = updateDocPage(edited, "p1", (page) => withInk(page, doc[0]!.ink!));
    expect(planNoteSave(baseline, { ...draft, doc: undone }).changed).toBe(false);
  });

  it("treats typed text, the title and page order as changes that write no blobs", () => {
    expect(planNoteSave(baseline, { ...draft, text: "more" }).changed).toBe(true);
    expect(planNoteSave(baseline, { ...draft, title: "Other" }).changed).toBe(true);
    const reordered = planNoteSave(baseline, { ...draft, doc: moveDocPage(doc, 0, 1) });
    expect(reordered.changed).toBe(true);
    expect(reordered.pages.some((page) => page.writeInk || page.renderImage)).toBe(false);
  });

  it("writes everything for a page the environment has never seen", () => {
    const added = insertDocPageAfter(doc, 0, emptyDocPage("p3", ink(), doc[0]));
    const plan = planNoteSave(baseline, { ...draft, doc: added });
    expect(plan.pages[1]).toMatchObject({ base: null, writeInk: true, renderImage: true });
  });

  it("never rewrites a page it cannot edit", () => {
    const plan = planNoteSave(baseline, draft);
    expect(updateDocPage(doc, "p2", (page) => ({ ...page, paper: "dots" }))).toBe(doc);
    expect(plan.pages[1]).toMatchObject({ writeInk: false, renderImage: false });
  });
});

describe("noteForSave", () => {
  it("clears the PencilKit cache and recognised text of a page whose ink was written", () => {
    const edited = updateDocPage(doc, "p1", (page) => withInk(page, ink("s1", "s2")));
    const next = { ...draft, doc: edited };
    const plan = planNoteSave(baseline, next);
    const saved = noteForSave(
      baseline,
      next,
      plan,
      new Map([["p1", { inkSha256: DIGEST_D, imageSha256: DIGEST_A }]]),
    );
    expect(saved.pages[0]).toMatchObject({
      inkSha256: DIGEST_D,
      imageSha256: DIGEST_A,
      drawingSha256: "",
      recognizedText: "",
    });
    expect(saved.revision).toBe(3);
  });

  it("keeps the ink, cache and recognised text of a page that only got a new image", () => {
    const edited = updateDocPage(doc, "p1", (page) => ({ ...page, paperColor: "cream" }));
    const next = { ...draft, doc: edited };
    const saved = noteForSave(
      baseline,
      next,
      planNoteSave(baseline, next),
      new Map([["p1", { inkSha256: "", imageSha256: DIGEST_D }]]),
    );
    expect(saved.pages[0]).toMatchObject({
      paperColor: "cream",
      inkSha256: DIGEST_B,
      drawingSha256: DIGEST_A,
      imageSha256: DIGEST_D,
      recognizedText: "hello",
    });
  });

  it("carries the blobs of a legacy page through unchanged, wherever it moves", () => {
    const next = { ...draft, doc: moveDocPage(doc, 1, 0) };
    const saved = noteForSave(baseline, next, planNoteSave(baseline, next), new Map());
    expect(saved.pages[0]).toMatchObject({
      id: "p2",
      index: 0,
      drawingSha256: DIGEST_D,
      inkSha256: "",
      imageSha256: DIGEST_C,
    });
    expect(saved.pages[1]).toMatchObject({ id: "p1", index: 1, inkSha256: DIGEST_B });
  });

  it("stores a page with nothing on it without blobs", () => {
    const edited = updateDocPage(doc, "p1", (page) => withInk(page, ink()));
    const next = { ...draft, doc: edited };
    const saved = noteForSave(
      baseline,
      next,
      planNoteSave(baseline, next),
      new Map([["p1", { inkSha256: "", imageSha256: "" }]]),
    );
    expect(saved.pages[0]).toMatchObject({ inkSha256: "", imageSha256: "", drawingSha256: "" });
  });
});

describe("page operations", () => {
  it("inserts after a position and refuses past the page limit", () => {
    const added = insertDocPageAfter(doc, 0, emptyDocPage("p3", ink()));
    expect(added.map((page) => page.id)).toEqual(["p1", "p3", "p2"]);
    const full = Array.from({ length: NOTE_LIMITS.maximumPages }, (_, index) =>
      emptyDocPage(`page-${index}`, ink()),
    );
    expect(insertDocPageAfter(full, 0, emptyDocPage("extra", ink()))).toBe(full);
  });

  it("duplicates a page under new identifiers, sharing its ink", () => {
    let counter = 0;
    const copied = duplicateDocPage(doc, "p1", () => `new-${(counter += 1)}`);
    expect(copied.map((page) => page.id)).toEqual(["p1", "new-1", "p2"]);
    expect(copied[1]!.ink).toBe(doc[0]!.ink);
  });

  it("moves, deletes and ignores what does not exist", () => {
    expect(moveDocPage(doc, 0, 1).map((page) => page.id)).toEqual(["p2", "p1"]);
    expect(moveDocPage(doc, 0, 0)).toBe(doc);
    expect(moveDocPage(doc, 7, 0)).toBe(doc);
    expect(deleteDocPage(doc, "p1").map((page) => page.id)).toEqual(["p2"]);
    expect(deleteDocPage(doc, "missing")).toBe(doc);
  });
});

describe("a page with a backdrop", () => {
  const BACKDROP = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
  const PHOTO = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
  const picture = (id: string, sha256: string) => ({
    id,
    sha256: sha256 as never,
    x: 0,
    y: 0,
    width: 612,
    height: 792,
    rotation: 0,
  });
  const textLines = [{ x: 72, y: 90, width: 300, height: 14 }];
  const pdfPage = storedPage("p1", {
    width: 612,
    height: 792,
    pictures: [picture(PHOTO, DIGEST_D), picture(BACKDROP, DIGEST_C)],
    backdropPictureId: BACKDROP,
    textLines,
  });

  it("loads and saves its backdrop and text lines unchanged", () => {
    const page = docPageFromNote(pdfPage, { type: "ink", document: ink() });
    expect(page.backdropPictureId).toBe(BACKDROP);
    expect(page.textLines).toEqual(textLines);
    const stored = noteOf([pdfPage]);
    const baseline = noteBaselineOf(stored, [page]);
    const next = {
      title: stored.title,
      text: stored.text,
      doc: updateDocPage([page], "p1", (entry) => ({ ...entry, paperColor: "cream" })),
    };
    const saved = noteForSave(
      baseline,
      next,
      planNoteSave(baseline, next),
      new Map([["p1", { inkSha256: "", imageSha256: DIGEST_A }]]),
    );
    expect(saved.pages[0]).toMatchObject({ backdropPictureId: BACKDROP, textLines });
  });

  it("keeps a backdrop only when it names one of the page's pictures", () => {
    const page = docPageFromNote(
      { ...pdfPage, backdropPictureId: "dddddddd-dddd-4ddd-8ddd-dddddddddddd" },
      {
        type: "ink",
        document: ink(),
      },
    );
    expect(page.backdropPictureId).toBe("");
  });

  it("draws the backdrop first and never offers it to the picture tools", () => {
    expect(picturesInDrawingOrder(pdfPage).map((entry) => entry.id)).toEqual([BACKDROP, PHOTO]);
    expect(pageLoosePictures(pdfPage).map((entry) => entry.id)).toEqual([PHOTO]);
  });

  it("gives a duplicated page the copy of its backdrop", () => {
    let counter = 0;
    const page = docPageFromNote(pdfPage, { type: "ink", document: ink() });
    const copied = duplicateDocPage([page], "p1", () => `new-${(counter += 1)}`);
    const copy = copied[1]!;
    expect(copy.pictures.map((entry) => entry.id)).toEqual(["new-2", "new-3"]);
    expect(copy.backdropPictureId).toBe("new-3");
    expect(copy.textLines).toEqual(textLines);
  });
});

describe("keeping a refused edit", () => {
  it("titles the copy and stays within the title limit", () => {
    expect(conflictCopyTitle("Lecture")).toBe("Lecture (conflict copy)");
    expect(conflictCopyTitle("  ")).toBe("Untitled note (conflict copy)");
    const long = conflictCopyTitle("é".repeat(2_000));
    expect(new TextEncoder().encode(long).byteLength).toBeLessThanOrEqual(
      NOTE_LIMITS.maximumTitleBytes,
    );
    expect(long.endsWith(" (conflict copy)")).toBe(true);
  });

  it("cuts text on a character boundary", () => {
    expect(truncateUtf8("aé😀", 3)).toBe("aé");
    expect(truncateUtf8("abc", 10)).toBe("abc");
  });

  it("becomes a new note whose every page is written", () => {
    const copy = draftAsNewNote(draft, {
      id: NoteId.make("22222222-2222-4222-8222-222222222222"),
      title: "Lecture (conflict copy)",
      device: "Web",
      now: new Date("2026-03-01T00:00:00.000Z"),
      copyId: (sourceId) => `copy-of-${sourceId}`,
    });
    expect(copy.baseline.note.revision).toBe(0);
    expect(copy.draft.doc.map((page) => page.id)).toEqual(["copy-of-p1", "copy-of-p2"]);
    const plan = planNoteSave(copy.baseline, copy.draft);
    expect(plan.changed).toBe(true);
    expect(plan.pages[0]).toMatchObject({ writeInk: true, renderImage: true });
    // A page that cannot be edited is copied by its blobs, not rewritten.
    expect(plan.pages[1]).toMatchObject({ writeInk: false, renderImage: false });
    const saved = noteForSave(copy.baseline, copy.draft, plan, new Map());
    expect(saved.pages[1]).toMatchObject({ drawingSha256: DIGEST_D, imageSha256: DIGEST_C });
    expect(saved.text).toBe("typed");
  });

  it("tells its own edit, sent again after a lost answer, from another device's", () => {
    const edited = updateDocPage(doc, "p1", (page) => withInk(page, ink("s1", "s2")));
    const next = { ...draft, doc: edited };
    const digests = new Map([["p1", { inkSha256: DIGEST_D, imageSha256: DIGEST_A }]]);
    const sent = {
      ...noteForSave(baseline, next, planNoteSave(baseline, next), digests),
      revision: 4,
      device: "Web",
    };
    const rendered = { ...sent, pages: sent.pages.map((page) => ({ ...page, imageSha256: "" })) };
    expect(sameCommittedEdit(sent, { ...rendered, updated: "2026-05-01T00:00:00.000Z" })).toBe(
      true,
    );
    expect(sameCommittedEdit(sent, { ...sent, device: "iPad" })).toBe(false);
    expect(sameCommittedEdit(sent, { ...sent, text: "other" })).toBe(false);
    expect(
      sameCommittedEdit(sent, {
        ...sent,
        pages: sent.pages.map((page) => ({ ...page, inkSha256: DIGEST_C })),
      }),
    ).toBe(false);
  });
});
