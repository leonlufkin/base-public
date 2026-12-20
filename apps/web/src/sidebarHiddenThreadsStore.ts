import { create } from "zustand";
import { createJSONStorage, persist } from "zustand/middleware";

import { resolveStorage } from "./lib/storage";

const SIDEBAR_HIDDEN_THREADS_STORAGE_KEY = "t3code:sidebar-hidden-threads:v1";

export function environmentIdFromScopedThreadKey(threadKey: string): string | null {
  const separatorIndex = threadKey.indexOf(":");
  if (separatorIndex <= 0 || separatorIndex >= threadKey.length - 1) {
    return null;
  }
  return threadKey.slice(0, separatorIndex);
}

function hasEnvironmentId(
  hiddenEnvironmentIds: ReadonlySet<string> | ReadonlyArray<string> | undefined,
  environmentId: string | null,
): boolean {
  if (!environmentId || !hiddenEnvironmentIds) return false;
  if (Array.isArray(hiddenEnvironmentIds)) {
    return hiddenEnvironmentIds.includes(environmentId);
  }
  return (hiddenEnvironmentIds as ReadonlySet<string>).has(environmentId);
}

export function isSidebarThreadHidden(input: {
  readonly threadKey: string;
  readonly environmentId?: string | null | undefined;
  readonly isSettled?: boolean | undefined;
  readonly hiddenThreadKeys: Readonly<Record<string, true>>;
  readonly unhiddenThreadKeys?: Readonly<Record<string, true>> | undefined;
  readonly hiddenEnvironmentIds?: ReadonlySet<string> | ReadonlyArray<string> | undefined;
}): boolean {
  if (input.hiddenThreadKeys[input.threadKey] === true) return true;
  if (input.unhiddenThreadKeys?.[input.threadKey] === true) return false;
  // Environment-level hiding only hides non-settled threads; settled threads
  // already live in the Settled section unless explicitly hidden per-thread.
  if (input.isSettled === true) return false;
  const environmentId = input.environmentId ?? environmentIdFromScopedThreadKey(input.threadKey);
  return hasEnvironmentId(input.hiddenEnvironmentIds, environmentId);
}

function sanitizeKeyMap(value: unknown): Record<string, true> {
  if (!value || typeof value !== "object") return {};
  const sanitized: Record<string, true> = {};
  for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
    if (typeof key === "string" && key.length > 0 && entry === true) {
      sanitized[key] = true;
    }
  }
  return sanitized;
}

interface SidebarHiddenThreadsState {
  hiddenThreadKeys: Record<string, true>;
  /**
   * Individual threads explicitly unhidden while their environment is in
   * `clientSettings.sidebarHiddenEnvironmentIds`.
   */
  unhiddenThreadKeys: Record<string, true>;
  hideThreads: (threadKeys: Iterable<string>) => void;
  unhideThreads: (
    threadKeys: Iterable<string>,
    hiddenEnvironmentIds?: ReadonlySet<string> | ReadonlyArray<string>,
  ) => void;
  clearEnvironmentOverrides: (
    environmentId: string,
    options?: { readonly clearHiddenThreads?: boolean },
  ) => void;
  replaceAll: (next: {
    readonly hiddenThreadKeys: Iterable<string>;
    readonly unhiddenThreadKeys: Iterable<string>;
  }) => void;
  isHidden: (
    threadKey: string,
    hiddenEnvironmentIds?: ReadonlySet<string> | ReadonlyArray<string>,
  ) => boolean;
  clearHidden: () => void;
}

function recordFromIterable(keys: Iterable<string>): Record<string, true> {
  const result: Record<string, true> = {};
  for (const key of keys) {
    if (key.length > 0) result[key] = true;
  }
  return result;
}

function keyMapsEqual(
  left: Readonly<Record<string, true>>,
  right: Readonly<Record<string, true>>,
): boolean {
  const leftKeys = Object.keys(left);
  const rightKeys = Object.keys(right);
  if (leftKeys.length !== rightKeys.length) return false;
  for (const key of leftKeys) {
    if (right[key] !== true) return false;
  }
  return true;
}

