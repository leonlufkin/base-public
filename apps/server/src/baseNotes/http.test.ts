import { describe, expect, it } from "@effect/vitest";
import { NOTE_MAXIMUM_REVISION, Note } from "@t3tools/contracts";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Logger from "effect/Logger";
import * as References from "effect/References";
import * as Schema from "effect/Schema";
import * as TestClock from "effect/testing/TestClock";
import { HttpRouter } from "effect/http";

import { blobContentType, layerNotesRoutes, matchNotesRoute, revisionHeader } from "./http.ts";
import * as NotesService from "./NotesService.ts";
import {
  type FakeThreads,
  HANDOFF_1,
  HANDOFF_2,
  NOTE_A,
  NOTE_B,
  PAGE_1,
  TARGET_DIRECTORY,
  TEST_NOW_MS,
  digestOf,
  layerNotesTest,
  makeFakeThreads,
  note,
  page,
  pngBytes,
} from "./notes.testFixtures.ts";

const encodeNote = Schema.encodeSync(Note);
const image = pngBytes("page one");
const drawn = note({ pages: [page(PAGE_1, 0, { imageSha256: digestOf(image) })] });

interface Answer {
  readonly status: number;
  readonly headers: Headers;
  readonly body: unknown;
}

interface NotesHttp {
  readonly notes: NotesService.NotesService["Service"];
  /** Sends a request the way the Swift client does, under a grant. */
  readonly call: (
    grant: string,
    method: string,
    path: string,
    options?: {
      readonly body?: NonNullable<RequestInit["body"]>;
      readonly headers?: Record<string, string>;
    },
  ) => Effect.Effect<Answer>;
  readonly read: string;
  readonly write: string;
  readonly handoff: string;
}

/**
 * The routes over a fresh library, with one grant of each level. With
 * `accessLog`, the server's HTTP access log is on and each URL it records
 * lands there.
 */
const withRoutes = <A, E>(
  threads: FakeThreads,
  use: (http: NotesHttp) => Effect.Effect<A, E>,
  accessLog?: Array<unknown>,
) =>
  Effect.gen(function* () {
    yield* TestClock.setTime(TEST_NOW_MS);
    const services = yield* Layer.build(layerNotesTest({ threads }));
    const notes = Context.get(services, NotesService.NotesService);
    // Requests run in the handler's own runtime; they must read the test's clock.
    const withClock = Context.add(services, Clock.Clock, yield* Clock.Clock);
    const requestContext =
      accessLog === undefined
        ? withClock
        : Context.add(
            withClock,
            Logger.CurrentLoggers,
            new Set([
              Logger.make(({ fiber }) => {
                accessLog.push(fiber.getRef(References.CurrentLogAnnotations)["http.url"]);
              }),
            ]),
          );
    const { handler, dispose } = HttpRouter.toWebHandler(layerNotesRoutes, {
      disableLogger: accessLog === undefined,
    });
    yield* Effect.addFinalizer(() => Effect.promise(dispose));
    const call: NotesHttp["call"] = (grant, method, path, options) =>
      Effect.promise(async () => {
        const response = await handler(
          new Request(`http://notes.test${grant}/v1${path}`, {
            method,
            ...(options?.body === undefined ? {} : { body: options.body }),
            headers: { "Base-Notes-Version": "2", ...options?.headers },
          }),
          requestContext,
        );
        const json = response.headers.get("content-type")?.includes("application/json") === true;
        return {
          status: response.status,
          headers: response.headers,
          body: json ? await response.json() : new Uint8Array(await response.arrayBuffer()),
        };
      });
    return yield* use({
      notes,
      call,
      read: (yield* notes.createAccessGrant({ access: "read" })).basePath,
      write: (yield* notes.createAccessGrant({ access: "write" })).basePath,
      handoff: (yield* notes.createAccessGrant({ access: "handoff" })).basePath,
    });
  }).pipe(Effect.scoped);

const jsonBody = (value: unknown) => ({
  body: JSON.stringify(value),
  headers: { "Content-Type": "application/json" },
});

