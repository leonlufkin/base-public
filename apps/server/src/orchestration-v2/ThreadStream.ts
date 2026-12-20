import type {
  ClientSurface,
  OrchestrationV2ThreadProjection,
  OrchestrationV2ThreadStreamItem,
} from "@t3tools/contracts";

import {
  buildBoundedThreadProjection,
  MOBILE_THREAD_SNAPSHOT_ACTIVITY_ROW_LIMIT,
  MOBILE_THREAD_SNAPSHOT_POLICY,
  MOBILE_THREAD_SNAPSHOT_ROW_LIMIT,
  THREAD_HISTORY_PAGE_POLICY,
  THREAD_HISTORY_SNAPSHOT_ROW_LIMIT,
  type ThreadHistoryPagePolicy,
} from "./threadHistoryPaging.ts";
import { projectThreadProjectionForWire } from "./WireProjection.ts";

/** Maximum number of reducer applications allowed during a thread resume. */
export const THREAD_RESUME_MAX_REPLAY_EVENTS = 128;

/** Maximum encoded event JSON allowed during a thread resume. */
export const THREAD_RESUME_MAX_REPLAY_ENCODED_BYTES = 1_048_576;

/**
 * Maximum aggregate persisted payload JSON decoded for one thread resume.
 * Keep the original preflight budget: decoded objects and temporary strings
 * cost more than their stored JSON, even if wire projection shrinks them later.
 */
export const THREAD_RESUME_MAX_RAW_PAYLOAD_BYTES = 1_048_576;

/** Resource-safety check applied before persisted replay payloads are decoded. */
export function isThreadReplayRawPayloadSafe(rawPayloadBytes: number): boolean {
  return rawPayloadBytes <= THREAD_RESUME_MAX_RAW_PAYLOAD_BYTES;
}

/** Encoded payload cost after events have been projected for the wire. */
export function threadReplayEncodedBytes(items: ReadonlyArray<unknown>): number {
  let total = 0;
  for (const item of items) {
    const encoded = JSON.stringify(item);
    total += Buffer.byteLength(encoded ?? "", "utf8");
  }
  return total;
}

type ThreadSnapshotStreamItem = Extract<
  OrchestrationV2ThreadStreamItem,
  { readonly kind: "snapshot" }
>;

/**
 * Window query and page policy for a socket's first thread snapshot: phones get
 * MOBILE_THREAD_SNAPSHOT_POLICY, every other client the user-turn window.
 */
export function threadStreamSnapshotWindow(clientSurface: ClientSurface | undefined): {
  readonly query: {
    readonly rowLimit: number;
    readonly activityRowLimit?: number;
    readonly userTurnLimit?: number;
  };
  readonly policy: ThreadHistoryPagePolicy;
} {
  return clientSurface === "mobile"
    ? {
        query: {
          rowLimit: MOBILE_THREAD_SNAPSHOT_ROW_LIMIT,
          activityRowLimit: MOBILE_THREAD_SNAPSHOT_ACTIVITY_ROW_LIMIT,
        },
        policy: MOBILE_THREAD_SNAPSHOT_POLICY,
      }
    : {
        query: {
          rowLimit: THREAD_HISTORY_SNAPSHOT_ROW_LIMIT,
          userTurnLimit: THREAD_HISTORY_PAGE_POLICY.maxUserTurns,
        },
        policy: THREAD_HISTORY_PAGE_POLICY,
      };
}

/** Build the same bounded, wire-projected snapshot for every socket fallback path. */
export function buildBoundedThreadStreamSnapshot(
  input: {
    readonly snapshotSequence: number;
    readonly projection: OrchestrationV2ThreadProjection;
  },
  policy: ThreadHistoryPagePolicy = THREAD_HISTORY_PAGE_POLICY,
): ThreadSnapshotStreamItem {
  const bounded = buildBoundedThreadProjection({
    snapshotSequence: input.snapshotSequence,
    projection: projectThreadProjectionForWire(input.projection),
    policy,
  });
  return {
    kind: "snapshot",
    snapshotSequence: input.snapshotSequence,
    projection: bounded.projection,
    historyCursor: bounded.historyCursor,
    hasMoreHistory: bounded.hasMoreHistory,
    latestLocalTurnOrdinal: bounded.latestLocalTurnOrdinal,
    payloadBudgetExceeded: bounded.payloadBudgetExceeded,
  };
}

export type ThreadResumePlan =
  | {
      readonly mode: "replay";
      readonly afterSequence: number;
      readonly throughSequence: number;
    }
  | { readonly mode: "snapshot" };

/**
 * Decide whether a thread subscription should replay the event gap after the
 * client's cursor or send a fresh snapshot instead.
 *
 * A client cursor above the high water mark is stale or invalid. Event count
 * limits reducer churn while encoded bytes limit a small number of large
 * updates. Either excess is cheaper to replace with one current snapshot.
 */
export function decideThreadResume(input: {
  readonly afterSequence: number;
  readonly highWater: number;
  readonly replayEventCount: number;
  readonly replayEncodedBytes: number;
}): ThreadResumePlan {
  if (
    input.afterSequence > input.highWater ||
    input.replayEventCount > THREAD_RESUME_MAX_REPLAY_EVENTS ||
    input.replayEncodedBytes > THREAD_RESUME_MAX_REPLAY_ENCODED_BYTES
  ) {
    return { mode: "snapshot" };
  }
  return {
    mode: "replay",
    afterSequence: input.afterSequence,
    throughSequence: input.highWater,
  };
}
