import {
  NOTE_LIMITS,
  NoteBlobDigest,
  type Note,
  type NoteId,
  type NotePage,
  type NotesPutResult,
} from "@t3tools/contracts";
import {
  EMPTY_INK_DOCUMENT,
  INK_LIMITS,
  InkFormatError,
  parseInkDocument,
  serializeInkDocument,
  type InkDocument,
} from "@t3tools/shared/baseInk/format";
import { nextNoteRevision } from "@t3tools/shared/baseNotes";

import {
  NoteBlobError,
  getNoteBlob,
  putNoteBlob,
  sha256Hex,
  type NoteBlobBytes,
  type NoteBlobGrant,
} from "./noteBlobs";
import {
  LEGACY_PAGE_REASON,
  docPageFromNote,
  noteBaselineOf,
  noteForSave,
  notePageIsLegacy,
  planNoteSave,
  sameCommittedEdit,
  type DocPage,
  type LoadedPageInk,
  type NoteBaseline,
  type NoteDoc,
  type NoteDraft,
  type PageSaveDigests,
} from "./noteDocument";
import { renderPagePng } from "./notePageRender";
import type { NotePictureCache } from "./notePictureCache";

/**
 * Loading a note from its environment and writing a draft back: the I/O
 * between the editor's in-memory pages and the note's JSON and blobs.
 */

/** A request to the environment that failed. `offline` when it was out of reach rather than refusing. */
export class NoteRequestError extends Error {
  override readonly name = "NoteRequestError";
  readonly offline: boolean;

  constructor(message: string, offline: boolean) {
    super(message);
    this.offline = offline;
  }
}

/** How the editor reaches one environment's notes. Every call rejects with `NoteRequestError` or `NoteBlobError`. */
export interface NoteEnvironmentIo {
  /** Null when the environment does not hold the note. */
  readonly getNote: (noteId: NoteId) => Promise<Note | null>;
  readonly putNote: (note: Note, baseRevision: number) => Promise<NotesPutResult>;
  readonly readGrant: NoteBlobGrant;
  readonly writeGrant: NoteBlobGrant;
  /** The name this client signs revisions with. */
  readonly deviceName: () => string;
}

const BLOB_CONCURRENCY = 6;

async function forEachPooled<T>(
  items: ReadonlyArray<T>,
  work: (item: T, index: number) => Promise<void>,
): Promise<void> {
  let next = 0;
  const lane = async () => {
    while (next < items.length) {
      const index = next;
      next += 1;
      await work(items[index]!, index);
    }
  };
  await Promise.all(Array.from({ length: Math.min(BLOB_CONCURRENCY, items.length) }, lane));
}

async function loadPageInk(
  io: NoteEnvironmentIo,
  noteId: NoteId,
  page: NotePage,
  known: ReadonlyMap<string, InkDocument>,
): Promise<LoadedPageInk> {
  if (notePageIsLegacy(page)) return { type: "frozen", kind: "legacy", reason: LEGACY_PAGE_REASON };
  if (page.inkSha256.length === 0) return { type: "ink", document: EMPTY_INK_DOCUMENT };
  const cached = known.get(page.inkSha256);
  if (cached !== undefined) return { type: "ink", document: cached };
  let bytes: NoteBlobBytes;
  try {
    bytes = await getNoteBlob(io.readGrant, noteId, page.inkSha256, INK_LIMITS.maximumBytes);
  } catch (cause) {
    // A missing or oversized ink document is this page's problem; an
    // unreachable environment is the whole load's.
    if (cause instanceof NoteBlobError && (cause.status === 404 || cause.status === 413)) {
      return {
        type: "frozen",
        kind: "invalid",
        reason: `Its ink could not be read. ${cause.message}`,
      };
    }
    throw cause;
  }
  try {
    return { type: "ink", document: parseInkDocument(bytes) };
  } catch (cause) {
    if (!(cause instanceof InkFormatError)) throw cause;
    return {
      type: "frozen",
      kind: "invalid",
      reason: `Its ink is not a document this editor can read (${cause.message}).`,
    };
  }
}

/**
 * The pages of a stored note with their ink. `known` holds ink documents
 * already parsed, by digest, so reloading a note fetches only what changed.
 */
