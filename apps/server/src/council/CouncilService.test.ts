import { describe, expect, it } from "@effect/vitest";
import * as NodeServices from "@effect/platform-node/NodeServices";
import {
  COUNCIL_SEAT_PRESETS,
  CouncilId,
  DEFAULT_SERVER_SETTINGS,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  RunId,
  ThreadId,
  type OrchestrationV2DomainEvent,
  type OrchestrationV2ThreadShell,
  type ServerProvider,
  type ServerProviderModel,
} from "@t3tools/contracts";
import * as Clock from "effect/Clock";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";

import * as ServerConfig from "../config.ts";
import * as ProjectStore from "../orchestration-v2/ProjectStore.ts";
import * as ThreadLaunchService from "../orchestration-v2/ThreadLaunchService.ts";
import * as ThreadManagementService from "../orchestration-v2/ThreadManagementService.ts";
import * as ProviderRegistry from "../provider/ProviderRegistry.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as TextGeneration from "../textGeneration/TextGeneration.ts";
import * as CouncilService from "./CouncilService.ts";

function makeSelectCapabilities(optionId: string, label: string) {
  return {
    optionDescriptors: [
      {
        id: optionId,
        label,
        type: "select" as const,
        options: [
          { id: "low", label: "Low" },
          { id: "medium", label: "Medium" },
          { id: "high", label: "High", isDefault: true },
          { id: "xhigh", label: "Extra High" },
        ],
      },
    ],
  };
}

function makeModel(
  slug: string,
  name: string,
  overrides: Partial<ServerProviderModel> = {},
): ServerProviderModel {
  return {
    slug,
    name,
    isCustom: false,
    capabilities: null,
    ...overrides,
  };
}

const TEST_PROVIDERS: ReadonlyArray<ServerProvider> = [
  {
    instanceId: ProviderInstanceId.make("antigravity"),
    driver: ProviderDriverKind.make("antigravity"),
    enabled: true,
    installed: true,
    version: "1.1.1",
    status: "ready",
    auth: { status: "authenticated" },
    checkedAt: "2026-12-13T00:00:00.000Z",
    availability: "available",
    models: [
      makeModel("gemini-4-neon-high", "Gemini 4 Neon (High)"),
      makeModel("gemini-4-neon-xhigh", "Gemini 4 Neon (XHigh)"),
    ],
    slashCommands: [],
    skills: [],
  },
  {
    instanceId: ProviderInstanceId.make("omp"),
    driver: ProviderDriverKind.make("omp"),
    enabled: true,
    installed: true,
    version: "1.0.0",
    status: "ready",
    auth: { status: "authenticated" },
    checkedAt: "2026-12-13T00:00:00.000Z",
    availability: "available",
    models: [
      makeModel("openai-codex/gpt-6.2-astra", "GPT-6.2 Astra", {
        capabilities: makeSelectCapabilities("thinking", "Thinking"),
      }),
      makeModel("openai-codex/gpt-6.3-astra", "GPT-6.3 Astra", {
        capabilities: makeSelectCapabilities("thinking", "Thinking"),
      }),
      makeModel("opencode-zen/gpt-6.3-astra", "GPT-6.3 Astra (Zen)", {
        capabilities: makeSelectCapabilities("thinking", "Thinking"),
      }),
      makeModel("opencode-zen/claude-opus-5-5", "Claude Opus 5.5 (Zen)", {
        capabilities: makeSelectCapabilities("thinking", "Thinking"),
      }),
      makeModel("anthropic/claude-opus-5", "Claude Opus 5", {
        capabilities: makeSelectCapabilities("thinking", "Thinking"),
      }),
      makeModel("anthropic/claude-opus-5-5", "Claude Opus 5.5", {
        capabilities: makeSelectCapabilities("thinking", "Thinking"),
      }),
      makeModel("anthropic/claude-fable-5-1", "Claude Fable 5.1", {
        capabilities: makeSelectCapabilities("thinking", "Thinking"),
      }),
      makeModel("anthropic/claude-fable-5-2", "Claude Fable 5.2", {
        capabilities: makeSelectCapabilities("thinking", "Thinking"),
      }),
    ],
    slashCommands: [],
    skills: [],
  },
];

const TEST_PROVIDERS_WITH_NATIVE_FALLBACKS: ReadonlyArray<ServerProvider> = [
  ...TEST_PROVIDERS,
  {
    instanceId: ProviderInstanceId.make("codex"),
    driver: ProviderDriverKind.make("codex"),
    enabled: true,
    installed: true,
    version: "1.0.0",
    status: "ready",
    auth: { status: "authenticated" },
    checkedAt: "2026-12-13T00:00:00.000Z",
    availability: "available",
    models: [
      makeModel("gpt-6.3-astra", "GPT-6.3 Astra", {
        capabilities: makeSelectCapabilities("reasoningEffort", "Reasoning"),
      }),
    ],
    slashCommands: [],
    skills: [],
  },
  {
    instanceId: ProviderInstanceId.make("claudeAgent"),
    driver: ProviderDriverKind.make("claudeAgent"),
    enabled: true,
    installed: true,
    version: "1.0.0",
    status: "ready",
    auth: { status: "authenticated" },
    checkedAt: "2026-12-13T00:00:00.000Z",
    availability: "available",
    models: [
      makeModel("claude-opus-5-5", "Claude Opus 5.5", {
        capabilities: makeSelectCapabilities("effort", "Effort"),
      }),
      makeModel("claude-fable-5-2", "Claude Fable 5.2", {
        capabilities: makeSelectCapabilities("effort", "Effort"),
      }),
    ],
    slashCommands: [],
    skills: [],
  },
];

interface FakeThreadRun {
  readonly id: RunId;
  readonly ordinal: number;
  readonly status:
    | "queued"
    | "starting"
    | "running"
    | "completed"
    | "failed"
    | "interrupted"
    | "cancelled";
  readonly modelSelection: {
    readonly instanceId: ProviderInstanceId;
    readonly model: string;
  };
  readonly userMessageId: string;
}

interface FakeProviderSession {
  readonly providerInstanceId: ProviderInstanceId;
  readonly capabilities?: {
    readonly turns?: {
      readonly supportsActiveSteering?: boolean;
    };
  };
}

interface FakeThreadState {
  projectId: ProjectId;
  deletedAt: DateTime.DateTime | null;
  settledAt: DateTime.DateTime | null;
  archivedAt: DateTime.DateTime | null;
  title: string;
  status: "idle" | "running" | "waiting";
  activeRunId: RunId | null;
  activityRunStatus: "preparing" | "starting" | "running" | "waiting" | null;
  latestRunCompletedAtMs: number | null;
  assistantSummary: string | null;
  lastError: string | null;
  lastErrorClass: string | null;
  runs: Array<FakeThreadRun>;
  providerSessions: Array<FakeProviderSession>;
  messages: Array<{
    id?: string;
    runId?: RunId | null;
    role: "user" | "assistant" | "system";
    text: string;
    attachments?: ReadonlyArray<unknown>;
  }>;
}

