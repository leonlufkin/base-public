import {
  NOTE_LIMITS,
  Note,
  NoteBlobDigest,
  type NoteHandoff,
  type NoteSummary,
  type NotePage,
  type NotesErrorCode,
} from "@t3tools/contracts";
import { noteBlobDigests, notePreviewText } from "@t3tools/shared/baseNotes";
import * as DateTime from "effect/DateTime";
import * as Schema from "effect/Schema";

/**
 * The rules a note must satisfy beyond its schema, and what the server derives
 * from one. Pure: storage and transports call these and own the I/O.
 */

/** Bounds the contract leaves open. They keep absurd values out of renderers and list rows. */
const MAXIMUM_DEVICE_BYTES = 256;
const MAXIMUM_PAPER_COLOR_BYTES = 64;
const MAXIMUM_PAGE_INDEX = 1 << 20;
const MAXIMUM_EXTENT = 100_000;
const MINIMUM_LINE_SPACING = 4;
const MAXIMUM_LINE_SPACING = 400;
/** How far outside its page a text line's box may reach: PDF text boxes are not exact. */
const TEXT_LINE_SLACK = 1;

const RFC3339_UTC = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?(?:Z|[+-]00:00)$/;
// C0, DEL and C1 controls: nothing a one-line label may carry.
// oxlint-disable-next-line no-control-regex -- the pattern exists to find control characters
const CONTROL_CHARACTER = /[\u0000-\u001f\u007f-\u009f]/;

const utf8 = new TextEncoder();

export function utf8ByteLength(text: string): number {
  return utf8.encode(text).byteLength;
}

export interface NoteProblem {
  readonly code: Extract<NotesErrorCode, "invalid_note" | "too_large">;
  /** Names the offending JSON field, as the wire spells it. */
  readonly message: string;
}

const invalid = (field: string, reason: string): NoteProblem => ({
  code: "invalid_note",
  message: `${field}: ${reason}`,
});

const tooLarge = (field: string, reason: string): NoteProblem => ({
  code: "too_large",
  message: `${field}: ${reason}`,
});

/** Milliseconds since 1970 of a note timestamp, null when it is not RFC 3339 in UTC. */
export function parseNoteTimestamp(value: string): number | null {
  if (!RFC3339_UTC.test(value)) return null;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : null;
}

function isSingleLine(value: string): boolean {
  return !CONTROL_CHARACTER.test(value);
}

function isPositiveExtent(value: number): boolean {
  return Number.isFinite(value) && value > 0 && value <= MAXIMUM_EXTENT;
}

