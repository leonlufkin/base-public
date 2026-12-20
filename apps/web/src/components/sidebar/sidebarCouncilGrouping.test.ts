import {
  CouncilId,
  EnvironmentId,
  ProjectId,
  ProviderInstanceId,
  ThreadId,
  type CouncilSession,
} from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import { councilThreadKey, type ThreadCouncilMembership } from "../../state/councils";
import {
  countSidebarCouncilGroupedThreads,
  groupSidebarItemsWithCouncils,
  isCouncilDetachedFromSettledParent,
  resolveWorkingCouncilThreadKeys,
  selectCollapsedWorkingThreadsWithCouncils,
} from "./sidebarCouncilGrouping";

const env = EnvironmentId.make("env-1");

function makeCouncil(
  id: string,
  overrides: Partial<
    Pick<
      CouncilSession,
      | "parentThreadId"
      | "updatedAt"
      | "title"
      | "status"
      | "settledAt"
      | "archivedAt"
      | "detachedFromParentSettledAt"
    >
  > = {},
): CouncilSession {
  const now = "2026-12-13T08:00:00.000Z";
  return {
    id: CouncilId.make(id),
    projectId: ProjectId.make("proj-1"),
    parentThreadId: overrides.parentThreadId ?? null,
    title: overrides.title ?? "Refactor auth",
    prompt: "Refactor auth",
    additionalInstructions: null,
    status: overrides.status ?? "running",
    durationMinutes: 60,
    syncIntervalMinutes: 30,
    startedAt: now,
    endsAt: "2026-12-13T09:00:00.000Z",
    nextSyncAt: "2026-12-13T08:30:00.000Z",
    lastSyncAt: null,
    syncCount: 0,
    finalSyncTriggeredAt: null,
    consolidationTriggeredAt: null,
    consolidationMessageId: null,
    consolidationError: null,
    completedAt: null,
    settledAt: overrides.settledAt ?? null,
    ...(overrides.detachedFromParentSettledAt !== undefined
      ? { detachedFromParentSettledAt: overrides.detachedFromParentSettledAt }
      : {}),
    createdAt: now,
    updatedAt: overrides.updatedAt ?? now,
    archivedAt: overrides.archivedAt ?? null,
    members: [
      {
        seatId: "fable",
        label: "Fable",
        threadId: ThreadId.make(`${id}-fable`),
        modelSelection: {
          instanceId: ProviderInstanceId.make("omp"),
          model: "anthropic/claude-fable-5-2",
          options: [{ id: "thinking", value: "high" }],
        },
        status: "active",
        error: null,
      },
      {
        seatId: "astra",
        label: "Astra",
        threadId: ThreadId.make(`${id}-astra`),
        modelSelection: {
          instanceId: ProviderInstanceId.make("omp"),
          model: "openai-codex/gpt-6.3-astra",
          options: [{ id: "thinking", value: "xhigh" }],
        },
        status: "active",
        error: null,
      },
      {
        seatId: "neon",
        label: "Neon",
        threadId: ThreadId.make(`${id}-neon`),
        modelSelection: {
          instanceId: ProviderInstanceId.make("antigravity"),
          model: "gemini-4-neon-xhigh",
          options: [],
        },
        status: "active",
        error: null,
      },
    ],
  };
}

describe("isCouncilDetachedFromSettledParent", () => {
  it("treats only explicitly detached unsettled councils matching parentSettledAt as detached", () => {
    const parentSettledAt = "2026-12-13T08:30:00.000Z";
    const newerParentSettledAt = "2026-12-13T09:00:00.000Z";

    expect(
      isCouncilDetachedFromSettledParent(
        makeCouncil("c-undecided", { status: "completed", settledAt: null }),
        parentSettledAt,
      ),
    ).toBe(false);

    expect(
      isCouncilDetachedFromSettledParent(
        makeCouncil("c-detached", {
          status: "completed",
          settledAt: null,
          detachedFromParentSettledAt: parentSettledAt,
        }),
        parentSettledAt,
      ),
    ).toBe(true);

    expect(
      isCouncilDetachedFromSettledParent(
        makeCouncil("c-stale-detachment", {
          status: "completed",
          settledAt: null,
          detachedFromParentSettledAt: parentSettledAt,
        }),
        newerParentSettledAt,
      ),
    ).toBe(false);

    expect(
      isCouncilDetachedFromSettledParent(
        makeCouncil("c-settled", {
          status: "completed",
          settledAt: parentSettledAt,
          detachedFromParentSettledAt: parentSettledAt,
        }),
        parentSettledAt,
      ),
    ).toBe(false);

    expect(
      isCouncilDetachedFromSettledParent(
        makeCouncil("c-no-parent-ts", {
          status: "completed",
          settledAt: null,
          detachedFromParentSettledAt: parentSettledAt,
        }),
        null,
      ),
    ).toBe(true);
  });
});

