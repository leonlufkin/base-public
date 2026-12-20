import { describe, expect, it } from "vite-plus/test";

import {
  AuthFilesystemReadScope,
  AuthFilesystemWriteScope,
  AuthOrchestrationOperateScope,
} from "./auth.ts";
import { BASE_WS_METHODS } from "./baseRpc.ts";
import { clientRpcRequiredScopes } from "./clientRpcPermissions.ts";

describe("clientRpcRequiredScopes for Base", () => {
  it("requires the read scope for writes that answer with note or vault text", () => {
    for (const method of [
      BASE_WS_METHODS.notesPut,
      BASE_WS_METHODS.notesDelete,
      BASE_WS_METHODS.vaultWriteNote,
      BASE_WS_METHODS.vaultCreateNote,
      BASE_WS_METHODS.vaultRenameNote,
      BASE_WS_METHODS.vaultSetTask,
    ]) {
      expect(clientRpcRequiredScopes(method, {})).toEqual([
        AuthFilesystemReadScope,
        AuthFilesystemWriteScope,
      ]);
    }
    expect(clientRpcRequiredScopes(BASE_WS_METHODS.vaultDeleteNote, {})).toEqual([
      AuthFilesystemWriteScope,
    ]);
  });

  it("requires orchestration operate scope for council and workspace mutations", () => {
    for (const method of [
      BASE_WS_METHODS.councilStart,
      BASE_WS_METHODS.councilSyncNow,
      BASE_WS_METHODS.councilFinalize,
      BASE_WS_METHODS.councilConsolidate,
      BASE_WS_METHODS.councilStop,
      BASE_WS_METHODS.councilUpdateTimer,
      BASE_WS_METHODS.councilBroadcast,
      BASE_WS_METHODS.councilSettle,
      BASE_WS_METHODS.councilUnsettle,
      BASE_WS_METHODS.councilArchive,
      BASE_WS_METHODS.councilUnarchive,
      BASE_WS_METHODS.councilDelete,
      BASE_WS_METHODS.workspaceSyncClient,
      BASE_WS_METHODS.workspaceMutate,
    ]) {
      expect(clientRpcRequiredScopes(method, {})).toEqual([AuthOrchestrationOperateScope]);
    }
    expect(clientRpcRequiredScopes(BASE_WS_METHODS.councilList, {})).toEqual([]);
    expect(clientRpcRequiredScopes(BASE_WS_METHODS.councilSubscribe, {})).toEqual([]);
    expect(clientRpcRequiredScopes(BASE_WS_METHODS.workspaceGet, {})).toEqual([]);
    expect(clientRpcRequiredScopes(BASE_WS_METHODS.workspaceSubscribe, {})).toEqual([]);
  });
});
