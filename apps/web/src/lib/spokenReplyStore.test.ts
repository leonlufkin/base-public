import { afterEach, describe, expect, it } from "vite-plus/test";
import {
  __resetSpokenReplyStoreForTests,
  armPendingSpokenTurn,
  enableThreadAutoSpeak,
  findCompletedAssistantReplyToSpeak,
  getPendingSpokenTurn,
  isThreadAutoSpeakEnabled,
  markAssistantMessageSpoken,
  PENDING_SPOKEN_TURN_TTL_MS,
  setThreadAutoSpeak,
  toggleThreadAutoSpeak,
  transferThreadSpeechState,
} from "./spokenReplyStore";

afterEach(() => {
  __resetSpokenReplyStoreForTests();
});

describe("spokenReplyStore", () => {
  it("keeps threads silent by default, turns on when spoken, and transfers across draft promotion", () => {
    expect(isThreadAutoSpeakEnabled("env:draft-1")).toBe(false);
    enableThreadAutoSpeak("env:draft-1");
    expect(isThreadAutoSpeakEnabled("env:draft-1")).toBe(true);

    armPendingSpokenTurn({
      threadKey: "env:draft-1",
      userMessageId: "user-1",
      baselineAssistantMessageId: null,
      now: 1_000,
    });

    transferThreadSpeechState("env:draft-1", "env:thread-real-1");
    expect(isThreadAutoSpeakEnabled("env:draft-1")).toBe(false);
    expect(isThreadAutoSpeakEnabled("env:thread-real-1")).toBe(true);
    expect(getPendingSpokenTurn("env:thread-real-1")).toEqual({
      threadKey: "env:thread-real-1",
      userMessageId: "user-1",
      baselineAssistantMessageId: null,
      armedAt: 1_000,
    });

    expect(toggleThreadAutoSpeak("env:thread-real-1")).toBe(false);
    expect(isThreadAutoSpeakEnabled("env:thread-real-1")).toBe(false);
    expect(getPendingSpokenTurn("env:thread-real-1")).toBeNull();
  });

  it("waits until the turn settles and assistant message stops streaming, then speaks once", () => {
    const threadKey = "env:thread-1";
    setThreadAutoSpeak(threadKey, true);
    armPendingSpokenTurn({
      threadKey,
      userMessageId: "user-2",
      baselineAssistantMessageId: "asst-1",
      now: 10_000,
    });
    const pending = getPendingSpokenTurn(threadKey);

    const messages = [
      { id: "user-1", role: "user" as const, text: "Hi", streaming: false },
      { id: "asst-1", role: "assistant" as const, text: "Earlier reply.", streaming: false },
      { id: "user-2", role: "user" as const, text: "Check tests", streaming: false },
      { id: "asst-2", role: "assistant" as const, text: "Working on it...", streaming: true },
    ];

    // Not settled yet -> do not speak.
    expect(
      findCompletedAssistantReplyToSpeak({
        pending,
        messages,
        latestRunSettled: false,
        now: 12_000,
      }),
    ).toBeNull();

    // Settled flag true, but message still streaming -> do not speak.
    expect(
      findCompletedAssistantReplyToSpeak({
        pending,
        messages,
        latestRunSettled: true,
        now: 12_000,
      }),
    ).toBeNull();

    // Streaming complete and run settled -> returns final reply!
    const settledMessages = [
      ...messages.slice(0, 3),
      { id: "asst-2", role: "assistant" as const, text: "All 26 tests pass!", streaming: false },
    ];
    const reply = findCompletedAssistantReplyToSpeak({
      pending,
      messages: settledMessages,
      latestRunSettled: true,
      now: 15_000,
    });
    expect(reply).toEqual({ messageId: "asst-2", text: "All 26 tests pass!" });

    // Once marked spoken, never replays even if re-evaluated.
    markAssistantMessageSpoken(threadKey, reply!.messageId);
    expect(getPendingSpokenTurn(threadKey)).toBeNull();
    expect(
      findCompletedAssistantReplyToSpeak({
        pending,
        messages: settledMessages,
        latestRunSettled: true,
        now: 15_000,
      }),
    ).toBeNull();
  });

  it("ignores expired pending turns after the 30-minute TTL", () => {
    const threadKey = "env:thread-expired";
    armPendingSpokenTurn({
      threadKey,
      userMessageId: "user-1",
      baselineAssistantMessageId: null,
      now: 1_000,
    });
    const reply = findCompletedAssistantReplyToSpeak({
      pending: getPendingSpokenTurn(threadKey),
      messages: [
        { id: "user-1", role: "user", text: "Hey", streaming: false },
        { id: "asst-1", role: "assistant", text: "Late reply", streaming: false },
      ],
      latestRunSettled: true,
      now: 1_000 + PENDING_SPOKEN_TURN_TTL_MS + 1,
    });
    expect(reply).toBeNull();
  });
});
