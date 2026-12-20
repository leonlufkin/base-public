import { useAtomValue } from "@effect/atom-react";
import { parseScopedThreadKey } from "@t3tools/client-runtime/environment";
import type {
  BaseWorkspaceState,
  ClientSettingsPatch,
  EnvironmentId,
  KnownEnvironmentRecord,
  WorkspacePanelCommand,
  WorkspacePdfViewEntry,
  WorkspacePromptStashEntry,
  WorkspaceRightPanelSurfaceSummary,
  WorkspaceRightPanelThreadSnapshot,
  WorkspaceSyncClientInput,
} from "@t3tools/contracts";
import { AsyncResult, Atom } from "effect/reactivity";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import {
  pdfViewStateKey,
  usePdfViewStateStore,
  type SavedPdfViewState,
} from "~/components/files/pdfViewStateStore";
import { useComposerDraftStore } from "~/composerDraftStore";
import {
  getClientSettings,
  persistClientSettingsPatch,
  useClientSettings,
  useClientSettingsHydrated,
} from "~/hooks/useSettings";
import { usePromptStashStore } from "~/promptStashStore";
import { useRightPanelStore, type RightPanelSurface } from "~/rightPanelStore";
import { useSidebarHiddenThreadsStore } from "~/sidebarHiddenThreadsStore";
import { useUiStateStore } from "~/uiStateStore";
import { baseEnvironment } from "./base";
import { useEnvironments, usePrimaryEnvironment, usePrimaryEnvironmentId } from "./environments";
import { useAtomCommand } from "./use-atom-command";

const LOCAL_SYNC_DEBOUNCE_MS = 300;
const HIGH_FREQ_SYNC_DEBOUNCE_MS = 1_000;
const EMPTY_WORKSPACE_ATOM = Atom.make<AsyncResult.AsyncResult<BaseWorkspaceState, unknown>>(
  AsyncResult.initial(),
);

type SyncSlice =
  | "visibility"
  | "sidebarUi"
  | "rightPanel"
  | "pdfView"
  | "clientPreferences"
  | "promptStash"
  | "drafts";

const ALL_SYNC_SLICES: ReadonlyArray<SyncSlice> = [
  "visibility",
  "sidebarUi",
  "rightPanel",
  "pdfView",
  "clientPreferences",
  "promptStash",
  "drafts",
];

function isHighFrequencySlice(slice: SyncSlice): boolean {
  return slice === "drafts" || slice === "pdfView";
}

function stringArraysEqual(left: readonly string[], right: readonly string[]): boolean {
  if (left.length !== right.length) return false;
  for (let i = 0; i < left.length; i += 1) {
    if (left[i] !== right[i]) return false;
  }
  return true;
}

function booleanRecordsEqual(
  left: Readonly<Record<string, boolean>>,
  right: Readonly<Record<string, boolean>>,
): boolean {
  const leftKeys = Object.keys(left);
  const rightKeys = Object.keys(right);
  if (leftKeys.length !== rightKeys.length) return false;
  for (const key of leftKeys) {
    if (left[key] !== right[key]) return false;
  }
  return true;
}

function sidebarUiEqual(
  left: BaseWorkspaceState["sidebarUi"],
  right: BaseWorkspaceState["sidebarUi"],
): boolean {
  return (
    left.projectScopeKey === right.projectScopeKey &&
    stringArraysEqual(left.projectOrder, right.projectOrder) &&
    booleanRecordsEqual(left.projectExpandedById, right.projectExpandedById)
  );
}

/**
 * Computes which remote draft updates should be applied to the local composer
 * store, filtering out echoes of drafts this client itself just sent so active
 * typing is never overwritten mid-keystroke.
 */
export function computeRemoteDraftPatch(input: {
  readonly prevRemoteDrafts: Readonly<Record<string, string>>;
  readonly nextRemoteDrafts: Readonly<Record<string, string>>;
  readonly lastSentDrafts: Readonly<Record<string, string>>;
  readonly pendingSentValues?: ReadonlyMap<string, ReadonlySet<string | null>>;
}): ReadonlyArray<{ readonly scopeKey: string; readonly prompt: string }> {
  const updates: Array<{ readonly scopeKey: string; readonly prompt: string }> = [];

  for (const [scopeKey, prompt] of Object.entries(input.nextRemoteDrafts)) {
    if (input.prevRemoteDrafts[scopeKey] === prompt) continue;
    if (
      input.lastSentDrafts[scopeKey] === prompt ||
      input.pendingSentValues?.get(scopeKey)?.has(prompt) === true
    ) {
      continue;
    }
    updates.push({ scopeKey, prompt });
  }

  for (const scopeKey of Object.keys(input.prevRemoteDrafts)) {
    if (scopeKey in input.nextRemoteDrafts) continue;
    if (
      !(scopeKey in input.lastSentDrafts) ||
      input.pendingSentValues?.get(scopeKey)?.has(null) === true
    ) {
      continue;
    }
    updates.push({ scopeKey, prompt: "" });
  }

  return updates;
}