describe("groupSidebarItemsWithCouncils", () => {
  it("groups detached/legacy council member threads into a standalone item ordered by seat order", () => {
    const council = makeCouncil("c1");
    const lookup = new Map<string, ThreadCouncilMembership>();
    for (const member of council.members) {
      lookup.set(councilThreadKey(env, member.threadId), {
        environmentId: env,
        council,
        member,
      });
    }

    const items = [
      { kind: "marker" as const, marker: "pinned-header" },
      { kind: "thread" as const, key: `${env}:solo-1`, section: "active" as const },
      // Deliberately out of seat order and split across active/working sections
      { kind: "thread" as const, key: `${env}:c1-neon`, section: "active" as const },
      { kind: "thread" as const, key: `${env}:solo-2`, section: "active" as const },
      { kind: "marker" as const, marker: "working-header" },
      { kind: "thread" as const, key: `${env}:c1-fable`, section: "working" as const },
      { kind: "thread" as const, key: `${env}:c1-astra`, section: "working" as const },
    ];

    const grouped = groupSidebarItemsWithCouncils(items, lookup);

    expect(grouped.map((entry) => entry.kind)).toEqual([
      "marker",
      "thread",
      "council",
      "thread",
      "marker",
    ]);

    const councilGroup = grouped[2];
    expect(councilGroup?.kind).toBe("council");
    if (councilGroup?.kind === "council") {
      expect(councilGroup.council.id).toBe("c1");
      expect(councilGroup.section).toBe("active");
      expect(councilGroup.memberEntries.map((m) => m.member.seatId)).toEqual([
        "fable",
        "astra",
        "neon",
      ]);
      expect(councilGroup.memberEntries.map((m) => m.section)).toEqual([
        "working",
        "working",
        "active",
      ]);
    }
  });

  it("anchors one or multiple councils beneath their visible parent thread in newest-updated order", () => {
    const parentId = ThreadId.make("parent-1");
    const older = makeCouncil("c-old", {
      parentThreadId: parentId,
      title: "Older council",
      updatedAt: "2026-12-13T08:10:00.000Z",
    });
    const newer = makeCouncil("c-new", {
      parentThreadId: parentId,
      title: "Newer council",
      updatedAt: "2026-12-13T08:20:00.000Z",
    });

    const lookup = new Map<string, ThreadCouncilMembership>();
    for (const council of [older, newer]) {
      for (const member of council.members) {
        lookup.set(councilThreadKey(env, member.threadId), {
          environmentId: env,
          council,
          member,
        });
      }
    }

    const items = [
      { kind: "thread" as const, key: `${env}:c-old-neon`, section: "active" as const },
      { kind: "thread" as const, key: `${env}:parent-1`, section: "active" as const },
      { kind: "thread" as const, key: `${env}:solo-1`, section: "active" as const },
      { kind: "thread" as const, key: `${env}:c-new-fable`, section: "working" as const },
      { kind: "thread" as const, key: `${env}:c-old-fable`, section: "working" as const },
    ];

    const grouped = groupSidebarItemsWithCouncils(items, lookup);
    expect(grouped.map((entry) => entry.kind)).toEqual(["thread", "thread"]);
    const parentEntry = grouped[0];
    expect(parentEntry?.kind).toBe("thread");
    if (parentEntry?.kind === "thread") {
      expect(parentEntry.key).toBe(`${env}:parent-1`);
      expect(parentEntry.attachedCouncils?.map((c) => c.council.id)).toEqual(["c-new", "c-old"]);
      expect(parentEntry.attachedCouncils?.[1]?.memberEntries.map((m) => m.member.seatId)).toEqual([
        "fable",
        "neon",
      ]);
    }
  });

  it("falls back to a standalone council group when parentThreadId is hidden or absent from the list", () => {
    const council = makeCouncil("c-orphan", {
      parentThreadId: ThreadId.make("hidden-parent"),
    });
    const lookup = new Map<string, ThreadCouncilMembership>();
    for (const member of council.members) {
      lookup.set(councilThreadKey(env, member.threadId), {
        environmentId: env,
        council,
        member,
      });
    }

    const items = [
      { kind: "thread" as const, key: `${env}:c-orphan-fable`, section: "active" as const },
      { kind: "thread" as const, key: `${env}:c-orphan-astra`, section: "active" as const },
    ];

    const grouped = groupSidebarItemsWithCouncils(items, lookup);
    expect(grouped).toHaveLength(1);
    expect(grouped[0]?.kind).toBe("council");
  });

  it("passes items straight through when there are no councils", () => {
    const items = [
      { kind: "thread" as const, key: `${env}:solo-1`, section: "active" as const },
      { kind: "marker" as const, marker: "working-header" },
    ];
    const grouped = groupSidebarItemsWithCouncils(items, new Map());
    expect(grouped).toHaveLength(2);
    expect(grouped[0]).toEqual(items[0]);
    expect(grouped[1]).toEqual({ kind: "marker", item: items[1] });
  });

  it("detaches a settled council into Settled when its parent thread is still active", () => {
    const parentId = ThreadId.make("parent-active");
    const settledCouncil = makeCouncil("c-settled", {
      parentThreadId: parentId,
      status: "stopped",
      settledAt: "2026-12-13T08:30:00.000Z",
    });
    const lookup = new Map<string, ThreadCouncilMembership>();
    for (const member of settledCouncil.members) {
      lookup.set(councilThreadKey(env, member.threadId), {
        environmentId: env,
        council: settledCouncil,
        member,
      });
    }

    const items = [
      { kind: "thread" as const, key: `${env}:parent-active`, section: "active" as const },
      { kind: "marker" as const, marker: "settled-header" },
      { kind: "thread" as const, key: `${env}:c-settled-fable`, section: "settled" as const },
      { kind: "thread" as const, key: `${env}:c-settled-astra`, section: "settled" as const },
      { kind: "thread" as const, key: `${env}:c-settled-neon`, section: "settled" as const },
    ];

    const grouped = groupSidebarItemsWithCouncils(items, lookup);
    expect(grouped.map((entry) => entry.kind)).toEqual(["thread", "marker", "council"]);
    const parentEntry = grouped[0];
    if (parentEntry?.kind === "thread") {
      expect(parentEntry.attachedCouncils).toBeUndefined();
    }
    const councilEntry = grouped[2];
    if (councilEntry?.kind === "council") {
      expect(councilEntry.council.id).toBe("c-settled");
      expect(councilEntry.section).toBe("settled");
      expect(councilEntry.memberEntries).toHaveLength(3);
    }
  });

  it("keeps a settled council nested beneath its parent when the parent is also settled", () => {
    const parentId = ThreadId.make("parent-settled");
    const settledCouncil = makeCouncil("c-settled-both", {
      parentThreadId: parentId,
      status: "stopped",
      settledAt: "2026-12-13T08:30:00.000Z",
    });
    const lookup = new Map<string, ThreadCouncilMembership>();
    for (const member of settledCouncil.members) {
      lookup.set(councilThreadKey(env, member.threadId), {
        environmentId: env,
        council: settledCouncil,
        member,
      });
    }

    const items = [
      { kind: "marker" as const, marker: "settled-header" },
      { kind: "thread" as const, key: `${env}:parent-settled`, section: "settled" as const },
      { kind: "thread" as const, key: `${env}:c-settled-both-fable`, section: "settled" as const },
      { kind: "thread" as const, key: `${env}:c-settled-both-astra`, section: "settled" as const },
    ];

    const grouped = groupSidebarItemsWithCouncils(items, lookup);
    expect(grouped.map((entry) => entry.kind)).toEqual(["marker", "thread"]);
    const parentEntry = grouped[1];
    if (parentEntry?.kind === "thread") {
      expect(parentEntry.attachedCouncils?.map((c) => c.council.id)).toEqual(["c-settled-both"]);
    }
  });

  it("keeps an unsettled council nested beneath its settled parent when its members follow the parent into Settled", () => {
    const parentId = ThreadId.make("parent-optimistic-settled");
    const council = makeCouncil("c-unsettled-follow", {
      parentThreadId: parentId,
      status: "completed",
      settledAt: null,
    });
    const lookup = new Map<string, ThreadCouncilMembership>();
    for (const member of council.members) {
      lookup.set(councilThreadKey(env, member.threadId), {
        environmentId: env,
        council,
        member,
      });
    }

    const items = [
      { kind: "marker" as const, marker: "settled-header" },
      {
        kind: "thread" as const,
        key: `${env}:parent-optimistic-settled`,
        section: "settled" as const,
      },
      {
        kind: "thread" as const,
        key: `${env}:c-unsettled-follow-fable`,
        section: "settled" as const,
      },
      {
        kind: "thread" as const,
        key: `${env}:c-unsettled-follow-astra`,
        section: "settled" as const,
      },
    ];

    const grouped = groupSidebarItemsWithCouncils(items, lookup);
    expect(grouped.map((entry) => entry.kind)).toEqual(["marker", "thread"]);
    const parentEntry = grouped[1];
    if (parentEntry?.kind === "thread") {
      expect(parentEntry.attachedCouncils?.map((c) => c.council.id)).toEqual([
        "c-unsettled-follow",
      ]);
    }
  });

  it("keeps an explicitly detached unsettled council standalone in Active when its parent is in Settled", () => {
    const parentId = ThreadId.make("parent-settled-detached");
    const council = makeCouncil("c-explicit-detached", {
      parentThreadId: parentId,
      status: "completed",
      settledAt: null,
      detachedFromParentSettledAt: "2026-12-13T08:30:00.000Z",
    });
    const lookup = new Map<string, ThreadCouncilMembership>();
    for (const member of council.members) {
      lookup.set(councilThreadKey(env, member.threadId), {
        environmentId: env,
        council,
        member,
      });
    }

    const items = [
      {
        kind: "thread" as const,
        key: `${env}:c-explicit-detached-fable`,
        section: "active" as const,
      },
      {
        kind: "thread" as const,
        key: `${env}:c-explicit-detached-astra`,
        section: "active" as const,
      },
      { kind: "marker" as const, marker: "settled-header" },
      {
        kind: "thread" as const,
        key: `${env}:parent-settled-detached`,
        section: "settled" as const,
      },
    ];

    const grouped = groupSidebarItemsWithCouncils(items, lookup);
    expect(grouped.map((entry) => entry.kind)).toEqual(["council", "marker", "thread"]);
    const councilEntry = grouped[0];
    if (councilEntry?.kind === "council") {
      expect(councilEntry.council.id).toBe("c-explicit-detached");
      expect(councilEntry.section).toBe("active");
    }
    const parentEntry = grouped[2];
    if (parentEntry?.kind === "thread") {
      expect(parentEntry.attachedCouncils).toBeUndefined();
    }
  });
});

