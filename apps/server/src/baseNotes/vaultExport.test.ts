import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as TestClock from "effect/testing/TestClock";

import * as NotesService from "./NotesService.ts";
import {
  type FakeVault,
  NOTE_A,
  NOTE_B,
  PAGE_1,
  PAGE_2,
  TEST_NOW_MS,
  VAULT_PROJECT,
  digestOf,
  layerNotesTest,
  makeFakeVault,
  note,
  page,
  pngBytes,
} from "./notes.testFixtures.ts";
import { exportFileTitle, isExportOf } from "./vaultExport.ts";

const firstImage = pngBytes("page one");
const drawn = note({
  title: "Free energy: a/b?",
  pages: [page(PAGE_1, 0, { imageSha256: digestOf(firstImage) }), page(PAGE_2, 1)],
});
const exportInput = { noteId: NOTE_A, projectId: VAULT_PROJECT, folder: "ideas" };

const withDrawnNote = <A, E>(
  vault: FakeVault,
  program: Effect.Effect<A, E, NotesService.NotesService>,
) =>
  Effect.gen(function* () {
    yield* TestClock.setTime(TEST_NOW_MS);
    const notes = yield* NotesService.NotesService;
    yield* notes.put({ note: drawn, baseRevision: 0 });
    yield* notes.putBlob({ noteId: NOTE_A, sha256: digestOf(firstImage), bytes: firstImage });
    return yield* program;
  }).pipe(Effect.provide(layerNotesTest({ vault })));

