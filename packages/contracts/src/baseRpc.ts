import * as Schema from "effect/Schema";
import * as Rpc from "effect/rpc/Rpc";

import {
  AuthFilesystemReadScope,
  AuthFilesystemWriteScope,
  AuthOrchestrationOperateScope,
  AuthOrchestrationReadScope,
  EnvironmentAuthorizationError,
  type AuthEnvironmentScope,
} from "./auth.ts";
import {
  type NotesAccess,
  NotesAccessGrant,
  NotesCreateAccessGrantInput,
  NotesDeleteInput,
  NotesDeleteResult,
  NotesError,
  NotesExportToVaultInput,
  NotesExportToVaultResult,
  NotesGetInput,
  NotesGetResult,
  NotesHandoffInput,
  NotesHandoffResult,
  NotesListHandoffsInput,
  NotesListHandoffsResult,
  NotesListInput,
  NotesListResult,
  NotesPutInput,
  NotesPutResult,
} from "./baseNotes.ts";
import {
  CouncilArchiveInput,
  CouncilArchiveResult,
  CouncilBroadcastInput,
  CouncilBroadcastResult,
  CouncilConsolidateInput,
  CouncilConsolidateResult,
  CouncilDeleteInput,
  CouncilDeleteResult,
  CouncilError,
  CouncilFinalizeInput,
  CouncilFinalizeResult,
  CouncilGetInput,
  CouncilGetResult,
  CouncilListInput,
  CouncilListResult,
  CouncilSettleInput,
  CouncilSettleResult,
  CouncilStartInput,
  CouncilStartResult,
  CouncilStopInput,
  CouncilStopResult,
  CouncilSyncNowInput,
  CouncilSyncNowResult,
  CouncilUnarchiveInput,
  CouncilUnarchiveResult,
  CouncilUnsettleInput,
  CouncilUnsettleResult,
  CouncilUpdateTimerInput,
  CouncilUpdateTimerResult,
} from "./council.ts";
import { GpuStatus, GpuStatusInput } from "./gpuStatus.ts";
import { SuCreditsStatus, SuCreditsStatusInput } from "./suCredits.ts";
import {
  VaultCreateNoteInput,
  VaultDeleteNoteInput,
  VaultDeleteNoteResult,
  VaultDocument,
  VaultError,
  VaultIndex,
  VaultIndexInput,
  VaultReadNoteInput,
  VaultRenameNoteInput,
  VaultSearchInput,
  VaultSearchResult,
  VaultSetTaskInput,
  VaultWriteNoteInput,
} from "./vault.ts";
import {
  BaseWorkspaceState,
  WorkspaceGetInput,
  WorkspaceMutateInput,
  WorkspaceStateError,
  WorkspaceSyncClientInput,
} from "./workspaceState.ts";

/**
 * RPCs of the Base surfaces: notes, the Markdown vault, GPU status, council,
 * and server-authoritative workspace state. They live apart from `WS_METHODS`
 * so the fork's additions stay out of the file upstream edits most;
 * `WsRpcGroup` includes them like any other method.
 */
export const BASE_WS_METHODS = {
  notesList: "notes.list",
  notesSubscribe: "notes.subscribe",
  notesGet: "notes.get",
  notesPut: "notes.put",
  notesDelete: "notes.delete",
  notesCreateAccessGrant: "notes.createAccessGrant",
  notesHandoff: "notes.handoff",
  notesListHandoffs: "notes.listHandoffs",
  notesExportToVault: "notes.exportToVault",

  vaultSubscribeIndex: "vault.subscribeIndex",
  vaultReadNote: "vault.readNote",
  vaultWriteNote: "vault.writeNote",
  vaultCreateNote: "vault.createNote",
  vaultRenameNote: "vault.renameNote",
  vaultDeleteNote: "vault.deleteNote",
  vaultSearch: "vault.search",
  vaultSetTask: "vault.setTask",

  gpuStatusSubscribe: "gpuStatus.subscribe",
  suCreditsSubscribe: "suCredits.subscribe",

  councilList: "council.list",
  councilSubscribe: "council.subscribe",
  councilGet: "council.get",
  councilStart: "council.start",
  councilSyncNow: "council.syncNow",
  councilFinalize: "council.finalize",
  councilConsolidate: "council.consolidate",
  councilStop: "council.stop",
  councilUpdateTimer: "council.updateTimer",
  councilBroadcast: "council.broadcast",
  councilSettle: "council.settle",
  councilUnsettle: "council.unsettle",
  councilArchive: "council.archive",
  councilUnarchive: "council.unarchive",
  councilDelete: "council.delete",

  workspaceGet: "workspace.get",
  workspaceSubscribe: "workspace.subscribe",
  workspaceSyncClient: "workspace.syncClient",
  workspaceMutate: "workspace.mutate",
} as const;