describe("notes HTTP routes", () => {
  it.effect("sync a note the way HTTPNotesTransport expects", () =>
    withRoutes(makeFakeThreads(), ({ call, write }) =>
      Effect.gen(function* () {
        expect(yield* call(write, "GET", "/health")).toMatchObject({
          status: 200,
          body: { ok: true, notes: 2 },
        });
        expect(yield* call(write, "GET", "/notes")).toMatchObject({
          status: 200,
          body: { notes: [] },
        });
        expect((yield* call(write, "GET", `/notes/${NOTE_A}`)).status).toBe(404);

        const stored = yield* call(write, "PUT", `/notes/${NOTE_A}`, {
          ...jsonBody(encodeNote(drawn)),
          headers: { "Content-Type": "application/json", "Base-Notes-Base-Revision": "0" },
        });
        // The echo carries every page field, ink_sha256 included: the client
        // reads a dropped field as a server too old to sync with.
        expect(stored).toMatchObject({
          status: 200,
          body: { note: encodeNote(drawn), missing: [digestOf(image)] },
        });
        expect(stored.body).toMatchObject({ note: { pages: [{ ink_sha256: "" }] } });

        expect(
          (yield* call(write, "PUT", `/notes/${NOTE_A}/blobs/${digestOf(image)}`, { body: image }))
            .status,
        ).toBe(200);
        const blob = yield* call(write, "GET", `/notes/${NOTE_A}/blobs/${digestOf(image)}`);
        expect(blob.status).toBe(200);
        expect(blob.body).toEqual(image);
        expect(blob.headers.get("content-type")).toBe("image/png");
        expect(blob.headers.get("cache-control")).toContain("immutable");
        expect((yield* call(write, "GET", `/notes/${NOTE_A}/blobs/${"0".repeat(64)}`)).status).toBe(
          404,
        );

        expect(yield* call(write, "GET", `/notes/${NOTE_A}`)).toMatchObject({
          status: 200,
          body: encodeNote(drawn),
        });
        expect(yield* call(write, "GET", "/notes")).toMatchObject({
          body: {
            notes: [
              {
                id: NOTE_A,
                page_count: 1,
                cover_image_sha256: digestOf(image),
                last_handoff: null,
              },
            ],
          },
        });

        // An edit from a stale base is answered with the stored note.
        const diverged = yield* call(write, "PUT", `/notes/${NOTE_A}`, {
          ...jsonBody(encodeNote({ ...drawn, revision: 3, text: "Diverged." })),
          headers: { "Content-Type": "application/json", "Base-Notes-Base-Revision": "2" },
        });
        expect(diverged).toMatchObject({ status: 409, body: { note: encodeNote(drawn) } });

        // A deletion of an older revision keeps the note and says which.
        const kept = yield* call(write, "DELETE", `/notes/${NOTE_A}`, {
          headers: { "Base-Notes-Deleted-Revision": "0" },
        });
        expect(kept).toMatchObject({ status: 409, body: { note: encodeNote(drawn) } });
        expect(
          (yield* call(write, "DELETE", `/notes/${NOTE_A}`, {
            headers: { "Base-Notes-Deleted-Revision": "1" },
          })).status,
        ).toBe(200);
        expect((yield* call(write, "GET", `/notes/${NOTE_A}`)).status).toBe(404);
        expect((yield* call(write, "GET", `/notes/${NOTE_A}/handoffs`)).status).toBe(404);

        // The same edit arriving after the deletion is gone for good.
        const late = yield* call(write, "PUT", `/notes/${NOTE_A}`, jsonBody(encodeNote(drawn)));
        expect(late.status).toBe(410);
        expect(late.body).toHaveProperty("error");
      }),
    ),
  );

  it.effect("refuse what breaks the contract with a JSON error", () =>
    withRoutes(makeFakeThreads(), ({ call, write }) =>
      Effect.gen(function* () {
        yield* call(write, "PUT", `/notes/${NOTE_A}`, jsonBody(encodeNote(drawn)));

        const wrongBytes = yield* call(write, "PUT", `/notes/${NOTE_A}/blobs/${digestOf(image)}`, {
          body: pngBytes("something else"),
        });
        expect(wrongBytes).toMatchObject({
          status: 400,
          body: { error: "sha256: does not match the uploaded bytes" },
        });

        expect(
          yield* call(write, "PUT", `/notes/${NOTE_A}`, jsonBody(encodeNote(note({ id: NOTE_B })))),
        ).toMatchObject({ status: 400, body: { error: "id: does not match the request path" } });
        expect((yield* call(write, "PUT", `/notes/${NOTE_A}`, { body: "{" })).status).toBe(400);
        expect(
          (yield* call(write, "PUT", `/notes/${NOTE_A}`, jsonBody({ ...encodeNote(drawn), id: 7 })))
            .status,
        ).toBe(400);
        expect(yield* call(write, "GET", "/notes/not-a-note")).toMatchObject({
          status: 400,
          body: { error: "id: must be a lowercase UUID" },
        });
        expect(
          (yield* call(
            write,
            "PUT",
            `/notes/${NOTE_A}`,
            jsonBody(encodeNote(note({ title: "a\nb" }))),
          )).status,
        ).toBe(400);
        // Unknown routes and methods are 404, never 405: the client reads 405 as a host too old.
        expect((yield* call(write, "PATCH", `/notes/${NOTE_A}`)).status).toBe(404);
        expect((yield* call(write, "GET", "/sessions")).status).toBe(404);
      }),
    ),
  );

  it.effect("let a read grant only read, and no grant do nothing", () =>
    withRoutes(makeFakeThreads(), ({ call, notes, read, write }) =>
      Effect.gen(function* () {
        yield* notes.put({ note: drawn, baseRevision: 0 });

        expect((yield* call(read, "GET", `/notes/${NOTE_A}`)).status).toBe(200);
        expect(
          (yield* call(read, "PUT", `/notes/${NOTE_A}`, jsonBody(encodeNote(drawn)))).status,
        ).toBe(403);
        expect((yield* call(read, "DELETE", `/notes/${NOTE_A}`)).status).toBe(403);
        expect(
          (yield* call(read, "POST", `/notes/${NOTE_A}/blobs/${digestOf(image)}`, { body: image }))
            .status,
        ).toBe(403);
        // A browser uploads with POST: the server's CORS policy has no PUT.
        expect(
          (yield* call(write, "POST", `/notes/${NOTE_A}/blobs/${digestOf(image)}`, { body: image }))
            .status,
        ).toBe(200);

        const forged = `${write.slice(0, -4)}AAAA`;
        expect(yield* call(forged, "GET", "/notes")).toMatchObject({
          status: 401,
          body: { error: expect.any(String) },
        });
        expect((yield* call("/api/base-notes/g/nothing", "GET", "/notes")).status).toBe(401);

        yield* TestClock.adjust("61 minutes");
        expect((yield* call(write, "GET", "/notes")).status).toBe(401);
        expect((yield* call(write, "DELETE", `/notes/${NOTE_A}`)).status).toBe(401);
      }),
    ),
  );

  it.effect("hand a note off and answer with the recorded handoff", () => {
    const threads = makeFakeThreads();
    return withRoutes(threads, ({ call, handoff }) =>
      Effect.gen(function* () {
        yield* call(handoff, "PUT", `/notes/${NOTE_A}`, jsonBody(encodeNote(drawn)));
        const request = (id: string, revision: number, dir: string) =>
          jsonBody({
            id,
            revision,
            instruction: "Check this.",
            target: { create: { name: "Algebra", agent: "claude", dir, model: "" } },
          });
        const handoffPath = `/notes/${NOTE_A}/handoff`;

        expect(
          yield* call(handoff, "POST", handoffPath, request(HANDOFF_1, 1, TARGET_DIRECTORY)),
        ).toMatchObject({ status: 409, body: { missing: [digestOf(image)] } });
        expect(
          yield* call(handoff, "POST", handoffPath, request(HANDOFF_1, 4, TARGET_DIRECTORY)),
        ).toMatchObject({ status: 409, body: { revision: 1 } });

        yield* call(handoff, "PUT", `/notes/${NOTE_A}/blobs/${digestOf(image)}`, { body: image });
        const sent = yield* call(
          handoff,
          "POST",
          handoffPath,
          request(HANDOFF_1, 1, TARGET_DIRECTORY),
        );
        expect(sent).toMatchObject({
          status: 200,
          body: {
            handoff: {
              id: HANDOFF_1,
              note_id: NOTE_A,
              revision: 1,
              state: "sent",
              error: "",
              session: "thread-1",
              session_name: "Algebra",
            },
          },
        });

        // A directory that is no project is a handoff recorded as failed.
        const failed = yield* call(
          handoff,
          "POST",
          handoffPath,
          request(HANDOFF_2, 1, "/tmp/nowhere"),
        );
        expect(failed).toMatchObject({
          status: 502,
          body: { handoff: { id: HANDOFF_2, state: "failed", session: "" } },
        });
        expect(failed.body).toMatchObject({ error: expect.stringContaining("/tmp/nowhere") });

        expect(yield* call(handoff, "GET", `/notes/${NOTE_A}/handoffs`)).toMatchObject({
          status: 200,
          body: { handoffs: [{ id: HANDOFF_1 }, { id: HANDOFF_2 }] },
        });
        expect(yield* call(handoff, "GET", "/notes")).toMatchObject({
          body: { notes: [{ last_handoff: { id: HANDOFF_1 } }] },
        });

        expect(
          (yield* call(
            handoff,
            "POST",
            handoffPath,
            jsonBody({ id: HANDOFF_1, revision: 1, instruction: "", target: {} }),
          )).status,
        ).toBe(400);
        expect(threads.launches).toBe(1);
      }),
    );
  });

  it.effect("let only a handoff grant hand a note to an agent", () => {
    const threads = makeFakeThreads();
    return withRoutes(threads, ({ call, notes, read, write, handoff }) =>
      Effect.gen(function* () {
        yield* notes.put({ note: drawn, baseRevision: 0 });
        yield* notes.putBlob({ noteId: NOTE_A, sha256: digestOf(image), bytes: image });
        const handoffPath = `/notes/${NOTE_A}/handoff`;
        const request = jsonBody({
          id: HANDOFF_1,
          revision: 1,
          instruction: "Check this.",
          target: {
            create: { name: "Algebra", agent: "claude", dir: TARGET_DIRECTORY, model: "" },
          },
        });

        // A grant that writes notes was issued without the right to start agent work.
        expect(yield* call(write, "POST", handoffPath, request)).toMatchObject({
          status: 403,
          body: { error: "handing a note to an agent needs a notes access grant that allows it" },
        });
        expect((yield* call(read, "POST", handoffPath, request)).status).toBe(403);
        expect(threads.launches).toBe(0);
        expect((yield* notes.listHandoffs({ noteId: NOTE_A })).handoffs).toEqual([]);

        expect(yield* call(handoff, "POST", handoffPath, request)).toMatchObject({
          status: 200,
          body: { handoff: { id: HANDOFF_1, state: "sent" } },
        });
        expect(threads.launches).toBe(1);

        // A handoff grant does all a write grant does.
        expect(
          (yield* call(handoff, "PUT", `/notes/${NOTE_A}`, {
            ...jsonBody(encodeNote({ ...drawn, revision: 2, text: "Edited." })),
            headers: { "Content-Type": "application/json", "Base-Notes-Base-Revision": "1" },
          })).status,
        ).toBe(200);
        expect((yield* call(handoff, "DELETE", `/notes/${NOTE_A}`)).status).toBe(200);
      }),
    );
  });

  it.effect("refuse a revision header that is not a revision instead of skipping its check", () =>
    withRoutes(makeFakeThreads(), ({ call, notes, write }) =>
      Effect.gen(function* () {
        const second = { ...drawn, revision: 2, text: "From the iPad." };
        yield* notes.put({ note: drawn, baseRevision: 0 });
        yield* notes.put({ note: second, baseRevision: 1 });
        const stale = encodeNote({ ...drawn, revision: 5, text: "From a stale copy." });

        for (const stated of ["Optional(1)", "-1", "null", "1.0", "9007199254740993"]) {
          expect(
            yield* call(write, "PUT", `/notes/${NOTE_A}`, {
              body: JSON.stringify(stale),
              headers: { "Content-Type": "application/json", "Base-Notes-Base-Revision": stated },
            }),
          ).toMatchObject({
            status: 400,
            body: { error: "Base-Notes-Base-Revision: must be a non-negative integer revision" },
          });
          expect(
            yield* call(write, "DELETE", `/notes/${NOTE_A}`, {
              headers: { "Base-Notes-Deleted-Revision": stated },
            }),
          ).toMatchObject({
            status: 400,
            body: { error: "Base-Notes-Deleted-Revision: must be a non-negative integer revision" },
          });
        }
        expect((yield* notes.get({ noteId: NOTE_A })).note).toEqual(second);

        // Only a client that states no revision goes unchecked.
        expect((yield* call(write, "PUT", `/notes/${NOTE_A}`, jsonBody(stale))).status).toBe(200);
        expect((yield* call(write, "DELETE", `/notes/${NOTE_A}`)).status).toBe(200);
      }),
    ),
  );

  it.effect("stay out of the HTTP access log, which records every other URL", () => {
    const accessLog: Array<unknown> = [];
    return withRoutes(
      makeFakeThreads(),
      ({ call, write }) =>
        Effect.gen(function* () {
          expect((yield* call(write, "GET", "/notes")).status).toBe(200);
          expect((yield* call(write, "GET", "/sessions")).status).toBe(404);
          expect((yield* call("/api/base-notes/g/nothing", "GET", "/notes")).status).toBe(401);
          expect(accessLog).toEqual([]);

          // The log is on: a request for anything else is recorded with its path.
          yield* call("/elsewhere", "GET", "/notes");
          expect(accessLog).toEqual(["/elsewhere/v1/notes"]);
        }),
      accessLog,
    );
  });
});

