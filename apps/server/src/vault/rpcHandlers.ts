import {
  BASE_WS_METHODS,
  type VaultCreateNoteInput,
  type VaultDeleteNoteInput,
  type VaultIndexInput,
  type VaultReadNoteInput,
  type VaultRenameNoteInput,
  type VaultSearchInput,
  type VaultSetTaskInput,
  type VaultWriteNoteInput,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import { ServerWsBaseRpcGroup } from "../wsRpcGroup.ts";
import * as VaultService from "./VaultService.ts";

/** The vault handlers of the WebSocket RPC group. */
export const layer = Layer.mergeAll(
  ServerWsBaseRpcGroup.toLayerHandler(
    BASE_WS_METHODS.vaultSubscribeIndex,
    Effect.gen(function* () {
      const vault = yield* VaultService.VaultService;
      return (input: VaultIndexInput) => vault.subscribeIndex(input);
    }),
  ),
  ServerWsBaseRpcGroup.toLayerHandler(
    BASE_WS_METHODS.vaultReadNote,
    Effect.gen(function* () {
      const vault = yield* VaultService.VaultService;
      return (input: VaultReadNoteInput) => vault.readNote(input);
    }),
  ),
  ServerWsBaseRpcGroup.toLayerHandler(
    BASE_WS_METHODS.vaultWriteNote,
    Effect.gen(function* () {
      const vault = yield* VaultService.VaultService;
      return (input: VaultWriteNoteInput) => vault.writeNote(input);
    }),
  ),
  ServerWsBaseRpcGroup.toLayerHandler(
    BASE_WS_METHODS.vaultCreateNote,
    Effect.gen(function* () {
      const vault = yield* VaultService.VaultService;
      return (input: VaultCreateNoteInput) => vault.createNote(input);
    }),
  ),
  ServerWsBaseRpcGroup.toLayerHandler(
    BASE_WS_METHODS.vaultRenameNote,
    Effect.gen(function* () {
      const vault = yield* VaultService.VaultService;
      return (input: VaultRenameNoteInput) => vault.renameNote(input);
    }),
  ),
  ServerWsBaseRpcGroup.toLayerHandler(
    BASE_WS_METHODS.vaultDeleteNote,
    Effect.gen(function* () {
      const vault = yield* VaultService.VaultService;
      return (input: VaultDeleteNoteInput) => vault.deleteNote(input);
    }),
  ),
  ServerWsBaseRpcGroup.toLayerHandler(
    BASE_WS_METHODS.vaultSearch,
    Effect.gen(function* () {
      const vault = yield* VaultService.VaultService;
      return (input: VaultSearchInput) => vault.search(input);
    }),
  ),
  ServerWsBaseRpcGroup.toLayerHandler(
    BASE_WS_METHODS.vaultSetTask,
    Effect.gen(function* () {
      const vault = yield* VaultService.VaultService;
      return (input: VaultSetTaskInput) => vault.setTask(input);
    }),
  ),
);
