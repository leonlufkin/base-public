/**
 * Unsaved text of vault notes, kept by the client so typing is never lost to
 * a route change, a reload or a refused save. A draft is in memory from the
 * first keystroke; `persist` copies it to storage, which is what survives a
 * reload. Both are bounded: the oldest drafts make room for newer ones.
 */

export interface VaultDraft {
  readonly text: string;
  /** Revision of the file the text was edited from; null when the file did not exist. */
  readonly baseRevision: string | null;
  /** Milliseconds since 1970 of the last keystroke. */
  readonly updatedAt: number;
}

/** The part of `Storage` drafts need, so tests and other clients can supply their own. */
export interface VaultDraftStorage {
  readonly getItem: (key: string) => string | null;
  readonly setItem: (key: string, value: string) => void;
  readonly removeItem: (key: string) => void;
}

export const VAULT_DRAFT_INDEX_KEY = "base.vault.drafts.v1";
export const VAULT_DRAFT_ENTRY_PREFIX = "base.vault.draft.v1:";

export const VAULT_DRAFT_LIMITS = {
  maximumDrafts: 40,
  /** Characters of draft text held in storage across all drafts. */
  maximumStoredCharacters: 3 * 1024 * 1024,
} as const;

export interface VaultDraftStore {
  /** The draft of a note, from memory or else from storage. */
  readonly read: (key: string) => VaultDraft | null;
  /** Holds a draft in memory. Cheap enough to call on every keystroke. */
  readonly remember: (key: string, draft: VaultDraft) => void;
  /**
   * Copies the remembered draft to storage. False when storage refused it,
   * in which case the draft lives only as long as the page.
   */
  readonly persist: (key: string) => boolean;
  /** Forgets a draft everywhere, once its text is saved or discarded. */
  readonly clear: (key: string) => void;
  /** Keys of every draft held, newest first. */
  readonly keys: () => ReadonlyArray<string>;
}

interface DraftIndexEntry {
  readonly key: string;
  readonly updatedAt: number;
  readonly characters: number;
}

/** Identifies one note of one vault of one environment. */
export function vaultDraftKey(environmentId: string, projectId: string, path: string): string {
  return JSON.stringify([environmentId, projectId, path]);
}

function parseDraft(raw: string | null): VaultDraft | null {
  if (raw === null) return null;
  try {
    const value: unknown = JSON.parse(raw);
    if (typeof value !== "object" || value === null) return null;
    const { text, baseRevision, updatedAt } = value as Record<string, unknown>;
    if (typeof text !== "string" || typeof updatedAt !== "number") return null;
    if (baseRevision !== null && typeof baseRevision !== "string") return null;
    return { text, baseRevision, updatedAt };
  } catch {
    return null;
  }
}

function parseIndex(raw: string | null): ReadonlyArray<DraftIndexEntry> {
  if (raw === null) return [];
  try {
    const value: unknown = JSON.parse(raw);
    if (!Array.isArray(value)) return [];
    return value.flatMap((entry: unknown): Array<DraftIndexEntry> => {
      if (typeof entry !== "object" || entry === null) return [];
      const { key, updatedAt, characters } = entry as Record<string, unknown>;
      return typeof key === "string" &&
        typeof updatedAt === "number" &&
        typeof characters === "number"
        ? [{ key, updatedAt, characters }]
        : [];
    });
  } catch {
    return [];
  }
}