const NotesRpcError = Schema.Union([NotesError, EnvironmentAuthorizationError]);
const VaultRpcError = Schema.Union([VaultError, EnvironmentAuthorizationError]);
const CouncilRpcError = Schema.Union([CouncilError, EnvironmentAuthorizationError]);
const WorkspaceRpcError = Schema.Union([WorkspaceStateError, EnvironmentAuthorizationError]);

export const WsNotesListRpc = Rpc.make(BASE_WS_METHODS.notesList, {
  payload: NotesListInput,
  success: NotesListResult,
  error: NotesRpcError,
});

/** The full list first, then again after every change to any note. */
export const WsNotesSubscribeRpc = Rpc.make(BASE_WS_METHODS.notesSubscribe, {
  payload: NotesListInput,
  success: NotesListResult,
  error: NotesRpcError,
  stream: true,
});

export const WsNotesGetRpc = Rpc.make(BASE_WS_METHODS.notesGet, {
  payload: NotesGetInput,
  success: NotesGetResult,
  error: NotesRpcError,
});

export const WsNotesPutRpc = Rpc.make(BASE_WS_METHODS.notesPut, {
  payload: NotesPutInput,
  success: NotesPutResult,
  error: NotesRpcError,
});

export const WsNotesDeleteRpc = Rpc.make(BASE_WS_METHODS.notesDelete, {
  payload: NotesDeleteInput,
  success: NotesDeleteResult,
  error: NotesRpcError,
});

export const WsNotesCreateAccessGrantRpc = Rpc.make(BASE_WS_METHODS.notesCreateAccessGrant, {
  payload: NotesCreateAccessGrantInput,
  success: NotesAccessGrant,
  error: NotesRpcError,
});

export const WsNotesHandoffRpc = Rpc.make(BASE_WS_METHODS.notesHandoff, {
  payload: NotesHandoffInput,
  success: NotesHandoffResult,
  error: NotesRpcError,
});

export const WsNotesListHandoffsRpc = Rpc.make(BASE_WS_METHODS.notesListHandoffs, {
  payload: NotesListHandoffsInput,
  success: NotesListHandoffsResult,
  error: NotesRpcError,
});

export const WsNotesExportToVaultRpc = Rpc.make(BASE_WS_METHODS.notesExportToVault, {
  payload: NotesExportToVaultInput,
  success: NotesExportToVaultResult,
  error: Schema.Union([NotesError, VaultError, EnvironmentAuthorizationError]),
});

/** The index first, then again whenever a file in the vault changes. */
export const WsVaultSubscribeIndexRpc = Rpc.make(BASE_WS_METHODS.vaultSubscribeIndex, {
  payload: VaultIndexInput,
  success: VaultIndex,
  error: VaultRpcError,
  stream: true,
});

export const WsVaultReadNoteRpc = Rpc.make(BASE_WS_METHODS.vaultReadNote, {
  payload: VaultReadNoteInput,
  success: VaultDocument,
  error: VaultRpcError,
});

export const WsVaultWriteNoteRpc = Rpc.make(BASE_WS_METHODS.vaultWriteNote, {
  payload: VaultWriteNoteInput,
  success: VaultDocument,
  error: VaultRpcError,
});

export const WsVaultCreateNoteRpc = Rpc.make(BASE_WS_METHODS.vaultCreateNote, {
  payload: VaultCreateNoteInput,
  success: VaultDocument,
  error: VaultRpcError,
});

export const WsVaultRenameNoteRpc = Rpc.make(BASE_WS_METHODS.vaultRenameNote, {
  payload: VaultRenameNoteInput,
  success: VaultDocument,
  error: VaultRpcError,
});

export const WsVaultDeleteNoteRpc = Rpc.make(BASE_WS_METHODS.vaultDeleteNote, {
  payload: VaultDeleteNoteInput,
  success: VaultDeleteNoteResult,
  error: VaultRpcError,
});

