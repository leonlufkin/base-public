import { BASE_WS_METHODS, type SuCreditsStatusInput } from "@t3tools/contracts";
import * as Effect from "effect/Effect";

import { ServerWsBaseRpcGroup } from "../wsRpcGroup.ts";
import * as SuCreditsService from "./SuCreditsService.ts";

/** The SU credits handler of the WebSocket RPC group. */
export const layer = ServerWsBaseRpcGroup.toLayerHandler(
  BASE_WS_METHODS.suCreditsSubscribe,
  Effect.gen(function* () {
    const suCredits = yield* SuCreditsService.SuCreditsService;
    return (_input: SuCreditsStatusInput) => suCredits.subscribe();
  }),
);
