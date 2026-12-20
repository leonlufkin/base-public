import {
  NOTE_LIMITS,
  NOTE_PAGE_DEFAULT_HEIGHT,
  NOTE_PAGE_DEFAULT_WIDTH,
  type Note,
  type NoteId,
  type NotePage,
  type NotePaperStyle,
} from "@t3tools/contracts";

/**
 * Pure helpers on notes that every side needs the same answer from: the
 * server deriving a summary, and each client showing a note it holds.
 */

/** Title shown when the owner has not named the note. */
export function noteDisplayTitle(note: { readonly title: string }): string {
  const trimmed = note.title.trim();
  return trimmed.length === 0 ? "Untitled note" : trimmed;
}

/** Recognized handwriting of every page, in page order. */
export function noteRecognizedText(note: Pick<Note, "pages">): string {
  return note.pages
    .map((page) => page.recognizedText)
    .filter((text) => text.length > 0)
    .join("\n");
}

/** What a list shows under the title: the start of the typed text, or of the
    recognized handwriting when nothing is typed. */
export function notePreviewText(note: Pick<Note, "text" | "pages">): string {
  const typed = note.text.trim();
  const source = typed.length === 0 ? noteRecognizedText(note).trim() : typed;
  return Array.from(source).slice(0, NOTE_LIMITS.previewCharacters).join("");
}

/** Digests of the blobs a page needs to be complete. */
function notePageBlobDigests(page: NotePage): ReadonlyArray<string> {
  return [
    page.drawingSha256,
    page.inkSha256,
    page.imageSha256,
    ...page.pictures.map((picture): string => picture.sha256),
  ].filter((digest) => digest.length > 0);
}

/** Digests of every blob the note references, without duplicates, in page order. */
export function noteBlobDigests(note: Pick<Note, "pages">): ReadonlyArray<string> {
  return [...new Set(note.pages.flatMap(notePageBlobDigests))];
}

/** The note with each page's `index` equal to its position. */
function renumberNotePages(note: Note): Note {
  return { ...note, pages: note.pages.map((page, index) => ({ ...page, index })) };
}

/** RFC 3339 UTC with millisecond precision, the form every note timestamp takes. */
export function noteTimestamp(date: Date): string {
  return date.toISOString();
}

/** An empty page. `id` is a lowercase UUID the caller mints. */
export function emptyNotePage(input: {
  readonly id: string;
  readonly index: number;
  readonly paper?: NotePaperStyle;
  readonly paperColor?: string;
  readonly width?: number;
  readonly height?: number;
  readonly lineSpacing?: number;
}): NotePage {
  return {
    id: input.id,
    index: input.index,
    paper: input.paper ?? "ruled",
    paperColor: input.paperColor ?? "white",
    width: input.width ?? NOTE_PAGE_DEFAULT_WIDTH,
    height: input.height ?? NOTE_PAGE_DEFAULT_HEIGHT,
    lineSpacing: input.lineSpacing ?? 0,
    drawingSha256: "",
    inkSha256: "",
    imageSha256: "",
    recognizedText: "",
    pictures: [],
    backdropPictureId: "",
    textLines: [],
  };
}

/** A new note with one ruled page, at revision 1. Ids are lowercase UUIDs the caller mints. */
export function emptyNote(input: {
  readonly id: NoteId;
  readonly pageId: string;
  readonly device: string;
  readonly now: Date;
  readonly title?: string;
}): Note {
  const timestamp = noteTimestamp(input.now);
  return {
    id: input.id,
    title: input.title ?? "",
    created: timestamp,
    updated: timestamp,
    revision: 1,
    device: input.device,
    text: "",
    pages: [emptyNotePage({ id: input.pageId, index: 0 })],
  };
}

/**
 * The note as its next committed revision: `updated` and `device` are the
 * committing client's, and pages are numbered by position.
 */
export function nextNoteRevision(
  note: Note,
  input: { readonly device: string; readonly now: Date },
): Note {
  return renumberNotePages({
    ...note,
    revision: note.revision + 1,
    updated: noteTimestamp(input.now),
    device: input.device,
  });
}

/** Server-relative URL of a note's blob under an access grant's `basePath`. */
export function noteBlobPath(basePath: string, noteId: NoteId, digest: string): string {
  return `${basePath}/v1/notes/${noteId}/blobs/${digest}`;
}