/** The first rule the note breaks, or null. The schema has already checked ids, digests and types. */
export function findNoteProblem(note: Note): NoteProblem | null {
  if (utf8ByteLength(note.title) > NOTE_LIMITS.maximumTitleBytes) {
    return tooLarge("title", `exceeds ${NOTE_LIMITS.maximumTitleBytes} bytes`);
  }
  if (!isSingleLine(note.title)) return invalid("title", "must be one line");
  if (utf8ByteLength(note.device) > MAXIMUM_DEVICE_BYTES) {
    return tooLarge("device", `exceeds ${MAXIMUM_DEVICE_BYTES} bytes`);
  }
  if (!isSingleLine(note.device)) return invalid("device", "must be one line");
  if (parseNoteTimestamp(note.created) === null) {
    return invalid("created", "must be an RFC 3339 timestamp in UTC");
  }
  if (parseNoteTimestamp(note.updated) === null) {
    return invalid("updated", "must be an RFC 3339 timestamp in UTC");
  }
  if (utf8ByteLength(note.text) > NOTE_LIMITS.maximumTextBytes) {
    return tooLarge("text", "exceeds 256 KiB");
  }
  if (note.pages.length > NOTE_LIMITS.maximumPages) {
    return tooLarge("pages", `more than ${NOTE_LIMITS.maximumPages} pages`);
  }
  const pageIds = new Set<string>();
  const pageIndexes = new Set<number>();
  for (const [position, page] of note.pages.entries()) {
    const field = (name: string) => `pages[${position}].${name}`;
    if (pageIds.has(page.id)) return invalid(field("id"), "repeats another page");
    pageIds.add(page.id);
    if (page.index > MAXIMUM_PAGE_INDEX) {
      return invalid(field("index"), `exceeds ${MAXIMUM_PAGE_INDEX}`);
    }
    if (pageIndexes.has(page.index)) return invalid(field("index"), "repeats another page");
    pageIndexes.add(page.index);
    if (
      utf8ByteLength(page.paperColor) > MAXIMUM_PAPER_COLOR_BYTES ||
      !isSingleLine(page.paperColor)
    ) {
      return invalid(field("paper_color"), "is not a paper color name");
    }
    if (!isPositiveExtent(page.width)) {
      return invalid(field("width"), `must be a positive number of at most ${MAXIMUM_EXTENT}`);
    }
    if (!isPositiveExtent(page.height)) {
      return invalid(field("height"), `must be a positive number of at most ${MAXIMUM_EXTENT}`);
    }
    if (
      page.lineSpacing !== 0 &&
      !(page.lineSpacing >= MINIMUM_LINE_SPACING && page.lineSpacing <= MAXIMUM_LINE_SPACING)
    ) {
      return invalid(
        field("line_spacing"),
        `must be 0 or between ${MINIMUM_LINE_SPACING} and ${MAXIMUM_LINE_SPACING}`,
      );
    }
    if (utf8ByteLength(page.recognizedText) > NOTE_LIMITS.maximumRecognizedTextBytes) {
      return tooLarge(field("recognized_text"), "exceeds 64 KiB");
    }
    if (page.pictures.length > NOTE_LIMITS.maximumPicturesPerPage) {
      return tooLarge(
        field("pictures"),
        `more than ${NOTE_LIMITS.maximumPicturesPerPage} pictures`,
      );
    }
    const pictureIds = new Set<string>();
    for (const [picturePosition, picture] of page.pictures.entries()) {
      const part = (name: string) => `pages[${position}].pictures[${picturePosition}].${name}`;
      if (pictureIds.has(picture.id)) return invalid(part("id"), "repeats another picture");
      pictureIds.add(picture.id);
      if (!isPositiveExtent(picture.width)) {
        return invalid(part("width"), "must be a positive number");
      }
      if (!isPositiveExtent(picture.height)) {
        return invalid(part("height"), "must be a positive number");
      }
      for (const [name, value] of [
        ["x", picture.x],
        ["y", picture.y],
        ["rotation", picture.rotation],
      ] as const) {
        if (!Number.isFinite(value) || Math.abs(value) > MAXIMUM_EXTENT) {
          return invalid(part(name), "must be a finite number");
        }
      }
    }
    if (page.backdropPictureId.length > 0 && !pictureIds.has(page.backdropPictureId)) {
      return invalid(field("backdrop_picture_id"), "names no picture on the page");
    }
    if (page.textLines.length > NOTE_LIMITS.maximumTextLinesPerPage) {
      return tooLarge(
        field("text_lines"),
        `more than ${NOTE_LIMITS.maximumTextLinesPerPage} text lines`,
      );
    }
    for (const [linePosition, line] of page.textLines.entries()) {
      const part = (name: string) => `pages[${position}].text_lines[${linePosition}].${name}`;
      if (!isPositiveExtent(line.width)) {
        return invalid(part("width"), "must be a positive number");
      }
      if (!isPositiveExtent(line.height)) {
        return invalid(part("height"), "must be a positive number");
      }
      if (
        !Number.isFinite(line.x) ||
        line.x < -TEXT_LINE_SLACK ||
        line.x + line.width > page.width + TEXT_LINE_SLACK
      ) {
        return invalid(part("x"), "must keep the line inside the page");
      }
      if (
        !Number.isFinite(line.y) ||
        line.y < -TEXT_LINE_SLACK ||
        line.y + line.height > page.height + TEXT_LINE_SLACK
      ) {
        return invalid(part("y"), "must keep the line inside the page");
      }
    }
  }
  return null;
}

const encodeNote = Schema.encodeSync(Note);

/** The note as the file and the wire carry it: the contract's encoding, snake_case keys. */
export function noteJson(note: Note): string {
  return JSON.stringify(encodeNote(note));
}

/** Whether two notes carry the same content. */
export function notesEqual(left: Note, right: Note): boolean {
  return noteJson(left) === noteJson(right);
}

/** The pages in reading order, without disturbing the order the client stored them in. */
export function orderedNotePages(note: Pick<Note, "pages">): ReadonlyArray<NotePage> {
  return note.pages.toSorted((left, right) => left.index - right.index);
}

/** Digests of every blob the note references, in page order. */
export function referencedBlobDigests(note: Pick<Note, "pages">): ReadonlyArray<NoteBlobDigest> {
  return noteBlobDigests(note).map((digest) => NoteBlobDigest.make(digest));
}

/** The note as a list shows it. Everything is derived from the note and its newest handoff. */
export function noteSummary(note: Note, lastHandoff: NoteHandoff | null): NoteSummary {
  const pages = orderedNotePages(note);
  return {
    id: note.id,
    title: note.title,
    created: note.created,
    updated: note.updated,
    revision: note.revision,
    device: note.device,
    pageCount: note.pages.length,
    previewText: notePreviewText({ text: note.text, pages }),
    coverImageSha256: pages.find((page) => page.imageSha256.length > 0)?.imageSha256 ?? "",
    lastHandoff,
  };
}

/** Digests of the page renders the note names, without repeats: what an agent or a vault needs of it. */
export function pageImageDigests(note: Pick<Note, "pages">): ReadonlyArray<NoteBlobDigest> {
  return [
    ...new Set(note.pages.map((page) => page.imageSha256).filter((digest) => digest.length > 0)),
  ].map((digest) => NoteBlobDigest.make(digest));
}

/** The timestamp a note carries for a clock reading: RFC 3339 UTC with milliseconds. */
export function noteTimestampAt(epochMs: number): string {
  return DateTime.formatIso(DateTime.makeUnsafe(epochMs));
}
