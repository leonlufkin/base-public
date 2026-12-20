// @vitest-environment jsdom

import {
  CouncilId,
  EnvironmentId,
  ProjectId,
  ProviderInstanceId,
  ThreadId,
  type CouncilSession,
} from "@t3tools/contracts";
import { Cause } from "effect";
import { act, createRef, useEffect } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

const testState = vi.hoisted(() => ({
  mountsByThreadId: new Map<string, number>(),
  unmountsByThreadId: new Map<string, number>(),
  insertedByThreadId: new Map<string, string[]>(),
  visibleByThreadId: new Map<string, boolean>(),
  consolidate: vi.fn(),
  toastAdd: vi.fn(),
}));

vi.mock("~/state/councils", () => ({
  useCouncilActions: () => ({
    broadcast: vi.fn(),
    syncNow: vi.fn(),
    finalize: vi.fn(),
    consolidate: testState.consolidate,
    stop: vi.fn(),
    settle: vi.fn(),
    unsettle: vi.fn(),
    archive: vi.fn(),
    unarchive: vi.fn(),
  }),
}));

vi.mock("../ui/toast", () => ({
  toastManager: {
    add: testState.toastAdd,
  },
}));

vi.mock("./CouncilMemberDot", () => ({
  CouncilMemberDot: () => <span data-testid="member-dot" />,
}));

vi.mock("./CouncilMemberThreadPane", () => ({
  CouncilMemberThreadPane: (props: {
    member: { threadId: ThreadId; label: string };
    visible?: boolean;
    onRegisterComposer?: (
      threadId: ThreadId,
      handle: { insertTextAtEnd: (text: string) => boolean } | null,
    ) => void;
  }) => {
    const { threadId, label } = props.member;
    const { onRegisterComposer, visible = true } = props;
    testState.visibleByThreadId.set(threadId, visible);
    useEffect(() => {
      testState.mountsByThreadId.set(threadId, (testState.mountsByThreadId.get(threadId) ?? 0) + 1);
      onRegisterComposer?.(threadId, {
        insertTextAtEnd: (text: string) => {
          const list = testState.insertedByThreadId.get(threadId) ?? [];
          list.push(text);
          testState.insertedByThreadId.set(threadId, list);
          return true;
        },
      });
      return () => {
        testState.unmountsByThreadId.set(
          threadId,
          (testState.unmountsByThreadId.get(threadId) ?? 0) + 1,
        );
        onRegisterComposer?.(threadId, null);
      };
    }, [onRegisterComposer, threadId]);

    return (
      <div data-council-member-thread-id={threadId} data-testid={`pane-${threadId}`}>
        {label}
      </div>
    );
  },
}));

import { CouncilSidePanel, type CouncilSidePanelComposerHandle } from "./CouncilSidePanel";

const ENV_ID = EnvironmentId.make("env-1");
const SEAT_1_THREAD = ThreadId.make("seat-thread-1");
const SEAT_2_THREAD = ThreadId.make("seat-thread-2");
const SEAT_3_THREAD = ThreadId.make("seat-thread-3");

function makeCouncil(): CouncilSession {
  const now = new Date().toISOString();
  const endsAt = new Date(Date.now() + 30 * 60_000).toISOString();
  return {
    id: CouncilId.make("council-1"),
    title: "RG Council",
    projectId: ProjectId.make("proj-1"),
    parentThreadId: ThreadId.make("parent-1"),
    prompt: "Analyze RG fixed points",
    status: "running",
    durationMinutes: 30,
    syncIntervalMinutes: 5,
    syncMode: "interval",
    autoConsolidate: false,
    startedAt: now,
    endsAt,
    completedAt: null,
    settledAt: null,
    archivedAt: null,
    consolidationTriggeredAt: null,
    consolidationError: null,
    lastSyncAt: null,
    nextSyncAt: null,
    syncCount: 0,
    members: [
      {
        seatId: "seat-1",
        threadId: SEAT_1_THREAD,
        label: "Neon",
        providerInstanceId: ProviderInstanceId.make("p-1"),
        model: "neon",
        status: "running",
        joinedAt: now,
        lastSyncAt: null,
        error: null,
      },
      {
        seatId: "seat-2",
        threadId: SEAT_2_THREAD,
        label: "Astra",
        providerInstanceId: ProviderInstanceId.make("p-2"),
        model: "astra",
        status: "running",
        joinedAt: now,
        lastSyncAt: null,
        error: null,
      },
      {
        seatId: "seat-3",
        threadId: SEAT_3_THREAD,
        label: "Opus",
        providerInstanceId: ProviderInstanceId.make("p-3"),
        model: "opus",
        status: "running",
        joinedAt: now,
        lastSyncAt: null,
        error: null,
      },
    ],
    createdAt: now,
    updatedAt: now,
  } as unknown as CouncilSession;
}

