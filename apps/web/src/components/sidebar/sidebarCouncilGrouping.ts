import type { CouncilMember, CouncilSession, EnvironmentId, ThreadId } from "@t3tools/contracts";

import {
  councilThreadKey,
  type ScopedCouncilSession,
  type ThreadCouncilMembership,
} from "../../state/councils";

export function isCouncilWorkingStatus(status: CouncilSession["status"]): boolean {
  return (
    status === "running" ||
    status === "syncing" ||
    status === "finalizing" ||
    status === "consolidating"
  );
}

/**
 * Returns true only when an unsettled council was explicitly detached by the
 * user (e.g., manually un-settled or reopened via broadcast) while its parent
 * thread stayed settled at `parentSettledAt`. Without an explicit detachment
 * marker, an unsettled council whose parent is settled follows the parent into
 * Settled so optimistic parent settlement and legacy/remote servers never
 * briefly or permanently orphan the council in Active.
 */
export function isCouncilDetachedFromSettledParent(
  council: Pick<CouncilSession, "settledAt" | "detachedFromParentSettledAt"> | null | undefined,
  parentSettledAt?: string | null,
): boolean {
  if (!council || council.settledAt !== null) return false;
  if (council.detachedFromParentSettledAt == null) return false;
  if (parentSettledAt == null) return true;
  return council.detachedFromParentSettledAt === parentSettledAt;
}

/**
 * Returns the set of scoped thread keys (`environmentId:threadId`) that belong
 * in the Working section because of council activity:
 * - If an unsettled, unarchived council is active (running/syncing/finalizing/
 *   consolidating) OR any of its member threads is working, BOTH the parent
 *   thread and all member threads belong in Working (even when the parent
 *   thread itself is idle).
 * - If a parent thread is already in Working (directly or via another active
 *   council), all of its attached unsettled council member threads stay in
 *   Working with it so they never detach into Active while the Working shelf is
 *   collapsed. Settled or archived councils stay out of Working.
 */
export function resolveWorkingCouncilThreadKeys<
  TThread extends { readonly environmentId: EnvironmentId; readonly id: ThreadId },
>(
  councils: ReadonlyArray<ScopedCouncilSession>,
  threads: ReadonlyArray<TThread>,
  isThreadWorking: (thread: TThread) => boolean,
): ReadonlySet<string> {
  if (councils.length === 0) return new Set();

  const threadByKey = new Map<string, TThread>();
  for (const thread of threads) {
    threadByKey.set(councilThreadKey(thread.environmentId, thread.id), thread);
  }

  const workingKeys = new Set<string>();
  const workingParentKeys = new Set<string>();

  for (const { environmentId, council } of councils) {
    if (council.settledAt !== null || council.archivedAt !== null) {
      continue;
    }
    const parentKey =
      council.parentThreadId !== null
        ? councilThreadKey(environmentId, council.parentThreadId)
        : null;
    const parentThread = parentKey !== null ? threadByKey.get(parentKey) : undefined;
    const parentWorking = parentThread !== undefined && isThreadWorking(parentThread);
    const councilWorking =
      isCouncilWorkingStatus(council.status) ||
      council.members.some((member) => {
        const memberThread = threadByKey.get(councilThreadKey(environmentId, member.threadId));
        return memberThread !== undefined && isThreadWorking(memberThread);
      });

    if (councilWorking) {
      if (parentKey !== null) {
        workingKeys.add(parentKey);
        workingParentKeys.add(parentKey);
      }
      for (const member of council.members) {
        workingKeys.add(councilThreadKey(environmentId, member.threadId));
      }
    } else if (parentWorking && parentKey !== null) {
      workingParentKeys.add(parentKey);
      for (const member of council.members) {
        workingKeys.add(councilThreadKey(environmentId, member.threadId));
      }
    }
  }

  // Second pass: if a parent thread is moving to Working (e.g. via one active
  // council), keep any unsettled sibling councils under that same parent together with it.
  if (workingParentKeys.size > 0) {
    for (const { environmentId, council } of councils) {
      if (council.settledAt !== null || council.archivedAt !== null) continue;
      if (council.parentThreadId === null) continue;
      const parentKey = councilThreadKey(environmentId, council.parentThreadId);
      if (!workingParentKeys.has(parentKey)) continue;
      for (const member of council.members) {
        workingKeys.add(councilThreadKey(environmentId, member.threadId));
      }
    }
  }

  return workingKeys;
}

/**
 * When the Working shelf is collapsed, only the active route's chat stays
 * visible inside it. If the active route is either a council's parent thread
 * or one of its member threads, include the parent + all member threads from
 * that council that are in `workingThreads` so the grouped council card stays
 * anchored cleanly.
 */
export function selectCollapsedWorkingThreadsWithCouncils<
  TThread extends { readonly environmentId: EnvironmentId; readonly id: ThreadId },
