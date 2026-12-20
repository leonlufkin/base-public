import { describe, expect, it } from "vite-plus/test";

import {
  createUnsavedInkStore,
  parseUnsavedInkRecord,
  planUnsavedInkEviction,
  unsavedInkKey,
  unsavedInkNoteKey,
  type UnsavedInkBackend,
  type UnsavedInkRecord,
} from "./unsavedInkStore";

const limits = { maximumRecords: 3, maximumRecordSize: 100, maximumTotalSize: 200 };

function record(
  noteId: string,
  pageId: string,
  overrides: Partial<UnsavedInkRecord> = {},
): UnsavedInkRecord {
  return {
    key: unsavedInkKey("env", noteId, pageId),
    noteKey: unsavedInkNoteKey("env", noteId),
    pageId,
    baseRevision: 2,
    updatedAt: 1,
    index: 0,
    paper: { paper: "ruled", paperColor: "white", width: 768, height: 1024, lineSpacing: 0 },
    ink: "x".repeat(10),
    ...overrides,
  };
}

/** Rows as the database holds them: whatever some build once wrote under a key and note. */
interface StoredRow {
  readonly key: string;
  readonly noteKey: string;
  readonly ink?: unknown;
}

function memoryBackend(initial: ReadonlyArray<StoredRow> = []) {
  const rows = new Map<string, StoredRow>(initial.map((row) => [row.key, row]));
  const backend: UnsavedInkBackend = {
    readAll: async () => [...rows.values()],
    readNote: async (noteKey) => [...rows.values()].filter((row) => row.noteKey === noteKey),
    write: async (value) => {
      rows.set(value.key, value);
    },
    remove: async (keys) => {
      for (const key of keys) rows.delete(key);
    },
  };
  return { backend, rows };
}

describe("keys", () => {
  it("separates environments, notes and pages", () => {
    expect(unsavedInkKey("env", "note", "page")).toBe("env\nnote\npage");
    expect(unsavedInkKey("a", "b-c", "d")).not.toBe(unsavedInkKey("a-b", "c", "d"));
    expect(unsavedInkKey("env", "note", "page").startsWith(unsavedInkNoteKey("env", "note"))).toBe(
      true,
    );
  });
});

describe("parseUnsavedInkRecord", () => {
  it("accepts what the store writes", () => {
    const written = record("note", "page");
    expect(parseUnsavedInkRecord(structuredClone(written))).toEqual(written);
  });

  it("refuses anything else", () => {
    const written = record("note", "page");
    expect(parseUnsavedInkRecord(null)).toBeNull();
    expect(parseUnsavedInkRecord("ink")).toBeNull();
    expect(parseUnsavedInkRecord({ ...written, ink: 5 })).toBeNull();
    expect(parseUnsavedInkRecord({ ...written, key: "elsewhere" })).toBeNull();
    expect(parseUnsavedInkRecord({ ...written, baseRevision: Number.NaN })).toBeNull();
    expect(parseUnsavedInkRecord({ ...written, index: -1 })).toBeNull();
    expect(
      parseUnsavedInkRecord({ ...written, paper: { ...written.paper, paper: "parchment" } }),
    ).toBeNull();
    expect(parseUnsavedInkRecord({ ...written, ink: "x".repeat(101) }, limits)).toBeNull();
  });
});

describe("planUnsavedInkEviction", () => {
  it("keeps everything within the bounds", () => {
    expect(
      planUnsavedInkEviction(
        [
          { key: "a", size: 50, updatedAt: 1 },
          { key: "b", size: 50, updatedAt: 2 },
        ],
        limits,
      ),
    ).toEqual([]);
  });

  it("drops the least recently written records past the count", () => {
    const entries = ["a", "b", "c", "d", "e"].map((key, index) => ({
      key,
      size: 1,
      updatedAt: index,
    }));
    expect(planUnsavedInkEviction(entries, limits).toSorted()).toEqual(["a", "b"]);
  });

  it("drops old records until the total size fits", () => {
    expect(
      planUnsavedInkEviction(
        [
          { key: "old", size: 90, updatedAt: 1 },
          { key: "middle", size: 90, updatedAt: 2 },
          { key: "new", size: 90, updatedAt: 3 },
        ],
        limits,
      ),
    ).toEqual(["old"]);
  });
});

describe("unsaved ink store", () => {
  it("returns a note's records in page order and nothing of other notes", async () => {
    const { backend } = memoryBackend();
    const store = createUnsavedInkStore(backend, limits);
    await store.put(record("note", "second", { index: 1 }));
    await store.put(record("note", "first", { index: 0 }));
    await store.put(record("other", "page"));
    const records = await store.readNote("env", "note");
    expect(records.map((entry) => entry.pageId)).toEqual(["first", "second"]);
  });

  it("replaces a page's record on each write", async () => {
    const { backend, rows } = memoryBackend();
    const store = createUnsavedInkStore(backend, limits);
    await store.put(record("note", "page", { ink: "old" }));
    await store.put(record("note", "page", { ink: "new", updatedAt: 2 }));
    expect(rows.size).toBe(1);
    expect((await store.readNote("env", "note"))[0]?.ink).toBe("new");
  });

  it("refuses ink larger than one record may be", async () => {
    const { backend, rows } = memoryBackend();
    const store = createUnsavedInkStore(backend, limits);
    expect(await store.put(record("note", "page", { ink: "x".repeat(101) }))).toBe(false);
    expect(rows.size).toBe(0);
  });

  it("evicts the oldest records, counting ones written by an earlier session", async () => {
    const { backend, rows } = memoryBackend([
      record("note", "a", { updatedAt: 1 }),
      record("note", "b", { updatedAt: 2 }),
      record("note", "c", { updatedAt: 3 }),
    ]);
    const store = createUnsavedInkStore(backend, limits);
    expect(await store.put(record("note", "d", { updatedAt: 4 }))).toBe(true);
    expect([...rows.keys()].toSorted()).toEqual(
      ["b", "c", "d"].map((pageId) => unsavedInkKey("env", "note", pageId)),
    );
  });

  it("removes acknowledged pages and whole notes", async () => {
    const { backend, rows } = memoryBackend();
    const store = createUnsavedInkStore(backend, limits);
    await store.put(record("note", "a"));
    await store.put(record("note", "b"));
    await store.put(record("other", "c"));
    await store.removePages("env", "note", ["a"]);
    expect((await store.readNote("env", "note")).map((entry) => entry.pageId)).toEqual(["b"]);
    await store.removeNote("env", "note");
    expect([...rows.keys()]).toEqual([unsavedInkKey("env", "other", "c")]);
  });

  it("discards rows it cannot read instead of failing", async () => {
    const { backend, rows } = memoryBackend([
      { key: "junk", noteKey: unsavedInkNoteKey("env", "note"), ink: 7 },
      record("note", "good"),
    ]);
    const store = createUnsavedInkStore(backend, limits);
    expect((await store.readNote("env", "note")).map((entry) => entry.pageId)).toEqual(["good"]);
    await store.put(record("note", "next", { updatedAt: 2 }));
    expect(rows.has("junk")).toBe(false);
  });
});
