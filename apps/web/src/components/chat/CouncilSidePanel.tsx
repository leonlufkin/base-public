import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
  type AtomCommandResult,
} from "@t3tools/client-runtime/state/runtime";
import type { CouncilSession, EnvironmentId, ThreadId } from "@t3tools/contracts";
import { formatCouncilRemaining, formatCouncilSeatLabel } from "@t3tools/shared/council";
import {
  AlertCircleIcon,
  ArchiveIcon,
  ArchiveRestoreIcon,
  ArrowUpRightIcon,
  CheckCircle2Icon,
  CheckIcon,
  ClockIcon,
  Columns2Icon,
  EllipsisIcon,
  FlagIcon,
  LayoutListIcon,
  Loader2Icon,
  MergeIcon,
  RefreshCwIcon,
  SendHorizontalIcon,
  SquareIcon,
  Undo2Icon,
  UsersRoundIcon,
} from "lucide-react";
import { memo, useCallback, useEffect, useRef, useState, type RefObject } from "react";

import { cn } from "~/lib/utils";
import { useCouncilActions, type ScopedCouncilSession } from "~/state/councils";
import type { ChatFileAttachment } from "~/types";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Menu, MenuItem, MenuPopup, MenuSeparator, MenuTrigger } from "../ui/menu";
import { Popover, PopoverPopup, PopoverTrigger } from "../ui/popover";
import { Textarea } from "../ui/textarea";
import { toastManager } from "../ui/toast";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { CouncilMemberDot } from "./CouncilMemberDot";
import {
  CouncilMemberThreadPane,
  type CouncilMemberComposerHandle,
} from "./CouncilMemberThreadPane";
import type { ExpandedImagePreview } from "./ExpandedImagePreview";

function councilStatusBadgeMeta(status: CouncilSession["status"]): {
  label: string;
  variant: "info" | "warning" | "success" | "secondary" | "error";
} {
  switch (status) {
    case "running":
      return { label: "Running", variant: "info" };
    case "syncing":
      return { label: "Syncing", variant: "info" };
    case "finalizing":
      return { label: "Final sync", variant: "warning" };
    case "consolidating":
      return { label: "Consolidating", variant: "info" };
    case "completed":
      return { label: "Completed", variant: "success" };
    case "stopped":
      return { label: "Stopped", variant: "secondary" };
    case "failed":
      return { label: "Failed", variant: "error" };
  }
}

function isCouncilActiveStatus(status: CouncilSession["status"]): boolean {
  return (
    status === "running" ||
    status === "syncing" ||
    status === "finalizing" ||
    status === "consolidating"
  );
}

export interface CouncilSidePanelComposerHandle {
  readonly insertTextAtEnd: (text: string) => boolean;
}

