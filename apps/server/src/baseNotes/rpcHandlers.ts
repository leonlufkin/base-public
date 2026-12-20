import {
  BASE_WS_METHODS,
  type NotesCreateAccessGrantInput,
  type NotesDeleteInput,
  type NotesExportToVaultInput,
  type NotesGetInput,
  type NotesHandoffInput,
  type NotesListHandoffsInput,
  type NotesListInput,
  type NotesPutInput,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import { ServerWsBaseRpcGroup } from "../wsRpcGroup.ts";
import * as NotesService from "./NotesService.ts";

/** The notes handlers of the WebSocket RPC group. */
export const layer = Layer.mergeAll(
  ServerWsBaseRpcGroup.toLayerHandler(
    BASE_WS_METHODS.notesList,
    Effect.gen(function* () {
      const notes = yield* NotesService.NotesService;
      return (_input: NotesListInput) => notes.list();
    }),
  ),
  ServerWsBaseRpcGroup.toLayerHandler(
    BASE_WS_METHODS.notesSubscribe,
    Effect.gen(function* () {
      const notes = yield* NotesService.NotesService;
      return (_input: NotesListInput) => notes.subscribeList();
    }),
  ),
  ServerWsBaseRpcGroup.toLayerHandler(
    BASE_WS_METHODS.notesGet,
    Effect.gen(function* () {
      const notes = yield* NotesService.NotesService;
      return (input: NotesGetInput) => notes.get(input);
    }),
  ),
  ServerWsBaseRpcGroup.toLayerHandler(
    BASE_WS_METHODS.notesPut,
    Effect.gen(function* () {
      const notes = yield* NotesService.NotesService;
      return (input: NotesPutInput) => notes.put(input);
    }),
  ),
  ServerWsBaseRpcGroup.toLayerHandler(
    BASE_WS_METHODS.notesDelete,
    Effect.gen(function* () {
      const notes = yield* NotesService.NotesService;
      return (input: NotesDeleteInput) => notes.delete(input);
    }),
  ),
  ServerWsBaseRpcGroup.toLayerHandler(
    BASE_WS_METHODS.notesCreateAccessGrant,
    Effect.gen(function* () {
      const notes = yield* NotesService.NotesService;
      return (input: NotesCreateAccessGrantInput) => notes.createAccessGrant(input);
    }),
  ),
  ServerWsBaseRpcGroup.toLayerHandler(
    BASE_WS_METHODS.notesHandoff,
    Effect.gen(function* () {
      const notes = yield* NotesService.NotesService;
      return (input: NotesHandoffInput) => notes.handoff(input);
    }),
  ),
  ServerWsBaseRpcGroup.toLayerHandler(
    BASE_WS_METHODS.notesListHandoffs,
    Effect.gen(function* () {
      const notes = yield* NotesService.NotesService;
      return (input: NotesListHandoffsInput) => notes.listHandoffs(input);
    }),
  ),
  ServerWsBaseRpcGroup.toLayerHandler(
    BASE_WS_METHODS.notesExportToVault,
    Effect.gen(function* () {
      const notes = yield* NotesService.NotesService;
      return (input: NotesExportToVaultInput) => notes.exportToVault(input);
    }),
  ),
);
