import type { ScopedThreadRef } from "@t3tools/contracts";

import { randomUUID } from "../lib/utils";

const WINDOW_RUNTIME_ID = randomUUID();

/**
 * The server only guarantees preview tab ids are unique within one process, and
 * multiple desktop windows can render the same thread concurrently. Include a
 * per-window runtime id alongside environment, thread, and server epoch so each
 * window owns an independent desktop preview tab lifecycle.
 */
export function previewRuntimeTabId(
  threadRef: ScopedThreadRef,
  serverEpoch: string | null,
  tabId: string,
  windowRuntimeId: string = WINDOW_RUNTIME_ID,
): string {
  return JSON.stringify([
    windowRuntimeId,
    threadRef.environmentId,
    threadRef.threadId,
    serverEpoch,
    tabId,
  ]);
}

export function isCurrentPreviewRuntimeTab(
  threadRef: ScopedThreadRef,
  serverEpoch: string | null,
  tabId: string,
  runtimeTabId: string,
  windowRuntimeId: string = WINDOW_RUNTIME_ID,
): boolean {
  return previewRuntimeTabId(threadRef, serverEpoch, tabId, windowRuntimeId) === runtimeTabId;
}
