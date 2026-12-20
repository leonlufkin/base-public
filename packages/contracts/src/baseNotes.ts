import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import { IsoDateTime, NonNegativeInt, ProjectId, ThreadId, TrimmedString } from "./baseSchemas.ts";
import { ModelSelection } from "./modelSelection.ts";

/**
 * Notes: typed Markdown plus handwritten pages.
 *
 * The encoded form of every schema here is the JSON the Swift note editor
 * (`BaseNotes`) reads and writes, snake_case keys included. The server stores
 * that same JSON, so a note never passes through a lossy conversion on its way
 * between an iPad, the environment, and a desktop.
 */

/** Limits the server enforces; clients check them before a request is refused. */
export const NOTE_LIMITS = {
  maximumPages: 200,
  maximumTextBytes: 256 * 1024,
  maximumRecognizedTextBytes: 64 * 1024,
  maximumInstructionBytes: 16 * 1024,
  maximumBlobBytes: 24 * 1024 * 1024,
  maximumPicturesPerPage: 64,
  maximumTextLinesPerPage: 600,
  maximumTitleBytes: 1024,
  previewCharacters: 280,
} as const;

/** The highest revision accepted: every integer up to it survives JSON. */
export const NOTE_MAXIMUM_REVISION = 2 ** 53;

const LOWERCASE_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const SHA256_HEX = /^[0-9a-f]{64}$/;

/** Note, page, picture and handoff identifiers: lowercase UUIDs. They become
    directory names and URL path components, so nothing else is accepted. */
export const NoteId = Schema.String.check(Schema.isPattern(LOWERCASE_UUID)).pipe(
  Schema.brand("NoteId"),
);
export type NoteId = typeof NoteId.Type;

export const NoteHandoffId = Schema.String.check(Schema.isPattern(LOWERCASE_UUID)).pipe(
  Schema.brand("NoteHandoffId"),
);
export type NoteHandoffId = typeof NoteHandoffId.Type;

const NoteElementId = Schema.String.check(Schema.isPattern(LOWERCASE_UUID));

/** An element id, or empty when nothing is named. */
const OptionalNoteElementId = Schema.String.check(
  Schema.isPattern(/^(?:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})?$/),
);

/** SHA-256 of a blob's bytes as lowercase hex. Digests become file names. */
export const NoteBlobDigest = Schema.String.check(Schema.isPattern(SHA256_HEX)).pipe(
  Schema.brand("NoteBlobDigest"),
);
export type NoteBlobDigest = typeof NoteBlobDigest.Type;

/** A digest, or empty when the page has no such blob. */
const OptionalNoteBlobDigest = Schema.String.check(Schema.isPattern(/^(?:[0-9a-f]{64})?$/));

export const NotePaperStyle = Schema.Literals(["blank", "ruled", "grid", "dots"]);
export type NotePaperStyle = typeof NotePaperStyle.Type;

/** Fills this build draws. An unfamiliar name from a newer client is kept and shown as white. */
export const NOTE_PAPER_COLORS = [
  "white",
  "cream",
  "yellow",
  "pink",
  "blue",
  "green",
  "gray",
] as const;
export type NotePaperColor = (typeof NOTE_PAPER_COLORS)[number];

/** A picture placed on a page, under the ink. The file is a content-addressed blob. */
export const NotePagePicture = Schema.Struct({
  id: NoteElementId,
  sha256: NoteBlobDigest,
  /** Frame in page points, origin at the page's top-left corner. */
  x: Schema.Number.pipe(Schema.withDecodingDefault(Effect.succeed(0))),
  y: Schema.Number.pipe(Schema.withDecodingDefault(Effect.succeed(0))),
  width: Schema.Number,
  height: Schema.Number,
  /** Degrees clockwise about the frame's centre. */
  rotation: Schema.Number.pipe(Schema.withDecodingDefault(Effect.succeed(0))),
});
export type NotePagePicture = typeof NotePagePicture.Type;

/**
 * The box of one line of printed text on a page that came from a document, in
 * page points with the origin at the page's top-left corner. A highlighter
 * stroke drawn along a line snaps to its box.
 */
export const NotePageTextLine = Schema.Struct({
  x: Schema.Number,
  y: Schema.Number,
  width: Schema.Number,
  height: Schema.Number,
});
export type NotePageTextLine = typeof NotePageTextLine.Type;

