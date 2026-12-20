import { describe, expect, it } from "vite-plus/test";

import {
  createVaultDraftStore,
  VAULT_DRAFT_ENTRY_PREFIX,
  VAULT_DRAFT_INDEX_KEY,
  VAULT_DRAFT_LIMITS,
  vaultDraftKey,
  type VaultDraftStorage,
} from "./vaultDrafts.ts";

/** A storage that holds at most `capacity` characters across its values. */
const makeStorage = (capacity = Number.POSITIVE_INFINITY) => {
  const items = new Map<string, string>();
  const storage: VaultDraftStorage = {
    getItem: (key) => items.get(key) ?? null,
    setItem: (key, value) => {
      let used = value.length;
      for (const [other, stored] of items) if (other !== key) used += stored.length;
      if (used > capacity) throw new Error("QuotaExceededError");
      items.set(key, value);
    },
    removeItem: (key) => void items.delete(key),
  };
  return { items, storage };
};

const draft = (text: string, updatedAt: number, baseRevision: string | null = "a".repeat(64)) => ({
  text,
  baseRevision,
  updatedAt,
});

describe("vault draft store", () => {
  it("keeps drafts of different vaults and notes apart", () => {
    expect(vaultDraftKey("env", "project", "a.md")).not.toBe(
      vaultDraftKey("env", "project", "b.md"),
    );
    expect(vaultDraftKey("env", "p", "a.md")).not.toBe(vaultDraftKey("env2", "p", "a.md"));
    expect(vaultDraftKey('e","p', "x", "a.md")).not.toBe(vaultDraftKey("e", 'p","x', "a.md"));
  });

  it("holds a remembered draft across a route change and a persisted one across a reload", () => {
    const { storage } = makeStorage();
    const store = createVaultDraftStore(storage);
    store.remember("k", draft("typed", 1));
    expect(store.read("k")?.text).toBe("typed");
    // Not persisted yet: a new page would not see it.
    expect(createVaultDraftStore(storage).read("k")).toBeNull();
    expect(store.persist("k")).toBe(true);
    expect(createVaultDraftStore(storage).read("k")).toEqual(draft("typed", 1));
  });

  it("clears a saved draft from memory and storage", () => {
    const { items, storage } = makeStorage();
    const store = createVaultDraftStore(storage);
    store.remember("k", draft("typed", 1));
    store.persist("k");
    store.clear("k");
    expect(store.read("k")).toBeNull();
    expect(items.has(`${VAULT_DRAFT_ENTRY_PREFIX}k`)).toBe(false);
    expect(items.get(VAULT_DRAFT_INDEX_KEY)).toBe("[]");
    expect(store.keys()).toEqual([]);
  });

  it("evicts the oldest stored drafts past the count bound", () => {
    const { items, storage } = makeStorage();
    const store = createVaultDraftStore(storage);
    for (let index = 0; index < VAULT_DRAFT_LIMITS.maximumDrafts + 5; index += 1) {
      store.remember(`k${index}`, draft(`text ${index}`, index));
      store.persist(`k${index}`);
    }
    const reloaded = createVaultDraftStore(storage);
    expect(reloaded.keys()).toHaveLength(VAULT_DRAFT_LIMITS.maximumDrafts);
    expect(reloaded.read("k0")).toBeNull();
    expect(reloaded.read(`k${VAULT_DRAFT_LIMITS.maximumDrafts + 4}`)?.text).toBe(
      `text ${VAULT_DRAFT_LIMITS.maximumDrafts + 4}`,
    );
    expect(items.has(`${VAULT_DRAFT_ENTRY_PREFIX}k0`)).toBe(false);
  });

  it("gives up older drafts when storage is full, and reports when even that is not enough", () => {
    const { storage } = makeStorage(700);
    const store = createVaultDraftStore(storage);
    store.remember("old", draft("o".repeat(300), 1));
    expect(store.persist("old")).toBe(true);
    store.remember("new", draft("n".repeat(300), 2));
    expect(store.persist("new")).toBe(true);
    const reloaded = createVaultDraftStore(storage);
    expect(reloaded.read("old")).toBeNull();
    expect(reloaded.read("new")?.text).toBe("n".repeat(300));

    store.remember("huge", draft("h".repeat(5_000), 3));
    expect(store.persist("huge")).toBe(false);
    // The page still holds it.
    expect(store.read("huge")?.text).toHaveLength(5_000);
    expect(createVaultDraftStore(storage).read("huge")).toBeNull();
    // Drafts given up while trying are put back.
    expect(createVaultDraftStore(storage).read("new")?.text).toBe("n".repeat(300));
  });

  it("works without storage and ignores stored values it cannot read", () => {
    const memoryOnly = createVaultDraftStore(null);
    memoryOnly.remember("k", draft("typed", 1));
    expect(memoryOnly.persist("k")).toBe(false);
    expect(memoryOnly.read("k")?.text).toBe("typed");

    const { items, storage } = makeStorage();
    items.set(`${VAULT_DRAFT_ENTRY_PREFIX}bad`, '{"text":42}');
    items.set(`${VAULT_DRAFT_ENTRY_PREFIX}worse`, "not json");
    items.set(VAULT_DRAFT_INDEX_KEY, '{"not":"an array"}');
    const store = createVaultDraftStore(storage);
    expect(store.read("bad")).toBeNull();
    expect(store.read("worse")).toBeNull();
    expect(store.keys()).toEqual([]);
  });

  it("lists drafts newest first", () => {
    const { storage } = makeStorage();
    const first = createVaultDraftStore(storage);
    first.remember("stored", draft("a", 5));
    first.persist("stored");
    const store = createVaultDraftStore(storage);
    store.remember("older", draft("b", 1));
    store.remember("newer", draft("c", 9));
    expect(store.keys()).toEqual(["newer", "stored", "older"]);
  });
});
