import {
  BaseWorkspaceState,
  ClientSettingsSchema,
  type KnownEnvironmentRecord,
  type WorkspaceMutateInput,
  type WorkspacePanelCommand,
  type WorkspacePromptStashEntry,
  WorkspaceStateError,
  type WorkspaceSyncClientInput,
} from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as Crypto from "effect/Crypto";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as PubSub from "effect/PubSub";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";

import * as ServerConfig from "../config.ts";
import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import { subscribeBeforeSnapshot } from "../utils/subscribeBeforeSnapshot.ts";

const WORKSPACE_STATE_FILENAME = "workspace-state.json";
const CLIENT_SETTINGS_FILENAME = "client-settings.json";
const MAX_PANEL_COMMANDS = 30;
const MAX_PDF_VIEW_ENTRIES = 250;
const MAX_PROMPT_STASH_ENTRIES = 20;
const MAX_DRAFT_SCOPES = 500;
const MAX_RIGHT_PANEL_THREADS = 250;

const decodeWorkspaceStateJson = Schema.decodeUnknownEffect(
  Schema.fromJsonString(BaseWorkspaceState),
);
const encodeWorkspaceStateJson = Schema.encodeSync(Schema.fromJsonString(BaseWorkspaceState));
const LegacyClientSettingsHiddenEnvs = Schema.Struct({
  sidebarHiddenEnvironmentIds: Schema.optional(Schema.Array(Schema.String)),
});
const decodeLegacyClientSettingsJson = Schema.decodeUnknownEffect(
  Schema.fromJsonString(LegacyClientSettingsHiddenEnvs),
);
const decodeDefaultWorkspaceState = Schema.decodeUnknownEffect(BaseWorkspaceState);

const CLIENT_SETTINGS_FIELDS = ClientSettingsSchema.fields as Record<string, Schema.Top>;

function uniqueNonEmptyStrings(values: Iterable<string>): string[] {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const value of values) {
    const trimmed = value.trim();
    if (trimmed.length === 0 || seen.has(trimmed)) continue;
    seen.add(trimmed);
    result.push(trimmed);
  }
  return result;
}

function environmentIdFromScopedThreadKey(threadKey: string): string | null {
  const separatorIndex = threadKey.indexOf(":");
  if (separatorIndex <= 0 || separatorIndex >= threadKey.length - 1) {
    return null;
  }
  return threadKey.slice(0, separatorIndex);
}

function prunePdfViewState<T extends { readonly updatedAt: number }>(
  byKey: Readonly<Record<string, T>>,
): Record<string, T> {
  const entries = Object.entries(byKey);
  if (entries.length <= MAX_PDF_VIEW_ENTRIES) {
    return { ...byKey };
  }
  entries.sort((left, right) => right[1].updatedAt - left[1].updatedAt);
  return Object.fromEntries(entries.slice(0, MAX_PDF_VIEW_ENTRIES));
}

function capRecordEntries<T>(
  record: Readonly<Record<string, T>>,
  maxEntries: number,
): Record<string, T> {
  const entries = Object.entries(record);
  if (entries.length <= maxEntries) {
    return { ...record };
  }
  return Object.fromEntries(entries.slice(-maxEntries));
}

function mergeKnownEnvironments(
  existing: ReadonlyArray<KnownEnvironmentRecord>,
  incoming: ReadonlyArray<KnownEnvironmentRecord>,
  localRecord: KnownEnvironmentRecord,
): KnownEnvironmentRecord[] {
  const byId = new Map<string, KnownEnvironmentRecord>();
  for (const entry of existing) {
    byId.set(entry.environmentId, entry);
  }
  for (const entry of incoming) {
    byId.set(entry.environmentId, entry);
  }
  const existingLocal = byId.get(localRecord.environmentId);
  byId.set(localRecord.environmentId, {
    ...localRecord,
    displayUrl: existingLocal?.displayUrl ?? localRecord.displayUrl,
    isPrimary: existingLocal?.isPrimary ?? true,
    connected: true,
    enabled: true,
  });
  return [...byId.values()].toSorted((left, right) => {
    if (left.isPrimary !== right.isPrimary) return left.isPrimary ? -1 : 1;
    return left.label.localeCompare(right.label);
  });
}