function summarizeRightPanelSurface(surface: RightPanelSurface): WorkspaceRightPanelSurfaceSummary {
  switch (surface.kind) {
    case "file":
      return {
        id: surface.id,
        kind: surface.kind,
        relativePath: surface.relativePath,
        ...(surface.splitPdfPaths && surface.splitPdfPaths.length > 0
          ? { splitPdfPaths: [...surface.splitPdfPaths] }
          : {}),
      };
    case "council":
      return {
        id: surface.id,
        kind: surface.kind,
        councilId: surface.councilId,
      };
    case "device":
      return {
        id: surface.id,
        kind: surface.kind,
        ...(surface.title ? { title: surface.title } : {}),
      };
    default:
      return {
        id: surface.id,
        kind: surface.kind,
      };
  }
}

function snapshotRightPanel(): Record<string, WorkspaceRightPanelThreadSnapshot> {
  const byThreadKey = useRightPanelStore.getState().byThreadKey;
  const result: Record<string, WorkspaceRightPanelThreadSnapshot> = {};
  for (const [threadKey, panel] of Object.entries(byThreadKey)) {
    result[threadKey] = {
      isOpen: panel.isOpen,
      activeSurfaceId: panel.activeSurfaceId,
      surfaces: panel.surfaces.map(summarizeRightPanelSurface),
    };
  }
  return result;
}

function snapshotPdfViewState(): Record<string, WorkspacePdfViewEntry> {
  const byKey = usePdfViewStateStore.getState().byKey;
  const result: Record<string, WorkspacePdfViewEntry> = {};
  for (const [key, entry] of Object.entries(byKey)) {
    result[key] = {
      scrollTop: entry.scrollTop,
      scrollRatio: entry.scrollRatio,
      currentPage: entry.currentPage,
      zoomMode: entry.zoomMode,
      customScale: entry.customScale,
      rotation: entry.rotation,
      updatedAt: entry.updatedAt,
    };
  }
  return result;
}

function snapshotPromptStash(): WorkspacePromptStashEntry[] {
  return usePromptStashStore.getState().entries.map((entry) => ({
    id: entry.id,
    prompt: entry.prompt,
    createdAt: entry.createdAt,
  }));
}

function snapshotTextDrafts(): Record<string, string> {
  const state = useComposerDraftStore.getState();
  const result: Record<string, string> = {};
  for (const [threadKey, draft] of Object.entries(state.draftsByThreadKey)) {
    if (draft && draft.prompt.trim().length > 0) {
      result[threadKey] = draft.prompt;
    }
  }
  return result;
}

function buildVisibilitySnapshot(): {
  hiddenThreadKeys: string[];
  unhiddenThreadKeys: string[];
  hiddenEnvironmentIds: string[];
} {
  const hiddenStore = useSidebarHiddenThreadsStore.getState();
  const currentSettings = getClientSettings();
  return {
    hiddenThreadKeys: Object.keys(hiddenStore.hiddenThreadKeys).toSorted(),
    unhiddenThreadKeys: Object.keys(hiddenStore.unhiddenThreadKeys).toSorted(),
    hiddenEnvironmentIds: [...currentSettings.sidebarHiddenEnvironmentIds],
  };
}

function buildSidebarUiSnapshot() {
  const uiState = useUiStateStore.getState();
  return {
    projectScopeKey: uiState.sidebarProjectScopeKey,
    projectOrder: [...uiState.projectOrder],
    projectExpandedById: { ...uiState.projectExpandedById },
  };
}