>(
  workingThreads: ReadonlyArray<TThread>,
  routeThreadKey: string | null,
  councils: ReadonlyArray<ScopedCouncilSession>,
): ReadonlyArray<TThread> {
  if (routeThreadKey === null || workingThreads.length === 0) return [];
  const hasRoute = workingThreads.some(
    (thread) => councilThreadKey(thread.environmentId, thread.id) === routeThreadKey,
  );
  if (!hasRoute) return [];

  const includeKeys = new Set<string>([routeThreadKey]);
  for (const { environmentId, council } of councils) {
    if (council.settledAt !== null || council.archivedAt !== null) continue;
    const parentKey =
      council.parentThreadId !== null
        ? councilThreadKey(environmentId, council.parentThreadId)
        : null;
    const matchesParent = parentKey === routeThreadKey;
    const matchesMember = council.members.some(
      (member) => councilThreadKey(environmentId, member.threadId) === routeThreadKey,
    );
    if (!matchesParent && !matchesMember) continue;
    if (parentKey !== null) includeKeys.add(parentKey);
    for (const member of council.members) {
      includeKeys.add(councilThreadKey(environmentId, member.threadId));
    }
  }

  return workingThreads.filter((thread) =>
    includeKeys.has(councilThreadKey(thread.environmentId, thread.id)),
  );
}

/**
 * Counts top-level chats in a sidebar section so a parent chat with attached
 * council member threads counts as 1 chat rather than 1 + N seats, and a
 * standalone council counts as 1 item rather than N seats.
 */
export function countSidebarCouncilGroupedThreads<
  TThread extends { readonly environmentId: EnvironmentId; readonly id: ThreadId },
>(
  threads: ReadonlyArray<TThread>,
  councilMemberLookup: ReadonlyMap<string, ThreadCouncilMembership>,
): number {
  if (councilMemberLookup.size === 0) return threads.length;
  const keys = new Set<string>();
  for (const thread of threads) {
    keys.add(councilThreadKey(thread.environmentId, thread.id));
  }
  let count = 0;
  const countedStandaloneCouncils = new Set<string>();
  for (const thread of threads) {
    const key = councilThreadKey(thread.environmentId, thread.id);
    const membership = councilMemberLookup.get(key);
    if (!membership) {
      count += 1;
      continue;
    }
    const parentKey =
      membership.council.parentThreadId !== null
        ? councilThreadKey(membership.environmentId, membership.council.parentThreadId)
        : null;
    if (parentKey !== null && keys.has(parentKey) && !councilMemberLookup.has(parentKey)) {
      // Anchored under a visible parent thread in the same section.
      continue;
    }
    const councilKey = `${membership.environmentId}:${membership.council.id}`;
    if (!countedStandaloneCouncils.has(councilKey)) {
      countedStandaloneCouncils.add(councilKey);
      count += 1;
    }
  }
  return count;
}

export interface SidebarThreadListItem<TSection extends string> {
  readonly kind: "thread";
  readonly key: string;
  readonly section: TSection;
}

export interface GroupedSidebarCouncilItem<TSection extends string> {
  readonly kind: "council";
  readonly councilKey: string;
  readonly environmentId: EnvironmentId;
  readonly council: CouncilSession;
  readonly section: TSection;
  readonly memberEntries: ReadonlyArray<{
    readonly member: CouncilMember;
    readonly threadKey: string;
    readonly section: TSection;
  }>;
}

export interface GroupedSidebarThreadItem<
  TSection extends string,
> extends SidebarThreadListItem<TSection> {
  readonly attachedCouncils?: ReadonlyArray<GroupedSidebarCouncilItem<TSection>>;
}

export type GroupedSidebarItem<TSection extends string, TMarker> =
  | { readonly kind: "marker"; readonly item: TMarker }
  | GroupedSidebarThreadItem<TSection>
  | GroupedSidebarCouncilItem<TSection>;

function isThreadItem<TSection extends string, TMarker extends { readonly kind: string }>(
  item: SidebarThreadListItem<TSection> | TMarker,
): item is SidebarThreadListItem<TSection> {
  return item.kind === "thread";
}

/**
 * Groups visible council member threads into logical Council cards:
 * - When a council's `parentThreadId` is also visible in a compatible sidebar
 *   section, the council is anchored directly beneath its parent thread row.
 * - A settled council only nests beneath its parent when the parent is also in
 *   the `settled` (or `hidden`) section; when the parent is still active, the
 *   settled council detaches into a standalone card in the Settled shelf.
 * - An unsettled council only detaches from a `settled` parent when its member
 *   threads are in an active section (explicitly detached); when they are
 *   placed in `settled` alongside the parent, it stays nested beneath it.
 * - When a council has no `parentThreadId` (legacy) or its parent thread is not
 *   visible in a compatible section, the council falls back to a standalone
 *   group card positioned at its first visible member.
 * Seat order inside each council group is preserved.
 */
export function groupSidebarItemsWithCouncils<
  TSection extends string,
  TMarker extends { readonly kind: string },