describe("working council helpers", () => {
  it("moves idle parent thread and all member threads into Working when a council is active", () => {
    const parentId = ThreadId.make("parent-1");
    const council = makeCouncil("c-work", { parentThreadId: parentId, status: "running" });
    const siblingCompleted = makeCouncil("c-done", {
      parentThreadId: parentId,
      status: "completed",
    });
    const threads = [
      { environmentId: env, id: parentId, working: false },
      ...council.members.map((m) => ({ environmentId: env, id: m.threadId, working: false })),
      ...siblingCompleted.members.map((m) => ({
        environmentId: env,
        id: m.threadId,
        working: false,
      })),
      { environmentId: env, id: ThreadId.make("other"), working: false },
    ];

    const workingKeys = resolveWorkingCouncilThreadKeys(
      [
        { environmentId: env, council },
        { environmentId: env, council: siblingCompleted },
      ],
      threads,
      (thread) => thread.working,
    );

    expect(workingKeys.has(councilThreadKey(env, parentId))).toBe(true);
    for (const member of council.members) {
      expect(workingKeys.has(councilThreadKey(env, member.threadId))).toBe(true);
    }
    // Sibling completed council stays attached to the same working parent
    for (const member of siblingCompleted.members) {
      expect(workingKeys.has(councilThreadKey(env, member.threadId))).toBe(true);
    }
    expect(workingKeys.has(councilThreadKey(env, ThreadId.make("other")))).toBe(false);
  });

  it("moves idle parent and members into Working when a completed council still has a working member", () => {
    const parentId = ThreadId.make("parent-2");
    const council = makeCouncil("c-stopped", { parentThreadId: parentId, status: "stopped" });
    const threads = [
      { environmentId: env, id: parentId, working: false },
      ...council.members.map((m, idx) => ({
        environmentId: env,
        id: m.threadId,
        working: idx === 0,
      })),
    ];

    const workingKeys = resolveWorkingCouncilThreadKeys(
      [{ environmentId: env, council }],
      threads,
      (thread) => thread.working,
    );

    expect(workingKeys.has(councilThreadKey(env, parentId))).toBe(true);
    for (const member of council.members) {
      expect(workingKeys.has(councilThreadKey(env, member.threadId))).toBe(true);
    }
  });

  it("leaves completed idle council and idle parent out of Working", () => {
    const parentId = ThreadId.make("parent-3");
    const council = makeCouncil("c-idle", { parentThreadId: parentId, status: "completed" });
    const threads = [
      { environmentId: env, id: parentId, working: false },
      ...council.members.map((m) => ({ environmentId: env, id: m.threadId, working: false })),
    ];

    const workingKeys = resolveWorkingCouncilThreadKeys(
      [{ environmentId: env, council }],
      threads,
      (thread) => thread.working,
    );

    expect(workingKeys.size).toBe(0);
  });

  it("keeps parent and council members visible together when Working shelf is collapsed and viewing parent or member", () => {
    const parentId = ThreadId.make("parent-4");
    const council = makeCouncil("c-collapsed", { parentThreadId: parentId, status: "running" });
    const otherId = ThreadId.make("other-working");
    const workingThreads = [
      { environmentId: env, id: parentId },
      ...council.members.map((m) => ({ environmentId: env, id: m.threadId })),
      { environmentId: env, id: otherId },
    ];

    const viaParent = selectCollapsedWorkingThreadsWithCouncils(
      workingThreads,
      councilThreadKey(env, parentId),
      [{ environmentId: env, council }],
    );
    expect(viaParent.map((t) => t.id)).toEqual([
      parentId,
      ...council.members.map((m) => m.threadId),
    ]);

    const viaMember = selectCollapsedWorkingThreadsWithCouncils(
      workingThreads,
      councilThreadKey(env, council.members[1]!.threadId),
      [{ environmentId: env, council }],
    );
    expect(viaMember.map((t) => t.id)).toEqual([
      parentId,
      ...council.members.map((m) => m.threadId),
    ]);
  });

  it("counts a parent chat with attached council seats as 1 working chat", () => {
    const parentId = ThreadId.make("parent-5");
    const council = makeCouncil("c-count", { parentThreadId: parentId, status: "running" });
    const standalone = makeCouncil("c-solo", { parentThreadId: null, status: "running" });
    const lookup = new Map<string, ThreadCouncilMembership>();
    for (const c of [council, standalone]) {
      for (const member of c.members) {
        lookup.set(councilThreadKey(env, member.threadId), {
          environmentId: env,
          council: c,
          member,
        });
      }
    }

    const workingThreads = [
      { environmentId: env, id: parentId },
      ...council.members.map((m) => ({ environmentId: env, id: m.threadId })),
      ...standalone.members.map((m) => ({ environmentId: env, id: m.threadId })),
      { environmentId: env, id: ThreadId.make("plain-working") },
    ];

    // 1 parent (+ 3 attached seats) + 1 standalone council (3 seats) + 1 plain thread = 3
    expect(countSidebarCouncilGroupedThreads(workingThreads, lookup)).toBe(3);
  });

  it("excludes settled and archived councils from Working even when the parent thread is working", () => {
    const parentId = ThreadId.make("parent-working");
    const settledCouncil = makeCouncil("c-settled-excl", {
      parentThreadId: parentId,
      status: "stopped",
      settledAt: "2026-12-13T08:30:00.000Z",
    });
    const archivedCouncil = makeCouncil("c-archived-excl", {
      parentThreadId: parentId,
      status: "stopped",
      archivedAt: "2026-12-13T08:35:00.000Z",
    });
    const threads = [
      { environmentId: env, id: parentId, working: true },
      ...settledCouncil.members.map((m) => ({
        environmentId: env,
        id: m.threadId,
        working: false,
      })),
      ...archivedCouncil.members.map((m) => ({
        environmentId: env,
        id: m.threadId,
        working: false,
      })),
    ];

    const workingKeys = resolveWorkingCouncilThreadKeys(
      [
        { environmentId: env, council: settledCouncil },
        { environmentId: env, council: archivedCouncil },
      ],
      threads,
      (thread) => thread.working,
    );

    expect(workingKeys.size).toBe(0);
  });
});