function makeHarness(
  stateDir: string,
  options?: {
    readonly providers?: ReadonlyArray<ServerProvider>;
    readonly failLaunch?: (input: ThreadLaunchService.ThreadLaunchInput) => string | null;
    readonly failSettleWhileBusy?: boolean;
    readonly generatedTitle?: string;
  },
) {
  const launches: ThreadLaunchService.ThreadLaunchInput[] = [];
  const sends: ThreadManagementService.ThreadManagementSendInput[] = [];
  const interrupts: ThreadManagementService.ThreadManagementInterruptInput[] = [];
  const dispatches: Array<Record<string, unknown>> = [];
  const refreshedInstances: ProviderInstanceId[] = [];
  const titleRequests: Array<{ message: string; cwd: string }> = [];
  const threads = new Map<ThreadId, FakeThreadState>();
  const providers = options?.providers ?? TEST_PROVIDERS;
  const liveClock = Clock.Clock.defaultValue();
  const domainEventListeners = new Set<(event: OrchestrationV2DomainEvent) => void>();

  const emitDomainEvent = (event: OrchestrationV2DomainEvent) =>
    Effect.sync(() => {
      for (const listener of domainEventListeners) {
        listener(event);
      }
    }).pipe(Effect.andThen(liveClock.sleep(Duration.millis(40))), Effect.asVoid);

  const setThreadState = (threadId: ThreadId, patch: Partial<FakeThreadState>) => {
    const current = threads.get(threadId) ?? {
      projectId: ProjectId.make("project:1"),
      deletedAt: null,
      settledAt: null,
      archivedAt: null,
      title: `Thread ${threadId}`,
      status: "running",
      activeRunId: RunId.make("run:initial"),
      activityRunStatus: "running",
      latestRunCompletedAtMs: null,
      assistantSummary: null,
      lastError: null,
      lastErrorClass: null,
      runs: [],
      providerSessions: [],
      messages: [],
    };
    threads.set(threadId, { ...current, ...patch });
  };

  const baseDeps = Layer.mergeAll(
    NodeServices.layer,
    Layer.succeed(ServerConfig.ServerConfig, {
      stateDir,
    } as unknown as ServerConfig.ServerConfig["Service"]),
    Layer.succeed(ProviderRegistry.ProviderRegistry, {
      getProviders: Effect.succeed(providers),
      refreshInstance: (instanceId: ProviderInstanceId) => {
        refreshedInstances.push(instanceId);
        return Effect.succeed(providers);
      },
    } as unknown as ProviderRegistry.ProviderRegistry["Service"]),
    Layer.succeed(ThreadLaunchService.ThreadLaunchService, {
      launch: (input: ThreadLaunchService.ThreadLaunchInput) => {
        launches.push(input);
        const launchFailure = options?.failLaunch?.(input) ?? null;
        if (launchFailure !== null) {
          return Effect.fail(new Error(launchFailure) as never);
        }
        const threadId = input.threadId ?? ThreadId.make(`thread:launched:${launches.length}`);
        const hasInitialMessage = input.initialMessage !== undefined;
        const runId = RunId.make(`run:initial:${launches.length}`);
        const msgId = input.initialMessage?.messageId ?? `msg:initial:${launches.length}`;
        threads.set(threadId, {
          projectId: input.projectId,
          deletedAt: null,
          settledAt: null,
          archivedAt: null,
          title: input.title ?? `Thread ${threadId}`,
          status: hasInitialMessage ? "running" : "idle",
          activeRunId: hasInitialMessage ? runId : null,
          activityRunStatus: hasInitialMessage ? "running" : null,
          latestRunCompletedAtMs: null,
          assistantSummary: null,
          lastError: null,
          lastErrorClass: null,
          runs: hasInitialMessage
            ? [
                {
                  id: runId,
                  ordinal: 1,
                  status: "running",
                  modelSelection: input.modelSelection,
                  userMessageId: msgId,
                },
              ]
            : [],
          providerSessions: [],
          messages: hasInitialMessage
            ? [
                {
                  id: msgId,
                  runId,
                  role: "user",
                  text: input.initialMessage!.text,
                  attachments: input.initialMessage!.attachments,
                },
              ]
            : [],
        });
        return Effect.succeed({
          threadId,
          projection: {} as never,
          resumed: false,
        });
      },
    } as unknown as ThreadLaunchService.ThreadLaunchService["Service"]),
    Layer.succeed(ThreadManagementService.ThreadManagementService, {
      getThreadShell: (threadId: ThreadId) => {
        const state = threads.get(threadId);
        if (!state) return Effect.succeed(null);
        const shell = {
          id: threadId,
          projectId: state.projectId,
          deletedAt: state.deletedAt,
          settledAt: state.settledAt,
          archivedAt: state.archivedAt,
          title: state.title,
          status: state.status,
          activeRunId: state.activeRunId,
          activityRunStatus: state.activityRunStatus,
          latestRunCompletedAt:
            state.latestRunCompletedAtMs !== null
              ? DateTime.makeUnsafe(state.latestRunCompletedAtMs)
              : null,
          latestVisibleMessage:
            state.assistantSummary !== null
              ? {
                  role: "assistant",
                  text: state.assistantSummary,
                  updatedAt: DateTime.makeUnsafe(0),
                }
              : null,
          lastError: state.lastError,
          lastErrorClass: state.lastErrorClass,
        } as unknown as OrchestrationV2ThreadShell;
        return Effect.succeed(shell);
      },
      getThreadRecords: (threadId: ThreadId) => {
        const state = threads.get(threadId);
        return Effect.succeed({
          runs: state?.runs ?? [],
          messages: state?.messages ?? [],
          providerSessions: state?.providerSessions ?? [],
        } as never);
      },
      sendToThread: (input: ThreadManagementService.ThreadManagementSendInput) => {
        sends.push(input);
        const current = threads.get(input.threadId);
        const nextRunId = RunId.make(`run:send:${sends.length}`);
        const nextOrdinal = (current?.runs.length ?? 0) + 1;
        const prevSelection = current?.runs.at(-1)?.modelSelection ?? {
          instanceId: ProviderInstanceId.make("omp"),
          model: "default",
        };
        setThreadState(input.threadId, {
          status: "running",
          activeRunId: nextRunId,
          activityRunStatus: "running",
          lastError: null,
          lastErrorClass: null,
          runs: [
            ...(current?.runs ?? []),
            {
              id: nextRunId,
              ordinal: nextOrdinal,
              status: "running",
              modelSelection: input.modelSelection ?? prevSelection,
              userMessageId: input.messageId,
            },
          ],
          messages: [
            ...(current?.messages ?? []),
            {
              id: input.messageId,
              runId: nextRunId,
              role: "user",
              text: input.text,
              attachments: input.attachments,
            },
          ],
        });
        return Effect.succeed({ delivery: "started" } as never);
      },
      interruptThread: (input: ThreadManagementService.ThreadManagementInterruptInput) => {
        interrupts.push(input);
        if (!options?.failSettleWhileBusy) {
          setThreadState(input.threadId, {
            status: "idle",
            activeRunId: null,
            activityRunStatus: null,
          });
        }
        return Effect.succeed({ type: "interrupted" } as never);
      },
      dispatch: (command: Record<string, unknown>) => {
        dispatches.push(command);
        if (command.type === "queued-run.cancel") {
          const threadId = command.threadId as ThreadId;
          const runId = command.runId as RunId;
          const current = threads.get(threadId);
          if (current) {
            setThreadState(threadId, {
              runs: current.runs.map((run) =>
                run.id === runId && run.status === "queued"
                  ? { ...run, status: "cancelled" as const }
                  : run,
              ),
            });
          }
        } else if (command.type === "thread.metadata.update") {
          const threadId = command.threadId as ThreadId;
          const title = command.title as string | undefined;
          if (title !== undefined && threads.has(threadId)) {
            setThreadState(threadId, { title });
          }
        } else if (command.type === "thread.settle") {
          const threadId = command.threadId as ThreadId;
          const current = threads.get(threadId);
          if (current && options?.failSettleWhileBusy && current.activeRunId !== null) {
            return Effect.fail(new Error("Thread has active run") as never);
          }
          if (current) {
            return DateTime.now.pipe(
              Effect.map((now) => {
                setThreadState(threadId, { settledAt: now });
                return {} as never;
              }),
            );
          }
        } else if (command.type === "thread.unsettle") {
          const threadId = command.threadId as ThreadId;
          if (threads.has(threadId)) {
            setThreadState(threadId, { settledAt: null });
          }
        } else if (command.type === "thread.archive") {
          const threadId = command.threadId as ThreadId;
          if (threads.has(threadId)) {
            return DateTime.now.pipe(
              Effect.map((now) => {
                setThreadState(threadId, { archivedAt: now });
                return {} as never;
              }),
            );
          }
        } else if (command.type === "thread.unarchive") {
          const threadId = command.threadId as ThreadId;
          if (threads.has(threadId)) {
            setThreadState(threadId, { archivedAt: null });
          }
        } else if (command.type === "thread.delete") {
          const threadId = command.threadId as ThreadId;
          if (threads.has(threadId)) {
            return DateTime.now.pipe(
              Effect.map((now) => {
                setThreadState(threadId, { deletedAt: now });
                return {} as never;
              }),
            );
          }
        }
        return Effect.succeed({} as never);
      },
      streamDomainEvents: Stream.callback<OrchestrationV2DomainEvent>((queue) =>
        Effect.acquireRelease(
          Effect.sync(() => {
            const listener = (event: OrchestrationV2DomainEvent) => {
              Queue.offerUnsafe(queue, event);
            };
            domainEventListeners.add(listener);
            return listener;
          }),
          (listener) =>
            Effect.sync(() => {
              domainEventListeners.delete(listener);
            }),
        ),
      ),
    } as unknown as ThreadManagementService.ThreadManagementService["Service"]),
  );

  const optionalTitleDeps =
    options?.generatedTitle !== undefined
      ? Layer.mergeAll(
          Layer.succeed(TextGeneration.TextGeneration, {
            generateThreadTitle: (input: { message: string; cwd: string }) => {
              titleRequests.push({ message: input.message, cwd: input.cwd });
              return Effect.succeed({ title: options.generatedTitle! });
            },
          } as unknown as TextGeneration.TextGeneration["Service"]),
          Layer.succeed(ProjectStore.ProjectStoreV2, {
            get: (projectId: ProjectId) =>
              Effect.succeed(
                Option.some({
                  id: projectId,
                  workspaceRoot: "/tmp/workspace",
                }),
              ),
          } as unknown as ProjectStore.ProjectStoreV2["Service"]),
          Layer.succeed(ServerSettings.ServerSettingsService, {
            getSettings: Effect.succeed(DEFAULT_SERVER_SETTINGS),
          } as unknown as ServerSettings.ServerSettingsService["Service"]),
        )
      : Layer.empty;

  const layer = CouncilService.layerWithoutScheduler.pipe(
    Layer.provide(Layer.mergeAll(baseDeps, optionalTitleDeps)),
  );

  return {
    launches,
    sends,
    interrupts,
    dispatches,
    refreshedInstances,
    titleRequests,
    threads,
    setThreadState,
    emitDomainEvent,
    layer,
  };
}

const withTempStateDir = <A, E, R>(fn: (stateDir: string) => Effect.Effect<A, E, R>) =>
  Effect.scoped(
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const stateDir = yield* fs.makeTempDirectoryScoped({ prefix: "base-council-test-" });
      return yield* fn(stateDir);
    }),
  ).pipe(Effect.provide(NodeServices.layer));

