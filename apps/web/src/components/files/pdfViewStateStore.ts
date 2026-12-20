import { create } from "zustand";
import { createJSONStorage, persist } from "zustand/middleware";

import { resolveStorage } from "~/lib/storage";

import type { PdfZoomMode } from "./pdfViewerState";

export interface SavedPdfViewState {
  readonly scrollTop: number;
  readonly scrollRatio: number;
  readonly currentPage: number;
  readonly zoomMode: PdfZoomMode;
  readonly customScale: number;
  readonly rotation: 0 | 90 | 180 | 270;
  readonly updatedAt: number;
}

const PDF_VIEW_STATE_STORAGE_KEY = "t3code:pdf-view-state:v1";
const MAX_SAVED_PDF_STATES = 250;

export function pdfViewStateKey(threadKey: string | null | undefined, documentKey: string): string {
  return `${threadKey ?? "global"}::${documentKey}`;
}

function pruneOldestEntries(
  byKey: Record<string, SavedPdfViewState>,
): Record<string, SavedPdfViewState> {
  const entries = Object.entries(byKey);
  if (entries.length <= MAX_SAVED_PDF_STATES) return byKey;
  entries.sort((left, right) => right[1].updatedAt - left[1].updatedAt);
  return Object.fromEntries(entries.slice(0, MAX_SAVED_PDF_STATES));
}

function sanitizeSavedState(raw: unknown): SavedPdfViewState | null {
  if (!raw || typeof raw !== "object") return null;
  const record = raw as Record<string, unknown>;
  const scrollTop =
    typeof record.scrollTop === "number" && Number.isFinite(record.scrollTop)
      ? Math.max(0, record.scrollTop)
      : 0;
  const scrollRatio =
    typeof record.scrollRatio === "number" && Number.isFinite(record.scrollRatio)
      ? Math.min(1, Math.max(0, record.scrollRatio))
      : 0;
  const currentPage =
    typeof record.currentPage === "number" && Number.isFinite(record.currentPage)
      ? Math.max(1, Math.round(record.currentPage))
      : 1;
  const zoomMode: PdfZoomMode =
    record.zoomMode === "fit-page" || record.zoomMode === "custom" ? record.zoomMode : "fit-width";
  const customScale =
    typeof record.customScale === "number" && Number.isFinite(record.customScale)
      ? Math.min(3.5, Math.max(0.4, record.customScale))
      : 1;
  const rotation =
    record.rotation === 90 || record.rotation === 180 || record.rotation === 270
      ? record.rotation
      : 0;
  const updatedAt =
    typeof record.updatedAt === "number" && Number.isFinite(record.updatedAt)
      ? record.updatedAt
      : 0;
  return {
    scrollTop,
    scrollRatio,
    currentPage,
    zoomMode,
    customScale,
    rotation,
    updatedAt,
  };
}

interface PdfViewStateStore {
  byKey: Record<string, SavedPdfViewState>;
  save: (key: string, next: Omit<SavedPdfViewState, "updatedAt">) => void;
  getSaved: (key: string) => SavedPdfViewState | null;
  removeThread: (threadKey: string) => void;
  clear: () => void;
}

export const usePdfViewStateStore = create<PdfViewStateStore>()(
  persist(
    (set, get) => ({
      byKey: {},
      save: (key, next) =>
        set((state) => {
          const entry: SavedPdfViewState = {
            ...next,
            scrollTop: Math.max(0, Math.round(next.scrollTop)),
            scrollRatio: Math.min(1, Math.max(0, next.scrollRatio)),
            currentPage: Math.max(1, Math.round(next.currentPage)),
            updatedAt: Date.now(),
          };
          const previous = state.byKey[key];
          if (
            previous &&
            previous.scrollTop === entry.scrollTop &&
            Math.abs(previous.scrollRatio - entry.scrollRatio) < 0.0005 &&
            previous.currentPage === entry.currentPage &&
            previous.zoomMode === entry.zoomMode &&
            Math.abs(previous.customScale - entry.customScale) < 0.001 &&
            previous.rotation === entry.rotation
          ) {
            return state;
          }
          return {
            byKey: pruneOldestEntries({
              ...state.byKey,
              [key]: entry,
            }),
          };
        }),
      getSaved: (key) => get().byKey[key] ?? null,
      removeThread: (threadKey) =>
        set((state) => {
          const prefix = `${threadKey}::`;
          let changed = false;
          const nextByKey: Record<string, SavedPdfViewState> = {};
          for (const [key, value] of Object.entries(state.byKey)) {
            if (key.startsWith(prefix)) {
              changed = true;
            } else {
              nextByKey[key] = value;
            }
          }
          return changed ? { byKey: nextByKey } : state;
        }),
      clear: () => set({ byKey: {} }),
    }),
    {
      name: PDF_VIEW_STATE_STORAGE_KEY,
      version: 1,
      storage: createJSONStorage(() =>
        resolveStorage(typeof window !== "undefined" ? window.localStorage : undefined),
      ),
      partialize: (state) => ({ byKey: state.byKey }),
      merge: (persisted, current) => {
        if (!persisted || typeof persisted !== "object" || !("byKey" in persisted)) {
          return current;
        }
        const rawByKey = (persisted as { byKey?: unknown }).byKey;
        if (!rawByKey || typeof rawByKey !== "object") return current;
        const sanitized: Record<string, SavedPdfViewState> = {};
        for (const [key, value] of Object.entries(rawByKey as Record<string, unknown>)) {
          const entry = sanitizeSavedState(value);
          if (entry) sanitized[key] = entry;
        }
        return {
          ...current,
          byKey: pruneOldestEntries(sanitized),
        };
      },
    },
  ),
);
