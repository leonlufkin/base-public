import { useAtomValue } from "@effect/atom-react";
import type { CouncilMember, CouncilSession, EnvironmentId, ThreadId } from "@t3tools/contracts";
import { AsyncResult, Atom } from "effect/reactivity";
import { useMemo } from "react";

import { baseEnvironment } from "./base";
import { useBaseSurfaceEnvironmentIds } from "./baseSurfaces";
import { useAtomCommand } from "./use-atom-command";

export interface ScopedCouncilSession {
  readonly environmentId: EnvironmentId;
  readonly council: CouncilSession;
}

export interface ThreadCouncilMembership {
  readonly environmentId: EnvironmentId;
  readonly council: CouncilSession;
  readonly member: CouncilMember;
}

const EMPTY_SCOPED_COUNCILS: ReadonlyArray<ScopedCouncilSession> = [];
const EMPTY_COUNCILS_ATOM = Atom.make<ReadonlyArray<ScopedCouncilSession>>(EMPTY_SCOPED_COUNCILS);
const councilsAtomCache = new Map<string, Atom.Atom<ReadonlyArray<ScopedCouncilSession>>>();

function getCouncilsAtom(
  environmentIds: ReadonlyArray<EnvironmentId>,
): Atom.Atom<ReadonlyArray<ScopedCouncilSession>> {
  if (environmentIds.length === 0) {
    return EMPTY_COUNCILS_ATOM;
  }
  const key = environmentIds.join("\0");
  const cached = councilsAtomCache.get(key);
  if (cached !== undefined) {
    return cached;
  }
  const idsSnapshot = [...environmentIds];
  const atom = Atom.make((get) => {
    const collected: ScopedCouncilSession[] = [];
    for (const environmentId of idsSnapshot) {
      const result = get(baseEnvironment.council.list({ environmentId, input: {} }));
      if (AsyncResult.isSuccess(result)) {
        for (const council of result.value.councils) {
          collected.push({ environmentId, council });
        }
      }
    }
    if (collected.length === 0) {
      return EMPTY_SCOPED_COUNCILS;
    }
    collected.sort((left, right) => right.council.updatedAt.localeCompare(left.council.updatedAt));
    return collected;
  });
  if (councilsAtomCache.size >= 32) {
    councilsAtomCache.clear();
  }
  councilsAtomCache.set(key, atom);
  return atom;
}

export function councilThreadKey(environmentId: EnvironmentId, threadId: ThreadId): string {
  return `${environmentId}:${threadId}`;
}

export function useCouncils(): ReadonlyArray<ScopedCouncilSession> {
  const environmentIds = useBaseSurfaceEnvironmentIds("council");
  const councilsAtom = useMemo(() => getCouncilsAtom(environmentIds), [environmentIds]);
  return useAtomValue(councilsAtom);
}

export function useCouncilMemberLookup(): ReadonlyMap<string, ThreadCouncilMembership> {
  const councils = useCouncils();
  return useMemo(() => {
    const map = new Map<string, ThreadCouncilMembership>();
    for (const entry of councils) {
      for (const member of entry.council.members) {
        map.set(councilThreadKey(entry.environmentId, member.threadId), {
          environmentId: entry.environmentId,
          council: entry.council,
          member,
        });
      }
    }
    return map;
  }, [councils]);
}

/**
 * Indexes all unarchived councils attached to each parent thread
 * (`environmentId:parentThreadId`), supporting multiple councils under the same
 * parent conversation.
 */
export function useCouncilsByParentLookup(): ReadonlyMap<
  string,
  ReadonlyArray<ScopedCouncilSession>
> {
  const councils = useCouncils();
  return useMemo(() => {
    const map = new Map<string, ScopedCouncilSession[]>();
    for (const entry of councils) {
      if (entry.council.parentThreadId === null || entry.council.archivedAt !== null) continue;
      const key = councilThreadKey(entry.environmentId, entry.council.parentThreadId);
      const list = map.get(key);
      if (list) {
        list.push(entry);
      } else {
        map.set(key, [entry]);
      }
    }
    return map;
  }, [councils]);
}

export function useCouncilForThread(
  ref: { readonly environmentId: EnvironmentId; readonly threadId: ThreadId } | null,
): ThreadCouncilMembership | null {
  const lookup = useCouncilMemberLookup();
  return useMemo(() => {
    if (!ref) return null;
    return lookup.get(councilThreadKey(ref.environmentId, ref.threadId)) ?? null;
  }, [lookup, ref]);
}

export function useCouncilsForParentThread(
  ref: { readonly environmentId: EnvironmentId; readonly threadId: ThreadId } | null,
): ReadonlyArray<ScopedCouncilSession> {
  const lookup = useCouncilsByParentLookup();
  return useMemo(() => {
    if (!ref) return EMPTY_SCOPED_COUNCILS;
    return lookup.get(councilThreadKey(ref.environmentId, ref.threadId)) ?? EMPTY_SCOPED_COUNCILS;
  }, [lookup, ref]);
}

export function useCouncilEnvironmentSupported(environmentId: EnvironmentId | null): boolean {
  const supported = useBaseSurfaceEnvironmentIds("council");
  return useMemo(
    () => (environmentId !== null ? supported.includes(environmentId) : false),
    [environmentId, supported],
  );
}

export function useCouncilActions() {
  const start = useAtomCommand(baseEnvironment.council.start, { reportFailure: false });
  const syncNow = useAtomCommand(baseEnvironment.council.syncNow, { reportFailure: false });
  const finalize = useAtomCommand(baseEnvironment.council.finalize, { reportFailure: false });
  const consolidate = useAtomCommand(baseEnvironment.council.consolidate, { reportFailure: false });
  const stop = useAtomCommand(baseEnvironment.council.stop, { reportFailure: false });
  const updateTimer = useAtomCommand(baseEnvironment.council.updateTimer, { reportFailure: false });
  const broadcast = useAtomCommand(baseEnvironment.council.broadcast, { reportFailure: false });
  const settle = useAtomCommand(baseEnvironment.council.settle, { reportFailure: false });
  const unsettle = useAtomCommand(baseEnvironment.council.unsettle, { reportFailure: false });
  const archive = useAtomCommand(baseEnvironment.council.archive, { reportFailure: false });
  const unarchive = useAtomCommand(baseEnvironment.council.unarchive, { reportFailure: false });
  const remove = useAtomCommand(baseEnvironment.council.delete, { reportFailure: false });

  return useMemo(
    () => ({
      start,
      syncNow,
      finalize,
      consolidate,
      stop,
      updateTimer,
      broadcast,
      settle,
      unsettle,
      archive,
      unarchive,
      remove,
    }),
    [
      archive,
      broadcast,
      consolidate,
      finalize,
      remove,
      settle,
      start,
      stop,
      syncNow,
      unarchive,
      unsettle,
      updateTimer,
    ],
  );
}
