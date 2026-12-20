import { isThreadWorking } from "@t3tools/client-runtime/state/thread-inbox";
import { threadRuntimeHasActiveWork } from "@t3tools/client-runtime/state/thread-execution";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import type { CouncilMember } from "@t3tools/contracts";

export type CouncilMemberLiveStatus =
  | "working"
  | "waiting"
  | "completed"
  | "failed"
  | "stopped"
  | "pending";

export type CouncilMemberShellStatusInput = Pick<
  EnvironmentThreadShell,
  | "hasActionableProposedPlan"
  | "hasPendingApprovals"
  | "hasPendingUserInput"
  | "interactionMode"
  | "latestRun"
  | "runtime"
>;

/**
 * Resolves an individual council seat's live status directly from its own
 * thread shell so each seat dot updates independently (working -> done /
 * waiting / failed / stopped) instead of staying blue until the whole council
 * finishes.
 */
export function resolveCouncilMemberLiveStatus(
  member: Pick<CouncilMember, "status">,
  shell: CouncilMemberShellStatusInput | null,
  options?: { readonly isRunActive?: boolean },
): CouncilMemberLiveStatus {
  if (shell !== null) {
    if (shell.hasPendingApprovals || shell.hasPendingUserInput) {
      return "waiting";
    }
    if (
      options?.isRunActive ||
      threadRuntimeHasActiveWork(shell.runtime, shell.latestRun) ||
      isThreadWorking(shell)
    ) {
      return "working";
    }
    if (
      shell.latestRun?.status === "failed" ||
      shell.runtime?.status === "failed" ||
      Boolean(shell.runtime?.lastError)
    ) {
      return "failed";
    }
    const terminalStatus = shell.latestRun?.status ?? shell.runtime?.status ?? null;
    if (
      terminalStatus === "interrupted" ||
      terminalStatus === "cancelled" ||
      terminalStatus === "rolled_back"
    ) {
      return "stopped";
    }
    if (member.status === "failed") {
      return "failed";
    }
    if (
      shell.latestRun?.status === "completed" ||
      shell.runtime?.status === "completed" ||
      shell.latestRun?.completedAt != null
    ) {
      return "completed";
    }
    if (member.status === "completed") {
      return "completed";
    }
    return "pending";
  }

  if (options?.isRunActive) {
    return "working";
  }

  switch (member.status) {
    case "failed":
      return "failed";
    case "completed":
      return "completed";
    case "pending":
      return "pending";
    case "active":
      return "working";
  }
}

export function councilMemberLiveDotClass(status: CouncilMemberLiveStatus): string {
  switch (status) {
    case "working":
      return "bg-info";
    case "waiting":
      return "bg-warning";
    case "completed":
      return "bg-success";
    case "failed":
      return "bg-destructive";
    case "stopped":
      return "bg-muted-foreground/60";
    case "pending":
      return "bg-muted-foreground/45";
  }
}

export function councilMemberLiveStatusLabel(status: CouncilMemberLiveStatus): string {
  switch (status) {
    case "working":
      return "working";
    case "waiting":
      return "waiting";
    case "completed":
      return "done";
    case "failed":
      return "failed";
    case "stopped":
      return "stopped";
    case "pending":
      return "pending";
  }
}