describe("NotesService exportToVault", () => {
  it.effect("writes the note as Markdown with its page images beside it", () => {
    const vault = makeFakeVault();
    return withDrawnNote(
      vault,
      Effect.gen(function* () {
        const notes = yield* NotesService.NotesService;
        const exported = yield* notes.exportToVault(exportInput);

        expect(exported).toEqual({ path: "ideas/Free energy a b.md" });
        expect(vault.notes.get(exported.path)).toBe(
          [
            "---",
            `base_note: ${NOTE_A}`,
            "---",
            "",
            "Typed **text**.",
            "",
            `![Page 1](attachments/${NOTE_A}/page-001.png)`,
            "",
          ].join("\n"),
        );
        expect(vault.attachments.get(`ideas/attachments/${NOTE_A}/page-001.png`)).toEqual(
          firstImage,
        );
        expect(vault.attachments.size).toBe(1);
      }),
    );
  });

  it.effect(
    "replaces its own earlier export, also after the owner moved it or the page changed",
    () => {
      const vault = makeFakeVault();
      return withDrawnNote(
        vault,
        Effect.gen(function* () {
          const notes = yield* NotesService.NotesService;
          const first = yield* notes.exportToVault(exportInput);

          // The owner files the export somewhere else in the vault.
          const moved = "archive/2026/Energy.md";
          vault.notes.set(moved, vault.notes.get(first.path)!);
          vault.notes.delete(first.path);

          const redrawn = pngBytes("page one, redrawn");
          yield* notes.put({
            note: {
              ...drawn,
              revision: 2,
              text: "Second draft.",
              pages: [page(PAGE_1, 0, { imageSha256: digestOf(redrawn) }), page(PAGE_2, 1)],
            },
            baseRevision: 1,
          });
          yield* notes.putBlob({ noteId: NOTE_A, sha256: digestOf(redrawn), bytes: redrawn });

          const second = yield* notes.exportToVault({ ...exportInput, folder: "elsewhere" });
          expect(second).toEqual({ path: moved });
          expect(Array.from(vault.notes.keys())).toEqual([moved]);
          const text = vault.notes.get(moved)!;
          expect(text).toContain("Second draft.");

          // The page's first render was beside the file's first home and stays
          // there; the new one goes beside the file.
          const embedded = `attachments/${NOTE_A}/page-001.png`;
          expect(text).toContain(`![Page 1](${embedded})`);
          expect(vault.attachments.get(`archive/2026/${embedded}`)).toEqual(redrawn);

          // A third export where the old render is in the way gives the new one its own name.
          const again = pngBytes("page one, again");
          yield* notes.put({
            note: {
              ...drawn,
              revision: 3,
              pages: [page(PAGE_1, 0, { imageSha256: digestOf(again) }), page(PAGE_2, 1)],
            },
            baseRevision: 2,
          });
          yield* notes.putBlob({ noteId: NOTE_A, sha256: digestOf(again), bytes: again });
          yield* notes.exportToVault(exportInput);
          const renamed = `attachments/${NOTE_A}/page-001-${digestOf(again).slice(0, 12)}.png`;
          expect(vault.notes.get(moved)).toContain(`![Page 1](${renamed})`);
          expect(vault.attachments.get(`archive/2026/${renamed}`)).toEqual(again);
          expect(vault.attachments.get(`archive/2026/${embedded}`)).toEqual(redrawn);
        }),
      );
    },
  );

  it.effect("never overwrites another file that has the note's name", () => {
    const vault = makeFakeVault();
    vault.notes.set("ideas/Free energy a b.md", "The owner's own note.\n");
    vault.notes.set(
      "ideas/Free energy a b 2.md",
      `---\nbase_note: ${NOTE_B}\n---\n\nAnother note's export.\n`,
    );
    return withDrawnNote(
      vault,
      Effect.gen(function* () {
        const notes = yield* NotesService.NotesService;
        const exported = yield* notes.exportToVault(exportInput);

        expect(exported).toEqual({ path: "ideas/Free energy a b 3.md" });
        expect(vault.notes.get("ideas/Free energy a b.md")).toBe("The owner's own note.\n");
        expect(vault.notes.get("ideas/Free energy a b 2.md")).toContain("Another note's export.");

        // Exporting again finds the file it wrote, not a fourth name.
        expect(yield* notes.exportToVault(exportInput)).toEqual(exported);
        expect(vault.notes.size).toBe(3);
      }),
    );
  });

  it.effect("refuses a folder outside the vault and a note whose page image is missing", () => {
    const vault = makeFakeVault();
    return withDrawnNote(
      vault,
      Effect.gen(function* () {
        const notes = yield* NotesService.NotesService;
        const outside = yield* Effect.flip(
          notes.exportToVault({ ...exportInput, folder: "../elsewhere" }),
        );
        expect(outside).toMatchObject({ _tag: "VaultError", code: "invalid_path" });

        yield* notes.put({
          note: {
            ...drawn,
            revision: 2,
            pages: [page(PAGE_1, 0, { imageSha256: digestOf(pngBytes("never uploaded")) })],
          },
          baseRevision: 1,
        });
        const missing = yield* Effect.flip(notes.exportToVault(exportInput));
        expect(missing).toMatchObject({ _tag: "NotesError", code: "not_found" });
        expect(vault.notes.size).toBe(0);
      }),
    );
  });
});

describe("vault export text", () => {
  it("names the file after the note without characters a path or a link treats specially", () => {
    expect(exportFileTitle({ title: "  ../etc/passwd  " })).toBe("etc passwd");
    expect(exportFileTitle({ title: "[[Link]] #tag | pipe" })).toBe("Link tag pipe");
    expect(exportFileTitle({ title: " \u0000 " })).toBe("Untitled note");
    expect(exportFileTitle({ title: "x".repeat(500) })).toHaveLength(120);
  });

  it("recognises its export by the front matter only", () => {
    expect(isExportOf(`---\ntitle: x\nbase_note: ${NOTE_A}\n---\nbody`, NOTE_A)).toBe(true);
    expect(isExportOf(`---\r\nbase_note: ${NOTE_A}\r\n---\r\nbody`, NOTE_A)).toBe(true);
    expect(isExportOf(`---\nbase_note: ${NOTE_B}\n---\nbody`, NOTE_A)).toBe(false);
    // The marker in the body is something the owner wrote, not an export.
    expect(isExportOf(`A note about\nbase_note: ${NOTE_A}\n`, NOTE_A)).toBe(false);
  });
});
