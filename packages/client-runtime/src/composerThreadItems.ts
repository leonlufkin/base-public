import type { CouncilId, EnvironmentId, ScopedThreadRef, ThreadId } from "@t3tools/contracts";
import { formatCouncilSeatLabel } from "@t3tools/shared/council";

const COMPOSER_THREAD_RESULT_LIMIT = 5;
const COMPOSER_COUNCIL_RESULT_LIMIT = 4;

export interface ComposerThreadCandidate {
  readonly environmentId: EnvironmentId;
  readonly id: ThreadId;
  readonly title: string;
  readonly updatedAt: string;
  readonly archivedAt: string | null;
}

export interface ComposerThreadItem {
  readonly id: string;
  readonly type: "thread";
  readonly thread: ScopedThreadRef;
  readonly label: string;
  readonly description: string;
  readonly environmentLabel?: string;
}

export interface ComposerCouncilCandidate {
  readonly environmentId: EnvironmentId;
  readonly id: CouncilId;
  readonly title: string;
  readonly updatedAt: string;
  readonly archivedAt: string | null;
  readonly members: ReadonlyArray<{
    readonly seatId: string;
    readonly label: string;
    readonly threadId: ThreadId;
  }>;
}

export interface ComposerCouncilItem {
  readonly id: string;
  readonly type: "council";
  readonly councilId: CouncilId;
  readonly environmentId: EnvironmentId;
  readonly label: string;
  readonly description: string;
  readonly memberThreads: ReadonlyArray<{
    readonly thread: ScopedThreadRef;
    readonly label: string;
  }>;
  readonly environmentLabel?: string;
}

/**
 * Councils the `@` picker offers as logical groups alongside individual threads.
 * Typing `@council` (or a prefix like `@co` / `@cou`) surfaces all active councils;
 * typing `@council <query>` or part of a council title / seat label narrows to matching councils.
 * Selecting a council attaches all of its member threads together.
 */
export function matchComposerCouncilItems(input: {
  councils: ReadonlyArray<ComposerCouncilCandidate>;
  environmentId: EnvironmentId;
  excludeThreadId: ThreadId | null;
  query: string;
  environmentLabels?: ReadonlyMap<EnvironmentId, string>;
}): ComposerCouncilItem[] {
  const query = input.query.trim().toLowerCase();
  if (query.length === 0) return [];
  const isCouncilPrefix = "council".startsWith(query) && query.length >= 2;
  const isCouncilWithFilter = query.startsWith("council ");
  const isCouncilKeyword = isCouncilPrefix || isCouncilWithFilter;
  const strippedQuery = isCouncilPrefix
    ? ""
    : isCouncilWithFilter
      ? query.slice("council ".length).trim()
      : query;

  return input.councils
    .filter((council) => {
      if (council.archivedAt !== null) return false;
      const eligibleMembers = council.members.filter(
        (member) =>
          !(
            council.environmentId === input.environmentId &&
            member.threadId === input.excludeThreadId
          ),
      );
      if (eligibleMembers.length === 0) return false;
      if (isCouncilKeyword && strippedQuery.length === 0) return true;
      const needle = isCouncilKeyword ? strippedQuery : query;
      if (council.title.toLowerCase().includes(needle)) return true;
      return eligibleMembers.some((member) => member.label.toLowerCase().includes(needle));
    })
    .sort((left, right) => right.updatedAt.localeCompare(left.updatedAt))
    .slice(0, COMPOSER_COUNCIL_RESULT_LIMIT)
    .map((council) => {
      const isCrossEnvironment = council.environmentId !== input.environmentId;
      const environmentLabel = isCrossEnvironment
        ? input.environmentLabels?.get(council.environmentId)?.trim() || undefined
        : undefined;
      const memberThreads = council.members
        .filter(
          (member) =>
            !(
              council.environmentId === input.environmentId &&
              member.threadId === input.excludeThreadId
            ),
        )
        .map((member) => ({
          thread: { environmentId: council.environmentId, threadId: member.threadId },
          label: formatCouncilSeatLabel(member.label),
        }));
      const seatNames = memberThreads.map((member) => member.label).join(", ");
      const baseDescription = `Council · ${memberThreads.length} ${memberThreads.length === 1 ? "thread" : "threads"} (${seatNames})`;
      return {
        id: `council:${council.environmentId}:${council.id}`,
        type: "council",
        councilId: council.id,
        environmentId: council.environmentId,
        label: council.title,
        description: isCrossEnvironment
          ? environmentLabel
            ? `${baseDescription} · ${environmentLabel}`
            : `${baseDescription} · Other device`
          : baseDescription,
        memberThreads,
        ...(environmentLabel ? { environmentLabel } : {}),
      };
    });
}

/**
 * Threads the `@` picker offers next to file paths across all connected devices/environments.
 * Same-environment threads are read via `t3_thread_read`; cross-environment threads carry a
 * client-captured conversation snapshot when sent. A query is required: bare `@` stays a file picker.
 */
export function matchComposerThreadItems(input: {
  shells: ReadonlyArray<ComposerThreadCandidate>;
  environmentId: EnvironmentId;
  excludeThreadId: ThreadId | null;
  query: string;
  environmentLabels?: ReadonlyMap<EnvironmentId, string>;
  councilLabelByThreadKey?: ReadonlyMap<string, string>;
}): ComposerThreadItem[] {
  const query = input.query.trim().toLowerCase();
  if (query.length === 0) return [];
  return input.shells
    .filter(
      (shell) =>
        !(shell.environmentId === input.environmentId && shell.id === input.excludeThreadId) &&
        shell.archivedAt === null &&
        shell.title.toLowerCase().includes(query),
    )
    .sort((left, right) => right.updatedAt.localeCompare(left.updatedAt))
    .slice(0, COMPOSER_THREAD_RESULT_LIMIT)
    .map((shell) => {
      const isCrossEnvironment = shell.environmentId !== input.environmentId;
      const environmentLabel = isCrossEnvironment
        ? input.environmentLabels?.get(shell.environmentId)?.trim() || undefined
        : undefined;
      const councilLabel = input.councilLabelByThreadKey?.get(`${shell.environmentId}:${shell.id}`);
      const baseType = councilLabel ? `Council (${councilLabel})` : "Thread";
      return {
        id: `thread:${shell.environmentId}:${shell.id}`,
        type: "thread",
        thread: { environmentId: shell.environmentId, threadId: shell.id },
        label: shell.title,
        description: isCrossEnvironment
          ? environmentLabel
            ? `${baseType} · ${environmentLabel}`
            : `${baseType} · Other device`
          : baseType,
        ...(environmentLabel ? { environmentLabel } : {}),
      };
    });
}
