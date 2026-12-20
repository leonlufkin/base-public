import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import type { CouncilMember, CouncilSession, EnvironmentId } from "@t3tools/contracts";
import { formatCouncilRemaining, formatCouncilSeatLabel } from "@t3tools/shared/council";
import {
  CheckIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  ClockIcon,
  Columns2Icon,
  Loader2Icon,
  RefreshCwIcon,
  Undo2Icon,
  UsersRoundIcon,
} from "lucide-react";
import { Fragment, memo, type MouseEvent, type ReactNode, useEffect, useState } from "react";

import { cn } from "~/lib/utils";
import { useCouncilActions } from "~/state/councils";
import { CouncilMemberDot, CouncilMemberStatusText } from "../chat/CouncilMemberDot";
import { toastManager } from "../ui/toast";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";

export const SidebarCouncilGroup = memo(function SidebarCouncilGroup(props: {
  environmentId: EnvironmentId;
  council: CouncilSession;
  hasActiveRouteMember: boolean;
  nested?: boolean;
  onOpenSideBySide?: (() => void) | undefined;
  onSettle?: (() => void) | undefined;
  onUnsettle?: (() => void) | undefined;
  onContextMenu?: ((event: MouseEvent<HTMLDivElement>) => void) | undefined;
  memberRows: ReadonlyArray<{
    readonly member: CouncilMember;
    readonly threadKey: string;
    readonly node: ReactNode;
  }>;
}) {
  const {
    council,
    environmentId,
    hasActiveRouteMember,
    nested = false,
    onOpenSideBySide,
    onSettle,
    onUnsettle,
    onContextMenu,
    memberRows,
  } = props;
  const [collapsed, setCollapsed] = useState(true);
  const [nowMs, setNowMs] = useState(() => Date.now());
  const [syncingNow, setSyncingNow] = useState(false);
  const actions = useCouncilActions();

  const isSettled = council.settledAt !== null;
  const isRunningStage =
    !isSettled &&
    (council.status === "running" ||
      council.status === "syncing" ||
      council.status === "finalizing");
  const isActive = !isSettled && (isRunningStage || council.status === "consolidating");

  const expanded = !collapsed || hasActiveRouteMember;

  useEffect(() => {
    if (!isActive || council.endsAt === null) return;
    const timer = window.setInterval(() => setNowMs(Date.now()), 30_000);
    return () => window.clearInterval(timer);
  }, [council.endsAt, isActive]);

  const remaining =
    council.endsAt === null
      ? council.status === "finalizing"
        ? "Syncing"
        : "1 pass"
      : formatCouncilRemaining(council.endsAt, nowMs).replace(/ left$/, "");

  const handleQuickSync = async (event: MouseEvent) => {
    event.stopPropagation();
    if (syncingNow) return;
    setSyncingNow(true);
    try {
      const result = await actions.syncNow({
        environmentId,
        input: { councilId: council.id },
      });
      if (result._tag === "Failure") {
        if (!isAtomCommandInterrupted(result)) {
          const error = squashAtomCommandFailure(result);
          toastManager.add({
            type: "error",
            title: "Council sync failed",
            description: error instanceof Error ? error.message : String(error),
          });
        }
        return;
      }
    } finally {
      setSyncingNow(false);
    }
  };

  const syncSummary = `${council.syncCount} ${council.syncCount === 1 ? "sync" : "syncs"}`;
  const summaryTooltip = `${council.title} · ${council.members.map((m) => formatCouncilSeatLabel(m.label)).join(" · ")} (${syncSummary})`;
  const hasSettlementAction = isSettled ? onUnsettle !== undefined : onSettle !== undefined;

  return (
    <div
      data-sidebar-council-group="true"
      data-council-id={council.id}
      data-council-nested={nested ? "true" : "false"}
      data-council-settled={isSettled ? "true" : "false"}
      className={cn(
        "rounded-md border transition-colors",
        nested ? "-mt-1 mb-0.5 ml-1.5 border-l-2" : "my-0.5",
        hasActiveRouteMember
          ? "border-primary/35 bg-primary/[0.04]"
          : isSettled
            ? nested
              ? "border-border/35 border-l-border/50 bg-muted/10"
              : "border-border/40 bg-muted/10"
            : nested
              ? "border-border/50 border-l-primary/35 bg-muted/15"
              : "border-border/55 bg-muted/20",
      )}
    >
      <div
        onContextMenu={onContextMenu}
        className="group/sidebar-council relative flex items-center gap-1 px-1.5 py-1"
      >
        <Tooltip>
          <TooltipTrigger
            render={
              <button
                type="button"
                onClick={() => setCollapsed((value) => !value)}
                aria-expanded={expanded}
                className="flex min-w-0 flex-1 items-center gap-1 text-left outline-none focus-visible:ring-2 focus-visible:ring-ring"
              />
            }
          >
            {expanded ? (
              <ChevronDownIcon
                className="size-2.5 shrink-0 text-muted-foreground"
                aria-hidden="true"
              />
            ) : (
              <ChevronRightIcon
                className="size-2.5 shrink-0 text-muted-foreground"
                aria-hidden="true"
              />
            )}
            <UsersRoundIcon
              className={cn(
                "size-3 shrink-0",
                isActive ? "text-primary" : "text-muted-foreground",
                isSettled && "opacity-70",
              )}
              aria-hidden="true"
            />
            <span
              className={cn(
                "min-w-0 flex-1 truncate font-medium text-2xs leading-tight",
                isSettled ? "text-muted-foreground" : "text-foreground/90",
              )}
            >
              {council.title}
            </span>
          </TooltipTrigger>
          <TooltipPopup side="bottom">{summaryTooltip}</TooltipPopup>
        </Tooltip>

        <div className="group/sidebar-council-slot relative flex shrink-0 items-center justify-end gap-0.5">
          <div
            className={cn(
              "flex shrink-0 items-center gap-0.5 transition-opacity",
              hasSettlementAction &&
                "group-has-[:focus-visible]/sidebar-council-slot:pointer-events-none group-has-[:focus-visible]/sidebar-council-slot:opacity-0 group-any-hover/sidebar-council:pointer-events-none group-any-hover/sidebar-council:opacity-0",
            )}
          >
            <Tooltip>
              <TooltipTrigger render={<span className="inline-flex items-center gap-0.5 px-0.5" />}>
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
                ))}{" "}
                · {syncSummary}
              </TooltipPopup>
            </Tooltip>
            {isSettled ? (
              <span className="rounded bg-muted px-1 py-px text-3xs text-muted-foreground leading-none">
                Settled
              </span>
            ) : council.status === "consolidating" ? (
              <span className="inline-flex items-center gap-0.5 rounded bg-info/12 px-1 py-px text-3xs text-info-foreground leading-none">
                <Loader2Icon className="size-2.5 animate-spin" aria-hidden="true" />
                Merging
              </span>
            ) : isRunningStage ? (
              <span className="inline-flex items-center gap-0.5 rounded bg-primary/10 px-1 py-px font-mono text-3xs text-primary leading-none">
                {council.endsAt !== null ? (
                  <ClockIcon className="size-2.5" aria-hidden="true" />
                ) : null}
                {remaining}
              </span>
            ) : (
              <span className="rounded bg-muted px-1 py-px text-3xs text-muted-foreground leading-none">
                {council.status === "completed" ? "Done" : council.status}
              </span>
            )}
            {!hasSettlementAction && onOpenSideBySide ? (
              <Tooltip>
                <TooltipTrigger
                  render={
                    <button
                      type="button"
                      aria-label={`Open ${council.title} side by side with parent chat`}
                      onClick={(event) => {
                        event.stopPropagation();
                        onOpenSideBySide();
                      }}
                      className="inline-flex size-4 items-center justify-center rounded text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
                    />
                  }
                >
                  <Columns2Icon className="size-2.5" aria-hidden="true" />
                </TooltipTrigger>
                <TooltipPopup side="bottom">View side by side with parent chat</TooltipPopup>
              </Tooltip>
            ) : null}
            {!hasSettlementAction && isRunningStage ? (
              <Tooltip>
                <TooltipTrigger
                  render={
                    <button
                      type="button"
                      aria-label={`Sync council ${council.title} now`}
                      disabled={syncingNow}
                      onClick={(event) => void handleQuickSync(event)}
                      className="inline-flex size-4 items-center justify-center rounded text-muted-foreground transition-colors hover:bg-accent hover:text-foreground disabled:opacity-50"
                    />
                  }
                >
                  <RefreshCwIcon
                    className={cn("size-2.5", syncingNow && "animate-spin")}
                    aria-hidden="true"
                  />
                </TooltipTrigger>
                <TooltipPopup side="bottom">Sync council now</TooltipPopup>
              </Tooltip>
            ) : null}
          </div>

          {hasSettlementAction ? (
            <div className="pointer-events-none absolute inset-y-0 right-0 flex items-center gap-0.5 opacity-0 transition-opacity has-[:focus-visible]:pointer-events-auto has-[:focus-visible]:opacity-100 group-any-hover/sidebar-council:pointer-events-auto group-any-hover/sidebar-council:opacity-100">
              {onOpenSideBySide ? (
                <Tooltip>
                  <TooltipTrigger
                    render={
                      <button
                        type="button"
                        aria-label={`Open ${council.title} side by side with parent chat`}
                        onPointerDown={(event) => event.stopPropagation()}
                        onClick={(event) => {
                          event.stopPropagation();
                          onOpenSideBySide();
                        }}
                        className="inline-flex size-4 cursor-pointer items-center justify-center rounded text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
                      />
                    }
                  >
                    <Columns2Icon className="size-2.5" aria-hidden="true" />
                  </TooltipTrigger>
                  <TooltipPopup side="bottom">View side by side with parent chat</TooltipPopup>
                </Tooltip>
              ) : null}
              {isRunningStage ? (
                <Tooltip>
                  <TooltipTrigger
                    render={
                      <button
                        type="button"
                        aria-label={`Sync council ${council.title} now`}
                        disabled={syncingNow}
                        onPointerDown={(event) => event.stopPropagation()}
                        onClick={(event) => void handleQuickSync(event)}
                        className="inline-flex size-4 cursor-pointer items-center justify-center rounded text-muted-foreground transition-colors hover:bg-accent hover:text-foreground disabled:opacity-50"
                      />
                    }
                  >
                    <RefreshCwIcon
                      className={cn("size-2.5", syncingNow && "animate-spin")}
                      aria-hidden="true"
                    />
                  </TooltipTrigger>
                  <TooltipPopup side="bottom">Sync council now</TooltipPopup>
                </Tooltip>
              ) : null}
              {isSettled && onUnsettle ? (
                <Tooltip>
                  <TooltipTrigger
                    render={
                      <button
                        type="button"
                        data-council-unsettle-button="true"
                        aria-label={`Un-settle council ${council.title}`}
                        onPointerDown={(event) => event.stopPropagation()}
                        onClick={(event) => {
                          event.stopPropagation();
                          onUnsettle();
                        }}
                        className="inline-flex cursor-pointer items-center gap-0.5 rounded px-1 py-0.5 text-2xs text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
                      />
                    }
                  >
                    <Undo2Icon className="size-3" aria-hidden="true" />
                    Un-settle
                  </TooltipTrigger>
                  <TooltipPopup side="top">Un-settle council</TooltipPopup>
                </Tooltip>
              ) : !isSettled && onSettle ? (
                <Tooltip>
                  <TooltipTrigger
                    render={
                      <button
                        type="button"
                        data-council-settle-button="true"
                        aria-label={`Settle council ${council.title}`}
                        onPointerDown={(event) => event.stopPropagation()}
                        onClick={(event) => {
                          event.stopPropagation();
                          onSettle();
                        }}
                        className="inline-flex cursor-pointer items-center gap-0.5 rounded px-1 py-0.5 text-2xs text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
                      />
                    }
                  >
                    <CheckIcon className="size-3" aria-hidden="true" />
                    Settle
                  </TooltipTrigger>
                  <TooltipPopup side="top">Settle council</TooltipPopup>
                </Tooltip>
              ) : null}
            </div>
          ) : null}
        </div>
      </div>

      {expanded ? (
        <div className="flex flex-col gap-px border-t border-border/40 px-0.5 py-0.5">
          {memberRows.map((entry) => (
            <div key={entry.threadKey} className="relative flex min-w-0 items-center">
              <div className="min-w-0 flex-1">{entry.node}</div>
            </div>
          ))}
        </div>
      ) : null}
    </div>
  );
});
