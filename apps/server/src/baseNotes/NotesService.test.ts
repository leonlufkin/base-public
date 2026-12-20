import { describe, expect, it } from "@effect/vitest";
import { NOTE_LIMITS, Note, NoteBlobDigest, type NotePage } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Queue from "effect/Queue";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";

import * as ServerConfig from "../config.ts";
import * as NotesService from "./NotesService.ts";
import {
  NOTE_A,
  NOTE_B,
  PAGE_1,
  PAGE_2,
  TEST_NOW_MS,
  digestOf,
  layerNotesTest,
  note,
  page,
  pngBytes,
} from "./notes.testFixtures.ts";

const encodeNote = Schema.encodeSync(Note);
const decodeNote = Schema.decodeUnknownSync(Note);

/** Runs against a fresh library, with the clock at a real date. */
const withNotes = <A, E>(
  program: Effect.Effect<
    A,
    E,
    NotesService.NotesService | ServerConfig.ServerConfig | FileSystem.FileSystem | Path.Path
  >,
) => TestClock.setTime(TEST_NOW_MS).pipe(Effect.andThen(program), Effect.provide(layerNotesTest()));

const noteFilePath = Effect.gen(function* () {
  const config = yield* ServerConfig.ServerConfig;
  const path = yield* Path.Path;
  return path.join(config.stateDir, "base-notes", NOTE_A, "note.json");
});

