import {
  CommandId,
  COUNCIL_SEAT_PRESETS,
  CouncilError,
  CouncilId,
  type CouncilArchiveInput,
  type CouncilArchiveResult,
  type CouncilBroadcastInput,
  type CouncilBroadcastResult,
  type CouncilConsolidateInput,
  type CouncilConsolidateResult,
  type CouncilDeleteInput,
  type CouncilDeleteResult,
  type CouncilFinalizeInput,
  type CouncilFinalizeResult,
  type CouncilGetInput,
  type CouncilGetResult,
  type CouncilListResult,
  type CouncilMember,
  type CouncilSession,
  type CouncilSettleInput,
  type CouncilSettleResult,
  type CouncilStartInput,
  type CouncilStartResult,
  type CouncilStopInput,
  type CouncilStopResult,
  type CouncilSyncNowInput,
  type CouncilSyncNowResult,
  type CouncilUnarchiveInput,
  type CouncilUnarchiveResult,
  type CouncilUnsettleInput,
  type CouncilUnsettleResult,
  type CouncilUpdateTimerInput,
  type CouncilUpdateTimerResult,
  DEFAULT_COUNCIL_SYNC_INTERVAL_MINUTES,
  isProviderReadyForSelection,
  IsoDateTime,
  MessageId,
  type ModelSelection,
  type OrchestrationMessageContext,
  type OrchestrationV2DomainEvent,
  type OrchestrationV2ThreadShell,
  type ProviderInstanceId,
  type ServerProvider,
  ThreadId,
} from "@t3tools/contracts";
import {
  buildCouncilConsolidationPrompt,
  buildCouncilFinalSyncPrompt,
  buildCouncilFollowUpPrompt,
  buildCouncilInitialPrompt,
  buildCouncilSyncPrompt,
  formatCouncilModelLabel,
  formatCouncilSeatLabel,
  resolveCouncilSeatModelSelection,
  resolveDefaultCouncilSeats,
  type CouncilPeerSnapshot,
} from "@t3tools/shared/council";
import { resolveProjectSettings } from "@t3tools/shared/projectSettings";
import * as Cause from "effect/Cause";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as PubSub from "effect/PubSub";
import * as Ref from "effect/Ref";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";

import * as ServerConfig from "../config.ts";
import * as ProjectStore from "../orchestration-v2/ProjectStore.ts";
import { randomUuidV4 } from "../orchestration-v2/RandomUuid.ts";
import * as ThreadLaunchService from "../orchestration-v2/ThreadLaunchService.ts";
import * as ThreadManagementService from "../orchestration-v2/ThreadManagementService.ts";
import * as ProviderRegistry from "../provider/ProviderRegistry.ts";
import * as Scheduler from "../scheduling/Scheduler.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as TextGeneration from "../textGeneration/TextGeneration.ts";
import { customTextGenerationPolicy } from "../textGeneration/TextGenerationPresets.ts";
import { subscribeBeforeSnapshot } from "../utils/subscribeBeforeSnapshot.ts";
import { makeCouncilStore } from "./CouncilStore.ts";

const MAX_PEER_SUMMARY_CHARS = 1_800;
const MAX_CONSOLIDATION_SUMMARY_CHARS = 8_000;
const MAX_PARENT_CONTEXT_CHARS = 2_400;
const MAX_PARENT_CONTEXT_MESSAGES = 6;
const MAX_EXPLICIT_COUNCIL_TITLE_CHARS = 96;
const MAX_AUTO_COUNCIL_TITLE_CHARS = 48;
const LIFECYCLE_RECONCILE_INTERVAL_MS = 60_000;
const DOMAIN_EVENT_STREAM_RETRY_DELAY = "2 seconds";

function councilError(code: CouncilError["code"], message: string): CouncilError {
  return new CouncilError({ code, message });
}

function isoFromMs(ms: number): IsoDateTime {
  return IsoDateTime.make(DateTime.formatIso(DateTime.makeUnsafe(ms)));
}

function formatOptionalDateTimeIso(
  value: DateTime.DateTime | string | null | undefined,
): IsoDateTime | null {
  if (value == null) return null;
  if (typeof value === "string") {
    return IsoDateTime.make(value);
  }
  return IsoDateTime.make(DateTime.formatIso(value));
}

function isThreadShellSettled(shell: {
  readonly settledOverride?: string | null | undefined;
  readonly settledAt?: DateTime.DateTime | string | null | undefined;
}): boolean {
  return shell.settledOverride === "settled" || shell.settledAt != null;
}

function latestIsoDateTime(values: ReadonlyArray<IsoDateTime | null>): IsoDateTime | null {
  let latest: IsoDateTime | null = null;
  for (const value of values) {
    if (value !== null && (latest === null || value.localeCompare(latest) > 0)) {
      latest = value;
    }
  }
  return latest;
}

function areJsonValuesEqual(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (typeof a !== typeof b || a === null || b === null) return false;
  if (Array.isArray(a) || Array.isArray(b)) {
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false;
    return a.every((item, index) => areJsonValuesEqual(item, b[index]));
  }
  if (typeof a === "object" && typeof b === "object") {
    const aRecord = a as Record<string, unknown>;
    const bRecord = b as Record<string, unknown>;
    const aKeys = Object.keys(aRecord);
    const bKeys = Object.keys(bRecord);
    if (aKeys.length !== bKeys.length) return false;
    return aKeys.every(
      (key) => Object.hasOwn(bRecord, key) && areJsonValuesEqual(aRecord[key], bRecord[key]),
    );
  }
  return false;
}

function clampTitleAtWordBoundary(text: string, maxChars: number): string {
  const normalized = text.replace(/\s+/g, " ").trim();
  if (normalized.length <= maxChars) return normalized;
  const slice = normalized.slice(0, maxChars - 1).trimEnd();
  const lastSpace = slice.lastIndexOf(" ");
  const cut = lastSpace >= Math.floor(maxChars * 0.5) ? slice.slice(0, lastSpace).trimEnd() : slice;
  return `${cut}…`;
}

function deriveCouncilTitle(prompt: string, explicitTitle?: string): string {
  if (explicitTitle?.trim()) {
    return clampTitleAtWordBoundary(explicitTitle, MAX_EXPLICIT_COUNCIL_TITLE_CHARS);
  }
  const firstLine =
    prompt
      .replace(/\[([^\]]+)\]\(t3-context:\/\/v1\/[^)]+\)/g, "$1")
      .split(/\r?\n/)
      .map((line) => line.replace(/\s+/g, " ").trim())
      .find((line) => line.length > 0) ?? "Council";
  return clampTitleAtWordBoundary(firstLine, MAX_AUTO_COUNCIL_TITLE_CHARS);
}

function normalizeCouncilSessionLabels(council: CouncilSession): CouncilSession {
  let changed = false;
  const members = council.members.map((member) => {
    const formatted = formatCouncilSeatLabel(member.label);
    if (formatted === member.label) return member;
    changed = true;
    return { ...member, label: formatted };
  });
  return changed ? { ...council, members } : council;
}

function clampSummary(text: string, maxChars: number): string {
  const trimmed = text.trim();
  if (trimmed.length <= maxChars) return trimmed;
  return `${trimmed.slice(0, maxChars - 1).trimEnd()}…`;
}

function computeNextSyncAt(input: {
  readonly baseMs: number;
  readonly endsAtMs: number;
  readonly syncIntervalMinutes: number;
}): IsoDateTime | null {
  const candidateMs = input.baseMs + input.syncIntervalMinutes * 60_000;
  if (candidateMs >= input.endsAtMs) {
    return null;
  }
  return isoFromMs(candidateMs);
}

function sortCouncilsDesc(councils: ReadonlyArray<CouncilSession>): ReadonlyArray<CouncilSession> {
  return [...councils].sort((left, right) => right.createdAt.localeCompare(left.createdAt));
}

function dateTimeToMs(value: DateTime.DateTime | null | undefined): number | null {
  if (!value) return null;
  return DateTime.toEpochMillis(value);
}

function isShellBusy(shell: {
  readonly activeRunId: unknown;
  readonly activityRunStatus?: string | null | undefined;
}): boolean {
  return (
    shell.activeRunId !== null ||
    shell.activityRunStatus === "preparing" ||
    shell.activityRunStatus === "starting" ||
    shell.activityRunStatus === "running" ||
    shell.activityRunStatus === "waiting"
  );
}

const FALLBACK_PROVIDER_ERROR_PATTERN =
  /model not found|set_model|provideradapterturnstarterror|pirpcerror|api_key_expired|api[_\s-]?key|unauthorized|unauthenticated|authentication|auth\b|expired|rate[_\s-]?limit|usage[_\s-]?limit|overloaded|not installed|not configured|unavailable|econnrefused|etimedout|process exited|\b(?:401|403|429|500|502|503|529)\b/i;

function isFallbackWorthyProviderError(
  lastError: string | null | undefined,
  lastErrorClass?: string | null | undefined,
): boolean {
  if (lastErrorClass === "usage_limit") return true;
  if (!lastError) return false;
  return FALLBACK_PROVIDER_ERROR_PATTERN.test(lastError);
}

function isProviderSelectionAvailable(
  providers: ReadonlyArray<ServerProvider>,
  selection: ModelSelection,
): boolean {
  const provider = providers.find((entry) => entry.instanceId === selection.instanceId);
  if (!provider) return false;
  return isProviderReadyForSelection(provider) && provider.enabled;
}

function resolveMemberFallbackQueue(
  member: CouncilMember,
  providers: ReadonlyArray<ServerProvider>,
): ReadonlyArray<ModelSelection> {
  if (member.fallbackModelSelections !== undefined) {
    return member.fallbackModelSelections;
  }
  // Back-compat for councils persisted before fallbackModelSelections existed:
  // infer fallbacks once from the matching preset (excluding the current provider).
  const preset = COUNCIL_SEAT_PRESETS.find((seat) => seat.seatId === member.seatId);
  if (!preset) return [];
  const resolved = resolveCouncilSeatModelSelection(providers, {
    ...preset,
    modelSelection: member.modelSelection,
  });
  return resolved.fallbackSelections.filter(
    (candidate) => candidate.instanceId !== member.modelSelection.instanceId,
  );
}

export class CouncilService extends Context.Service<
  CouncilService,
  {
    readonly list: () => Effect.Effect<CouncilListResult, CouncilError>;
    readonly subscribeList: () => Stream.Stream<CouncilListResult, CouncilError>;
    readonly get: (input: CouncilGetInput) => Effect.Effect<CouncilGetResult, CouncilError>;
    readonly start: (input: CouncilStartInput) => Effect.Effect<CouncilStartResult, CouncilError>;
    readonly syncNow: (
      input: CouncilSyncNowInput,
    ) => Effect.Effect<CouncilSyncNowResult, CouncilError>;
    readonly finalize: (
      input: CouncilFinalizeInput,
    ) => Effect.Effect<CouncilFinalizeResult, CouncilError>;
    readonly consolidate: (
      input: CouncilConsolidateInput,
    ) => Effect.Effect<CouncilConsolidateResult, CouncilError>;
    readonly stop: (input: CouncilStopInput) => Effect.Effect<CouncilStopResult, CouncilError>;
    readonly updateTimer: (
      input: CouncilUpdateTimerInput,
    ) => Effect.Effect<CouncilUpdateTimerResult, CouncilError>;
    readonly broadcast: (
      input: CouncilBroadcastInput,
    ) => Effect.Effect<CouncilBroadcastResult, CouncilError>;
    readonly settle: (
      input: CouncilSettleInput,
    ) => Effect.Effect<CouncilSettleResult, CouncilError>;
    readonly unsettle: (
      input: CouncilUnsettleInput,
    ) => Effect.Effect<CouncilUnsettleResult, CouncilError>;
    readonly archive: (
      input: CouncilArchiveInput,
    ) => Effect.Effect<CouncilArchiveResult, CouncilError>;
    readonly unarchive: (
      input: CouncilUnarchiveInput,
    ) => Effect.Effect<CouncilUnarchiveResult, CouncilError>;
    readonly delete: (
      input: CouncilDeleteInput,
    ) => Effect.Effect<CouncilDeleteResult, CouncilError>;
    /** Advances timers, single-pass syncs, periodic check-in syncs, finalization, and parent consolidation. */
    readonly tick: () => Effect.Effect<void>;
  }
>()("t3/council/CouncilService") {}

