import { NoteId, type NotesError, OrchestratorMcpFailure } from "@t3tools/contracts";
import { noteRecognizedText } from "@t3tools/shared/baseNotes";
import * as Clock from "effect/Clock";
import * as Crypto from "effect/Crypto";
import * as Effect from "effect/Effect";

import { noteTimestampAt, orderedNotePages } from "../../../baseNotes/noteRules.ts";
import * as NotesService from "../../../baseNotes/NotesService.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import { loadCaller } from "../../threadAccess.ts";
import { NOTES_READ_TEXT_LIMIT, NotesToolkit } from "./tools.ts";

const DEFAULT_LIST_LIMIT = 50;
/** The `device` of a revision an agent commits. */
const AGENT_DEVICE = "Agent";

// Every notes error message is written by the server and names no stored content.
const toFailure = (error: NotesError) =>
  new OrchestratorMcpFailure({
    code:
      error.code === "storage_failed" || error.code === "vault_unavailable"
        ? "orchestration_error"
        : "invalid_request",
    message: error.code === "not_found" ? "The note was not found." : error.message,
  });

const cut = (text: string) => Array.from(text).slice(0, NOTES_READ_TEXT_LIMIT).join("");

/**
 * A note's typed text is the owner's, and only its last revision is kept, so a
 * caller whose own edits wait for approval, or that is only planning, may not
 * mutate it through these tools.
 */
const requireEditingCaller = (toolName: string) =>
  loadCaller().pipe(
    Effect.flatMap(({ limits }) =>
      limits.runtimeMode === "approval-required" || limits.interactionMode === "plan"
        ? Effect.fail(
            new OrchestratorMcpFailure({
              code: "capability_denied",
              message: `${toolName} edits a note. This caller is planning or needs approval for edits, so it cannot.`,
            }),
          )
        : Effect.void,
    ),
  );

