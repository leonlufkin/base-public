import {
  parseInkDocument,
  serializeInkDocument,
  type InkDocument,
} from "@t3tools/shared/baseInk/format";

import {
  docPageFromNote,
  insertDocPageAfter,
  updateDocPage,
  type NoteBaseline,
  type NoteDoc,
} from "./noteDocument";
import {
  unsavedInkKey,
  unsavedInkNoteKey,
  type UnsavedInkRecord,
  type UnsavedInkStore,
} from "./unsavedInkStore";

/** Quiet time after a stroke before the page's unsaved ink is written to this device. */
const UNSAVED_INK_DELAY_MS = 400;

export interface RestoredUnsavedInk {
  readonly doc: NoteDoc;
  /** Pages that got ink back. */
  readonly restored: number;
  /**
   * The revision restored ink was drawn on, when the environment has since
   * replaced it. Saving the ink as an edit of that revision makes the
   * environment refuse it, and a refused edit is kept as a conflict copy.
   */
  readonly staleRevision: number | null;
  /** Pages whose record is no longer needed. */
  readonly settled: ReadonlyArray<string>;
}

/**
 * Puts ink a previous session never got saved back on the pages of a note
 * just loaded. A page the owner has already drawn on again keeps what it has.
 */
export function restoreUnsavedInk(
  doc: NoteDoc,
  baseline: NoteBaseline,
  records: ReadonlyArray<UnsavedInkRecord>,
): RestoredUnsavedInk {
  let next = doc;
  let restored = 0;
  let staleRevision: number | null = null;
  const settled: Array<string> = [];
  for (const record of records) {
    let ink: InkDocument;
    try {
      ink = parseInkDocument(record.ink);
    } catch {
      settled.push(record.pageId);
      continue;
    }
    const page = next.find((entry) => entry.id === record.pageId);
    if (page === undefined) {
      // A page the environment never stored: put it back where it was.
      const before = next;
      next = insertDocPageAfter(
        next,
        record.index - 1,
        docPageFromNote(
          {
            id: record.pageId,
            index: record.index,
            ...record.paper,
            drawingSha256: "",
            inkSha256: "",
            imageSha256: "",
            recognizedText: "",
            pictures: [],
            // The record holds the page's ink, not its pictures, so neither its backdrop.
            backdropPictureId: "",
            textLines: [],
          },
          { type: "ink", document: ink },
        ),
      );
      if (next === before) continue;
    } else if (page.frozen !== null || serializeInkDocument(page.ink) === record.ink) {
      // Already saved (only the acknowledgement was lost), or no longer a page this editor draws on.
      settled.push(record.pageId);
      continue;
    } else if (baseline.pages.get(page.id)?.ink !== page.ink) {
      continue;
    } else {
      next = updateDocPage(next, record.pageId, (entry) => ({ ...entry, ink }));
    }
    restored += 1;
    if (record.baseRevision !== baseline.note.revision) staleRevision = record.baseRevision;
  }
  return { doc: next, restored, staleRevision, settled };
}

/**
 * Keeps the unsaved ink of the open note on this device: a page's ink is
 * written a moment after it changes and its record removed once the page is
 * again what the environment holds. Failures of the device's storage are
 * ignored; the note still saves to the environment.
 */
export class UnsavedInkJournal {
  readonly #store: UnsavedInkStore;
  readonly #environmentId: string;
  readonly #noteId: string;
  readonly #read: () => { readonly doc: NoteDoc; readonly baseline: NoteBaseline } | null;
  readonly #now: () => number;
  readonly #pending = new Set<string>();
  #timer: ReturnType<typeof setTimeout> | undefined;

  /** `read` gives the open note's pages and what the environment last acknowledged, null before it loads. */
  constructor(
    store: UnsavedInkStore,
    environmentId: string,
    noteId: string,
    read: () => { readonly doc: NoteDoc; readonly baseline: NoteBaseline } | null,
    now: () => number,
  ) {
    this.#store = store;
    this.#environmentId = environmentId;
    this.#noteId = noteId;
    this.#read = read;
    this.#now = now;
  }

  /** Notes the pages whose ink differs between two documents; they are written after a short pause. */
  track(before: NoteDoc, after: NoteDoc): void {
    const next = new Map(after.map((page) => [page.id, page]));
    for (const page of before) if (next.get(page.id)?.ink !== page.ink) this.#pending.add(page.id);
    const previous = new Set(before.map((page) => page.id));
    for (const page of after) if (!previous.has(page.id)) this.#pending.add(page.id);
    clearTimeout(this.#timer);
    this.#timer = setTimeout(() => this.write(), UNSAVED_INK_DELAY_MS);
  }

  /** Brings the records of these pages up to date now, along with any that were waiting. */
  write(pageIds: Iterable<string> = []): void {
    clearTimeout(this.#timer);
    this.#timer = undefined;
    for (const pageId of pageIds) this.#pending.add(pageId);
    const current = this.#read();
    if (current === null || this.#pending.size === 0) return;
    const { doc, baseline } = current;
    const removed: Array<string> = [];
    for (const pageId of this.#pending) {
      const index = doc.findIndex((page) => page.id === pageId);
      const page = doc[index];
      if (
        page === undefined ||
        page.frozen !== null ||
        baseline.pages.get(pageId)?.ink === page.ink
      ) {
        removed.push(pageId);
        continue;
      }
      let ink: string;
      try {
        ink = serializeInkDocument(page.ink);
      } catch {
        continue;
      }
      void this.#store
        .put({
          key: unsavedInkKey(this.#environmentId, this.#noteId, pageId),
          noteKey: unsavedInkNoteKey(this.#environmentId, this.#noteId),
          pageId,
          baseRevision: baseline.note.revision,
          updatedAt: this.#now(),
          index,
          paper: {
            paper: page.paper,
            paperColor: page.paperColor,
            width: page.width,
            height: page.height,
            lineSpacing: page.lineSpacing,
          },
          ink,
        })
        .catch(() => {});
    }
    this.#pending.clear();
    void this.#store.removePages(this.#environmentId, this.#noteId, removed).catch(() => {});
  }

  /** The records a previous session left for this note, in page order. */
  records(): Promise<ReadonlyArray<UnsavedInkRecord>> {
    return this.#store.readNote(this.#environmentId, this.#noteId).catch(() => []);
  }

  /** Forgets every record of the note, for an edit that was kept elsewhere or given up. */
  async clear(): Promise<void> {
    clearTimeout(this.#timer);
    this.#pending.clear();
    await this.#store.removeNote(this.#environmentId, this.#noteId).catch(() => {});
  }

  /** Writes what is waiting and stops the timer. */
  dispose(): void {
    this.write();
  }
}