export const makeCouncilService = Effect.gen(function* () {
  const config = yield* ServerConfig.ServerConfig;
  const providerRegistry = yield* ProviderRegistry.ProviderRegistry;
  const threadLaunch = yield* ThreadLaunchService.ThreadLaunchService;
  const threadManagement = yield* ThreadManagementService.ThreadManagementService;
  const store = yield* makeCouncilStore(config.stateDir);

  const textGenerationOption = yield* Effect.serviceOption(TextGeneration.TextGeneration);
  const projectStoreOption = yield* Effect.serviceOption(ProjectStore.ProjectStoreV2);
  const serverSettingsOption = yield* Effect.serviceOption(ServerSettings.ServerSettingsService);

  const initialCouncils = (yield* store.load).map(normalizeCouncilSessionLabels);
  const stateRef = yield* Ref.make<ReadonlyMap<CouncilId, CouncilSession>>(
    new Map(initialCouncils.map((council) => [council.id, council])),
  );
  const updates = yield* PubSub.unbounded<CouncilListResult>();
  const mutationLock = yield* Semaphore.make(1);
  const lastLifecycleReconcileMsRef = yield* Ref.make(yield* Clock.currentTimeMillis);

  const snapshotList = Effect.map(Ref.get(stateRef), (map): CouncilListResult => ({
    councils: sortCouncilsDesc(Array.from(map.values())),
  }));

  const persistAndPublish = Effect.gen(function* () {
    const result = yield* snapshotList;
    yield* store.save(result.councils);
    yield* PubSub.publish(updates, result);
    return result;
  });

  const requireCouncil = (councilId: CouncilId) =>
    Effect.flatMap(Ref.get(stateRef), (map) => {
      const existing = map.get(councilId);
      return existing
        ? Effect.succeed(existing)
        : Effect.fail(councilError("not_found", `Council "${councilId}" was not found.`));
    });

  const refreshFailedProviderIfPiOrOmp = (
    failedInstanceId: ProviderInstanceId,
    providers: ReadonlyArray<ServerProvider>,
  ): Effect.Effect<void> => {
    const provider = providers.find((entry) => entry.instanceId === failedInstanceId);
    if (
      (provider?.driver !== "omp" && provider?.driver !== "pi") ||
      typeof providerRegistry.refreshInstance !== "function"
    ) {
      return Effect.void;
    }
    return providerRegistry
      .refreshInstance(failedInstanceId)
      .pipe(Effect.ignore, Effect.forkDetach, Effect.asVoid);
  };

  const cancelQueuedRunsOnThread = Effect.fn("CouncilService.cancelQueuedRunsOnThread")(function* (
    threadId: ThreadId,
    commandPrefix: string,
  ) {
    if (typeof threadManagement.dispatch !== "function") {
      return;
    }
    const records = yield* threadManagement
      .getThreadRecords(threadId, ["runs"])
      .pipe(Effect.orElseSucceed(() => null));
    const runs = Array.isArray(records?.runs) ? records.runs : [];
    for (const run of runs) {
      if (run.status !== "queued") continue;
      const cmdUuid = yield* randomUuidV4;
      yield* threadManagement
        .dispatch({
          type: "queued-run.cancel",
          commandId: CommandId.make(`${commandPrefix}:cancel-queued:${cmdUuid}`),
          threadId,
          runId: run.id,
        })
        .pipe(
          Effect.catchCause((cause) =>
            Effect.logWarning("Council queued run cancellation failed", {
              threadId,
              runId: run.id,
              cause,
            }),
          ),
        );
    }
  });

  const stopMemberThreadWork = Effect.fn("CouncilService.stopMemberThreadWork")(function* (input: {
    readonly council: CouncilSession;
    readonly member: CouncilMember;
    readonly commandPrefix: string;
    readonly reason: string;
  }) {
    yield* cancelQueuedRunsOnThread(input.member.threadId, input.commandPrefix);
    const cmdUuid = yield* randomUuidV4;
    yield* threadManagement
      .interruptThread({
        projectId: input.council.projectId,
        commandId: CommandId.make(`${input.commandPrefix}:${cmdUuid}`),
        threadId: input.member.threadId,
        reason: input.reason,
      })
      .pipe(
        Effect.catchCause((cause) =>
          Effect.logWarning("Council member interrupt failed", {
            councilId: input.council.id,
            threadId: input.member.threadId,
            reason: input.reason,
            cause,
          }),
        ),
      );
  });

  const shouldForceRestartForFinalSync = Effect.fn("CouncilService.shouldForceRestartForFinalSync")(
    function* (member: CouncilMember) {
      const shell = yield* threadManagement
        .getThreadShell(member.threadId)
        .pipe(Effect.orElseSucceed(() => null));
      if (!shell || !isShellBusy(shell)) {
        return false;
      }
      const records = yield* threadManagement
        .getThreadRecords(member.threadId, ["providerSessions"])
        .pipe(Effect.orElseSucceed(() => null));
      const sessions = Array.isArray(records?.providerSessions) ? records.providerSessions : [];
      const activeSession = sessions.findLast(
        (session) => session.providerInstanceId === member.modelSelection.instanceId,
      );
      return activeSession?.capabilities?.turns?.supportsActiveSteering === false;
    },
  );

  const scheduleCouncilTitleGeneration = (input: {
    readonly councilId: CouncilId;
    readonly projectId: CouncilSession["projectId"];
    readonly initialTitle: string;
    readonly prompt: string;
    readonly attachments: ReadonlyArray<import("@t3tools/contracts").ChatAttachment>;
    readonly parentThreadTitle: string | null;
    readonly createdParentThreadId: ThreadId | null;
  }): Effect.Effect<void> => {
    if (
      Option.isNone(textGenerationOption) ||
      Option.isNone(projectStoreOption) ||
      Option.isNone(serverSettingsOption)
    ) {
      return Effect.void;
    }
    const textGeneration = textGenerationOption.value;
    const projectStore = projectStoreOption.value;
    const serverSettings = serverSettingsOption.value;

    const cleanPrompt = input.prompt
      .replace(/\[([^\]]+)\]\(t3-context:\/\/v1\/[^)]+\)/g, "$1")
      .trim();
    if (cleanPrompt.length === 0 && input.attachments.length === 0) {
      return Effect.void;
    }

    return Effect.gen(function* () {
      const project = yield* projectStore.get(input.projectId);
      if (Option.isNone(project)) {
        return;
      }
      const settings = resolveProjectSettings(
        yield* serverSettings.getSettings,
        input.projectId,
      ).settings;
      const message =
        input.parentThreadTitle &&
        input.parentThreadTitle.trim().length > 0 &&
        input.parentThreadTitle.trim() !== input.initialTitle
          ? `Parent conversation: ${input.parentThreadTitle.trim()}\n\nCouncil request:\n${cleanPrompt}`
          : cleanPrompt;
      const result = yield* textGeneration.generateThreadTitle({
        cwd: project.value.workspaceRoot,
        message,
        attachments: input.attachments,
        ...(settings.threadTitleInstructions.length === 0
          ? {}
          : {
              policy: customTextGenerationPolicy({
                threadTitleInstructions: settings.threadTitleInstructions,
              }),
            }),
        modelSelection: ServerSettings.resolveAvailableTextGenerationModelSelection(
          settings,
          yield* providerRegistry.getProviders,
          input.projectId,
        ),
      });
      const generatedTitle = result.title.trim();
      if (
        generatedTitle.length === 0 ||
        generatedTitle === "New thread" ||
        generatedTitle === input.initialTitle
      ) {
        return;
      }
      const finalTitle = clampTitleAtWordBoundary(generatedTitle, MAX_EXPLICIT_COUNCIL_TITLE_CHARS);
      yield* mutationLock.withPermits(1)(
        Effect.gen(function* () {
          const currentMap = yield* Ref.get(stateRef);
          const current = currentMap.get(input.councilId);
          if (!current || current.title !== input.initialTitle) {
            return;
          }
          const updated: CouncilSession = {
            ...current,
            title: finalTitle,
            updatedAt: isoFromMs(yield* Clock.currentTimeMillis),
          };
          yield* Ref.update(stateRef, (map) => {
            const next = new Map(map);
            next.set(updated.id, updated);
            return next;
          });
          yield* persistAndPublish;
        }),
      );
      if (input.createdParentThreadId !== null && typeof threadManagement.dispatch === "function") {
        const parentShell = yield* threadManagement
          .getThreadShell(input.createdParentThreadId)
          .pipe(Effect.orElseSucceed(() => null));
        if (parentShell && parentShell.title === input.initialTitle) {
          const cmdUuid = yield* randomUuidV4;
          yield* threadManagement
            .dispatch({
              type: "thread.metadata.update",
              commandId: CommandId.make(`cmd:council:parent-title:${cmdUuid}`),
              threadId: input.createdParentThreadId,
              title: finalTitle,
            })
            .pipe(Effect.ignore);
        }
      }
    }).pipe(
      Effect.catchCause((cause) =>
        Cause.hasInterruptsOnly(cause)
          ? Effect.interrupt
          : Effect.logWarning("Council title generation failed", {
              councilId: input.councilId,
              cause,
            }),
      ),
      Effect.forkDetach,
      Effect.asVoid,
    );
  };

  const sendToMemberWithFallback = Effect.fn("CouncilService.sendToMemberWithFallback")(
    function* (input: {
      readonly council: CouncilSession;
      readonly member: CouncilMember;
      readonly commandPrefix: string;
      readonly text: string;
      readonly attachments: ReadonlyArray<import("@t3tools/contracts").ChatAttachment>;
      readonly context?: OrchestrationMessageContext;
      readonly modelSelection?: ModelSelection;
      readonly mode?: "auto" | "restart";
      readonly createdBy: "user" | "system";
      readonly creationSource: "web" | "server";
      readonly providers: ReadonlyArray<ServerProvider>;
    }) {
      const { council, member, providers } = input;
      const sendMode = input.mode ?? "auto";
      const trySend = (modelSelection: ModelSelection | undefined) =>
        Effect.gen(function* () {
          const dispatchOnce = (mode: "auto" | "restart") =>
            Effect.gen(function* () {
              const cmdUuid = yield* randomUuidV4;
              const msgUuid = yield* randomUuidV4;
              yield* threadManagement.sendToThread({
                projectId: council.projectId,
                commandId: CommandId.make(`${input.commandPrefix}:${cmdUuid}`),
                threadId: member.threadId,
                messageId: MessageId.make(`msg:${msgUuid}`),
                text: input.text,
                attachments: input.attachments,
                ...(input.context !== undefined ? { context: input.context } : {}),
                ...(modelSelection !== undefined ? { modelSelection } : {}),
                mode,
                createdBy: input.createdBy,
                creationSource: input.creationSource,
              });
            });
          if (sendMode === "restart") {
            yield* dispatchOnce("restart").pipe(
              Effect.catchTags({
                ThreadManagementNoSteerableRunError: () => dispatchOnce("auto"),
              }),
            );
            return;
          }
          yield* dispatchOnce("auto");
        });

      const primaryAttempt = yield* trySend(input.modelSelection).pipe(
        Effect.as<{ readonly ok: true }>({ ok: true }),
        Effect.catchCause((cause) =>
          Effect.succeed<{ readonly ok: false; readonly cause: unknown }>({ ok: false, cause }),
        ),
      );
      if (primaryAttempt.ok) {
        return { ok: true as const, member };
      }

      const fallbacks = resolveMemberFallbackQueue(member, providers);
      for (let i = 0; i < fallbacks.length; i += 1) {
        const candidate = fallbacks[i]!;
        if (!isProviderSelectionAvailable(providers, candidate)) {
          continue;
        }
        const fallbackAttempt = yield* trySend(candidate).pipe(
          Effect.as<{ readonly ok: true }>({ ok: true }),
          Effect.catchCause((cause) =>
            Effect.logWarning("Council fallback send failed for member", {
              councilId: council.id,
              seatId: member.seatId,
              threadId: member.threadId,
              candidate,
              cause,
            }).pipe(Effect.as<{ readonly ok: false }>({ ok: false })),
          ),
        );
        if (fallbackAttempt.ok) {
          yield* refreshFailedProviderIfPiOrOmp(member.modelSelection.instanceId, providers);
          const remaining = fallbacks.slice(i + 1);
          yield* Effect.logWarning("Council member fell back after send failure", {
            councilId: council.id,
            seatId: member.seatId,
            threadId: member.threadId,
            failedModel: member.modelSelection,
            fallbackModel: candidate,
          });
          return {
            ok: true as const,
            member: {
              ...member,
              modelSelection: candidate,
              fallbackModelSelections: remaining,
              status: "active" as const,
              error: null,
            },
          };
        }
      }

      return { ok: false as const, cause: primaryAttempt.cause };
    },
  );

  const tryRecoverFailedMember = Effect.fn("CouncilService.tryRecoverFailedMember")(
    function* (input: {
      readonly council: CouncilSession;
      readonly member: CouncilMember;
      readonly shell: OrchestrationV2ThreadShell;
      readonly providers: ReadonlyArray<ServerProvider>;
    }) {
      const { council, member, shell, providers } = input;
      if (member.status === "failed" || member.status === "completed") {
        return null;
      }
      if (isShellBusy(shell) || shell.deletedAt != null) {
        return null;
      }
      const latestCompletedAtMs = dateTimeToMs(shell.latestRunCompletedAt);
      if (latestCompletedAtMs !== null && latestCompletedAtMs < Date.parse(council.startedAt)) {
        return null;
      }
      const fallbacks = resolveMemberFallbackQueue(member, providers);
      if (fallbacks.length === 0) {
        return null;
      }
      // Fast-path: skip healthy completed threads with no error and visible assistant output.
      const mightHaveFailed =
        shell.lastError !== null ||
        (shell.status as string) === "failed" ||
        (shell.latestVisibleMessage === null && shell.latestRunCompletedAt !== null);
      if (!mightHaveFailed) {
        return null;
      }

      const records = yield* threadManagement
        .getThreadRecords(member.threadId, ["runs", "messages"])
        .pipe(Effect.orElseSucceed(() => null));
      const runs = Array.isArray(records?.runs) ? records.runs : null;
      const messages = Array.isArray(records?.messages) ? records.messages : [];
      const latestRun =
        runs && runs.length > 0
          ? [...runs].sort((left, right) => right.ordinal - left.ordinal)[0]
          : undefined;

      if (latestRun !== undefined) {
        if (latestRun.status !== "failed") {
          return null;
        }
        if (latestRun.modelSelection.instanceId !== member.modelSelection.instanceId) {
          return null;
        }
        const producedAssistantOutput = messages.some(
          (msg) =>
            msg.runId === latestRun.id && msg.role === "assistant" && msg.text.trim().length > 0,
        );
        if (
          producedAssistantOutput &&
          !isFallbackWorthyProviderError(shell.lastError, shell.lastErrorClass)
        ) {
          return null;
        }
      } else if (shell.lastError === null && (shell.status as string) !== "failed") {
        return null;
      }

      const failedUserMessage =
        (latestRun !== undefined
          ? messages.find((msg) => msg.id === latestRun.userMessageId)
          : undefined) ??
        messages.toReversed().find((msg) => msg.role === "user" && msg.text.trim().length > 0);
      const retryText = failedUserMessage?.text.trim() ? failedUserMessage.text : council.prompt;
      const retryAttachments = failedUserMessage?.attachments ?? [];

      for (let i = 0; i < fallbacks.length; i += 1) {
        const candidate = fallbacks[i]!;
        if (!isProviderSelectionAvailable(providers, candidate)) {
          continue;
        }
        const retryOk = yield* Effect.gen(function* () {
          const cmdUuid = yield* randomUuidV4;
          const msgUuid = yield* randomUuidV4;
          yield* threadManagement.sendToThread({
            projectId: council.projectId,
            commandId: CommandId.make(`cmd:council:fallback:${cmdUuid}`),
            threadId: member.threadId,
            messageId: MessageId.make(`msg:${msgUuid}`),
            text: retryText,
            attachments: retryAttachments,
            modelSelection: candidate,
            mode: "auto",
            createdBy: "system",
            creationSource: "server",
          });
          return true;
        }).pipe(
          Effect.catchCause((cause) =>
            Effect.logWarning("Council runtime fallback retry failed for candidate", {
              councilId: council.id,
              seatId: member.seatId,
              threadId: member.threadId,
              candidate,
              cause,
            }).pipe(Effect.as(false)),
          ),
        );
        if (retryOk) {
          yield* refreshFailedProviderIfPiOrOmp(member.modelSelection.instanceId, providers);
          const remaining = fallbacks.slice(i + 1);
          yield* Effect.logWarning(
            "Council member turn failed on provider; fell back and retried automatically",
            {
              councilId: council.id,
              seatId: member.seatId,
              threadId: member.threadId,
              failedModel: member.modelSelection,
              fallbackModel: candidate,
              lastError: shell.lastError,
            },
          );
          return {
            ...member,
            modelSelection: candidate,
            fallbackModelSelections: remaining,
            status: "active" as const,
            error: null,
          } satisfies CouncilMember;
        }
      }

      return null;
    },
  );

  const readParentContextSummary = Effect.fn("CouncilService.readParentContextSummary")(function* (
    parentThreadId: ThreadId,
  ) {
    const records = yield* threadManagement
      .getThreadRecords(parentThreadId, ["messages"])
      .pipe(Effect.orElseSucceed(() => null));
    const recent = records?.messages
      ? records.messages
          .filter(
            (msg) =>
              (msg.role === "user" || msg.role === "assistant") && msg.text.trim().length > 0,
          )
          .slice(-MAX_PARENT_CONTEXT_MESSAGES)
      : [];
    if (recent.length === 0) return null;
    const perMessageLimit = Math.floor(MAX_PARENT_CONTEXT_CHARS / Math.max(1, recent.length));
    const lines = recent.map((msg) => {
      const roleLabel = msg.role === "user" ? "User" : "Assistant";
      return `- **${roleLabel}**: ${clampSummary(msg.text, Math.max(240, perMessageLimit))}`;
    });
    return clampSummary(lines.join("\n"), MAX_PARENT_CONTEXT_CHARS);
  });

  const readPeerSnapshots = Effect.fn("CouncilService.readPeerSnapshots")(function* (
    council: CouncilSession,
    maxSummaryChars: number = MAX_PEER_SUMMARY_CHARS,
    members: ReadonlyArray<CouncilMember> = council.members,
  ) {
    return yield* Effect.forEach(
      members,
      (member) =>
        Effect.gen(function* () {
          const shell = yield* threadManagement
            .getThreadShell(member.threadId)
            .pipe(Effect.orElseSucceed(() => null));
          let summary: string | null = null;
          if (
            shell?.latestVisibleMessage &&
            shell.latestVisibleMessage.role === "assistant" &&
            shell.latestVisibleMessage.text.trim().length > 0
          ) {
            summary = clampSummary(shell.latestVisibleMessage.text, maxSummaryChars);
          } else {
            const records = yield* threadManagement
              .getThreadRecords(member.threadId, ["messages"])
              .pipe(Effect.orElseSucceed(() => null));
            const latestAssistant = records?.messages
              ? records.messages
                  .toReversed()
                  .find((msg) => msg.role === "assistant" && msg.text.trim().length > 0)
              : undefined;
            if (latestAssistant) {
              summary = clampSummary(latestAssistant.text, maxSummaryChars);
            }
          }
          const status = shell
            ? shell.activeRunId !== null
              ? (shell.activityRunStatus ?? shell.status)
              : shell.lastError
                ? "error"
                : shell.status
            : member.status;
          return {
            seatId: member.seatId,
            label: member.label,
            threadId: member.threadId,
            modelLabel: formatCouncilModelLabel(member.modelSelection),
            status,
            summary,
          } satisfies CouncilPeerSnapshot;
        }),
      { concurrency: 4 },
    );
  });

  const dispatchSyncRound = Effect.fn("CouncilService.dispatchSyncRound")(function* (input: {
    readonly council: CouncilSession;
    readonly mode: "periodic" | "early_idle" | "final_one_pass" | "final_timer" | "final_manual";
    readonly nowMs: number;
  }) {
    const { council, mode, nowMs } = input;
    const isFinal = mode === "final_one_pass" || mode === "final_timer" || mode === "final_manual";
    const nextSyncNumber = council.syncCount + 1;
    const participatingMembers = council.members.filter(
      (member) => member.status === "active" || member.status === "pending",
    );
    const peers = yield* readPeerSnapshots(
      council,
      MAX_PEER_SUMMARY_CHARS,
      participatingMembers.length > 0 ? participatingMembers : council.members,
    );
    const updatedMembers: CouncilMember[] = yield* Effect.forEach(
      council.members,
      (member) => {
        if (member.status !== "active" && member.status !== "pending") {
          return Effect.succeed(member);
        }
        const promptText = isFinal
          ? buildCouncilFinalSyncPrompt({
              council,
              selfMember: member,
              syncNumber: nextSyncNumber,
              nowMs,
              peers,
              manualFinalize: mode === "final_manual",
              onePassComplete: mode === "final_one_pass",
            })
          : buildCouncilSyncPrompt({
              council,
              selfMember: member,
              syncNumber: nextSyncNumber,
              nowMs,
              peers,
              earlyIdleSync: mode === "early_idle",
            });
        return Effect.gen(function* () {
          if (mode === "periodic" || mode === "final_timer" || mode === "final_manual") {
            yield* cancelQueuedRunsOnThread(member.threadId, "cmd:council:sync");
          }
          const forceRestart =
            (mode === "final_timer" || mode === "final_manual") &&
            (yield* shouldForceRestartForFinalSync(member));
          const providers = yield* providerRegistry.getProviders;
          const result = yield* sendToMemberWithFallback({
            council,
            member,
            commandPrefix: "cmd:council:sync",
            text: promptText,
            attachments: [],
            mode: forceRestart ? "restart" : "auto",
            createdBy: "system",
            creationSource: "server",
            providers,
          });
          if (result.ok) {
            return {
              ...result.member,
              status: "active" as const,
              error: null,
            } satisfies CouncilMember;
          }
          yield* Effect.logWarning("Council sync dispatch failed for member", {
            councilId: council.id,
            threadId: member.threadId,
            cause: result.cause,
          });
          return {
            ...member,
            status: "failed" as const,
            error: `Sync #${nextSyncNumber} dispatch failed`,
          } satisfies CouncilMember;
        });
      },
      { concurrency: "unbounded" },
    );

    const nowIso = isoFromMs(nowMs);
    const remainingActiveMembers = updatedMembers.filter(
      (member) => member.status === "active" || member.status === "pending",
    );
    const nextStatus: CouncilSession["status"] =
      remainingActiveMembers.length === 0 ? "failed" : isFinal ? "finalizing" : "running";
    const nextSyncAt =
      isFinal || council.endsAt === null || council.syncIntervalMinutes === null
        ? null
        : computeNextSyncAt({
            baseMs: nowMs,
            endsAtMs: Date.parse(council.endsAt),
            syncIntervalMinutes: council.syncIntervalMinutes,
          });

    const updated: CouncilSession = {
      ...council,
      members: updatedMembers,
      status: nextStatus,
      syncCount: nextSyncNumber,
      lastSyncAt: nowIso,
      nextSyncAt,
      finalSyncTriggeredAt: isFinal ? nowIso : council.finalSyncTriggeredAt,
      updatedAt: nowIso,
    };

    yield* Ref.update(stateRef, (map) => {
      const next = new Map(map);
      next.set(updated.id, updated);
      return next;
    });
    yield* persistAndPublish;
    return updated;
  });

  const dispatchConsolidation = Effect.fn("CouncilService.dispatchConsolidation")(
    function* (input: {
      readonly council: CouncilSession;
      readonly nowMs: number;
      readonly manual: boolean;
    }) {
      const { council, nowMs, manual } = input;
      const nowIso = isoFromMs(nowMs);
      const hasParticipatingMembers = council.members.some(
        (member) => member.status === "active" || member.status === "pending",
      );
      const targetMembers = hasParticipatingMembers
        ? council.members.filter(
            (member) => member.status === "active" || member.status === "pending",
          )
        : council.members.filter((member) => member.status !== "failed");
      const targetThreadIds = new Set(targetMembers.map((member) => member.threadId));
      const completedMembers: CouncilMember[] = yield* Effect.forEach(
        council.members,
        (member) => {
          if (!targetThreadIds.has(member.threadId)) {
            return Effect.succeed(member);
          }
          return threadManagement.getThreadShell(member.threadId).pipe(
            Effect.orElseSucceed(() => null),
            Effect.map((shell): CouncilMember => {
              if (shell === null || shell.deletedAt != null) {
                return {
                  ...member,
                  status: "failed",
                  error: member.error ?? "Member thread was deleted or unavailable",
                };
              }
              if (shell.lastError || shell.status === "failed") {
                return {
                  ...member,
                  status: "failed",
                  error: shell.lastError ?? member.error ?? "Member run failed",
                };
              }
              return { ...member, status: "completed" };
            }),
          );
        },
        { concurrency: 4 },
      );

      const stopActiveMembers = Effect.forEach(
        council.members,
        (member) =>
          member.status === "failed"
            ? Effect.void
            : stopMemberThreadWork({
                council,
                member,
                commandPrefix: "cmd:council:consolidate-stop",
                reason: "Council consolidated",
              }),
        { concurrency: "unbounded" },
      );

      if (council.parentThreadId === null) {
        yield* stopActiveMembers;
        const completed: CouncilSession = {
          ...council,
          members: completedMembers,
          status: "completed",
          nextSyncAt: null,
          completedAt: council.completedAt ?? nowIso,
          updatedAt: nowIso,
        };
        yield* Ref.update(stateRef, (map) => {
          const next = new Map(map);
          next.set(completed.id, completed);
          return next;
        });
        yield* persistAndPublish;
        return completed;
      }

      const parentThreadId = council.parentThreadId;
      const peers = yield* readPeerSnapshots(
        council,
        MAX_CONSOLIDATION_SUMMARY_CHARS,
        targetMembers,
      );
      // Capture peer snapshots first, then interrupt/cancel any lingering active or
      // queued member work so no seat stays running after the council finishes.
      yield* stopActiveMembers;
      const consolidationText = buildCouncilConsolidationPrompt({
        council,
        nowMs,
        peers,
        manualConsolidate: manual,
      });
      const cmdUuid = yield* randomUuidV4;
      const msgUuid = yield* randomUuidV4;
      const messageId = MessageId.make(`msg:${msgUuid}`);

      const dispatchResult = yield* threadManagement
        .sendToThread({
          projectId: council.projectId,
          commandId: CommandId.make(`cmd:council:consolidate:${cmdUuid}`),
          threadId: parentThreadId,
          messageId,
          text: consolidationText,
          attachments: [],
          mode: "auto",
          createdBy: "system",
          creationSource: "server",
        })
        .pipe(
          Effect.as<{ readonly ok: true }>({ ok: true }),
          Effect.catchCause((cause) =>
            Effect.logWarning("Council consolidation dispatch failed for parent thread", {
              councilId: council.id,
              parentThreadId,
              cause,
            }).pipe(
              Effect.as<{ readonly ok: false; readonly error: string }>({
                ok: false,
                error: `Failed to consolidate into parent thread (${parentThreadId}).`,
              }),
            ),
          ),
        );

      const updated: CouncilSession = dispatchResult.ok
        ? {
            ...council,
            members: completedMembers,
            status: "consolidating",
            nextSyncAt: null,
            consolidationTriggeredAt: nowIso,
            consolidationMessageId: messageId,
            consolidationError: null,
            updatedAt: nowIso,
          }
        : {
            ...council,
            members: completedMembers,
            status: "completed",
            nextSyncAt: null,
            consolidationTriggeredAt: nowIso,
            consolidationMessageId: null,
            consolidationError: dispatchResult.error,
            completedAt: council.completedAt ?? nowIso,
            updatedAt: nowIso,
          };

      yield* Ref.update(stateRef, (map) => {
        const next = new Map(map);
        next.set(updated.id, updated);
        return next;
      });
      yield* persistAndPublish;
      return updated;
    },
  );

  const start = (input: CouncilStartInput): Effect.Effect<CouncilStartResult, CouncilError> =>
    mutationLock.withPermits(1)(
      Effect.gen(function* () {
        if (!input.prompt.trim() && (!input.attachments || input.attachments.length === 0)) {
          return yield* councilError("invalid", "Council prompt cannot be empty.");
        }

        const providers = yield* providerRegistry.getProviders;
        const seats =
          input.seats && input.seats.length > 0
            ? input.seats
            : resolveDefaultCouncilSeats(providers);
        const allResolvedSeats = seats.map((seat) =>
          resolveCouncilSeatModelSelection(providers, seat),
        );
        // Seats whose provider is not set up on this server are skipped, as the
        // composer promises ("launch N of M ready"); only a council with no
        // launchable seat at all is refused.
        const resolvedSeats = allResolvedSeats.filter((entry) => entry.modelSelection !== null);
        const unavailable = allResolvedSeats.filter((entry) => entry.modelSelection === null);
        if (resolvedSeats.length === 0) {
          return yield* councilError(
            "provider_unavailable",
            unavailable.map((entry) => `${entry.seat.label}: ${entry.error}`).join(" "),
          );
        }
        if (unavailable.length > 0) {
          yield* Effect.logInfo("council skipped seats without an available provider", {
            seats: unavailable.map((entry) => `${entry.seat.label}: ${entry.error}`),
          });
        }

        const nowMs = yield* Clock.currentTimeMillis;
        const nowIso = isoFromMs(nowMs);
        const councilId = CouncilId.make(`council:${yield* randomUuidV4}`);
        const councilTitle = deriveCouncilTitle(input.prompt, input.title);
        const durationMinutes = input.durationMinutes ?? null;
        const syncIntervalMinutes =
          durationMinutes === null
            ? null
            : (input.syncIntervalMinutes ?? DEFAULT_COUNCIL_SYNC_INTERVAL_MINUTES);
        const endsAtMs = durationMinutes === null ? null : nowMs + durationMinutes * 60_000;
        const endsAtIso = endsAtMs === null ? null : isoFromMs(endsAtMs);
        const nextSyncAt =
          endsAtMs !== null && syncIntervalMinutes !== null
            ? computeNextSyncAt({
                baseMs: nowMs,
                endsAtMs,
                syncIntervalMinutes,
              })
            : null;

        // Resolve or materialize the parent thread.
        // - If `parentThreadId` refers to an existing server thread, attach to it
        //   non-exclusively and snapshot its recent conversation for council context.
        // - If `parentThreadId` points to a not-yet-created draft thread (or
        //   `parentModelSelection` is supplied without an existing parent), create
        //   an idle server thread with no initial turn so the council runs in
        //   parallel and consolidates back into it cleanly.
        let parentThreadId: ThreadId | null = null;
        let createdParentThreadId: ThreadId | null = null;
        let parentThreadTitle: string | null = null;
        let parentContextSummary: string | null = null;

        if (input.parentThreadId !== undefined) {
          const existingParentShell = yield* threadManagement
            .getThreadShell(input.parentThreadId)
            .pipe(Effect.orElseSucceed(() => null));
          if (existingParentShell !== null) {
            if (existingParentShell.deletedAt != null) {
              return yield* councilError(
                "invalid",
                `Parent thread ${existingParentShell.id} has been deleted.`,
              );
            }
            if (existingParentShell.projectId !== input.projectId) {
              return yield* councilError(
                "invalid",
                `Parent thread ${existingParentShell.id} belongs to a different project.`,
              );
            }
            if (isThreadShellSettled(existingParentShell)) {
              yield* unsettleMemberThread(
                existingParentShell.id,
                "cmd:council:start-unsettle-parent",
              );
            }
            parentThreadId = existingParentShell.id;
            parentThreadTitle = existingParentShell.title;
            parentContextSummary = yield* readParentContextSummary(existingParentShell.id);
          } else {
            const parentModelSelection =
              input.parentModelSelection ?? resolvedSeats[0]!.modelSelection!;
            const parentCmdUuid = yield* randomUuidV4;
            const createdParent = yield* threadLaunch
              .launch({
                commandId: CommandId.make(`cmd:council:parent:${parentCmdUuid}`),
                threadId: input.parentThreadId,
                projectId: input.projectId,
                title: councilTitle,
                generateTitle: false,
                modelSelection: parentModelSelection,
                runtimeMode: input.runtimeMode,
                interactionMode: input.interactionMode,
                workspaceStrategy: input.workspaceStrategy,
                createdBy: "user",
                creationSource: "web",
              })
              .pipe(
                Effect.mapError((cause) =>
                  councilError(
                    "launch_failed",
                    `Could not create parent thread for council: ${cause.message}`,
                  ),
                ),
              );
            parentThreadId = createdParent.threadId;
            createdParentThreadId = createdParent.threadId;
            parentThreadTitle = councilTitle;
          }
        } else if (input.parentModelSelection !== undefined) {
          const parentCmdUuid = yield* randomUuidV4;
          const createdParent = yield* threadLaunch
            .launch({
              commandId: CommandId.make(`cmd:council:parent:${parentCmdUuid}`),
              projectId: input.projectId,
              title: councilTitle,
              generateTitle: false,
              modelSelection: input.parentModelSelection,
              runtimeMode: input.runtimeMode,
              interactionMode: input.interactionMode,
              workspaceStrategy: input.workspaceStrategy,
              createdBy: "user",
              creationSource: "web",
            })
            .pipe(
              Effect.mapError((cause) =>
                councilError(
                  "launch_failed",
                  `Could not create parent thread for council: ${cause.message}`,
                ),
              ),
            );
          parentThreadId = createdParent.threadId;
          createdParentThreadId = createdParent.threadId;
          parentThreadTitle = councilTitle;
        }

        // Reuse an existing unsettled, unarchived council on the same parent thread
        // so follow-up council requests continue the same council members until the
        // user settles (or archives) that council, unless the caller explicitly
        // requested a brand-new council.
        const existingReusable =
          parentThreadId !== null && createdParentThreadId === null && input.createNew !== true
            ? sortCouncilsDesc(Array.from((yield* Ref.get(stateRef)).values())).find(
                (candidate) =>
                  candidate.parentThreadId === parentThreadId &&
                  candidate.projectId === input.projectId &&
                  candidate.settledAt === null &&
                  candidate.archivedAt === null,
              )
            : undefined;

        if (existingReusable !== undefined) {
          const existingBySeatId = new Map(
            existingReusable.members.map((member) => [member.seatId, member] as const),
          );
          const plannedReuseMembers = yield* Effect.forEach(resolvedSeats, (resolved) =>
            Effect.gen(function* () {
              const existingMember = existingBySeatId.get(resolved.seat.seatId);
              let liveExisting: CouncilMember | null = null;
              let existingShell: OrchestrationV2ThreadShell | null = null;
              if (existingMember !== undefined) {
                existingShell = yield* threadManagement
                  .getThreadShell(existingMember.threadId)
                  .pipe(Effect.orElseSucceed(() => null));
                if (
                  existingShell !== null &&
                  existingShell.deletedAt == null &&
                  existingShell.archivedAt == null
                ) {
                  liveExisting = existingMember;
                }
              }
              if (liveExisting !== null) {
                return {
                  kind: "reuse" as const,
                  existingMember: liveExisting,
                  existingShell,
                  seat: resolved.seat,
                  seatId: resolved.seat.seatId,
                  label: formatCouncilSeatLabel(resolved.seat.label),
                  threadId: liveExisting.threadId,
                  modelSelection: resolved.modelSelection!,
                  fallbackSelections: resolved.fallbackSelections,
                };
              }
              const uuid = yield* randomUuidV4;
              return {
                kind: "launch" as const,
                existingMember: null,
                existingShell: null,
                seat: resolved.seat,
                seatId: resolved.seat.seatId,
                label: formatCouncilSeatLabel(resolved.seat.label),
                threadId: ThreadId.make(`thread:${uuid}`),
                modelSelection: resolved.modelSelection!,
                fallbackSelections: resolved.fallbackSelections,
              };
            }),
          );

          const nextTitle = input.title?.trim()
            ? clampTitleAtWordBoundary(input.title, MAX_EXPLICIT_COUNCIL_TITLE_CHARS)
            : existingReusable.title;

          const requestedSeatIds = new Set(plannedReuseMembers.map((entry) => entry.seatId));
          const preservedOtherMembers: CouncilMember[] = yield* Effect.forEach(
            existingReusable.members.filter((member) => !requestedSeatIds.has(member.seatId)),
            (member) =>
              Effect.gen(function* () {
                if (member.status === "active" || member.status === "pending") {
                  yield* stopMemberThreadWork({
                    council: existingReusable,
                    member,
                    commandPrefix: "cmd:council:reuse-deselected",
                    reason: "Seat deselected for follow-up council round",
                  });
                }
                return member.status === "failed"
                  ? member
                  : ({ ...member, status: "completed" } satisfies CouncilMember);
              }),
            { concurrency: "unbounded" },
          );

          const updatedParticipatingMembers: CouncilMember[] = yield* Effect.forEach(
            plannedReuseMembers,
            (planned) => {
              if (planned.kind === "reuse") {
                return Effect.gen(function* () {
                  yield* cancelQueuedRunsOnThread(planned.threadId, "cmd:council:reuse");
                  if (
                    planned.existingShell?.settledAt != null &&
                    typeof threadManagement.dispatch === "function"
                  ) {
                    const unsettleUuid = yield* randomUuidV4;
                    yield* threadManagement
                      .dispatch({
                        type: "thread.unsettle",
                        commandId: CommandId.make(`cmd:council:reuse-unsettle:${unsettleUuid}`),
                        threadId: planned.threadId,
                        reason: "user",
                      })
                      .pipe(Effect.ignore);
                  }
                  const followUpPrompt = buildCouncilFollowUpPrompt({
                    councilTitle: nextTitle,
                    selfSeatLabel: planned.label,
                    selfThreadId: planned.threadId,
                    parentThreadId,
                    parentThreadTitle,
                    parentContextSummary,
                    members: plannedReuseMembers,
                    durationMinutes,
                    syncIntervalMinutes,
                    additionalInstructions: input.additionalInstructions,
                    seatInstructions: planned.seat.additionalInstructions,
                    userPrompt: input.prompt,
                  });
                  const preparedMember: CouncilMember = {
                    ...planned.existingMember,
                    label: planned.label,
                    modelSelection: planned.modelSelection,
                    fallbackModelSelections: planned.fallbackSelections,
                  };
                  const modelChanged =
                    planned.existingMember.modelSelection.instanceId !==
                      planned.modelSelection.instanceId ||
                    planned.existingMember.modelSelection.model !== planned.modelSelection.model ||
                    !areJsonValuesEqual(
                      planned.existingMember.modelSelection.options ?? null,
                      planned.modelSelection.options ?? null,
                    );
                  const sendResult = yield* sendToMemberWithFallback({
                    council: existingReusable,
                    member: preparedMember,
                    commandPrefix: "cmd:council:reuse",
                    text: followUpPrompt,
                    attachments: input.attachments ?? [],
                    ...(input.context !== undefined ? { context: input.context } : {}),
                    ...(modelChanged ? { modelSelection: planned.modelSelection } : {}),
                    createdBy: "user",
                    creationSource: "web",
                    providers,
                  });
                  if (sendResult.ok) {
                    return {
                      ...sendResult.member,
                      status: "active" as const,
                      error: null,
                    } satisfies CouncilMember;
                  }
                  yield* Effect.logWarning("Council follow-up dispatch failed for member", {
                    councilId: existingReusable.id,
                    seatId: planned.seatId,
                    threadId: planned.threadId,
                    cause: sendResult.cause,
                  });
                  return {
                    ...preparedMember,
                    status: "failed" as const,
                    error: `Failed to dispatch follow-up to ${planned.label}`,
                  } satisfies CouncilMember;
                });
              }

              const memberPrompt = buildCouncilInitialPrompt({
                councilTitle: nextTitle,
                selfSeatLabel: planned.label,
                selfThreadId: planned.threadId,
                parentThreadId,
                parentThreadTitle,
                parentContextSummary,
                members: plannedReuseMembers,
                durationMinutes,
                syncIntervalMinutes,
                additionalInstructions: input.additionalInstructions,
                seatInstructions: planned.seat.additionalInstructions,
                userPrompt: input.prompt,
              });
              const candidates: ReadonlyArray<ModelSelection> = [
                planned.modelSelection,
                ...planned.fallbackSelections,
              ];
              return Effect.gen(function* () {
                let lastCause: unknown = null;
                for (let i = 0; i < candidates.length; i += 1) {
                  const candidate = candidates[i]!;
                  const launchResult = yield* Effect.gen(function* () {
                    const cmdUuid = yield* randomUuidV4;
                    const msgUuid = yield* randomUuidV4;
                    return yield* threadLaunch.launch({
                      commandId: CommandId.make(`cmd:council:launch:${cmdUuid}`),
                      threadId: planned.threadId,
                      projectId: input.projectId,
                      title: planned.label,
                      generateTitle: false,
                      modelSelection: candidate,
                      runtimeMode: input.runtimeMode,
                      interactionMode: input.interactionMode,
                      workspaceStrategy: input.workspaceStrategy,
                      initialMessage: {
                        messageId: MessageId.make(`msg:${msgUuid}`),
                        text: memberPrompt,
                        attachments: input.attachments ?? [],
                        ...(input.context ? { context: input.context } : {}),
                      },
                      createdBy: "user",
                      creationSource: "web",
                    });
                  }).pipe(
                    Effect.as<{ readonly ok: true }>({ ok: true }),
                    Effect.catchCause((cause) =>
                      Effect.succeed<{ readonly ok: false; readonly cause: unknown }>({
                        ok: false,
                        cause,
                      }),
                    ),
                  );
                  if (launchResult.ok) {
                    if (i > 0) {
                      yield* refreshFailedProviderIfPiOrOmp(
                        planned.modelSelection.instanceId,
                        providers,
                      );
                    }
                    return {
                      seatId: planned.seatId,
                      label: planned.label,
                      threadId: planned.threadId,
                      modelSelection: candidate,
                      fallbackModelSelections: candidates.slice(i + 1),
                      status: "active",
                      error: null,
                    } satisfies CouncilMember;
                  }
                  lastCause = launchResult.cause;
                }
                yield* Effect.logWarning("Council seat relaunch failed during reuse", {
                  councilId: existingReusable.id,
                  seatId: planned.seatId,
                  cause: lastCause,
                });
                return {
                  seatId: planned.seatId,
                  label: planned.label,
                  threadId: planned.threadId,
                  modelSelection: planned.modelSelection,
                  fallbackModelSelections: [],
                  status: "failed",
                  error: `Failed to launch ${planned.label}`,
                } satisfies CouncilMember;
              });
            },
            { concurrency: "unbounded" },
          );

          const activeReuseCount = updatedParticipatingMembers.filter(
            (member) => member.status === "active",
          ).length;
          if (activeReuseCount === 0) {
            return yield* councilError(
              "launch_failed",
              "Could not dispatch follow-up to any council member threads.",
            );
          }

          const reusedCouncil: CouncilSession = {
            ...withoutParentArchiveTracking(withoutParentSettlementTracking(existingReusable)),
            title: nextTitle,
            prompt: input.prompt,
            additionalInstructions: input.additionalInstructions?.trim() || null,
            members: [...updatedParticipatingMembers, ...preservedOtherMembers],
            durationMinutes,
            syncIntervalMinutes,
            status: "running",
            startedAt: nowIso,
            endsAt: endsAtIso,
            nextSyncAt,
            lastSyncAt: null,
            syncCount: 0,
            finalSyncTriggeredAt: null,
            consolidationTriggeredAt: null,
            consolidationMessageId: null,
            consolidationError: null,
            completedAt: null,
            settledAt: null,
            archivedAt: null,
            updatedAt: nowIso,
          };

          yield* Ref.update(stateRef, (map) => {
            const next = new Map(map);
            next.set(reusedCouncil.id, reusedCouncil);
            return next;
          });
          yield* persistAndPublish;
          return { council: reusedCouncil };
        }

        // Pre-allocate thread IDs so every member's initial prompt includes
        // exact sibling thread IDs and clickable t3-thread:// links.
        const plannedMembers = yield* Effect.forEach(resolvedSeats, (resolved) =>
          Effect.map(randomUuidV4, (uuid) => ({
            seat: resolved.seat,
            seatId: resolved.seat.seatId,
            label: formatCouncilSeatLabel(resolved.seat.label),
            threadId: ThreadId.make(`thread:${uuid}`),
            modelSelection: resolved.modelSelection!,
            fallbackSelections: resolved.fallbackSelections,
          })),
        );

        const launchedMembers: CouncilMember[] = yield* Effect.forEach(
          plannedMembers,
          (planned) => {
            const memberPrompt = buildCouncilInitialPrompt({
              councilTitle,
              selfSeatLabel: planned.label,
              selfThreadId: planned.threadId,
              parentThreadId,
              parentThreadTitle,
              parentContextSummary,
              members: plannedMembers,
              durationMinutes,
              syncIntervalMinutes,
              additionalInstructions: input.additionalInstructions,
              seatInstructions: planned.seat.additionalInstructions,
              userPrompt: input.prompt,
            });
            const memberTitle = planned.label;
            const candidates: ReadonlyArray<ModelSelection> = [
              planned.modelSelection,
              ...planned.fallbackSelections,
            ];
            return Effect.gen(function* () {
              let lastCause: unknown = null;
              for (let i = 0; i < candidates.length; i += 1) {
                const candidate = candidates[i]!;
                const launchResult = yield* Effect.gen(function* () {
                  const cmdUuid = yield* randomUuidV4;
                  const msgUuid = yield* randomUuidV4;
                  return yield* threadLaunch.launch({
                    commandId: CommandId.make(`cmd:council:launch:${cmdUuid}`),
                    threadId: planned.threadId,
                    projectId: input.projectId,
                    title: memberTitle,
                    generateTitle: false,
                    modelSelection: candidate,
                    runtimeMode: input.runtimeMode,
                    interactionMode: input.interactionMode,
                    workspaceStrategy: input.workspaceStrategy,
                    initialMessage: {
                      messageId: MessageId.make(`msg:${msgUuid}`),
                      text: memberPrompt,
                      attachments: input.attachments ?? [],
                      ...(input.context ? { context: input.context } : {}),
                    },
                    createdBy: "user",
                    creationSource: "web",
                  });
                }).pipe(
                  Effect.as<{ readonly ok: true }>({ ok: true }),
                  Effect.catchCause((cause) =>
                    Effect.succeed<{ readonly ok: false; readonly cause: unknown }>({
                      ok: false,
                      cause,
                    }),
                  ),
                );
                if (launchResult.ok) {
                  if (i > 0) {
                    yield* refreshFailedProviderIfPiOrOmp(
                      planned.modelSelection.instanceId,
                      providers,
                    );
                    yield* Effect.logWarning(
                      "Council member launch failed on primary provider; fell back automatically",
                      {
                        councilId,
                        seatId: planned.seatId,
                        failedModel: planned.modelSelection,
                        fallbackModel: candidate,
                      },
                    );
                  }
                  const remainingFallbacks = candidates.slice(i + 1);
                  return {
                    seatId: planned.seatId,
                    label: planned.label,
                    threadId: planned.threadId,
                    modelSelection: candidate,
                    fallbackModelSelections: remainingFallbacks,
                    status: "active",
                    error: null,
                  } satisfies CouncilMember;
                }
                lastCause = launchResult.cause;
                yield* Effect.logWarning("Council member launch failed for candidate", {
                  councilId,
                  seatId: planned.seatId,
                  candidate,
                  cause: launchResult.cause,
                });
              }
              yield* Effect.logWarning("Council member launch failed", {
                councilId,
                seatId: planned.seatId,
                cause: lastCause,
              });
              return {
                seatId: planned.seatId,
                label: planned.label,
                threadId: planned.threadId,
                modelSelection: planned.modelSelection,
                fallbackModelSelections: [],
                status: "failed",
                error: `Failed to launch ${planned.label}`,
              } satisfies CouncilMember;
            });
          },
          { concurrency: "unbounded" },
        );

        const activeCount = launchedMembers.filter((member) => member.status === "active").length;
        if (activeCount === 0) {
          if (createdParentThreadId !== null) {
            const cleanupCmdUuid = yield* randomUuidV4;
            yield* threadManagement
              .dispatch({
                type: "thread.delete",
                commandId: CommandId.make(`cmd:council:cleanup-parent:${cleanupCmdUuid}`),
                threadId: createdParentThreadId,
              })
              .pipe(Effect.ignore);
          }
          return yield* councilError(
            "launch_failed",
            "Could not launch any council member threads.",
          );
        }

        const council: CouncilSession = {
          id: councilId,
          title: councilTitle,
          projectId: input.projectId,
          parentThreadId,
          prompt: input.prompt,
          additionalInstructions: input.additionalInstructions?.trim() || null,
          members: launchedMembers,
          durationMinutes,
          syncIntervalMinutes,
          status: "running",
          startedAt: nowIso,
          endsAt: endsAtIso,
          nextSyncAt,
          lastSyncAt: null,
          syncCount: 0,
          finalSyncTriggeredAt: null,
          consolidationTriggeredAt: null,
          consolidationMessageId: null,
          consolidationError: null,
          completedAt: null,
          settledAt: null,
          createdAt: nowIso,
          updatedAt: nowIso,
          archivedAt: null,
        };

        yield* Ref.update(stateRef, (map) => {
          const next = new Map(map);
          next.set(council.id, council);
          return next;
        });
        yield* persistAndPublish;
        if (parentThreadId !== null && createdParentThreadId === null) {
          yield* settleSupersededSiblingCouncilsLocked(parentThreadId, council.id);
        }
        if (!input.title?.trim()) {
          yield* scheduleCouncilTitleGeneration({
            councilId: council.id,
            projectId: input.projectId,
            initialTitle: councilTitle,
            prompt: input.prompt,
            attachments: input.attachments ?? [],
            parentThreadTitle,
            createdParentThreadId,
          });
        }
        return { council };
      }),
    );

  const syncNow = (input: CouncilSyncNowInput): Effect.Effect<CouncilSyncNowResult, CouncilError> =>
    mutationLock.withPermits(1)(
      Effect.gen(function* () {
        const existing = yield* requireCouncil(input.councilId);
        if (existing.archivedAt !== null) {
          return yield* councilError("conflict", "Cannot sync an archived council.");
        }
        if (existing.settledAt !== null) {
          return yield* councilError("conflict", "Cannot sync a settled council.");
        }
        if (
          existing.status === "stopped" ||
          existing.status === "failed" ||
          existing.status === "completed" ||
          existing.status === "consolidating"
        ) {
          return yield* councilError(
            "conflict",
            `Cannot sync council while it is ${existing.status}.`,
          );
        }
        const nowMs = yield* Clock.currentTimeMillis;
        const council = yield* dispatchSyncRound({
          council: existing,
          mode: "periodic",
          nowMs,
        });
        return { council };
      }),
    );

  const finalize = (
    input: CouncilFinalizeInput,
  ): Effect.Effect<CouncilFinalizeResult, CouncilError> =>
    mutationLock.withPermits(1)(
      Effect.gen(function* () {
        const existing = yield* requireCouncil(input.councilId);
        if (existing.archivedAt !== null) {
          return yield* councilError("conflict", "Cannot finalize an archived council.");
        }
        if (existing.settledAt !== null) {
          return yield* councilError("conflict", "Cannot finalize a settled council.");
        }
        if (
          existing.status === "stopped" ||
          existing.status === "failed" ||
          existing.status === "completed" ||
          existing.status === "consolidating"
        ) {
          return yield* councilError(
            "conflict",
            `Cannot finalize council while it is ${existing.status}.`,
          );
        }
        const nowMs = yield* Clock.currentTimeMillis;
        const council = yield* dispatchSyncRound({
          council: existing,
          mode: "final_manual",
          nowMs,
        });
        return { council };
      }),
    );

  const consolidate = (
    input: CouncilConsolidateInput,
  ): Effect.Effect<CouncilConsolidateResult, CouncilError> =>
    mutationLock.withPermits(1)(
      Effect.gen(function* () {
        const existing = yield* requireCouncil(input.councilId);
        if (existing.archivedAt !== null) {
          return yield* councilError("conflict", "Cannot consolidate an archived council.");
        }
        if (existing.parentThreadId === null) {
          return yield* councilError(
            "invalid",
            "This council has no parent thread to consolidate into.",
          );
        }
        if (existing.status === "consolidating" || existing.status === "failed") {
          return yield* councilError(
            "conflict",
            `Cannot consolidate council while it is ${existing.status}.`,
          );
        }
        const nowMs = yield* Clock.currentTimeMillis;
        const council = yield* dispatchConsolidation({
          council: existing,
          nowMs,
          manual: true,
        });
        return { council };
      }),
    );

  const stop = (input: CouncilStopInput): Effect.Effect<CouncilStopResult, CouncilError> =>
    mutationLock.withPermits(1)(
      Effect.gen(function* () {
        const existing = yield* requireCouncil(input.councilId);
        const nowIso = isoFromMs(yield* Clock.currentTimeMillis);
        yield* Effect.forEach(
          existing.members,
          (member) =>
            stopMemberThreadWork({
              council: existing,
              member,
              commandPrefix: "cmd:council:stop",
              reason: "Council stopped by user",
            }),
          { concurrency: "unbounded" },
        );
        const updated: CouncilSession = {
          ...existing,
          status: "stopped",
          nextSyncAt: null,
          completedAt: nowIso,
          updatedAt: nowIso,
        };
        yield* Ref.update(stateRef, (map) => {
          const next = new Map(map);
          next.set(updated.id, updated);
          return next;
        });
        yield* persistAndPublish;
        return { council: updated };
      }),
    );

  const updateTimer = (
    input: CouncilUpdateTimerInput,
  ): Effect.Effect<CouncilUpdateTimerResult, CouncilError> =>
    mutationLock.withPermits(1)(
      Effect.gen(function* () {
        const existing = yield* requireCouncil(input.councilId);
        if (existing.archivedAt !== null) {
          return yield* councilError("conflict", "Cannot adjust timer on an archived council.");
        }
        if (existing.settledAt !== null) {
          return yield* councilError("conflict", "Cannot adjust timer on a settled council.");
        }
        if (
          existing.status === "stopped" ||
          existing.status === "completed" ||
          existing.status === "consolidating"
        ) {
          return yield* councilError(
            "conflict",
            `Cannot adjust timer on a ${existing.status} council.`,
          );
        }
        const nowMs = yield* Clock.currentTimeMillis;
        const startedAtMs = Date.parse(existing.startedAt);

        if (input.durationMinutes === null) {
          const updated: CouncilSession = {
            ...existing,
            durationMinutes: null,
            syncIntervalMinutes: null,
            endsAt: null,
            nextSyncAt: null,
            updatedAt: isoFromMs(nowMs),
          };
          yield* Ref.update(stateRef, (map) => {
            const next = new Map(map);
            next.set(updated.id, updated);
            return next;
          });
          yield* persistAndPublish;
          return { council: updated };
        }

        const currentEndsAtMs = existing.endsAt ? Date.parse(existing.endsAt) : nowMs;
        let nextEndsAtMs: number | null = existing.endsAt ? currentEndsAtMs : null;
        let nextDurationMinutes: number | null = existing.durationMinutes;

        if (input.extendMinutes !== undefined) {
          const base = Math.max(nowMs, currentEndsAtMs);
          nextEndsAtMs = base + input.extendMinutes * 60_000;
          nextDurationMinutes = Math.max(1, Math.round((nextEndsAtMs - startedAtMs) / 60_000));
        } else if (typeof input.durationMinutes === "number") {
          nextDurationMinutes = input.durationMinutes;
          nextEndsAtMs = startedAtMs + nextDurationMinutes * 60_000;
        }

        const nextSyncInterval =
          nextEndsAtMs === null
            ? null
            : (input.syncIntervalMinutes ??
              existing.syncIntervalMinutes ??
              DEFAULT_COUNCIL_SYNC_INTERVAL_MINUTES);

        const syncAnchorMs = existing.lastSyncAt ? Date.parse(existing.lastSyncAt) : startedAtMs;
        const nextSyncAt =
          nextEndsAtMs !== null && nextSyncInterval !== null
            ? computeNextSyncAt({
                baseMs: Math.max(syncAnchorMs, nowMs - nextSyncInterval * 60_000),
                endsAtMs: nextEndsAtMs,
                syncIntervalMinutes: nextSyncInterval,
              })
            : null;

        const updated: CouncilSession = {
          ...existing,
          durationMinutes: nextDurationMinutes,
          syncIntervalMinutes: nextSyncInterval,
          endsAt: nextEndsAtMs === null ? null : isoFromMs(nextEndsAtMs),
          nextSyncAt,
          status:
            existing.status === "finalizing" && nextEndsAtMs !== null && nextEndsAtMs > nowMs
              ? "running"
              : existing.status,
          updatedAt: isoFromMs(nowMs),
        };
        yield* Ref.update(stateRef, (map) => {
          const next = new Map(map);
          next.set(updated.id, updated);
          return next;
        });
        yield* persistAndPublish;
        return { council: updated };
      }),
    );

  const broadcast = (
    input: CouncilBroadcastInput,
  ): Effect.Effect<CouncilBroadcastResult, CouncilError> =>
    mutationLock.withPermits(1)(
      Effect.gen(function* () {
        const existing = yield* requireCouncil(input.councilId);
        if (existing.archivedAt !== null) {
          return yield* councilError("conflict", "Cannot broadcast to an archived council.");
        }
        const activeMembers = existing.members.filter((member) => member.status !== "failed");
        if (activeMembers.length === 0) {
          return yield* councilError("conflict", "No active council members to broadcast to.");
        }
        const providers = yield* providerRegistry.getProviders;
        const deliveryResults = yield* Effect.forEach(
          activeMembers,
          (member) =>
            Effect.gen(function* () {
              const result = yield* sendToMemberWithFallback({
                council: existing,
                member,
                commandPrefix: "cmd:council:broadcast",
                text: input.text,
                attachments: [],
                createdBy: "user",
                creationSource: "web",
                providers,
              });
              if (result.ok) {
                return { ok: true as const, member: result.member };
              }
              yield* Effect.logWarning("Council broadcast delivery failed for member", {
                councilId: existing.id,
                threadId: member.threadId,
                cause: result.cause,
              });
              return { ok: false as const, member };
            }),
          { concurrency: 4 },
        );
        if (!deliveryResults.some((result) => result.ok)) {
          return yield* councilError(
            "launch_failed",
            "Could not deliver broadcast to any active council member.",
          );
        }
        const updatedMemberByThread = new Map(
          deliveryResults.map((result) => [result.member.threadId, result.member] as const),
        );
        const nowIso = isoFromMs(yield* Clock.currentTimeMillis);
        const base =
          existing.settledAt !== null ? withoutParentSettlementTracking(existing) : existing;
        let detachedFromParentSettledAt: IsoDateTime | undefined = base.detachedFromParentSettledAt;
        if (existing.settledAt !== null && existing.parentThreadId !== null) {
          const parentStatus = yield* getThreadShellStatus(existing.parentThreadId);
          if (
            parentStatus.ok &&
            parentStatus.shell !== null &&
            parentStatus.shell.deletedAt == null &&
            isThreadShellSettled(parentStatus.shell)
          ) {
            detachedFromParentSettledAt =
              formatOptionalDateTimeIso(parentStatus.shell.settledAt) ?? nowIso;
          }
        }
        const updated: CouncilSession = {
          ...base,
          settledAt: null,
          ...(detachedFromParentSettledAt !== undefined ? { detachedFromParentSettledAt } : {}),
          members: existing.members.map(
            (member) => updatedMemberByThread.get(member.threadId) ?? member,
          ),
          updatedAt: nowIso,
        };
        yield* Ref.update(stateRef, (map) => {
          const next = new Map(map);
          next.set(updated.id, updated);
          return next;
        });
        yield* persistAndPublish;
        return { council: updated };
      }),
    );

  const isActiveCouncilStatus = (status: CouncilSession["status"]): boolean =>
    status === "running" ||
    status === "syncing" ||
    status === "finalizing" ||
    status === "consolidating";

  const getThreadShellStatus = (
    threadId: ThreadId,
  ): Effect.Effect<
    | { readonly ok: true; readonly shell: OrchestrationV2ThreadShell | null }
    | { readonly ok: false }
  > => {
    if (typeof threadManagement.getThreadShell !== "function") {
      return Effect.succeed({ ok: false as const });
    }
    return threadManagement.getThreadShell(threadId).pipe(
      Effect.map((shell) => ({ ok: true as const, shell })),
      Effect.catchCause((cause) =>
        Cause.hasInterruptsOnly(cause) ? Effect.interrupt : Effect.succeed({ ok: false as const }),
      ),
    );
  };

  const isCouncilActivelyWorking = (council: CouncilSession): Effect.Effect<boolean> =>
    Effect.gen(function* () {
      if (isActiveCouncilStatus(council.status)) {
        return true;
      }
      if (typeof threadManagement.getThreadShell !== "function" || council.members.length === 0) {
        return false;
      }
      const statuses = yield* Effect.forEach(
        council.members,
        (member) => getThreadShellStatus(member.threadId),
        { concurrency: 8 },
      );
      return statuses.some(
        (status) =>
          status.ok &&
          status.shell !== null &&
          status.shell.deletedAt == null &&
          status.shell.archivedAt == null &&
          isShellBusy(status.shell),
      );
    });

  const getCouncilEffectiveFinishedMs = (council: CouncilSession): Effect.Effect<number | null> =>
    Effect.gen(function* () {
      const timestamps = [
        council.completedAt ? Date.parse(council.completedAt) : Number.NaN,
        Date.parse(council.updatedAt),
        Date.parse(council.startedAt),
      ].filter((ms) => Number.isFinite(ms));
      let latestMs = timestamps.length > 0 ? Math.max(...timestamps) : null;
      if (typeof threadManagement.getThreadShell === "function" && council.members.length > 0) {
        const statuses = yield* Effect.forEach(
          council.members,
          (member) => getThreadShellStatus(member.threadId),
          { concurrency: 8 },
        );
        for (const status of statuses) {
          if (
            !status.ok ||
            status.shell === null ||
            status.shell.deletedAt != null ||
            status.shell.archivedAt != null
          ) {
            continue;
          }
          const completedMs = dateTimeToMs(status.shell.latestRunCompletedAt);
          if (completedMs !== null && (latestMs === null || completedMs > latestMs)) {
            latestMs = completedMs;
          }
        }
      }
      return latestMs;
    });

  const settleMemberThread = Effect.fn("CouncilService.settleMemberThread")(function* (
    threadId: ThreadId,
    commandPrefix: string,
  ) {
    if (typeof threadManagement.dispatch !== "function") {
      return;
    }
    const shell = yield* threadManagement
      .getThreadShell(threadId)
      .pipe(Effect.orElseSucceed(() => null));
    if (shell === null || shell.deletedAt != null || shell.archivedAt != null) {
      return;
    }
    if (isThreadShellSettled(shell)) {
      return;
    }
    const cmdUuid = yield* randomUuidV4;
    yield* threadManagement
      .dispatch({
        type: "thread.settle",
        commandId: CommandId.make(`${commandPrefix}:${cmdUuid}`),
        threadId,
      })
      .pipe(
        Effect.catchCause((cause) =>
          Effect.logDebug("Council member thread settle deferred or skipped", {
            threadId,
            cause,
          }),
        ),
      );
  });

  const unsettleMemberThread = Effect.fn("CouncilService.unsettleMemberThread")(function* (
    threadId: ThreadId,
    commandPrefix: string,
  ) {
    if (typeof threadManagement.dispatch !== "function") {
      return;
    }
    const shell = yield* threadManagement
      .getThreadShell(threadId)
      .pipe(Effect.orElseSucceed(() => null));
    if (
      shell === null ||
      shell.deletedAt != null ||
      shell.archivedAt != null ||
      !isThreadShellSettled(shell)
    ) {
      return;
    }
    const cmdUuid = yield* randomUuidV4;
    yield* threadManagement
      .dispatch({
        type: "thread.unsettle",
        commandId: CommandId.make(`${commandPrefix}:${cmdUuid}`),
        threadId,
        reason: "user",
      })
      .pipe(
        Effect.catchCause((cause) =>
          Effect.logWarning("Council member thread unsettle failed", {
            threadId,
            cause,
          }),
        ),
      );
  });

  const archiveMemberThread = Effect.fn("CouncilService.archiveMemberThread")(function* (
    threadId: ThreadId,
    commandPrefix: string,
  ) {
    if (typeof threadManagement.dispatch !== "function") {
      return;
    }
    const shell = yield* threadManagement
      .getThreadShell(threadId)
      .pipe(Effect.orElseSucceed(() => null));
    if (shell === null || shell.deletedAt != null || shell.archivedAt != null) {
      return;
    }
    const cmdUuid = yield* randomUuidV4;
    yield* threadManagement
      .dispatch({
        type: "thread.archive",
        commandId: CommandId.make(`${commandPrefix}:${cmdUuid}`),
        threadId,
      })
      .pipe(
        Effect.catchCause((cause) =>
          Effect.logWarning("Council member thread archive failed", {
            threadId,
            cause,
          }),
        ),
      );
  });

  const unarchiveMemberThread = Effect.fn("CouncilService.unarchiveMemberThread")(function* (
    threadId: ThreadId,
    commandPrefix: string,
  ) {
    if (typeof threadManagement.dispatch !== "function") {
      return;
    }
    const shell = yield* threadManagement
      .getThreadShell(threadId)
      .pipe(Effect.orElseSucceed(() => null));
    if (shell === null || shell.deletedAt != null || shell.archivedAt == null) {
      return;
    }
    const cmdUuid = yield* randomUuidV4;
    yield* threadManagement
      .dispatch({
        type: "thread.unarchive",
        commandId: CommandId.make(`${commandPrefix}:${cmdUuid}`),
        threadId,
      })
      .pipe(
        Effect.catchCause((cause) =>
          Effect.logWarning("Council member thread unarchive failed", {
            threadId,
            cause,
          }),
        ),
      );
  });

  const deleteMemberThread = Effect.fn("CouncilService.deleteMemberThread")(function* (
    threadId: ThreadId,
    commandPrefix: string,
  ) {
    if (typeof threadManagement.dispatch !== "function") {
      return;
    }
    const shell = yield* threadManagement
      .getThreadShell(threadId)
      .pipe(Effect.orElseSucceed(() => null));
    if (shell === null || shell.deletedAt != null) {
      return;
    }
    const cmdUuid = yield* randomUuidV4;
    yield* threadManagement
      .dispatch({
        type: "thread.delete",
        commandId: CommandId.make(`${commandPrefix}:${cmdUuid}`),
        threadId,
      })
      .pipe(
        Effect.catchCause((cause) =>
          Effect.logWarning("Council member thread delete failed", {
            threadId,
            cause,
          }),
        ),
      );
  });

  const withoutParentSettlementTracking = (council: CouncilSession): CouncilSession => {
    const {
      settledByParent: _settledByParent,
      detachedFromParentSettledAt: _detachedFromParentSettledAt,
      ...rest
    } = council;
    return rest;
  };

  const withoutParentArchiveTracking = (council: CouncilSession): CouncilSession => {
    const {
      archivedByParent: _archivedByParent,
      detachedFromParentArchivedAt: _detachedFromParentArchivedAt,
      ...rest
    } = council;
    return rest;
  };

  const settleCouncilLocked = (
    councilId: CouncilId,
    options: { readonly byParent: boolean },
  ): Effect.Effect<CouncilSession | null> =>
    Effect.gen(function* () {
      const existing = (yield* Ref.get(stateRef)).get(councilId);
      if (!existing) {
        return null;
      }
      if (options.byParent && (existing.archivedAt !== null || existing.settledAt !== null)) {
        return existing;
      }
      const nowIso = isoFromMs(yield* Clock.currentTimeMillis);
      const wasActive = isActiveCouncilStatus(existing.status);
      const base = withoutParentSettlementTracking(existing);
      const updated: CouncilSession = {
        ...base,
        ...(wasActive
          ? {
              status: "stopped" as const,
              nextSyncAt: null,
              completedAt: existing.completedAt ?? nowIso,
            }
          : {}),
        settledAt: existing.settledAt ?? nowIso,
        ...(options.byParent ? { settledByParent: true } : {}),
        updatedAt: nowIso,
      };
      // Persist settled state first so any terminal run.updated event emitted while
      // interrupting active members sees council.settledAt !== null and settles the member.
      yield* Ref.update(stateRef, (map) => {
        const next = new Map(map);
        next.set(updated.id, updated);
        return next;
      });
      yield* persistAndPublish;

      yield* Effect.forEach(
        existing.members,
        (member) =>
          Effect.gen(function* () {
            if (wasActive || member.status === "active" || member.status === "pending") {
              yield* stopMemberThreadWork({
                council: existing,
                member,
                commandPrefix: "cmd:council:settle-stop",
                reason: options.byParent ? "Parent thread settled" : "Council settled by user",
              });
            }
            yield* settleMemberThread(member.threadId, "cmd:council:settle");
          }),
        { concurrency: "unbounded" },
      );

      return updated;
    });

  /**
   * When a brand-new council is created on `parentThreadId` (instead of
   * continuing an existing one), settle any older unsettled councils on that
   * parent that are not actively working. Siblings that are still actively
   * working stay unsettled so concurrent councils remain grouped together.
   */
  const settleSupersededSiblingCouncilsLocked = (
    parentThreadId: ThreadId,
    newCouncilId: CouncilId,
  ): Effect.Effect<void> =>
    Effect.gen(function* () {
      const siblings = Array.from((yield* Ref.get(stateRef)).values()).filter(
        (candidate) =>
          candidate.id !== newCouncilId &&
          candidate.parentThreadId === parentThreadId &&
          candidate.settledAt === null &&
          candidate.archivedAt === null,
      );
      for (const sibling of siblings) {
        if (yield* isCouncilActivelyWorking(sibling)) {
          continue;
        }
        yield* settleCouncilLocked(sibling.id, { byParent: false });
      }
    });

  const unsettleCouncilLocked = (
    councilId: CouncilId,
    options: { readonly byParent: boolean },
  ): Effect.Effect<CouncilSession | null> =>
    Effect.gen(function* () {
      const existing = (yield* Ref.get(stateRef)).get(councilId);
      if (!existing) {
        return null;
      }
      if (
        options.byParent &&
        (!existing.settledByParent || existing.settledAt === null || existing.archivedAt !== null)
      ) {
        return existing;
      }
      if (existing.settledAt === null) {
        return existing;
      }
      const nowIso = isoFromMs(yield* Clock.currentTimeMillis);
      let detachedFromParentSettledAt: IsoDateTime | undefined;
      if (!options.byParent && existing.parentThreadId !== null) {
        const parentStatus = yield* getThreadShellStatus(existing.parentThreadId);
        if (
          parentStatus.ok &&
          parentStatus.shell !== null &&
          parentStatus.shell.deletedAt == null &&
          isThreadShellSettled(parentStatus.shell)
        ) {
          detachedFromParentSettledAt =
            formatOptionalDateTimeIso(parentStatus.shell.settledAt) ?? nowIso;
        }
      }
      const updated: CouncilSession = {
        ...withoutParentSettlementTracking(existing),
        settledAt: null,
        ...(detachedFromParentSettledAt !== undefined ? { detachedFromParentSettledAt } : {}),
        updatedAt: nowIso,
      };
      yield* Ref.update(stateRef, (map) => {
        const next = new Map(map);
        next.set(updated.id, updated);
        return next;
      });
      yield* persistAndPublish;

      yield* Effect.forEach(
        existing.members,
        (member) => unsettleMemberThread(member.threadId, "cmd:council:unsettle"),
        { concurrency: "unbounded" },
      );

      return updated;
    });

  const archiveCouncilLocked = (
    councilId: CouncilId,
    options: { readonly byParent: boolean },
  ): Effect.Effect<CouncilSession | null> =>
    Effect.gen(function* () {
      const existing = (yield* Ref.get(stateRef)).get(councilId);
      if (!existing) {
        return null;
      }
      if (options.byParent && existing.archivedAt !== null) {
        return existing;
      }
      const nowIso = isoFromMs(yield* Clock.currentTimeMillis);
      const wasActive = isActiveCouncilStatus(existing.status);
      const base = withoutParentArchiveTracking(existing);
      const updated: CouncilSession = {
        ...base,
        ...(wasActive
          ? {
              status: "stopped" as const,
              nextSyncAt: null,
              completedAt: existing.completedAt ?? nowIso,
            }
          : {}),
        archivedAt: existing.archivedAt ?? nowIso,
        ...(options.byParent ? { archivedByParent: true } : {}),
        updatedAt: nowIso,
      };
      yield* Ref.update(stateRef, (map) => {
        const next = new Map(map);
        next.set(updated.id, updated);
        return next;
      });
      yield* persistAndPublish;

      yield* Effect.forEach(
        existing.members,
        (member) =>
          Effect.gen(function* () {
            if (wasActive || member.status === "active" || member.status === "pending") {
              yield* stopMemberThreadWork({
                council: existing,
                member,
                commandPrefix: "cmd:council:archive-stop",
                reason: options.byParent ? "Parent thread archived" : "Council archived by user",
              });
            }
            yield* archiveMemberThread(member.threadId, "cmd:council:archive");
          }),
        { concurrency: "unbounded" },
      );

      return updated;
    });

  const unarchiveCouncilLocked = (
    councilId: CouncilId,
    options: { readonly byParent: boolean },
  ): Effect.Effect<CouncilSession | null> =>
    Effect.gen(function* () {
      const existing = (yield* Ref.get(stateRef)).get(councilId);
      if (!existing) {
        return null;
      }
      if (options.byParent && (!existing.archivedByParent || existing.archivedAt === null)) {
        return existing;
      }
      if (existing.archivedAt === null) {
        return existing;
      }
      const nowIso = isoFromMs(yield* Clock.currentTimeMillis);
      let detachedFromParentArchivedAt: IsoDateTime | undefined;
      if (!options.byParent && existing.parentThreadId !== null) {
        const parentStatus = yield* getThreadShellStatus(existing.parentThreadId);
        if (
          parentStatus.ok &&
          parentStatus.shell !== null &&
          parentStatus.shell.deletedAt == null &&
          parentStatus.shell.archivedAt != null
        ) {
          detachedFromParentArchivedAt =
            formatOptionalDateTimeIso(parentStatus.shell.archivedAt) ?? nowIso;
        }
      }
      const updated: CouncilSession = {
        ...withoutParentArchiveTracking(existing),
        archivedAt: null,
        ...(detachedFromParentArchivedAt !== undefined ? { detachedFromParentArchivedAt } : {}),
        updatedAt: nowIso,
      };
      yield* Ref.update(stateRef, (map) => {
        const next = new Map(map);
        next.set(updated.id, updated);
        return next;
      });
      yield* persistAndPublish;

      yield* Effect.forEach(
        existing.members,
        (member) => unarchiveMemberThread(member.threadId, "cmd:council:unarchive"),
        { concurrency: "unbounded" },
      );

      return updated;
    });

  const deleteCouncilLocked = (councilId: CouncilId): Effect.Effect<boolean> =>
    Effect.gen(function* () {
      const existing = (yield* Ref.get(stateRef)).get(councilId);
      if (!existing) {
        return false;
      }
      const wasActive = isActiveCouncilStatus(existing.status);
      yield* Ref.update(stateRef, (current) => {
        const next = new Map(current);
        next.delete(councilId);
        return next;
      });
      yield* persistAndPublish;

      yield* Effect.forEach(
        existing.members,
        (member) =>
          Effect.gen(function* () {
            if (wasActive || member.status === "active" || member.status === "pending") {
              yield* stopMemberThreadWork({
                council: existing,
                member,
                commandPrefix: "cmd:council:delete-stop",
                reason: "Council deleted",
              });
            }
            yield* deleteMemberThread(member.threadId, "cmd:council:delete");
          }),
        { concurrency: "unbounded" },
      );

      return true;
    });

  const settle = (input: CouncilSettleInput): Effect.Effect<CouncilSettleResult, CouncilError> =>
    mutationLock.withPermits(1)(
      Effect.gen(function* () {
        yield* requireCouncil(input.councilId);
        const council = yield* settleCouncilLocked(input.councilId, { byParent: false });
        if (!council) {
          return yield* councilError("not_found", `Council "${input.councilId}" was not found.`);
        }
        return { council };
      }),
    );

  const unsettle = (
    input: CouncilUnsettleInput,
  ): Effect.Effect<CouncilUnsettleResult, CouncilError> =>
    mutationLock.withPermits(1)(
      Effect.gen(function* () {
        yield* requireCouncil(input.councilId);
        const council = yield* unsettleCouncilLocked(input.councilId, { byParent: false });
        if (!council) {
          return yield* councilError("not_found", `Council "${input.councilId}" was not found.`);
        }
        return { council };
      }),
    );

  const archive = (input: CouncilArchiveInput): Effect.Effect<CouncilArchiveResult, CouncilError> =>
    mutationLock.withPermits(1)(
      Effect.gen(function* () {
        yield* requireCouncil(input.councilId);
        const council = yield* archiveCouncilLocked(input.councilId, { byParent: false });
        if (!council) {
          return yield* councilError("not_found", `Council "${input.councilId}" was not found.`);
        }
        return { council };
      }),
    );

  const unarchive = (
    input: CouncilUnarchiveInput,
  ): Effect.Effect<CouncilUnarchiveResult, CouncilError> =>
    mutationLock.withPermits(1)(
      Effect.gen(function* () {
        yield* requireCouncil(input.councilId);
        const council = yield* unarchiveCouncilLocked(input.councilId, { byParent: false });
        if (!council) {
          return yield* councilError("not_found", `Council "${input.councilId}" was not found.`);
        }
        return { council };
      }),
    );

  const remove = (input: CouncilDeleteInput): Effect.Effect<CouncilDeleteResult, CouncilError> =>
    mutationLock.withPermits(1)(
      Effect.map(deleteCouncilLocked(input.councilId), (deleted) => ({ deleted })),
    );

  const evaluateCouncil = Effect.fn("CouncilService.evaluateCouncil")(function* (
    council: CouncilSession,
    nowMs: number,
  ) {
    if (council.settledAt !== null || council.archivedAt !== null) {
      return;
    }
    if (
      council.status !== "running" &&
      council.status !== "finalizing" &&
      council.status !== "consolidating"
    ) {
      return;
    }

    if (council.status === "consolidating") {
      const nowIso = isoFromMs(nowMs);
      if (council.parentThreadId === null) {
        const completed: CouncilSession = {
          ...council,
          status: "completed",
          nextSyncAt: null,
          completedAt: council.completedAt ?? nowIso,
          updatedAt: nowIso,
        };
        yield* Ref.update(stateRef, (map) => {
          const next = new Map(map);
          next.set(completed.id, completed);
          return next;
        });
        yield* persistAndPublish;
        return;
      }

      const parentShell = yield* threadManagement
        .getThreadShell(council.parentThreadId)
        .pipe(Effect.orElseSucceed(() => null));
      if (parentShell === null) {
        const completed: CouncilSession = {
          ...council,
          status: "completed",
          nextSyncAt: null,
          consolidationError: "Parent thread is no longer available.",
          completedAt: council.completedAt ?? nowIso,
          updatedAt: nowIso,
        };
        yield* Ref.update(stateRef, (map) => {
          const next = new Map(map);
          next.set(completed.id, completed);
          return next;
        });
        yield* persistAndPublish;
        return;
      }

      const triggeredMs = council.consolidationTriggeredAt
        ? Date.parse(council.consolidationTriggeredAt)
        : Date.parse(council.startedAt);
      const latestCompletedAtMs = dateTimeToMs(parentShell.latestRunCompletedAt);
      const parentFinished =
        !isShellBusy(parentShell) &&
        latestCompletedAtMs !== null &&
        latestCompletedAtMs >= triggeredMs;
      if (parentFinished) {
        const completed: CouncilSession = {
          ...council,
          status: "completed",
          nextSyncAt: null,
          consolidationError: parentShell.lastError ?? null,
          completedAt: nowIso,
          updatedAt: nowIso,
        };
        yield* Ref.update(stateRef, (map) => {
          const next = new Map(map);
          next.set(completed.id, completed);
          return next;
        });
        yield* persistAndPublish;
      }
      return;
    }

    let currentCouncil = council;
    let activeMembers = currentCouncil.members.filter(
      (member) => member.status === "active" || member.status === "pending",
    );
    if (activeMembers.length === 0) {
      const nowIso = isoFromMs(nowMs);
      const failed: CouncilSession = {
        ...currentCouncil,
        status: "failed",
        nextSyncAt: null,
        completedAt: currentCouncil.completedAt ?? nowIso,
        updatedAt: nowIso,
      };
      yield* Ref.update(stateRef, (map) => {
        const next = new Map(map);
        next.set(failed.id, failed);
        return next;
      });
      yield* persistAndPublish;
      return;
    }

    const rawShells = yield* Effect.forEach(
      activeMembers,
      (member) =>
        threadManagement.getThreadShell(member.threadId).pipe(Effect.orElseSucceed(() => null)),
      { concurrency: 4 },
    );

    const missingThreadIds = new Set<ThreadId>();
    const liveEntries: Array<{
      readonly member: CouncilMember;
      readonly shell: NonNullable<(typeof rawShells)[number]>;
    }> = [];
    for (let i = 0; i < activeMembers.length; i += 1) {
      const shell = rawShells[i] ?? null;
      const member = activeMembers[i]!;
      if (shell === null || shell.deletedAt != null) {
        missingThreadIds.add(member.threadId);
      } else {
        liveEntries.push({ member, shell });
      }
    }

    if (missingThreadIds.size > 0) {
      const nowIso = isoFromMs(nowMs);
      const updatedMembers = currentCouncil.members.map((member) =>
        missingThreadIds.has(member.threadId)
          ? {
              ...member,
              status: "failed" as const,
              error: member.error ?? "Member thread was deleted or unavailable",
            }
          : member,
      );
      const remaining = updatedMembers.filter(
        (member) => member.status === "active" || member.status === "pending",
      );
      currentCouncil = {
        ...currentCouncil,
        members: updatedMembers,
        status: remaining.length === 0 ? "failed" : currentCouncil.status,
        nextSyncAt: remaining.length === 0 ? null : currentCouncil.nextSyncAt,
        completedAt:
          remaining.length === 0
            ? (currentCouncil.completedAt ?? nowIso)
            : currentCouncil.completedAt,
        updatedAt: nowIso,
      };
      yield* Ref.update(stateRef, (map) => {
        const next = new Map(map);
        next.set(currentCouncil.id, currentCouncil);
        return next;
      });
      yield* persistAndPublish;
      if (remaining.length === 0) {
        return;
      }
      activeMembers = remaining;
    }

    // Automatic runtime turn-start / provider fallback: if a seat failed on its
    // current provider (e.g. OMP `Model not found` or `401 api_key_expired`)
    // and has a remaining fallback provider (e.g. native `claudeAgent` / `codex`),
    // switch the thread to the fallback and retry before advancing sync/consolidation.
    const hasPotentialFailure = liveEntries.some(
      ({ shell }) =>
        !isShellBusy(shell) &&
        (shell.lastError !== null ||
          (shell.status as string) === "failed" ||
          (shell.latestVisibleMessage === null && shell.latestRunCompletedAt !== null)),
    );
    if (hasPotentialFailure) {
      const providers = yield* providerRegistry.getProviders;
      const recoveredByThread = new Map<ThreadId, CouncilMember>();
      for (const { member, shell } of liveEntries) {
        const recovered = yield* tryRecoverFailedMember({
          council: currentCouncil,
          member,
          shell,
          providers,
        });
        if (recovered !== null) {
          recoveredByThread.set(member.threadId, recovered);
        }
      }
      if (recoveredByThread.size > 0) {
        const nowIso = isoFromMs(nowMs);
        currentCouncil = {
          ...currentCouncil,
          members: currentCouncil.members.map(
            (member) => recoveredByThread.get(member.threadId) ?? member,
          ),
          updatedAt: nowIso,
        };
        yield* Ref.update(stateRef, (map) => {
          const next = new Map(map);
          next.set(currentCouncil.id, currentCouncil);
          return next;
        });
        yield* persistAndPublish;
        // Recovered seats just started a fresh run on their fallback provider;
        // wait for the next tick before evaluating completion/sync transitions.
        return;
      }
    }

    const roundStartedMs = Date.parse(currentCouncil.startedAt);
    const memberStates = liveEntries.map(({ shell }) => {
      const isBusy = isShellBusy(shell);
      const latestCompletedAtMs = dateTimeToMs(shell.latestRunCompletedAt);
      const hasCompletedRun =
        !isBusy && latestCompletedAtMs !== null && latestCompletedAtMs >= roundStartedMs;
      return { isBusy, hasCompletedRun, latestCompletedAtMs };
    });

    const allMembersIdleWithRun = memberStates.every(
      (state) => !state.isBusy && state.hasCompletedRun,
    );

    const hasNoQueuedRuns = Effect.forEach(
      liveEntries,
      ({ member }) =>
        threadManagement.getThreadRecords(member.threadId, ["runs"]).pipe(
          Effect.orElseSucceed(() => null),
          Effect.map((records) =>
            Array.isArray(records?.runs)
              ? records.runs.some((run) => run.status === "queued")
              : false,
          ),
        ),
      { concurrency: 4 },
    ).pipe(Effect.map((checks) => checks.every((hasQueued) => !hasQueued)));

    if (currentCouncil.status === "finalizing") {
      const finalSyncMs = currentCouncil.finalSyncTriggeredAt
        ? Date.parse(currentCouncil.finalSyncTriggeredAt)
        : Date.parse(currentCouncil.startedAt);
      const shellsCompletedFinalTurn = memberStates.every(
        (state) =>
          !state.isBusy &&
          state.latestCompletedAtMs !== null &&
          state.latestCompletedAtMs >= finalSyncMs,
      );
      if (shellsCompletedFinalTurn) {
        if (yield* hasNoQueuedRuns) {
          // Automatically consolidate council findings back into the parent thread
          // (or mark completed immediately for legacy parentless councils).
          yield* dispatchConsolidation({ council: currentCouncil, nowMs, manual: false });
        }
      }
      return;
    }

    // Status is "running":
    // No-timer (single-pass) mode: each member completes 1 independent pass,
    // then all members sync once when done and consolidate back into the parent chat.
    if (currentCouncil.endsAt === null) {
      if (currentCouncil.syncCount === 0) {
        if (allMembersIdleWithRun && (yield* hasNoQueuedRuns)) {
          if (activeMembers.length <= 1) {
            yield* dispatchConsolidation({ council: currentCouncil, nowMs, manual: false });
          } else {
            yield* dispatchSyncRound({ council: currentCouncil, mode: "final_one_pass", nowMs });
          }
        }
        return;
      }

      const lastSyncMs = currentCouncil.lastSyncAt
        ? Date.parse(currentCouncil.lastSyncAt)
        : Date.parse(currentCouncil.startedAt);
      const allCompletedSinceSync = memberStates.every(
        (state) =>
          !state.isBusy &&
          state.latestCompletedAtMs !== null &&
          state.latestCompletedAtMs >= lastSyncMs,
      );
      if (allCompletedSinceSync) {
        if (activeMembers.length <= 1) {
          yield* dispatchConsolidation({ council: currentCouncil, nowMs, manual: false });
        } else {
          yield* dispatchSyncRound({ council: currentCouncil, mode: "final_one_pass", nowMs });
        }
      }
      return;
    }

    // Timed mode:
    const endsAtMs = Date.parse(currentCouncil.endsAt);
    const nextSyncAtMs = currentCouncil.nextSyncAt ? Date.parse(currentCouncil.nextSyncAt) : null;

    // 1. Timer expired -> always trigger final peer sync & wrap-up.
    if (nowMs >= endsAtMs) {
      yield* dispatchSyncRound({ council: currentCouncil, mode: "final_timer", nowMs });
      return;
    }

    // 2. Periodic check-in timer reached (e.g. every 30 minutes).
    if (nextSyncAtMs !== null && nowMs >= nextSyncAtMs) {
      yield* dispatchSyncRound({ council: currentCouncil, mode: "periodic", nowMs });
      return;
    }

    // 3. All members finished their initial pass early with zero syncs yet:
    //    guarantee at least one peer sync before final output without leaving
    //    everyone sitting idle until the 30m mark.
    if (currentCouncil.syncCount === 0 && allMembersIdleWithRun && (yield* hasNoQueuedRuns)) {
      yield* dispatchSyncRound({ council: currentCouncil, mode: "early_idle", nowMs });
      return;
    }
  });

  const reconcileCouncilLifecycleLocked = Effect.fn(
    "CouncilService.reconcileCouncilLifecycleLocked",
  )(function* () {
    if (typeof threadManagement.getThreadShell !== "function") {
      yield* Ref.set(lastLifecycleReconcileMsRef, yield* Clock.currentTimeMillis);
      return;
    }
    const councils = Array.from((yield* Ref.get(stateRef)).values());
    let dirtyMetadata = false;

    for (const initialCouncil of councils) {
      // 1. Reconcile council lifecycle against its parent thread so upgrades from
      //    older server builds, crashes mid-cascade, or missed events never leave
      //    orphaned active councils under settled/archived parents.
      if (initialCouncil.parentThreadId !== null) {
        const parentStatus = yield* getThreadShellStatus(initialCouncil.parentThreadId);
        if (
          parentStatus.ok &&
          parentStatus.shell !== null &&
          parentStatus.shell.deletedAt == null
        ) {
          const parentShell = parentStatus.shell;
          const parentArchivedIso = formatOptionalDateTimeIso(parentShell.archivedAt);
          const parentSettled = isThreadShellSettled(parentShell);
          const parentSettledIso = formatOptionalDateTimeIso(parentShell.settledAt);

          if (parentArchivedIso !== null && initialCouncil.archivedAt === null) {
            if (initialCouncil.detachedFromParentArchivedAt !== parentArchivedIso) {
              yield* archiveCouncilLocked(initialCouncil.id, { byParent: true });
            }
          } else if (
            parentArchivedIso === null &&
            initialCouncil.archivedAt !== null &&
            initialCouncil.archivedByParent === true
          ) {
            yield* unarchiveCouncilLocked(initialCouncil.id, { byParent: true });
          } else if (
            parentArchivedIso === null &&
            initialCouncil.detachedFromParentArchivedAt !== undefined
          ) {
            const current = (yield* Ref.get(stateRef)).get(initialCouncil.id);
            if (current && current.detachedFromParentArchivedAt !== undefined) {
              const cleaned = withoutParentArchiveTracking(current);
              yield* Ref.update(stateRef, (map) => {
                const next = new Map(map);
                next.set(cleaned.id, cleaned);
                return next;
              });
              dirtyMetadata = true;
            }
          }

          const afterArchive = (yield* Ref.get(stateRef)).get(initialCouncil.id);
          if (afterArchive && parentArchivedIso === null && afterArchive.archivedAt === null) {
            if (parentSettled && afterArchive.settledAt === null) {
              const explicitlyDetached =
                parentSettledIso !== null &&
                afterArchive.detachedFromParentSettledAt === parentSettledIso;
              if (!explicitlyDetached) {
                yield* settleCouncilLocked(afterArchive.id, { byParent: true });
              }
            } else if (
              !parentSettled &&
              afterArchive.settledAt !== null &&
              afterArchive.settledByParent === true
            ) {
              yield* unsettleCouncilLocked(afterArchive.id, { byParent: true });
            } else if (!parentSettled && afterArchive.detachedFromParentSettledAt !== undefined) {
              const cleaned = withoutParentSettlementTracking(afterArchive);
              yield* Ref.update(stateRef, (map) => {
                const next = new Map(map);
                next.set(cleaned.id, cleaned);
                return next;
              });
              dirtyMetadata = true;
            }
          }
        }
      }

      // 2. Reconcile council record and member threads with each other (including
      //    legacy standalone councils whose member threads were settled directly).
      const current = (yield* Ref.get(stateRef)).get(initialCouncil.id);
      if (!current || current.members.length === 0) {
        continue;
      }
      const memberStatuses = yield* Effect.forEach(
        current.members,
        (member) =>
          Effect.map(getThreadShellStatus(member.threadId), (status) => ({
            member,
            status,
          })),
        { concurrency: 8 },
      );

      if (current.archivedAt !== null) {
        for (const { member, status } of memberStatuses) {
          if (
            status.ok &&
            status.shell !== null &&
            status.shell.deletedAt == null &&
            status.shell.archivedAt == null
          ) {
            yield* archiveMemberThread(member.threadId, "cmd:council:reconcile-archive");
          }
        }
        continue;
      }

      if (current.settledAt !== null) {
        for (const { member, status } of memberStatuses) {
          if (
            status.ok &&
            status.shell !== null &&
            status.shell.deletedAt == null &&
            status.shell.archivedAt == null &&
            !isThreadShellSettled(status.shell) &&
            !isShellBusy(status.shell)
          ) {
            yield* settleMemberThread(member.threadId, "cmd:council:reconcile-settle");
          }
        }
        continue;
      }

      const allMembersPresent = memberStatuses.every(
        ({ status }) => status.ok && status.shell !== null && status.shell.deletedAt == null,
      );
      if (!allMembersPresent) {
        continue;
      }
      const memberShells = memberStatuses.map(({ status }) =>
        status.ok ? status.shell! : null,
      ) as ReadonlyArray<OrchestrationV2ThreadShell>;

      if (memberShells.every((shell) => shell.archivedAt != null)) {
        const nowIso = isoFromMs(yield* Clock.currentTimeMillis);
        const archivedAt =
          latestIsoDateTime(
            memberShells.map((shell) => formatOptionalDateTimeIso(shell.archivedAt)),
          ) ?? nowIso;
        const wasActive = isActiveCouncilStatus(current.status);
        const updated: CouncilSession = {
          ...withoutParentArchiveTracking(current),
          ...(wasActive
            ? {
                status: "stopped" as const,
                nextSyncAt: null,
                completedAt: current.completedAt ?? archivedAt,
              }
            : {}),
          archivedAt,
          updatedAt: nowIso,
        };
        yield* Ref.update(stateRef, (map) => {
          const next = new Map(map);
          next.set(updated.id, updated);
          return next;
        });
        dirtyMetadata = true;
      } else if (
        !isActiveCouncilStatus(current.status) &&
        memberShells.every((shell) => isThreadShellSettled(shell))
      ) {
        const nowIso = isoFromMs(yield* Clock.currentTimeMillis);
        const settledAt =
          latestIsoDateTime(
            memberShells.map((shell) => formatOptionalDateTimeIso(shell.settledAt)),
          ) ?? nowIso;
        const updated: CouncilSession = {
          ...withoutParentSettlementTracking(current),
          settledAt,
          updatedAt: nowIso,
        };
        yield* Ref.update(stateRef, (map) => {
          const next = new Map(map);
          next.set(updated.id, updated);
          return next;
        });
        dirtyMetadata = true;
      }
    }

    // 3. Reconcile superseded sibling councils on the same parent thread:
    //    when a newer non-archived council was created strictly after an older
    //    unsettled council had already finished (and the older council is not
    //    actively working and was not reopened/touched afterward), settle the
    //    older council. Councils that overlapped while working stay together
    //    as a concurrent pair/group until a later council supersedes them.
    const councilsByParent = new Map<ThreadId, CouncilSession[]>();
    for (const council of (yield* Ref.get(stateRef)).values()) {
      if (council.parentThreadId === null) continue;
      const list = councilsByParent.get(council.parentThreadId);
      if (list) {
        list.push(council);
      } else {
        councilsByParent.set(council.parentThreadId, [council]);
      }
    }
    for (const parentCouncils of councilsByParent.values()) {
      if (parentCouncils.length < 2) continue;
      const liveReferenceCouncils = parentCouncils.filter((council) => council.archivedAt === null);
      if (liveReferenceCouncils.length < 2) continue;
      const ordered = [...parentCouncils].sort((left, right) =>
        left.createdAt.localeCompare(right.createdAt),
      );
      for (const candidate of ordered) {
        if (candidate.settledAt !== null || candidate.archivedAt !== null) {
          continue;
        }
        if (yield* isCouncilActivelyWorking(candidate)) {
          continue;
        }
        const finishedMs = yield* getCouncilEffectiveFinishedMs(candidate);
        if (finishedMs === null) {
          continue;
        }
        const supersededByNewer = liveReferenceCouncils.some((other) => {
          if (other.id === candidate.id) return false;
          const otherCreatedMs = Date.parse(other.createdAt);
          return Number.isFinite(otherCreatedMs) && otherCreatedMs > finishedMs;
        });
        if (supersededByNewer) {
          yield* settleCouncilLocked(candidate.id, { byParent: false });
        }
      }
    }

    if (dirtyMetadata) {
      yield* persistAndPublish;
    }
    yield* Ref.set(lastLifecycleReconcileMsRef, yield* Clock.currentTimeMillis);
  });

  const reconcileCouncilLifecycle: Effect.Effect<void> = mutationLock
    .withPermits(1)(reconcileCouncilLifecycleLocked())
    .pipe(
      Effect.catchCause((cause) =>
        Cause.hasInterruptsOnly(cause)
          ? Effect.interrupt
          : Effect.logWarning("Council lifecycle reconciliation failed", { cause }),
      ),
    );

  const tick = (): Effect.Effect<void> =>
    Effect.gen(function* () {
      const snapshot = yield* Ref.get(stateRef);
      if (snapshot.size === 0) {
        return;
      }
      const nowMs = yield* Clock.currentTimeMillis;
      const lastReconcileMs = yield* Ref.get(lastLifecycleReconcileMsRef);
      const shouldReconcile = nowMs - lastReconcileMs >= LIFECYCLE_RECONCILE_INTERVAL_MS;
      let hasActive = false;
      for (const council of snapshot.values()) {
        if (
          council.settledAt === null &&
          council.archivedAt === null &&
          isActiveCouncilStatus(council.status)
        ) {
          hasActive = true;
          break;
        }
      }
      if (!hasActive && !shouldReconcile) {
        return;
      }
      yield* mutationLock.withPermits(1)(
        Effect.gen(function* () {
          if (shouldReconcile) {
            yield* reconcileCouncilLifecycleLocked();
          }
          if (!hasActive) {
            return;
          }
          const evalNowMs = yield* Clock.currentTimeMillis;
          const councils = yield* Ref.get(stateRef);
          for (const council of councils.values()) {
            if (
              council.settledAt !== null ||
              council.archivedAt !== null ||
              !isActiveCouncilStatus(council.status)
            ) {
              continue;
            }
            yield* evaluateCouncil(council, evalNowMs);
          }
        }),
      );
    });

  const handleParentUnsettled = (parentThreadId: ThreadId): Effect.Effect<void> =>
    Effect.gen(function* () {
      const snapshot = yield* Ref.get(stateRef);
      const settleTargets = Array.from(snapshot.values()).filter(
        (council) =>
          council.parentThreadId === parentThreadId &&
          council.settledAt !== null &&
          council.settledByParent === true &&
          council.archivedAt === null,
      );
      const detachedTargets = Array.from(snapshot.values()).filter(
        (council) =>
          council.parentThreadId === parentThreadId &&
          council.settledAt === null &&
          council.detachedFromParentSettledAt !== undefined,
      );
      if (settleTargets.length === 0 && detachedTargets.length === 0) return;
      yield* mutationLock.withPermits(1)(
        Effect.gen(function* () {
          yield* Effect.forEach(
            settleTargets,
            (council) => unsettleCouncilLocked(council.id, { byParent: true }),
            { discard: true },
          );
          if (detachedTargets.length > 0) {
            let cleared = false;
            yield* Ref.update(stateRef, (map) => {
              const next = new Map(map);
              for (const target of detachedTargets) {
                const current = next.get(target.id);
                if (
                  current &&
                  current.settledAt === null &&
                  current.detachedFromParentSettledAt !== undefined
                ) {
                  next.set(current.id, withoutParentSettlementTracking(current));
                  cleared = true;
                }
              }
              return next;
            });
            if (cleared) {
              yield* persistAndPublish;
            }
          }
        }),
      );
    });

  const handleDomainEvent = (event: OrchestrationV2DomainEvent): Effect.Effect<void> =>
    Effect.gen(function* () {
      switch (event.type) {
        case "thread.settled": {
          const parentThreadId = event.payload.id;
          const snapshot = yield* Ref.get(stateRef);
          const targets = Array.from(snapshot.values()).filter(
            (council) =>
              council.parentThreadId === parentThreadId &&
              council.settledAt === null &&
              council.archivedAt === null,
          );
          if (targets.length === 0) return;
          yield* mutationLock.withPermits(1)(
            Effect.forEach(
              targets,
              (council) => settleCouncilLocked(council.id, { byParent: true }),
              { discard: true },
            ),
          );
          return;
        }
        case "thread.unsettled": {
          yield* handleParentUnsettled(event.payload.id);
          return;
        }
        case "thread.pinned": {
          if (!isThreadShellSettled(event.payload)) {
            yield* handleParentUnsettled(event.payload.id);
          }
          return;
        }
        case "thread.archived": {
          const parentThreadId = event.payload.id;
          const snapshot = yield* Ref.get(stateRef);
          const targets = Array.from(snapshot.values()).filter(
            (council) => council.parentThreadId === parentThreadId && council.archivedAt === null,
          );
          if (targets.length === 0) return;
          yield* mutationLock.withPermits(1)(
            Effect.forEach(
              targets,
              (council) => archiveCouncilLocked(council.id, { byParent: true }),
              { discard: true },
            ),
          );
          return;
        }
        case "thread.unarchived": {
          const parentThreadId = event.payload.id;
          const snapshot = yield* Ref.get(stateRef);
          const archiveTargets = Array.from(snapshot.values()).filter(
            (council) =>
              council.parentThreadId === parentThreadId &&
              council.archivedAt !== null &&
              council.archivedByParent === true,
          );
          const detachedTargets = Array.from(snapshot.values()).filter(
            (council) =>
              council.parentThreadId === parentThreadId &&
              council.archivedAt === null &&
              council.detachedFromParentArchivedAt !== undefined,
          );
          if (archiveTargets.length === 0 && detachedTargets.length === 0) return;
          yield* mutationLock.withPermits(1)(
            Effect.gen(function* () {
              yield* Effect.forEach(
                archiveTargets,
                (council) => unarchiveCouncilLocked(council.id, { byParent: true }),
                { discard: true },
              );
              if (detachedTargets.length > 0) {
                let cleared = false;
                yield* Ref.update(stateRef, (map) => {
                  const next = new Map(map);
                  for (const target of detachedTargets) {
                    const current = next.get(target.id);
                    if (
                      current &&
                      current.archivedAt === null &&
                      current.detachedFromParentArchivedAt !== undefined
                    ) {
                      next.set(current.id, withoutParentArchiveTracking(current));
                      cleared = true;
                    }
                  }
                  return next;
                });
                if (cleared) {
                  yield* persistAndPublish;
                }
              }
            }),
          );
          return;
        }
        case "thread.deleted": {
          const parentThreadId = event.payload.id;
          const snapshot = yield* Ref.get(stateRef);
          const targets = Array.from(snapshot.values()).filter(
            (council) => council.parentThreadId === parentThreadId,
          );
          if (targets.length === 0) return;
          yield* mutationLock.withPermits(1)(
            Effect.forEach(targets, (council) => deleteCouncilLocked(council.id), {
              discard: true,
            }),
          );
          return;
        }
        case "run.updated": {
          if (!ThreadManagementService.isTerminalRunStatus(event.payload.status)) {
            return;
          }
          const memberThreadId = event.payload.threadId;
          const snapshot = yield* Ref.get(stateRef);
          let belongsToSettledCouncil = false;
          for (const council of snapshot.values()) {
            if (
              council.settledAt !== null &&
              council.archivedAt === null &&
              council.members.some((member) => member.threadId === memberThreadId)
            ) {
              belongsToSettledCouncil = true;
              break;
            }
          }
          if (belongsToSettledCouncil) {
            yield* settleMemberThread(memberThreadId, "cmd:council:settle-deferred");
          }
          return;
        }
        default:
          return;
      }
    }).pipe(
      Effect.catchCause((cause) =>
        Cause.hasInterruptsOnly(cause)
          ? Effect.interrupt
          : Effect.logWarning("Council domain event handling failed", {
              eventType: event.type,
              cause,
            }),
      ),
    );

  if (threadManagement.streamDomainEvents !== undefined) {
    const runDomainEventStream: Effect.Effect<void> = Effect.gen(function* () {
      let attempt = 0;
      while (true) {
        if (attempt > 0) {
          yield* reconcileCouncilLifecycle;
        }
        const exit = yield* Effect.exit(
          threadManagement.streamDomainEvents!.pipe(Stream.runForEach(handleDomainEvent)),
        );
        if (Exit.isSuccess(exit)) {
          return;
        }
        if (Cause.hasInterruptsOnly(exit.cause)) {
          return yield* Effect.interrupt;
        }
        attempt += 1;
        yield* Effect.logWarning("Council domain event stream stopped; retrying", {
          attempt,
          cause: exit.cause,
        });
        yield* Effect.sleep(DOMAIN_EVENT_STREAM_RETRY_DELAY);
      }
    });
    yield* Effect.forkScoped(runDomainEventStream);
  }

  // Reconcile persisted councils against current parent/member thread state
  // before serving snapshots so legacy upgrades or missed events never orphan
  // councils in the sidebar.
  yield* reconcileCouncilLifecycle;

  return CouncilService.of({
    list: () => snapshotList,
    subscribeList: () =>
      Stream.unwrap(
        subscribeBeforeSnapshot(updates, snapshotList, mutationLock).pipe(
          Effect.map(({ latest, changes }) => Stream.concat(Stream.succeed(latest), changes)),
        ),
      ),
    get: (input) =>
      Effect.map(Ref.get(stateRef), (map) => ({
        council: map.get(input.councilId) ?? null,
      })),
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
    delete: remove,
    tick,
  });
});

/** Live layer: creates the CouncilService and registers its periodic timer with Scheduler. */
export const layer: Layer.Layer<
  CouncilService,
  never,
  | ServerConfig.ServerConfig
  | FileSystem.FileSystem
  | Path.Path
  | ProviderRegistry.ProviderRegistry
  | ThreadLaunchService.ThreadLaunchService
  | ThreadManagementService.ThreadManagementService
  | Scheduler.Scheduler
> = Layer.effect(
  CouncilService,
  Effect.gen(function* () {
    const service = yield* makeCouncilService;
    const scheduler = yield* Scheduler.Scheduler;
    yield* scheduler.register("council-sync", service.tick());
    return service;
  }),
);

/** Test/direct layer without automatic Scheduler registration so tests can drive `tick()` deterministically. */
export const layerWithoutScheduler: Layer.Layer<
  CouncilService,
  never,
  | ServerConfig.ServerConfig
  | FileSystem.FileSystem
  | Path.Path
  | ProviderRegistry.ProviderRegistry
  | ThreadLaunchService.ThreadLaunchService
  | ThreadManagementService.ThreadManagementService
> = Layer.effect(CouncilService, makeCouncilService);