export const WsVaultSearchRpc = Rpc.make(BASE_WS_METHODS.vaultSearch, {
  payload: VaultSearchInput,
  success: VaultSearchResult,
  error: VaultRpcError,
});

export const WsVaultSetTaskRpc = Rpc.make(BASE_WS_METHODS.vaultSetTask, {
  payload: VaultSetTaskInput,
  success: VaultDocument,
  error: VaultRpcError,
});

/** The last reading first, then each new one while the subscriber listens. */
export const WsGpuStatusSubscribeRpc = Rpc.make(BASE_WS_METHODS.gpuStatusSubscribe, {
  payload: GpuStatusInput,
  success: GpuStatus,
  error: EnvironmentAuthorizationError,
  stream: true,
});

/** The last SU credit reading first, then each new one while the subscriber listens. */
export const WsSuCreditsSubscribeRpc = Rpc.make(BASE_WS_METHODS.suCreditsSubscribe, {
  payload: SuCreditsStatusInput,
  success: SuCreditsStatus,
  error: EnvironmentAuthorizationError,
  stream: true,
});

export const WsCouncilListRpc = Rpc.make(BASE_WS_METHODS.councilList, {
  payload: CouncilListInput,
  success: CouncilListResult,
  error: CouncilRpcError,
});

/** The full council list first, then again after every change to any council. */
export const WsCouncilSubscribeRpc = Rpc.make(BASE_WS_METHODS.councilSubscribe, {
  payload: CouncilListInput,
  success: CouncilListResult,
  error: CouncilRpcError,
  stream: true,
});

export const WsCouncilGetRpc = Rpc.make(BASE_WS_METHODS.councilGet, {
  payload: CouncilGetInput,
  success: CouncilGetResult,
  error: CouncilRpcError,
});

export const WsCouncilStartRpc = Rpc.make(BASE_WS_METHODS.councilStart, {
  payload: CouncilStartInput,
  success: CouncilStartResult,
  error: CouncilRpcError,
});

export const WsCouncilSyncNowRpc = Rpc.make(BASE_WS_METHODS.councilSyncNow, {
  payload: CouncilSyncNowInput,
  success: CouncilSyncNowResult,
  error: CouncilRpcError,
});

export const WsCouncilFinalizeRpc = Rpc.make(BASE_WS_METHODS.councilFinalize, {
  payload: CouncilFinalizeInput,
  success: CouncilFinalizeResult,
  error: CouncilRpcError,
});

export const WsCouncilConsolidateRpc = Rpc.make(BASE_WS_METHODS.councilConsolidate, {
  payload: CouncilConsolidateInput,
  success: CouncilConsolidateResult,
  error: CouncilRpcError,
});

export const WsCouncilStopRpc = Rpc.make(BASE_WS_METHODS.councilStop, {
  payload: CouncilStopInput,
  success: CouncilStopResult,
  error: CouncilRpcError,
});

export const WsCouncilUpdateTimerRpc = Rpc.make(BASE_WS_METHODS.councilUpdateTimer, {
  payload: CouncilUpdateTimerInput,
  success: CouncilUpdateTimerResult,
  error: CouncilRpcError,
});

export const WsCouncilBroadcastRpc = Rpc.make(BASE_WS_METHODS.councilBroadcast, {
  payload: CouncilBroadcastInput,
  success: CouncilBroadcastResult,
  error: CouncilRpcError,
});

export const WsCouncilSettleRpc = Rpc.make(BASE_WS_METHODS.councilSettle, {
  payload: CouncilSettleInput,
  success: CouncilSettleResult,
  error: CouncilRpcError,
});

export const WsCouncilUnsettleRpc = Rpc.make(BASE_WS_METHODS.councilUnsettle, {
  payload: CouncilUnsettleInput,
  success: CouncilUnsettleResult,
  error: CouncilRpcError,
});

export const WsCouncilArchiveRpc = Rpc.make(BASE_WS_METHODS.councilArchive, {
  payload: CouncilArchiveInput,
  success: CouncilArchiveResult,
  error: CouncilRpcError,
});

export const WsCouncilUnarchiveRpc = Rpc.make(BASE_WS_METHODS.councilUnarchive, {
  payload: CouncilUnarchiveInput,
  success: CouncilUnarchiveResult,
  error: CouncilRpcError,
});

