import { scopeThreadRef, scopedThreadKey } from "@t3tools/client-runtime/environment";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import { effectiveSnoozed, threadWokeAt } from "@t3tools/client-runtime/state/thread-settled";
import type { EnvironmentId } from "@t3tools/contracts";

import { sortThreads } from "../../lib/threadSort";
import { parseTimestampDate } from "../../timestampFormat";
import {
  filterSidebarV2VisibleThreads,
  hasUnseenCompletion,
  resolveSidebarThreadSection,
  resolveSidebarThreadStatus,
  resolveSidebarV2TopStatus,
  resolveThreadLastVisitedAt,
  type SidebarV2TopStatusKind,
} from "../Sidebar.logic";

/** Rows per group. The sidebar holds the full list; Home shows what fits a glance. */
export const BASE_HOME_AGENT_LIMITS = { attention: 30, running: 30, recent: 12 } as const;

export interface BaseHomeAgentThread {
  readonly key: string;
  readonly thread: EnvironmentThreadShell;
  /** The sidebar row's status for this thread; null is a read, resting thread. */
  readonly status: SidebarV2TopStatusKind | null;
}

export interface BaseHomeAgentGroups {
  /** Waiting on the owner: approvals and questions first, then failures and unread results. */
  readonly attention: ReadonlyArray<BaseHomeAgentThread>;
  readonly running: ReadonlyArray<BaseHomeAgentThread>;
  readonly recent: ReadonlyArray<BaseHomeAgentThread>;
  /** Threads in each group before the row limit, for "and N more". */
  readonly totals: { readonly attention: number; readonly running: number };
}

const ATTENTION_ORDER: Readonly<Record<SidebarV2TopStatusKind, number>> = {
  approval: 0,
  input: 1,
  failed: 2,
  limited: 3,
  woke: 4,
  done: 5,
  working: 6,
  waiting: 6,
};

/**
 * Splits the sidebar's inbox into what Home leads with. Classification is the
 * sidebar's own: the same visibility filter, shelves (snoozed and settled
 * threads stay off Home, as they stay off the inbox) and row status, so a
 * thread never reads one way here and another way in the list beside it.
 */
export function groupBaseHomeAgentThreads(input: {
  readonly threads: ReadonlyArray<EnvironmentThreadShell>;
  readonly capabilities: (
    environmentId: EnvironmentId,
  ) => { readonly threadSettlement?: boolean; readonly threadSnooze?: boolean } | undefined;
  /** Visit times this browser keeps for environments that do not track them. */
  readonly localLastVisitedAtById: Readonly<Record<string, string>>;
  readonly now: string;
}): BaseHomeAgentGroups {
  const attention: BaseHomeAgentThread[] = [];
  const running: BaseHomeAgentThread[] = [];
  const resting: EnvironmentThreadShell[] = [];

  for (const thread of filterSidebarV2VisibleThreads(input.threads, null)) {
    const capabilities = input.capabilities(thread.environmentId);
    const section = resolveSidebarThreadSection({
      snoozed: capabilities?.threadSnooze === true && effectiveSnoozed(thread, { now: input.now }),
      settled: capabilities?.threadSettlement === true && thread.settledOverride === "settled",
      pinned: false,
    });
    if (section !== "active") continue;

    const key = scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id));
    const lastVisitedAt = resolveThreadLastVisitedAt(
      thread.lastVisitedAt,
      input.localLastVisitedAtById[key],
    );
    // A woken thread counts until the owner has opened it since, as its sidebar row does.
    const wokeAt = threadWokeAt(thread, { now: input.now });
    const wokeAtDate = wokeAt === null ? null : parseTimestampDate(wokeAt);
    const lastVisitedDate = lastVisitedAt === undefined ? null : parseTimestampDate(lastVisitedAt);
    const status = resolveSidebarV2TopStatus({
      status: resolveSidebarThreadStatus(thread),
      isUnread: hasUnseenCompletion({ ...thread, lastVisitedAt }),
      isWoke: wokeAtDate !== null && (lastVisitedDate === null || lastVisitedDate < wokeAtDate),
    });

    if (status === null) resting.push(thread);
    else if (status === "working" || status === "waiting") running.push({ key, thread, status });
    else attention.push({ key, thread, status });
  }

  const byRecency = (entries: ReadonlyArray<BaseHomeAgentThread>) => {
    const order = new Map(
      sortThreads(
        entries.map((entry) => entry.thread),
        "updated_at",
      ).map((thread, index) => [thread, index]),
    );
    return entries.toSorted(
      (left, right) => (order.get(left.thread) ?? 0) - (order.get(right.thread) ?? 0),
    );
  };

  return {
    attention: byRecency(attention)
      .toSorted(
        (left, right) =>
          ATTENTION_ORDER[left.status ?? "done"] - ATTENTION_ORDER[right.status ?? "done"],
      )
      .slice(0, BASE_HOME_AGENT_LIMITS.attention),
    running: byRecency(running).slice(0, BASE_HOME_AGENT_LIMITS.running),
    recent: sortThreads(resting, "updated_at")
      .slice(0, BASE_HOME_AGENT_LIMITS.recent)
      .map((thread) => ({
        key: scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id)),
        thread,
        status: null,
      })),
    totals: { attention: attention.length, running: running.length },
  };
}
