import { NotePaperStyle, NonNegativeInt } from "@t3tools/contracts";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

/**
 * Ink the environment has not acknowledged yet, kept on this device so a
 * reload, a crash or a closed tab cannot lose strokes. One record per page,
 * written while the owner draws and removed when the save that carried the
 * ink is acknowledged.
 */

const UNSAVED_INK_LIMITS = {
  maximumRecords: 256,
  /** A page's serialised ink, in UTF-16 code units; ink documents are ASCII. */
  maximumRecordSize: 8 * 1024 * 1024,
  maximumTotalSize: 64 * 1024 * 1024,
} as const;

export interface UnsavedInkLimits {
  readonly maximumRecords: number;
  readonly maximumRecordSize: number;
  readonly maximumTotalSize: number;
}

const StoredKey = Schema.String.check(Schema.isBetweenLength(1, 512));

/** The paper of the page the ink was on, enough to put back a page the environment never stored. */
const UnsavedInkPaper = Schema.Struct({
  paper: NotePaperStyle,
  paperColor: Schema.String.check(Schema.isBetweenLength(1, 64)),
  width: Schema.Finite,
  height: Schema.Finite,
  lineSpacing: Schema.Finite,
});
export type UnsavedInkPaper = typeof UnsavedInkPaper.Type;

const UnsavedInkRecord = Schema.Struct({
  key: StoredKey,
  /** `unsavedInkNoteKey` of the note, which the store's index is on. */
  noteKey: StoredKey,
  pageId: Schema.String.check(Schema.isBetweenLength(1, 128)),
  /** The revision the environment had acknowledged when this ink was drawn. */
  baseRevision: NonNegativeInt,
  /** Milliseconds since 1970 of the last write; the oldest records are evicted first. */
  updatedAt: Schema.Finite,
  /** Position of the page in the note. */
  index: NonNegativeInt,
  paper: UnsavedInkPaper,
  /** A serialised `base-ink` document. */
  ink: Schema.String.check(Schema.isMinLength(1)),
});
export type UnsavedInkRecord = typeof UnsavedInkRecord.Type;

const decodeRecord = Schema.decodeUnknownOption(UnsavedInkRecord);
const decodeRowKey = Schema.decodeUnknownOption(Schema.Struct({ key: Schema.String }));

/** Identifiers never contain a newline, so the parts cannot run into each other. */
export function unsavedInkNoteKey(environmentId: string, noteId: string): string {
  return `${environmentId}\n${noteId}`;
}

export function unsavedInkKey(environmentId: string, noteId: string, pageId: string): string {
  return `${unsavedInkNoteKey(environmentId, noteId)}\n${pageId}`;
}

/**
 * A record as read back from storage, or null when it is not one this build
 * wrote: storage is shared with every script of the origin and survives
 * upgrades, so nothing in it is trusted.
 */
export function parseUnsavedInkRecord(
  value: unknown,
  limits: UnsavedInkLimits = UNSAVED_INK_LIMITS,
): UnsavedInkRecord | null {
  const record = Option.getOrNull(decodeRecord(value));
  if (
    record === null ||
    record.key !== `${record.noteKey}\n${record.pageId}` ||
    record.ink.length > limits.maximumRecordSize
  ) {
    return null;
  }
  return record;
}

export interface UnsavedInkEntry {
  readonly key: string;
  readonly size: number;
  readonly updatedAt: number;
}

/**
 * Keys to drop so the store holds at most `maximumRecords` records and
 * `maximumTotalSize` of ink: the least recently written first.
 */
export function planUnsavedInkEviction(
  entries: ReadonlyArray<UnsavedInkEntry>,
  limits: UnsavedInkLimits = UNSAVED_INK_LIMITS,
): ReadonlyArray<string> {
  const newestFirst = entries.toSorted((left, right) => right.updatedAt - left.updatedAt);
  const evicted: Array<string> = [];
  let kept = 0;
  let total = 0;
  for (const entry of newestFirst) {
    if (kept < limits.maximumRecords && total + entry.size <= limits.maximumTotalSize) {
      kept += 1;
      total += entry.size;
    } else {
      evicted.push(entry.key);
    }
  }
  return evicted;
}

