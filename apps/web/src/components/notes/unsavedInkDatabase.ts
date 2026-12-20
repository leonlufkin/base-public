import { createUnsavedInkStore, type UnsavedInkBackend } from "./unsavedInkStore";

const DATABASE_NAME = "t3code:base-notes";
const DATABASE_VERSION = 1;
const STORE_NAME = "unsaved-ink";
const NOTE_INDEX = "note";

let database: Promise<IDBDatabase> | undefined;

function openDatabase() {
  if (database !== undefined) return database;
  const { promise, resolve, reject } = Promise.withResolvers<IDBDatabase>();
  const request = indexedDB.open(DATABASE_NAME, DATABASE_VERSION);
  request.addEventListener("upgradeneeded", () => {
    if (!request.result.objectStoreNames.contains(STORE_NAME)) {
      request.result
        .createObjectStore(STORE_NAME, { keyPath: "key" })
        .createIndex(NOTE_INDEX, "noteKey");
    }
  });
  request.addEventListener("success", () => resolve(request.result));
  request.addEventListener("error", () => reject(request.error));
  request.addEventListener("blocked", () => reject(new Error("Unsaved ink storage is blocked.")));
  database = promise;
  return promise;
}

async function withStore<A>(
  mode: IDBTransactionMode,
  use: (store: IDBObjectStore) => IDBRequest<A> | void,
) {
  const transaction = (await openDatabase()).transaction(STORE_NAME, mode);
  const request = use(transaction.objectStore(STORE_NAME));
  const { promise, resolve, reject } = Promise.withResolvers<void>();
  transaction.addEventListener("complete", () => resolve());
  transaction.addEventListener("abort", () => reject(transaction.error));
  transaction.addEventListener("error", () => reject(transaction.error));
  await promise;
  return request?.result;
}

const backend: UnsavedInkBackend = {
  readAll: async () =>
    (await withStore<Array<unknown>>("readonly", (store) => store.getAll())) ?? [],
  readNote: async (noteKey) =>
    (await withStore<Array<unknown>>("readonly", (store) =>
      store.index(NOTE_INDEX).getAll(noteKey),
    )) ?? [],
  write: async (record) => {
    await withStore("readwrite", (store) => store.put(record));
  },
  remove: async (keys) => {
    await withStore("readwrite", (store) => {
      for (const key of keys) store.delete(key);
    });
  },
};

/** Unsaved ink of every note on this device, in IndexedDB. Every call rejects where IndexedDB is unavailable. */
export const unsavedInkStore = createUnsavedInkStore(backend);
