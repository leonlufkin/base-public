import { scopedThreadKey, scopeThreadRef } from "@t3tools/client-runtime/environment";
import { resolveProviderSkillsForCwd } from "@t3tools/client-runtime/providerSkills";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import {
  deriveLatestThreadRun,
  deriveProviderSubagentStatus,
  deriveRunlessWorkStartedAt,
  deriveThreadActivityRun,
  deriveThreadRuntime,
} from "@t3tools/client-runtime/state/thread-execution";
import { derivePendingThreadRequests } from "@t3tools/client-runtime/state/thread-requests";
import type { ThreadActivityPageRequest } from "@t3tools/client-runtime/state/threads";
import {
  AuthOrchestrationOperateScope,
  isOrchestrationV2WorkActive,
  latestProviderTurnForAttempt,
  type CouncilMember,
  type EnvironmentId,
  type ProviderApprovalDecision,
  type RuntimeRequestId,
  type ServerProvider,
  type ThreadId,
} from "@t3tools/contracts";
import { formatCouncilSeatLabel } from "@t3tools/shared/council";
import type { LegendListRef } from "@legendapp/list/react";
import { Debouncer } from "@tanstack/react-pacer";
import { ArrowUpRightIcon, ChevronDownIcon, Loader2Icon, SquareIcon } from "lucide-react";
import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";

import { useEnvironmentSettings } from "~/hooks/useSettings";
import { useTheme } from "~/hooks/useTheme";
import { useTurnDiffSummaries } from "~/hooks/useTurnDiffSummaries";
import { newMessageId } from "~/lib/utils";
import {
  deriveActiveWorkStartedAt,
  deriveCanInterruptRunningThread,
  derivePendingApprovals,
  derivePendingUserInputs,
  derivePhase,
  deriveTimelineEntriesFromVisibleTurnItemsWithState,
  hasUnsettledLatestRun,
  isLatestRunSettled,
  type TimelineEntriesProjection,
} from "~/session-logic";
import {
  useServerConfigs,
  useThreadActivity,
  useThreadHistory,
  useThreadProjection,
  useThreadShell,
  useThreadStatus,
  useThreadVisibleTurnItems,
} from "~/state/entities";
import { readEnvironmentScope, useEnvironmentScope } from "~/state/session";
import { reviveDeletedThreadDetail, threadEnvironment } from "~/state/threads";
import { useAtomCommand } from "~/state/use-atom-command";
import { useOrchestrationCommand } from "~/state/use-orchestration-command";
import { resolveThreadSyncPhase } from "~/threadSync";
import type { ChatFileAttachment } from "~/types";
import { Button } from "../ui/button";
import { toastManager } from "../ui/toast";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { ChatCanvas } from "./ChatCanvas";
import { ComposerSurface } from "./ComposerSurface";
import { CouncilMemberDot } from "./CouncilMemberDot";
import type { ExpandedImagePreview } from "./ExpandedImagePreview";
import { MessagesTimeline, type MessagesTimelineHistoryControls } from "./MessagesTimeline";
import {
  deriveMessagesTimelineActivityStatus,
  hasRequiredForegroundAgents,
  isCurrentProviderRetryActive,
  resolveTimelineIsAtEnd,
} from "./MessagesTimeline.logic";
import {
  dismissThreadErrorBannerForSession,
  getThreadErrorBannerKey,
  isThreadErrorBannerDismissedForSession,
  shouldShowThreadErrorBanner,
  ThreadErrorBanner,
} from "./ThreadErrorBanner";
import {
  deriveTimelineActivityGroups,
  mergeActivityRowsIntoVisibleItems,
} from "./timelineActivity";
import {
  CHAT_TIMELINE_ANCHOR_OFFSET,
  timelineContentOverflowsViewport,
} from "./timelineScrollAnchoring";
import { isTimelineScrollTarget } from "./timelineScrollTarget";

const EMPTY_PROVIDERS: ReadonlyArray<ServerProvider> = [];
const EMPTY_RUNS: ReadonlyArray<never> = [];
const NOOP = () => {};
const NOOP_ASYNC = async () => {};

interface CouncilMemberComposerProps {
  readonly memberThreadId: ThreadId;
  readonly memberLabel: string;
  readonly sending: boolean;
  readonly canOperateThread: boolean;
  readonly canInterrupt: boolean;
  readonly interrupting: boolean;
  readonly isWorking: boolean;
  readonly onSendMessage: (text: string) => Promise<boolean>;
  readonly onInterrupt: () => Promise<void>;
  readonly onRegisterComposer?: (
    threadId: ThreadId,
    handle: CouncilMemberComposerHandle | null,
  ) => void;
}