export const WsCouncilDeleteRpc = Rpc.make(BASE_WS_METHODS.councilDelete, {
  payload: CouncilDeleteInput,
  success: CouncilDeleteResult,
  error: CouncilRpcError,
});

export const WsWorkspaceGetRpc = Rpc.make(BASE_WS_METHODS.workspaceGet, {
  payload: WorkspaceGetInput,
  success: BaseWorkspaceState,
  error: WorkspaceRpcError,
});

/** Current workspace state first, then every subsequent update. */
export const WsWorkspaceSubscribeRpc = Rpc.make(BASE_WS_METHODS.workspaceSubscribe, {
  payload: WorkspaceGetInput,
  success: BaseWorkspaceState,
  error: WorkspaceRpcError,
  stream: true,
});

export const WsWorkspaceSyncClientRpc = Rpc.make(BASE_WS_METHODS.workspaceSyncClient, {
  payload: WorkspaceSyncClientInput,
  success: BaseWorkspaceState,
  error: WorkspaceRpcError,
});

export const WsWorkspaceMutateRpc = Rpc.make(BASE_WS_METHODS.workspaceMutate, {
  payload: WorkspaceMutateInput,
  success: BaseWorkspaceState,
  error: WorkspaceRpcError,
});

/** Mutations a client checks before sending. The server authorizes every request regardless. */
export const BASE_CLIENT_GUARDED_RPC_SCOPES = {
  [BASE_WS_METHODS.notesPut]: AuthFilesystemWriteScope,
  [BASE_WS_METHODS.notesDelete]: AuthFilesystemWriteScope,
  [BASE_WS_METHODS.notesHandoff]: AuthOrchestrationOperateScope,
  [BASE_WS_METHODS.notesExportToVault]: AuthFilesystemWriteScope,
  [BASE_WS_METHODS.vaultWriteNote]: AuthFilesystemWriteScope,
  [BASE_WS_METHODS.vaultCreateNote]: AuthFilesystemWriteScope,
  [BASE_WS_METHODS.vaultRenameNote]: AuthFilesystemWriteScope,
  [BASE_WS_METHODS.vaultDeleteNote]: AuthFilesystemWriteScope,
  [BASE_WS_METHODS.vaultSetTask]: AuthFilesystemWriteScope,
  [BASE_WS_METHODS.councilStart]: AuthOrchestrationOperateScope,
  [BASE_WS_METHODS.councilSyncNow]: AuthOrchestrationOperateScope,
  [BASE_WS_METHODS.councilFinalize]: AuthOrchestrationOperateScope,
  [BASE_WS_METHODS.councilConsolidate]: AuthOrchestrationOperateScope,
  [BASE_WS_METHODS.councilStop]: AuthOrchestrationOperateScope,
  [BASE_WS_METHODS.councilUpdateTimer]: AuthOrchestrationOperateScope,
  [BASE_WS_METHODS.councilBroadcast]: AuthOrchestrationOperateScope,
  [BASE_WS_METHODS.councilSettle]: AuthOrchestrationOperateScope,
  [BASE_WS_METHODS.councilUnsettle]: AuthOrchestrationOperateScope,
  [BASE_WS_METHODS.councilArchive]: AuthOrchestrationOperateScope,
  [BASE_WS_METHODS.councilUnarchive]: AuthOrchestrationOperateScope,
  [BASE_WS_METHODS.councilDelete]: AuthOrchestrationOperateScope,
  [BASE_WS_METHODS.workspaceSyncClient]: AuthOrchestrationOperateScope,
  [BASE_WS_METHODS.workspaceMutate]: AuthOrchestrationOperateScope,
} as const;

/**
 * What a session needs to be issued a notes access grant: a write grant also reads, and one that
 * can hand a note to an agent starts agent work. Only the server applies this. A client asks for
 * its grant through a query, and a query is refused any method the client guard covers, so
 * `clientRpcRequiredScopes` must name none for this method.
 */
export function notesAccessGrantScopes(access: NotesAccess): readonly AuthEnvironmentScope[] {
  switch (access) {
    case "read":
      return [AuthFilesystemReadScope];
    case "write":
      return [AuthFilesystemReadScope, AuthFilesystemWriteScope];
    case "handoff":
      return [AuthFilesystemReadScope, AuthFilesystemWriteScope, AuthOrchestrationOperateScope];
  }
}

