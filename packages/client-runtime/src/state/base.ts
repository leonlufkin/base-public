import {
  BASE_WS_METHODS,
  type EnvironmentId,
  type GpuStatus,
  type GpuStatusInput,
  type SuCreditsStatus,
  type SuCreditsStatusInput,
} from "@t3tools/contracts";
import { AsyncResult, Atom } from "effect/reactivity";

import type { EnvironmentRegistry } from "../connection/registry.ts";
import {
  createEnvironmentRpcCommand,
  createEnvironmentRpcQueryAtomFamily,
  createEnvironmentRpcSubscriptionAtomFamily,
} from "./runtime.ts";

/**
 * How often a client replaces its notes access grant. The server issues grants
 * that outlive two of these, so a URL built from the current grant keeps
 * working while its replacement is on the way.
 */
const NOTES_ACCESS_GRANT_REFRESH_MS = 20 * 60_000;

/** Only subscribe as far as the first server actually reading GPUs, not just advertising the RPC. */
export function monitoredGpuStatusAtom<E>(
  environmentIds: readonly EnvironmentId[],
  status: (target: {
    readonly environmentId: EnvironmentId;
    readonly input: GpuStatusInput;
  }) => Atom.Atom<AsyncResult.AsyncResult<GpuStatus, E>>,
) {
  return Atom.make((get) => {
    for (const environmentId of environmentIds) {
      const result = get(status({ environmentId, input: {} }));
      if (AsyncResult.isSuccess(result) && result.value.monitored) return result.value;
    }
    return null;
  });
}

/** Only subscribe as far as the first server actually reading SU credits, not just advertising the RPC. */
export function monitoredSuCreditsAtom<E>(
  environmentIds: readonly EnvironmentId[],
  status: (target: {
    readonly environmentId: EnvironmentId;
    readonly input: SuCreditsStatusInput;
  }) => Atom.Atom<AsyncResult.AsyncResult<SuCreditsStatus, E>>,
) {
  return Atom.make((get) => {
    for (const environmentId of environmentIds) {
      const result = get(status({ environmentId, input: {} }));
      if (AsyncResult.isSuccess(result) && result.value.monitored) return result.value;
    }
    return null;
  });
}

