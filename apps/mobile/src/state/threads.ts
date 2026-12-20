import { useAtomValue } from "@effect/atom-react";
import {
  createCrossEnvironmentThreadContextResolver,
  hasUnresolvedCrossEnvironmentThreadContexts,
  withResolvedCrossEnvironmentContext,
} from "@t3tools/client-runtime/cross-environment-thread-context";
import {
  createEnvironmentThreadDetailAtoms,
  createEnvironmentThreadShellAtoms,
  createEnvironmentThreadStateAtoms,
  EMPTY_ENVIRONMENT_THREAD_STATE,
  type EnvironmentThreadState,
  createThreadEnvironmentAtoms,
} from "@t3tools/client-runtime/state/threads";
import type { EnvironmentId, OrchestrationMessageContext, ThreadId } from "@t3tools/contracts";
import * as Cause from "effect/Cause";
import * as Option from "effect/Option";
import { AsyncResult, Atom } from "effect/reactivity";

import { environmentCatalog } from "../connection/catalog";
import { connectionAtomRuntime } from "../connection/runtime";
import { appAtomRegistry } from "./atom-registry";
import { environmentSnapshotAtom } from "./shell";

export const threadEnvironment = createThreadEnvironmentAtoms(
  connectionAtomRuntime,
  environmentSnapshotAtom,
);
export const resolveCrossEnvironmentThreadContexts =
  createCrossEnvironmentThreadContextResolver(connectionAtomRuntime);

/**
 * Resolves any cross-device thread references in a message context by fetching their transcripts
 * from their owning environments. Same-environment references pass through untouched.
 */
export async function resolveCrossEnvironmentMessageContext(
  targetEnvironmentId: EnvironmentId,
  context: OrchestrationMessageContext | undefined,
): Promise<OrchestrationMessageContext | undefined> {
  if (
    context === undefined ||
    !hasUnresolvedCrossEnvironmentThreadContexts(targetEnvironmentId, context.records)
  ) {
    return context;
  }
  const result = await resolveCrossEnvironmentThreadContexts.run(appAtomRegistry, {
    targetEnvironmentId,
    records: context.records,
  });
  if (result._tag === "Failure") {
    const squashed = Cause.squash(result.cause);
    const message =
      squashed instanceof Error
        ? squashed.message
        : "Could not load referenced thread from its device.";
    throw new Error(message);
  }
  return withResolvedCrossEnvironmentContext(context, result.value);
}

export const environmentThreads = createEnvironmentThreadStateAtoms(connectionAtomRuntime);
export const environmentThreadDetails = createEnvironmentThreadDetailAtoms(
  environmentThreads.stateAtom,
);
export const environmentThreadShells = createEnvironmentThreadShellAtoms({
  catalogValueAtom: environmentCatalog.catalogValueAtom,
  snapshotAtom: threadEnvironment.snapshotAtom,
});

const EMPTY_THREAD_STATE_ATOM = Atom.make(AsyncResult.success(EMPTY_ENVIRONMENT_THREAD_STATE)).pipe(
  Atom.withLabel("mobile-environment-thread:empty"),
);

export function useEnvironmentThread(
  environmentId: EnvironmentId | null,
  threadId: ThreadId | null,
): EnvironmentThreadState {
  const result = useAtomValue(
    environmentId !== null && threadId !== null
      ? environmentThreads.stateAtom(environmentId, threadId)
      : EMPTY_THREAD_STATE_ATOM,
  );
  const state = Option.getOrElse(
    AsyncResult.value(result),
    () => EMPTY_ENVIRONMENT_THREAD_STATE,
  ) as EnvironmentThreadState;
  return state;
}
