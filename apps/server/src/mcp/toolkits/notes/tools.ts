import {
  NOTE_LIMITS,
  NOTE_MAXIMUM_REVISION,
  NoteId,
  NoteSummary,
  OrchestratorMcpFailure,
} from "@t3tools/contracts";
import * as Crypto from "effect/Crypto";
import * as Schema from "effect/Schema";
import { Tool, Toolkit } from "effect/ai";

import * as NotesService from "../../../baseNotes/NotesService.ts";
import * as ThreadManagementService from "../../../orchestration-v2/ThreadManagementService.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";

/** Most notes one `notes_list` call returns. */
const NOTES_LIST_PAGE_LIMIT = 200;
/** Most characters of typed or recognized text `notes_read` returns inline; `note.md` holds the rest. */
export const NOTES_READ_TEXT_LIMIT = 60_000;

const NoteRevision = Schema.Int.check(
  Schema.isBetween({ minimum: 0, maximum: NOTE_MAXIMUM_REVISION }),
);

const shared = {
  failure: OrchestratorMcpFailure,
  failureMode: "return" as const,
  dependencies: [
    McpInvocationContext.McpInvocationContext,
    ThreadManagementService.ThreadManagementService,
    NotesService.NotesService,
    Crypto.Crypto,
  ],
};

const NotesListTool = Tool.make("notes_list", {
  ...shared,
  description:
    "List the owner's handwritten and typed notes, newest edit first. Each has a title, a text preview and a page count. Read one with `notes_read`.",
  parameters: Schema.Struct({
    limit: Schema.optional(
      Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: NOTES_LIST_PAGE_LIMIT })).annotate({
        description: "Default 50.",
      }),
    ),
    offset: Schema.optional(Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))),
  }),
  success: Schema.Struct({
    notes: Schema.Array(NoteSummary),
    total: Schema.Int,
  }),
})
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false);

const NotesReadTool = Tool.make("notes_read", {
  ...shared,
  description:
    "Read one note. Saves it on this machine and returns the directory, `note.md`, one PNG per drawn page, the typed text and the recognized handwriting. Read the page images: the handwriting is the note, and its recognized text is only a convenience that misses drawings and misreads words. Keep `revision` for `notes_write_text` or `notes_rename`.",
  parameters: Schema.Struct({ noteId: NoteId }),
  success: Schema.Struct({
    noteId: NoteId,
    title: Schema.String,
    revision: NoteRevision,
    updated: Schema.String,
    directory: Schema.String,
    noteFile: Schema.String,
    pageFiles: Schema.Array(Schema.String).annotate({
      description: "Absolute paths of the page images, in page order. Read them.",
    }),
    text: Schema.String.annotate({ description: "Typed text, Markdown." }),
    recognizedText: Schema.String,
    truncated: Schema.Boolean.annotate({
      description: "True when text or recognizedText was cut here; `noteFile` holds all of it.",
    }),
  }),
})
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false);

const NotesCreateTool = Tool.make("notes_create", {
  ...shared,
  description:
    "Create a new typed Markdown note in the owner's Notes library. Returns the new `noteId` and initial `revision`.",
  parameters: Schema.Struct({
    title: Schema.String.check(Schema.isMaxLength(NOTE_LIMITS.maximumTitleBytes)).annotate({
      description: "One-line title for the note (may be empty).",
    }),
    text: Schema.optional(
      Schema.String.check(Schema.isMaxLength(NOTE_LIMITS.maximumTextBytes)).annotate({
        description: "Initial typed Markdown body (defaults to empty string).",
      }),
    ),
  }),
  success: Schema.Struct({
    noteId: NoteId,
    title: Schema.String,
    revision: NoteRevision,
  }),
}).annotate(Tool.Destructive, false);

const NotesWriteTextTool = Tool.make("notes_write_text", {
  ...shared,
  description:
    "Replace a note's typed Markdown text. Pages and handwriting are untouched. Pass the `revision` from `notes_read`; if the owner edited the note since, this is refused and you read it again.",
  parameters: Schema.Struct({
    noteId: NoteId,
    revision: NoteRevision,
    text: Schema.String.check(Schema.isMaxLength(NOTE_LIMITS.maximumTextBytes)),
  }),
  success: Schema.Struct({ noteId: NoteId, revision: NoteRevision }),
}).annotate(Tool.Destructive, true);

const NotesRenameTool = Tool.make("notes_rename", {
  ...shared,
  description:
    "Rename a note's title while leaving its typed text and handwritten pages untouched. Pass the `revision` from `notes_read`.",
  parameters: Schema.Struct({
    noteId: NoteId,
    revision: NoteRevision,
    title: Schema.String.check(Schema.isMaxLength(NOTE_LIMITS.maximumTitleBytes)),
  }),
  success: Schema.Struct({
    noteId: NoteId,
    title: Schema.String,
    revision: NoteRevision,
  }),
}).annotate(Tool.Destructive, true);

const NotesDeleteTool = Tool.make("notes_delete", {
  ...shared,
  description:
    "Delete a note from the owner's Notes library (leaves a tombstone so syncing devices remove it too). Optionally pass `deletedRevision` to refuse deleting if a newer revision exists.",
  parameters: Schema.Struct({
    noteId: NoteId,
    deletedRevision: Schema.optional(NoteRevision),
  }),
  success: Schema.Struct({
    noteId: NoteId,
    status: Schema.Literals(["deleted", "kept_newer"]),
    currentRevision: Schema.optional(NoteRevision),
  }),
}).annotate(Tool.Destructive, true);

export const NotesToolkit = Toolkit.make(
  NotesListTool,
  NotesReadTool,
  NotesCreateTool,
  NotesWriteTextTool,
  NotesRenameTool,
  NotesDeleteTool,
);