export const NOTE_PAGE_DEFAULT_WIDTH = 768;
export const NOTE_PAGE_DEFAULT_HEIGHT = 1024;

/**
 * One page of a note. Ink, pictures and the page's rendered image live in
 * content-addressed blobs; the page carries their digests.
 *
 * Ink has two representations. `inkSha256` names the open stroke document
 * (`base-ink`, see `@t3tools/shared/baseInk`) every client can draw and edit.
 * `drawingSha256` names PencilKit's own `PKDrawing` data for the same strokes,
 * which only Apple devices can read: it is a cache that spares the iPad a
 * conversion, valid only while it was written together with the ink. A client
 * that edits ink without PencilKit clears `drawingSha256`; a PencilKit client
 * that finds it empty rebuilds its drawing from the ink document.
 */
export const NotePage = Schema.Struct({
  id: NoteElementId,
  index: NonNegativeInt.pipe(Schema.withDecodingDefault(Effect.succeed(0))),
  paper: NotePaperStyle.pipe(Schema.withDecodingDefault(Effect.succeed("blank" as const))),
  paperColor: Schema.String.pipe(Schema.withDecodingDefault(Effect.succeed("white"))),
  width: Schema.Number.pipe(Schema.withDecodingDefault(Effect.succeed(NOTE_PAGE_DEFAULT_WIDTH))),
  height: Schema.Number.pipe(Schema.withDecodingDefault(Effect.succeed(NOTE_PAGE_DEFAULT_HEIGHT))),
  /** Distance between the paper's lines in points; 0 is the paper style's own spacing. */
  lineSpacing: Schema.Number.pipe(Schema.withDecodingDefault(Effect.succeed(0))),
  drawingSha256: OptionalNoteBlobDigest.pipe(Schema.withDecodingDefault(Effect.succeed(""))),
  inkSha256: OptionalNoteBlobDigest.pipe(Schema.withDecodingDefault(Effect.succeed(""))),
  /** PNG render of the whole page, empty for a page with nothing on it. */
  imageSha256: OptionalNoteBlobDigest.pipe(Schema.withDecodingDefault(Effect.succeed(""))),
  /** Handwriting recognition of the page's ink. */
  recognizedText: Schema.String.pipe(Schema.withDecodingDefault(Effect.succeed(""))),
  /** Pictures on the page, bottom first. Ink is drawn over all of them. */
  pictures: Schema.Array(NotePagePicture).pipe(Schema.withDecodingDefault(Effect.succeed([]))),
  /** The picture that is the page itself, as for a page of a PDF: drawn under
      every other picture and never selected, moved or removed on its own.
      Empty when the page has none, otherwise the id of one of `pictures`. */
  backdropPictureId: OptionalNoteElementId.pipe(Schema.withDecodingDefault(Effect.succeed(""))),
  /** Lines of printed text in the backdrop, top to bottom then left to right. */
  textLines: Schema.Array(NotePageTextLine).pipe(Schema.withDecodingDefault(Effect.succeed([]))),
}).pipe(
  Schema.encodeKeys({
    paperColor: "paper_color",
    lineSpacing: "line_spacing",
    drawingSha256: "drawing_sha256",
    inkSha256: "ink_sha256",
    imageSha256: "image_sha256",
    recognizedText: "recognized_text",
    backdropPictureId: "backdrop_picture_id",
    textLines: "text_lines",
  }),
);
export type NotePage = typeof NotePage.Type;

const NoteRevision = Schema.Int.check(
  Schema.isBetween({ minimum: 0, maximum: NOTE_MAXIMUM_REVISION }),
);

/** A notebook: a title, typed Markdown text and handwritten pages. */
export const Note = Schema.Struct({
  id: NoteId,
  title: Schema.String.pipe(Schema.withDecodingDefault(Effect.succeed(""))),
  /** RFC 3339 UTC with millisecond precision. */
  created: IsoDateTime,
  updated: IsoDateTime,
  /** Counts committed edits. The server refuses a write whose base revision is
      not the one it holds, which is how two devices notice they diverged. */
  revision: NoteRevision,
  /** Name of the device that committed this revision. */
  device: Schema.String.pipe(Schema.withDecodingDefault(Effect.succeed(""))),
  /** Typed text, Markdown source. */
  text: Schema.String.pipe(Schema.withDecodingDefault(Effect.succeed(""))),
  pages: Schema.Array(NotePage).pipe(Schema.withDecodingDefault(Effect.succeed([]))),
});
export type Note = typeof Note.Type;