export async function loadNoteDoc(
  io: NoteEnvironmentIo,
  note: Note,
  known: ReadonlyMap<string, InkDocument>,
): Promise<NoteDoc> {
  const pages = note.pages.slice(0, NOTE_LIMITS.maximumPages);
  const loaded: Array<DocPage> = [];
  await forEachPooled(pages, async (page, index) => {
    loaded[index] = docPageFromNote(page, await loadPageInk(io, note.id, page, known));
  });
  return loaded;
}

/** Ink documents of a baseline by the digest the environment stores them under. */
export function inkByDigest(baseline: NoteBaseline): ReadonlyMap<string, InkDocument> {
  const known = new Map<string, InkDocument>();
  for (const page of baseline.note.pages) {
    const ink = baseline.pages.get(page.id)?.ink;
    if (ink !== null && ink !== undefined && page.inkSha256.length > 0) {
      known.set(page.inkSha256, ink);
    }
  }
  return known;
}

export type NoteWriteOutcome =
  /** The draft is what the environment already holds; nothing was sent. */
  | { readonly type: "unchanged" }
  | {
      readonly type: "stored";
      readonly baseline: NoteBaseline;
      /** Blobs the environment still lacks and this editor could not supply. */
      readonly unresolved: ReadonlyArray<string>;
    }
  | { readonly type: "conflict"; readonly note: Note }
  | { readonly type: "deleted" };

interface NoteWriteInput {
  readonly baseline: NoteBaseline;
  readonly draft: NoteDraft;
  /**
   * The note whose blobs the draft's untouched pictures and frozen pages live
   * under. It differs from the baseline's note when a draft is kept as a new
   * note, and its blobs are then copied across.
   */
  readonly sourceNoteId: NoteId;
  readonly now: Date;
  /** Pages whose image is rendered again though nothing on them changed. */
  readonly rerender?: ReadonlySet<string>;
}

/**
 * Writes a draft: uploads the ink and image of each changed page, then
 * commits the next revision. Rejects when a request fails; the draft is
 * untouched and the call can be repeated.
 */
export async function writeNoteDraft(
  io: NoteEnvironmentIo,
  pictures: NotePictureCache,
  input: NoteWriteInput,
): Promise<NoteWriteOutcome> {
  const { baseline, sourceNoteId } = input;
  let { draft } = input;
  const noteId = baseline.note.id;
  const copying = sourceNoteId !== noteId;
  if (copying) draft = await withCopiedBlobs(io, pictures, draft, sourceNoteId, noteId);
  const plan = planNoteSave(baseline, draft, input.rerender);
  if (!plan.changed) return { type: "unchanged" };

  // What this save uploaded, kept until the environment confirms it has
  // every blob the revision names.
  const written = new Map<string, NoteBlobBytes>();
  const upload = async (bytes: NoteBlobBytes) => {
    const digest = await sha256Hex(bytes);
    await putNoteBlob(io.writeGrant, noteId, digest, bytes);
    written.set(digest, bytes);
    return digest;
  };
  const digests = new Map<string, PageSaveDigests>();
  for (const { page, writeInk, renderImage } of plan.pages) {
    if (page.frozen !== null) continue;
    for (const picture of page.pictures) {
      const held = pictures.held(picture.sha256);
      if (held === undefined) continue;
      await putNoteBlob(io.writeGrant, noteId, picture.sha256, held);
      written.set(picture.sha256, held);
    }
    const hasInk = page.ink.strokes.length > 0;
    digests.set(page.id, {
      inkSha256:
        writeInk && hasInk
          ? await upload(new TextEncoder().encode(serializeInkDocument(page.ink)))
          : "",
      imageSha256:
        renderImage && (hasInk || page.pictures.length > 0)
          ? await upload(await renderPagePng(page, pictures))
          : "",
    });
  }

  const note = nextNoteRevision(noteForSave(baseline, draft, plan, digests), {
    device: io.deviceName(),
    now: input.now,
  });
  const result = await io.putNote(note, baseline.note.revision);
  if (result.status === "deleted") return { type: "deleted" };
  // A write the environment stored but whose answer was lost is refused when
  // it is sent again, with the very note this editor sent.
  if (result.status === "conflict" && !sameCommittedEdit(note, result.note)) {
    return { type: "conflict", note: result.note };
  }
  const unresolved: Array<string> = [];
  for (const digest of result.status === "stored" ? result.missing : []) {
    const bytes = written.get(digest) ?? pictures.held(digest);
    if (bytes === undefined) unresolved.push(digest);
    else await putNoteBlob(io.writeGrant, noteId, digest, bytes);
  }
  for (const digest of written.keys()) pictures.release(digest);
  return { type: "stored", baseline: noteBaselineOf(result.note, draft.doc), unresolved };
}

