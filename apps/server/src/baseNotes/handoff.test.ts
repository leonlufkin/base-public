import { describe, expect, it } from "@effect/vitest";
import { type NotesHandoffInput, type NotesHandoffResult, ThreadId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as TestClock from "effect/testing/TestClock";

import { handoffMessage } from "./noteBundle.ts";
import * as NotesService from "./NotesService.ts";
import {
  type FakeThreads,
  HANDOFF_1,
  HANDOFF_2,
  NOTE_A,
  PAGE_1,
  PAGE_2,
  TARGET_DIRECTORY,
  TARGET_PROJECT,
  TEST_NOW_MS,
  digestOf,
  layerNotesTest,
  makeFakeThreads,
  note,
  page,
  pngBytes,
} from "./notes.testFixtures.ts";

const firstImage = pngBytes("page one");
const drawn = note({
  pages: [
    page(PAGE_1, 0, { imageSha256: digestOf(firstImage), recognizedText: "E = mc^2" }),
    page(PAGE_2, 1),
  ],
});
/** The next revision of `drawn`, whose second page shows the first page's render. */
const sameImageTwice = {
  ...drawn,
  revision: 2,
  pages: [drawn.pages[0]!, page(PAGE_2, 1, { imageSha256: digestOf(firstImage) })],
};

const toNewThread: NotesHandoffInput = {
  noteId: NOTE_A,
  handoffId: HANDOFF_1,
  revision: 1,
  instruction: "Check the algebra.",
  target: { type: "new-thread", projectId: TARGET_PROJECT, title: "" },
};

/** Runs against a fresh library holding `drawn` with its page image. */
const withDrawnNote = <A, E>(
  threads: FakeThreads,
  program: Effect.Effect<A, E, NotesService.NotesService | FileSystem.FileSystem | Path.Path>,
  library: { readonly hardLinks?: boolean } = {},
) =>
  Effect.gen(function* () {
    yield* TestClock.setTime(TEST_NOW_MS);
    const notes = yield* NotesService.NotesService;
    yield* notes.put({ note: drawn, baseRevision: 0 });
    yield* notes.putBlob({ noteId: NOTE_A, sha256: digestOf(firstImage), bytes: firstImage });
    return yield* program;
  }).pipe(Effect.provide(layerNotesTest({ threads, ...library })));

describe("NotesService handoff", () => {
  it.effect("materialises the revision and sends one message that points the agent at it", () => {
    const threads = makeFakeThreads();
    return withDrawnNote(
      threads,
      Effect.gen(function* () {
        const notes = yield* NotesService.NotesService;
        const fileSystem = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;

        const result = yield* notes.handoff(toNewThread);
        if (result.status !== "recorded") throw new Error(`unexpected ${result.status}`);
        const { handoff } = result;
        expect(handoff).toMatchObject({
          id: HANDOFF_1,
          noteId: NOTE_A,
          revision: 1,
          created: "2026-11-01T12:00:00.000Z",
          state: "sent",
          error: "",
          session: "thread-1",
          // An unnamed thread is named after the note.
          sessionName: "Free energy",
        });

        const markdown = yield* fileSystem.readFileString(path.join(handoff.bundle, "note.md"));
        expect(markdown).toContain("# Free energy");
        expect(markdown).toContain("Typed **text**.");
        expect(markdown).toContain("![Page 1](pages/page-001.png)");
        expect(markdown).toContain("Recognized handwriting:\n\nE = mc^2");
        expect(markdown).toContain("## Page 2\n\nThis page is empty.");
        expect(
          yield* fileSystem.readFile(path.join(handoff.bundle, "pages", "page-001.png")),
        ).toEqual(Buffer.from(firstImage));
        expect(yield* fileSystem.exists(path.join(handoff.bundle, "pages", "page-002.png"))).toBe(
          false,
        );
        const manifest = JSON.parse(
          yield* fileSystem.readFileString(path.join(handoff.bundle, "manifest.json")),
        );
        expect(manifest).toMatchObject({
          version: 1,
          note_id: NOTE_A,
          revision: 1,
          note: "note.md",
          pages: [
            { number: 1, image: "pages/page-001.png", image_sha256: digestOf(firstImage) },
            { number: 2, image: "", image_sha256: "" },
          ],
        });

        const message = threads.threads.get("thread-1")?.messages.get(HANDOFF_1) ?? "";
        expect(message.startsWith("Check the algebra.\n")).toBe(true);
        expect(message).toContain(handoff.bundle);
        expect(message).toContain(`- ${handoff.bundle}/pages/page-001.png (page 1)`);
        expect(message).toContain("read the page images");
        expect(message).toContain("Typed **text**.");

        // The list shows the note's newest handoff, and the note's history holds it.
        expect((yield* notes.list()).notes[0]?.lastHandoff).toEqual(handoff);
        expect((yield* notes.listHandoffs({ noteId: NOTE_A })).handoffs).toEqual([handoff]);

        const read = yield* notes.materialize({ noteId: NOTE_A });
        expect(read).toMatchObject({
          directory: handoff.bundle,
          noteFile: path.join(handoff.bundle, "note.md"),
          pageFiles: [path.join(handoff.bundle, "pages", "page-001.png")],
          note: drawn,
        });
      }),
    );
  });

  it.effect(
    "repeats nothing for a handoff id it already sent, and refuses the id for another request",
    () => {
      const threads = makeFakeThreads();
      return withDrawnNote(
        threads,
        Effect.gen(function* () {
          const notes = yield* NotesService.NotesService;
          const first = yield* notes.handoff(toNewThread);

          // The note moves on; the handoff that was sent stays what it was.
          yield* notes.put({ note: { ...drawn, revision: 2, text: "Edited." }, baseRevision: 1 });
          expect(yield* notes.handoff(toNewThread)).toEqual(first);
          expect(threads.launches).toBe(1);
          expect(threads.sends).toBe(0);

          const reused = yield* Effect.flip(
            notes.handoff({ ...toNewThread, instruction: "Something else." }),
          );
          expect(reused.code).toBe("invalid_note");
          expect(threads.launches).toBe(1);
        }),
      );
    },
  );

  it.effect("records a failed send and retries it into the thread it already created", () => {
    const threads = makeFakeThreads();
    threads.failSends = 2;
    return withDrawnNote(
      threads,
      Effect.gen(function* () {
        const notes = yield* NotesService.NotesService;

        const failed = yield* notes.handoff(toNewThread);
        expect(failed).toMatchObject({
          status: "recorded",
          handoff: {
            state: "failed",
            error: "The provider is signed out.",
            session: "thread-1",
            sessionName: "Free energy",
          },
        });
        expect((yield* notes.list()).notes[0]?.lastHandoff?.state).toBe("failed");

        // The retry sends into thread-1 instead of launching a second thread.
        const failedAgain = yield* notes.handoff(toNewThread);
        expect(failedAgain).toMatchObject({ handoff: { state: "failed", session: "thread-1" } });
        expect(threads.launches).toBe(1);
        expect(threads.sends).toBe(1);

        const sent = yield* notes.handoff(toNewThread);
        expect(sent).toMatchObject({
          status: "recorded",
          handoff: { state: "sent", error: "", session: "thread-1" },
        });
        expect(threads.launches).toBe(1);
        expect(threads.threads.size).toBe(1);
        expect(threads.threads.get("thread-1")?.messages.size).toBe(1);
        expect((yield* notes.listHandoffs({ noteId: NOTE_A })).handoffs).toHaveLength(1);
      }),
    );
  });

  it.effect("sends to an existing thread and records one that does not exist as failed", () => {
    const threads = makeFakeThreads();
    threads.threads.set("thread-existing", { title: "Paper draft", messages: new Map() });
    return withDrawnNote(
      threads,
      Effect.gen(function* () {
        const notes = yield* NotesService.NotesService;
        const sent = yield* notes.handoff({
          ...toNewThread,
          target: { type: "thread", threadId: ThreadId.make("thread-existing") },
        });
        expect(sent).toMatchObject({
          handoff: { state: "sent", session: "thread-existing", sessionName: "Paper draft" },
        });
        expect(threads.launches).toBe(0);

        yield* TestClock.adjust("1 second");
        const missing = yield* notes.handoff({
          ...toNewThread,
          handoffId: HANDOFF_2,
          target: { type: "thread", threadId: ThreadId.make("thread-gone") },
        });
        expect(missing).toMatchObject({
          handoff: { state: "failed", error: "That thread no longer exists.", session: "" },
        });
        // Newest first.
        expect(
          (yield* notes.listHandoffs({ noteId: NOTE_A })).handoffs.map((handoff) => handoff.id),
        ).toEqual([HANDOFF_2, HANDOFF_1]);
      }),
    );
  });

  it.effect(
    "refuses another revision and a page image that was not uploaded, building nothing",
    () => {
      const threads = makeFakeThreads();
      return withDrawnNote(
        threads,
        Effect.gen(function* () {
          const notes = yield* NotesService.NotesService;
          expect(yield* notes.handoff({ ...toNewThread, revision: 7 })).toEqual({
            status: "revision_mismatch",
            storedRevision: 1,
          });

          const secondImage = digestOf(pngBytes("page two"));
          yield* notes.put({
            note: {
              ...drawn,
              revision: 2,
              pages: [drawn.pages[0]!, page(PAGE_2, 1, { imageSha256: secondImage })],
            },
            baseRevision: 1,
          });
          expect(yield* notes.handoff({ ...toNewThread, revision: 2 })).toEqual({
            status: "missing_blobs",
            missing: [secondImage],
          });
          expect(threads.launches).toBe(0);
          expect((yield* notes.listHandoffs({ noteId: NOTE_A })).handoffs).toEqual([]);
        }),
      );
    },
  );

  it.effect(
    "turns the Swift editor's target into a thread, or a failure naming the directory",
    () => {
      const threads = makeFakeThreads();
      return withDrawnNote(
        threads,
        Effect.gen(function* () {
          const notes = yield* NotesService.NotesService;
          const request = (id: typeof HANDOFF_1, dir: string) => ({
            noteId: NOTE_A,
            request: {
              id,
              revision: 1,
              instruction: "",
              target: { create: { name: "Algebra", agent: "omp" as const, dir, model: "" } },
            },
          });

          const elsewhere = yield* notes.handoffFromDevice(request(HANDOFF_1, "/Users/owner/else"));
          expect(elsewhere).toMatchObject({
            status: "recorded",
            handoff: { state: "failed", session: "" },
          });
          if (elsewhere.status !== "recorded") throw new Error("unexpected");
          expect(elsewhere.handoff.error).toContain("/Users/owner/else");
          expect(threads.launches).toBe(0);

          const sent = yield* notes.handoffFromDevice(request(HANDOFF_2, TARGET_DIRECTORY));
          expect(sent).toMatchObject({
            handoff: { state: "sent", session: "thread-1", sessionName: "Algebra" },
          });
          // No instruction: the agent is still told what to do with the note.
          expect(
            threads.threads
              .get("thread-1")
              ?.messages.get(HANDOFF_2)
              ?.startsWith("Work through this note."),
          ).toBe(true);

          const both = yield* Effect.flip(
            notes.handoffFromDevice({
              noteId: NOTE_A,
              request: {
                id: HANDOFF_1,
                revision: 1,
                instruction: "",
                target: {
                  session: "thread-1",
                  create: request(HANDOFF_1, "/x").request.target.create,
                },
              },
            }),
          );
          expect(both.code).toBe("invalid_note");
        }),
      );
    },
  );

  it.effect("refuses a model name that would reach the provider as an option", () => {
    const threads = makeFakeThreads();
    return withDrawnNote(
      threads,
      Effect.gen(function* () {
        const notes = yield* NotesService.NotesService;
        // The launch trims the name, so the name is judged trimmed.
        const refused = yield* Effect.flip(
          notes.handoffFromDevice({
            noteId: NOTE_A,
            request: {
              id: HANDOFF_1,
              revision: 1,
              instruction: "",
              target: {
                create: {
                  name: "Algebra",
                  agent: "claude",
                  dir: TARGET_DIRECTORY,
                  model: " --dangerously-skip-permissions",
                },
              },
            },
          }),
        );
        expect(refused).toMatchObject({
          code: "invalid_note",
          message: "target.create.model: is not a model name",
        });
        expect(threads.launches).toBe(0);
      }),
    );
  });

  it.effect("holds an image once for all the pages that show it, apart from the stored blob", () =>
    withDrawnNote(
      makeFakeThreads(),
      Effect.gen(function* () {
        const notes = yield* NotesService.NotesService;
        const fileSystem = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        yield* notes.put({ note: sameImageTwice, baseRevision: 1 });

        const read = yield* notes.materialize({ noteId: NOTE_A });
        expect(read.pageFiles).toEqual([
          path.join(read.directory, "pages", "page-001.png"),
          path.join(read.directory, "pages", "page-002.png"),
        ]);
        const blob = path.resolve(read.directory, "..", "..", "blobs", digestOf(firstImage));
        const stored = yield* fileSystem.stat(blob);
        const [first, second] = yield* Effect.forEach(read.pageFiles, (pageFile) =>
          fileSystem.stat(pageFile),
        );
        // One file in the bundle with two names, and it is not the blob.
        expect(Option.getOrThrow(first!.ino)).toBe(Option.getOrThrow(second!.ino));
        expect(Option.getOrNull(first!.nlink)).toBe(2);
        expect(Option.getOrThrow(first!.ino)).not.toBe(Option.getOrThrow(stored.ino));
        expect(Option.getOrNull(stored.nlink)).toBe(1);
        expect(first!.mode & 0o777).toBe(0o600);
        for (const pageFile of read.pageFiles) {
          expect(yield* fileSystem.readFile(pageFile)).toEqual(Buffer.from(firstImage));
        }

        // An agent that draws over its page changes nothing the library stores.
        yield* fileSystem.writeFile(read.pageFiles[0]!, pngBytes("scribbled over"));
        const held = yield* notes.getBlob({ noteId: NOTE_A, sha256: digestOf(firstImage) });
        expect(held).toEqual(Buffer.from(firstImage));
        expect(digestOf(held!)).toBe(digestOf(firstImage));
      }),
    ),
  );

  it.effect("copies the image for each page where the volume cannot link files", () =>
    withDrawnNote(
      makeFakeThreads(),
      Effect.gen(function* () {
        const notes = yield* NotesService.NotesService;
        const fileSystem = yield* FileSystem.FileSystem;
        yield* notes.put({ note: sameImageTwice, baseRevision: 1 });

        const read = yield* notes.materialize({ noteId: NOTE_A });
        expect(read.pageFiles).toHaveLength(2);
        for (const pageFile of read.pageFiles) {
          expect(yield* fileSystem.readFile(pageFile)).toEqual(Buffer.from(firstImage));
          const info = yield* fileSystem.stat(pageFile);
          expect(Option.getOrNull(info.nlink)).toBe(1);
          expect(info.mode & 0o777).toBe(0o600);
        }
      }),
      { hardLinks: false },
    ),
  );

  it.effect(
    "keeps the bundle of a handoff that reached no thread only for the grace period",
    () => {
      const threads = makeFakeThreads();
      threads.threads.set("thread-existing", { title: "Paper draft", messages: new Map() });
      return withDrawnNote(
        threads,
        Effect.gen(function* () {
          const notes = yield* NotesService.NotesService;
          const fileSystem = yield* FileSystem.FileSystem;
          const edited = (revision: number) =>
            notes.put({
              note: { ...drawn, revision, text: `Edit ${revision}.` },
              baseRevision: revision - 1,
            });
          const bundleOf = (result: NotesHandoffResult) => {
            if (result.status !== "recorded") throw new Error(`unexpected ${result.status}`);
            return result.handoff.bundle;
          };

          const delivered = bundleOf(
            yield* notes.handoff({
              ...toNewThread,
              target: { type: "thread", threadId: ThreadId.make("thread-existing") },
            }),
          );
          yield* edited(2);
          const toNowhere: NotesHandoffInput = {
            ...toNewThread,
            handoffId: HANDOFF_2,
            revision: 2,
            target: { type: "thread", threadId: ThreadId.make("thread-gone") },
          };
          const undelivered = bundleOf(yield* notes.handoff(toNowhere));

          yield* TestClock.adjust("23 hours");
          yield* edited(3);
          yield* notes.materialize({ noteId: NOTE_A });
          expect(yield* fileSystem.exists(undelivered)).toBe(true);
          // Trying again hands off the same bundle, which is then in use anew.
          expect(bundleOf(yield* notes.handoff(toNowhere))).toBe(undelivered);

          yield* TestClock.adjust("2 hours");
          yield* edited(4);
          yield* notes.materialize({ noteId: NOTE_A });
          expect(yield* fileSystem.exists(undelivered)).toBe(true);

          yield* TestClock.adjust("23 hours");
          yield* edited(5);
          yield* notes.materialize({ noteId: NOTE_A });
          expect(yield* fileSystem.exists(undelivered)).toBe(false);
          // A thread was told to read this one.
          expect(yield* fileSystem.exists(delivered)).toBe(true);

          // Trying the lost handoff again finds its revision gone, and says so.
          expect(yield* notes.handoff(toNowhere)).toEqual({
            status: "revision_mismatch",
            storedRevision: 5,
          });
        }),
      );
    },
  );
});

describe("handoffMessage", () => {
  const pages = [{ number: 1, image: "pages/page-001.png" }];

  it("cuts a note too long for one message and says where the rest is", () => {
    const message = handoffMessage({
      instruction: "Summarise.",
      directory: "/state/bundle",
      pages,
      markdown: `# Long\n\n${"word ".repeat(2_000)}`,
      maximumLength: 2_000,
    });
    expect(message).not.toBeNull();
    expect(message!.length).toBeLessThanOrEqual(2_000);
    expect(message).toContain("The note is too long for one message.");
    expect(message!.endsWith("[Cut here. The note continues in /state/bundle/note.md.]")).toBe(
      true,
    );
  });

  it("keeps control characters in a note from reaching the thread", () => {
    const message = handoffMessage({
      instruction: "Do\u001b[2Jthis\r\nnow",
      directory: "/state/bundle",
      pages: [],
      markdown: "a\u0007b",
    });
    expect(message).toContain("Do [2Jthis\nnow");
    expect(message).toContain("a b");
    expect(message).not.toContain("Page images");
  });

  it("refuses when the instruction and page list alone do not fit", () => {
    expect(
      handoffMessage({
        instruction: "x".repeat(500),
        directory: "/state/bundle",
        pages,
        markdown: "note",
        maximumLength: 300,
      }),
    ).toBeNull();
  });
});
