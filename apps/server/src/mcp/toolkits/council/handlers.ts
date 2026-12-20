import {
  DEFAULT_COUNCIL_DURATION_MINUTES,
  DEFAULT_COUNCIL_SYNC_INTERVAL_MINUTES,
  OrchestratorMcpFailure,
  type CouncilError,
  type CouncilId,
  type ThreadId,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Ref from "effect/Ref";

import * as CouncilService from "../../../council/CouncilService.ts";
import {
  DispatchModeLimit,
  type DispatchModeRefusal,
} from "../../../orchestration-v2/DispatchModeLimit.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import { assertTargetWithinLimits, readCaller, unavailable } from "../../threadAccess.ts";
import { CouncilToolkit } from "./tools.ts";

const toFailure = (error: CouncilError) =>
  new OrchestratorMcpFailure({
    code:
      error.code === "provider_unavailable" || error.code === "launch_failed"
        ? "orchestration_error"
        : "invalid_request",
    message: error.message,
  });

const escalationDenied = (refusal: DispatchModeRefusal) =>
  new OrchestratorMcpFailure({
    code:
      refusal.mode === "runtime"
        ? "runtime_mode_escalation_denied"
        : "interaction_mode_escalation_denied",
    message: `Thread ${refusal.threadId} now runs in ${refusal.runtimeMode}/${refusal.interactionMode} mode, above this caller's. Its user changed it while this call ran.`,
  });

const assertThreadIdsWithinCallerLimits = (threadIds: ReadonlyArray<ThreadId | null | undefined>) =>
  Effect.gen(function* () {
    const caller = yield* readCaller();
    const seen = new Set<string>();
    for (const threadId of threadIds) {
      if (
        threadId === undefined ||
        threadId === null ||
        threadId === caller.scope.thread?.threadId ||
        seen.has(threadId)
      ) {
        continue;
      }
      seen.add(threadId);
      const target = yield* caller.threads
        .getThreadShell(threadId)
        .pipe(Effect.mapError(unavailable));
      if (target !== null && target.deletedAt === null) {
        yield* assertTargetWithinLimits(caller.limits, target);
      }
    }
    return caller;
  });

const withCouncilCallerLimits = <A>(
  councilId: CouncilId,
  run: (service: CouncilService.CouncilService["Service"]) => Effect.Effect<A, CouncilError>,
) =>
  Effect.gen(function* () {
    const service = yield* CouncilService.CouncilService;
    const { council } = yield* service.get({ councilId }).pipe(Effect.mapError(toFailure));
    const caller = yield* assertThreadIdsWithinCallerLimits(
      council === null
        ? []
        : [council.parentThreadId, ...council.members.map((member) => member.threadId)],
    );
    const refused = yield* Ref.make<DispatchModeRefusal | undefined>(undefined);
    return yield* run(service).pipe(
      Effect.mapError(toFailure),
      Effect.provideService(DispatchModeLimit, { ...caller.limits, refused }),
      Effect.catch((error) =>
        Effect.flatMap(Ref.get(refused), (refusal) =>
          Effect.fail(refusal === undefined ? error : escalationDenied(refusal)),
        ),
      ),
    );
  });

export const layer = McpToolAccess.toLayer(CouncilToolkit, {
  council_list: McpToolAccess.reads(() =>
    Effect.flatMap(CouncilService.CouncilService, (service) =>
      service.list().pipe(Effect.mapError(toFailure)),
    ),
  ),
  council_get: McpToolAccess.reads((input) =>
    Effect.flatMap(CouncilService.CouncilService, (service) =>
      service.get(input).pipe(Effect.mapError(toFailure)),
    ),
  ),
  council_start: McpToolAccess.startsThreads(
    () => ({}),
    (input, modes) =>
      Effect.gen(function* () {
        const caller = yield* readCaller();
        const service = yield* CouncilService.CouncilService;
        const parentThreadId = input.parentThreadId ?? caller.scope.thread?.threadId;
        if (parentThreadId !== undefined) {
          yield* assertThreadIdsWithinCallerLimits([parentThreadId]);
        }
        const durationMinutes =
          input.durationMinutes === undefined
            ? DEFAULT_COUNCIL_DURATION_MINUTES
            : input.durationMinutes;
        const syncIntervalMinutes =
          durationMinutes === null
            ? null
            : (input.syncIntervalMinutes ?? DEFAULT_COUNCIL_SYNC_INTERVAL_MINUTES);
        const refused = yield* Ref.make<DispatchModeRefusal | undefined>(undefined);
        return yield* service
          .start({
            projectId: input.projectId,
            ...(parentThreadId !== undefined ? { parentThreadId } : {}),
            ...(input.createNew === true ? { createNew: true } : {}),
            prompt: input.prompt,
            ...(input.title ? { title: input.title } : {}),
            ...(input.additionalInstructions !== undefined
              ? { additionalInstructions: input.additionalInstructions }
              : {}),
            runtimeMode: modes.runtimeMode,
            interactionMode: modes.interactionMode,
            workspaceStrategy: { type: "root" },
            durationMinutes,
            syncIntervalMinutes,
          })
          .pipe(
            Effect.mapError(toFailure),
            Effect.provideService(DispatchModeLimit, { ...caller.limits, refused }),
            Effect.catch((error) =>
              Effect.flatMap(Ref.get(refused), (refusal) =>
                Effect.fail(refusal === undefined ? error : escalationDenied(refusal)),
              ),
            ),
          );
      }),
  ),
  council_sync_now: McpToolAccess.writes((input) =>
    withCouncilCallerLimits(input.councilId, (service) => service.syncNow(input)),
  ),
  council_finalize: McpToolAccess.writes((input) =>
    withCouncilCallerLimits(input.councilId, (service) => service.finalize(input)),
  ),
  council_consolidate: McpToolAccess.writes((input) =>
    withCouncilCallerLimits(input.councilId, (service) => service.consolidate(input)),
  ),
  council_stop: McpToolAccess.writes((input) =>
    withCouncilCallerLimits(input.councilId, (service) => service.stop(input)),
  ),
  council_broadcast: McpToolAccess.writes((input) =>
    withCouncilCallerLimits(input.councilId, (service) => service.broadcast(input)),
  ),
  council_settle: McpToolAccess.writes((input) =>
    withCouncilCallerLimits(input.councilId, (service) => service.settle(input)),
  ),
  council_unsettle: McpToolAccess.writes((input) =>
    withCouncilCallerLimits(input.councilId, (service) => service.unsettle(input)),
  ),
  council_archive: McpToolAccess.writes((input) =>
    withCouncilCallerLimits(input.councilId, (service) => service.archive(input)),
  ),
  council_unarchive: McpToolAccess.writes((input) =>
    withCouncilCallerLimits(input.councilId, (service) => service.unarchive(input)),
  ),
});