describe("CouncilSidePanel retention and visibility", () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    testState.mountsByThreadId.clear();
    testState.unmountsByThreadId.clear();
    testState.insertedByThreadId.clear();
    testState.visibleByThreadId.clear();
    testState.consolidate.mockReset();
    testState.toastAdd.mockReset();
    container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);
  });

  afterEach(async () => {
    await act(() => root.unmount());
    container.remove();
    vi.unstubAllGlobals();
  });

  it("keeps visited seat panes mounted across seat switches in tabs layout and marks inactive seats inert", async () => {
    const council = makeCouncil();

    await act(async () => {
      root.render(
        <CouncilSidePanel
          environmentId={ENV_ID}
          council={council}
          cwd="/repo"
          activeMemberThreadId={SEAT_1_THREAD}
          layout="tabs"
          onSelectMemberThreadId={() => {}}
          onChangeLayout={() => {}}
          onOpenFullThread={() => {}}
        />,
      );
    });

    // Only the initially active seat mounts at first.
    expect(testState.mountsByThreadId.get(SEAT_1_THREAD)).toBe(1);
    expect(testState.mountsByThreadId.get(SEAT_2_THREAD)).toBeUndefined();

    // Switch to seat 2: seat 1 stays mounted (inert + hidden), seat 2 mounts.
    await act(async () => {
      root.render(
        <CouncilSidePanel
          environmentId={ENV_ID}
          council={council}
          cwd="/repo"
          activeMemberThreadId={SEAT_2_THREAD}
          layout="tabs"
          onSelectMemberThreadId={() => {}}
          onChangeLayout={() => {}}
          onOpenFullThread={() => {}}
        />,
      );
    });

    expect(testState.mountsByThreadId.get(SEAT_1_THREAD)).toBe(1);
    expect(testState.unmountsByThreadId.get(SEAT_1_THREAD)).toBeUndefined();
    expect(testState.mountsByThreadId.get(SEAT_2_THREAD)).toBe(1);

    const panes = container.querySelectorAll<HTMLElement>("[data-council-seat-pane-active]");
    expect(panes).toHaveLength(2);
    expect(panes[0]?.getAttribute("data-council-seat-pane-active")).toBe("false");
    expect(panes[0]?.getAttribute("aria-hidden")).toBe("true");
    expect(panes[0]?.hasAttribute("inert")).toBe(true);
    expect(panes[0]?.className).toContain("[content-visibility:hidden]");
    expect(testState.visibleByThreadId.get(SEAT_1_THREAD)).toBe(false);
    expect(panes[1]?.getAttribute("data-council-seat-pane-active")).toBe("true");
    expect(panes[1]?.hasAttribute("inert")).toBe(false);
    expect(panes[1]?.className).not.toContain("[content-visibility:hidden]");
    expect(testState.visibleByThreadId.get(SEAT_2_THREAD)).toBe(true);

    // Switch back to seat 1: zero remounts for either seat.
    await act(async () => {
      root.render(
        <CouncilSidePanel
          environmentId={ENV_ID}
          council={council}
          cwd="/repo"
          activeMemberThreadId={SEAT_1_THREAD}
          layout="tabs"
          onSelectMemberThreadId={() => {}}
          onChangeLayout={() => {}}
          onOpenFullThread={() => {}}
        />,
      );
    });

    expect(testState.mountsByThreadId.get(SEAT_1_THREAD)).toBe(1);
    expect(testState.mountsByThreadId.get(SEAT_2_THREAD)).toBe(1);
    expect(testState.unmountsByThreadId.get(SEAT_1_THREAD)).toBeUndefined();
    expect(testState.unmountsByThreadId.get(SEAT_2_THREAD)).toBeUndefined();
  });

  it("detaches composerHandleRef while hidden and re-attaches on reveal without remounting panes", async () => {
    const council = makeCouncil();
    const composerHandleRef = createRef<CouncilSidePanelComposerHandle | null>();

    await act(async () => {
      root.render(
        <CouncilSidePanel
          environmentId={ENV_ID}
          council={council}
          cwd="/repo"
          activeMemberThreadId={SEAT_1_THREAD}
          layout="tabs"
          visible={true}
          composerHandleRef={composerHandleRef}
          onSelectMemberThreadId={() => {}}
          onChangeLayout={() => {}}
          onOpenFullThread={() => {}}
        />,
      );
    });

    expect(composerHandleRef.current).not.toBeNull();
    expect(composerHandleRef.current?.insertTextAtEnd("hello")).toBe(true);
    expect(testState.insertedByThreadId.get(SEAT_1_THREAD)).toEqual(["hello"]);

    // Hide the council surface (panel hidden or user switched to a PDF tab).
    await act(async () => {
      root.render(
        <CouncilSidePanel
          environmentId={ENV_ID}
          council={council}
          cwd="/repo"
          activeMemberThreadId={SEAT_1_THREAD}
          layout="tabs"
          visible={false}
          composerHandleRef={composerHandleRef}
          onSelectMemberThreadId={() => {}}
          onChangeLayout={() => {}}
          onOpenFullThread={() => {}}
        />,
      );
    });

    expect(composerHandleRef.current).toBeNull();
    expect(testState.unmountsByThreadId.get(SEAT_1_THREAD)).toBeUndefined();
    expect(testState.visibleByThreadId.get(SEAT_1_THREAD)).toBe(false);

    // Reveal again: composer handle re-attaches without remounting seat pane.
    await act(async () => {
      root.render(
        <CouncilSidePanel
          environmentId={ENV_ID}
          council={council}
          cwd="/repo"
          activeMemberThreadId={SEAT_1_THREAD}
          layout="tabs"
          visible={true}
          composerHandleRef={composerHandleRef}
          onSelectMemberThreadId={() => {}}
          onChangeLayout={() => {}}
          onOpenFullThread={() => {}}
        />,
      );
    });

    expect(composerHandleRef.current).not.toBeNull();
    expect(testState.mountsByThreadId.get(SEAT_1_THREAD)).toBe(1);
  });

  it("does not emit a success toast when consolidating, but still shows error toasts on failure", async () => {
    const council = makeCouncil();
    testState.consolidate
      .mockResolvedValueOnce({ _tag: "Success", value: undefined })
      .mockResolvedValueOnce({
        _tag: "Failure",
        cause: Cause.fail(new Error("Consolidation RPC failed")),
      });

    await act(async () => {
      root.render(
        <CouncilSidePanel
          environmentId={ENV_ID}
          council={council}
          cwd="/repo"
          activeMemberThreadId={SEAT_1_THREAD}
          layout="tabs"
          onSelectMemberThreadId={() => {}}
          onChangeLayout={() => {}}
          onOpenFullThread={() => {}}
        />,
      );
    });

    const consolidateButton = Array.from(container.querySelectorAll("button")).find((button) =>
      button.textContent?.includes("Consolidate"),
    );
    expect(consolidateButton).toBeDefined();

    await act(async () => {
      consolidateButton?.click();
    });

    expect(testState.consolidate).toHaveBeenCalledTimes(1);
    expect(testState.toastAdd).not.toHaveBeenCalled();

    await act(async () => {
      consolidateButton?.click();
    });

    expect(testState.consolidate).toHaveBeenCalledTimes(2);
    expect(testState.toastAdd).toHaveBeenCalledWith({
      type: "error",
      title: "Council action failed",
      description: "Consolidation RPC failed",
    });
  });
});
