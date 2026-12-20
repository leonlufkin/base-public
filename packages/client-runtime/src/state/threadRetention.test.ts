import {
  MessageId,
  ThreadId,
  TurnItemId,
  type OrchestrationV2ProjectedTurnItem,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import { describe, expect, it } from "vite-plus/test";

import {
  MAX_RETAINED_THREAD_NO_USER_TURN_ITEMS,
  MAX_RETAINED_THREAD_RAW_TURNS,
  MAX_RETAINED_THREAD_USER_TURNS,
  countProjectionUserTurns,
  isThreadProjectionOvergrown,
} from "./threadRetention.ts";

const NOW = DateTime.makeUnsafe("2026-04-01T00:00:00.000Z");
const THREAD_ID = ThreadId.make("thread-retention-test");

function makeUserRow(
  index: number,
  options?: {
    readonly inputIntent?: "turn_start" | "queued_turn" | "steer";
    readonly createdBy?: "user" | "agent" | "system";
  },
): OrchestrationV2ProjectedTurnItem {
  const id = TurnItemId.make(`user-${index}`);
  return {
    sourceThreadId: THREAD_ID,
    sourceItemId: id,
    visibility: "local",
    position: index,
    item: {
      id,
      threadId: THREAD_ID,
      runId: null,
      nodeId: null,
      providerThreadId: null,
      providerTurnId: null,
      nativeItemRef: null,
      parentItemId: null,
      ordinal: index,
      status: "completed",
      title: null,
      startedAt: NOW,
      completedAt: NOW,
      updatedAt: NOW,
      createdBy: options?.createdBy ?? "user",
      creationSource: "web",
      type: "user_message",
      messageId: MessageId.make(`msg-user-${index}`),
      inputIntent: options?.inputIntent ?? "turn_start",
      text: `Prompt ${index}`,
      attachments: [],
    },
  };
}

function makeAssistantRow(index: number): OrchestrationV2ProjectedTurnItem {
  const id = TurnItemId.make(`assistant-${index}`);
  return {
    sourceThreadId: THREAD_ID,
    sourceItemId: id,
    visibility: "local",
    position: index,
    item: {
      id,
      threadId: THREAD_ID,
      runId: null,
      nodeId: null,
      providerThreadId: null,
      providerTurnId: null,
      nativeItemRef: null,
      parentItemId: null,
      ordinal: index,
      status: "completed",
      title: null,
      startedAt: NOW,
      completedAt: NOW,
      updatedAt: NOW,
      type: "assistant_message",
      messageId: MessageId.make(`msg-assistant-${index}`),
      text: `Reply ${index}`,
      streaming: false,
    },
  };
}

describe("threadRetention", () => {
  it("keeps threads within MAX_RETAINED_THREAD_USER_TURNS even with many non-user items", () => {
    const visibleTurnItems: OrchestrationV2ProjectedTurnItem[] = [];
    for (let turn = 0; turn < MAX_RETAINED_THREAD_USER_TURNS; turn += 1) {
      visibleTurnItems.push(makeUserRow(visibleTurnItems.length));
      for (let reply = 0; reply < 8; reply += 1) {
        visibleTurnItems.push(makeAssistantRow(visibleTurnItems.length));
      }
    }

    expect(countProjectionUserTurns({ visibleTurnItems })).toBe(MAX_RETAINED_THREAD_USER_TURNS);
    expect(isThreadProjectionOvergrown({ visibleTurnItems })).toBe(false);
  });

  it("marks projections overgrown once user turns exceed MAX_RETAINED_THREAD_USER_TURNS", () => {
    const visibleTurnItems = Array.from({ length: MAX_RETAINED_THREAD_USER_TURNS + 1 }, (_, i) =>
      makeUserRow(i),
    );

    expect(countProjectionUserTurns({ visibleTurnItems })).toBe(MAX_RETAINED_THREAD_USER_TURNS + 1);
    expect(isThreadProjectionOvergrown({ visibleTurnItems })).toBe(true);
  });

  it("does not count steering messages or agent-authored prompts as user turns", () => {
    const visibleTurnItems: OrchestrationV2ProjectedTurnItem[] = [
      makeUserRow(0, { inputIntent: "turn_start", createdBy: "user" }),
      ...Array.from({ length: 20 }, (_, i) =>
        makeUserRow(i + 1, { inputIntent: "steer", createdBy: "user" }),
      ),
      ...Array.from({ length: 20 }, (_, i) =>
        makeUserRow(i + 21, { inputIntent: "turn_start", createdBy: "agent" }),
      ),
    ];

    expect(countProjectionUserTurns({ visibleTurnItems })).toBe(1);
    expect(isThreadProjectionOvergrown({ visibleTurnItems })).toBe(false);
  });

  it("marks histories with heavy agent/delegated turn starts overgrown past MAX_RETAINED_THREAD_RAW_TURNS", () => {
    const atLimit = [
      makeUserRow(0, { inputIntent: "turn_start", createdBy: "user" }),
      ...Array.from({ length: MAX_RETAINED_THREAD_RAW_TURNS - 1 }, (_, i) =>
        makeUserRow(i + 1, { inputIntent: "turn_start", createdBy: "agent" }),
      ),
    ];
    const overLimit = [...atLimit, makeUserRow(atLimit.length, { createdBy: "agent" })];

    expect(isThreadProjectionOvergrown({ visibleTurnItems: atLimit })).toBe(false);
    expect(isThreadProjectionOvergrown({ visibleTurnItems: overLimit })).toBe(true);
  });

  it("caps histories with zero user turns at MAX_RETAINED_THREAD_NO_USER_TURN_ITEMS", () => {
    const atLimit = Array.from({ length: MAX_RETAINED_THREAD_NO_USER_TURN_ITEMS }, (_, i) =>
      makeAssistantRow(i),
    );
    const overLimit = [...atLimit, makeAssistantRow(atLimit.length)];

    expect(isThreadProjectionOvergrown({ visibleTurnItems: atLimit })).toBe(false);
    expect(isThreadProjectionOvergrown({ visibleTurnItems: overLimit })).toBe(true);
  });
});
