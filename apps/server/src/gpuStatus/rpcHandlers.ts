import { BASE_WS_METHODS, type GpuStatusInput } from "@t3tools/contracts";
import * as Effect from "effect/Effect";

import { ServerWsBaseRpcGroup } from "../wsRpcGroup.ts";
import * as GpuStatusService from "./GpuStatusService.ts";

/** The GPU status handler of the WebSocket RPC group. */
export const layer = ServerWsBaseRpcGroup.toLayerHandler(
  BASE_WS_METHODS.gpuStatusSubscribe,
  Effect.gen(function* () {
    const gpuStatus = yield* GpuStatusService.GpuStatusService;
    return (_input: GpuStatusInput) => gpuStatus.subscribe();
  }),
);
