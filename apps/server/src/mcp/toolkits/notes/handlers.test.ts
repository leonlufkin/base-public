import { describe, expect, it } from "@effect/vitest";
import {
  type AuthMcpClientAccess,
  EnvironmentId,
  type ProviderInteractionMode,
  ProviderInstanceId,
  type RuntimeMode,
  ThreadId,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";
import type { Tool } from "effect/ai";

import * as NotesService from "../../../baseNotes/NotesService.ts";
import {
  NOTE_A,
  TEST_NOW_MS,
  layerNotesTest,
  note,
} from "../../../baseNotes/notes.testFixtures.ts";
import * as ThreadManagement from "../../../orchestration-v2/ThreadManagementService.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import { liveThreadShell } from "../../McpToolAccess.testkit.ts";
import * as NotesHandlers from "./handlers.ts";
import { NotesToolkit } from "./tools.ts";

const threadId = ThreadId.make("thread:notes-tools");

type NotesTools = (typeof NotesToolkit)["tools"];

/** Who calls: an agent in a thread the app launched, or an outside client approved with `client`. */
type Caller =
  | {
      readonly thread: {
        readonly runtimeMode?: RuntimeMode;
        readonly interactionMode?: ProviderInteractionMode;
      };
    }
  | { readonly client: AuthMcpClientAccess };

/**
 * Runs `use` as `caller` against a fresh library holding the fixture note at
 * revision 1. `call` runs one tool and returns what the caller gets back,
 * failure included.
 */
const withNotesTools = <A, E, R>(
  caller: Caller,
  use: (
    call: <Name extends keyof NotesTools>(
      name: Name,
      params: Tool.ParametersEncoded<NotesTools[Name]>,
    ) => Effect.Effect<unknown, never, Tool.HandlerServices<NotesTools[Name]>>,
    notes: NotesService.NotesService["Service"],
  ) => Effect.Effect<A, E, R>,
) => {
  const layerDependencies = Layer.mergeAll(
    layerNotesTest(),
    Layer.mock(ThreadManagement.ThreadManagementService)({
      getThreadShell: (id) =>
        Effect.succeed(liveThreadShell(id, "thread" in caller ? caller.thread : {})),
    }),
    Layer.succeed(McpInvocationContext.McpInvocationContext, {
      environmentId: EnvironmentId.make("environment:notes-tools"),
      requestNamespace: "provider:notes-tools",
      thread:
        "thread" in caller
          ? {
              threadId,
              providerSessionId: "provider:notes-tools",
              providerInstanceId: ProviderInstanceId.make("codex"),
            }
          : undefined,
      client:
        "client" in caller
          ? { sessionId: "session:notes-tools", label: "Outside agent", access: caller.client }
          : undefined,
      capabilities: new Set(["orchestration" as const]),
      issuedAt: 0,
    }),
  );
  return Effect.gen(function* () {
    yield* TestClock.setTime(TEST_NOW_MS);
    const notes = yield* NotesService.NotesService;
    yield* notes.put({ note: note(), baseRevision: 0 });
    const toolkit = yield* NotesToolkit;
    return yield* use(
      (name, params) =>
        toolkit.handle(name, params).pipe(
          Stream.unwrap,
          Stream.runCollect,
          Effect.map((results) => results.at(-1)?.result),
          Effect.orDie,
        ),
      notes,
    );
  }).pipe(
    Effect.provide(
      McpToolAccess.HandlersLayer.layer(NotesHandlers.layer).pipe(
        Layer.provideMerge(layerDependencies),
      ),
    ),
  );
};

const rewrite = { noteId: NOTE_A, revision: 1, text: "Rewritten by the agent." };

describe("notes MCP tools", () => {
  it.effect("list, read and rewrite a note for an agent in a thread", () =>
    withNotesTools({ thread: {} }, (call, notes) =>
      Effect.gen(function* () {
        expect(yield* call("notes_list", {})).toMatchObject({ total: 1, notes: [{ id: NOTE_A }] });
        expect(yield* call("notes_read", { noteId: NOTE_A })).toMatchObject({
          noteId: NOTE_A,
          revision: 1,
          text: "Typed **text**.",
          truncated: false,
        });

        expect(yield* call("notes_write_text", rewrite)).toEqual({ noteId: NOTE_A, revision: 2 });
        expect((yield* notes.get({ noteId: NOTE_A })).note).toMatchObject({
          revision: 2,
          text: "Rewritten by the agent.",
          device: "Agent",
        });
        // The revision it read no longer names the note.
        expect(yield* call("notes_write_text", rewrite)).toMatchObject({
          code: "invalid_request",
        });
      }),
    ),
  );

  it.effect("refuse to replace a note's text for a caller that plans or needs approval", () =>
    Effect.gen(function* () {
      const cannotEdit: ReadonlyArray<Caller> = [
        { thread: { interactionMode: "plan" } },
        { thread: { runtimeMode: "approval-required" } },
        { client: "approval-required" },
      ];
      for (const caller of cannotEdit) {
        yield* withNotesTools(caller, (call, notes) =>
          Effect.gen(function* () {
            expect(yield* call("notes_write_text", rewrite)).toMatchObject({
              code: "capability_denied",
              message: expect.stringContaining("notes_write_text"),
            });
            expect((yield* notes.get({ noteId: NOTE_A })).note).toMatchObject({
              revision: 1,
              text: "Typed **text**.",
            });
            // It still reads the note it may not change.
            expect(yield* call("notes_read", { noteId: NOTE_A })).toMatchObject({ revision: 1 });
          }),
        );
      }

      // A caller whose own edits need no approval writes.
      yield* withNotesTools({ thread: { runtimeMode: "auto-accept-edits" } }, (call) =>
        Effect.gen(function* () {
          expect(yield* call("notes_write_text", rewrite)).toEqual({
            noteId: NOTE_A,
            revision: 2,
          });
        }),
      );
    }),
  );

  it.effect("keep the note library from an outside client approved as read-only", () =>
    Effect.gen(function* () {
      yield* withNotesTools({ client: "read-only" }, (call) =>
        Effect.gen(function* () {
          expect(yield* call("notes_list", {})).toMatchObject({ code: "capability_denied" });
          expect(yield* call("notes_read", { noteId: NOTE_A })).toMatchObject({
            code: "capability_denied",
          });
          expect(yield* call("notes_write_text", rewrite)).toMatchObject({
            code: "capability_denied",
          });
        }),
      );

      // A client approved to change things reads the library as a thread does.
      yield* withNotesTools({ client: "full-access" }, (call) =>
        Effect.gen(function* () {
          expect(yield* call("notes_list", {})).toMatchObject({ total: 1 });
          expect(yield* call("notes_read", { noteId: NOTE_A })).toMatchObject({
            noteId: NOTE_A,
            revision: 1,
          });
        }),
      );
    }),
  );
});
