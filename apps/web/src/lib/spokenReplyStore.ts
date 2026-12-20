import { useSyncExternalStore } from "react";

export const PENDING_SPOKEN_TURN_TTL_MS = 30 * 60 * 1000;

export interface PendingSpokenTurn {
  readonly threadKey: string;
  readonly userMessageId: string;
  readonly baselineAssistantMessageId: string | null;
  readonly armedAt: number;
}

export interface SpokenTurnCandidateMessage {
  readonly id: string;
  readonly role: "user" | "assistant" | "system";
  readonly text: string;
  readonly streaming: boolean;
}

const threadAutoSpeak = new Map<string, boolean>();
const pendingSpokenTurns = new Map<string, PendingSpokenTurn>();
const spokenMessageIds = new Set<string>();
const listeners = new Set<() => void>();
let storeVersion = 0;

function notify(): void {
  storeVersion += 1;
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function isThreadAutoSpeakEnabled(threadKey: string | null | undefined): boolean {
  if (!threadKey) return false;
  return threadAutoSpeak.get(threadKey) === true;
}

export function setThreadAutoSpeak(threadKey: string, enabled: boolean): void {
  const prev = threadAutoSpeak.get(threadKey) === true;
  if (enabled) {
    threadAutoSpeak.set(threadKey, true);
  } else {
    threadAutoSpeak.delete(threadKey);
    pendingSpokenTurns.delete(threadKey);
  }
  if (prev !== enabled) {
    notify();
  }
}

export function enableThreadAutoSpeak(threadKey: string): void {
  setThreadAutoSpeak(threadKey, true);
}

export function toggleThreadAutoSpeak(threadKey: string): boolean {
  const next = !isThreadAutoSpeakEnabled(threadKey);
  setThreadAutoSpeak(threadKey, next);
  return next;
}

export function transferThreadSpeechState(fromThreadKey: string, toThreadKey: string): void {
  if (!fromThreadKey || !toThreadKey || fromThreadKey === toThreadKey) return;
  let changed = false;
  if (threadAutoSpeak.get(fromThreadKey) === true) {
    threadAutoSpeak.set(toThreadKey, true);
    threadAutoSpeak.delete(fromThreadKey);
    changed = true;
  }
  const pending = pendingSpokenTurns.get(fromThreadKey);
  if (pending) {
    pendingSpokenTurns.set(toThreadKey, { ...pending, threadKey: toThreadKey });
    pendingSpokenTurns.delete(fromThreadKey);
    changed = true;
  }
  if (changed) notify();
}

export function armPendingSpokenTurn(input: {
  readonly threadKey: string;
  readonly userMessageId: string;
  readonly baselineAssistantMessageId: string | null;
  readonly now?: number;
}): void {
  pendingSpokenTurns.set(input.threadKey, {
    threadKey: input.threadKey,
    userMessageId: input.userMessageId,
    baselineAssistantMessageId: input.baselineAssistantMessageId,
    armedAt: input.now ?? Date.now(),
  });
  notify();
}

export function getPendingSpokenTurn(
  threadKey: string | null | undefined,
): PendingSpokenTurn | null {
  if (!threadKey) return null;
  return pendingSpokenTurns.get(threadKey) ?? null;
}

export function clearPendingSpokenTurn(threadKey: string): void {
  if (pendingSpokenTurns.delete(threadKey)) {
    notify();
  }
}

export function markAssistantMessageSpoken(threadKey: string, messageId: string): void {
  spokenMessageIds.add(messageId);
  const pending = pendingSpokenTurns.get(threadKey);
  if (pending) {
    pendingSpokenTurns.delete(threadKey);
  }
  notify();
}

export function hasSpokenAssistantMessage(messageId: string): boolean {
  return spokenMessageIds.has(messageId);
}

/**
 * Pure helper determining whether a settled assistant reply should be spoken
 * for an armed spoken turn.
 */
export function findCompletedAssistantReplyToSpeak(input: {
  readonly pending: PendingSpokenTurn | null;
  readonly messages: readonly SpokenTurnCandidateMessage[];
  readonly latestRunSettled: boolean;
  readonly spokenIds?: ReadonlySet<string>;
  readonly now?: number;
}): { readonly messageId: string; readonly text: string } | null {
  const { pending, messages, latestRunSettled } = input;
  if (!pending || !latestRunSettled) return null;
  const now = input.now ?? Date.now();
  if (now - pending.armedAt > PENDING_SPOKEN_TURN_TTL_MS) {
    return null;
  }

  const spoken = input.spokenIds ?? spokenMessageIds;

  // Prefer locating the exact user message we armed on, then inspect everything after it.
  let startIndex = 0;
  const userIndex = messages.findIndex((msg) => msg.id === pending.userMessageId);
  if (userIndex !== -1) {
    startIndex = userIndex + 1;
  } else if (pending.baselineAssistantMessageId !== null) {
    const baselineIndex = messages.findIndex(
      (msg) => msg.id === pending.baselineAssistantMessageId,
    );
    if (baselineIndex !== -1) {
      startIndex = baselineIndex + 1;
    }
  }

  let candidate: { readonly messageId: string; readonly text: string } | null = null;
  for (let i = startIndex; i < messages.length; i++) {
    const msg = messages[i]!;
    if (msg.role !== "assistant") continue;
    if (msg.streaming) {
      // Turn is still streaming an assistant message; wait until it settles.
      return null;
    }
    if (msg.id === pending.baselineAssistantMessageId) continue;
    if (msg.text.trim().length === 0) continue;
    candidate = { messageId: msg.id, text: msg.text };
  }

  if (!candidate || spoken.has(candidate.messageId)) {
    return null;
  }
  return candidate;
}

export function useThreadAutoSpeak(threadKey: string | null | undefined): boolean {
  return useSyncExternalStore(
    subscribe,
    () => isThreadAutoSpeakEnabled(threadKey),
    () => false,
  );
}

export function useSpokenReplyVersion(): number {
  return useSyncExternalStore(
    subscribe,
    () => storeVersion,
    () => 0,
  );
}

export function __resetSpokenReplyStoreForTests(): void {
  threadAutoSpeak.clear();
  pendingSpokenTurns.clear();
  spokenMessageIds.clear();
  notify();
}