const CouncilMemberComposer = memo(function CouncilMemberComposer({
  memberThreadId,
  memberLabel,
  sending,
  canOperateThread,
  canInterrupt,
  interrupting,
  isWorking,
  onSendMessage,
  onInterrupt,
  onRegisterComposer,
}: CouncilMemberComposerProps) {
  const [draft, setDraft] = useState("");
  const draftRef = useRef("");
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);

  const insertTextAtEnd = useCallback((text: string): boolean => {
    const textarea = textareaRef.current;
    if (!textarea || textarea.disabled || text.length === 0) return false;
    const nextValue = `${draftRef.current}${text}`;
    draftRef.current = nextValue;
    // Sync DOM value + caret synchronously before focus so rapid subsequent
    // keystrokes in the same frame append after `text` instead of overwriting it.
    textarea.value = nextValue;
    textarea.focus({ preventScroll: true });
    textarea.setSelectionRange(nextValue.length, nextValue.length);
    setDraft(nextValue);
    return true;
  }, []);

  useEffect(() => {
    if (!onRegisterComposer) return;
    onRegisterComposer(memberThreadId, { insertTextAtEnd });
    return () => {
      onRegisterComposer(memberThreadId, null);
    };
  }, [insertTextAtEnd, memberThreadId, onRegisterComposer]);

  // Auto-grow the composer textarea cleanly as the user types multiline follow-ups.
  useLayoutEffect(() => {
    const textarea = textareaRef.current;
    if (!textarea) return;
    textarea.style.height = "auto";
    textarea.style.height = `${Math.min(textarea.scrollHeight, 120)}px`;
  }, [draft]);

  const handleSubmit = useCallback(async () => {
    const text = draftRef.current.trim();
    if (!text || sending || !canOperateThread) return;
    const sent = await onSendMessage(text);
    if (sent) {
      draftRef.current = "";
      setDraft("");
    }
  }, [canOperateThread, onSendMessage, sending]);

  return (
    <ComposerSurface.Shell>
      <ComposerSurface.Host>
        <ComposerSurface.Main>
          <form
            onSubmit={(event) => {
              event.preventDefault();
              void handleSubmit();
            }}
            className="flex items-end gap-2 px-3.5 py-2"
          >
            <textarea
              ref={textareaRef}
              data-chat-composer-textarea="true"
              rows={1}
              aria-label={`Message ${memberLabel}`}
              placeholder={`Message ${memberLabel}…`}
              value={draft}
              disabled={sending || !canOperateThread}
              onChange={(event) => {
                draftRef.current = event.target.value;
                setDraft(event.target.value);
              }}
              onKeyDown={(event) => {
                if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
                  event.preventDefault();
                  void handleSubmit();
                }
              }}
              className="min-h-8 max-h-30 min-w-0 flex-1 resize-none border-0 bg-transparent py-1.5 text-sm leading-5 text-foreground shadow-none outline-none! focus:outline-none! focus-visible:outline-none! placeholder:text-placeholder disabled:opacity-60"
            />
            <div className="flex shrink-0 items-center gap-1.5">
              {canInterrupt ? (
                <Tooltip>
                  <TooltipTrigger
                    render={
                      <button
                        type="button"
                        data-t3-part="stop-button"
                        disabled={interrupting}
                        aria-label={`Stop ${memberLabel}`}
                        onClick={() => void onInterrupt()}
                        className="flex size-8 cursor-pointer items-center justify-center rounded-full bg-destructive/90 text-white shadow-xs shadow-destructive/24 inset-shadow-control-highlight transition-[scale,background-color,box-shadow] duration-150 hover:bg-destructive active:scale-[0.97] disabled:pointer-events-none disabled:opacity-64"
                      >
                        {interrupting ? (
                          <Loader2Icon className="size-3.5 animate-spin" aria-hidden="true" />
                        ) : (
                          <SquareIcon className="size-3 fill-current" aria-hidden="true" />
                        )}
                      </button>
                    }
                  />
                  <TooltipPopup side="top">Stop {memberLabel}</TooltipPopup>
                </Tooltip>
              ) : null}
              <Tooltip>
                <TooltipTrigger
                  render={
                    <button
                      type="submit"
                      data-t3-part="send-button"
                      aria-label={`Send message to ${memberLabel}`}
                      disabled={sending || !canOperateThread || draft.trim().length === 0}
                      className="flex size-8 shrink-0 cursor-pointer items-center justify-center rounded-full bg-message-action text-message-action-foreground shadow-xs shadow-message-action/24 transition-[scale,background-color,box-shadow] duration-150 hover:bg-message-action-hover active:scale-[0.97] disabled:pointer-events-none disabled:opacity-64 disabled:shadow-none"
                    >
                      {sending ? (
                        <Loader2Icon className="size-3.5 animate-spin" aria-hidden="true" />
                      ) : (
                        <svg
                          width="16"
                          height="16"
                          viewBox="0 0 16 16"
                          fill="none"
                          aria-hidden="true"
                        >
                          <path
                            d="M8 3L8 13M8 3L4 7M8 3L12 7"
                            stroke="currentColor"
                            strokeWidth="2"
                            strokeLinecap="round"
                            strokeLinejoin="round"
                          />
                        </svg>
                      )}
                    </button>
                  }
                />
                <TooltipPopup side="top">
                  {isWorking ? `Send follow-up to ${memberLabel}` : `Send to ${memberLabel}`}
                </TooltipPopup>
              </Tooltip>
            </div>
          </form>
        </ComposerSurface.Main>
      </ComposerSurface.Host>
    </ComposerSurface.Shell>
  );
});