describe("notes HTTP translation", () => {
  it("reads a revision header as absent only when the client sent none", () => {
    expect(revisionHeader(undefined)).toEqual({ type: "absent" });
    expect(revisionHeader("0")).toEqual({ type: "revision", revision: 0 });
    expect(revisionHeader(" 12 ")).toEqual({ type: "revision", revision: 12 });
    expect(revisionHeader("9007199254740992")).toEqual({
      type: "revision",
      revision: NOTE_MAXIMUM_REVISION,
    });
    for (const stated of ["", "-1", "1.5", "Optional(5)", "null", "9007199254740993"]) {
      expect(revisionHeader(stated)).toEqual({ type: "invalid" });
    }
    expect(revisionHeader("99999999999999999999")).toEqual({ type: "invalid" });
  });

  it("matches only the daemon's routes", () => {
    const sha = "a".repeat(64);
    expect(matchNotesRoute("GET", ["notes", NOTE_A, "blobs", sha])).toEqual({
      type: "getBlob",
      noteId: NOTE_A,
      sha256: sha,
    });
    expect(matchNotesRoute("PUT", ["notes", NOTE_A, "blobs", "ABC"])).toEqual({
      type: "problem",
      message: "sha256: must be a lowercase hex SHA-256",
    });
    expect(matchNotesRoute("GET", ["notes", NOTE_A, "blobs", sha, "extra"])).toBeNull();
    expect(matchNotesRoute("GET", ["notes", NOTE_A, "handoff"])).toBeNull();
    expect(matchNotesRoute("POST", ["notes"])).toBeNull();
    expect(matchNotesRoute("GET", ["notes", "..", "blobs", sha])).toMatchObject({
      type: "problem",
    });
  });

  it("serves a blob as an image only when its bytes are one", () => {
    expect(blobContentType(pngBytes("x"))).toBe("image/png");
    expect(blobContentType(new Uint8Array([0xff, 0xd8, 0xff, 0xe0]))).toBe("image/jpeg");
    expect(blobContentType(new TextEncoder().encode("<html>"))).toBe("application/octet-stream");
    expect(blobContentType(new TextEncoder().encode('{"format":"base-ink"}'))).toBe(
      "application/octet-stream",
    );
  });
});
