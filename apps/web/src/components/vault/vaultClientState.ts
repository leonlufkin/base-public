import type { EnvironmentId, ProjectId } from "@t3tools/contracts";
import { createVaultDraftStore } from "@t3tools/shared/vaultDrafts";
import { isVaultNotePathShape } from "@t3tools/shared/vaultTree";
import * as Schema from "effect/Schema";
import { useCallback, useMemo } from "react";

import { useLocalStorage } from "~/hooks/useLocalStorage";

/**
 * What the vault remembers in this browser: how the workspace is laid out,
 * which folders are open in each vault, and the text of notes not yet saved.
 */

export const VAULT_TREE_WIDTH_KEY = "base.vault.treeWidth";
export const VAULT_INSPECTOR_WIDTH_KEY = "base.vault.inspectorWidth";
const VAULT_VIEW_MODE_KEY = "base.vault.viewMode";
const VAULT_INSPECTOR_OPEN_KEY = "base.vault.inspectorOpen";
const VAULT_EXPANDED_FOLDERS_KEY = "base.vault.expandedFolders.v1";
const VAULT_LAST_NOTE_KEY = "base.vault.lastNote.v1";

const MAXIMUM_REMEMBERED_VAULTS = 24;
const MAXIMUM_REMEMBERED_FOLDERS = 2_000;

export const VAULT_VIEW_MODES = ["source", "split", "preview"] as const;
export type VaultViewMode = (typeof VAULT_VIEW_MODES)[number];
const VaultViewModeSchema = Schema.Literals(VAULT_VIEW_MODES);

const ExpandedFoldersSchema = Schema.Record(Schema.String, Schema.Array(Schema.String));
const LastNoteSchema = Schema.Record(Schema.String, Schema.String);
const EMPTY_EXPANDED_FOLDERS: typeof ExpandedFoldersSchema.Type = {};
const EMPTY_LAST_NOTES: typeof LastNoteSchema.Type = {};

/** Unsaved note text, shared by every vault page of this window. */
export const vaultDrafts = createVaultDraftStore(
  typeof window === "undefined" ? null : readWindowStorage(),
);

function readWindowStorage(): Storage | null {
  try {
    return window.localStorage;
  } catch {
    // Storage is blocked; drafts then last as long as the page.
    return null;
  }
}

/** Identifies a vault across environments in per-vault client state. */
export function vaultStateKey(environmentId: EnvironmentId, projectId: ProjectId): string {
  return `${environmentId}:${projectId}`;
}

/** Keeps a per-vault record from growing without bound: the vault just written stays, the oldest go. */
function withVaultEntry<A>(
  record: Readonly<Record<string, A>>,
  key: string,
  value: A,
): Record<string, A> {
  const others = Object.entries(record).filter(([existing]) => existing !== key);
  return Object.fromEntries([...others.slice(-(MAXIMUM_REMEMBERED_VAULTS - 1)), [key, value]]);
}

export function useVaultViewMode(): readonly [VaultViewMode, (mode: VaultViewMode) => void] {
  return useLocalStorage<VaultViewMode, VaultViewMode>(
    VAULT_VIEW_MODE_KEY,
    "split",
    VaultViewModeSchema,
  );
}

export function useVaultInspectorOpen(): readonly [boolean, (open: boolean) => void] {
  return useLocalStorage(VAULT_INSPECTOR_OPEN_KEY, true, Schema.Boolean);
}

/** The folders open in one vault's tree, and a way to open or close them. */
export function useVaultExpandedFolders(vaultKey: string): {
  readonly expanded: ReadonlySet<string>;
  readonly setExpanded: (folder: string, expanded: boolean) => void;
  readonly expandAll: (folders: ReadonlyArray<string>) => void;
  readonly collapseAll: () => void;
} {
  const [stored, setStored] = useLocalStorage(
    VAULT_EXPANDED_FOLDERS_KEY,
    EMPTY_EXPANDED_FOLDERS,
    ExpandedFoldersSchema,
  );
  const folders = stored[vaultKey];
  const expanded = useMemo(() => new Set(folders ?? []), [folders]);
  const update = useCallback(
    (change: (current: Set<string>) => void) => {
      setStored((current) => {
        const next = new Set(current[vaultKey] ?? []);
        change(next);
        return withVaultEntry<ReadonlyArray<string>>(
          current,
          vaultKey,
          [...next].filter(isVaultNotePathShape).slice(-MAXIMUM_REMEMBERED_FOLDERS),
        );
      });
    },
    [setStored, vaultKey],
  );
  const setExpanded = useCallback(
    (folder: string, open: boolean) => {
      update((current) => {
        if (open) current.add(folder);
        else current.delete(folder);
      });
    },
    [update],
  );
  const expandAll = useCallback(
    (toOpen: ReadonlyArray<string>) => {
      update((current) => {
        for (const folder of toOpen) current.add(folder);
      });
    },
    [update],
  );
  const collapseAll = useCallback(() => update((current) => current.clear()), [update]);
  return { expanded, setExpanded, expandAll, collapseAll };
}

/** The note last open in one vault, so returning to the vault returns to it. */
export function useVaultLastNote(vaultKey: string): {
  readonly lastNotePath: string | null;
  readonly rememberNote: (path: string) => void;
} {
  const [stored, setStored] = useLocalStorage(
    VAULT_LAST_NOTE_KEY,
    EMPTY_LAST_NOTES,
    LastNoteSchema,
  );
  const remembered = stored[vaultKey];
  const rememberNote = useCallback(
    (path: string) => {
      setStored((current) =>
        current[vaultKey] === path ? current : withVaultEntry(current, vaultKey, path),
      );
    },
    [setStored, vaultKey],
  );
  return {
    lastNotePath: isVaultNotePathShape(remembered) ? remembered : null,
    rememberNote,
  };
}