function validateClientPreferencesPatch(
  rawPatch: Readonly<Record<string, unknown>>,
): Effect.Effect<Record<string, unknown>, WorkspaceStateError> {
  return Effect.gen(function* () {
    const validated: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(rawPatch)) {
      const fieldSchema = Object.hasOwn(CLIENT_SETTINGS_FIELDS, key)
        ? CLIENT_SETTINGS_FIELDS[key]
        : undefined;
      if (fieldSchema === undefined) {
        return yield* new WorkspaceStateError({
          code: "invalid_request",
          message: `Unknown client preference key: ${key}`,
        });
      }
      validated[key] = yield* Schema.decodeUnknownEffect(
        fieldSchema as Schema.Codec<unknown, unknown, never, never>,
      )(value).pipe(
        Effect.mapError(
          (error) =>
            new WorkspaceStateError({
              code: "invalid_request",
              message: `Invalid value for client preference "${key}": ${error.message}`,
            }),
        ),
      );
    }
    return validated;
  });
}

export class WorkspaceStateService extends Context.Service<
  WorkspaceStateService,
  {
    readonly get: () => Effect.Effect<BaseWorkspaceState>;
    readonly subscribe: () => Stream.Stream<BaseWorkspaceState>;
    readonly syncClient: (
      input: WorkspaceSyncClientInput,
    ) => Effect.Effect<BaseWorkspaceState, WorkspaceStateError>;
    readonly mutate: (
      input: WorkspaceMutateInput,
    ) => Effect.Effect<BaseWorkspaceState, WorkspaceStateError>;
  }
>()("t3/workspace/WorkspaceStateService") {}

