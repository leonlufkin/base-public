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
  ArrowLeftIcon,
  CheckCircle2Icon,
  CheckIcon,
  ClockIcon,
  Columns2Icon,
  EllipsisIcon,
  FlagIcon,
  MergeIcon,
  Loader2Icon,
  RefreshCwIcon,
  SendHorizontalIcon,
  SquareIcon,
  Undo2Icon,
  UsersRoundIcon,
  XIcon,
} from "lucide-react";
import { Fragment, memo, useEffect, useMemo, useState } from "react";

import { cn } from "~/lib/utils";
import { useCouncilActions, type ScopedCouncilSession } from "~/state/councils";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Menu, MenuItem, MenuPopup, MenuSeparator, MenuTrigger } from "../ui/menu";
import { Popover, PopoverPopup, PopoverTrigger } from "../ui/popover";
import { Textarea } from "../ui/textarea";
import { toastManager } from "../ui/toast";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { CouncilMemberDot, CouncilMemberStatusText } from "./CouncilMemberDot";

function statusBadgeMeta(status: CouncilSession["status"]): {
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

export function isParentCouncilBannerRelevant(council: CouncilSession): boolean {
  if (council.settledAt !== null || council.archivedAt !== null) {
    return false;
  }
  return (
    council.status === "running" ||
    council.status === "syncing" ||
    council.status === "finalizing" ||
    council.status === "consolidating" ||
    Boolean(council.consolidationError)
  );
}

export const CouncilThreadBanner = memo(function CouncilThreadBanner(props: {
  environmentId: EnvironmentId;
  council: CouncilSession;
  activeThreadId: ThreadId;
  onSelectThread: (threadId: ThreadId) => void;
  onOpenParentWithSideBySide?: (
    parentThreadId: ThreadId,
    councilId: string,
    memberThreadId?: ThreadId,
  ) => void;
}) {
  const { council, environmentId, activeThreadId, onSelectThread, onOpenParentWithSideBySide } =
    props;
  const actions = useCouncilActions();
  const [nowMs, setNowMs] = useState(() => Date.now());
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [broadcastOpen, setBroadcastOpen] = useState(false);
  const [broadcastText, setBroadcastText] = useState("");

  const isRunningStage =
    council.status === "running" || council.status === "syncing" || council.status === "finalizing";
  const isActive = isRunningStage || council.status === "consolidating";

  useEffect(() => {
    if (!isActive) return;
    const timer = window.setInterval(() => {
      setNowMs(Date.now());
    }, 15_000);
    return () => window.clearInterval(timer);
  }, [isActive]);

  const remainingLabel = useMemo(
    () => formatCouncilRemaining(council.endsAt, nowMs),
    [council.endsAt, nowMs],
  );
  const nextSyncLabel = useMemo(
    () => (council.nextSyncAt ? formatCouncilRemaining(council.nextSyncAt, nowMs) : null),
    [council.nextSyncAt, nowMs],
  );
  const badge = statusBadgeMeta(council.status);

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
      data-council-banner="true"
      data-council-id={council.id}
      className="border-b border-border/70 bg-muted/30 px-3 py-2 sm:px-5"
    >
      <div className="mx-auto flex max-w-4xl flex-col gap-2">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex min-w-0 items-center gap-2">
            <span className="inline-flex size-6 shrink-0 items-center justify-center rounded-md bg-primary/12 text-primary">
              <UsersRoundIcon className="size-3.5" aria-hidden="true" />
            </span>
            <span className="truncate font-medium text-foreground text-xs">{council.title}</span>
            <Badge variant={badge.variant} size="sm">
              {badge.label}
            </Badge>
            {council.settledAt !== null ? (
              <Badge variant="secondary" size="sm">
                Settled
              </Badge>
            ) : null}
            <span className="inline-flex items-center gap-1 text-2xs text-muted-foreground">
              <ClockIcon className="size-3" aria-hidden="true" />
              {council.durationMinutes === null
                ? "1 pass"
                : isRunningStage
                  ? remainingLabel
                  : `${council.durationMinutes}m`}
            </span>
            <span className="hidden text-2xs text-muted-foreground sm:inline">
              · {council.syncCount} {council.syncCount === 1 ? "sync" : "syncs"}
              {isRunningStage && nextSyncLabel && council.status !== "finalizing"
                ? ` · next sync ${nextSyncLabel}`
                : ""}
            </span>
          </div>

          <div className="flex flex-wrap items-center gap-1">
            {council.parentThreadId !== null ? (
              <>
                <Button
                  size="xs"
                  variant="ghost"
                  onClick={() => onSelectThread(council.parentThreadId!)}
                >
                  <ArrowLeftIcon className="size-3" aria-hidden="true" />
                  Parent chat
                </Button>
                {onOpenParentWithSideBySide ? (
                  <Button
                    size="xs"
                    variant="outline"
                    onClick={() =>
                      onOpenParentWithSideBySide(
                        council.parentThreadId!,
                        council.id,
                        activeThreadId,
                      )
                    }
                  >
                    <Columns2Icon className="size-3" aria-hidden="true" />
                    Side by side
                  </Button>
                ) : null}
              </>
            ) : null}
            {isRunningStage ? (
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
                <PopoverPopup align="end" side="bottom" width="md" padding="default">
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
              <span className="inline-flex items-center gap-1 text-2xs text-info-foreground">
                <Loader2Icon className="size-3 animate-spin" aria-hidden="true" />
                Consolidating into parent chat…
              </span>
            ) : council.status === "completed" ? (
              <span className="inline-flex items-center gap-1 text-2xs text-success-foreground">
                <CheckCircle2Icon className="size-3" aria-hidden="true" />
                {council.consolidationTriggeredAt ? "Consolidated" : "Final sync complete"}
              </span>
            ) : null}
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
                {isRunningStage && council.settledAt === null && council.archivedAt === null ? (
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

        <div
          className="flex flex-wrap items-center gap-1.5"
          role="tablist"
          aria-label="Council members"
        >
          {council.members.map((member) => {
            const isSelected = member.threadId === activeThreadId;
            return (
              <button
                key={member.seatId}
                type="button"
                role="tab"
                aria-selected={isSelected}
                onClick={() => onSelectThread(member.threadId)}
                className={cn(
                  "inline-flex max-w-full items-center gap-1.5 rounded-md border px-2 py-1 text-xs transition-colors",
                  isSelected
                    ? "border-primary/40 bg-background font-medium text-foreground shadow-xs"
                    : "border-transparent bg-transparent text-muted-foreground hover:border-border hover:bg-background/60 hover:text-foreground",
                )}
              >
                <CouncilMemberDot environmentId={environmentId} member={member} />
                <span className="truncate">{formatCouncilSeatLabel(member.label)}</span>
              </button>
            );
          })}
        </div>
      </div>
    </div>
  );
});

export const ParentCouncilsBanner = memo(function ParentCouncilsBanner(props: {
  councils: ReadonlyArray<ScopedCouncilSession>;
  openSideBySideCouncilId: string | null;
  onOpenSideBySide: (councilId: string, memberThreadId?: ThreadId) => void;
  onOpenMemberThread?: (threadId: ThreadId) => void;
}) {
  const { councils, openSideBySideCouncilId, onOpenSideBySide } = props;
  const actions = useCouncilActions();
  const [dismissedIds, setDismissedIds] = useState<ReadonlySet<string>>(() => new Set());
  const [nowMs, setNowMs] = useState(() => Date.now());
  const [busyAction, setBusyAction] = useState<string | null>(null);

  const visibleCouncils = useMemo(
    () =>
      councils.filter(
        (entry) =>
          isParentCouncilBannerRelevant(entry.council) &&
          entry.council.id !== openSideBySideCouncilId &&
          !dismissedIds.has(entry.council.id),
      ),
    [councils, dismissedIds, openSideBySideCouncilId],
  );

  const selectedEntry = visibleCouncils[0] ?? null;
  const hasAnyActive = visibleCouncils.some(
    (entry) =>
      entry.council.status === "running" ||
      entry.council.status === "syncing" ||
      entry.council.status === "finalizing" ||
      entry.council.status === "consolidating",
  );

  useEffect(() => {
    if (!hasAnyActive) return;
    const timer = window.setInterval(() => setNowMs(Date.now()), 15_000);
    return () => window.clearInterval(timer);
  }, [hasAnyActive]);

  if (!selectedEntry) return null;

  const { council, environmentId } = selectedEntry;
  const badge = statusBadgeMeta(council.status);
  const isRunningStage =
    council.status === "running" || council.status === "syncing" || council.status === "finalizing";

  const handleRetryConsolidate = async () => {
    if (busyAction !== null) return;
    setBusyAction("consolidate");
    try {
      const result = await actions.consolidate({
        environmentId,
        input: { councilId: council.id },
      });
      if (result._tag === "Failure") {
        if (!isAtomCommandInterrupted(result)) {
          const error = squashAtomCommandFailure(result);
          toastManager.add({
            type: "error",
            title: "Council consolidation failed",
            description: error instanceof Error ? error.message : String(error),
          });
        }
        return;
      }
    } finally {
      setBusyAction(null);
    }
  };

  return (
    <div
      data-parent-councils-banner="true"
      data-council-id={council.id}
      className="border-b border-border/60 bg-muted/20 px-3 py-1.5 sm:px-5"
    >
      <div className="mx-auto flex max-w-4xl flex-col gap-1">
        <div className="flex items-center justify-between gap-2">
          <div className="flex min-w-0 items-center gap-2">
            <UsersRoundIcon className="size-3.5 shrink-0 text-primary" aria-hidden="true" />
            <span className="truncate font-medium text-foreground text-xs">{council.title}</span>
            <Tooltip>
              <TooltipTrigger render={<span className="inline-flex shrink-0 items-center gap-1" />}>
                {council.members.map((member) => (
                  <CouncilMemberDot
                    key={member.seatId}
                    environmentId={environmentId}
                    member={member}
                  />
                ))}
              </TooltipTrigger>
              <TooltipPopup side="bottom">
                {council.members.map((member, index) => (
                  <Fragment key={member.seatId}>
                    {index > 0 ? " · " : null}
                    <CouncilMemberStatusText environmentId={environmentId} member={member} />
                  </Fragment>
                ))}
              </TooltipPopup>
            </Tooltip>
            <Badge variant={badge.variant} size="sm">
              {badge.label}
            </Badge>
            {isRunningStage && council.durationMinutes !== null ? (
              <span className="hidden items-center gap-1 text-2xs text-muted-foreground sm:inline-flex">
                <ClockIcon className="size-3" aria-hidden="true" />
                {formatCouncilRemaining(council.endsAt, nowMs)}
              </span>
            ) : null}
          </div>

          <div className="flex shrink-0 items-center gap-1">
            {council.consolidationError ? (
              <Button
                size="xs"
                variant="outline"
                disabled={busyAction !== null}
                onClick={() => void handleRetryConsolidate()}
              >
                {busyAction === "consolidate" ? (
                  <Loader2Icon className="size-3 animate-spin" aria-hidden="true" />
                ) : (
                  <MergeIcon className="size-3" aria-hidden="true" />
                )}
                Retry merge
              </Button>
            ) : null}
            <Button size="xs" variant="outline" onClick={() => onOpenSideBySide(council.id)}>
              <Columns2Icon className="size-3" aria-hidden="true" />
              Side by side
            </Button>
            <Tooltip>
              <TooltipTrigger
                render={
                  <Button
                    size="icon-xs"
                    variant="ghost"
                    aria-label="Dismiss council banner"
                    onClick={() =>
                      setDismissedIds((prev) => {
                        const next = new Set(prev);
                        next.add(council.id);
                        return next;
                      })
                    }
                  />
                }
              >
                <XIcon className="size-3" aria-hidden="true" />
              </TooltipTrigger>
              <TooltipPopup side="bottom">Hide banner</TooltipPopup>
            </Tooltip>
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
      </div>
    </div>
  );
});