>(
  items: ReadonlyArray<SidebarThreadListItem<TSection> | TMarker>,
  councilMemberLookup: ReadonlyMap<string, ThreadCouncilMembership>,
): GroupedSidebarItem<TSection, TMarker>[] {
  if (councilMemberLookup.size === 0) {
    return items.map((item) => (isThreadItem(item) ? item : { kind: "marker" as const, item }));
  }

  const visibleThreadSectionByKey = new Map<string, TSection>();
  const visibleMemberSectionsByCouncil = new Map<string, Map<string, TSection>>();
  const councilMetaByKey = new Map<
    string,
    {
      readonly environmentId: EnvironmentId;
      readonly council: CouncilSession;
      readonly firstMemberSection: TSection;
    }
  >();

  for (const item of items) {
    if (!isThreadItem(item)) continue;
    visibleThreadSectionByKey.set(item.key, item.section);
    const membership = councilMemberLookup.get(item.key);
    if (!membership) continue;
    const councilKey = `${membership.environmentId}:${membership.council.id}`;
    let sectionMap = visibleMemberSectionsByCouncil.get(councilKey);
    if (!sectionMap) {
      sectionMap = new Map();
      visibleMemberSectionsByCouncil.set(councilKey, sectionMap);
      councilMetaByKey.set(councilKey, {
        environmentId: membership.environmentId,
        council: membership.council,
        firstMemberSection: item.section,
      });
    }
    sectionMap.set(item.key, item.section);
  }

  const buildCouncilItem = (councilKey: string): GroupedSidebarCouncilItem<TSection> | null => {
    const meta = councilMetaByKey.get(councilKey);
    const visibleSections = visibleMemberSectionsByCouncil.get(councilKey);
    if (!meta || !visibleSections) return null;
    const memberEntries = meta.council.members
      .map((member) => {
        const threadKey = councilThreadKey(meta.environmentId, member.threadId);
        const section = visibleSections.get(threadKey);
        return section ? { member, threadKey, section } : null;
      })
      .filter((entry): entry is NonNullable<typeof entry> => entry !== null);
    if (memberEntries.length === 0) return null;
    return {
      kind: "council",
      councilKey,
      environmentId: meta.environmentId,
      council: meta.council,
      section: meta.firstMemberSection,
      memberEntries,
    };
  };

  // Identify councils that can anchor beneath a visible parent thread row.
  const anchoredCouncilKeys = new Set<string>();
  const attachedCouncilsByParentKey = new Map<string, GroupedSidebarCouncilItem<TSection>[]>();
  for (const [councilKey, meta] of councilMetaByKey) {
    if (meta.council.parentThreadId === null) continue;
    const parentKey = councilThreadKey(meta.environmentId, meta.council.parentThreadId);
    const parentSection = visibleThreadSectionByKey.get(parentKey);
    // Avoid self-anchoring if a parent somehow appeared as a member of its own council.
    if (parentSection === undefined || councilMemberLookup.has(parentKey)) continue;
    const isCouncilSettled = meta.council.settledAt !== null;
    if (isCouncilSettled && parentSection !== "settled" && parentSection !== "hidden") {
      continue;
    }
    if (!isCouncilSettled && parentSection === "settled" && meta.firstMemberSection !== "settled") {
      continue;
    }
    const councilItem = buildCouncilItem(councilKey);
    if (!councilItem) continue;
    anchoredCouncilKeys.add(councilKey);
    const existing = attachedCouncilsByParentKey.get(parentKey);
    if (existing) {
      existing.push(councilItem);
    } else {
      attachedCouncilsByParentKey.set(parentKey, [councilItem]);
    }
  }

  // Keep multiple councils under the same parent in newest-updated order.
  for (const list of attachedCouncilsByParentKey.values()) {
    if (list.length > 1) {
      list.sort((left, right) => right.council.updatedAt.localeCompare(left.council.updatedAt));
    }
  }

  const emittedStandaloneCouncils = new Set<string>();
  const result: GroupedSidebarItem<TSection, TMarker>[] = [];

  for (const item of items) {
    if (!isThreadItem(item)) {
      result.push({ kind: "marker", item });
      continue;
    }
    const membership = councilMemberLookup.get(item.key);
    if (!membership) {
      const attachedCouncils = attachedCouncilsByParentKey.get(item.key);
      if (attachedCouncils && attachedCouncils.length > 0) {
        result.push({ ...item, attachedCouncils });
      } else {
        result.push(item);
      }
      continue;
    }
    const councilKey = `${membership.environmentId}:${membership.council.id}`;
    if (anchoredCouncilKeys.has(councilKey)) {
      // Rendered nested beneath its visible parent thread row.
      continue;
    }
    if (emittedStandaloneCouncils.has(councilKey)) {
      continue;
    }
    emittedStandaloneCouncils.add(councilKey);

    const councilItem = buildCouncilItem(councilKey);
    if (!councilItem) {
      result.push(item);
      continue;
    }
    result.push(councilItem);
  }

  return result;
}