export const NoteHandoffState = Schema.Literals(["sent", "failed"]);
export type NoteHandoffState = typeof NoteHandoffState.Type;

/** One delivery of a note to an agent thread, as the server records it. */
export const NoteHandoff = Schema.Struct({
  id: NoteHandoffId,
  noteId: NoteId,
  revision: NoteRevision,
  created: IsoDateTime,
  state: NoteHandoffState,
  /** The server's reason when `state` is `failed`. */
  error: Schema.String.pipe(Schema.withDecodingDefault(Effect.succeed(""))),
  /** Id of the thread the note went to; empty when none was reached. */
  session: Schema.String.pipe(Schema.withDecodingDefault(Effect.succeed(""))),
  sessionName: Schema.String.pipe(Schema.withDecodingDefault(Effect.succeed(""))),
  /** Directory on the environment's host holding the materialised note. */
  bundle: Schema.String.pipe(Schema.withDecodingDefault(Effect.succeed(""))),
}).pipe(Schema.encodeKeys({ noteId: "note_id", sessionName: "session_name" }));
export type NoteHandoff = typeof NoteHandoff.Type;

/** A note as a list shows it. */
export const NoteSummary = Schema.Struct({
  id: NoteId,
  title: Schema.String,
  created: IsoDateTime,
  updated: IsoDateTime,
  revision: NoteRevision,
  device: Schema.String,
  pageCount: NonNegativeInt,
  previewText: Schema.String,
  coverImageSha256: OptionalNoteBlobDigest,
  lastHandoff: Schema.NullOr(NoteHandoff),
}).pipe(
  Schema.encodeKeys({
    pageCount: "page_count",
    previewText: "preview_text",
    coverImageSha256: "cover_image_sha256",
    lastHandoff: "last_handoff",
  }),
);
export type NoteSummary = typeof NoteSummary.Type;

export const NotesListInput = Schema.Struct({});
export type NotesListInput = typeof NotesListInput.Type;

/** Every note the environment holds, newest edit first. */
export const NotesListResult = Schema.Struct({ notes: Schema.Array(NoteSummary) });
export type NotesListResult = typeof NotesListResult.Type;

export const NotesGetInput = Schema.Struct({ noteId: NoteId });
export type NotesGetInput = typeof NotesGetInput.Type;

export const NotesGetResult = Schema.Struct({
  /** Null when the environment does not hold the note. */
  note: Schema.NullOr(Note),
});
export type NotesGetResult = typeof NotesGetResult.Type;

export const NotesPutInput = Schema.Struct({
  note: Note,
  /** The revision this environment last acknowledged to the writing device, 0
      when it never did. The write is refused when the environment holds any
      other revision. Null writes with no such check. */
  baseRevision: Schema.NullOr(NoteRevision),
});
export type NotesPutInput = typeof NotesPutInput.Type;

export const NotesPutResult = Schema.Union([
  Schema.Struct({
    status: Schema.Literal("stored"),
    note: Note,
    /** Blobs the note references that the environment still needs. */
    missing: Schema.Array(NoteBlobDigest),
  }),
  /** Refused: the environment holds a different version, returned here. */
  Schema.Struct({ status: Schema.Literal("conflict"), note: Note }),
  /** Refused: the note was deleted on the environment after this edit. */
  Schema.Struct({ status: Schema.Literal("deleted") }),
]);
export type NotesPutResult = typeof NotesPutResult.Type;

export const NotesDeleteInput = Schema.Struct({
  noteId: NoteId,
  /** The revision the environment had acknowledged when the owner deleted the
      note; a newer one is kept. Null deletes whatever is held. */
  deletedRevision: Schema.NullOr(NoteRevision),
});
export type NotesDeleteInput = typeof NotesDeleteInput.Type;

export const NotesDeleteResult = Schema.Union([
  Schema.Struct({ status: Schema.Literal("deleted") }),
  /** Refused: the environment holds a newer revision, returned here, and keeps it. */
  Schema.Struct({ status: Schema.Literal("kept_newer"), note: Note }),
]);
export type NotesDeleteResult = typeof NotesDeleteResult.Type;