export const makeWorkspaceStateService = Effect.gen(function* () {
  const config = yield* ServerConfig.ServerConfig;
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const crypto = yield* Crypto.Crypto;
  const serverEnvironment = yield* ServerEnvironment.ServerEnvironment;

  const descriptor = yield* serverEnvironment.getDescriptor;
  const statePath = path.join(config.stateDir, WORKSPACE_STATE_FILENAME);
  const clientSettingsPath = path.join(config.stateDir, CLIENT_SETTINGS_FILENAME);
  const nowIso = DateTime.formatIso(yield* DateTime.now);

  const localEnvironmentRecord = (timestamp: string): KnownEnvironmentRecord => ({
    environmentId: descriptor.environmentId,
    label: descriptor.label,
    displayUrl: null,
    isPrimary: true,
    connected: true,
    enabled: true,
    updatedAt: timestamp,
  });

  const nextUuid = crypto.randomUUIDv4.pipe(
    Effect.mapError(
      (cause) =>
        new WorkspaceStateError({
          code: "storage_failed",
          message: "Could not generate workspace state identifier.",
          cause,
        }),
    ),
  );

  const readLegacyHiddenEnvironmentIds = fs.readFileString(clientSettingsPath).pipe(
    Effect.flatMap((raw) => decodeLegacyClientSettingsJson(raw)),
    Effect.map((parsed) => uniqueNonEmptyStrings(parsed.sidebarHiddenEnvironmentIds ?? [])),
    Effect.orElseSucceed(() => [] as string[]),
  );

  const loadInitialState = Effect.gen(function* () {
    const exists = yield* fs.exists(statePath).pipe(Effect.orElseSucceed(() => false));
    if (exists) {
      const rawOption = yield* fs.readFileString(statePath).pipe(Effect.option);
      if (rawOption._tag === "Some" && rawOption.value.trim().length > 0) {
        const decoded = yield* decodeWorkspaceStateJson(rawOption.value).pipe(Effect.option);
        if (decoded._tag === "Some") {
          const loaded = decoded.value;
          return {
            ...loaded,
            knownEnvironments: mergeKnownEnvironments(
              loaded.knownEnvironments,
              [],
              localEnvironmentRecord(nowIso),
            ),
          } satisfies BaseWorkspaceState;
        }
        // Preserve corrupt state file before falling back to defaults.
        const backupPath = path.join(
          config.stateDir,
          `workspace-state.corrupt-${nowIso.replaceAll(":", "-")}.json`,
        );
        yield* fs.writeFileString(backupPath, rawOption.value).pipe(Effect.ignore);
      }
    }

    const legacyHiddenEnvironmentIds = yield* readLegacyHiddenEnvironmentIds;
    const base = yield* decodeDefaultWorkspaceState({}).pipe(Effect.orDie);
    return {
      ...base,
      hiddenEnvironmentIds: legacyHiddenEnvironmentIds,
      knownEnvironments: [localEnvironmentRecord(nowIso)],
      updatedAt: nowIso,
    } satisfies BaseWorkspaceState;
  });

  const initialState = yield* loadInitialState;
  const stateRef = yield* Ref.make<BaseWorkspaceState>(initialState);
  const pubsub = yield* PubSub.unbounded<BaseWorkspaceState>();
  const writeLock = Semaphore.makeUnsafe(1);

  const persistState = (next: BaseWorkspaceState): Effect.Effect<void, WorkspaceStateError> =>
    Effect.scoped(
      Effect.gen(function* () {
        yield* fs.makeDirectory(config.stateDir, { recursive: true });
        const tempPath = yield* fs.makeTempFileScoped({
          directory: config.stateDir,
          prefix: ".workspace-state-",
        });
        yield* fs.writeFileString(tempPath, `${encodeWorkspaceStateJson(next)}\n`);
        yield* fs.rename(tempPath, statePath);
      }),
    ).pipe(
      Effect.mapError(
        (cause) =>
          new WorkspaceStateError({
            code: "storage_failed",
            message: "Could not persist workspace state.",
            cause,
          }),
      ),
    );

  const commit = (
    updater: (
      current: BaseWorkspaceState,
      timestamp: string,
      nowMs: number,
    ) => Effect.Effect<BaseWorkspaceState, WorkspaceStateError>,
  ): Effect.Effect<BaseWorkspaceState, WorkspaceStateError> =>
    writeLock.withPermits(1)(
      Effect.gen(function* () {
        const current = yield* Ref.get(stateRef);
        const now = yield* DateTime.now;
        const timestamp = DateTime.formatIso(now);
        const nowMs = DateTime.toEpochMillis(now);
        const next = yield* updater(current, timestamp, nowMs);
        yield* persistState(next);
        yield* Ref.set(stateRef, next);
        yield* PubSub.publish(pubsub, next);
        return next;
      }),
    );

  const get: WorkspaceStateService["Service"]["get"] = () => Ref.get(stateRef);

  const subscribe: WorkspaceStateService["Service"]["subscribe"] = () =>
    Stream.unwrap(
      subscribeBeforeSnapshot(pubsub, Ref.get(stateRef), writeLock).pipe(
        Effect.map(({ latest, changes }) => Stream.concat(Stream.succeed(latest), changes)),
      ),
    );

  const syncClient: WorkspaceStateService["Service"]["syncClient"] = Effect.fn(
    "WorkspaceStateService.syncClient",
  )(function* (input) {
    return yield* commit((current, timestamp) =>
      Effect.sync(() => {
        const hiddenThreadKeys =
          input.hiddenThreadKeys !== undefined
            ? uniqueNonEmptyStrings(input.hiddenThreadKeys)
            : current.hiddenThreadKeys;
        const unhiddenThreadKeys =
          input.unhiddenThreadKeys !== undefined
            ? uniqueNonEmptyStrings(input.unhiddenThreadKeys)
            : current.unhiddenThreadKeys;
        const hiddenEnvironmentIds =
          input.hiddenEnvironmentIds !== undefined
            ? uniqueNonEmptyStrings(input.hiddenEnvironmentIds)
            : current.hiddenEnvironmentIds;
        const knownEnvironments =
          input.knownEnvironments !== undefined
            ? mergeKnownEnvironments(
                current.knownEnvironments,
                input.knownEnvironments,
                localEnvironmentRecord(timestamp),
              )
            : current.knownEnvironments;
        const sidebarUi = input.sidebarUi !== undefined ? input.sidebarUi : current.sidebarUi;
        const rightPanelByThread =
          input.rightPanelByThread !== undefined
            ? capRecordEntries(input.rightPanelByThread, MAX_RIGHT_PANEL_THREADS)
            : current.rightPanelByThread;
        const pdfViewStateByKey =
          input.pdfViewStateByKey !== undefined
            ? prunePdfViewState({ ...current.pdfViewStateByKey, ...input.pdfViewStateByKey })
            : current.pdfViewStateByKey;
        const pendingPatch =
          input.ackClientPreferencesPatchRevision !== undefined &&
          current.clientPreferences.pendingPatch !== null &&
          current.clientPreferences.pendingPatch.revision <= input.ackClientPreferencesPatchRevision
            ? null
            : current.clientPreferences.pendingPatch;
        const clientPreferencesValues =
          input.clientPreferencesValues !== undefined
            ? { ...input.clientPreferencesValues }
            : current.clientPreferences.values;
        const promptStash =
          input.promptStash !== undefined
            ? input.promptStash.slice(0, MAX_PROMPT_STASH_ENTRIES)
            : current.promptStash;
        const draftsByScope =
          input.draftsByScope !== undefined
            ? capRecordEntries(input.draftsByScope, MAX_DRAFT_SCOPES)
            : current.draftsByScope;

        return {
          ...current,
          revision: current.revision + 1,
          hiddenThreadKeys,
          unhiddenThreadKeys,
          hiddenEnvironmentIds,
          knownEnvironments,
          sidebarUi,
          rightPanelByThread,
          pdfViewStateByKey,
          clientPreferences: {
            values: clientPreferencesValues,
            pendingPatch,
          },
          promptStash,
          draftsByScope,
          updatedAt: timestamp,
        } satisfies BaseWorkspaceState;
      }),
    );
  });

  const mutate: WorkspaceStateService["Service"]["mutate"] = Effect.fn(
    "WorkspaceStateService.mutate",
  )(function* (input) {
    const validatedPrefsPatch =
      input.clientPreferencesPatch !== undefined
        ? yield* validateClientPreferencesPatch(input.clientPreferencesPatch)
        : undefined;

    const panelCommandId = input.panelCommand !== undefined ? yield* nextUuid : undefined;
    const stashEntryId =
      input.stashAdd !== undefined ? (input.stashAdd.id ?? (yield* nextUuid)) : undefined;

    return yield* commit((current, timestamp, nowMs) =>
      Effect.sync(() => {
        const hiddenSet = new Set(current.hiddenThreadKeys);
        const unhiddenSet = new Set(current.unhiddenThreadKeys);
        const hiddenEnvSet = new Set(current.hiddenEnvironmentIds);

        if (input.hideEnvironmentIds) {
          for (const envId of input.hideEnvironmentIds) {
            hiddenEnvSet.add(envId);
          }
        }
        if (input.unhideEnvironmentIds) {
          for (const envId of input.unhideEnvironmentIds) {
            hiddenEnvSet.delete(envId);
            const prefix = `${envId}:`;
            for (const key of unhiddenSet) {
              if (key.startsWith(prefix)) unhiddenSet.delete(key);
            }
          }
        }
        if (input.clearEnvironmentOverridesFor) {
          for (const envId of input.clearEnvironmentOverridesFor) {
            const prefix = `${envId}:`;
            for (const key of unhiddenSet) {
              if (key.startsWith(prefix)) unhiddenSet.delete(key);
            }
            if (input.clearHiddenThreadsForEnvironments) {
              for (const key of hiddenSet) {
                if (key.startsWith(prefix)) hiddenSet.delete(key);
              }
            }
          }
        }
        if (input.hideThreadKeys) {
          for (const key of input.hideThreadKeys) {
            hiddenSet.add(key);
            unhiddenSet.delete(key);
          }
        }
        if (input.unhideThreadKeys) {
          for (const key of input.unhideThreadKeys) {
            hiddenSet.delete(key);
            const envId = environmentIdFromScopedThreadKey(key);
            if (envId !== null && hiddenEnvSet.has(envId)) {
              unhiddenSet.add(key);
            } else {
              unhiddenSet.delete(key);
            }
          }
        }

        const sidebarUi = input.sidebarUiPatch
          ? {
              projectScopeKey:
                input.sidebarUiPatch.projectScopeKey !== undefined
                  ? input.sidebarUiPatch.projectScopeKey
                  : current.sidebarUi.projectScopeKey,
              projectOrder:
                input.sidebarUiPatch.projectOrder !== undefined
                  ? uniqueNonEmptyStrings(input.sidebarUiPatch.projectOrder)
                  : current.sidebarUi.projectOrder,
              projectExpandedById:
                input.sidebarUiPatch.projectExpandedById !== undefined
                  ? {
                      ...current.sidebarUi.projectExpandedById,
                      ...input.sidebarUiPatch.projectExpandedById,
                    }
                  : current.sidebarUi.projectExpandedById,
            }
          : current.sidebarUi;

        let panelCommands = current.panelCommands;
        let pdfViewStateByKey = current.pdfViewStateByKey;
        if (input.panelCommand && panelCommandId) {
          const command: WorkspacePanelCommand = {
            ...input.panelCommand,
            id: panelCommandId,
            createdAt: timestamp,
          };
          panelCommands = [...current.panelCommands, command].slice(-MAX_PANEL_COMMANDS);

          if (
            input.panelCommand.action === "set_pdf_view" &&
            input.panelCommand.relativePath !== undefined
          ) {
            const pdfKey = `${input.panelCommand.threadKey}::${input.panelCommand.relativePath}`;
            const previous = pdfViewStateByKey[pdfKey];
            pdfViewStateByKey = prunePdfViewState({
              ...pdfViewStateByKey,
              [pdfKey]: {
                scrollTop: previous?.scrollTop ?? 0,
                scrollRatio: previous?.scrollRatio ?? 0,
                currentPage: Math.max(1, input.panelCommand.pdfPage ?? previous?.currentPage ?? 1),
                zoomMode: input.panelCommand.pdfZoomMode ?? previous?.zoomMode ?? "fit-width",
                customScale: input.panelCommand.pdfCustomScale ?? previous?.customScale ?? 1,
                rotation: input.panelCommand.pdfRotation ?? previous?.rotation ?? 0,
                updatedAt: nowMs,
              },
            });
          }
        }

        const nextRevision = current.revision + 1;
        const clientPreferences =
          validatedPrefsPatch !== undefined
            ? {
                values: {
                  ...current.clientPreferences.values,
                  ...validatedPrefsPatch,
                },
                pendingPatch: {
                  revision: nextRevision,
                  patch: {
                    ...current.clientPreferences.pendingPatch?.patch,
                    ...validatedPrefsPatch,
                  },
                  updatedAt: timestamp,
                },
              }
            : current.clientPreferences;

        let promptStash: ReadonlyArray<WorkspacePromptStashEntry> = current.promptStash;
        if (input.stashAdd && stashEntryId) {
          const entry: WorkspacePromptStashEntry = {
            id: stashEntryId,
            prompt: input.stashAdd.prompt,
            createdAt: timestamp,
          };
          promptStash = [
            entry,
            ...promptStash.filter((existing) => existing.id !== stashEntryId),
          ].slice(0, MAX_PROMPT_STASH_ENTRIES);
        }
        if (input.stashRemoveId !== undefined) {
          promptStash = promptStash.filter((existing) => existing.id !== input.stashRemoveId);
        }

        const draftsByScope = { ...current.draftsByScope };
        if (input.draftSet !== undefined) {
          draftsByScope[input.draftSet.scopeKey] = input.draftSet.prompt;
        }
        if (input.draftClearScopeKey !== undefined) {
          delete draftsByScope[input.draftClearScopeKey];
        }

        return {
          ...current,
          revision: nextRevision,
          hiddenThreadKeys: [...hiddenSet],
          unhiddenThreadKeys: [...unhiddenSet],
          hiddenEnvironmentIds: [...hiddenEnvSet],
          sidebarUi,
          pdfViewStateByKey,
          panelCommands,
          clientPreferences,
          promptStash,
          draftsByScope: capRecordEntries(draftsByScope, MAX_DRAFT_SCOPES),
          updatedAt: timestamp,
        } satisfies BaseWorkspaceState;
      }),
    );
  });

  return WorkspaceStateService.of({
    get,
    subscribe,
    syncClient,
    mutate,
  });
});

export const layer: Layer.Layer<
  WorkspaceStateService,
  never,
  | ServerConfig.ServerConfig
  | FileSystem.FileSystem
  | Path.Path
  | Crypto.Crypto
  | ServerEnvironment.ServerEnvironment
> = Layer.effect(WorkspaceStateService, makeWorkspaceStateService);