/** Scopes of the remaining Base methods. A grant that writes or hands off needs more than this
    map says; `notesAccessGrantScopes` reads the payload for that. */
export const BASE_READ_RPC_SCOPES = {
  [BASE_WS_METHODS.notesList]: AuthFilesystemReadScope,
  [BASE_WS_METHODS.notesSubscribe]: AuthFilesystemReadScope,
  [BASE_WS_METHODS.notesGet]: AuthFilesystemReadScope,
  [BASE_WS_METHODS.notesListHandoffs]: AuthFilesystemReadScope,
  [BASE_WS_METHODS.notesCreateAccessGrant]: AuthFilesystemReadScope,
  [BASE_WS_METHODS.vaultSubscribeIndex]: AuthFilesystemReadScope,
  [BASE_WS_METHODS.vaultReadNote]: AuthFilesystemReadScope,
  [BASE_WS_METHODS.vaultSearch]: AuthFilesystemReadScope,
  [BASE_WS_METHODS.gpuStatusSubscribe]: AuthOrchestrationReadScope,
  [BASE_WS_METHODS.suCreditsSubscribe]: AuthOrchestrationReadScope,
  [BASE_WS_METHODS.councilList]: AuthOrchestrationReadScope,
  [BASE_WS_METHODS.councilSubscribe]: AuthOrchestrationReadScope,
  [BASE_WS_METHODS.councilGet]: AuthOrchestrationReadScope,
  [BASE_WS_METHODS.workspaceGet]: AuthOrchestrationReadScope,
  [BASE_WS_METHODS.workspaceSubscribe]: AuthOrchestrationReadScope,
} as const;

/** The feature each Base method belongs to, for the server's per-feature RPC metrics. */
export const BASE_RPC_AGGREGATES = {
  [BASE_WS_METHODS.notesList]: "notes",
  [BASE_WS_METHODS.notesSubscribe]: "notes",
  [BASE_WS_METHODS.notesGet]: "notes",
  [BASE_WS_METHODS.notesPut]: "notes",
  [BASE_WS_METHODS.notesDelete]: "notes",
  [BASE_WS_METHODS.notesCreateAccessGrant]: "notes",
  [BASE_WS_METHODS.notesHandoff]: "notes",
  [BASE_WS_METHODS.notesListHandoffs]: "notes",
  [BASE_WS_METHODS.notesExportToVault]: "notes",
  [BASE_WS_METHODS.vaultSubscribeIndex]: "vault",
  [BASE_WS_METHODS.vaultReadNote]: "vault",
  [BASE_WS_METHODS.vaultWriteNote]: "vault",
  [BASE_WS_METHODS.vaultCreateNote]: "vault",
  [BASE_WS_METHODS.vaultRenameNote]: "vault",
  [BASE_WS_METHODS.vaultDeleteNote]: "vault",
  [BASE_WS_METHODS.vaultSearch]: "vault",
  [BASE_WS_METHODS.vaultSetTask]: "vault",
  [BASE_WS_METHODS.gpuStatusSubscribe]: "gpuStatus",
  [BASE_WS_METHODS.suCreditsSubscribe]: "suCredits",
  [BASE_WS_METHODS.councilList]: "council",
  [BASE_WS_METHODS.councilSubscribe]: "council",
  [BASE_WS_METHODS.councilGet]: "council",
  [BASE_WS_METHODS.councilStart]: "council",
  [BASE_WS_METHODS.councilSyncNow]: "council",
  [BASE_WS_METHODS.councilFinalize]: "council",
  [BASE_WS_METHODS.councilConsolidate]: "council",
  [BASE_WS_METHODS.councilStop]: "council",
  [BASE_WS_METHODS.councilUpdateTimer]: "council",
  [BASE_WS_METHODS.councilBroadcast]: "council",
  [BASE_WS_METHODS.councilSettle]: "council",
  [BASE_WS_METHODS.councilUnsettle]: "council",
  [BASE_WS_METHODS.councilArchive]: "council",
  [BASE_WS_METHODS.councilUnarchive]: "council",
  [BASE_WS_METHODS.councilDelete]: "council",
  [BASE_WS_METHODS.workspaceGet]: "workspace",
  [BASE_WS_METHODS.workspaceSubscribe]: "workspace",
  [BASE_WS_METHODS.workspaceSyncClient]: "workspace",
  [BASE_WS_METHODS.workspaceMutate]: "workspace",
} as const;
