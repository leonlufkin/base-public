import { ProviderInstanceId, RunId } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  councilMemberLiveDotClass,
  resolveCouncilMemberLiveStatus,
  type CouncilMemberShellStatusInput,
} from "./councilMemberStatus";

function makeShell(
  overrides: Partial<CouncilMemberShellStatusInput> = {},
): CouncilMemberShellStatusInput {
  return {
    hasActionableProposedPlan: false,
    hasPendingApprovals: false,
    hasPendingUserInput: false,
    interactionMode: "default",
    latestRun: null,
    runtime: null,
    ...overrides,
  };
}

describe("resolveCouncilMemberLiveStatus", () => {
  it("flips an active council seat to completed as soon as its own turn finishes", () => {
    const shell = makeShell({
      latestRun: {
        runId: RunId.make("run:1"),
        status: "completed",
        requestedAt: "2026-12-18T00:00:00.000Z",
        startedAt: "2026-12-18T00:00:01.000Z",
        completedAt: "2026-12-18T00:01:00.000Z",
        assistantMessageId: null,
      },
      runtime: {
        status: "completed",
        activeRunId: null,
        waitingOnBackgroundJob: false,
        providerInstanceId: ProviderInstanceId.make("antigravity"),
        providerName: null,
        lastError: null,
        lastErrorClass: null,
        usageLimitResetAt: null,
        updatedAt: "2026-12-18T00:01:00.000Z",
      },
    });

    const status = resolveCouncilMemberLiveStatus({ status: "active" }, shell);
    expect(status).toBe("completed");
    expect(councilMemberLiveDotClass(status)).toBe("bg-success");
  });

  it("keeps a seat working while its turn is actively running", () => {
    const shell = makeShell({
      latestRun: {
        runId: RunId.make("run:2"),
        status: "running",
        requestedAt: "2026-12-18T00:00:00.000Z",
        startedAt: "2026-12-18T00:00:01.000Z",
        completedAt: null,
        assistantMessageId: null,
      },
      runtime: {
        status: "running",
        activeRunId: RunId.make("run:2"),
        waitingOnBackgroundJob: false,
        providerInstanceId: ProviderInstanceId.make("omp"),
        providerName: null,
        lastError: null,
        lastErrorClass: null,
        usageLimitResetAt: null,
        updatedAt: "2026-12-18T00:00:30.000Z",
      },
    });

    const status = resolveCouncilMemberLiveStatus({ status: "active" }, shell);
    expect(status).toBe("working");
    expect(councilMemberLiveDotClass(status)).toBe("bg-info");
  });

  it("shows waiting when a seat needs user approval or input", () => {
    const shell = makeShell({
      hasPendingApprovals: true,
      latestRun: {
        runId: RunId.make("run:3"),
        status: "waiting",
        requestedAt: "2026-12-18T00:00:00.000Z",
        startedAt: "2026-12-18T00:00:01.000Z",
        completedAt: null,
        assistantMessageId: null,
      },
    });

    const status = resolveCouncilMemberLiveStatus({ status: "active" }, shell);
    expect(status).toBe("waiting");
    expect(councilMemberLiveDotClass(status)).toBe("bg-warning");
  });

  it("shows failed when a seat errors even while member.status is still active", () => {
    const shell = makeShell({
      latestRun: {
        runId: RunId.make("run:4"),
        status: "failed",
        requestedAt: "2026-12-18T00:00:00.000Z",
        startedAt: "2026-12-18T00:00:01.000Z",
        completedAt: "2026-12-18T00:00:10.000Z",
        assistantMessageId: null,
      },
      runtime: {
        status: "failed",
        activeRunId: null,
        waitingOnBackgroundJob: false,
        providerInstanceId: ProviderInstanceId.make("omp"),
        providerName: null,
        lastError: "OAuth session expired",
        lastErrorClass: null,
        usageLimitResetAt: null,
        updatedAt: "2026-12-18T00:00:10.000Z",
      },
    });

    const status = resolveCouncilMemberLiveStatus({ status: "active" }, shell);
    expect(status).toBe("failed");
    expect(councilMemberLiveDotClass(status)).toBe("bg-destructive");
  });

  it("shows stopped when a seat was interrupted or cancelled", () => {
    const shell = makeShell({
      latestRun: {
        runId: RunId.make("run:5"),
        status: "interrupted",
        requestedAt: "2026-12-18T00:00:00.000Z",
        startedAt: "2026-12-18T00:00:01.000Z",
        completedAt: "2026-12-18T00:00:10.000Z",
        assistantMessageId: null,
      },
    });

    const status = resolveCouncilMemberLiveStatus({ status: "active" }, shell);
    expect(status).toBe("stopped");
    expect(councilMemberLiveDotClass(status)).toBe("bg-muted-foreground/60");
  });

  it("switches a completed council member back to working when a follow-up turn starts", () => {
    const shell = makeShell({
      latestRun: {
        runId: RunId.make("run:6"),
        status: "starting",
        requestedAt: "2026-12-18T00:05:00.000Z",
        startedAt: null,
        completedAt: null,
        assistantMessageId: null,
      },
    });

    expect(resolveCouncilMemberLiveStatus({ status: "completed" }, shell)).toBe("working");
  });

  it("shows pending before a seat has started any run", () => {
    expect(resolveCouncilMemberLiveStatus({ status: "active" }, makeShell())).toBe("pending");
    expect(resolveCouncilMemberLiveStatus({ status: "pending" }, null)).toBe("pending");
  });

  it("falls back to persisted member status when shell is unavailable", () => {
    expect(resolveCouncilMemberLiveStatus({ status: "active" }, null)).toBe("working");
    expect(resolveCouncilMemberLiveStatus({ status: "completed" }, null)).toBe("completed");
    expect(resolveCouncilMemberLiveStatus({ status: "failed" }, null)).toBe("failed");
  });
});