/**
 * What a notes access grant allows; each level includes the ones before it.
 * `handoff` adds handing a note to an agent thread over HTTP. That starts
 * agent work, so it is issued only to a session that may operate threads.
 */
export const NotesAccess = Schema.Literals(["read", "write", "handoff"]);
export type NotesAccess = typeof NotesAccess.Type;

export const NotesCreateAccessGrantInput = Schema.Struct({ access: NotesAccess });
export type NotesCreateAccessGrantInput = typeof NotesCreateAccessGrantInput.Type;

/**
 * A short-lived bearer credential for the notes HTTP routes, carried in the
 * URL path so a native HTTP client and an `<img>` can use it without headers.
 * `basePath` is server-relative; a note's blob is at
 * `<basePath>/v1/notes/<noteId>/blobs/<sha256>`.
 */
export const NotesAccessGrant = Schema.Struct({
  access: NotesAccess,
  basePath: Schema.String,
  expiresAt: IsoDateTime,
});
export type NotesAccessGrant = typeof NotesAccessGrant.Type;

export const NotesHandoffTarget = Schema.Union([
  Schema.Struct({ type: Schema.Literal("thread"), threadId: ThreadId }),
  Schema.Struct({
    type: Schema.Literal("new-thread"),
    projectId: ProjectId,
    /** Empty names the thread after the note. */
    title: TrimmedString,
    /** Absent uses the environment's default model. */
    modelSelection: Schema.optionalKey(ModelSelection),
  }),
]);
export type NotesHandoffTarget = typeof NotesHandoffTarget.Type;

export const NotesHandoffInput = Schema.Struct({
  noteId: NoteId,
  /** The server is idempotent on this id. */
  handoffId: NoteHandoffId,
  /** The note revision to hand off; the environment must already hold it. */
  revision: NoteRevision,
  instruction: Schema.String,
  target: NotesHandoffTarget,
});
export type NotesHandoffInput = typeof NotesHandoffInput.Type;

export const NotesHandoffResult = Schema.Union([
  /** Recorded; the handoff's `state` is `sent` or `failed`. */
  Schema.Struct({ status: Schema.Literal("recorded"), handoff: NoteHandoff }),
  /** Refused until these blobs are uploaded. */
  Schema.Struct({
    status: Schema.Literal("missing_blobs"),
    missing: Schema.Array(NoteBlobDigest),
  }),
  /** Refused: the environment holds another revision of the note. */
  Schema.Struct({ status: Schema.Literal("revision_mismatch"), storedRevision: NoteRevision }),
]);
export type NotesHandoffResult = typeof NotesHandoffResult.Type;

export const NotesListHandoffsInput = Schema.Struct({ noteId: NoteId });
export type NotesListHandoffsInput = typeof NotesListHandoffsInput.Type;

/** Past handoffs of the note, newest first. */
export const NotesListHandoffsResult = Schema.Struct({ handoffs: Schema.Array(NoteHandoff) });
export type NotesListHandoffsResult = typeof NotesListHandoffsResult.Type;

export const NotesExportToVaultInput = Schema.Struct({
  noteId: NoteId,
  /** A project the environment's settings name as a vault. */
  projectId: ProjectId,
  /** Vault-relative folder for the Markdown file; empty is the vault root. */
  folder: TrimmedString,
});
export type NotesExportToVaultInput = typeof NotesExportToVaultInput.Type;

export const NotesExportToVaultResult = Schema.Struct({
  /** Vault-relative path of the Markdown file written. */
  path: Schema.String,
});
export type NotesExportToVaultResult = typeof NotesExportToVaultResult.Type;

export const NotesErrorCode = Schema.Literals([
  "invalid_note",
  "too_large",
  "not_found",
  "blob_mismatch",
  /** The access grant is invalid, has expired, or does not allow the request. */
  "access_denied",
  "handoff_target_unavailable",
  "vault_unavailable",
  "storage_failed",
]);
export type NotesErrorCode = typeof NotesErrorCode.Type;

export class NotesError extends Schema.TaggedError<NotesError>()("NotesError", {
  code: NotesErrorCode,
  message: Schema.String,
  cause: Schema.optional(Schema.Defect()),
}) {}