/**
 * Supplies blobs the environment reports missing for the note it holds: ink
 * documents and added pictures are uploaded again as they were. A page image
 * cannot be reproduced byte for byte, so its page is returned in `rerender`
 * for the next save to render and name anew. `unresolved` are blobs this
 * editor has no way to supply.
 */
export async function supplyMissingBlobs(
  io: NoteEnvironmentIo,
  pictures: NotePictureCache,
  baseline: NoteBaseline,
  missing: ReadonlyArray<string>,
): Promise<{ readonly rerender: ReadonlySet<string>; readonly unresolved: ReadonlyArray<string> }> {
  const wanted = new Set(missing);
  const rerender = new Set<string>();
  const noteId = baseline.note.id;
  for (const stored of baseline.note.pages) {
    const page = baseline.pages.get(stored.id);
    if (page === undefined || page.frozen !== null) continue;
    if (wanted.has(stored.inkSha256)) {
      const bytes = new TextEncoder().encode(serializeInkDocument(page.ink));
      if ((await sha256Hex(bytes)) === stored.inkSha256) {
        await putNoteBlob(io.writeGrant, noteId, stored.inkSha256, bytes);
        wanted.delete(stored.inkSha256);
      }
    }
    if (wanted.has(stored.imageSha256)) {
      rerender.add(stored.id);
      wanted.delete(stored.imageSha256);
    }
    for (const picture of stored.pictures) {
      const held = wanted.has(picture.sha256) ? pictures.held(picture.sha256) : undefined;
      if (held === undefined) continue;
      await putNoteBlob(io.writeGrant, noteId, picture.sha256, held);
      wanted.delete(picture.sha256);
    }
  }
  return { rerender, unresolved: [...wanted] };
}

/**
 * The draft with every blob its untouched pages name copied from one note to
 * another. A picture whose bytes can no longer be had is stored again from
 * its decoded form, under the digest of those new bytes.
 */
async function withCopiedBlobs(
  io: NoteEnvironmentIo,
  pictures: NotePictureCache,
  draft: NoteDraft,
  from: NoteId,
  to: NoteId,
): Promise<NoteDraft> {
  const copied = new Set<string>();
  const copy = async (digest: string): Promise<boolean> => {
    if (digest.length === 0 || copied.has(digest)) return true;
    const held = pictures.held(digest);
    let bytes: NoteBlobBytes;
    if (held === undefined) {
      try {
        bytes = await getNoteBlob(io.readGrant, from, digest, NOTE_LIMITS.maximumBlobBytes);
      } catch (cause) {
        if (cause instanceof NoteBlobError && cause.status === 404) return false;
        throw cause;
      }
    } else {
      bytes = held;
    }
    await putNoteBlob(io.writeGrant, to, digest, bytes);
    copied.add(digest);
    return true;
  };
  const doc: Array<DocPage> = [];
  for (const page of draft.doc) {
    if (page.frozen !== null) {
      await copy(page.frozen.drawingSha256);
      await copy(page.frozen.inkSha256);
      await copy(page.frozen.imageSha256);
      doc.push(page);
      continue;
    }
    let replaced = false;
    const next = [];
    for (const picture of page.pictures) {
      if (await copy(picture.sha256)) {
        next.push(picture);
        continue;
      }
      const bytes = await pictures.reencode(picture.sha256);
      if (bytes === null) {
        next.push(picture);
        continue;
      }
      const digest = await sha256Hex(bytes);
      await putNoteBlob(io.writeGrant, to, digest, bytes);
      next.push({ ...picture, sha256: NoteBlobDigest.make(digest) });
      replaced = true;
    }
    doc.push(replaced ? { ...page, pictures: next } : page);
  }
  return { ...draft, doc };
}