describe("CouncilService", () => {
  it.effect(
    "defaults to no-timer single-pass with Neon (High), Astra (High), and Opus (High) and concise member titles",
    () =>
      withTempStateDir((stateDir) => {
        const harness = makeHarness(stateDir);
        return Effect.gen(function* () {
          const service = yield* CouncilService.CouncilService;
          const { council } = yield* service.start({
            projectId: ProjectId.make("project:1"),
            prompt: "Design a distributed lock manager",
            additionalInstructions: "Keep lock leases under 10s.",
            runtimeMode: "full-access",
            interactionMode: "default",
            workspaceStrategy: { type: "worktree", baseRef: "main" },
          });

          expect(council.status).toBe("running");
          expect(council.parentThreadId).toBeNull();
          expect(council.durationMinutes).toBeNull();
          expect(council.syncIntervalMinutes).toBeNull();
          expect(council.endsAt).toBeNull();
          expect(council.nextSyncAt).toBeNull();
          expect(council.syncCount).toBe(0);
          expect(council.members).toHaveLength(3);
          expect(harness.launches).toHaveLength(3);

          expect(council.members[0]?.label).toBe("Neon (High)");
          expect(harness.launches[0]?.title).toBe("Neon (High)");
          expect(council.members[0]?.modelSelection).toEqual({
            instanceId: ProviderInstanceId.make("antigravity"),
            model: "gemini-4-neon-high",
          });

          expect(council.members[1]?.label).toBe("Astra (High)");
          expect(harness.launches[1]?.title).toBe("Astra (High)");
          expect(council.members[1]?.modelSelection).toEqual({
            instanceId: ProviderInstanceId.make("omp"),
            model: "openai-codex/gpt-6.3-astra",
            options: [{ id: "thinking", value: "high" }],
          });

          expect(council.members[2]?.label).toBe("Opus (High)");
          expect(harness.launches[2]?.title).toBe("Opus (High)");
          expect(council.members[2]?.modelSelection).toEqual({
            instanceId: ProviderInstanceId.make("omp"),
            model: "anthropic/claude-opus-5-5",
            options: [{ id: "thinking", value: "high" }],
          });

          const neonLaunch = harness.launches[0]!;
          expect(neonLaunch.initialMessage?.text).toContain("Single-pass council (no timer)");
          expect(neonLaunch.initialMessage?.text).toContain("Design a distributed lock manager");
          expect(neonLaunch.initialMessage?.text).toContain("Keep lock leases under 10s.");
          expect(neonLaunch.initialMessage?.text).toContain(council.members[1]!.threadId);
          expect(neonLaunch.initialMessage?.text).toContain(council.members[2]!.threadId);
        }).pipe(Effect.provide(harness.layer));
      }),
  );

  it.effect(
    "in no-timer single-pass mode, runs 1 pass per member, syncs once when all finish, then consolidates into parent chat",
    () =>
      withTempStateDir((stateDir) => {
        const harness = makeHarness(stateDir);
        const parentThreadId = ThreadId.make("thread:parent-one-pass");
        harness.setThreadState(parentThreadId, {
          title: "Main chat",
          status: "idle",
          activeRunId: null,
          activityRunStatus: null,
          messages: [],
        });

        return Effect.gen(function* () {
          const service = yield* CouncilService.CouncilService;
          const { council } = yield* service.start({
            projectId: ProjectId.make("project:1"),
            parentThreadId,
            prompt: "Compare consensus protocols",
            runtimeMode: "full-access",
            interactionMode: "default",
            workspaceStrategy: { type: "root" },
          });

          expect(council.durationMinutes).toBeNull();
          expect(council.endsAt).toBeNull();

          // Even after 2 hours, nothing fires while members are still running their 1st pass.
          yield* TestClock.adjust(Duration.minutes(120));
          yield* service.tick();
          expect(harness.sends).toHaveLength(0);

          // Two members finish, third still running -> still waits for all members.
          const pass1DoneMs = Date.parse(council.startedAt) + 120 * 60_000;
          harness.setThreadState(council.members[0]!.threadId, {
            status: "idle",
            activeRunId: null,
            activityRunStatus: null,
            latestRunCompletedAtMs: pass1DoneMs,
            assistantSummary: "Neon (High): Raft analysis.",
          });
          harness.setThreadState(council.members[1]!.threadId, {
            status: "idle",
            activeRunId: null,
            activityRunStatus: null,
            latestRunCompletedAtMs: pass1DoneMs,
            assistantSummary: "Astra (High): Multi-Paxos analysis.",
          });
          yield* service.tick();
          expect(harness.sends).toHaveLength(0);

          // Third member finishes -> triggers the single peer sync (final_one_pass -> finalizing).
          harness.setThreadState(council.members[2]!.threadId, {
            status: "idle",
            activeRunId: null,
            activityRunStatus: null,
            latestRunCompletedAtMs: pass1DoneMs,
            assistantSummary: "Opus (High): Viewstamped Replication analysis.",
          });
          yield* service.tick();
          expect(harness.sends).toHaveLength(3);
          expect(harness.sends[0]?.text).toContain("Council Final Sync #1");
          expect(harness.sends[0]?.text).toContain("completed their initial pass");

          const finalizing = (yield* service.get({ councilId: council.id })).council!;
          expect(finalizing.status).toBe("finalizing");
          expect(finalizing.syncCount).toBe(1);

          // All members finish the sync pass -> automatically consolidates back into parent chat.
          const syncDoneMs = Date.parse(finalizing.finalSyncTriggeredAt!) + 60_000;
          yield* TestClock.adjust(Duration.minutes(1));
          for (const member of council.members) {
            harness.setThreadState(member.threadId, {
              status: "idle",
              activeRunId: null,
              activityRunStatus: null,
              latestRunCompletedAtMs: syncDoneMs,
            });
          }
          yield* service.tick();

          expect(harness.sends).toHaveLength(4);
          expect(harness.sends[3]?.threadId).toBe(parentThreadId);
          expect(harness.sends[3]?.text).toContain("Council Consolidation");
          const consolidating = (yield* service.get({ councilId: council.id })).council!;
          expect(consolidating.status).toBe("consolidating");

          // Parent thread finishes consolidation -> completed.
          const consolidationDoneMs = Date.parse(consolidating.consolidationTriggeredAt!) + 30_000;
          yield* TestClock.adjust(Duration.seconds(30));
          harness.setThreadState(parentThreadId, {
            status: "idle",
            activeRunId: null,
            activityRunStatus: null,
            latestRunCompletedAtMs: consolidationDoneMs,
          });
          yield* service.tick();

          const completed = (yield* service.get({ councilId: council.id })).council!;
          expect(completed.status).toBe("completed");
          expect(completed.completedAt).not.toBeNull();
        }).pipe(Effect.provide(harness.layer));
      }),
  );

  it.effect("supports launching any subset from 2 models up to all 6 permitted seats", () =>
    withTempStateDir((stateDir) => {
      const harness = makeHarness(stateDir);
      return Effect.gen(function* () {
        const service = yield* CouncilService.CouncilService;

        const twoSeats = yield* service.start({
          projectId: ProjectId.make("project:1"),
          prompt: "Two-model check",
          runtimeMode: "full-access",
          interactionMode: "default",
          workspaceStrategy: { type: "root" },
          seats: [COUNCIL_SEAT_PRESETS[0]!, COUNCIL_SEAT_PRESETS[5]!],
        });
        expect(twoSeats.council.members.map((m) => m.seatId)).toEqual(["neon-high", "fable-high"]);

        const allSix = yield* service.start({
          projectId: ProjectId.make("project:1"),
          prompt: "Full six-model council",
          runtimeMode: "full-access",
          interactionMode: "default",
          workspaceStrategy: { type: "root" },
          seats: COUNCIL_SEAT_PRESETS,
        });
        expect(allSix.council.members.map((m) => m.seatId)).toEqual([
          "neon-high",
          "neon-xhigh",
          "astra-high",
          "astra-xhigh",
          "opus-high",
          "fable-high",
        ]);
      }).pipe(Effect.provide(harness.layer));
    }),
  );

  it.effect(
    "reuses an existing unsettled council on the same parent thread and launches a fresh council after settling it",
    () =>
      withTempStateDir((stateDir) => {
        const harness = makeHarness(stateDir);
        const parentThreadId = ThreadId.make("thread:parent-existing");
        harness.setThreadState(parentThreadId, {
          title: "Payments Architecture",
          status: "idle",
          activeRunId: null,
          activityRunStatus: null,
          messages: [
            { role: "user", text: "We need idempotent webhooks." },
            { role: "assistant", text: "Let's use a dedupe ledger keyed by event ID." },
          ],
        });

        return Effect.gen(function* () {
          const service = yield* CouncilService.CouncilService;
          const first = yield* service.start({
            projectId: ProjectId.make("project:1"),
            parentThreadId,
            prompt: "Evaluate ledger storage engines",
            runtimeMode: "full-access",
            interactionMode: "default",
            workspaceStrategy: { type: "root" },
            durationMinutes: 60,
          });
          const second = yield* service.start({
            projectId: ProjectId.make("project:1"),
            parentThreadId,
            prompt: "Design retry backoff policy",
            runtimeMode: "full-access",
            interactionMode: "default",
            workspaceStrategy: { type: "root" },
            durationMinutes: 60,
          });

          expect(first.council.parentThreadId).toBe(parentThreadId);
          // Reused the exact same council and member threads instead of launching 3 new ones.
          expect(second.council.id).toBe(first.council.id);
          expect(second.council.members.map((m) => m.threadId)).toEqual(
            first.council.members.map((m) => m.threadId),
          );
          expect(harness.launches).toHaveLength(3);
          expect(harness.sends).toHaveLength(3);
          expect(harness.sends[0]!.text).toContain("Council Follow-up");
          expect(harness.sends[0]!.text).toContain("Design retry backoff policy");

          const firstMemberPrompt = harness.launches[0]!.initialMessage?.text ?? "";
          expect(firstMemberPrompt).toContain(parentThreadId);
          expect(firstMemberPrompt).toContain("Payments Architecture");
          expect(firstMemberPrompt).toContain("idempotent webhooks");

          // Settle the council (without settling parent thread) -> next start launches a new council.
          const settled = yield* service.settle({ councilId: first.council.id });
          expect(settled.council.settledAt).not.toBeNull();
          expect(harness.threads.get(parentThreadId)?.settledAt).toBeNull();
          for (const member of first.council.members) {
            expect(harness.threads.get(member.threadId)?.settledAt).not.toBeNull();
          }

          const third = yield* service.start({
            projectId: ProjectId.make("project:1"),
            parentThreadId,
            prompt: "Audit reconciliation alerts",
            runtimeMode: "full-access",
            interactionMode: "default",
            workspaceStrategy: { type: "root" },
            durationMinutes: 60,
          });
          expect(third.council.id).not.toBe(first.council.id);
          expect(harness.launches).toHaveLength(6);
        }).pipe(Effect.provide(harness.layer));
      }),
  );

  it.effect(
    "materializes an idle parent thread when started from a draft parentThreadId and auto-consolidates back to it after final sync",
    () =>
      withTempStateDir((stateDir) => {
        const harness = makeHarness(stateDir);
        const draftParentId = ThreadId.make("thread:draft-parent");

        return Effect.gen(function* () {
          const service = yield* CouncilService.CouncilService;
          const { council } = yield* service.start({
            projectId: ProjectId.make("project:1"),
            parentThreadId: draftParentId,
            prompt: "Benchmark query planner",
            runtimeMode: "full-access",
            interactionMode: "default",
            workspaceStrategy: { type: "root" },
            durationMinutes: 60,
            syncIntervalMinutes: 30,
          });

          expect(council.parentThreadId).toBe(draftParentId);
          // 1 idle parent launch + 3 active member launches
          expect(harness.launches).toHaveLength(4);
          expect(harness.launches[0]?.threadId).toBe(draftParentId);
          expect(harness.launches[0]?.initialMessage).toBeUndefined();
          expect(harness.threads.get(draftParentId)?.status).toBe("idle");

          harness.setThreadState(council.members[0]!.threadId, {
            assistantSummary: "Neon (High): explored vectorized execution.",
          });
          harness.setThreadState(council.members[1]!.threadId, {
            assistantSummary: "Astra (High): profiled join ordering.",
          });
          harness.setThreadState(council.members[2]!.threadId, {
            assistantSummary: "Opus (High): built cost model prototype.",
          });

          // At t=30m: periodic sync #1
          yield* TestClock.adjust(Duration.minutes(30));
          yield* service.tick();
          expect(harness.sends).toHaveLength(3);

          // At t=60m: timer expires -> final sync #2
          yield* TestClock.adjust(Duration.minutes(30));
          yield* service.tick();
          expect(harness.sends).toHaveLength(6);
          const finalizing = (yield* service.get({ councilId: council.id })).council!;
          expect(finalizing.status).toBe("finalizing");

          // Members finish final sync -> automatically dispatches consolidation to parentThreadId
          const finalCompletedMs = Date.parse(finalizing.finalSyncTriggeredAt!) + 60_000;
          yield* TestClock.adjust(Duration.minutes(1));
          for (const member of council.members) {
            harness.setThreadState(member.threadId, {
              status: "idle",
              activeRunId: null,
              activityRunStatus: null,
              latestRunCompletedAtMs: finalCompletedMs,
            });
          }
          yield* service.tick();

          const consolidating = (yield* service.get({ councilId: council.id })).council!;
          expect(consolidating.status).toBe("consolidating");
          expect(consolidating.consolidationTriggeredAt).not.toBeNull();
          expect(consolidating.consolidationMessageId).not.toBeNull();
          expect(consolidating.consolidationError).toBeNull();

          expect(harness.sends).toHaveLength(7);
          const consolidationSend = harness.sends[6]!;
          expect(consolidationSend.threadId).toBe(draftParentId);
          expect(consolidationSend.mode).toBe("auto");
          expect(consolidationSend.text).toContain("Council Consolidation");
          expect(consolidationSend.text).toContain("Neon (High): explored vectorized execution.");
          expect(consolidationSend.text).toContain("Astra (High): profiled join ordering.");
          expect(consolidationSend.text).toContain("Opus (High): built cost model prototype.");

          // Once parent thread finishes consolidation run -> council transitions to completed
          const consolidationDoneMs = Date.parse(consolidating.consolidationTriggeredAt!) + 30_000;
          yield* TestClock.adjust(Duration.seconds(30));
          harness.setThreadState(draftParentId, {
            status: "idle",
            activeRunId: null,
            activityRunStatus: null,
            latestRunCompletedAtMs: consolidationDoneMs,
          });
          yield* service.tick();

          const completed = (yield* service.get({ councilId: council.id })).council!;
          expect(completed.status).toBe("completed");
          expect(completed.completedAt).not.toBeNull();
        }).pipe(Effect.provide(harness.layer));
      }),
  );

  it.effect(
    "supports manual consolidate and stops lingering active/queued member work while rejecting consolidate without parentThreadId",
    () =>
      withTempStateDir((stateDir) => {
        const harness = makeHarness(stateDir);
        const parentThreadId = ThreadId.make("thread:parent-manual");
        harness.setThreadState(parentThreadId, {
          title: "Parent",
          status: "idle",
          activeRunId: null,
          activityRunStatus: null,
          messages: [],
        });

        return Effect.gen(function* () {
          const service = yield* CouncilService.CouncilService;
          const detached = yield* service.start({
            projectId: ProjectId.make("project:1"),
            prompt: "Detached council",
            runtimeMode: "full-access",
            interactionMode: "default",
            workspaceStrategy: { type: "root" },
            durationMinutes: 60,
          });
          const noParentErr = yield* service
            .consolidate({ councilId: detached.council.id })
            .pipe(Effect.flip);
          expect(noParentErr.code).toBe("invalid");

          const attached = yield* service.start({
            projectId: ProjectId.make("project:1"),
            parentThreadId,
            prompt: "Attached council",
            runtimeMode: "full-access",
            interactionMode: "default",
            workspaceStrategy: { type: "root" },
            durationMinutes: 60,
          });
          const neonMember = attached.council.members[0]!;
          const neonState = harness.threads.get(neonMember.threadId)!;
          harness.setThreadState(neonMember.threadId, {
            runs: [
              ...neonState.runs,
              {
                id: RunId.make("run:queued-sync"),
                ordinal: 2,
                status: "queued",
                modelSelection: neonMember.modelSelection,
                userMessageId: "msg:queued-sync",
              },
            ],
          });
          harness.setThreadState(attached.council.members[2]!.threadId, {
            assistantSummary: "Opus (High) manual finding",
          });

          const { council: consolidated } = yield* service.consolidate({
            councilId: attached.council.id,
          });
          expect(consolidated.status).toBe("consolidating");
          expect(harness.sends.at(-1)?.threadId).toBe(parentThreadId);
          expect(harness.sends.at(-1)?.text).toContain("Opus (High) manual finding");

          // All 3 member threads should be interrupted and any queued sync runs cancelled.
          expect(harness.interrupts).toHaveLength(3);
          expect(
            harness.dispatches.some(
              (cmd) =>
                cmd.type === "queued-run.cancel" &&
                cmd.threadId === neonMember.threadId &&
                cmd.runId === RunId.make("run:queued-sync"),
            ),
          ).toBe(true);
        }).pipe(Effect.provide(harness.layer));
      }),
  );

  it.effect(
    "forces restart on busy non-steerable seats when timer expires and does not prematurely consolidate while a queued run remains",
    () =>
      withTempStateDir((stateDir) => {
        const harness = makeHarness(stateDir);
        const parentThreadId = ThreadId.make("thread:parent-timer");
        harness.setThreadState(parentThreadId, {
          title: "Timer parent",
          status: "idle",
          activeRunId: null,
          activityRunStatus: null,
          messages: [],
        });

        return Effect.gen(function* () {
          const service = yield* CouncilService.CouncilService;
          const { council } = yield* service.start({
            projectId: ProjectId.make("project:1"),
            parentThreadId,
            prompt: "Investigate council timeout behavior",
            runtimeMode: "full-access",
            interactionMode: "default",
            workspaceStrategy: { type: "root" },
            durationMinutes: 60,
            syncIntervalMinutes: 30,
          });

          const neonMember = council.members[0]!;
          const neonState = harness.threads.get(neonMember.threadId)!;
          // Mark Antigravity/Neon session as non-steerable with a stale queued periodic sync.
          harness.setThreadState(neonMember.threadId, {
            providerSessions: [
              {
                providerInstanceId: ProviderInstanceId.make("antigravity"),
                capabilities: { turns: { supportsActiveSteering: false } },
              },
            ],
            runs: [
              ...neonState.runs,
              {
                id: RunId.make("run:stale-periodic"),
                ordinal: 2,
                status: "queued",
                modelSelection: neonMember.modelSelection,
                userMessageId: "msg:stale-periodic",
              },
            ],
          });

          // At t=60m: timer expires -> stale queued run is cancelled and final sync uses restart mode for Neon.
          yield* TestClock.adjust(Duration.minutes(60));
          yield* service.tick();

          expect(
            harness.dispatches.some(
              (cmd) =>
                cmd.type === "queued-run.cancel" &&
                cmd.threadId === neonMember.threadId &&
                cmd.runId === RunId.make("run:stale-periodic"),
            ),
          ).toBe(true);
          const neonFinalSend = harness.sends.find((s) => s.threadId === neonMember.threadId)!;
          expect(neonFinalSend.mode).toBe("restart");
          expect(neonFinalSend.text).toContain("Council Final Sync");

          const finalizing = (yield* service.get({ councilId: council.id })).council!;
          expect(finalizing.status).toBe("finalizing");

          // Simulate a server restart where Neon looks idle with completedAt >= finalSyncTriggeredAt,
          // EXCEPT it still has a queued final-sync run waiting to drain -> must NOT consolidate yet.
          const afterFinalMs = Date.parse(finalizing.finalSyncTriggeredAt!) + 30_000;
          yield* TestClock.adjust(Duration.seconds(30));
          for (const member of council.members) {
            const st = harness.threads.get(member.threadId)!;
            harness.setThreadState(member.threadId, {
              status: "idle",
              activeRunId: null,
              activityRunStatus: null,
              latestRunCompletedAtMs: afterFinalMs,
              runs:
                member.threadId === neonMember.threadId
                  ? [
                      ...st.runs,
                      {
                        id: RunId.make("run:queued-final"),
                        ordinal: 99,
                        status: "queued",
                        modelSelection: member.modelSelection,
                        userMessageId: "msg:queued-final",
                      },
                    ]
                  : st.runs,
            });
          }

          yield* service.tick();
          const stillFinalizing = (yield* service.get({ councilId: council.id })).council!;
          expect(stillFinalizing.status).toBe("finalizing");

          // Once that queued run finishes, consolidation triggers cleanly.
          const neonNow = harness.threads.get(neonMember.threadId)!;
          harness.setThreadState(neonMember.threadId, {
            runs: neonNow.runs.map((run) =>
              run.status === "queued" ? { ...run, status: "completed" as const } : run,
            ),
          });
          yield* service.tick();
          const consolidating = (yield* service.get({ councilId: council.id })).council!;
          expect(consolidating.status).toBe("consolidating");
        }).pipe(Effect.provide(harness.layer));
      }),
  );

  it.effect(
    "generates concise council title asynchronously and updates newly materialized draft parent thread title",
    () =>
      withTempStateDir((stateDir) => {
        const harness = makeHarness(stateDir, {
          generatedTitle: "Council sidebar titles cleanup",
        });
        const draftParentId = ThreadId.make("thread:draft-titled");

        return Effect.gen(function* () {
          const service = yield* CouncilService.CouncilService;
          const { council } = yield* service.start({
            projectId: ProjectId.make("project:1"),
            parentThreadId: draftParentId,
            prompt:
              "This is great, but please keep working on shortening the super long council chat titles and fixing seat naming across the sidebar and banners.",
            runtimeMode: "full-access",
            interactionMode: "default",
            workspaceStrategy: { type: "root" },
          });

          // Initial fallback title is cleanly clamped at a word boundary (<= 48 chars).
          expect(council.title.length).toBeLessThanOrEqual(48);

          // Wait for the detached title generation fiber (including async disk persistence) to complete.
          const liveClock = Clock.Clock.defaultValue();
          const deadline = (yield* liveClock.currentTimeMillis) + 2_000;
          while (
            harness.threads.get(draftParentId)?.title !== "Council sidebar titles cleanup" &&
            (yield* liveClock.currentTimeMillis) < deadline
          ) {
            yield* liveClock.sleep(Duration.millis(10));
          }

          const updated = (yield* service.get({ councilId: council.id })).council!;
          expect(updated.title).toBe("Council sidebar titles cleanup");
          expect(harness.threads.get(draftParentId)?.title).toBe("Council sidebar titles cleanup");
          expect(harness.titleRequests).toHaveLength(1);
        }).pipe(Effect.provide(harness.layer));
      }),
  );

  it.effect(
    "syncs periodically every 30 minutes, triggers final sync when timer expires, and completes when members finish (no parent)",
    () =>
      withTempStateDir((stateDir) => {
        const harness = makeHarness(stateDir);
        return Effect.gen(function* () {
          const service = yield* CouncilService.CouncilService;
          const { council } = yield* service.start({
            projectId: ProjectId.make("project:1"),
            prompt: "Benchmark query planner",
            runtimeMode: "full-access",
            interactionMode: "default",
            workspaceStrategy: { type: "root" },
            durationMinutes: 60,
            syncIntervalMinutes: 30,
          });

          harness.setThreadState(council.members[0]!.threadId, {
            assistantSummary: "Neon (High): explored vectorized execution.",
          });
          harness.setThreadState(council.members[1]!.threadId, {
            assistantSummary: "Astra (High): profiled join ordering.",
          });
          harness.setThreadState(council.members[2]!.threadId, {
            assistantSummary: "Opus (High): built cost model prototype.",
          });

          // At t=15m: nothing due yet while members are still running.
          yield* TestClock.adjust(Duration.minutes(15));
          yield* service.tick();
          expect(harness.sends).toHaveLength(0);

          // At t=30m: periodic check-in sync #1 fires for all 3 members with peer summaries.
          yield* TestClock.adjust(Duration.minutes(15));
          yield* service.tick();
          expect(harness.sends).toHaveLength(3);
          const neonSync1 = harness.sends.find((s) => s.threadId === council.members[0]!.threadId)!;
          expect(neonSync1.text).toContain("Council Sync #1");
          expect(neonSync1.text).toContain("Astra (High): profiled join ordering.");
          expect(neonSync1.text).toContain("Opus (High): built cost model prototype.");
          expect(neonSync1.text).not.toContain("Neon (High): explored vectorized execution.");

          const afterSync1 = (yield* service.get({ councilId: council.id })).council!;
          expect(afterSync1.syncCount).toBe(1);
          expect(afterSync1.status).toBe("running");

          // At t=60m: timer expires -> final sync #2 fires and transitions to finalizing.
          yield* TestClock.adjust(Duration.minutes(30));
          yield* service.tick();
          expect(harness.sends).toHaveLength(6);
          const finalSend = harness.sends[3]!;
          expect(finalSend.text).toContain("Council Final Sync #2");

          const finalizing = (yield* service.get({ councilId: council.id })).council!;
          expect(finalizing.status).toBe("finalizing");
          expect(finalizing.syncCount).toBe(2);
          expect(finalizing.finalSyncTriggeredAt).not.toBeNull();

          // Once all 3 members finish their finalization run, council transitions to completed.
          const finalCompletedMs = Date.parse(finalizing.finalSyncTriggeredAt!) + 60_000;
          yield* TestClock.adjust(Duration.minutes(1));
          for (const member of council.members) {
            harness.setThreadState(member.threadId, {
              status: "idle",
              activeRunId: null,
              activityRunStatus: null,
              latestRunCompletedAtMs: finalCompletedMs,
            });
          }
          yield* service.tick();
          const completed = (yield* service.get({ councilId: council.id })).council!;
          expect(completed.status).toBe("completed");
          expect(completed.completedAt).not.toBeNull();
        }).pipe(Effect.provide(harness.layer));
      }),
  );

  it.effect(
    "triggers at least one peer sync before final output when all members finish early before 30m in timed mode",
    () =>
      withTempStateDir((stateDir) => {
        const harness = makeHarness(stateDir);
        return Effect.gen(function* () {
          const service = yield* CouncilService.CouncilService;
          const { council } = yield* service.start({
            projectId: ProjectId.make("project:1"),
            prompt: "Audit rate limiter",
            runtimeMode: "full-access",
            interactionMode: "default",
            workspaceStrategy: { type: "root" },
            durationMinutes: 60,
            syncIntervalMinutes: 30,
          });

          yield* TestClock.adjust(Duration.minutes(8));
          const completedAtMs = Date.parse(council.startedAt) + 8 * 60_000;
          for (const member of council.members) {
            harness.setThreadState(member.threadId, {
              status: "idle",
              activeRunId: null,
              activityRunStatus: null,
              latestRunCompletedAtMs: completedAtMs,
              assistantSummary: `${member.label} finished first pass.`,
            });
          }

          yield* service.tick();
          expect(harness.sends).toHaveLength(3);
          expect(harness.sends[0]?.text).toContain("Council Sync #1");
          const updated = (yield* service.get({ councilId: council.id })).council!;
          expect(updated.syncCount).toBe(1);
          expect(updated.status).toBe("running");
        }).pipe(Effect.provide(harness.layer));
      }),
  );

  it.effect(
    "loads legacy councils.json records missing parentThreadId/consolidation fields and normalizes legacy seat labels",
    () =>
      withTempStateDir((stateDir) =>
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const path = yield* Path.Path;
          const legacyPayload = {
            version: 1,
            councils: [
              {
                id: "council:legacy-1",
                projectId: "project:1",
                title: "Legacy council",
                prompt: "Old prompt",
                additionalInstructions: null,
                status: "completed",
                durationMinutes: 60,
                syncIntervalMinutes: 30,
                startedAt: "2026-12-13T08:00:00.000Z",
                endsAt: "2026-12-13T09:00:00.000Z",
                nextSyncAt: null,
                lastSyncAt: "2026-12-13T08:30:00.000Z",
                syncCount: 1,
                finalSyncTriggeredAt: "2026-12-13T09:00:00.000Z",
                completedAt: "2026-12-13T09:05:00.000Z",
                createdAt: "2026-12-13T08:00:00.000Z",
                updatedAt: "2026-12-13T09:05:00.000Z",
                archivedAt: null,
                members: [
                  {
                    seatId: "neon-high",
                    label: "Neon High",
                    threadId: "thread:legacy-neon",
                    modelSelection: {
                      instanceId: "antigravity",
                      model: "gemini-4-neon-high",
                    },
                    status: "completed",
                    error: null,
                  },
                  {
                    seatId: "astra-xhigh",
                    label: "Astra XHigh",
                    threadId: "thread:legacy-astra",
                    modelSelection: {
                      instanceId: "omp",
                      model: "openai-codex/gpt-6.3-astra",
                    },
                    status: "completed",
                    error: null,
                  },
                ],
              },
            ],
          };
          yield* fs.writeFileString(
            path.join(stateDir, "councils.json"),
            JSON.stringify(legacyPayload, null, 2),
          );

          const harness = makeHarness(stateDir);
          const list = yield* Effect.flatMap(CouncilService.CouncilService, (svc) =>
            svc.list(),
          ).pipe(Effect.provide(harness.layer));
          expect(list.councils).toHaveLength(1);
          expect(list.councils[0]?.parentThreadId).toBeNull();
          expect(list.councils[0]?.consolidationTriggeredAt).toBeNull();
          expect(list.councils[0]?.consolidationMessageId).toBeNull();
          expect(list.councils[0]?.consolidationError).toBeNull();
          expect(list.councils[0]?.members.map((m) => m.label)).toEqual([
            "Neon (High)",
            "Astra (XHigh)",
          ]);
        }),
      ),
  );

  it.effect("supports broadcast, timer extension, manual stop, and persists across restarts", () =>
    withTempStateDir((stateDir) => {
      const harness1 = makeHarness(stateDir);
      return Effect.gen(function* () {
        const service = yield* CouncilService.CouncilService;
        const { council } = yield* service.start({
          projectId: ProjectId.make("project:1"),
          prompt: "Refactor cache invalidation",
          runtimeMode: "full-access",
          interactionMode: "default",
          workspaceStrategy: { type: "root" },
          durationMinutes: 30,
          syncIntervalMinutes: 30,
        });

        yield* service.broadcast({
          councilId: council.id,
          text: "Also check cold-start behavior.",
        });
        expect(harness1.sends).toHaveLength(3);
        expect(harness1.sends[0]?.text).toBe("Also check cold-start behavior.");

        const { council: extended } = yield* service.updateTimer({
          councilId: council.id,
          extendMinutes: 30,
        });
        expect(Date.parse(extended.endsAt!)).toBe(Date.parse(council.endsAt!) + 30 * 60_000);

        const { council: stopped } = yield* service.stop({ councilId: council.id });
        expect(stopped.status).toBe("stopped");
        expect(harness1.interrupts).toHaveLength(3);

        const harness2 = makeHarness(stateDir);
        const reloaded = yield* Effect.flatMap(CouncilService.CouncilService, (svc) =>
          svc.get({ councilId: council.id }),
        ).pipe(Effect.provide(harness2.layer));
        expect(reloaded.council?.id).toBe(council.id);
        expect(reloaded.council?.status).toBe("stopped");
      }).pipe(Effect.provide(harness1.layer));
    }),
  );

  it.effect(
    "supports manual syncNow, manual finalize, delete, and rejects invalid/conflict calls",
    () =>
      withTempStateDir((stateDir) => {
        const harness = makeHarness(stateDir);
        return Effect.gen(function* () {
          const service = yield* CouncilService.CouncilService;

          // Empty prompt rejected with invalid error
          const emptyResult = yield* service
            .start({
              projectId: ProjectId.make("project:1"),
              prompt: "   ",
              runtimeMode: "full-access",
              interactionMode: "default",
              workspaceStrategy: { type: "root" },
            })
            .pipe(Effect.flip);
          expect(emptyResult.code).toBe("invalid");

          const { council } = yield* service.start({
            projectId: ProjectId.make("project:1"),
            prompt: "Verify manual sync and finalize",
            runtimeMode: "full-access",
            interactionMode: "default",
            workspaceStrategy: { type: "root" },
            durationMinutes: 60,
            syncIntervalMinutes: 30,
          });

          const { council: afterSync } = yield* service.syncNow({ councilId: council.id });
          expect(afterSync.syncCount).toBe(1);
          expect(afterSync.status).toBe("running");
          expect(harness.sends).toHaveLength(3);

          const { council: afterFinalize } = yield* service.finalize({ councilId: council.id });
          expect(afterFinalize.syncCount).toBe(2);
          expect(afterFinalize.status).toBe("finalizing");
          expect(harness.sends).toHaveLength(6);

          const { council: stopped } = yield* service.stop({ councilId: council.id });
          expect(stopped.status).toBe("stopped");

          // Syncing a stopped council returns conflict
          const syncStopped = yield* service.syncNow({ councilId: council.id }).pipe(Effect.flip);
          expect(syncStopped.code).toBe("conflict");

          // Deleting removes the council from list
          const deleted = yield* service.delete({ councilId: council.id });
          expect(deleted.deleted).toBe(true);
          const listAfterDelete = yield* service.list();
          expect(listAfterDelete.councils).toHaveLength(0);
        }).pipe(Effect.provide(harness.layer));
      }),
  );

  it.effect(
    "skips default seats whose provider is not set up and refuses only when none can launch",
    () =>
      withTempStateDir((stateDir) => {
        // A fresh install with only the native Codex and Claude CLIs signed in.
        const nativeOnly = TEST_PROVIDERS_WITH_NATIVE_FALLBACKS.filter(
          (provider) =>
            provider.instanceId === ProviderInstanceId.make("codex") ||
            provider.instanceId === ProviderInstanceId.make("claudeAgent"),
        );
        const harness = makeHarness(stateDir, { providers: nativeOnly });
        return Effect.gen(function* () {
          const service = yield* CouncilService.CouncilService;
          const { council } = yield* service.start({
            projectId: ProjectId.make("project:1"),
            prompt: "Review the release plan",
            runtimeMode: "full-access",
            interactionMode: "default",
            workspaceStrategy: { type: "root" },
          });

          expect(council.members.map((m) => m.seatId)).toEqual(["astra-high", "opus-high"]);
          expect(harness.launches).toHaveLength(2);
          expect(council.members[0]?.modelSelection.instanceId).toBe(
            ProviderInstanceId.make("codex"),
          );
          expect(council.members[1]?.modelSelection.instanceId).toBe(
            ProviderInstanceId.make("claudeAgent"),
          );

          const neonOnly = yield* service
            .start({
              projectId: ProjectId.make("project:1"),
              prompt: "Gemini only",
              runtimeMode: "full-access",
              interactionMode: "default",
              workspaceStrategy: { type: "root" },
              seats: [COUNCIL_SEAT_PRESETS[0]!],
            })
            .pipe(Effect.flip);
          expect(neonOnly.code).toBe("provider_unavailable");
          expect(harness.launches).toHaveLength(2);
        }).pipe(Effect.provide(harness.layer));
      }),
  );

  it.effect(
    "falls back pre-flight from OMP to native claudeAgent when OMP lacks anthropic models (never picking opencode-zen)",
    () =>
      withTempStateDir((stateDir) => {
        const ompWithoutAnthropic: ReadonlyArray<ServerProvider> =
          TEST_PROVIDERS_WITH_NATIVE_FALLBACKS.map((provider) =>
            provider.instanceId === ProviderInstanceId.make("omp")
              ? {
                  ...provider,
                  models: provider.models.filter((m) => !m.slug.startsWith("anthropic/")),
                }
              : provider,
          );
        const harness = makeHarness(stateDir, { providers: ompWithoutAnthropic });
        return Effect.gen(function* () {
          const service = yield* CouncilService.CouncilService;
          const { council } = yield* service.start({
            projectId: ProjectId.make("project:1"),
            prompt: "Evaluate caching architecture",
            runtimeMode: "full-access",
            interactionMode: "default",
            workspaceStrategy: { type: "root" },
          });

          const astra = council.members.find((m) => m.seatId === "astra-high")!;
          const opus = council.members.find((m) => m.seatId === "opus-high")!;
          // Astra still prefers OMP openai-codex
          expect(astra.modelSelection).toEqual({
            instanceId: ProviderInstanceId.make("omp"),
            model: "openai-codex/gpt-6.3-astra",
            options: [{ id: "thinking", value: "high" }],
          });
          expect(astra.fallbackModelSelections).toEqual([
            {
              instanceId: ProviderInstanceId.make("codex"),
              model: "gpt-6.3-astra",
              options: [{ id: "reasoningEffort", value: "high" }],
            },
          ]);
          // Opus fell back to native claudeAgent instead of picking opencode-zen/claude-opus-5-5
          expect(opus.modelSelection).toEqual({
            instanceId: ProviderInstanceId.make("claudeAgent"),
            model: "claude-opus-5-5",
            options: [{ id: "effort", value: "high" }],
          });
          expect(opus.fallbackModelSelections).toEqual([]);
        }).pipe(Effect.provide(harness.layer));
      }),
  );

  it.effect(
    "automatically falls back from OMP to native claudeAgent when launch fails synchronously",
    () =>
      withTempStateDir((stateDir) => {
        const harness = makeHarness(stateDir, {
          providers: TEST_PROVIDERS_WITH_NATIVE_FALLBACKS,
          failLaunch: (input) =>
            input.modelSelection.instanceId === ProviderInstanceId.make("omp") &&
            input.modelSelection.model.startsWith("anthropic/")
              ? "Model not found: anthropic/claude-opus-5-5"
              : null,
        });
        return Effect.gen(function* () {
          const service = yield* CouncilService.CouncilService;
          const { council } = yield* service.start({
            projectId: ProjectId.make("project:1"),
            prompt: "Audit concurrency safety",
            runtimeMode: "full-access",
            interactionMode: "default",
            workspaceStrategy: { type: "root" },
          });

          const opus = council.members.find((m) => m.seatId === "opus-high")!;
          expect(opus.status).toBe("active");
          expect(opus.modelSelection).toEqual({
            instanceId: ProviderInstanceId.make("claudeAgent"),
            model: "claude-opus-5-5",
            options: [{ id: "effort", value: "high" }],
          });
          expect(opus.fallbackModelSelections).toEqual([]);
        }).pipe(Effect.provide(harness.layer));
      }),
  );

  it.effect(
    "automatically falls back from OMP to native claudeAgent on runtime turn-start failure and completes the council",
    () =>
      withTempStateDir((stateDir) => {
        const harness = makeHarness(stateDir, {
          providers: TEST_PROVIDERS_WITH_NATIVE_FALLBACKS,
        });
        return Effect.gen(function* () {
          const service = yield* CouncilService.CouncilService;
          const { council } = yield* service.start({
            projectId: ProjectId.make("project:1"),
            prompt: "Design resilient provider failover",
            runtimeMode: "full-access",
            interactionMode: "default",
            workspaceStrategy: { type: "root" },
          });

          const opus = council.members.find((m) => m.seatId === "opus-high")!;
          expect(opus.modelSelection.instanceId).toBe(ProviderInstanceId.make("omp"));
          expect(opus.modelSelection.model).toBe("anthropic/claude-opus-5-5");
          expect(opus.fallbackModelSelections).toEqual([
            {
              instanceId: ProviderInstanceId.make("claudeAgent"),
              model: "claude-opus-5-5",
              options: [{ id: "effort", value: "high" }],
            },
          ]);

          // Simulate OMP failing set_model asynchronously right after launch
          const opusState = harness.threads.get(opus.threadId)!;
          const failedAtMs = Date.parse(council.startedAt) + 2_000;
          harness.setThreadState(opus.threadId, {
            status: "idle",
            activeRunId: null,
            activityRunStatus: null,
            latestRunCompletedAtMs: failedAtMs,
            lastError: "Model not found: anthropic/claude-opus-5-5",
            runs: opusState.runs.map((run) => ({ ...run, status: "failed" as const })),
          });

          // Even if the other two seats already finished, tick() must recover Opus
          // onto claudeAgent FIRST instead of advancing to sync with a dead Opus seat.
          for (const member of council.members) {
            if (member.threadId === opus.threadId) continue;
            const st = harness.threads.get(member.threadId)!;
            harness.setThreadState(member.threadId, {
              status: "idle",
              activeRunId: null,
              activityRunStatus: null,
              latestRunCompletedAtMs: failedAtMs,
              assistantSummary: `${member.label} completed pass 1.`,
              runs: st.runs.map((run) => ({ ...run, status: "completed" as const })),
            });
          }

          yield* service.tick();

          // Opus should have been switched to native claudeAgent and re-sent its initial prompt
          expect(harness.sends).toHaveLength(1);
          expect(harness.sends[0]?.threadId).toBe(opus.threadId);
          expect(harness.sends[0]?.modelSelection).toEqual({
            instanceId: ProviderInstanceId.make("claudeAgent"),
            model: "claude-opus-5-5",
            options: [{ id: "effort", value: "high" }],
          });
          expect(harness.sends[0]?.text).toContain("Design resilient provider failover");
          expect(harness.sends[0]?.text).toContain("Seat: Opus (High)");

          const afterFallback = (yield* service.get({ councilId: council.id })).council!;
          expect(afterFallback.status).toBe("running");
          expect(afterFallback.syncCount).toBe(0);
          const updatedOpus = afterFallback.members.find((m) => m.seatId === "opus-high")!;
          expect(updatedOpus.modelSelection).toEqual({
            instanceId: ProviderInstanceId.make("claudeAgent"),
            model: "claude-opus-5-5",
            options: [{ id: "effort", value: "high" }],
          });
          expect(updatedOpus.fallbackModelSelections).toEqual([]);

          // Now finish the recovered Opus turn on claudeAgent -> triggers single-pass final sync!
          const opusStateAfter = harness.threads.get(opus.threadId)!;
          harness.setThreadState(opus.threadId, {
            status: "idle",
            activeRunId: null,
            activityRunStatus: null,
            latestRunCompletedAtMs: failedAtMs + 10_000,
            assistantSummary: "Opus recovered on native Claude and finished pass 1.",
            runs: opusStateAfter.runs.map((run, idx) =>
              idx === opusStateAfter.runs.length - 1
                ? { ...run, status: "completed" as const }
                : run,
            ),
          });

          yield* service.tick();
          const finalizing = (yield* service.get({ councilId: council.id })).council!;
          expect(finalizing.status).toBe("finalizing");
          expect(finalizing.syncCount).toBe(1);
          expect(harness.sends).toHaveLength(4); // 1 fallback retry + 3 final syncs
        }).pipe(Effect.provide(harness.layer));
      }),
  );

  it.effect("does not trigger fallback when a member run was manually interrupted", () =>
    withTempStateDir((stateDir) => {
      const harness = makeHarness(stateDir, {
        providers: TEST_PROVIDERS_WITH_NATIVE_FALLBACKS,
      });
      return Effect.gen(function* () {
        const service = yield* CouncilService.CouncilService;
        const { council } = yield* service.start({
          projectId: ProjectId.make("project:1"),
          prompt: "Check interrupt handling",
          runtimeMode: "full-access",
          interactionMode: "default",
          workspaceStrategy: { type: "root" },
        });

        const opus = council.members.find((m) => m.seatId === "opus-high")!;
        const opusState = harness.threads.get(opus.threadId)!;
        harness.setThreadState(opus.threadId, {
          status: "idle",
          activeRunId: null,
          activityRunStatus: null,
          latestRunCompletedAtMs: Date.parse(council.startedAt) + 5_000,
          lastError: null,
          runs: opusState.runs.map((run) => ({ ...run, status: "interrupted" as const })),
        });

        yield* service.tick();
        expect(harness.sends).toHaveLength(0);
        const current = (yield* service.get({ councilId: council.id })).council!;
        expect(
          current.members.find((m) => m.seatId === "opus-high")?.modelSelection.instanceId,
        ).toBe(ProviderInstanceId.make("omp"));
      }).pipe(Effect.provide(harness.layer));
    }),
  );

  it.effect(
    "reused council round 2 waits for round 2 completion rather than triggering sync on round 1 timestamps",
    () =>
      withTempStateDir((stateDir) => {
        const harness = makeHarness(stateDir);
        const parentThreadId = ThreadId.make("thread:parent-r2");
        harness.setThreadState(parentThreadId, {
          title: "Cache Design",
          status: "idle",
          activeRunId: null,
          activityRunStatus: null,
        });

        return Effect.gen(function* () {
          const service = yield* CouncilService.CouncilService;
          const r1 = yield* service.start({
            projectId: ProjectId.make("project:1"),
            parentThreadId,
            prompt: "Round 1 cache plan",
            runtimeMode: "full-access",
            interactionMode: "default",
            workspaceStrategy: { type: "root" },
          });

          // Complete round 1 pass + final sync + consolidation
          const r1DoneMs = Date.parse(r1.council.startedAt) + 10_000;
          for (const member of r1.council.members) {
            harness.setThreadState(member.threadId, {
              status: "idle",
              activeRunId: null,
              activityRunStatus: null,
              latestRunCompletedAtMs: r1DoneMs,
              assistantSummary: "Round 1 answer",
            });
          }
          yield* TestClock.adjust(Duration.seconds(15));
          yield* service.tick(); // triggers final_one_pass sync
          const afterSync = (yield* service.get({ councilId: r1.council.id })).council!;
          expect(afterSync.status).toBe("finalizing");

          const r1SyncDoneMs = Date.parse(afterSync.finalSyncTriggeredAt!) + 5_000;
          for (const member of r1.council.members) {
            harness.setThreadState(member.threadId, {
              status: "idle",
              activeRunId: null,
              activityRunStatus: null,
              latestRunCompletedAtMs: r1SyncDoneMs,
            });
          }
          yield* TestClock.adjust(Duration.seconds(10));
          yield* service.tick(); // triggers consolidation
          const consolidating = (yield* service.get({ councilId: r1.council.id })).council!;
          expect(consolidating.status).toBe("consolidating");

          harness.setThreadState(parentThreadId, {
            status: "idle",
            activeRunId: null,
            activityRunStatus: null,
            latestRunCompletedAtMs: Date.parse(consolidating.consolidationTriggeredAt!) + 2_000,
          });
          yield* TestClock.adjust(Duration.seconds(5));
          yield* service.tick();
          expect((yield* service.get({ councilId: r1.council.id })).council?.status).toBe(
            "completed",
          );

          // Advance clock before round 2 so round 2 startedAt > r1SyncDoneMs
          yield* TestClock.adjust(Duration.seconds(60));
          const sendsBeforeR2 = harness.sends.length;
          const r2 = yield* service.start({
            projectId: ProjectId.make("project:1"),
            parentThreadId,
            prompt: "Round 2 add eviction metrics",
            runtimeMode: "full-access",
            interactionMode: "default",
            workspaceStrategy: { type: "root" },
          });
          expect(r2.council.id).toBe(r1.council.id);
          expect(r2.council.status).toBe("running");
          expect(r2.council.syncCount).toBe(0);
          expect(harness.sends.length).toBe(sendsBeforeR2 + 3);

          // Simulate shells briefly reporting idle with stale round 1 latestRunCompletedAtMs
          for (const member of r2.council.members) {
            harness.setThreadState(member.threadId, {
              status: "idle",
              activeRunId: null,
              activityRunStatus: null,
              latestRunCompletedAtMs: r1SyncDoneMs,
            });
          }
          yield* service.tick();
          // Must NOT have triggered sync from stale round 1 timestamp!
          expect((yield* service.get({ councilId: r2.council.id })).council?.syncCount).toBe(0);
          expect(harness.sends.length).toBe(sendsBeforeR2 + 3);

          // Now round 2 finishes with timestamps >= r2.startedAt
          const r2DoneMs = Date.parse(r2.council.startedAt) + 5_000;
          for (const member of r2.council.members) {
            harness.setThreadState(member.threadId, {
              status: "idle",
              activeRunId: null,
              activityRunStatus: null,
              latestRunCompletedAtMs: r2DoneMs,
            });
          }
          yield* TestClock.adjust(Duration.seconds(10));
          yield* service.tick();
          expect((yield* service.get({ councilId: r2.council.id })).council?.status).toBe(
            "finalizing",
          );
          expect((yield* service.get({ councilId: r2.council.id })).council?.syncCount).toBe(1);
        }).pipe(Effect.provide(harness.layer));
      }),
  );

  it.effect(
    "settle/unsettle/archive/unarchive/delete on a council never touches the parent thread",
    () =>
      withTempStateDir((stateDir) => {
        const harness = makeHarness(stateDir);
        const parentThreadId = ThreadId.make("thread:parent-iso");
        harness.setThreadState(parentThreadId, {
          title: "Parent",
          status: "idle",
          activeRunId: null,
          activityRunStatus: null,
        });

        return Effect.gen(function* () {
          const service = yield* CouncilService.CouncilService;
          const { council } = yield* service.start({
            projectId: ProjectId.make("project:1"),
            parentThreadId,
            prompt: "Explore isolation",
            runtimeMode: "full-access",
            interactionMode: "default",
            workspaceStrategy: { type: "root" },
          });

          // Settle council -> members settled, parent untouched
          const settled = yield* service.settle({ councilId: council.id });
          expect(settled.council.settledAt).not.toBeNull();
          expect(settled.council.status).toBe("stopped");
          expect(harness.threads.get(parentThreadId)?.settledAt).toBeNull();
          for (const member of council.members) {
            expect(harness.threads.get(member.threadId)?.settledAt).not.toBeNull();
          }

          // Unsettle council -> members unsettled, parent still untouched
          const unsettled = yield* service.unsettle({ councilId: council.id });
          expect(unsettled.council.settledAt).toBeNull();
          expect(harness.threads.get(parentThreadId)?.settledAt).toBeNull();
          for (const member of council.members) {
            expect(harness.threads.get(member.threadId)?.settledAt).toBeNull();
          }

          // Archive council -> members archived, parent untouched
          const archived = yield* service.archive({ councilId: council.id });
          expect(archived.council.archivedAt).not.toBeNull();
          expect(harness.threads.get(parentThreadId)?.archivedAt).toBeNull();
          for (const member of council.members) {
            expect(harness.threads.get(member.threadId)?.archivedAt).not.toBeNull();
          }

          // Unarchive council -> members unarchived, parent untouched
          const unarchived = yield* service.unarchive({ councilId: council.id });
          expect(unarchived.council.archivedAt).toBeNull();
          expect(harness.threads.get(parentThreadId)?.archivedAt).toBeNull();
          for (const member of council.members) {
            expect(harness.threads.get(member.threadId)?.archivedAt).toBeNull();
          }

          // Delete council -> members deleted, parent untouched
          const deleted = yield* service.delete({ councilId: council.id });
          expect(deleted.deleted).toBe(true);
          expect((yield* service.get({ councilId: council.id })).council).toBeNull();
          expect(harness.threads.get(parentThreadId)?.deletedAt).toBeNull();
          for (const member of council.members) {
            expect(harness.threads.get(member.threadId)?.deletedAt).not.toBeNull();
          }
        }).pipe(Effect.provide(harness.layer));
      }),
  );

  it.effect(
    "parent settle/unsettle/archive/unarchive/delete cascades to councils while preserving individually settled/archived councils",
    () =>
      withTempStateDir((stateDir) => {
        const harness = makeHarness(stateDir);
        const parentThreadId = ThreadId.make("thread:parent-cascade");
        harness.setThreadState(parentThreadId, {
          title: "Cascade Parent",
          status: "idle",
          activeRunId: null,
          activityRunStatus: null,
        });

        return Effect.gen(function* () {
          const service = yield* CouncilService.CouncilService;
          // Create council 1 and settle it individually first
          const c1 = (yield* service.start({
            projectId: ProjectId.make("project:1"),
            parentThreadId,
            prompt: "Council 1",
            runtimeMode: "full-access",
            interactionMode: "default",
            workspaceStrategy: { type: "root" },
          })).council;
          yield* service.settle({ councilId: c1.id });

          // Create council 2 (remains active/unsettled)
          const c2 = (yield* service.start({
            projectId: ProjectId.make("project:1"),
            parentThreadId,
            prompt: "Council 2",
            runtimeMode: "full-access",
            interactionMode: "default",
            workspaceStrategy: { type: "root" },
          })).council;
          expect(c2.id).not.toBe(c1.id);

          // Parent settled -> c2 settled by parent, c1 stays individually settled (settledByParent undefined)
          yield* harness.emitDomainEvent({
            type: "thread.settled",
            payload: { id: parentThreadId },
          } as unknown as OrchestrationV2DomainEvent);

          const c1AfterParentSettle = (yield* service.get({ councilId: c1.id })).council!;
          const c2AfterParentSettle = (yield* service.get({ councilId: c2.id })).council!;
          expect(c1AfterParentSettle.settledAt).not.toBeNull();
          expect(c1AfterParentSettle.settledByParent).toBeUndefined();
          expect(c2AfterParentSettle.settledAt).not.toBeNull();
          expect(c2AfterParentSettle.settledByParent).toBe(true);
          for (const member of c2.members) {
            expect(harness.threads.get(member.threadId)?.settledAt).not.toBeNull();
          }

          // Parent unsettled -> c2 is restored, c1 stays settled!
          yield* harness.emitDomainEvent({
            type: "thread.unsettled",
            payload: { id: parentThreadId },
          } as unknown as OrchestrationV2DomainEvent);

          expect((yield* service.get({ councilId: c1.id })).council?.settledAt).not.toBeNull();
          expect((yield* service.get({ councilId: c2.id })).council?.settledAt).toBeNull();
          for (const member of c2.members) {
            expect(harness.threads.get(member.threadId)?.settledAt).toBeNull();
          }

          // Archive c1 individually, then archive parent -> c2 archivedByParent, c1 preserved
          yield* service.archive({ councilId: c1.id });
          yield* harness.emitDomainEvent({
            type: "thread.archived",
            payload: { id: parentThreadId },
          } as unknown as OrchestrationV2DomainEvent);

          expect(
            (yield* service.get({ councilId: c1.id })).council?.archivedByParent,
          ).toBeUndefined();
          expect((yield* service.get({ councilId: c2.id })).council?.archivedByParent).toBe(true);
          for (const member of c2.members) {
            expect(harness.threads.get(member.threadId)?.archivedAt).not.toBeNull();
          }

          // Unarchive parent -> c2 unarchived, c1 stays archived!
          yield* harness.emitDomainEvent({
            type: "thread.unarchived",
            payload: { id: parentThreadId },
          } as unknown as OrchestrationV2DomainEvent);

          expect((yield* service.get({ councilId: c1.id })).council?.archivedAt).not.toBeNull();
          expect((yield* service.get({ councilId: c2.id })).council?.archivedAt).toBeNull();

          // Delete parent -> deletes all councils & member threads
          yield* harness.emitDomainEvent({
            type: "thread.deleted",
            payload: { id: parentThreadId },
          } as unknown as OrchestrationV2DomainEvent);

          expect((yield* service.get({ councilId: c1.id })).council).toBeNull();
          expect((yield* service.get({ councilId: c2.id })).council).toBeNull();
          for (const member of [...c1.members, ...c2.members]) {
            expect(harness.threads.get(member.threadId)?.deletedAt).not.toBeNull();
          }
        }).pipe(Effect.provide(harness.layer));
      }),
  );

  it.effect(
    "defers settling a busy council member thread until its interrupted run reaches a terminal status",
    () =>
      withTempStateDir((stateDir) => {
        const harness = makeHarness(stateDir, { failSettleWhileBusy: true });
        return Effect.gen(function* () {
          const service = yield* CouncilService.CouncilService;
          const { council } = yield* service.start({
            projectId: ProjectId.make("project:1"),
            prompt: "Long running council",
            runtimeMode: "full-access",
            interactionMode: "default",
            workspaceStrategy: { type: "root" },
          });

          // Initial settle marks council settled and requests interrupts,
          // while busy members fail immediate thread.settle.
          const settled = yield* service.settle({ councilId: council.id });
          expect(settled.council.settledAt).not.toBeNull();
          const firstMember = council.members[0]!;
          expect(harness.threads.get(firstMember.threadId)?.settledAt).toBeNull();

          // Simulate the member run terminating after interrupt -> domain event triggers settle.
          harness.setThreadState(firstMember.threadId, {
            status: "idle",
            activeRunId: null,
            activityRunStatus: null,
          });
          yield* harness.emitDomainEvent({
            type: "run.updated",
            payload: {
              threadId: firstMember.threadId,
              status: "interrupted",
            },
          } as unknown as OrchestrationV2DomainEvent);

          expect(harness.threads.get(firstMember.threadId)?.settledAt).not.toBeNull();
        }).pipe(Effect.provide(harness.layer));
      }),
  );

  it.effect(
    "launches a dynamic multi-provider council when no built-in preset models are available",
    () =>
      withTempStateDir((stateDir) => {
        const harness = makeHarness(stateDir, {
          providers: [
            {
              instanceId: ProviderInstanceId.make("codex"),
              driver: ProviderDriverKind.make("codex"),
              enabled: true,
              installed: true,
              version: "1.0.0",
              status: "ready",
              auth: { status: "authenticated" },
              checkedAt: "2026-12-20T00:00:00.000Z",
              availability: "available",
              models: [
                {
                  slug: "gpt-5.4",
                  name: "GPT-5.4",
                  isCustom: false,
                  isDefault: true,
                  capabilities: null,
                },
              ],
              slashCommands: [],
              skills: [],
            },
            {
              instanceId: ProviderInstanceId.make("cursor"),
              driver: ProviderDriverKind.make("cursor"),
              enabled: true,
              installed: true,
              version: "1.0.0",
              status: "ready",
              auth: { status: "authenticated" },
              checkedAt: "2026-12-20T00:00:00.000Z",
              availability: "available",
              models: [
                {
                  slug: "composer-2",
                  name: "Composer 2",
                  isCustom: false,
                  isDefault: true,
                  capabilities: null,
                },
              ],
              slashCommands: [],
              skills: [],
            },
          ],
        });
        return Effect.gen(function* () {
          const service = yield* CouncilService.CouncilService;
          const { council } = yield* service.start({
            projectId: ProjectId.make("project:1"),
            prompt: "Compare caching strategies",
            runtimeMode: "full-access",
            interactionMode: "default",
            workspaceStrategy: { type: "root" },
          });
          expect(council.members.map((member) => member.modelSelection)).toEqual([
            { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5.4" },
            { instanceId: ProviderInstanceId.make("cursor"), model: "composer-2" },
          ]);
        }).pipe(Effect.provide(harness.layer));
      }),
  );

  it.effect(
    "reconciles legacy unsettled/unarchived councils against settled or archived parents on startup",
    () =>
      withTempStateDir((stateDir) =>
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const path = yield* Path.Path;
          const settledParentId = ThreadId.make("thread:legacy-settled-parent");
          const archivedParentId = ThreadId.make("thread:legacy-archived-parent");
          const legacyStandaloneId = ThreadId.make("thread:legacy-standalone-m1");

          const payload = {
            version: 1,
            councils: [
              {
                id: "council:legacy-parent-settled",
                title: "Sync Home Video Playback Across Users",
                projectId: "project:1",
                parentThreadId: settledParentId,
                prompt: "Look for sync bugs",
                additionalInstructions: null,
                durationMinutes: null,
                syncIntervalMinutes: null,
                status: "completed",
                startedAt: "2026-12-19T22:50:29.835Z",
                endsAt: null,
                nextSyncAt: null,
                lastSyncAt: "2026-12-19T23:11:34.065Z",
                syncCount: 1,
                finalSyncTriggeredAt: "2026-12-19T23:11:34.065Z",
                consolidationTriggeredAt: "2026-12-19T23:14:39.239Z",
                consolidationMessageId: null,
                consolidationError: null,
                completedAt: "2026-12-19T23:15:19.281Z",
                createdAt: "2026-12-19T22:50:29.835Z",
                updatedAt: "2026-12-19T23:15:19.281Z",
                settledAt: null,
                archivedAt: null,
                members: [
                  {
                    seatId: "neon-high",
                    label: "Neon (High)",
                    threadId: "thread:legacy-sync-neon",
                    modelSelection: { instanceId: "antigravity", model: "gemini-4-neon-high" },
                    status: "completed",
                    error: null,
                  },
                ],
              },
              {
                id: "council:legacy-parent-archived",
                title: "Archived Parent Council",
                projectId: "project:1",
                parentThreadId: archivedParentId,
                prompt: "Old work",
                additionalInstructions: null,
                durationMinutes: null,
                syncIntervalMinutes: null,
                status: "completed",
                startedAt: "2026-12-19T20:00:00.000Z",
                endsAt: null,
                nextSyncAt: null,
                lastSyncAt: null,
                syncCount: 1,
                finalSyncTriggeredAt: null,
                consolidationTriggeredAt: null,
                consolidationMessageId: null,
                consolidationError: null,
                completedAt: "2026-12-19T20:10:00.000Z",
                createdAt: "2026-12-19T20:00:00.000Z",
                updatedAt: "2026-12-19T20:10:00.000Z",
                settledAt: null,
                archivedAt: null,
                members: [
                  {
                    seatId: "neon-high",
                    label: "Neon (High)",
                    threadId: "thread:legacy-arch-neon",
                    modelSelection: { instanceId: "antigravity", model: "gemini-4-neon-high" },
                    status: "completed",
                    error: null,
                  },
                ],
              },
              {
                id: "council:legacy-standalone-settled-members",
                title: "Legacy Standalone",
                projectId: "project:1",
                parentThreadId: null,
                prompt: "Standalone",
                additionalInstructions: null,
                durationMinutes: null,
                syncIntervalMinutes: null,
                status: "completed",
                startedAt: "2026-12-18T10:00:00.000Z",
                endsAt: null,
                nextSyncAt: null,
                lastSyncAt: null,
                syncCount: 1,
                finalSyncTriggeredAt: null,
                consolidationTriggeredAt: null,
                consolidationMessageId: null,
                consolidationError: null,
                completedAt: "2026-12-18T10:10:00.000Z",
                createdAt: "2026-12-18T10:00:00.000Z",
                updatedAt: "2026-12-18T10:10:00.000Z",
                settledAt: null,
                archivedAt: null,
                members: [
                  {
                    seatId: "neon-high",
                    label: "Neon (High)",
                    threadId: legacyStandaloneId,
                    modelSelection: { instanceId: "antigravity", model: "gemini-4-neon-high" },
                    status: "completed",
                    error: null,
                  },
                ],
              },
            ],
          };
          yield* fs.writeFileString(
            path.join(stateDir, "councils.json"),
            JSON.stringify(payload, null, 2),
          );

          const harness = makeHarness(stateDir);
          harness.setThreadState(settledParentId, {
            title: "Build a Synced Home Video Watch System",
            status: "idle",
            activeRunId: null,
            activityRunStatus: null,
            settledAt: DateTime.makeUnsafe("2026-12-20T03:22:49.815Z"),
          });
          harness.setThreadState(ThreadId.make("thread:legacy-sync-neon"), {
            title: "Neon (High)",
            status: "idle",
            activeRunId: null,
            activityRunStatus: null,
            settledAt: null,
          });
          harness.setThreadState(archivedParentId, {
            title: "Archived Parent",
            status: "idle",
            activeRunId: null,
            activityRunStatus: null,
            archivedAt: DateTime.makeUnsafe("2026-12-19T21:00:00.000Z"),
          });
          harness.setThreadState(ThreadId.make("thread:legacy-arch-neon"), {
            title: "Neon (High)",
            status: "idle",
            activeRunId: null,
            activityRunStatus: null,
            archivedAt: null,
          });
          harness.setThreadState(legacyStandaloneId, {
            title: "Neon (High)",
            status: "idle",
            activeRunId: null,
            activityRunStatus: null,
            settledAt: DateTime.makeUnsafe("2026-12-19T12:00:00.000Z"),
          });

          const list = yield* Effect.flatMap(CouncilService.CouncilService, (svc) =>
            svc.list(),
          ).pipe(Effect.provide(harness.layer));

          const byId = new Map(list.councils.map((c) => [c.id, c]));
          const reconciledSettled = byId.get("council:legacy-parent-settled" as never)!;
          expect(reconciledSettled.settledAt).not.toBeNull();
          expect(reconciledSettled.settledByParent).toBe(true);
          expect(
            harness.threads.get(ThreadId.make("thread:legacy-sync-neon"))?.settledAt,
          ).not.toBeNull();

          const reconciledArchived = byId.get("council:legacy-parent-archived" as never)!;
          expect(reconciledArchived.archivedAt).not.toBeNull();
          expect(reconciledArchived.archivedByParent).toBe(true);
          expect(
            harness.threads.get(ThreadId.make("thread:legacy-arch-neon"))?.archivedAt,
          ).not.toBeNull();

          const reconciledStandalone = byId.get(
            "council:legacy-standalone-settled-members" as never,
          )!;
          expect(reconciledStandalone.settledAt).toBe("2026-12-19T12:00:00.000Z");
        }),
      ),
  );

  it.effect(
    "preserves explicit manual council unsettle across restarts while parent stays settled, then re-cascades on a new parent settle",
    () =>
      withTempStateDir((stateDir) => {
        const parentThreadId = ThreadId.make("thread:detach-parent");
        const firstParentSettledAt = DateTime.makeUnsafe("2026-12-20T01:00:00.000Z");
        const secondParentSettledAt = DateTime.makeUnsafe("2026-12-20T02:00:00.000Z");

        const harness1 = makeHarness(stateDir);
        harness1.setThreadState(parentThreadId, {
          title: "Detach Parent",
          status: "idle",
          activeRunId: null,
          activityRunStatus: null,
        });

        return Effect.gen(function* () {
          const started = yield* Effect.gen(function* () {
            const service = yield* CouncilService.CouncilService;
            const { council } = yield* service.start({
              projectId: ProjectId.make("project:1"),
              parentThreadId,
              prompt: "Investigate sync",
              runtimeMode: "full-access",
              interactionMode: "default",
              workspaceStrategy: { type: "root" },
            });

            // Parent settles -> council settles by parent
            harness1.setThreadState(parentThreadId, { settledAt: firstParentSettledAt });
            yield* harness1.emitDomainEvent({
              type: "thread.settled",
              payload: { id: parentThreadId, settledAt: firstParentSettledAt },
            } as unknown as OrchestrationV2DomainEvent);

            const afterParentSettle = (yield* service.get({ councilId: council.id })).council!;
            expect(afterParentSettle.settledAt).not.toBeNull();
            expect(afterParentSettle.settledByParent).toBe(true);

            // User explicitly un-settles council while parent remains settled
            const manualUnsettle = (yield* service.unsettle({ councilId: council.id })).council;
            expect(manualUnsettle.settledAt).toBeNull();
            expect(manualUnsettle.detachedFromParentSettledAt).toBe("2026-12-20T01:00:00.000Z");
            return council;
          }).pipe(Effect.provide(harness1.layer));

          // Restart with parent STILL settled at the same timestamp -> must stay unsettled!
          const harness2 = makeHarness(stateDir);
          harness2.setThreadState(parentThreadId, {
            title: "Detach Parent",
            status: "idle",
            activeRunId: null,
            activityRunStatus: null,
            settledAt: firstParentSettledAt,
          });
          for (const member of started.members) {
            harness2.setThreadState(member.threadId, {
              title: member.label,
              status: "idle",
              activeRunId: null,
              activityRunStatus: null,
              settledAt: null,
            });
          }

          yield* Effect.gen(function* () {
            const service = yield* CouncilService.CouncilService;
            const reloaded = (yield* service.get({ councilId: started.id })).council!;
            expect(reloaded.settledAt).toBeNull();
            expect(reloaded.detachedFromParentSettledAt).toBe("2026-12-20T01:00:00.000Z");

            // Parent later re-settles at a newer timestamp without a live event ->
            // periodic reconciliation settles the council cleanly.
            harness2.setThreadState(parentThreadId, { settledAt: secondParentSettledAt });
            yield* TestClock.adjust("61 seconds");
            yield* service.tick();

            const afterNewSettle = (yield* service.get({ councilId: started.id })).council!;
            expect(afterNewSettle.settledAt).not.toBeNull();
            expect(afterNewSettle.settledByParent).toBe(true);
            expect(afterNewSettle.detachedFromParentSettledAt).toBeUndefined();
          }).pipe(Effect.provide(harness2.layer));
        });
      }),
  );

  it.effect(
    "un-settles parent-settled councils when a settled parent is pinned and un-settles a settled parent when starting a council",
    () =>
      withTempStateDir((stateDir) => {
        const harness = makeHarness(stateDir);
        const parentThreadId = ThreadId.make("thread:pin-parent");
        harness.setThreadState(parentThreadId, {
          title: "Pin Parent",
          status: "idle",
          activeRunId: null,
          activityRunStatus: null,
          settledAt: DateTime.makeUnsafe("2026-12-20T00:00:00.000Z"),
        });

        return Effect.gen(function* () {
          const service = yield* CouncilService.CouncilService;
          // Starting a council on a settled parent wakes (un-settles) the parent thread.
          const c1 = (yield* service.start({
            projectId: ProjectId.make("project:1"),
            parentThreadId,
            prompt: "Council 1",
            runtimeMode: "full-access",
            interactionMode: "default",
            workspaceStrategy: { type: "root" },
          })).council;
          expect(harness.threads.get(parentThreadId)?.settledAt).toBeNull();

          yield* service.settle({ councilId: c1.id });
          const c2 = (yield* service.start({
            projectId: ProjectId.make("project:1"),
            parentThreadId,
            prompt: "Council 2",
            runtimeMode: "full-access",
            interactionMode: "default",
            workspaceStrategy: { type: "root" },
          })).council;

          // Settle parent -> c2 settled by parent, c1 remains individually settled
          yield* harness.emitDomainEvent({
            type: "thread.settled",
            payload: { id: parentThreadId },
          } as unknown as OrchestrationV2DomainEvent);
          expect((yield* service.get({ councilId: c2.id })).council?.settledByParent).toBe(true);

          // Pinning the settled parent promotes it without emitting thread.unsettled
          yield* harness.emitDomainEvent({
            type: "thread.pinned",
            payload: { id: parentThreadId, settledOverride: "active", settledAt: null },
          } as unknown as OrchestrationV2DomainEvent);

          expect((yield* service.get({ councilId: c1.id })).council?.settledAt).not.toBeNull();
          expect((yield* service.get({ councilId: c2.id })).council?.settledAt).toBeNull();
          for (const member of c2.members) {
            expect(harness.threads.get(member.threadId)?.settledAt).toBeNull();
          }
        }).pipe(Effect.provide(harness.layer));
      }),
  );

  it.effect(
    "settles idle sibling councils when creating a new council while preserving actively working sibling councils as a concurrent pair",
    () =>
      withTempStateDir((stateDir) => {
        const harness = makeHarness(stateDir);
        const parentThreadId = ThreadId.make("thread:parent-parallel");
        harness.setThreadState(parentThreadId, {
          title: "RG Fixed Points",
          status: "idle",
          activeRunId: null,
          activityRunStatus: null,
        });

        return Effect.gen(function* () {
          const service = yield* CouncilService.CouncilService;

          // Launch c1 (actively running).
          const c1 = (yield* service.start({
            projectId: ProjectId.make("project:1"),
            parentThreadId,
            prompt: "Council 1",
            runtimeMode: "full-access",
            interactionMode: "default",
            workspaceStrategy: { type: "root" },
          })).council;

          yield* TestClock.adjust("5 minutes");

          // Launch c2 concurrently while c1 is still working -> forms a pair, c1 stays unsettled.
          const c2 = (yield* service.start({
            projectId: ProjectId.make("project:1"),
            parentThreadId,
            createNew: true,
            prompt: "Council 2",
            runtimeMode: "full-access",
            interactionMode: "default",
            workspaceStrategy: { type: "root" },
          })).council;
          expect(c2.id).not.toBe(c1.id);
          expect((yield* service.get({ councilId: c1.id })).council?.settledAt).toBeNull();
          expect((yield* service.get({ councilId: c2.id })).council?.settledAt).toBeNull();

          // Both finish at later times (still overlapping c2.createdAt).
          yield* TestClock.adjust("10 minutes");
          yield* service.stop({ councilId: c1.id });
          yield* service.stop({ councilId: c2.id });
          for (const member of [...c1.members, ...c2.members]) {
            harness.setThreadState(member.threadId, {
              status: "idle",
              activeRunId: null,
              activityRunStatus: null,
            });
          }

          // Periodic reconciliation preserves the finished concurrent pair.
          yield* TestClock.adjust("61 seconds");
          yield* service.tick();
          expect((yield* service.get({ councilId: c1.id })).council?.settledAt).toBeNull();
          expect((yield* service.get({ councilId: c2.id })).council?.settledAt).toBeNull();

          // Creating a fresh c3 while c1 and c2 are idle settles BOTH older councils and their members.
          yield* TestClock.adjust("5 minutes");
          const c3 = (yield* service.start({
            projectId: ProjectId.make("project:1"),
            parentThreadId,
            createNew: true,
            prompt: "Council 3",
            runtimeMode: "full-access",
            interactionMode: "default",
            workspaceStrategy: { type: "root" },
          })).council;
          expect(c3.id).not.toBe(c1.id);
          expect(c3.id).not.toBe(c2.id);

          const c1AfterC3 = (yield* service.get({ councilId: c1.id })).council!;
          const c2AfterC3 = (yield* service.get({ councilId: c2.id })).council!;
          expect(c1AfterC3.settledAt).not.toBeNull();
          expect(c1AfterC3.settledByParent).toBeUndefined();
          expect(c2AfterC3.settledAt).not.toBeNull();
          expect(c2AfterC3.settledByParent).toBeUndefined();
          for (const member of [...c1.members, ...c2.members]) {
            expect(harness.threads.get(member.threadId)?.settledAt).not.toBeNull();
          }

          // Stopped council whose member thread is still actively busy is NOT settled when c4 starts.
          yield* service.stop({ councilId: c3.id });
          harness.setThreadState(c3.members[0]!.threadId, {
            status: "running",
            activeRunId: RunId.make("run:busy-seat"),
            activityRunStatus: "running",
          });
          yield* TestClock.adjust("2 minutes");
          const c4 = (yield* service.start({
            projectId: ProjectId.make("project:1"),
            parentThreadId,
            createNew: true,
            prompt: "Council 4",
            runtimeMode: "full-access",
            interactionMode: "default",
            workspaceStrategy: { type: "root" },
          })).council;
          expect(c4.id).not.toBe(c3.id);
          expect((yield* service.get({ councilId: c3.id })).council?.settledAt).toBeNull();
        }).pipe(Effect.provide(harness.layer));
      }),
  );

  it.effect(
    "startup reconciliation settles historically stacked non-overlapping councils while keeping overlapping pairs and manually unsettled councils",
    () =>
      withTempStateDir((stateDir) => {
        const harness = makeHarness(stateDir);
        const seqParentId = ThreadId.make("thread:parent-stacked-seq");
        const pairParentId = ThreadId.make("thread:parent-stacked-pair");
        harness.setThreadState(seqParentId, {
          title: "RG Fixed Points",
          status: "idle",
          activeRunId: null,
          activityRunStatus: null,
        });
        harness.setThreadState(pairParentId, {
          title: "Parallel Exploration",
          status: "idle",
          activeRunId: null,
          activityRunStatus: null,
        });

        const makeCompletedMember = (id: string) => {
          const threadId = ThreadId.make(id);
          harness.setThreadState(threadId, {
            status: "idle",
            activeRunId: null,
            activityRunStatus: null,
          });
          return {
            seatId: "neon-high",
            label: "Neon (High)",
            threadId,
            modelSelection: {
              instanceId: ProviderInstanceId.make("antigravity"),
              model: "gemini-4-neon-high",
              options: [],
            },
            status: "completed" as const,
            error: null,
          };
        };

        const makeCompletedCouncil = (
          id: string,
          parentThreadId: ThreadId,
          createdAt: string,
          completedAt: string,
        ) => ({
          id: CouncilId.make(id),
          title: id,
          projectId: ProjectId.make("project:1"),
          parentThreadId,
          prompt: id,
          additionalInstructions: null,
          members: [makeCompletedMember(`thread:${id}-seat`)],
          durationMinutes: null,
          syncIntervalMinutes: null,
          status: "completed" as const,
          startedAt: createdAt,
          endsAt: null,
          nextSyncAt: null,
          lastSyncAt: null,
          syncCount: 1,
          finalSyncTriggeredAt: completedAt,
          consolidationTriggeredAt: completedAt,
          consolidationMessageId: null,
          consolidationError: null,
          completedAt,
          createdAt,
          updatedAt: completedAt,
          settledAt: null,
          archivedAt: null,
        });

        const seq1 = makeCompletedCouncil(
          "council:seq-1",
          seqParentId,
          "2026-12-18T08:00:00.000Z",
          "2026-12-18T09:00:00.000Z",
        );
        const seq2 = makeCompletedCouncil(
          "council:seq-2",
          seqParentId,
          "2026-12-18T10:00:00.000Z",
          "2026-12-18T11:00:00.000Z",
        );
        const seq3 = makeCompletedCouncil(
          "council:seq-3",
          seqParentId,
          "2026-12-18T12:00:00.000Z",
          "2026-12-18T13:00:00.000Z",
        );
        const pair1 = makeCompletedCouncil(
          "council:pair-1",
          pairParentId,
          "2026-12-18T08:00:00.000Z",
          "2026-12-18T09:00:00.000Z",
        );
        const pair2 = makeCompletedCouncil(
          "council:pair-2",
          pairParentId,
          "2026-12-18T08:15:00.000Z",
          "2026-12-18T08:45:00.000Z",
        );

        return Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const path = yield* Path.Path;
          yield* fs.writeFileString(
            path.join(stateDir, "councils.json"),
            JSON.stringify({ version: 1, councils: [seq1, seq2, seq3, pair1, pair2] }, null, 2),
          );

          yield* Effect.gen(function* () {
            // Advance TestClock past 2026-12-18 so manual unsettle sets a newer updatedAt.
            yield* TestClock.setTime(Date.parse("2026-12-20T00:00:00.000Z"));
            const service = yield* CouncilService.CouncilService;

            // Sequential stack: older two settled, latest stays unsettled.
            expect((yield* service.get({ councilId: seq1.id })).council?.settledAt).not.toBeNull();
            expect((yield* service.get({ councilId: seq2.id })).council?.settledAt).not.toBeNull();
            expect((yield* service.get({ councilId: seq3.id })).council?.settledAt).toBeNull();
            expect(harness.threads.get(seq1.members[0]!.threadId)?.settledAt).not.toBeNull();
            expect(harness.threads.get(seq2.members[0]!.threadId)?.settledAt).not.toBeNull();
            expect(harness.threads.get(seq3.members[0]!.threadId)?.settledAt).toBeNull();

            // Concurrent overlapping pair: both stay unsettled.
            expect((yield* service.get({ councilId: pair1.id })).council?.settledAt).toBeNull();
            expect((yield* service.get({ councilId: pair2.id })).council?.settledAt).toBeNull();

            // Explicit manual unsettle on an older council is preserved across periodic reconciliation.
            yield* service.unsettle({ councilId: seq1.id });
            yield* TestClock.adjust("61 seconds");
            yield* service.tick();
            expect((yield* service.get({ councilId: seq1.id })).council?.settledAt).toBeNull();
          }).pipe(Effect.provide(harness.layer));
        });
      }),
  );
});
