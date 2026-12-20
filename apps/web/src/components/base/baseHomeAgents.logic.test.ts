import { ProviderInstanceId, ThreadId } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import { makeThreadFixture, type ThreadFixtureOverrides } from "../../test-fixtures";
import type { Thread } from "../../types";
import { BASE_HOME_AGENT_LIMITS, groupBaseHomeAgentThreads } from "./baseHomeAgents.logic";

const NOW = "2026-03-09T12:00:00.000Z";

const startingRuntime = {
  status: "starting" as const,
  activeRunId: null,
  providerInstanceId: ProviderInstanceId.make("codex"),
  providerName: "Codex",
  lastError: null,
  updatedAt: "2026-03-09T10:00:00.000Z",
};

function thread(id: string, overrides: ThreadFixtureOverrides = {}) {
  return makeThreadFixture({
    id: ThreadId.make(id),
    runtime: null,
    updatedAt: "2026-03-09T10:00:00.000Z",
    ...overrides,
  });
}

function group(
  threads: ReadonlyArray<Thread>,
  capabilities: { threadSettlement?: boolean; threadSnooze?: boolean } = {
    threadSettlement: true,
    threadSnooze: true,
  },
) {
  const groups = groupBaseHomeAgentThreads({
    threads,
    capabilities: () => capabilities,
    localLastVisitedAtById: {},
    now: NOW,
  });
  return {
    attention: groups.attention.map((entry) => `${entry.thread.id}:${entry.status}`),
    running: groups.running.map((entry) => `${entry.thread.id}:${entry.status}`),
    recent: groups.recent.map((entry) => entry.thread.id),
    totals: groups.totals,
  };
}

describe("groupBaseHomeAgentThreads", () => {
  it("leads with threads that wait on the owner, decisions before results", () => {
    const groups = group([
      thread("resting"),
      thread("working", { runtime: startingRuntime }),
      thread("unread", {
        lastVisitedAt: "2026-03-09T10:00:00.000Z",
        latestRun: {
          runId: "run-1" as never,
          status: "completed",
          assistantMessageId: null,
          requestedAt: "2026-03-09T10:01:00.000Z",
          startedAt: "2026-03-09T10:01:00.000Z",
          completedAt: "2026-03-09T10:05:00.000Z",
        },
      }),
      thread("question", { hasPendingUserInput: true, runtime: startingRuntime }),
      thread("approval", { hasPendingApprovals: true, runtime: startingRuntime }),
    ]);

    expect(groups.attention).toEqual(["approval:approval", "question:input", "unread:done"]);
    expect(groups.running).toEqual(["working:working"]);
    expect(groups.recent).toEqual(["resting"]);
  });

  it("keeps archived, settled, snoozed and subagent threads off Home", () => {
    const groups = group([
      thread("archived", { archivedAt: "2026-03-09T11:00:00.000Z" }),
      thread("settled", { settledOverride: "settled" }),
      thread("snoozed", {
        snoozedAt: "2026-03-09T11:00:00.000Z",
        snoozedUntil: "2026-03-10T09:00:00.000Z",
      }),
      thread("subagent", {
        lineage: {
          rootThreadId: ThreadId.make("parent"),
          parentThreadId: ThreadId.make("parent"),
          relationshipToParent: "subagent",
        },
      }),
      thread("kept"),
    ]);

    expect(groups).toEqual({
      attention: [],
      running: [],
      recent: ["kept"],
      totals: { attention: 0, running: 0 },
    });
  });

  it("shows a settled thread on an environment that cannot unsettle it", () => {
    expect(group([thread("settled", { settledOverride: "settled" })], {}).recent).toEqual([
      "settled",
    ]);
  });

  it("brings back a snoozed thread once its wake time passes", () => {
    const groups = group([
      thread("woke", {
        snoozedAt: "2026-03-09T09:00:00.000Z",
        snoozedUntil: "2026-03-09T11:00:00.000Z",
        lastVisitedAt: "2026-03-09T09:00:00.000Z",
      }),
    ]);

    expect(groups.attention).toEqual(["woke:woke"]);
  });

  it("orders the resting threads by their last message and bounds them", () => {
    const threads = Array.from({ length: BASE_HOME_AGENT_LIMITS.recent + 3 }, (_, index) =>
      thread(`thread-${index}`, {
        latestUserMessageAt: new Date(Date.UTC(2026, 2, 9, 8, index)).toISOString(),
      }),
    );

    const groups = group(threads);

    expect(groups.recent).toHaveLength(BASE_HOME_AGENT_LIMITS.recent);
    expect(groups.recent[0]).toBe(`thread-${threads.length - 1}`);
  });
});