export const useSidebarHiddenThreadsStore = create<SidebarHiddenThreadsState>()(
  persist(
    (set, get) => ({
      hiddenThreadKeys: {},
      unhiddenThreadKeys: {},
      hideThreads: (threadKeys) =>
        set((state) => {
          let changed = false;
          const nextHidden = { ...state.hiddenThreadKeys };
          const nextUnhidden = { ...state.unhiddenThreadKeys };
          for (const key of threadKeys) {
            if (!key) continue;
            if (nextHidden[key] !== true) {
              nextHidden[key] = true;
              changed = true;
            }
            if (key in nextUnhidden) {
              delete nextUnhidden[key];
              changed = true;
            }
          }
          return changed
            ? { hiddenThreadKeys: nextHidden, unhiddenThreadKeys: nextUnhidden }
            : state;
        }),
      unhideThreads: (threadKeys, hiddenEnvironmentIds) =>
        set((state) => {
          let changed = false;
          const nextHidden = { ...state.hiddenThreadKeys };
          const nextUnhidden = { ...state.unhiddenThreadKeys };
          for (const key of threadKeys) {
            if (!key) continue;
            if (key in nextHidden) {
              delete nextHidden[key];
              changed = true;
            }
            const environmentId = environmentIdFromScopedThreadKey(key);
            if (hasEnvironmentId(hiddenEnvironmentIds, environmentId)) {
              if (nextUnhidden[key] !== true) {
                nextUnhidden[key] = true;
                changed = true;
              }
            } else if (key in nextUnhidden) {
              delete nextUnhidden[key];
              changed = true;
            }
          }
          return changed
            ? { hiddenThreadKeys: nextHidden, unhiddenThreadKeys: nextUnhidden }
            : state;
        }),
      clearEnvironmentOverrides: (environmentId, options) =>
        set((state) => {
          if (!environmentId) return state;
          const prefix = `${environmentId}:`;
          let changed = false;
          const nextHidden = { ...state.hiddenThreadKeys };
          const nextUnhidden = { ...state.unhiddenThreadKeys };
          for (const key of Object.keys(nextUnhidden)) {
            if (key.startsWith(prefix)) {
              delete nextUnhidden[key];
              changed = true;
            }
          }
          if (options?.clearHiddenThreads) {
            for (const key of Object.keys(nextHidden)) {
              if (key.startsWith(prefix)) {
                delete nextHidden[key];
                changed = true;
              }
            }
          }
          return changed
            ? { hiddenThreadKeys: nextHidden, unhiddenThreadKeys: nextUnhidden }
            : state;
        }),
      replaceAll: (next) =>
        set((state) => {
          const nextHidden = recordFromIterable(next.hiddenThreadKeys);
          const nextUnhidden = recordFromIterable(next.unhiddenThreadKeys);
          if (
            keyMapsEqual(state.hiddenThreadKeys, nextHidden) &&
            keyMapsEqual(state.unhiddenThreadKeys, nextUnhidden)
          ) {
            return state;
          }
          return { hiddenThreadKeys: nextHidden, unhiddenThreadKeys: nextUnhidden };
        }),
      isHidden: (threadKey, hiddenEnvironmentIds) => {
        const state = get();
        return isSidebarThreadHidden({
          threadKey,
          hiddenThreadKeys: state.hiddenThreadKeys,
          unhiddenThreadKeys: state.unhiddenThreadKeys,
          hiddenEnvironmentIds,
        });
      },
      clearHidden: () => set({ hiddenThreadKeys: {}, unhiddenThreadKeys: {} }),
    }),
    {
      name: SIDEBAR_HIDDEN_THREADS_STORAGE_KEY,
      version: 1,
      storage: createJSONStorage(() =>
        resolveStorage(typeof window !== "undefined" ? window.localStorage : undefined),
      ),
      partialize: (state) => ({
        hiddenThreadKeys: state.hiddenThreadKeys,
        unhiddenThreadKeys: state.unhiddenThreadKeys,
      }),
      merge: (persisted, current) => {
        if (!persisted || typeof persisted !== "object") {
          return current;
        }
        const record = persisted as Record<string, unknown>;
        return {
          ...current,
          hiddenThreadKeys: sanitizeKeyMap(record.hiddenThreadKeys),
          unhiddenThreadKeys: sanitizeKeyMap(record.unhiddenThreadKeys),
        };
      },
    },
  ),
);