export interface CouncilMemberComposerHandle {
  readonly insertTextAtEnd: (text: string) => boolean;
}

export interface CouncilMemberThreadPaneProps {
  readonly environmentId: EnvironmentId;
  readonly member: CouncilMember;
  readonly cwd: string | null;
  readonly showHeader?: boolean;
  readonly visible?: boolean;
  readonly onRegisterComposer?: (
    threadId: ThreadId,
    handle: CouncilMemberComposerHandle | null,
  ) => void;
  readonly onOpenFullThread: (threadId: ThreadId) => void;
  readonly onImageExpand?: (preview: ExpandedImagePreview) => void;
  readonly onFileOpen?: (attachment: ChatFileAttachment) => void;
  readonly onFileDownload?: (attachment: ChatFileAttachment) => void;
  readonly onRunShellCommand?: (command: string) => void;
}

export const CouncilMemberThreadPane = memo(function CouncilMemberThreadPane(
  props: CouncilMemberThreadPaneProps,
) {
  const {
    environmentId,
    member,
    cwd,
    showHeader = false,
    visible = true,
    onRegisterComposer,
    onOpenFullThread,
    onImageExpand = NOOP,
    onFileOpen,
    onFileDownload,
    onRunShellCommand,
  } = props;
  const memberLabel = formatCouncilSeatLabel(member.label);
  const memberRef = useMemo(
    () => scopeThreadRef(environmentId, member.threadId),
    [environmentId, member.threadId],
  );
  const memberThreadKey = useMemo(() => scopedThreadKey(memberRef), [memberRef]);

  const shell = useThreadShell(memberRef);
  const threadEntry = useThreadProjection(memberRef);
  const serverProjection = threadEntry?.projection ?? null;
  const threadStatus = useThreadStatus(memberRef);
  const serverVisibleTurnItems = useThreadVisibleTurnItems(memberRef);
  const activity = useThreadActivity(memberRef);
  const serverThreadHistory = useThreadHistory(memberRef);
  const serverConfigs = useServerConfigs();
  const settings = useEnvironmentSettings(environmentId);
  const { resolvedTheme } = useTheme();
  const canOperateThread = useEnvironmentScope(environmentId, AuthOrchestrationOperateScope);

  const startThreadTurn = useOrchestrationCommand(threadEnvironment.startTurn, {
    reportFailure: false,
  });
  const interruptThreadTurn = useOrchestrationCommand(threadEnvironment.interruptTurn, {
    reportFailure: false,
  });
  const respondToThreadApproval = useOrchestrationCommand(threadEnvironment.respondToApproval, {
    reportFailure: false,
  });
  const loadEarlierThreadHistory = useAtomCommand(threadEnvironment.loadEarlierHistory, {
    label: "load earlier council thread history",
    reportFailure: false,
  });
  const loadThreadActivityPage = useAtomCommand(threadEnvironment.loadActivityPage, {
    label: "load council thread activity page",
    reportFailure: false,
  });

  // Revive thread detail once if an initial snapshot raced thread creation.
  const shellListsThread = shell !== null && shell.deletedAt == null;
  const revivedThreadKeyRef = useRef<string | null>(null);
  useEffect(() => {
    if (!shellListsThread || threadStatus !== "deleted") return;
    if (revivedThreadKeyRef.current === memberThreadKey) return;
    revivedThreadKeyRef.current = memberThreadKey;
    reviveDeletedThreadDetail(memberRef);
  }, [memberRef, memberThreadKey, shellListsThread, threadStatus]);

  const threadSyncPhase = resolveThreadSyncPhase({
    detailExists: serverProjection !== null,
    shellExists: shell !== null,
    status: threadStatus,
  });
  const threadDetailLoading = threadSyncPhase === "loading";

  const [sending, setSending] = useState(false);
  const [interrupting, setInterrupting] = useState(false);
  const [respondingRequestIds, setRespondingRequestIds] = useState<ReadonlyArray<RuntimeRequestId>>(
    [],
  );
  const [, setErrorBannerDismissTick] = useState(0);
  const legendListRef = useRef<LegendListRef | null>(null);
  const [timelineScroller, setTimelineScroller] = useState<HTMLElement | null>(null);
  const [composerOverlayElement, setComposerOverlayElement] = useState<HTMLDivElement | null>(null);
  const [composerOverlayHeight, setComposerOverlayHeight] = useState(0);

  const isAtEndRef = useRef(true);
  const timelineLiveFollowRef = useRef(true);
  const [timelineLiveFollowEnabled, setTimelineLiveFollowEnabled] = useState(true);
  const [showScrollToBottom, setShowScrollToBottom] = useState(false);
  const [endRequestId, setEndRequestId] = useState(0);
  const showScrollDebouncer = useRef(
    new Debouncer(() => setShowScrollToBottom(true), { wait: 150 }),
  );

  useEffect(() => {
    const debouncer = showScrollDebouncer.current;
    return () => debouncer.cancel();
  }, []);

  useLayoutEffect(() => {
    if (!composerOverlayElement) {
      setComposerOverlayHeight(0);
      return;
    }
    // Skip DOM measurements while hidden (content-visibility: hidden) so we
    // neither force layout nor clobber the cached inset height with 0.
    if (!visible) return;
    const measure = () => {
      const nextHeight = Math.ceil(composerOverlayElement.getBoundingClientRect().height);
      setComposerOverlayHeight((current) => (current === nextHeight ? current : nextHeight));
    };
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(composerOverlayElement);
    return () => observer.disconnect();
  }, [composerOverlayElement, visible]);

  const cancelTimelineLiveFollowForUserNavigation = useCallback(() => {
    timelineLiveFollowRef.current = false;
    setTimelineLiveFollowEnabled(false);
  }, []);

  const scrollToEnd = useCallback(() => {
    isAtEndRef.current = true;
    timelineLiveFollowRef.current = true;
    setTimelineLiveFollowEnabled(true);
    showScrollDebouncer.current.cancel();
    setShowScrollToBottom(false);
    setEndRequestId((id) => id + 1);
  }, []);

  const onIsAtEndChange = useCallback((isAtEnd: boolean, readerReturned = false) => {
    if (!isAtEnd && timelineLiveFollowRef.current) {
      showScrollDebouncer.current.cancel();
      setShowScrollToBottom(false);
      return;
    }
    if (isAtEndRef.current === isAtEnd && !readerReturned) return;
    isAtEndRef.current = isAtEnd;
    if (isAtEnd) {
      timelineLiveFollowRef.current = true;
      setTimelineLiveFollowEnabled(true);
      showScrollDebouncer.current.cancel();
      setShowScrollToBottom(false);
    } else {
      showScrollDebouncer.current.maybeExecute();
    }
  }, []);

  useLayoutEffect(() => {
    scrollToEnd();
  }, [memberThreadKey, scrollToEnd]);

  useEffect(() => {
    const scrollNode = timelineScroller;
    if (!scrollNode) return;
    const viewportIsAwayFromEnd = () =>
      resolveTimelineIsAtEnd(legendListRef.current?.getState()) === false;
    const realContentOverflows = () =>
      timelineContentOverflowsViewport(legendListRef.current?.getState(), {
        composerInset: composerOverlayHeight,
        anchorOffset: CHAT_TIMELINE_ANCHOR_OFFSET,
      });
    const handleWheel = (event: WheelEvent) => {
      if (event.ctrlKey || !isTimelineScrollTarget(event.target, scrollNode, event.deltaY)) return;
      if (event.deltaY < 0 && realContentOverflows()) {
        cancelTimelineLiveFollowForUserNavigation();
      }
    };
    const handleTouchMove = () => {
      if (viewportIsAwayFromEnd()) cancelTimelineLiveFollowForUserNavigation();
    };
    const handlePointerDown = (event: PointerEvent) => {
      if (event.target === scrollNode ? realContentOverflows() : viewportIsAwayFromEnd()) {
        cancelTimelineLiveFollowForUserNavigation();
      }
    };
    scrollNode.addEventListener("wheel", handleWheel, { passive: true });
    scrollNode.addEventListener("touchmove", handleTouchMove, { passive: true });
    scrollNode.addEventListener("pointerdown", handlePointerDown, { passive: true });
    return () => {
      scrollNode.removeEventListener("wheel", handleWheel);
      scrollNode.removeEventListener("touchmove", handleTouchMove);
      scrollNode.removeEventListener("pointerdown", handlePointerDown);
    };
  }, [cancelTimelineLiveFollowForUserNavigation, composerOverlayHeight, timelineScroller]);

  // Derive the exact same timeline inputs as ChatView.
  const activityVisibleTurnItems = useMemo(
    () => mergeActivityRowsIntoVisibleItems(serverVisibleTurnItems, activity),
    [activity, serverVisibleTurnItems],
  );
  const timelineActivityGroups = useMemo(() => deriveTimelineActivityGroups(activity), [activity]);
  const timelineProjectionRef = useRef<{
    readonly threadKey: string;
    readonly projection: TimelineEntriesProjection;
  } | null>(null);
  const timelineEntries = useMemo(() => {
    const previous = timelineProjectionRef.current;
    const projection = deriveTimelineEntriesFromVisibleTurnItemsWithState(
      {
        visibleTurnItems: activityVisibleTurnItems,
        optimisticMessages: [],
        ...(serverProjection === null
          ? {}
          : {
              attempts: serverProjection.attempts,
              nodes: serverProjection.nodes,
              plans: serverProjection.plans,
            }),
      },
      previous?.threadKey === memberThreadKey ? previous.projection : null,
    );
    timelineProjectionRef.current = { threadKey: memberThreadKey, projection };
    return projection.entries;
  }, [activityVisibleTurnItems, memberThreadKey, serverProjection]);

  const { turnDiffSummaries } = useTurnDiffSummaries(serverProjection);

  const activeLatestRun = useMemo(
    () => (serverProjection === null ? null : deriveLatestThreadRun(serverProjection)),
    [serverProjection],
  );
  const activeActivityRun = useMemo(
    () => (serverProjection === null ? null : deriveThreadActivityRun(serverProjection)),
    [serverProjection],
  );
  const activeRuntime = useMemo(
    () => (serverProjection === null ? null : deriveThreadRuntime(serverProjection)),
    [serverProjection],
  );
  const runlessWorkStartedAt = useMemo(
    () => (serverProjection === null ? null : deriveRunlessWorkStartedAt(serverProjection)),
    [serverProjection],
  );
  const providerSubagentStatus = useMemo(
    () => (serverProjection === null ? null : deriveProviderSubagentStatus(serverProjection)),
    [serverProjection],
  );
  const runlessWorkActive =
    providerSubagentStatus !== null && isOrchestrationV2WorkActive(providerSubagentStatus.status);

  const phase = derivePhase(activeRuntime, activeLatestRun);
  const latestRunSettled = isLatestRunSettled(activeLatestRun, activeRuntime);
  const activeRunningTurnId = activeRuntime?.activeRunId ?? null;

  const pendingRequests = useMemo(
    () =>
      serverProjection === null
        ? { approvals: [], userInputs: [] }
        : derivePendingThreadRequests(serverProjection),
    [serverProjection],
  );
  const pendingApprovals = useMemo(
    () => derivePendingApprovals(pendingRequests.approvals),
    [pendingRequests.approvals],
  );
  const pendingUserInputs = useMemo(
    () => derivePendingUserInputs(pendingRequests.userInputs),
    [pendingRequests.userInputs],
  );

  const latestServerUserItem = serverVisibleTurnItems.findLast(
    (row) => row.item.type === "user_message",
  )?.item;
  const compactRequestIsActive =
    latestServerUserItem?.type === "user_message" &&
    latestServerUserItem.text.trim().toLowerCase() === "/compact" &&
    latestServerUserItem.attachments.length === 0 &&
    latestServerUserItem.runId === activeActivityRun?.runId &&
    !isLatestRunSettled(activeActivityRun, activeRuntime);
  const compactionSettled = serverVisibleTurnItems.some(
    ({ item }) =>
      item.type === "compaction" &&
      item.runId === activeActivityRun?.runId &&
      item.status === "completed",
  );
  const isCompacting =
    (sending || phase === "connecting" || phase === "running") &&
    compactRequestIsActive &&
    !compactionSettled;

  const isWorking =
    phase === "running" || sending || phase === "connecting" || isCompacting || runlessWorkActive;
  const awaitingUser =
    pendingApprovals.length > 0 ||
    pendingUserInputs.length > 0 ||
    shell?.hasPendingUserInput === true;
  const awaitingTimelineInput = awaitingUser || activeActivityRun?.status === "queued";

  const activeRunProjection =
    activeActivityRun === null
      ? undefined
      : serverProjection?.runs.find((run) => run.id === activeActivityRun.runId);
  const activeProviderTurn =
    activeRunProjection?.activeAttemptId == null || serverProjection === null
      ? undefined
      : latestProviderTurnForAttempt(
          serverProjection.providerTurns,
          activeRunProjection.activeAttemptId,
        );
  const retryingTimelineRun =
    activeActivityRun !== null &&
    isCurrentProviderRetryActive({
      runId: activeActivityRun.runId,
      providerTurnId: activeProviderTurn?.id,
      visibleTurnItems: serverVisibleTurnItems,
    });
  const activityRunWorkCompletedAt =
    activeActivityRun?.workCompletedAt ?? activeRuntime?.activityRunWorkCompletedAt ?? null;
  const activityRunStartedAt =
    activeActivityRun?.startedAt ?? activeRuntime?.activityStartedAt ?? null;
  const waitingForAgents =
    activityRunWorkCompletedAt !== null &&
    activeActivityRun !== null &&
    activeRunProjection?.status === "waiting" &&
    hasRequiredForegroundAgents({
      runId: activeActivityRun.runId,
      subagents: serverProjection?.subagents ?? [],
    });
  const timelineActivityStatus = deriveMessagesTimelineActivityStatus({
    isWorking,
    hasUnsettledRun: hasUnsettledLatestRun(activeLatestRun, activeRuntime),
    runlessWorkActive,
    awaitingUser: awaitingTimelineInput,
    retrying: retryingTimelineRun,
    workCompletedAt: latestRunSettled ? null : activityRunWorkCompletedAt,
    waitingForAgents,
    waitingOnBackgroundJob: activeRuntime?.waitingOnBackgroundJob === true,
  });
  const activeWorkStartedAt =
    deriveActiveWorkStartedAt(activeActivityRun, activeRuntime, null) ?? runlessWorkStartedAt;
  const timelineActiveTurnStartedAt =
    activityRunWorkCompletedAt !== null ? activityRunStartedAt : activeWorkStartedAt;

  const isRunActive = useMemo(
    () =>
      serverProjection?.runs.some(
        (run) =>
          run.status === "preparing" ||
          run.status === "starting" ||
          run.status === "running" ||
          run.status === "waiting",
      ) ?? false,
    [serverProjection?.runs],
  );
  const canInterrupt =
    canOperateThread && deriveCanInterruptRunningThread(serverProjection !== null, activeRuntime);

  const memberWorkspaceRoot =
    serverProjection?.thread.worktreePath ?? shell?.worktreePath ?? cwd ?? undefined;
  const providerStatuses = serverConfigs.get(environmentId)?.providers ?? EMPTY_PROVIDERS;
  const activeProviderStatus = useMemo(
    () =>
      providerStatuses.find(
        (status) =>
          status.instanceId ===
          (activeRuntime?.providerInstanceId ?? serverProjection?.thread.providerInstanceId),
      ) ?? null,
    [
      activeRuntime?.providerInstanceId,
      providerStatuses,
      serverProjection?.thread.providerInstanceId,
    ],
  );
  const timelineSkills = useMemo(
    () =>
      activeProviderStatus
        ? resolveProviderSkillsForCwd(activeProviderStatus, memberWorkspaceRoot ?? null)
        : [],
    [activeProviderStatus, memberWorkspaceRoot],
  );

  const threadHistoryControls = useMemo<MessagesTimelineHistoryControls | undefined>(() => {
    if (!serverThreadHistory.hasMoreHistory && serverThreadHistory.error === null) {
      return undefined;
    }
    return {
      hasMoreHistory: serverThreadHistory.hasMoreHistory,
      loading: serverThreadHistory.loading,
      error: serverThreadHistory.error,
      onLoadEarlier: (throughEntryId) => {
        void loadEarlierThreadHistory({
          environmentId,
          input: {
            threadId: member.threadId,
            ...(throughEntryId === undefined ? {} : { throughEntryId }),
          },
        });
      },
    };
  }, [environmentId, loadEarlierThreadHistory, member.threadId, serverThreadHistory]);

  const onLoadActivityPage = useCallback(
    (request: ThreadActivityPageRequest) =>
      loadThreadActivityPage({
        environmentId,
        input: {
          threadId: member.threadId,
          ...request,
        },
      }),
    [environmentId, loadThreadActivityPage, member.threadId],
  );

  const onRespondToApproval = useCallback(
    async (requestId: RuntimeRequestId, decision: ProviderApprovalDecision, feedback?: string) => {
      if (!readEnvironmentScope(environmentId, AuthOrchestrationOperateScope)) return;
      const approval = pendingApprovals.find((candidate) => candidate.requestId === requestId);
      if (!approval || approval.responseCapability !== "live") return;
      if (feedback !== undefined && !approval.supportsFeedback) return;

      setRespondingRequestIds((existing) =>
        existing.includes(requestId) ? existing : [...existing, requestId],
      );
      try {
        const result = await respondToThreadApproval({
          environmentId,
          input: {
            threadId: member.threadId,
            requestId,
            decision,
            ...(feedback === undefined ? {} : { feedback }),
          },
        });
        if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
          const error = squashAtomCommandFailure(result);
          toastManager.add({
            type: "error",
            title: `Could not respond for ${memberLabel}`,
            description: error instanceof Error ? error.message : String(error),
          });
        }
        return result;
      } finally {
        setRespondingRequestIds((existing) => existing.filter((id) => id !== requestId));
      }
    },
    [environmentId, member.threadId, memberLabel, pendingApprovals, respondToThreadApproval],
  );

  const handleInterrupt = useCallback(async () => {
    if (
      !canInterrupt ||
      interrupting ||
      !readEnvironmentScope(environmentId, AuthOrchestrationOperateScope)
    ) {
      return;
    }
    setInterrupting(true);
    try {
      const result = await interruptThreadTurn({
        environmentId,
        input: { threadId: member.threadId },
      });
      if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
        const error = squashAtomCommandFailure(result);
        toastManager.add({
          type: "error",
          title: `Could not stop ${memberLabel}`,
          description: error instanceof Error ? error.message : String(error),
        });
      }
    } finally {
      setInterrupting(false);
    }
  }, [
    canInterrupt,
    environmentId,
    interruptThreadTurn,
    interrupting,
    member.threadId,
    memberLabel,
  ]);

  const handleSendMessage = useCallback(
    async (text: string): Promise<boolean> => {
      if (!text || sending || !canOperateThread) return false;
      setSending(true);
      try {
        const result = await startThreadTurn({
          environmentId,
          input: {
            threadId: member.threadId,
            message: { messageId: newMessageId(), role: "user", text, attachments: [] },
            runtimeMode: serverProjection?.thread.runtimeMode ?? "full-access",
            interactionMode: serverProjection?.thread.interactionMode ?? "default",
            dispatchMode: "auto",
          },
        });
        if (result._tag === "Failure") {
          if (!isAtomCommandInterrupted(result)) {
            const error = squashAtomCommandFailure(result);
            toastManager.add({
              type: "error",
              title: `Could not message ${memberLabel}`,
              description: error instanceof Error ? error.message : String(error),
            });
          }
          return false;
        }
        scrollToEnd();
        return true;
      } finally {
        setSending(false);
      }
    },
    [
      canOperateThread,
      environmentId,
      member.threadId,
      memberLabel,
      scrollToEnd,
      sending,
      serverProjection?.thread.interactionMode,
      serverProjection?.thread.runtimeMode,
      startThreadTurn,
    ],
  );

  const handleOpenTurnDiff = useCallback(() => {
    onOpenFullThread(member.threadId);
  }, [member.threadId, onOpenFullThread]);

  const rawThreadError = member.error ?? activeRuntime?.lastError ?? null;
  const threadErrorBannerKey = getThreadErrorBannerKey(memberThreadKey, rawThreadError);
  const visibleThreadError = shouldShowThreadErrorBanner(
    memberThreadKey,
    rawThreadError,
    isThreadErrorBannerDismissedForSession(threadErrorBannerKey),
  )
    ? rawThreadError
    : null;
  const hasTopBanner = visibleThreadError !== null;

  const isEmptyInitialState =
    !threadDetailLoading &&
    timelineEntries.length === 0 &&
    !isWorking &&
    pendingApprovals.length === 0 &&
    threadHistoryControls === undefined;

  return (
    <div
      data-council-member-pane="true"
      data-council-member-thread-id={member.threadId}
      className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden bg-background"
    >
      {showHeader ? (
        <div className="flex shrink-0 items-center justify-between gap-2 border-b border-border/60 bg-background px-3 py-1.5">
          <div className="flex min-w-0 items-center gap-2">
            <CouncilMemberDot
              environmentId={environmentId}
              member={member}
              isRunActive={isRunActive}
              className="size-2"
            />
            <span className="truncate font-medium text-foreground text-xs">{memberLabel}</span>
          </div>
          <Tooltip>
            <TooltipTrigger
              render={
                <Button
                  size="xs"
                  variant="ghost"
                  onClick={() => onOpenFullThread(member.threadId)}
                  aria-label={`Open ${memberLabel} full chat`}
                >
                  <ArrowUpRightIcon className="size-3" aria-hidden="true" />
                </Button>
              }
            />
            <TooltipPopup side="bottom">Open full {memberLabel} thread</TooltipPopup>
          </Tooltip>
        </div>
      ) : null}

      <ChatCanvas composerOverlayElement={composerOverlayElement} data-t3-surface="timeline">
        <div className="pointer-events-none absolute inset-x-0 top-0 z-20 flex flex-col">
          <ThreadErrorBanner
            error={visibleThreadError}
            errorClass={
              member.error === null && visibleThreadError === activeRuntime?.lastError
                ? (activeRuntime?.lastErrorClass ?? null)
                : null
            }
            onDismiss={() => {
              dismissThreadErrorBannerForSession(threadErrorBannerKey);
              setErrorBannerDismissTick((tick) => tick + 1);
            }}
          />
        </div>

        <div className="relative flex min-h-0 flex-1 flex-col bg-background">
          {threadDetailLoading && serverProjection === null ? (
            <div className="flex flex-1 items-center justify-center gap-2 text-xs text-muted-foreground">
              <Loader2Icon className="size-3.5 animate-spin" aria-hidden="true" />
              Loading {memberLabel}…
            </div>
          ) : isEmptyInitialState ? (
            <div
              className="flex flex-1 items-center justify-center px-4 text-center text-sm text-muted-foreground/50"
              style={{ paddingBottom: composerOverlayHeight }}
            >
              Waiting for {memberLabel} to start…
            </div>
          ) : (
            <MessagesTimeline
              isWorking={isWorking}
              runlessWorkActive={runlessWorkActive}
              activeTurnInProgress={timelineActivityStatus !== null}
              activityStatus={timelineActivityStatus}
              activityRunWorkCompletedAt={activityRunWorkCompletedAt}
              isCompacting={isCompacting}
              pendingApprovals={pendingApprovals}
              respondingRequestIds={respondingRequestIds}
              canOperateThread={canOperateThread}
              onRespondToApproval={onRespondToApproval}
              awaitingUser={awaitingUser}
              activeTurnStartedAt={timelineActiveTurnStartedAt}
              listRef={legendListRef}
              timelineEntries={timelineEntries}
              providerStatuses={providerStatuses}
              runs={serverProjection?.runs ?? EMPTY_RUNS}
              latestRun={activeActivityRun}
              runningRunId={activeRunningTurnId}
              turnDiffSummaries={turnDiffSummaries}
              activeThreadEnvironmentId={environmentId}
              routeThreadKey={memberThreadKey}
              displayThreadKey={memberThreadKey}
              onOpenTurnDiff={handleOpenTurnDiff}
              onOpenThread={onOpenFullThread}
              onForkFromRun={NOOP_ASYNC}
              onRollbackCheckpoint={NOOP}
              supportsConversationRollback={false}
              onRevertToTurnCount={NOOP}
              isRevertingCheckpoint={false}
              onImageExpand={onImageExpand}
              {...(onFileOpen ? { onFileOpen } : {})}
              {...(onFileDownload ? { onFileDownload } : {})}
              {...(onRunShellCommand ? { onRunShellCommand } : {})}
              markdownCwd={memberWorkspaceRoot}
              activityGroups={timelineActivityGroups}
              onLoadActivityPage={onLoadActivityPage}
              resolvedTheme={resolvedTheme}
              timestampFormat={settings.timestampFormat}
              workspaceRoot={memberWorkspaceRoot}
              skills={timelineSkills}
              endRequestId={endRequestId}
              onScrollerChange={setTimelineScroller}
              contentInsetEndAdjustment={composerOverlayHeight}
              liveFollowEnabled={timelineLiveFollowEnabled}
              onIsAtEndChange={onIsAtEndChange}
              onManualNavigation={cancelTimelineLiveFollowForUserNavigation}
              hideEmptyPlaceholder={threadDetailLoading}
              topFadeEnabled={!hasTopBanner}
              {...(threadHistoryControls ? { historyControls: threadHistoryControls } : {})}
            />
          )}

          {showScrollToBottom ? (
            <div
              className="chat-scroll-to-bottom pointer-events-none absolute z-30 flex justify-center py-1.5"
              style={{ bottom: composerOverlayHeight + 4 }}
            >
              <Button
                aria-label="Scroll to end"
                onPointerDown={(event) => event.preventDefault()}
                onClick={scrollToEnd}
                className="pointer-events-auto"
                size="xs"
                variant="glass"
              >
                <ChevronDownIcon className="size-3.5" aria-hidden="true" />
                Scroll to end
              </Button>
            </div>
          ) : null}
        </div>

        <div
          ref={setComposerOverlayElement}
          data-chat-composer-overlay="true"
          data-t3-surface="composer"
          className="pointer-events-none absolute inset-x-0 bottom-0 z-20 pt-1.5 pb-2.5 sm:pt-2 sm:pb-3"
        >
          <div className="chat-composer-lane w-full">
            <div
              data-chat-composer-stack="true"
              className="group/composer-stack pointer-events-auto relative z-10 mx-auto w-full max-w-(--chat-content-max-width)"
            >
              {pendingUserInputs.length > 0 ? (
                <div className="mb-1.5 flex items-center justify-between gap-2 rounded-2xl border border-border/70 bg-card/95 px-3 py-1.5 text-xs text-muted-foreground shadow-xs backdrop-blur-sm">
                  <span className="truncate">{memberLabel} is waiting for your answer.</span>
                  <Button
                    size="xs"
                    variant="ghost"
                    onClick={() => onOpenFullThread(member.threadId)}
                  >
                    Open to respond
                  </Button>
                </div>
              ) : null}
              <CouncilMemberComposer
                memberThreadId={member.threadId}
                memberLabel={memberLabel}
                sending={sending}
                canOperateThread={canOperateThread}
                canInterrupt={canInterrupt}
                interrupting={interrupting}
                isWorking={isWorking}
                onSendMessage={handleSendMessage}
                onInterrupt={handleInterrupt}
                {...(onRegisterComposer ? { onRegisterComposer } : {})}
              />
            </div>
          </div>
        </div>
      </ChatCanvas>
    </div>
  );
});