function applyPanelCommand(command: WorkspacePanelCommand): void {
  const ref = parseScopedThreadKey(command.threadKey);
  if (!ref) return;
  const rightPanel = useRightPanelStore.getState();

  switch (command.action) {
    case "open_file":
      if (command.relativePath) {
        rightPanel.openFile(ref, command.relativePath, command.revealLine);
      }
      break;
    case "open_pdf_side_by_side":
      if (command.relativePath) {
        rightPanel.openPdfSideBySide(ref, command.relativePath);
      }
      break;
    case "add_split_pdf":
      if (command.surfaceId && command.relativePath) {
        rightPanel.addSplitPdf(ref, command.surfaceId, command.relativePath);
      }
      break;
    case "remove_split_pdf":
      if (command.surfaceId && command.relativePath) {
        rightPanel.removeSplitPdf(ref, command.surfaceId, command.relativePath);
      }
      break;
    case "open_kind":
      if (command.kind) {
        rightPanel.open(ref, command.kind);
      }
      break;
    case "open_council":
      if (command.councilId) {
        rightPanel.openCouncil(
          ref,
          command.councilId,
          command.councilLayout ? { layout: command.councilLayout } : undefined,
        );
      }
      break;
    case "activate_surface":
      if (command.surfaceId) {
        rightPanel.activateSurface(ref, command.surfaceId);
      }
      break;
    case "close_surface":
      if (command.surfaceId) {
        rightPanel.closeSurface(ref, command.surfaceId);
      }
      break;
    case "close_all_surfaces":
      rightPanel.closeAllSurfaces(ref);
      break;
    case "show_panel":
      rightPanel.show(ref);
      break;
    case "hide_panel":
      rightPanel.close(ref);
      break;
    case "set_pdf_view": {
      if (!command.relativePath) break;
      const pdfStore = usePdfViewStateStore.getState();
      const key = pdfViewStateKey(command.threadKey, command.relativePath);
      const existing: SavedPdfViewState | null = pdfStore.getSaved(key);
      pdfStore.save(key, {
        scrollTop: existing?.scrollTop ?? 0,
        scrollRatio: existing?.scrollRatio ?? 0,
        currentPage: Math.max(1, command.pdfPage ?? existing?.currentPage ?? 1),
        zoomMode: command.pdfZoomMode ?? existing?.zoomMode ?? "fit-width",
        customScale: command.pdfCustomScale ?? existing?.customScale ?? 1,
        rotation: command.pdfRotation ?? existing?.rotation ?? 0,
      });
      rightPanel.openFile(ref, command.relativePath);
      break;
    }
  }
}

/**
 * Keeps Base's server-authoritative workspace state in live bidirectional sync
 * with connected desktop/web stores so MCP tools can inspect and control
 * visibility, environments, panels, sidebar layout, preferences, and stash
 * without touching JSON files or localStorage.
 */
