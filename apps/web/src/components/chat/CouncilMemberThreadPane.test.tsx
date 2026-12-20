// @vitest-environment jsdom

import {
  EnvironmentId,
  MessageId,
  ProjectId,
  ProviderInstanceId,
  RunId,
  ThreadId,
  TurnItemId,
  type CouncilMember,
  type OrchestrationV2ProjectedTurnItem,
  type OrchestrationV2ThreadProjection,
  type OrchestrationV2TurnItem,
} from "@t3tools/contracts";
import type { ThreadActivityState, ThreadHistoryMeta } from "@t3tools/client-runtime/state/threads";
import * as DateTime from "effect/DateTime";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

const testState = vi.hoisted(() => ({
  projection: null as OrchestrationV2ThreadProjection | null,
  visibleTurnItems: [] as ReadonlyArray<OrchestrationV2ProjectedTurnItem>,
  status: "ready" as "empty" | "synchronizing" | "ready" | "deleted",
  canOperate: true,
  capturedTimelineProps: null as Record<string, unknown> | null,
  startTurnCalls: [] as Array<unknown>,
  interruptTurnCalls: [] as Array<unknown>,
}));

vi.mock("~/state/entities", () => ({
  useThreadShell: () => null,
  useThreadProjection: () =>
    testState.projection === null ? null : { projection: testState.projection },
  useThreadStatus: () => testState.status,
  useThreadVisibleTurnItems: () => testState.visibleTurnItems,
  useThreadActivity: (): ThreadActivityState => ({
    mode: "legacy",
    snapshotSequence: null,
    generation: 0,
    groups: new Map(),
    unscopedLiveAnchors: new Map(),
    loadingRequestKeys: new Set(),
    errorsByRequestKey: new Map(),
  }),
  useThreadHistory: (): ThreadHistoryMeta => ({
    hasMoreHistory: false,
    loading: false,
    error: null,
    historyCursor: null,
    expanded: false,
    latestLocalTurnOrdinal: 0,
  }),
  useServerConfigs: () => new Map(),
}));

vi.mock("~/state/session", () => ({
  useEnvironmentScope: () => testState.canOperate,
  readEnvironmentScope: () => testState.canOperate,
}));

vi.mock("~/hooks/useSettings", () => ({
  useEnvironmentSettings: () => ({ timestampFormat: "locale" }),
}));

vi.mock("~/hooks/useTheme", () => ({
  useTheme: () => ({ resolvedTheme: "dark" as const }),
}));

vi.mock("~/hooks/useTurnDiffSummaries", () => ({
  useTurnDiffSummaries: () => ({ turnDiffSummaries: [] }),
}));

vi.mock("~/state/threads", () => ({
  reviveDeletedThreadDetail: vi.fn(),
  threadEnvironment: {
    startTurn: "startTurn",
    interruptTurn: "interruptTurn",
    respondToApproval: "respondToApproval",
    loadEarlierHistory: "loadEarlierHistory",
    loadActivityPage: "loadActivityPage",
  },
}));

vi.mock("~/state/use-orchestration-command", () => ({
  useOrchestrationCommand: (command: string) => async (payload: unknown) => {
    if (command === "startTurn") {
      testState.startTurnCalls.push(payload);
    } else if (command === "interruptTurn") {
      testState.interruptTurnCalls.push(payload);
    }
    return { _tag: "Success", value: undefined };
  },
}));

vi.mock("~/state/use-atom-command", () => ({
  useAtomCommand: () => async () => ({ _tag: "Success", value: undefined }),
}));

vi.mock("./MessagesTimeline", () => ({
  MessagesTimeline: (props: Record<string, unknown>) => {
    testState.capturedTimelineProps = props;
    const entries = props.timelineEntries as ReadonlyArray<{
      kind: string;
      id: string;
      message?: { text: string };
      entry?: { label: string };
    }>;
    return (
      <div
        data-testid="mock-messages-timeline"
        data-is-working={String(props.isWorking)}
        data-activity-status={String(props.activityStatus ?? "")}
        data-entry-count={String(entries.length)}
      >
        {entries.map((entry) => (
          <div key={entry.id} data-entry-kind={entry.kind}>
            {entry.kind === "message"
              ? entry.message?.text
              : entry.kind === "work"
                ? entry.entry?.label
                : entry.kind}
          </div>
        ))}
      </div>
    );
  },
}));

import {
  CouncilMemberThreadPane,
  type CouncilMemberComposerHandle,
} from "./CouncilMemberThreadPane";

const ENV_ID = EnvironmentId.make("env-1");
const THREAD_ID = ThreadId.make("thread-seat-1");
const RUN_ID = RunId.make("run-seat-1");
const PROJECT_ID = ProjectId.make("project-1");