/** State and commands of the Base surfaces of one environment: notes, vault, GPU status, council, workspace. */
export function createBaseEnvironmentAtoms<R, E>(
  runtime: Atom.AtomRuntime<EnvironmentRegistry | R, E>,
) {
  return {
    notes: {
      /** Every note the environment holds, pushed again after each change. */
      list: createEnvironmentRpcSubscriptionAtomFamily(runtime, {
        label: "environment-data:notes:list",
        tag: BASE_WS_METHODS.notesSubscribe,
      }),
      /** One note as the environment holds it now. Refresh after a write elsewhere. */
      note: createEnvironmentRpcQueryAtomFamily(runtime, {
        label: "environment-data:notes:note",
        tag: BASE_WS_METHODS.notesGet,
        staleTimeMs: 0,
      }),
      /** A grant for the notes HTTP routes, replaced before it expires. */
      accessGrant: createEnvironmentRpcQueryAtomFamily(runtime, {
        label: "environment-data:notes:access-grant",
        tag: BASE_WS_METHODS.notesCreateAccessGrant,
        staleTimeMs: NOTES_ACCESS_GRANT_REFRESH_MS,
        refreshIntervalMs: NOTES_ACCESS_GRANT_REFRESH_MS,
      }),
      handoffs: createEnvironmentRpcQueryAtomFamily(runtime, {
        label: "environment-data:notes:handoffs",
        tag: BASE_WS_METHODS.notesListHandoffs,
        staleTimeMs: 0,
      }),
      get: createEnvironmentRpcCommand(runtime, {
        label: "environment-data:notes:get",
        tag: BASE_WS_METHODS.notesGet,
      }),
      put: createEnvironmentRpcCommand(runtime, {
        label: "environment-data:notes:put",
        tag: BASE_WS_METHODS.notesPut,
      }),
      delete: createEnvironmentRpcCommand(runtime, {
        label: "environment-data:notes:delete",
        tag: BASE_WS_METHODS.notesDelete,
      }),
      createAccessGrant: createEnvironmentRpcCommand(runtime, {
        label: "environment-data:notes:create-access-grant",
        tag: BASE_WS_METHODS.notesCreateAccessGrant,
      }),
      handoff: createEnvironmentRpcCommand(runtime, {
        label: "environment-data:notes:handoff",
        tag: BASE_WS_METHODS.notesHandoff,
      }),
      exportToVault: createEnvironmentRpcCommand(runtime, {
        label: "environment-data:notes:export-to-vault",
        tag: BASE_WS_METHODS.notesExportToVault,
      }),
    },
    vault: {
      /** Notes, folders and tasks of one vault, pushed again when a file changes. */
      index: createEnvironmentRpcSubscriptionAtomFamily(runtime, {
        label: "environment-data:vault:index",
        tag: BASE_WS_METHODS.vaultSubscribeIndex,
      }),
      /** One note with its links and backlinks. Refresh when the index reports a change. */
      document: createEnvironmentRpcQueryAtomFamily(runtime, {
        label: "environment-data:vault:document",
        tag: BASE_WS_METHODS.vaultReadNote,
        staleTimeMs: 0,
      }),
      readNote: createEnvironmentRpcCommand(runtime, {
        label: "environment-data:vault:read-note",
        tag: BASE_WS_METHODS.vaultReadNote,
      }),
      writeNote: createEnvironmentRpcCommand(runtime, {
        label: "environment-data:vault:write-note",
        tag: BASE_WS_METHODS.vaultWriteNote,
      }),
      createNote: createEnvironmentRpcCommand(runtime, {
        label: "environment-data:vault:create-note",
        tag: BASE_WS_METHODS.vaultCreateNote,
      }),
      renameNote: createEnvironmentRpcCommand(runtime, {
        label: "environment-data:vault:rename-note",
        tag: BASE_WS_METHODS.vaultRenameNote,
      }),
      deleteNote: createEnvironmentRpcCommand(runtime, {
        label: "environment-data:vault:delete-note",
        tag: BASE_WS_METHODS.vaultDeleteNote,
      }),
      search: createEnvironmentRpcCommand(runtime, {
        label: "environment-data:vault:search",
        tag: BASE_WS_METHODS.vaultSearch,
      }),
      setTask: createEnvironmentRpcCommand(runtime, {
        label: "environment-data:vault:set-task",
        tag: BASE_WS_METHODS.vaultSetTask,
      }),
    },
    gpuStatus: {
      /** The GPUs the environment watches, pushed as it reads them. */
      status: createEnvironmentRpcSubscriptionAtomFamily(runtime, {
        label: "environment-data:gpu-status:status",
        tag: BASE_WS_METHODS.gpuStatusSubscribe,
      }),
    },
    suCredits: {
      /** The SU credit allocations the environment watches, pushed as it reads them. */
      status: createEnvironmentRpcSubscriptionAtomFamily(runtime, {
        label: "environment-data:su-credits:status",
        tag: BASE_WS_METHODS.suCreditsSubscribe,
      }),
    },
    council: {
      /** Every council session the environment holds, pushed again after each change. */
      list: createEnvironmentRpcSubscriptionAtomFamily(runtime, {
        label: "environment-data:council:list",
        tag: BASE_WS_METHODS.councilSubscribe,
      }),
      get: createEnvironmentRpcCommand(runtime, {
        label: "environment-data:council:get",
        tag: BASE_WS_METHODS.councilGet,
      }),
      start: createEnvironmentRpcCommand(runtime, {
        label: "environment-data:council:start",
        tag: BASE_WS_METHODS.councilStart,
      }),
      syncNow: createEnvironmentRpcCommand(runtime, {
        label: "environment-data:council:sync-now",
        tag: BASE_WS_METHODS.councilSyncNow,
      }),
      finalize: createEnvironmentRpcCommand(runtime, {
        label: "environment-data:council:finalize",
        tag: BASE_WS_METHODS.councilFinalize,
      }),
      consolidate: createEnvironmentRpcCommand(runtime, {
        label: "environment-data:council:consolidate",
        tag: BASE_WS_METHODS.councilConsolidate,
      }),
      stop: createEnvironmentRpcCommand(runtime, {
        label: "environment-data:council:stop",
        tag: BASE_WS_METHODS.councilStop,
      }),
      updateTimer: createEnvironmentRpcCommand(runtime, {
        label: "environment-data:council:update-timer",
        tag: BASE_WS_METHODS.councilUpdateTimer,
      }),
      broadcast: createEnvironmentRpcCommand(runtime, {
        label: "environment-data:council:broadcast",
        tag: BASE_WS_METHODS.councilBroadcast,
      }),
      settle: createEnvironmentRpcCommand(runtime, {
        label: "environment-data:council:settle",
        tag: BASE_WS_METHODS.councilSettle,
      }),
      unsettle: createEnvironmentRpcCommand(runtime, {
        label: "environment-data:council:unsettle",
        tag: BASE_WS_METHODS.councilUnsettle,
      }),
      archive: createEnvironmentRpcCommand(runtime, {
        label: "environment-data:council:archive",
        tag: BASE_WS_METHODS.councilArchive,
      }),
      unarchive: createEnvironmentRpcCommand(runtime, {
        label: "environment-data:council:unarchive",
        tag: BASE_WS_METHODS.councilUnarchive,
      }),
      delete: createEnvironmentRpcCommand(runtime, {
        label: "environment-data:council:delete",
        tag: BASE_WS_METHODS.councilDelete,
      }),
    },
    workspace: {
      /** Server-authoritative workspace state, pushed again after every update. */
      state: createEnvironmentRpcSubscriptionAtomFamily(runtime, {
        label: "environment-data:workspace:state",
        tag: BASE_WS_METHODS.workspaceSubscribe,
      }),
      get: createEnvironmentRpcCommand(runtime, {
        label: "environment-data:workspace:get",
        tag: BASE_WS_METHODS.workspaceGet,
      }),
      syncClient: createEnvironmentRpcCommand(runtime, {
        label: "environment-data:workspace:sync-client",
        tag: BASE_WS_METHODS.workspaceSyncClient,
      }),
      mutate: createEnvironmentRpcCommand(runtime, {
        label: "environment-data:workspace:mutate",
        tag: BASE_WS_METHODS.workspaceMutate,
      }),
    },
  };
}