export const CouncilSidePanel = memo(function CouncilSidePanel(props: {
  environmentId: EnvironmentId;
  council: CouncilSession | null;
  siblingCouncils?: ReadonlyArray<ScopedCouncilSession>;
  cwd: string | null;
  activeMemberThreadId: string | null;
  layout: "tabs" | "columns";
  visible?: boolean;
  composerHandleRef?: RefObject<CouncilSidePanelComposerHandle | null>;
  onSelectCouncil?: (councilId: string) => void;
  onSelectMemberThreadId: (threadId: string) => void;
  onChangeLayout: (layout: "tabs" | "columns") => void;
  onOpenFullThread: (threadId: ThreadId) => void;
  onImageExpand?: (preview: ExpandedImagePreview) => void;
  onFileOpen?: (attachment: ChatFileAttachment) => void;
  onFileDownload?: (attachment: ChatFileAttachment) => void;
  onRunShellCommand?: (command: string) => void;
}) {
  const {
    environmentId,
    council,
    siblingCouncils = [],
    cwd,
    activeMemberThreadId,
    layout,
    visible = true,
    composerHandleRef,
    onSelectCouncil,
    onSelectMemberThreadId,
    onChangeLayout,
    onOpenFullThread,
    onImageExpand,
    onFileOpen,
    onFileDownload,
    onRunShellCommand,
  } = props;
  const actions = useCouncilActions();
  const [nowMs, setNowMs] = useState(() => Date.now());
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [broadcastOpen, setBroadcastOpen] = useState(false);
  const [broadcastText, setBroadcastText] = useState("");

  const isActive = council !== null && isCouncilActiveStatus(council.status);

  if (!visible && broadcastOpen) {
    setBroadcastOpen(false);
  }

  useEffect(() => {
    if (!isActive || !visible) return;
    setNowMs(Date.now());
    const timer = window.setInterval(() => setNowMs(Date.now()), 15_000);
    return () => window.clearInterval(timer);
  }, [isActive, visible]);

  const resolvedActiveMember =
    council === null
      ? null
      : (council.members.find((member) => member.threadId === activeMemberThreadId) ??
        council.members[0] ??
        null);

  const councilId = council?.id ?? null;
  const resolvedActiveMemberThreadId = resolvedActiveMember?.threadId ?? null;
  const [visitedTabSeats, setVisitedTabSeats] = useState<{
    readonly councilId: string | null;
    readonly threadIds: ReadonlyArray<ThreadId>;
  }>(() => ({
    councilId,
    threadIds: resolvedActiveMemberThreadId ? [resolvedActiveMemberThreadId] : [],
  }));
  if (councilId !== visitedTabSeats.councilId) {
    setVisitedTabSeats({
      councilId,
      threadIds: resolvedActiveMemberThreadId ? [resolvedActiveMemberThreadId] : [],
    });
  } else if (
    layout === "tabs" &&
    resolvedActiveMemberThreadId !== null &&
    !visitedTabSeats.threadIds.includes(resolvedActiveMemberThreadId)
  ) {
    setVisitedTabSeats({
      councilId,
      threadIds: [...visitedTabSeats.threadIds, resolvedActiveMemberThreadId],
    });
  }

  const memberComposersRef = useRef<Map<ThreadId, CouncilMemberComposerHandle>>(new Map());
  const targetMemberThreadIdRef = useRef<ThreadId | null>(null);

  const registerMemberComposer = useCallback(
    (threadId: ThreadId, handle: CouncilMemberComposerHandle | null) => {
      if (handle) {
        memberComposersRef.current.set(threadId, handle);
      } else {
        memberComposersRef.current.delete(threadId);
      }
    },
    [],
  );

  const rememberMemberFromTarget = useCallback((target: EventTarget | null) => {
    if (!(target instanceof Element)) return;
    const pane = target.closest<HTMLElement>("[data-council-member-thread-id]");
    const threadId = pane?.getAttribute("data-council-member-thread-id");
    if (threadId) {
      targetMemberThreadIdRef.current = threadId as ThreadId;
    }
  }, []);

  useEffect(() => {
    if (!composerHandleRef || !visible) return;
    const handle: CouncilSidePanelComposerHandle = {
      insertTextAtEnd: (text: string) => {
        const candidates: Array<ThreadId | undefined> =
          layout === "tabs"
            ? [resolvedActiveMember?.threadId, targetMemberThreadIdRef.current ?? undefined]
            : [targetMemberThreadIdRef.current ?? undefined, resolvedActiveMember?.threadId];
        for (const threadId of candidates) {
          if (!threadId) continue;
          const memberComposer = memberComposersRef.current.get(threadId);
          if (memberComposer) {
            return memberComposer.insertTextAtEnd(text);
          }
        }
        for (const memberComposer of memberComposersRef.current.values()) {
          return memberComposer.insertTextAtEnd(text);
        }
        return false;
      },
    };
    composerHandleRef.current = handle;
    return () => {
      if (composerHandleRef.current === handle) {
        composerHandleRef.current = null;
      }
    };
  }, [composerHandleRef, layout, resolvedActiveMember?.threadId, visible]);

  if (!council) {
    return (
      <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-2 p-6 text-center">
        <UsersRoundIcon className="size-6 text-muted-foreground" aria-hidden="true" />
        <div className="font-medium text-foreground text-sm">Council not found</div>
        <p className="max-w-xs text-xs text-muted-foreground">
          This council session is no longer available on the connected server.
        </p>
      </div>
    );
  }

  const badge = councilStatusBadgeMeta(council.status);
  const remainingLabel = formatCouncilRemaining(council.endsAt, nowMs);

  const runAction = async (
    key: string,
    fn: () => Promise<AtomCommandResult<unknown, unknown>>,
  ): Promise<boolean> => {
    if (busyAction !== null) return false;
    setBusyAction(key);
    try {
      const result = await fn();
      if (result._tag === "Failure") {
        if (!isAtomCommandInterrupted(result)) {
          const error = squashAtomCommandFailure(result);
          toastManager.add({
            type: "error",
            title: "Council action failed",
            description: error instanceof Error ? error.message : String(error),
          });
        }
        return false;
      }
      return true;
    } finally {
      setBusyAction(null);
    }
  };

  const handleBroadcastSubmit = async () => {
    const text = broadcastText.trim();
    if (!text) return;
    const ok = await runAction("broadcast", () =>
      actions.broadcast({
        environmentId,
        input: {
          councilId: council.id,
          text,
        },
      }),
    );
    if (ok) {
      setBroadcastText("");
      setBroadcastOpen(false);
    }
  };

  const canConsolidate =
    council.parentThreadId !== null &&
    council.status !== "consolidating" &&
    council.members.length > 0;

  return (
    <div
      data-council-side-panel="true"
      data-council-id={council.id}
      onPointerDownCapture={(event) => rememberMemberFromTarget(event.target)}
      onFocusCapture={(event) => rememberMemberFromTarget(event.target)}
      className="flex min-h-0 flex-1 flex-col bg-background"
    >
      <div className="flex shrink-0 flex-col gap-2 border-b border-border/70 bg-muted/25 px-3 py-2">
        {siblingCouncils.length > 1 && onSelectCouncil ? (
          <div className="flex items-center gap-1 overflow-x-auto pb-0.5">
            {siblingCouncils.map((entry) => {
              const selected = entry.council.id === council.id;
              return (
                <button
                  key={entry.council.id}
                  type="button"
                  onClick={() => onSelectCouncil(entry.council.id)}
                  data-active={selected ? "true" : undefined}
                  className={cn(
                    "inline-flex max-w-44 shrink-0 items-center gap-1.5 rounded-md px-2 py-0.5 text-2xs transition-colors",
                    selected
                      ? "bg-accent/70 font-medium text-foreground"
                      : "text-muted-foreground hover:bg-accent/40 hover:text-foreground",
                  )}
                >
                  <UsersRoundIcon className="size-3 shrink-0 text-primary" aria-hidden="true" />
                  <span className="truncate">{entry.council.title}</span>
                </button>
              );
            })}
          </div>
        ) : null}

        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex min-w-0 items-center gap-1.5">
            <UsersRoundIcon className="size-3.5 shrink-0 text-primary" aria-hidden="true" />
            <span className="truncate font-medium text-foreground text-xs">{council.title}</span>
            <Badge variant={badge.variant} size="sm">
              {badge.label}
            </Badge>
            {council.settledAt !== null ? (
              <Badge variant="secondary" size="sm">
                Settled
              </Badge>
            ) : null}
            <span className="inline-flex shrink-0 items-center gap-1 text-2xs text-muted-foreground">
              <ClockIcon className="size-3" aria-hidden="true" />
              {council.durationMinutes === null
                ? "1 pass"
                : isActive
                  ? remainingLabel
                  : `${council.durationMinutes}m`}
            </span>
          </div>

          <div className="flex items-center gap-1">
            <div
              data-council-layout-toggle="true"
              className="inline-flex items-center gap-0.5 rounded-md bg-muted/40 p-0.5"
              role="group"
              aria-label="Council view layout"
            >
              <Tooltip>
                <TooltipTrigger
                  render={
                    <button
                      type="button"
                      aria-label="Tabbed seats view"
                      aria-pressed={layout === "tabs"}
                      onClick={() => onChangeLayout("tabs")}
                      className={cn(
                        "inline-flex size-5 items-center justify-center rounded-sm transition-colors",
                        layout === "tabs"
                          ? "bg-accent text-foreground"
                          : "text-muted-foreground hover:text-foreground",
                      )}
                    >
                      <LayoutListIcon className="size-3" aria-hidden="true" />
                    </button>
                  }
                />
                <TooltipPopup side="bottom">Tabbed seats</TooltipPopup>
              </Tooltip>
              <Tooltip>
                <TooltipTrigger
                  render={
                    <button
                      type="button"
                      aria-label="Side-by-side columns view"
                      aria-pressed={layout === "columns"}
                      onClick={() => onChangeLayout("columns")}
                      className={cn(
                        "inline-flex size-5 items-center justify-center rounded-sm transition-colors",
                        layout === "columns"
                          ? "bg-accent text-foreground"
                          : "text-muted-foreground hover:text-foreground",
                      )}
                    >
                      <Columns2Icon className="size-3" aria-hidden="true" />
                    </button>
                  }
                />
                <TooltipPopup side="bottom">Columns (all seats side by side)</TooltipPopup>
              </Tooltip>
            </div>
          </div>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-1.5">
          <div className="flex flex-wrap items-center gap-1">
            {council.status === "running" ||
            council.status === "syncing" ||
            council.status === "finalizing" ? (
              <Popover open={broadcastOpen} onOpenChange={setBroadcastOpen}>
                <Tooltip>
                  <TooltipTrigger
                    render={
                      <PopoverTrigger
                        render={
                          <Button size="xs" variant="ghost" disabled={busyAction !== null}>
                            <SendHorizontalIcon className="size-3" aria-hidden="true" />
                            Message all
                          </Button>
                        }
                      />
                    }
                  />
                  <TooltipPopup side="bottom">Send one message to every active seat</TooltipPopup>
                </Tooltip>
                <PopoverPopup align="start" side="bottom" width="md" padding="default">
                  <div className="flex flex-col gap-2.5">
                    <div>
                      <div className="font-medium text-foreground text-xs">
                        Message all council seats
                      </div>
                      <p className="text-2xs text-muted-foreground">
                        Sends the same follow-up to every active seat at once.
                      </p>
                    </div>
                    <Textarea
                      size="sm"
                      rows={3}
                      placeholder="Share updated constraints, priorities, or a question for all seats..."
                      value={broadcastText}
                      onChange={(event) => setBroadcastText(event.target.value)}
                    />
                    <div className="flex justify-end gap-1.5">
                      <Button size="xs" variant="ghost" onClick={() => setBroadcastOpen(false)}>
                        Cancel
                      </Button>
                      <Button
                        size="xs"
                        variant="default"
                        disabled={broadcastText.trim().length === 0 || busyAction !== null}
                        onClick={() => void handleBroadcastSubmit()}
                      >
                        Send to all
                      </Button>
                    </div>
                  </div>
                </PopoverPopup>
              </Popover>
            ) : council.status === "consolidating" ? (
              <span className="inline-flex items-center gap-1.5 text-2xs text-info-foreground">
                <Loader2Icon className="size-3 animate-spin" aria-hidden="true" />
                Consolidating into parent chat…
              </span>
            ) : council.status === "completed" ? (
              <span className="inline-flex items-center gap-1 text-2xs text-success-foreground">
                <CheckCircle2Icon className="size-3" aria-hidden="true" />
                {council.consolidationTriggeredAt
                  ? "Consolidated to parent chat"
                  : "Final sync complete"}
              </span>
            ) : null}
          </div>

          <div className="flex items-center gap-1">
            {canConsolidate ? (
              <Tooltip>
                <TooltipTrigger
                  render={
                    <Button
                      size="xs"
                      variant={council.consolidationError ? "outline" : "ghost"}
                      disabled={busyAction !== null}
                      onClick={() =>
                        void runAction("consolidate", () =>
                          actions.consolidate({
                            environmentId,
                            input: { councilId: council.id },
                          }),
                        )
                      }
                    />
                  }
                >
                  {busyAction === "consolidate" ? (
                    <Loader2Icon className="size-3 animate-spin" aria-hidden="true" />
                  ) : (
                    <MergeIcon className="size-3" aria-hidden="true" />
                  )}
                  {council.consolidationError
                    ? "Retry consolidate"
                    : council.consolidationTriggeredAt
                      ? "Re-consolidate"
                      : "Consolidate"}
                </TooltipTrigger>
                <TooltipPopup side="bottom">
                  Merge each seat&apos;s current output into the parent chat now
                </TooltipPopup>
              </Tooltip>
            ) : null}
            <Menu>
              <MenuTrigger
                render={
                  <Button
                    size="xs"
                    variant="ghost"
                    disabled={busyAction !== null}
                    aria-label="More council actions"
                  />
                }
              >
                <EllipsisIcon className="size-3.5" aria-hidden="true" />
              </MenuTrigger>
              <MenuPopup align="end" side="bottom" className="min-w-52">
                {council.settledAt === null &&
                council.archivedAt === null &&
                (council.status === "running" ||
                  council.status === "syncing" ||
                  council.status === "finalizing") ? (
                  <>
                    <MenuItem
                      disabled={busyAction !== null}
                      className="items-start"
                      onClick={() =>
                        void runAction("sync", () =>
                          actions.syncNow({
                            environmentId,
                            input: { councilId: council.id },
                          }),
                        )
                      }
                    >
                      <RefreshCwIcon className="mt-0.5 size-3.5" aria-hidden="true" />
                      <div className="flex min-w-0 flex-col py-0.5">
                        <span className="text-xs leading-tight">Sync now</span>
                        <span className="text-3xs text-muted-foreground leading-snug">
                          Share progress across seats
                        </span>
                      </div>
                    </MenuItem>
                    <MenuItem
                      disabled={busyAction !== null || council.status === "finalizing"}
                      className="items-start"
                      onClick={() =>
                        void runAction("finalize", () =>
                          actions.finalize({
                            environmentId,
                            input: { councilId: council.id },
                          }),
                        )
                      }
                    >
                      <FlagIcon className="mt-0.5 size-3.5" aria-hidden="true" />
                      <div className="flex min-w-0 flex-col py-0.5">
                        <span className="text-xs leading-tight">Final sync &amp; merge</span>
                        <span className="text-3xs text-muted-foreground leading-snug">
                          One last peer review, then consolidate
                        </span>
                      </div>
                    </MenuItem>
                    <MenuItem
                      variant="destructive"
                      disabled={busyAction !== null}
                      className="items-start"
                      onClick={() =>
                        void runAction("stop", () =>
                          actions.stop({
                            environmentId,
                            input: { councilId: council.id },
                          }),
                        )
                      }
                    >
                      <SquareIcon className="mt-0.5 size-3.5" aria-hidden="true" />
                      <div className="flex min-w-0 flex-col py-0.5">
                        <span className="text-xs leading-tight">Stop council</span>
                        <span className="text-3xs text-destructive-foreground/75 leading-snug">
                          Cancel all seats without merging
                        </span>
                      </div>
                    </MenuItem>
                    <MenuSeparator />
                  </>
                ) : null}
                {council.archivedAt === null ? (
                  council.settledAt === null ? (
                    <MenuItem
                      disabled={busyAction !== null}
                      className="items-start"
                      onClick={() =>
                        void runAction("settle", () =>
                          actions.settle({
                            environmentId,
                            input: { councilId: council.id },
                          }),
                        )
                      }
                    >
                      <CheckIcon className="mt-0.5 size-3.5" aria-hidden="true" />
                      <div className="flex min-w-0 flex-col py-0.5">
                        <span className="text-xs leading-tight">Settle council</span>
                        <span className="text-3xs text-muted-foreground leading-snug">
                          Close this council without settling the parent chat
                        </span>
                      </div>
                    </MenuItem>
                  ) : (
                    <MenuItem
                      disabled={busyAction !== null}
                      className="items-start"
                      onClick={() =>
                        void runAction("unsettle", () =>
                          actions.unsettle({
                            environmentId,
                            input: { councilId: council.id },
                          }),
                        )
                      }
                    >
                      <Undo2Icon className="mt-0.5 size-3.5" aria-hidden="true" />
                      <div className="flex min-w-0 flex-col py-0.5">
                        <span className="text-xs leading-tight">Un-settle council</span>
                        <span className="text-3xs text-muted-foreground leading-snug">
                          Move this council back to active
                        </span>
                      </div>
                    </MenuItem>
                  )
                ) : null}
                {council.archivedAt === null ? (
                  <MenuItem
                    disabled={busyAction !== null}
                    className="items-start"
                    onClick={() =>
                      void runAction("archive", () =>
                        actions.archive({
                          environmentId,
                          input: { councilId: council.id },
                        }),
                      )
                    }
                  >
                    <ArchiveIcon className="mt-0.5 size-3.5" aria-hidden="true" />
                    <div className="flex min-w-0 flex-col py-0.5">
                      <span className="text-xs leading-tight">Archive council</span>
                      <span className="text-3xs text-muted-foreground leading-snug">
                        Archive seats without archiving the parent chat
                      </span>
                    </div>
                  </MenuItem>
                ) : (
                  <MenuItem
                    disabled={busyAction !== null}
                    className="items-start"
                    onClick={() =>
                      void runAction("unarchive", () =>
                        actions.unarchive({
                          environmentId,
                          input: { councilId: council.id },
                        }),
                      )
                    }
                  >
                    <ArchiveRestoreIcon className="mt-0.5 size-3.5" aria-hidden="true" />
                    <div className="flex min-w-0 flex-col py-0.5">
                      <span className="text-xs leading-tight">Unarchive council</span>
                      <span className="text-3xs text-muted-foreground leading-snug">
                        Restore this council and its seats
                      </span>
                    </div>
                  </MenuItem>
                )}
              </MenuPopup>
            </Menu>
          </div>
        </div>

        {council.consolidationError ? (
          <div className="flex items-start gap-1.5 rounded-md border border-destructive/30 bg-destructive/10 px-2 py-1 text-2xs text-destructive-foreground">
            <AlertCircleIcon className="mt-0.5 size-3 shrink-0" aria-hidden="true" />
            <span className="min-w-0 break-words">
              Consolidation failed: {council.consolidationError}
            </span>
          </div>
        ) : null}

        {layout === "tabs" ? (
          <div className="flex items-center justify-between gap-2 pt-0.5">
            <div
              className="flex min-w-0 flex-wrap items-center gap-1"
              role="tablist"
              aria-label="Council seat tabs"
            >
              {council.members.map((member) => {
                const selected = member.threadId === resolvedActiveMember?.threadId;
                return (
                  <button
                    key={member.seatId}
                    type="button"
                    role="tab"
                    data-council-seat-tab="true"
                    data-active={selected ? "true" : undefined}
                    aria-selected={selected}
                    onClick={() => {
                      targetMemberThreadIdRef.current = member.threadId;
                      onSelectMemberThreadId(member.threadId);
                    }}
                    className={cn(
                      "inline-flex max-w-full items-center gap-1.5 rounded-md px-2 py-1 text-xs transition-colors",
                      selected
                        ? "bg-accent/70 font-medium text-foreground"
                        : "text-muted-foreground hover:bg-accent/40 hover:text-foreground",
                    )}
                  >
                    <CouncilMemberDot environmentId={environmentId} member={member} />
                    <span className="truncate">{formatCouncilSeatLabel(member.label)}</span>
                  </button>
                );
              })}
            </div>
            {resolvedActiveMember ? (
              <Tooltip>
                <TooltipTrigger
                  render={
                    <Button
                      size="xs"
                      variant="ghost"
                      className="shrink-0"
                      onClick={() => onOpenFullThread(resolvedActiveMember.threadId)}
                      aria-label={`Open ${formatCouncilSeatLabel(resolvedActiveMember.label)} full chat`}
                    >
                      <ArrowUpRightIcon className="size-3" aria-hidden="true" />
                      Open
                    </Button>
                  }
                />
                <TooltipPopup side="bottom">
                  Open full {formatCouncilSeatLabel(resolvedActiveMember.label)} thread
                </TooltipPopup>
              </Tooltip>
            ) : null}
          </div>
        ) : null}
      </div>

      {layout === "columns" ? (
        <div className="flex min-h-0 flex-1 overflow-x-auto divide-x divide-border/70">
          {council.members.map((member) => (
            <div key={member.seatId} className="flex min-h-0 min-w-72 flex-1 flex-col">
              <CouncilMemberThreadPane
                environmentId={environmentId}
                member={member}
                cwd={cwd}
                showHeader
                visible={visible}
                onRegisterComposer={registerMemberComposer}
                onOpenFullThread={onOpenFullThread}
                {...(onImageExpand ? { onImageExpand } : {})}
                {...(onFileOpen ? { onFileOpen } : {})}
                {...(onFileDownload ? { onFileDownload } : {})}
                {...(onRunShellCommand ? { onRunShellCommand } : {})}
              />
            </div>
          ))}
        </div>
      ) : resolvedActiveMember ? (
        <div className="relative flex min-h-0 flex-1 flex-col">
          {council.members
            .filter(
              (member) =>
                member.threadId === resolvedActiveMember.threadId ||
                visitedTabSeats.threadIds.includes(member.threadId),
            )
            .map((member) => {
              const isSelectedSeat = member.threadId === resolvedActiveMember.threadId;
              return (
                <div
                  key={member.threadId}
                  aria-hidden={isSelectedSeat ? undefined : true}
                  inert={!isSelectedSeat}
                  data-council-seat-pane-active={isSelectedSeat ? "true" : "false"}
                  className={cn(
                    "flex min-h-0 flex-col",
                    isSelectedSeat
                      ? "flex-1"
                      : "pointer-events-none invisible absolute inset-0 [content-visibility:hidden]",
                  )}
                >
                  <CouncilMemberThreadPane
                    environmentId={environmentId}
                    member={member}
                    cwd={cwd}
                    visible={visible && isSelectedSeat}
                    onRegisterComposer={registerMemberComposer}
                    onOpenFullThread={onOpenFullThread}
                    {...(onImageExpand ? { onImageExpand } : {})}
                    {...(onFileOpen ? { onFileOpen } : {})}
                    {...(onFileDownload ? { onFileDownload } : {})}
                    {...(onRunShellCommand ? { onRunShellCommand } : {})}
                  />
                </div>
              );
            })}
        </div>
      ) : null}
    </div>
  );
});
