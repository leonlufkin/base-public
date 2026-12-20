import { WsBaseRpcGroup, WsCoreRpcGroup, WsRpcGroup } from "@t3tools/contracts";

import { RpcInstrumentation } from "./observability/RpcInstrumentation.ts";

/**
 * The WebSocket RPC groups as the server serves them. They live apart from
 * `ws.ts` so a feature can provide its own handlers from its own folder
 * without importing the module that assembles them.
 *
 * Middleware added later wraps middleware added earlier, so instrumentation
 * wraps the authorization the contract groups already carry.
 *
 * A handler is found by its method name, so handlers built from the core and
 * the Base group together satisfy the full group the socket serves. Building
 * them from the smaller groups is what keeps their types within the type
 * checker's instantiation budget.
 */
export const ServerWsRpcGroup = WsRpcGroup.middleware(RpcInstrumentation);

/** Every method except the Base surfaces'. `ws.ts` implements these. */
export const ServerWsCoreRpcGroup = WsCoreRpcGroup.middleware(RpcInstrumentation);

/** The Base surfaces' methods. Each feature folder implements its own with `toLayerHandler`. */
export const ServerWsBaseRpcGroup = WsBaseRpcGroup.middleware(RpcInstrumentation);
