import type { OrchestrationV2ThreadProjection, OrchestrationV2TurnItem } from "@t3tools/contracts";

// Keep recent thread snapshots for back navigation. Live subscriptions end
// when the last detail consumer leaves.
export const THREAD_SNAPSHOT_IDLE_TTL_MS = 5 * 60_000;

/**
 * Client-side retention bounds for warm RAM + IndexedDB thread snapshots.
 *
 * The server's `/bounded` snapshot returns up to 10 user turns (or 150 raw
 * turns / 75 items when a thread has no user turns). Keep a small 2-turn
 * live-chat cushion before treating a thread as overgrown so ordinary
 * back-and-forth navigation stays an instant cache hit while long sessions
 * automatically re-bound to the latest 10 turns on leave/re-entry.
 */
export const MAX_RETAINED_THREAD_USER_TURNS = 12;
export const MAX_RETAINED_THREAD_RAW_TURNS = 150;
export const MAX_RETAINED_THREAD_NO_USER_TURN_ITEMS = 75;

function isThreadRawTurnStart(item: OrchestrationV2TurnItem): boolean {
  return (
    item.type === "user_message" &&
    (item.inputIntent === "turn_start" || item.inputIntent === "queued_turn")
  );
}

function isThreadUserTurnStart(item: OrchestrationV2TurnItem): boolean {
  return isThreadRawTurnStart(item) && item.type === "user_message" && item.createdBy === "user";
}

/**
 * Counts how many user-authored turn starts are currently held in the
 * projection's visible timeline (matching server bounded-window accounting).
 */
export function countProjectionUserTurns(
  projection: Pick<OrchestrationV2ThreadProjection, "visibleTurnItems">,
): number {
  let userTurns = 0;
  for (const row of projection.visibleTurnItems) {
    if (isThreadUserTurnStart(row.item)) {
      userTurns += 1;
    }
  }
  return userTurns;
}

/**
 * True when a thread projection has grown past the bounded recent window (for
 * example, from chatting forward for dozens of turns or loading earlier pages)
 * and should be re-bounded from the server instead of persisted or retained
 * indefinitely in RAM / IndexedDB.
 */
export function isThreadProjectionOvergrown(
  projection: Pick<OrchestrationV2ThreadProjection, "visibleTurnItems">,
): boolean {
  let userTurns = 0;
  let rawTurns = 0;
  for (const row of projection.visibleTurnItems) {
    if (isThreadUserTurnStart(row.item)) {
      userTurns += 1;
      if (userTurns > MAX_RETAINED_THREAD_USER_TURNS) {
        return true;
      }
    }
    if (isThreadRawTurnStart(row.item)) {
      rawTurns += 1;
      if (rawTurns > MAX_RETAINED_THREAD_RAW_TURNS) {
        return true;
      }
    }
  }
  if (
    userTurns === 0 &&
    projection.visibleTurnItems.length > MAX_RETAINED_THREAD_NO_USER_TURN_ITEMS
  ) {
    return true;
  }
  return false;
}