// The two reading tools are declared `writes` for whom that declaration
// refuses: an outside client approved as read-only. The note library is the
// owner's own writing, which that approval does not cover, and `notes_read`
// saves the note on this machine. Threads the app launched pass.
export const layer = McpToolAccess.toLayer(NotesToolkit, {
  notes_list: McpToolAccess.writes((input) =>
    Effect.gen(function* () {
      const notes = yield* NotesService.NotesService;
      const all = (yield* notes.list().pipe(Effect.mapError(toFailure))).notes;
      const offset = input.offset ?? 0;
      return {
        notes: all.slice(offset, offset + (input.limit ?? DEFAULT_LIST_LIMIT)),
        total: all.length,
      };
    }),
  ),
  notes_read: McpToolAccess.writes((input) =>
    Effect.gen(function* () {
      const notes = yield* NotesService.NotesService;
      const { note, directory, noteFile, pageFiles } = yield* notes
        .materialize({ noteId: input.noteId })
        .pipe(Effect.mapError(toFailure));
      const text = cut(note.text);
      const recognized = noteRecognizedText({ pages: orderedNotePages(note) });
      const recognizedText = cut(recognized);
      return {
        noteId: note.id,
        title: note.title,
        revision: note.revision,
        updated: note.updated,
        directory,
        noteFile,
        pageFiles,
        text,
        recognizedText,
        truncated: text.length < note.text.length || recognizedText.length < recognized.length,
      };
    }),
  ),
  notes_create: McpToolAccess.writes((input) =>
    Effect.gen(function* () {
      yield* requireEditingCaller("notes_create");
      const notes = yield* NotesService.NotesService;
      const crypto = yield* Crypto.Crypto;
      const now = noteTimestampAt(yield* Clock.currentTimeMillis);
      const rawUuid = yield* crypto.randomUUIDv4.pipe(
        Effect.mapError(
          () =>
            new OrchestratorMcpFailure({
              code: "orchestration_error",
              message: "Could not generate note identifier.",
            }),
        ),
      );
      const noteId = NoteId.make(rawUuid.toLowerCase());
      const result = yield* notes
        .put({
          note: {
            id: noteId,
            title: input.title,
            text: input.text ?? "",
            pages: [],
            revision: 1,
            created: now,
            updated: now,
            device: AGENT_DEVICE,
          },
          baseRevision: 0,
        })
        .pipe(Effect.mapError(toFailure));
      if (result.status !== "stored") {
        return yield* new OrchestratorMcpFailure({
          code: "orchestration_error",
          message: "Could not create note.",
        });
      }
      return {
        noteId: result.note.id,
        title: result.note.title,
        revision: result.note.revision,
      };
    }),
  ),
  notes_write_text: McpToolAccess.writes((input) =>
    Effect.gen(function* () {
      yield* requireEditingCaller("notes_write_text");
      const notes = yield* NotesService.NotesService;
      const result = yield* notes
        .writeText({
          noteId: input.noteId,
          baseRevision: input.revision,
          text: input.text,
          device: AGENT_DEVICE,
        })
        .pipe(Effect.mapError(toFailure));
      switch (result.status) {
        case "stored":
          return { noteId: result.note.id, revision: result.note.revision };
        case "conflict":
          return yield* new OrchestratorMcpFailure({
            code: "invalid_request",
            message: `The note is now at revision ${result.note.revision}, not ${input.revision}. Read it again with notes_read, then write.`,
          });
        case "deleted":
          return yield* new OrchestratorMcpFailure({
            code: "invalid_request",
            message: "The note was deleted.",
          });
      }
    }),
  ),
  notes_rename: McpToolAccess.writes((input) =>
    Effect.gen(function* () {
      yield* requireEditingCaller("notes_rename");
      const notes = yield* NotesService.NotesService;
      const existing = yield* notes.get({ noteId: input.noteId }).pipe(Effect.mapError(toFailure));
      if (existing.note === null) {
        return yield* new OrchestratorMcpFailure({
          code: "invalid_request",
          message: "The note was not found.",
        });
      }
      const existingNote = existing.note;
      if (existingNote.revision !== input.revision) {
        return yield* new OrchestratorMcpFailure({
          code: "invalid_request",
          message: `The note is now at revision ${existingNote.revision}, not ${input.revision}. Read it again with notes_read, then rename.`,
        });
      }
      const now = noteTimestampAt(yield* Clock.currentTimeMillis);
      const result = yield* notes
        .put({
          note: {
            ...existingNote,
            title: input.title,
            revision: existingNote.revision + 1,
            updated: now,
            device: AGENT_DEVICE,
          },
          baseRevision: input.revision,
        })
        .pipe(Effect.mapError(toFailure));
      switch (result.status) {
        case "stored":
          return {
            noteId: result.note.id,
            title: result.note.title,
            revision: result.note.revision,
          };
        case "conflict":
          return yield* new OrchestratorMcpFailure({
            code: "invalid_request",
            message: `The note is now at revision ${result.note.revision}, not ${input.revision}. Read it again with notes_read, then rename.`,
          });
        case "deleted":
          return yield* new OrchestratorMcpFailure({
            code: "invalid_request",
            message: "The note was deleted.",
          });
      }
    }),
  ),
  notes_delete: McpToolAccess.writes((input) =>
    Effect.gen(function* () {
      yield* requireEditingCaller("notes_delete");
      const notes = yield* NotesService.NotesService;
      const result = yield* notes
        .delete({
          noteId: input.noteId,
          deletedRevision: input.deletedRevision ?? null,
        })
        .pipe(Effect.mapError(toFailure));
      if (result.status === "kept_newer") {
        return {
          noteId: input.noteId,
          status: "kept_newer" as const,
          currentRevision: result.note.revision,
        };
      }
      return {
        noteId: input.noteId,
        status: "deleted" as const,
      };
    }),
  ),
});
