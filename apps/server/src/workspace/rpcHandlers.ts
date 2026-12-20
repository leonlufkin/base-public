import {
  BASE_WS_METHODS,
  type WorkspaceGetInput,
  type WorkspaceMutateInput,
  type WorkspaceSyncClientInput,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import { ServerWsBaseRpcGroup } from "../wsRpcGroup.ts";
import * as WorkspaceStateService from "./WorkspaceStateService.ts";

/** WebSocket RPC handlers for server-authoritative Base workspace state. */
export const layer = Layer.mergeAll(
  ServerWsBaseRpcGroup.toLayerHandler(
    BASE_WS_METHODS.workspaceGet,
    Effect.gen(function* () {
      const workspace = yield* WorkspaceStateService.WorkspaceStateService;
      return (_input: WorkspaceGetInput) => workspace.get();
    }),
  ),
  ServerWsBaseRpcGroup.toLayerHandler(
    BASE_WS_METHODS.workspaceSubscribe,
    Effect.gen(function* () {
      const workspace = yield* WorkspaceStateService.WorkspaceStateService;
      return (_input: WorkspaceGetInput) => workspace.subscribe();
    }),
  ),
  ServerWsBaseRpcGroup.toLayerHandler(
    BASE_WS_METHODS.workspaceSyncClient,
    Effect.gen(function* () {
      const workspace = yield* WorkspaceStateService.WorkspaceStateService;
      return (input: WorkspaceSyncClientInput) => workspace.syncClient(input);
    }),
  ),
  ServerWsBaseRpcGroup.toLayerHandler(
    BASE_WS_METHODS.workspaceMutate,
    Effect.gen(function* () {
      const workspace = yield* WorkspaceStateService.WorkspaceStateService;
      return (input: WorkspaceMutateInput) => workspace.mutate(input);
    }),
  ),
);