/** Where the records live. IndexedDB in the app, a map in tests. */
export interface UnsavedInkBackend {
  readonly readAll: () => Promise<ReadonlyArray<unknown>>;
  readonly readNote: (noteKey: string) => Promise<ReadonlyArray<unknown>>;
  readonly write: (record: UnsavedInkRecord) => Promise<void>;
  readonly remove: (keys: ReadonlyArray<string>) => Promise<void>;
}

export interface UnsavedInkStore {
  /** Keeps a page's ink. False when the ink is larger than one record may be. */
  readonly put: (record: UnsavedInkRecord) => Promise<boolean>;
  /** Every record of a note, in page order. */
  readonly readNote: (
    environmentId: string,
    noteId: string,
  ) => Promise<ReadonlyArray<UnsavedInkRecord>>;
  readonly removePages: (
    environmentId: string,
    noteId: string,
    pageIds: ReadonlyArray<string>,
  ) => Promise<void>;
  readonly removeNote: (environmentId: string, noteId: string) => Promise<void>;
}

export function createUnsavedInkStore(
  backend: UnsavedInkBackend,
  limits: UnsavedInkLimits = UNSAVED_INK_LIMITS,
): UnsavedInkStore {
  // Sizes and ages of every record, so each write can enforce the bounds
  // without reading the stored ink back.
  let entries: Promise<Map<string, UnsavedInkEntry>> | undefined;
  const loadEntries = () =>
    (entries ??= (async () => {
      const known = new Map<string, UnsavedInkEntry>();
      const unreadable: Array<string> = [];
      for (const value of await backend.readAll()) {
        const record = parseUnsavedInkRecord(value, limits);
        if (record !== null) {
          known.set(record.key, {
            key: record.key,
            size: record.ink.length,
            updatedAt: record.updatedAt,
          });
        } else {
          const row = Option.getOrNull(decodeRowKey(value));
          if (row !== null) unreadable.push(row.key);
        }
      }
      if (unreadable.length > 0) await backend.remove(unreadable);
      return known;
    })());

  const readNoteRecords = async (noteKey: string) =>
    (await backend.readNote(noteKey)).flatMap((value) => {
      const record = parseUnsavedInkRecord(value, limits);
      return record !== null && record.noteKey === noteKey ? [record] : [];
    });

  return {
    put: async (record) => {
      if (record.ink.length > limits.maximumRecordSize) return false;
      const known = await loadEntries();
      await backend.write(record);
      known.set(record.key, {
        key: record.key,
        size: record.ink.length,
        updatedAt: record.updatedAt,
      });
      const evicted = planUnsavedInkEviction([...known.values()], limits);
      if (evicted.length > 0) {
        await backend.remove(evicted);
        for (const key of evicted) known.delete(key);
      }
      return !evicted.includes(record.key);
    },
    readNote: async (environmentId, noteId) =>
      (await readNoteRecords(unsavedInkNoteKey(environmentId, noteId))).toSorted(
        (left, right) => left.index - right.index,
      ),
    removePages: async (environmentId, noteId, pageIds) => {
      if (pageIds.length === 0) return;
      const keys = pageIds.map((pageId) => unsavedInkKey(environmentId, noteId, pageId));
      const known = await loadEntries();
      await backend.remove(keys);
      for (const key of keys) known.delete(key);
    },
    removeNote: async (environmentId, noteId) => {
      const keys = (await readNoteRecords(unsavedInkNoteKey(environmentId, noteId))).map(
        (record) => record.key,
      );
      if (keys.length === 0) return;
      const known = await loadEntries();
      await backend.remove(keys);
      for (const key of keys) known.delete(key);
    },
  };
}