const MEMBER: CouncilMember = {
  seatId: "seat-1",
  label: "Neon XHigh",
  threadId: THREAD_ID,
  modelSelection: {
    instanceId: ProviderInstanceId.make("antigravity"),
    model: "gemini-4-neon",
  },
  status: "active",
  error: null,
};

function makeTurnItemBase(id: string, ordinal: number) {
  const at = DateTime.makeUnsafe(Date.UTC(2026, 11, 18, 12, 0, ordinal));
  return {
    id: TurnItemId.make(id),
    threadId: THREAD_ID,
    runId: RUN_ID,
    nodeId: null,
    providerThreadId: null,
    providerTurnId: null,
    nativeItemRef: null,
    parentItemId: null,
    ordinal,
    status: "completed" as const,
    title: null,
    startedAt: at,
    completedAt: at,
    updatedAt: at,
  };
}

function makeProjection(options?: {
  runStatus?: "running" | "completed";
  items?: ReadonlyArray<OrchestrationV2TurnItem>;
}): OrchestrationV2ThreadProjection {
  const at = DateTime.makeUnsafe(Date.UTC(2026, 11, 18, 12, 0, 0));
  const items = options?.items ?? [];
  const runStatus = options?.runStatus ?? "running";
  return {
    thread: {
      id: THREAD_ID,
      projectId: PROJECT_ID,
      title: "Council Seat",
      source: "user",
      creationSource: "web",
      lineage: { parentThreadId: null, relationshipToParent: null },
      runtimeMode: "full-access",
      interactionMode: "default",
      providerInstanceId: "antigravity" as never,
      modelSelection: { provider: "antigravity", model: "gemini-4-neon" } as never,
      activeProviderThreadId: null,
      worktreePath: "/tmp/repo-worktree",
      branch: null,
      createdAt: at,
      updatedAt: at,
      deletedAt: null,
      settledAt: null,
      snoozedUntil: null,
      pullRequests: [],
    },
    runs: [
      {
        id: RUN_ID,
        threadId: THREAD_ID,
        status: runStatus,
        requestedAt: at,
        startedAt: at,
        workStartedAt: at,
        completedAt: runStatus === "completed" ? at : null,
        workCompletedAt: runStatus === "completed" ? at : null,
        activeAttemptId: null,
        queueHeld: false,
        error: null,
      },
    ],
    attempts: [],
    nodes: [],
    plans: [],
    subagents: [],
    providerThreads: [],
    providerTurns: [],
    providerSessions: [],
    turnItems: [...items],
    messages: [],
    checkpoints: [],
    runtimeRequests: [],
    updatedAt: at,
  } as unknown as OrchestrationV2ThreadProjection;
}