/** `storage` is null where there is none; drafts then last as long as the page. */
export function createVaultDraftStore(storage: VaultDraftStorage | null): VaultDraftStore {
  const memory = new Map<string, VaultDraft>();

  const readIndex = (): ReadonlyArray<DraftIndexEntry> => {
    if (storage === null) return [];
    try {
      return parseIndex(storage.getItem(VAULT_DRAFT_INDEX_KEY));
    } catch {
      return [];
    }
  };
  const removeEntry = (key: string) => {
    try {
      storage?.removeItem(`${VAULT_DRAFT_ENTRY_PREFIX}${key}`);
    } catch {
      // A draft that cannot be removed is overwritten or evicted later.
    }
  };
  const writeIndex = (entries: ReadonlyArray<DraftIndexEntry>): boolean => {
    try {
      storage?.setItem(VAULT_DRAFT_INDEX_KEY, JSON.stringify(entries));
      return true;
    } catch {
      return false;
    }
  };

  return {
    read(key) {
      const remembered = memory.get(key);
      if (remembered !== undefined) return remembered;
      if (storage === null) return null;
      try {
        return parseDraft(storage.getItem(`${VAULT_DRAFT_ENTRY_PREFIX}${key}`));
      } catch {
        return null;
      }
    },
    remember(key, draft) {
      memory.delete(key);
      memory.set(key, draft);
      // Insertion order is age: the first key is the draft touched longest ago.
      while (memory.size > VAULT_DRAFT_LIMITS.maximumDrafts) {
        const oldest = memory.keys().next().value;
        if (oldest === undefined) break;
        memory.delete(oldest);
      }
    },
    persist(key) {
      const draft = memory.get(key);
      if (draft === undefined || storage === null) return false;
      const others = readIndex()
        .filter((entry) => entry.key !== key)
        .sort((left, right) => right.updatedAt - left.updatedAt);
      const kept: Array<DraftIndexEntry> = [];
      let characters = draft.text.length;
      for (const entry of others) {
        if (
          kept.length + 1 < VAULT_DRAFT_LIMITS.maximumDrafts &&
          characters + entry.characters <= VAULT_DRAFT_LIMITS.maximumStoredCharacters
        ) {
          kept.push(entry);
          characters += entry.characters;
        } else {
          removeEntry(entry.key);
        }
      }
      const serialized = JSON.stringify(draft);
      const own = { key, updatedAt: draft.updatedAt, characters: draft.text.length };
      // Storage may hold less than the bound allows; give up older drafts
      // until this one fits. When it never fits, they are put back.
      const sacrificed: Array<{ readonly entry: DraftIndexEntry; readonly raw: string }> = [];
      for (;;) {
        try {
          storage.setItem(`${VAULT_DRAFT_ENTRY_PREFIX}${key}`, serialized);
          if (writeIndex([own, ...kept])) return true;
        } catch {
          // Retried below with one draft fewer.
        }
        const evicted = kept.pop();
        if (evicted === undefined) break;
        try {
          const raw = storage.getItem(`${VAULT_DRAFT_ENTRY_PREFIX}${evicted.key}`);
          if (raw !== null) sacrificed.push({ entry: evicted, raw });
        } catch {
          // An unreadable draft cannot be put back.
        }
        removeEntry(evicted.key);
      }
      removeEntry(key);
      const restored: Array<DraftIndexEntry> = [];
      // They were given up oldest first; the newest get the room back first.
      for (let index = sacrificed.length - 1; index >= 0; index -= 1) {
        const given = sacrificed[index];
        if (given === undefined) continue;
        try {
          storage.setItem(`${VAULT_DRAFT_ENTRY_PREFIX}${given.entry.key}`, given.raw);
          restored.push(given.entry);
        } catch {
          break;
        }
      }
      writeIndex(restored);
      return false;
    },
    clear(key) {
      memory.delete(key);
      if (storage === null) return;
      removeEntry(key);
      const index = readIndex();
      if (index.some((entry) => entry.key === key)) {
        writeIndex(index.filter((entry) => entry.key !== key));
      }
    },
    keys() {
      const stored = readIndex()
        .filter((entry) => !memory.has(entry.key))
        .map((entry) => ({ key: entry.key, updatedAt: entry.updatedAt }));
      const remembered = [...memory].map(([key, draft]) => ({ key, updatedAt: draft.updatedAt }));
      return [...remembered, ...stored]
        .sort((left, right) => right.updatedAt - left.updatedAt)
        .map((entry) => entry.key);
    },
  };
}