export function WorkspaceStateSyncCoordinator() {
  const primaryEnvironmentId = usePrimaryEnvironmentId();
  const primaryEnvironment = usePrimaryEnvironment();
  const { environments } = useEnvironments();
  const clientSettingsHydrated = useClientSettingsHydrated();
  const clientSettings = useClientSettings();
  const syncClientCommand = useAtomCommand(baseEnvironment.workspace.syncClient, {
    reportFailure: false,
  });

  const supportedEnvironmentId: EnvironmentId | null =
    primaryEnvironmentId !== null &&
    primaryEnvironment?.serverConfig?.environment.capabilities.workspaceState === true
      ? primaryEnvironmentId
      : null;

  const workspaceAtom = useMemo(
    () =>
      supportedEnvironmentId
        ? baseEnvironment.workspace.state({ environmentId: supportedEnvironmentId, input: {} })
        : EMPTY_WORKSPACE_ATOM,
    [supportedEnvironmentId],
  );
  const remoteResult = useAtomValue(workspaceAtom);
  const remoteState = AsyncResult.isSuccess(remoteResult) ? remoteResult.value : null;

  const [remoteInitialized, setRemoteInitialized] = useState(false);

  const applyingRemoteRef = useRef(false);
  const pendingRemoteSettingsWritesRef = useRef(0);
  const initializedRemoteRef = useRef(false);
  const lastRemoteRevisionRef = useRef(-1);
  const lastRemoteStateRef = useRef<BaseWorkspaceState | null>(null);
  const lastAppliedPrefsRevisionRef = useRef(-1);
  const processedCommandIdsRef = useRef(new Set<string>());
  const lastRemoteStashIdsRef = useRef<string[] | null>(null);
  const lastRemoteDraftsRef = useRef<Record<string, string> | null>(null);
  const lastSentDraftsRef = useRef<Record<string, string>>({});
  const pendingSentDraftValuesRef = useRef(new Map<string, Set<string | null>>());
  const lastSentEnvSigRef = useRef("");
  const lastSentSliceSigsRef = useRef<Partial<Record<SyncSlice, string>>>({});
  const dirtySlicesRef = useRef(new Set<SyncSlice>());
  const pendingPatchTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pendingPayloadRef = useRef<WorkspaceSyncClientInput>({});

  const cancelPendingLocalSync = useCallback(() => {
    if (pendingPatchTimerRef.current !== null) {
      clearTimeout(pendingPatchTimerRef.current);
      pendingPatchTimerRef.current = null;
    }
    dirtySlicesRef.current.clear();
    pendingPayloadRef.current = {};
  }, []);

  const seedSliceSignaturesFromStores = useCallback(
    (overrides?: {
      readonly hiddenEnvironmentIds?: ReadonlyArray<string>;
      readonly clientPreferencesValues?: Readonly<Record<string, unknown>>;
    }) => {
      const visibility = buildVisibilitySnapshot();
      if (overrides?.hiddenEnvironmentIds !== undefined) {
        visibility.hiddenEnvironmentIds = [...overrides.hiddenEnvironmentIds];
      }
      const drafts = snapshotTextDrafts();
      lastSentDraftsRef.current = drafts;
      lastSentSliceSigsRef.current = {
        visibility: JSON.stringify(visibility),
        sidebarUi: JSON.stringify(buildSidebarUiSnapshot()),
        rightPanel: JSON.stringify(snapshotRightPanel()),
        pdfView: JSON.stringify(snapshotPdfViewState()),
        clientPreferences: JSON.stringify(
          overrides?.clientPreferencesValues ?? { ...getClientSettings() },
        ),
        promptStash: JSON.stringify(snapshotPromptStash()),
        drafts: JSON.stringify(drafts),
      };
    },
    [],
  );

  const recordSentDraftDiff = useCallback((nextDrafts: Record<string, string>) => {
    const prevDrafts = lastSentDraftsRef.current;
    const pending = pendingSentDraftValuesRef.current;
    for (const [scopeKey, prompt] of Object.entries(nextDrafts)) {
      if (prevDrafts[scopeKey] === prompt) continue;
      let values = pending.get(scopeKey);
      if (!values) {
        values = new Set();
        pending.set(scopeKey, values);
      }
      values.add(prompt);
    }
    for (const scopeKey of Object.keys(prevDrafts)) {
      if (scopeKey in nextDrafts) continue;
      let values = pending.get(scopeKey);
      if (!values) {
        values = new Set();
        pending.set(scopeKey, values);
      }
      values.add(null);
    }
    lastSentDraftsRef.current = nextDrafts;
  }, []);

  const collectDirtySlicePayload = useCallback((): WorkspaceSyncClientInput => {
    const dirty = dirtySlicesRef.current;
    if (dirty.size === 0) return {};
    const slices = [...dirty];
    dirty.clear();

    const payload: Record<string, unknown> = {};
    for (const slice of slices) {
      switch (slice) {
        case "visibility": {
          const visibility = buildVisibilitySnapshot();
          const sig = JSON.stringify(visibility);
          if (sig !== lastSentSliceSigsRef.current.visibility) {
            lastSentSliceSigsRef.current.visibility = sig;
            payload.hiddenThreadKeys = visibility.hiddenThreadKeys;
            payload.unhiddenThreadKeys = visibility.unhiddenThreadKeys;
            payload.hiddenEnvironmentIds = visibility.hiddenEnvironmentIds;
          }
          break;
        }
        case "sidebarUi": {
          const sidebarUi = buildSidebarUiSnapshot();
          const sig = JSON.stringify(sidebarUi);
          if (sig !== lastSentSliceSigsRef.current.sidebarUi) {
            lastSentSliceSigsRef.current.sidebarUi = sig;
            payload.sidebarUi = sidebarUi;
          }
          break;
        }
        case "rightPanel": {
          const rightPanel = snapshotRightPanel();
          const sig = JSON.stringify(rightPanel);
          if (sig !== lastSentSliceSigsRef.current.rightPanel) {
            lastSentSliceSigsRef.current.rightPanel = sig;
            payload.rightPanelByThread = rightPanel;
          }
          break;
        }
        case "pdfView": {
          const pdfView = snapshotPdfViewState();
          const sig = JSON.stringify(pdfView);
          if (sig !== lastSentSliceSigsRef.current.pdfView) {
            lastSentSliceSigsRef.current.pdfView = sig;
            payload.pdfViewStateByKey = pdfView;
          }
          break;
        }
        case "clientPreferences": {
          const values = { ...getClientSettings() };
          const sig = JSON.stringify(values);
          if (sig !== lastSentSliceSigsRef.current.clientPreferences) {
            lastSentSliceSigsRef.current.clientPreferences = sig;
            payload.clientPreferencesValues = values;
          }
          break;
        }
        case "promptStash": {
          const promptStash = snapshotPromptStash();
          const sig = JSON.stringify(promptStash);
          if (sig !== lastSentSliceSigsRef.current.promptStash) {
            lastSentSliceSigsRef.current.promptStash = sig;
            payload.promptStash = promptStash;
          }
          break;
        }
        case "drafts": {
          const drafts = snapshotTextDrafts();
          const sig = JSON.stringify(drafts);
          if (sig !== lastSentSliceSigsRef.current.drafts) {
            lastSentSliceSigsRef.current.drafts = sig;
            recordSentDraftDiff(drafts);
            payload.draftsByScope = drafts;
          }
          break;
        }
      }
    }
    return payload as WorkspaceSyncClientInput;
  }, [recordSentDraftDiff]);

  const flushSync = useCallback(
    (environmentId: EnvironmentId) => {
      const dirtyPayload =
        initializedRemoteRef.current &&
        !applyingRemoteRef.current &&
        pendingRemoteSettingsWritesRef.current === 0
          ? collectDirtySlicePayload()
          : {};
      const payload: WorkspaceSyncClientInput = {
        ...pendingPayloadRef.current,
        ...dirtyPayload,
      };
      pendingPayloadRef.current = {};
      if (Object.keys(payload).length === 0) return;
      void syncClientCommand({ environmentId, input: payload }).catch(() => undefined);
    },
    [collectDirtySlicePayload, syncClientCommand],
  );

  const enqueueSync = useCallback(
    (environmentId: EnvironmentId, partial: WorkspaceSyncClientInput, immediate = false) => {
      pendingPayloadRef.current = {
        ...pendingPayloadRef.current,
        ...partial,
      };
      if (pendingPatchTimerRef.current !== null) {
        clearTimeout(pendingPatchTimerRef.current);
        pendingPatchTimerRef.current = null;
      }
      if (immediate) {
        flushSync(environmentId);
        return;
      }
      pendingPatchTimerRef.current = setTimeout(() => {
        pendingPatchTimerRef.current = null;
        flushSync(environmentId);
      }, LOCAL_SYNC_DEBOUNCE_MS);
    },
    [flushSync],
  );

  const markSlicesDirty = useCallback(
    (environmentId: EnvironmentId, slices: ReadonlyArray<SyncSlice>) => {
      if (
        !initializedRemoteRef.current ||
        applyingRemoteRef.current ||
        pendingRemoteSettingsWritesRef.current > 0
      ) {
        return;
      }
      for (const slice of slices) {
        dirtySlicesRef.current.add(slice);
      }
      let hasDiscreteSlice = false;
      for (const slice of dirtySlicesRef.current) {
        if (!isHighFrequencySlice(slice)) {
          hasDiscreteSlice = true;
          break;
        }
      }
      const delayMs = hasDiscreteSlice ? LOCAL_SYNC_DEBOUNCE_MS : HIGH_FREQ_SYNC_DEBOUNCE_MS;
      if (pendingPatchTimerRef.current !== null) {
        clearTimeout(pendingPatchTimerRef.current);
      }
      pendingPatchTimerRef.current = setTimeout(() => {
        pendingPatchTimerRef.current = null;
        flushSync(environmentId);
      }, delayMs);
    },
    [flushSync],
  );

  useEffect(() => () => cancelPendingLocalSync(), [cancelPendingLocalSync]);

  // Reset per-environment tracking when primary environment changes.
  useEffect(() => {
    cancelPendingLocalSync();
    initializedRemoteRef.current = false;
    setRemoteInitialized(false);
    pendingRemoteSettingsWritesRef.current = 0;
    lastRemoteRevisionRef.current = -1;
    lastRemoteStateRef.current = null;
    lastAppliedPrefsRevisionRef.current = -1;
    processedCommandIdsRef.current.clear();
    lastRemoteStashIdsRef.current = null;
    lastRemoteDraftsRef.current = null;
    lastSentDraftsRef.current = {};
    pendingSentDraftValuesRef.current.clear();
    lastSentEnvSigRef.current = "";
    lastSentSliceSigsRef.current = {};
  }, [cancelPendingLocalSync, supportedEnvironmentId]);

  // 1. Remote -> Local apply whenever the server publishes a newer revision.
  useEffect(() => {
    if (!supportedEnvironmentId || !remoteState || !clientSettingsHydrated) return;
    if (remoteState.revision <= lastRemoteRevisionRef.current) return;
    lastRemoteRevisionRef.current = remoteState.revision;

    const prevRemote = lastRemoteStateRef.current;
    const isInitialSnapshot = !initializedRemoteRef.current;

    if (isInitialSnapshot) {
      // Seed already-existing command IDs so reloads never replay old UI commands.
      for (const command of remoteState.panelCommands) {
        processedCommandIdsRef.current.add(command.id);
      }
      // On brand-new server state (revision 0), migrate any local hidden threads/envs up once.
      if (remoteState.revision === 0) {
        const localHidden = useSidebarHiddenThreadsStore.getState();
        const localHiddenKeys = Object.keys(localHidden.hiddenThreadKeys).toSorted();
        const localUnhiddenKeys = Object.keys(localHidden.unhiddenThreadKeys).toSorted();
        const localHiddenEnvIds = getClientSettings().sidebarHiddenEnvironmentIds;
        if (
          localHiddenKeys.length > 0 ||
          localUnhiddenKeys.length > 0 ||
          localHiddenEnvIds.length > 0
        ) {
          const mergedHiddenEnvs = [
            ...new Set([...remoteState.hiddenEnvironmentIds, ...localHiddenEnvIds]),
          ];
          enqueueSync(
            supportedEnvironmentId,
            {
              hiddenThreadKeys: localHiddenKeys,
              unhiddenThreadKeys: localUnhiddenKeys,
              hiddenEnvironmentIds: mergedHiddenEnvs,
            },
            true,
          );
        }
        lastRemoteStashIdsRef.current = remoteState.promptStash.map((entry) => entry.id);
        lastRemoteDraftsRef.current = { ...remoteState.draftsByScope };
        lastSentDraftsRef.current = { ...remoteState.draftsByScope };
        lastRemoteStateRef.current = remoteState;
        initializedRemoteRef.current = true;
        setRemoteInitialized(true);
        // Push initial local UI state up to the brand-new server state.
        markSlicesDirty(supportedEnvironmentId, ALL_SYNC_SLICES);
        return;
      }
      // Drop any queued local debounce before applying the initial authoritative snapshot.
      cancelPendingLocalSync();
    }

    applyingRemoteRef.current = true;
    let effectiveHiddenEnvs: ReadonlyArray<string> | undefined;
    let effectiveSettingsValues: Readonly<Record<string, unknown>> | undefined;
    try {
      // Hidden threads + unhidden overrides + hidden environments
      const visibilityChangedRemotely =
        isInitialSnapshot ||
        prevRemote === null ||
        !stringArraysEqual(prevRemote.hiddenThreadKeys, remoteState.hiddenThreadKeys) ||
        !stringArraysEqual(prevRemote.unhiddenThreadKeys, remoteState.unhiddenThreadKeys) ||
        !stringArraysEqual(prevRemote.hiddenEnvironmentIds, remoteState.hiddenEnvironmentIds);

      let nextSettingsPreview: Record<string, unknown> | undefined;
      if (visibilityChangedRemotely) {
        const hiddenStore = useSidebarHiddenThreadsStore.getState();
        const localHiddenKeys = Object.keys(hiddenStore.hiddenThreadKeys).toSorted();
        const localUnhiddenKeys = Object.keys(hiddenStore.unhiddenThreadKeys).toSorted();
        const remoteHiddenKeysSorted = [...remoteState.hiddenThreadKeys].toSorted();
        const remoteUnhiddenKeysSorted = [...remoteState.unhiddenThreadKeys].toSorted();
        if (
          !stringArraysEqual(localHiddenKeys, remoteHiddenKeysSorted) ||
          !stringArraysEqual(localUnhiddenKeys, remoteUnhiddenKeysSorted)
        ) {
          hiddenStore.replaceAll({
            hiddenThreadKeys: remoteState.hiddenThreadKeys,
            unhiddenThreadKeys: remoteState.unhiddenThreadKeys,
          });
          dirtySlicesRef.current.delete("visibility");
        }

        const currentSettings = getClientSettings();
        if (
          !stringArraysEqual(
            currentSettings.sidebarHiddenEnvironmentIds,
            remoteState.hiddenEnvironmentIds,
          )
        ) {
          effectiveHiddenEnvs = [...remoteState.hiddenEnvironmentIds];
          nextSettingsPreview = {
            ...currentSettings,
            sidebarHiddenEnvironmentIds: [...remoteState.hiddenEnvironmentIds],
          };
          dirtySlicesRef.current.delete("visibility");
          pendingRemoteSettingsWritesRef.current += 1;
          void persistClientSettingsPatch({
            sidebarHiddenEnvironmentIds: [...remoteState.hiddenEnvironmentIds],
          })
            .catch(() => undefined)
            .finally(() => {
              pendingRemoteSettingsWritesRef.current = Math.max(
                0,
                pendingRemoteSettingsWritesRef.current - 1,
              );
            });
        }

        if (!isInitialSnapshot) {
          const visibility = buildVisibilitySnapshot();
          if (effectiveHiddenEnvs !== undefined) {
            visibility.hiddenEnvironmentIds = [...effectiveHiddenEnvs];
          }
          lastSentSliceSigsRef.current.visibility = JSON.stringify(visibility);
        }
      }

      // Pending client preferences patch from MCP
      const pendingPatch = remoteState.clientPreferences.pendingPatch;
      if (pendingPatch !== null && pendingPatch.revision > lastAppliedPrefsRevisionRef.current) {
        lastAppliedPrefsRevisionRef.current = pendingPatch.revision;
        const patch = pendingPatch.patch as ClientSettingsPatch;
        nextSettingsPreview = { ...(nextSettingsPreview ?? getClientSettings()), ...patch };
        effectiveSettingsValues = nextSettingsPreview;
        dirtySlicesRef.current.delete("clientPreferences");
        pendingRemoteSettingsWritesRef.current += 1;
        void persistClientSettingsPatch(patch)
          .then(() => {
            const updatedValues = { ...getClientSettings() };
            lastSentSliceSigsRef.current.clientPreferences = JSON.stringify(updatedValues);
            enqueueSync(
              supportedEnvironmentId,
              {
                ackClientPreferencesPatchRevision: pendingPatch.revision,
                clientPreferencesValues: updatedValues,
              },
              true,
            );
          })
          .catch(() => undefined)
          .finally(() => {
            pendingRemoteSettingsWritesRef.current = Math.max(
              0,
              pendingRemoteSettingsWritesRef.current - 1,
            );
          });
      } else if (nextSettingsPreview !== undefined) {
        effectiveSettingsValues = nextSettingsPreview;
      }

      // Sidebar UI state (only overwrite when remote sidebarUi actually changed)
      const sidebarUiChangedRemotely =
        isInitialSnapshot ||
        prevRemote === null ||
        !sidebarUiEqual(prevRemote.sidebarUi, remoteState.sidebarUi);
      if (
        sidebarUiChangedRemotely &&
        (!isInitialSnapshot ||
          remoteState.sidebarUi.projectScopeKey !== null ||
          remoteState.sidebarUi.projectOrder.length > 0 ||
          Object.keys(remoteState.sidebarUi.projectExpandedById).length > 0)
      ) {
        const uiState = useUiStateStore.getState();
        let sidebarUpdated = false;
        if (uiState.sidebarProjectScopeKey !== remoteState.sidebarUi.projectScopeKey) {
          uiState.setSidebarProjectScopeKey(remoteState.sidebarUi.projectScopeKey);
          sidebarUpdated = true;
        }
        if (
          remoteState.sidebarUi.projectOrder.length > 0 &&
          !stringArraysEqual(uiState.projectOrder, remoteState.sidebarUi.projectOrder)
        ) {
          useUiStateStore.setState({ projectOrder: [...remoteState.sidebarUi.projectOrder] });
          sidebarUpdated = true;
        }
        const expandedEntries = Object.entries(remoteState.sidebarUi.projectExpandedById);
        for (const [projectId, expanded] of expandedEntries) {
          if (uiState.projectExpandedById[projectId] !== expanded) {
            uiState.setProjectExpanded(projectId, expanded);
            sidebarUpdated = true;
          }
        }
        if (sidebarUpdated) {
          dirtySlicesRef.current.delete("sidebarUi");
        }
        if (!isInitialSnapshot) {
          lastSentSliceSigsRef.current.sidebarUi = JSON.stringify(buildSidebarUiSnapshot());
        }
      }

      // Apply any newly arrived panel commands
      let appliedPanelCommand = false;
      for (const command of remoteState.panelCommands) {
        if (processedCommandIdsRef.current.has(command.id)) continue;
        processedCommandIdsRef.current.add(command.id);
        applyPanelCommand(command);
        appliedPanelCommand = true;
      }
      if (appliedPanelCommand && !isInitialSnapshot) {
        lastSentSliceSigsRef.current.rightPanel = JSON.stringify(snapshotRightPanel());
        lastSentSliceSigsRef.current.pdfView = JSON.stringify(snapshotPdfViewState());
      }

      // Reconcile prompt stash entries changed remotely (skipping our own echoed writes)
      const prevStashIds = lastRemoteStashIdsRef.current;
      const nextStashIds = remoteState.promptStash.map((entry) => entry.id);
      if (
        prevStashIds !== null &&
        !stringArraysEqual(prevStashIds, nextStashIds) &&
        JSON.stringify(remoteState.promptStash) !== lastSentSliceSigsRef.current.promptStash
      ) {
        const stashStore = usePromptStashStore.getState();
        const localById = new Map(stashStore.entries.map((entry) => [entry.id, entry]));
        const nextRemoteSet = new Set(nextStashIds);
        for (const entry of remoteState.promptStash) {
          if (!localById.has(entry.id)) {
            stashStore.stashEntry({
              id: entry.id,
              prompt: entry.prompt,
              createdAt: entry.createdAt,
              attachments: [],
              droppedImageNames: [],
            });
          }
        }
        for (const prevId of prevStashIds) {
          if (!nextRemoteSet.has(prevId)) {
            const localEntry = localById.get(prevId);
            if (localEntry && localEntry.attachments.length === 0) {
              stashStore.takeEntry(prevId);
            }
          }
        }
        dirtySlicesRef.current.delete("promptStash");
        lastSentSliceSigsRef.current.promptStash = JSON.stringify(snapshotPromptStash());
      }
      lastRemoteStashIdsRef.current = nextStashIds;

      // Reconcile text drafts changed externally (never clobbering active typing on self-echo)
      const prevDrafts = lastRemoteDraftsRef.current;
      if (prevDrafts !== null) {
        const externalDraftUpdates = computeRemoteDraftPatch({
          prevRemoteDrafts: prevDrafts,
          nextRemoteDrafts: remoteState.draftsByScope,
          lastSentDrafts: lastSentDraftsRef.current,
          pendingSentValues: pendingSentDraftValuesRef.current,
        });

        // Retire acknowledged self-sent draft values from the pending set.
        for (const [scopeKey, values] of pendingSentDraftValuesRef.current) {
          const echoedValue =
            scopeKey in remoteState.draftsByScope
              ? (remoteState.draftsByScope[scopeKey] ?? null)
              : null;
          if (values.has(echoedValue)) {
            values.delete(echoedValue);
            if (values.size === 0) {
              pendingSentDraftValuesRef.current.delete(scopeKey);
            }
          }
        }

        if (externalDraftUpdates.length > 0) {
          const draftStore = useComposerDraftStore.getState();
          const nextLastSent = { ...lastSentDraftsRef.current };
          for (const update of externalDraftUpdates) {
            const ref = parseScopedThreadKey(update.scopeKey);
            if (ref) {
              draftStore.setPrompt(ref, update.prompt);
            }
            if (update.prompt.trim().length > 0) {
              nextLastSent[update.scopeKey] = update.prompt;
            } else {
              delete nextLastSent[update.scopeKey];
            }
          }
          lastSentDraftsRef.current = nextLastSent;
          dirtySlicesRef.current.delete("drafts");
          lastSentSliceSigsRef.current.drafts = JSON.stringify(snapshotTextDrafts());
        }
      }
      lastRemoteDraftsRef.current = { ...remoteState.draftsByScope };
      lastRemoteStateRef.current = remoteState;

      // Only seed all 7 store signatures once on initial snapshot; incremental
      // revisions above update only the slices that actually changed remotely.
      if (isInitialSnapshot) {
        seedSliceSignaturesFromStores({
          ...(effectiveHiddenEnvs !== undefined
            ? { hiddenEnvironmentIds: effectiveHiddenEnvs }
            : {}),
          ...(effectiveSettingsValues !== undefined
            ? { clientPreferencesValues: effectiveSettingsValues }
            : {}),
        });
      }
    } finally {
      applyingRemoteRef.current = false;
    }

    if (isInitialSnapshot) {
      initializedRemoteRef.current = true;
      setRemoteInitialized(true);
    }
  }, [
    cancelPendingLocalSync,
    clientSettingsHydrated,
    enqueueSync,
    markSlicesDirty,
    remoteState,
    seedSliceSignaturesFromStores,
    supportedEnvironmentId,
  ]);

  // 2. Report known environments catalog (local + remote, including offline) to primary server.
  useEffect(() => {
    if (!supportedEnvironmentId || !remoteInitialized) return;
    const nowIso = new Date().toISOString();
    const records: KnownEnvironmentRecord[] = environments.map((env) => ({
      environmentId: env.environmentId,
      label: env.label,
      displayUrl: env.displayUrl,
      isPrimary: env.environmentId === primaryEnvironmentId,
      connected: env.connection.phase === "connected",
      enabled: env.entry.enabled,
      updatedAt: nowIso,
    }));
    const sig = JSON.stringify(records.map(({ updatedAt: _ignored, ...rest }) => rest));
    if (sig === lastSentEnvSigRef.current) return;
    lastSentEnvSigRef.current = sig;
    enqueueSync(supportedEnvironmentId, { knownEnvironments: records }, true);
  }, [enqueueSync, environments, primaryEnvironmentId, remoteInitialized, supportedEnvironmentId]);

  // 3. Subscribe to local UI stores once remote initialization completes.
  // Subscribers only mark individual slices dirty so debouncing happens BEFORE
  // cloning or stringifying state.
  useEffect(() => {
    if (!supportedEnvironmentId || !clientSettingsHydrated || !remoteInitialized) return;

    const unsubHidden = useSidebarHiddenThreadsStore.subscribe(() =>
      markSlicesDirty(supportedEnvironmentId, ["visibility"]),
    );
    const unsubRightPanel = useRightPanelStore.subscribe(() =>
      markSlicesDirty(supportedEnvironmentId, ["rightPanel"]),
    );
    const unsubPdf = usePdfViewStateStore.subscribe(() =>
      markSlicesDirty(supportedEnvironmentId, ["pdfView"]),
    );
    const unsubUi = useUiStateStore.subscribe(() =>
      markSlicesDirty(supportedEnvironmentId, ["sidebarUi"]),
    );
    const unsubStash = usePromptStashStore.subscribe(() =>
      markSlicesDirty(supportedEnvironmentId, ["promptStash"]),
    );
    const unsubDrafts = useComposerDraftStore.subscribe(() =>
      markSlicesDirty(supportedEnvironmentId, ["drafts"]),
    );

    return () => {
      unsubHidden();
      unsubRightPanel();
      unsubPdf();
      unsubUi();
      unsubStash();
      unsubDrafts();
    };
  }, [clientSettingsHydrated, markSlicesDirty, remoteInitialized, supportedEnvironmentId]);

  // 4. Mirror local clientSettings changes without churning store subscriptions.
  useEffect(() => {
    if (!supportedEnvironmentId || !clientSettingsHydrated || !remoteInitialized) return;
    void clientSettings;
    markSlicesDirty(supportedEnvironmentId, ["visibility", "clientPreferences"]);
  }, [
    clientSettings,
    clientSettingsHydrated,
    markSlicesDirty,
    remoteInitialized,
    supportedEnvironmentId,
  ]);

  return null;
}
