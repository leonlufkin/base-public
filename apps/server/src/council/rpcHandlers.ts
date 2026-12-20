import {
  BASE_WS_METHODS,
  type CouncilArchiveInput,
  type CouncilBroadcastInput,
  type CouncilConsolidateInput,
  type CouncilDeleteInput,
  type CouncilFinalizeInput,
  type CouncilGetInput,
  type CouncilListInput,
  type CouncilSettleInput,
  type CouncilStartInput,
  type CouncilStopInput,
  type CouncilSyncNowInput,
  type CouncilUnarchiveInput,
  type CouncilUnsettleInput,
  type CouncilUpdateTimerInput,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import { ServerWsBaseRpcGroup } from "../wsRpcGroup.ts";
import * as CouncilService from "./CouncilService.ts";

/** The council handlers of the WebSocket RPC group. */
export const layer = Layer.mergeAll(
  ServerWsBaseRpcGroup.toLayerHandler(
    BASE_WS_METHODS.councilList,
    Effect.gen(function* () {
      const council = yield* CouncilService.CouncilService;
      return (_input: CouncilListInput) => council.list();
    }),
  ),
  ServerWsBaseRpcGroup.toLayerHandler(
    BASE_WS_METHODS.councilSubscribe,
    Effect.gen(function* () {
      const council = yield* CouncilService.CouncilService;
      return (_input: CouncilListInput) => council.subscribeList();
    }),
  ),
  ServerWsBaseRpcGroup.toLayerHandler(
    BASE_WS_METHODS.councilGet,
    Effect.gen(function* () {
      const council = yield* CouncilService.CouncilService;
      return (input: CouncilGetInput) => council.get(input);
    }),
  ),
  ServerWsBaseRpcGroup.toLayerHandler(
    BASE_WS_METHODS.councilStart,
    Effect.gen(function* () {
      const council = yield* CouncilService.CouncilService;
      return (input: CouncilStartInput) => council.start(input);
    }),
  ),
  ServerWsBaseRpcGroup.toLayerHandler(
    BASE_WS_METHODS.councilSyncNow,
    Effect.gen(function* () {
      const council = yield* CouncilService.CouncilService;
      return (input: CouncilSyncNowInput) => council.syncNow(input);
    }),
  ),
  ServerWsBaseRpcGroup.toLayerHandler(
    BASE_WS_METHODS.councilFinalize,
    Effect.gen(function* () {
      const council = yield* CouncilService.CouncilService;
      return (input: CouncilFinalizeInput) => council.finalize(input);
    }),
  ),
  ServerWsBaseRpcGroup.toLayerHandler(
    BASE_WS_METHODS.councilConsolidate,
    Effect.gen(function* () {
      const council = yield* CouncilService.CouncilService;
      return (input: CouncilConsolidateInput) => council.consolidate(input);
    }),
  ),
  ServerWsBaseRpcGroup.toLayerHandler(
    BASE_WS_METHODS.councilStop,
    Effect.gen(function* () {
      const council = yield* CouncilService.CouncilService;
      return (input: CouncilStopInput) => council.stop(input);
    }),
  ),
  ServerWsBaseRpcGroup.toLayerHandler(
    BASE_WS_METHODS.councilUpdateTimer,
    Effect.gen(function* () {
      const council = yield* CouncilService.CouncilService;
      return (input: CouncilUpdateTimerInput) => council.updateTimer(input);
    }),
  ),
  ServerWsBaseRpcGroup.toLayerHandler(
    BASE_WS_METHODS.councilBroadcast,
    Effect.gen(function* () {
      const council = yield* CouncilService.CouncilService;
      return (input: CouncilBroadcastInput) => council.broadcast(input);
    }),
  ),
  ServerWsBaseRpcGroup.toLayerHandler(
    BASE_WS_METHODS.councilSettle,
    Effect.gen(function* () {
      const council = yield* CouncilService.CouncilService;
      return (input: CouncilSettleInput) => council.settle(input);
    }),
  ),
  ServerWsBaseRpcGroup.toLayerHandler(
    BASE_WS_METHODS.councilUnsettle,
    Effect.gen(function* () {
      const council = yield* CouncilService.CouncilService;
      return (input: CouncilUnsettleInput) => council.unsettle(input);
    }),
  ),
  ServerWsBaseRpcGroup.toLayerHandler(
    BASE_WS_METHODS.councilArchive,
    Effect.gen(function* () {
      const council = yield* CouncilService.CouncilService;
      return (input: CouncilArchiveInput) => council.archive(input);
    }),
  ),
  ServerWsBaseRpcGroup.toLayerHandler(
    BASE_WS_METHODS.councilUnarchive,
    Effect.gen(function* () {
      const council = yield* CouncilService.CouncilService;
      return (input: CouncilUnarchiveInput) => council.unarchive(input);
    }),
  ),
  ServerWsBaseRpcGroup.toLayerHandler(
    BASE_WS_METHODS.councilDelete,
    Effect.gen(function* () {
      const council = yield* CouncilService.CouncilService;
      return (input: CouncilDeleteInput) => council.delete(input);
    }),
  ),
);