describe("NotesService", () => {
  it.effect("stores a note as the contract's JSON, privately, and reads the same bytes back", () =>
    withNotes(
      Effect.gen(function* () {
        const notes = yield* NotesService.NotesService;
        const fileSystem = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const written = note({
          pages: [
            page(PAGE_1, 0, {
              paperColor: "cream",
              lineSpacing: 28,
              inkSha256: digestOf(pngBytes("ink")),
              pictures: [
                {
                  id: PAGE_2,
                  sha256: digestOf(pngBytes("picture")),
                  x: 1.5,
                  y: 2,
                  width: 100,
                  height: 50,
                  rotation: 0,
                },
              ],
            }),
          ],
        });

        const stored = yield* notes.put({ note: written, baseRevision: 0 });
        expect(stored.status).toBe("stored");

        const file = yield* noteFilePath;
        const bytes = yield* fileSystem.readFileString(file);
        expect(bytes).toBe(JSON.stringify(encodeNote(written)));
        expect(JSON.parse(bytes).pages[0]).toMatchObject({
          paper_color: "cream",
          line_spacing: 28,
          ink_sha256: digestOf(pngBytes("ink")),
        });
        expect((yield* fileSystem.stat(file)).mode & 0o777).toBe(0o600);
        expect((yield* fileSystem.stat(path.dirname(file))).mode & 0o777).toBe(0o700);

        const read = (yield* notes.get({ noteId: NOTE_A })).note;
        expect(read).toEqual(written);
        expect(JSON.stringify(encodeNote(read!))).toBe(bytes);

        // Repeating the stored revision changes nothing.
        expect((yield* notes.put({ note: written, baseRevision: 0 })).status).toBe("stored");
        expect(yield* fileSystem.readFileString(file)).toBe(bytes);
      }),
    ),
  );

  it.effect("refuses an edit that did not start from the stored revision", () =>
    withNotes(
      Effect.gen(function* () {
        const notes = yield* NotesService.NotesService;
        yield* notes.put({ note: note(), baseRevision: 0 });
        const second = note({ revision: 2, text: "From the iPad." });
        expect((yield* notes.put({ note: second, baseRevision: 1 })).status).toBe("stored");

        // Another device also edited revision 1, and even numbered its edit higher.
        const diverged = yield* notes.put({
          note: note({ revision: 5, text: "From the Mac." }),
          baseRevision: 1,
        });
        expect(diverged).toEqual({ status: "conflict", note: second });

        // The stored revision with other content, and an older revision, are refused too.
        expect(
          (yield* notes.put({ note: note({ revision: 2, text: "Other." }), baseRevision: null }))
            .status,
        ).toBe("conflict");
        expect((yield* notes.put({ note: note(), baseRevision: null })).status).toBe("conflict");
        expect((yield* notes.get({ noteId: NOTE_A })).note).toEqual(second);

        // With no base revision stated, a higher revision replaces the stored one.
        const third = note({ revision: 3, text: "Unchecked." });
        expect((yield* notes.put({ note: third, baseRevision: null })).status).toBe("stored");
      }),
    ),
  );

  it.effect("keeps a deleted note deleted until it is edited after the deletion", () =>
    withNotes(
      Effect.gen(function* () {
        const notes = yield* NotesService.NotesService;
        const fileSystem = yield* FileSystem.FileSystem;
        yield* notes.put({ note: note(), baseRevision: 0 });
        expect(yield* notes.delete({ noteId: NOTE_A, deletedRevision: 1 })).toEqual({
          status: "deleted",
        });
        expect((yield* notes.get({ noteId: NOTE_A })).note).toBeNull();
        expect((yield* notes.list()).notes).toEqual([]);
        expect(yield* fileSystem.exists(yield* noteFilePath)).toBe(false);

        // A device that never heard of the deletion sends its older edit.
        const stale = note({ revision: 4, updated: "2026-11-01T11:59:59.999Z" });
        expect(yield* notes.put({ note: stale, baseRevision: 1 })).toEqual({ status: "deleted" });
        expect((yield* notes.get({ noteId: NOTE_A })).note).toBeNull();

        const revived = note({ revision: 4, updated: "2026-11-01T12:00:00.001Z" });
        expect((yield* notes.put({ note: revived, baseRevision: 1 })).status).toBe("stored");
        expect((yield* notes.get({ noteId: NOTE_A })).note).toEqual(revived);

        // A note the environment never held leaves no record: nothing is
        // stored for an id a client merely names, and its copy can still arrive.
        const path = yield* Path.Path;
        const config = yield* ServerConfig.ServerConfig;
        expect(yield* notes.delete({ noteId: NOTE_B, deletedRevision: null })).toEqual({
          status: "deleted",
        });
        expect(yield* fileSystem.exists(path.join(config.stateDir, "base-notes", NOTE_B))).toBe(
          false,
        );
        expect(
          (yield* notes.put({
            note: note({ id: NOTE_B, updated: "2026-10-01T00:00:00.000Z" }),
            baseRevision: 0,
          })).status,
        ).toBe("stored");
      }),
    ),
  );

  it.effect("keeps a note that was edited since the revision the owner deleted", () =>
    withNotes(
      Effect.gen(function* () {
        const notes = yield* NotesService.NotesService;
        const newer = note({ revision: 3 });
        yield* notes.put({ note: newer, baseRevision: 0 });

        expect(yield* notes.delete({ noteId: NOTE_A, deletedRevision: 2 })).toEqual({
          status: "kept_newer",
          note: newer,
        });
        expect((yield* notes.get({ noteId: NOTE_A })).note).toEqual(newer);

        expect((yield* notes.delete({ noteId: NOTE_A, deletedRevision: 3 })).status).toBe(
          "deleted",
        );
      }),
    ),
  );

  it.effect("lists the blobs a note still needs and stores only verified ones", () =>
    withNotes(
      Effect.gen(function* () {
        const notes = yield* NotesService.NotesService;
        const ink = pngBytes("ink");
        const image = pngBytes("image");
        const picture = pngBytes("picture");
        const written = note({
          pages: [
            page(PAGE_1, 0, {
              inkSha256: digestOf(ink),
              imageSha256: digestOf(image),
              pictures: [
                {
                  id: PAGE_2,
                  sha256: digestOf(picture),
                  x: 0,
                  y: 0,
                  width: 10,
                  height: 10,
                  rotation: 0,
                },
              ],
            }),
          ],
        });
        const stored = yield* notes.put({ note: written, baseRevision: 0 });
        expect(stored).toMatchObject({
          status: "stored",
          missing: [digestOf(ink), digestOf(image), digestOf(picture)],
        });

        yield* notes.putBlob({ noteId: NOTE_A, sha256: digestOf(ink), bytes: ink });
        // Uploading the same blob again is harmless.
        yield* notes.putBlob({ noteId: NOTE_A, sha256: digestOf(ink), bytes: ink });
        expect(yield* notes.put({ note: written, baseRevision: 1 })).toMatchObject({
          missing: [digestOf(image), digestOf(picture)],
        });
        expect(yield* notes.getBlob({ noteId: NOTE_A, sha256: digestOf(ink) })).toEqual(
          Buffer.from(ink),
        );
        expect(yield* notes.getBlob({ noteId: NOTE_A, sha256: digestOf(image) })).toBeNull();

        const mismatch = yield* Effect.flip(
          notes.putBlob({ noteId: NOTE_A, sha256: digestOf(image), bytes: picture }),
        );
        expect(mismatch.code).toBe("blob_mismatch");
        expect(yield* notes.getBlob({ noteId: NOTE_A, sha256: digestOf(image) })).toBeNull();

        const oversize = new Uint8Array(NOTE_LIMITS.maximumBlobBytes + 1);
        const tooLarge = yield* Effect.flip(
          notes.putBlob({
            noteId: NOTE_A,
            sha256: NoteBlobDigest.make("0".repeat(64)),
            bytes: oversize,
          }),
        );
        expect(tooLarge.code).toBe("too_large");

        // A blob belongs to a live note.
        const orphan = yield* Effect.flip(
          notes.putBlob({ noteId: NOTE_B, sha256: digestOf(ink), bytes: ink }),
        );
        expect(orphan.code).toBe("not_found");
      }),
    ),
  );

  it.effect("refuses a note that breaks the contract's limits and stores nothing", () =>
    withNotes(
      Effect.gen(function* () {
        const notes = yield* NotesService.NotesService;
        const refused = (overrides: Parameters<typeof note>[0]) =>
          Effect.flip(notes.put({ note: note(overrides), baseRevision: 0 })).pipe(
            Effect.map((error) => `${error.code} ${error.message}`),
          );

        expect(yield* refused({ title: "two\nlines" })).toBe(
          "invalid_note title: must be one line",
        );
        expect(yield* refused({ updated: "2026-10-31T09:00:00+02:00" })).toContain("updated");
        expect(yield* refused({ text: "x".repeat(NOTE_LIMITS.maximumTextBytes + 1) })).toContain(
          "too_large text",
        );
        expect(yield* refused({ pages: [page(PAGE_1, 0), page(PAGE_1, 1)] })).toContain(
          "pages[1].id",
        );
        expect(yield* refused({ pages: [page(PAGE_1, 0), page(PAGE_2, 0)] })).toContain(
          "pages[1].index",
        );
        expect(yield* refused({ pages: [page(PAGE_1, 0, { width: 0 })] })).toContain(
          "pages[0].width",
        );

        // A backdrop is one of the page's own pictures.
        expect(yield* refused({ pages: [page(PAGE_1, 0, { backdropPictureId: PAGE_2 })] })).toBe(
          "invalid_note pages[0].backdrop_picture_id: names no picture on the page",
        );
        const line = { x: 72, y: 90, width: 400, height: 14 };
        const withLines = (textLines: NotePage["textLines"]) => ({
          pages: [page(PAGE_1, 0, { width: 612, height: 792, textLines })],
        });
        expect(
          yield* refused(
            withLines(Array.from({ length: NOTE_LIMITS.maximumTextLinesPerPage + 1 }, () => line)),
          ),
        ).toContain("too_large pages[0].text_lines");
        expect(yield* refused(withLines([line, { ...line, width: 0 }]))).toContain(
          "invalid_note pages[0].text_lines[1].width",
        );
        expect(yield* refused(withLines([{ ...line, height: -14 }]))).toContain(
          "pages[0].text_lines[0].height",
        );
        expect(yield* refused(withLines([{ ...line, width: Number.POSITIVE_INFINITY }]))).toContain(
          "pages[0].text_lines[0].width",
        );
        expect(yield* refused(withLines([{ ...line, x: Number.NaN }]))).toContain(
          "pages[0].text_lines[0].x",
        );
        expect(yield* refused(withLines([{ ...line, y: Number.NaN }]))).toContain(
          "pages[0].text_lines[0].y",
        );
        // A line may reach a point past the page's edge, and no further.
        expect(yield* refused(withLines([{ ...line, x: -1.5 }]))).toContain(
          "pages[0].text_lines[0].x",
        );
        expect(yield* refused(withLines([{ ...line, x: 213.5 }]))).toContain(
          "pages[0].text_lines[0].x",
        );
        expect(yield* refused(withLines([{ ...line, y: -1.5 }]))).toContain(
          "pages[0].text_lines[0].y",
        );
        expect(yield* refused(withLines([{ ...line, y: 779.5 }]))).toContain(
          "pages[0].text_lines[0].y",
        );
        expect((yield* notes.get({ noteId: NOTE_A })).note).toBeNull();
      }),
    ),
  );

  it.effect("keeps a page's backdrop and text lines, and reads a note without them", () =>
    withNotes(
      Effect.gen(function* () {
        const notes = yield* NotesService.NotesService;
        const fileSystem = yield* FileSystem.FileSystem;
        const textLines = [
          // A point of slack on every side: PDF text boxes are not exact.
          { x: -1, y: -1, width: 614, height: 12.5 },
          { x: 72, y: 90.25, width: 400, height: 14 },
          { x: 72, y: 779, width: 541, height: 14 },
        ];
        const written = note({
          pages: [
            page(PAGE_1, 0, {
              width: 612,
              height: 792,
              pictures: [
                {
                  id: PAGE_2,
                  sha256: digestOf(pngBytes("pdf page")),
                  x: 0,
                  y: 0,
                  width: 612,
                  height: 792,
                  rotation: 0,
                },
              ],
              backdropPictureId: PAGE_2,
              textLines,
            }),
          ],
        });

        expect((yield* notes.put({ note: written, baseRevision: 0 })).status).toBe("stored");
        const bytes = yield* fileSystem.readFileString(yield* noteFilePath);
        const storedPage = JSON.parse(bytes).pages[0];
        expect(storedPage.backdrop_picture_id).toBe(PAGE_2);
        expect(storedPage.text_lines).toEqual(textLines);

        const read = (yield* notes.get({ noteId: NOTE_A })).note;
        expect(read).toEqual(written);
        expect(JSON.stringify(encodeNote(read!))).toBe(bytes);

        // A note written before pages had either field.
        const { backdrop_picture_id: _backdrop, text_lines: _lines, ...olderPage } = storedPage;
        const older = decodeNote({ ...JSON.parse(bytes), pages: [olderPage] });
        expect(older.pages[0]?.backdropPictureId).toBe("");
        expect(older.pages[0]?.textLines).toEqual([]);
        expect(older.pages[0]?.pictures).toEqual(written.pages[0]?.pictures);

        // The schema, not the service, refuses a backdrop that is not an id.
        expect(() =>
          decodeNote({
            ...JSON.parse(bytes),
            pages: [{ ...storedPage, backdrop_picture_id: "../cover" }],
          }),
        ).toThrow();
        expect(() =>
          decodeNote({
            ...JSON.parse(bytes),
            pages: [{ ...storedPage, text_lines: [{ x: 0, y: 0, width: "wide", height: 1 }] }],
          }),
        ).toThrow();
      }),
    ),
  );

  it.effect("lists notes newest edit first with a derived preview, cover and page count", () =>
    withNotes(
      Effect.gen(function* () {
        const notes = yield* NotesService.NotesService;
        const cover = digestOf(pngBytes("cover"));
        yield* notes.put({
          note: note({
            text: "  ",
            pages: [
              // Stored out of reading order: the cover and preview follow `index`.
              page(PAGE_2, 1, {
                recognizedText: "second page",
                imageSha256: digestOf(pngBytes("2")),
              }),
              page(PAGE_1, 0, { recognizedText: "first page", imageSha256: cover }),
            ],
          }),
          baseRevision: 0,
        });
        yield* notes.put({
          note: note({
            id: NOTE_B,
            title: "",
            updated: "2026-10-31T10:00:00.000Z",
            text: "x".repeat(400),
            pages: [],
          }),
          baseRevision: 0,
        });

        const { notes: listed } = yield* notes.list();
        expect(listed.map((summary) => summary.id)).toEqual([NOTE_B, NOTE_A]);
        expect(listed[0]).toMatchObject({
          title: "",
          pageCount: 0,
          previewText: "x".repeat(NOTE_LIMITS.previewCharacters),
          coverImageSha256: "",
          lastHandoff: null,
        });
        expect(listed[1]).toEqual({
          id: NOTE_A,
          title: "Free energy",
          created: "2026-10-30T09:00:00.000Z",
          updated: "2026-10-31T09:00:00.000Z",
          revision: 1,
          device: "iPad",
          pageCount: 2,
          previewText: "first page\nsecond page",
          coverImageSha256: cover,
          lastHandoff: null,
        });
      }),
    ),
  );

  it.effect("sends the list again after every change", () =>
    withNotes(
      Effect.gen(function* () {
        const notes = yield* NotesService.NotesService;
        const lists = yield* Queue.unbounded<ReadonlyArray<string>>();
        yield* notes.subscribeList().pipe(
          Stream.runForEach((list) =>
            Queue.offer(
              lists,
              list.notes.map((summary) => summary.id),
            ),
          ),
          Effect.forkScoped,
        );
        expect(yield* Queue.take(lists)).toEqual([]);

        yield* notes.put({ note: note(), baseRevision: 0 });
        expect(yield* Queue.take(lists)).toEqual([NOTE_A]);

        yield* notes.delete({ noteId: NOTE_A, deletedRevision: null });
        expect(yield* Queue.take(lists)).toEqual([]);
      }).pipe(Effect.scoped),
    ),
  );

  it.effect("grants HTTP access that expires, each level allowing what the ones before it do", () =>
    withNotes(
      Effect.gen(function* () {
        const notes = yield* NotesService.NotesService;
        const tokenOf = (basePath: string) => basePath.slice("/api/base-notes/g/".length);

        const read = yield* notes.createAccessGrant({ access: "read" });
        const write = yield* notes.createAccessGrant({ access: "write" });
        const handoff = yield* notes.createAccessGrant({ access: "handoff" });
        expect(read.basePath.startsWith("/api/base-notes/g/")).toBe(true);
        expect(read.expiresAt).toBe("2026-11-01T13:00:00.000Z");
        expect(handoff).toMatchObject({ access: "handoff", expiresAt: "2026-11-01T13:00:00.000Z" });

        yield* notes.verifyAccessGrant(tokenOf(read.basePath), "read");
        yield* notes.verifyAccessGrant(tokenOf(write.basePath), "read");
        yield* notes.verifyAccessGrant(tokenOf(write.basePath), "write");
        yield* notes.verifyAccessGrant(tokenOf(handoff.basePath), "read");
        yield* notes.verifyAccessGrant(tokenOf(handoff.basePath), "write");
        yield* notes.verifyAccessGrant(tokenOf(handoff.basePath), "handoff");
        expect(
          (yield* Effect.flip(notes.verifyAccessGrant(tokenOf(read.basePath), "write"))).code,
        ).toBe("access_denied");
        expect(
          (yield* Effect.flip(notes.verifyAccessGrant(tokenOf(read.basePath), "handoff"))).code,
        ).toBe("access_denied");
        expect(
          yield* Effect.flip(notes.verifyAccessGrant(tokenOf(write.basePath), "handoff")),
        ).toMatchObject({
          code: "access_denied",
          message: "Handing a note to an agent needs a notes access grant that allows it.",
        });

        // A write grant edited to claim handoff no longer carries a valid signature.
        const [writePayload, writeSignature] = tokenOf(write.basePath).split(".");
        const raised = `${Buffer.from(
          Buffer.from(writePayload!, "base64url").toString().replace('"write"', '"handoff"'),
        ).toString("base64url")}.${writeSignature}`;
        yield* Effect.flip(notes.verifyAccessGrant(raised, "read"));

        // A read grant edited to claim write no longer carries a valid signature.
        const [payload, signature] = tokenOf(read.basePath).split(".");
        const forged = `${Buffer.from(
          Buffer.from(payload!, "base64url").toString().replace('"read"', '"write"'),
        ).toString("base64url")}.${signature}`;
        yield* Effect.flip(notes.verifyAccessGrant(forged, "read"));
        yield* Effect.flip(notes.verifyAccessGrant("not-a-grant", "read"));

        yield* TestClock.adjust("59 minutes");
        yield* notes.verifyAccessGrant(tokenOf(write.basePath), "write");
        yield* TestClock.adjust("1 minute");
        yield* Effect.flip(notes.verifyAccessGrant(tokenOf(write.basePath), "read"));
      }),
    ),
  );

  it.effect("replaces the typed text only from the revision the writer read", () =>
    withNotes(
      Effect.gen(function* () {
        const notes = yield* NotesService.NotesService;
        const original = note({ pages: [page(PAGE_2, 1), page(PAGE_1, 0)] });
        yield* notes.put({ note: original, baseRevision: 0 });

        const written = yield* notes.writeText({
          noteId: NOTE_A,
          baseRevision: 1,
          text: "Rewritten.",
          device: "Agent",
        });
        expect(written).toMatchObject({
          status: "stored",
          note: {
            revision: 2,
            text: "Rewritten.",
            device: "Agent",
            updated: "2026-11-01T12:00:00.000Z",
            pages: original.pages,
          },
        });

        const stale = yield* notes.writeText({
          noteId: NOTE_A,
          baseRevision: 1,
          text: "Too late.",
          device: "Agent",
        });
        expect(stale.status).toBe("conflict");
        expect((yield* notes.get({ noteId: NOTE_A })).note?.text).toBe("Rewritten.");
      }),
    ),
  );
});