describe("CouncilMemberThreadPane", () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;
    if (typeof globalThis.ResizeObserver === "undefined") {
      globalThis.ResizeObserver = class {
        observe() {}
        unobserve() {}
        disconnect() {}
      };
    }
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    testState.projection = null;
    testState.visibleTurnItems = [];
    testState.status = "ready";
    testState.canOperate = true;
    testState.capturedTimelineProps = null;
    testState.startTurnCalls = [];
    testState.interruptTurnCalls = [];
  });

  afterEach(() => {
    act(() => {
      root.unmount();
    });
    container.remove();
  });

  it("renders council seat transcript through real MessagesTimeline with work logs, live status, and floating ComposerSurface", () => {
    const items: ReadonlyArray<OrchestrationV2TurnItem> = [
      {
        ...makeTurnItemBase("item-user", 1),
        type: "user_message",
        messageId: MessageId.make("msg-1"),
        text: "Investigate the failing invariant.",
        attachments: [],
        inputIntent: "turn_start",
        createdBy: "user",
        creationSource: "web",
      },
      {
        ...makeTurnItemBase("item-cmd", 2),
        type: "command_execution",
        status: "running",
        input: "pytest tests/invariant.py",
        output: "running...",
        exitCode: undefined,
      },
      {
        ...makeTurnItemBase("item-assistant", 3),
        type: "assistant_message",
        messageId: MessageId.make("msg-2"),
        text: "Checking the test suite now.",
        streaming: true,
      },
    ];
    testState.projection = makeProjection({ runStatus: "running", items });
    testState.visibleTurnItems = items.map((item, position) => ({
      position,
      visibility: "local",
      sourceThreadId: THREAD_ID,
      sourceItemId: item.id,
      item,
    }));

    act(() => {
      root.render(
        <CouncilMemberThreadPane
          environmentId={ENV_ID}
          member={MEMBER}
          cwd="/tmp/repo"
          onOpenFullThread={() => {}}
        />,
      );
    });

    expect(container.querySelector("[data-chat-canvas]")).not.toBeNull();
    expect(container.querySelector('[data-slot="composer-shell"]')).not.toBeNull();
    expect(container.querySelector('[data-chat-composer-overlay="true"]')).not.toBeNull();

    const timeline = container.querySelector('[data-testid="mock-messages-timeline"]');
    expect(timeline).not.toBeNull();
    expect(timeline?.getAttribute("data-is-working")).toBe("true");
    expect(timeline?.getAttribute("data-activity-status")).toBe("working");

    const entryKinds = Array.from(container.querySelectorAll("[data-entry-kind]")).map((el) =>
      el.getAttribute("data-entry-kind"),
    );
    expect(entryKinds).toContain("message");
    expect(entryKinds).toContain("work");
    expect(testState.capturedTimelineProps?.workspaceRoot).toBe("/tmp/repo-worktree");
    expect(testState.capturedTimelineProps?.markdownCwd).toBe("/tmp/repo-worktree");
  });

  it("shows stop button when running and interrupts the seat turn when clicked", async () => {
    testState.projection = makeProjection({ runStatus: "running" });

    act(() => {
      root.render(
        <CouncilMemberThreadPane
          environmentId={ENV_ID}
          member={MEMBER}
          cwd="/tmp/repo"
          onOpenFullThread={() => {}}
        />,
      );
    });

    const stopButton = container.querySelector<HTMLButtonElement>(
      'button[aria-label="Stop Neon (XHigh)"]',
    );
    expect(stopButton).not.toBeNull();
    expect(stopButton?.getAttribute("data-t3-part")).toBe("stop-button");
    const sendButton = container.querySelector<HTMLButtonElement>(
      'button[aria-label="Send message to Neon (XHigh)"]',
    );
    expect(sendButton).not.toBeNull();
    expect(sendButton?.getAttribute("data-t3-part")).toBe("send-button");

    await act(async () => {
      stopButton?.click();
    });

    expect(testState.interruptTurnCalls).toEqual([
      {
        environmentId: ENV_ID,
        input: { threadId: THREAD_ID },
      },
    ]);
  });

  it("renders ThreadErrorBanner when the member reports an error", () => {
    testState.projection = makeProjection({ runStatus: "completed" });

    act(() => {
      root.render(
        <CouncilMemberThreadPane
          environmentId={ENV_ID}
          member={{ ...MEMBER, status: "failed", error: "Seat timed out waiting on provider" }}
          cwd="/tmp/repo"
          onOpenFullThread={() => {}}
        />,
      );
    });

    const alert = container.querySelector('[role="alert"]');
    expect(alert?.textContent).toContain("Seat timed out waiting on provider");
  });

  it("omits the redundant per-pane seat header by default and renders it when showHeader is true", () => {
    testState.projection = makeProjection({ runStatus: "completed" });

    act(() => {
      root.render(
        <CouncilMemberThreadPane
          environmentId={ENV_ID}
          member={MEMBER}
          cwd="/tmp/repo"
          onOpenFullThread={() => {}}
        />,
      );
    });

    expect(container.querySelector('button[aria-label="Open Neon (XHigh) full chat"]')).toBeNull();
    const textarea = container.querySelector<HTMLTextAreaElement>(
      'textarea[data-chat-composer-textarea="true"]',
    );
    expect(textarea).not.toBeNull();
    expect(textarea?.className).toContain("focus-visible:outline-none!");

    act(() => {
      root.render(
        <CouncilMemberThreadPane
          environmentId={ENV_ID}
          member={MEMBER}
          cwd="/tmp/repo"
          showHeader
          onOpenFullThread={() => {}}
        />,
      );
    });

    expect(
      container.querySelector('button[aria-label="Open Neon (XHigh) full chat"]'),
    ).not.toBeNull();
  });

  it("registers a composer handle that appends typed text and focuses the seat textarea", () => {
    testState.projection = makeProjection({ runStatus: "completed" });
    let registeredHandle: CouncilMemberComposerHandle | null = null;

    act(() => {
      root.render(
        <CouncilMemberThreadPane
          environmentId={ENV_ID}
          member={MEMBER}
          cwd="/tmp/repo"
          onRegisterComposer={(_threadId, handle) => {
            registeredHandle = handle;
          }}
          onOpenFullThread={() => {}}
        />,
      );
    });

    expect(registeredHandle).not.toBeNull();
    let inserted = false;
    act(() => {
      inserted = registeredHandle?.insertTextAtEnd("h") ?? false;
    });
    expect(inserted).toBe(true);

    const textarea = container.querySelector<HTMLTextAreaElement>(
      'textarea[data-chat-composer-textarea="true"]',
    );
    expect(textarea?.value).toBe("h");
    expect(document.activeElement).toBe(textarea);
  });
});
