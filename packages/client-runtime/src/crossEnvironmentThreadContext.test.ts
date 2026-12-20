import {
  ComposerContextId,
  type ComposerContextRecord,
  EnvironmentId,
  MessageId,
  PlanId,
  ProjectId,
  ProviderInstanceId,
  RunId,
  type ThreadContextRecord,
  ThreadId,
  TurnItemId,
  type OrchestrationV2ProjectedTurnItem,
  type OrchestrationV2ThreadDetailSnapshot,
  type OrchestrationV2ThreadProjection,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Option from "effect/Option";
import * as SubscriptionRef from "effect/SubscriptionRef";
import { describe, expect, it, vi } from "vite-plus/test";

import type { ConnectionCatalogEntry } from "./connection/catalog.ts";
import type { PreparedConnection } from "./connection/model.ts";
import * as EnvironmentRegistry from "./connection/registry.ts";
import * as EnvironmentSupervisor from "./connection/supervisor.ts";
import * as Persistence from "./platform/persistence.ts";
import * as ThreadSnapshotLoader from "./state/threadSnapshotHttp.ts";
import {
  CrossEnvironmentThreadContextError,
  formatThreadProjectionTranscript,
  hasUnresolvedCrossEnvironmentThreadContexts,
  resolveCrossEnvironmentThreadContextsEffect,
} from "./crossEnvironmentThreadContext.ts";

const envA = EnvironmentId.make("env-a");
const envB = EnvironmentId.make("env-b");
const thread1 = ThreadId.make("thread-1");
const thread2 = ThreadId.make("thread-2");
const now = DateTime.makeUnsafe("2026-01-01T00:00:00.000Z");

function makeUserRow(
  id: string,
  ordinal: number,
  text: string,
  attachments: ReadonlyArray<{
    readonly type: "image" | "file";
    readonly id: string;
    readonly name: string;
    readonly mimeType: string;
    readonly sizeBytes: number;
  }> = [],
): OrchestrationV2ProjectedTurnItem {
  const itemId = TurnItemId.make(id);
  return {
    sourceThreadId: thread1,
    sourceItemId: itemId,
    position: ordinal,
    visibility: "local",
    item: {
      id: itemId,
      threadId: thread1,
      runId: RunId.make(`run-${ordinal}`),
      nodeId: null,
      providerThreadId: null,
      providerTurnId: null,
      nativeItemRef: null,
      parentItemId: null,
      ordinal,
      createdBy: "user",
      creationSource: "web",
      type: "user_message",
      messageId: MessageId.make(`msg-${id}`),
      status: "completed",
      title: null,
      startedAt: now,
      completedAt: now,
      inputIntent: "turn_start",
      text,
      attachments: [...attachments],
      updatedAt: now,
    },
  };
}

function makeAssistantRow(
  id: string,
  ordinal: number,
  text: string,
): OrchestrationV2ProjectedTurnItem {
  const itemId = TurnItemId.make(id);
  return {
    sourceThreadId: thread1,
    sourceItemId: itemId,
    position: ordinal,
    visibility: "local",
    item: {
      id: itemId,
      threadId: thread1,
      runId: RunId.make(`run-${ordinal}`),
      nodeId: null,
      providerThreadId: null,
      providerTurnId: null,
      nativeItemRef: null,
      parentItemId: null,
      ordinal,
      status: "completed",
      title: null,
      startedAt: now,
      completedAt: now,
      type: "assistant_message",
      messageId: MessageId.make(`msg-${id}`),
      text,
      streaming: false,
      updatedAt: now,
    },
  };
}

function makePlanRow(
  id: string,
  ordinal: number,
  markdown: string,
): OrchestrationV2ProjectedTurnItem {
  const itemId = TurnItemId.make(id);
  return {
    sourceThreadId: thread1,
    sourceItemId: itemId,
    position: ordinal,
    visibility: "local",
    item: {
      id: itemId,
      threadId: thread1,
      runId: RunId.make(`run-${ordinal}`),
      nodeId: null,
      providerThreadId: null,
      providerTurnId: null,
      nativeItemRef: null,
      parentItemId: null,
      ordinal,
      status: "completed",
      title: null,
      startedAt: now,
      completedAt: now,
      type: "proposed_plan",
      planId: PlanId.make(`plan-${id}`),
      markdown,
      streaming: false,
      updatedAt: now,
    },
  };
}

function makeProjection(
  overrides: Partial<OrchestrationV2ThreadProjection> = {},
): OrchestrationV2ThreadProjection {
  return {
    thread: {
      id: thread1,
      projectId: ProjectId.make("proj-1"),
      title: "Fix deploy pipeline",
      providerInstanceId: ProviderInstanceId.make("codex"),
      modelSelection: {
        instanceId: ProviderInstanceId.make("codex"),
        model: "gpt-5",
      },
      runtimeMode: "full-access",
      interactionMode: "default",
      branch: null,
      worktreePath: null,
      activeProviderThreadId: null,
      lineage: {
        parentThreadId: null,
        relationshipToParent: null,
        rootThreadId: thread1,
      },
      forkedFrom: null,
      pinnedAt: null,
      archivedAt: null,
      settledOverride: null,
      settledAt: null,
      snoozedUntil: null,
      lastVisitedAt: null,
      titleRegeneration: null,
      linkedPullRequest: null,
      createdBy: "user",
      creationSource: "web",
      createdAt: now,
      updatedAt: now,
      deletedAt: null,
    },
    runs: [],
    attempts: [],
    nodes: [],
    subagents: [],
    providerSessions: [],
    providerThreads: [],
    providerTurns: [],
    runtimeRequests: [],
    messages: [],
    plans: [],
    turnItems: [],
    checkpointScopes: [],
    checkpoints: [],
    contextHandoffs: [],
    contextTransfers: [],
    visibleTurnItems: [],
    updatedAt: now,
    ...overrides,
  };
}

function makeThreadRecord(overrides: Partial<ThreadContextRecord> = {}): ThreadContextRecord {
  return {
    version: 1,
    contextId: ComposerContextId.make("thread_thread-1"),
    kind: "thread",
    label: "Old title",
    environmentId: envB,
    threadId: thread1,
    title: "Old title",
    ...overrides,
  };
}

describe("formatThreadProjectionTranscript", () => {
  it("formats user messages, assistant replies, plans, and cleans inline context references", () => {
    const projection = makeProjection({
      visibleTurnItems: [
        makeUserRow("u1", 1, "Check [Terminal 1](t3-context://v1/terminal/term_1) please", [
          { type: "file", id: "att-1", name: "deploy.log", mimeType: "text/plain", sizeBytes: 12 },
        ]),
        makePlanRow("p1", 2, "1. Patch script\n2. Retry build"),
        makeAssistantRow("a1", 3, "Patched deploy.sh and verified."),
      ],
    });

    const formatted = formatThreadProjectionTranscript({ projection });
    expect(formatted.title).toBe("Fix deploy pipeline");
    expect(formatted.truncated).toBe(false);
    expect(formatted.transcript).toBe(
      [
        "User:\nCheck [Terminal 1] please\n[Attachments: deploy.log]",
        "Plan:\n1. Patch script\n2. Retry build",
        "Assistant:\nPatched deploy.sh and verified.",
      ].join("\n\n"),
    );
  });

  it("keeps the most recent messages when exceeding maxChars and marks truncated", () => {
    const projection = makeProjection({
      visibleTurnItems: [
        makeUserRow("u1", 1, "First message with older context"),
        makeAssistantRow("a1", 2, "Older reply"),
        makeUserRow("u2", 3, "Latest question"),
        makeAssistantRow("a2", 4, "Latest answer"),
      ],
    });

    const formatted = formatThreadProjectionTranscript({ projection, maxChars: 60 });
    expect(formatted.truncated).toBe(true);
    expect(formatted.transcript).toBe("User:\nLatest question\n\nAssistant:\nLatest answer");
  });

  it("clamps a single message larger than maxChars cleanly", () => {
    const projection = makeProjection({
      visibleTurnItems: [makeAssistantRow("a1", 1, "a".repeat(200))],
    });

    const formatted = formatThreadProjectionTranscript({ projection, maxChars: 40 });
    expect(formatted.truncated).toBe(true);
    expect(formatted.transcript.length).toBeLessThanOrEqual(40);
    expect(formatted.transcript).toContain("truncated");
  });

  it("deduplicates extraOlderItems against visibleTurnItems", () => {
    const older = makeUserRow("u1", 1, "Earlier turn");
    const shared = makeAssistantRow("a1", 2, "Shared reply");
    const latest = makeUserRow("u2", 3, "Latest turn");
    const projection = makeProjection({ visibleTurnItems: [shared, latest] });

    const formatted = formatThreadProjectionTranscript({
      projection,
      extraOlderItems: [older, shared],
    });
    expect(formatted.transcript).toBe(
      "User:\nEarlier turn\n\nAssistant:\nShared reply\n\nUser:\nLatest turn",
    );
  });

  it("falls back to projection.messages when visibleTurnItems has no messages", () => {
    const projection = makeProjection({
      messages: [
        {
          id: MessageId.make("m1"),
          threadId: thread1,
          runId: null,
          nodeId: null,
          role: "user",
          text: "Hello from legacy projection",
          attachments: [],
          streaming: false,
          createdBy: "user",
          creationSource: "web",
          createdAt: now,
          updatedAt: now,
        },
      ],
    });

    const formatted = formatThreadProjectionTranscript({ projection });
    expect(formatted.transcript).toBe("User:\nHello from legacy projection");
  });
});

describe("resolveCrossEnvironmentThreadContextsEffect", () => {
  function makeTestServices(options: {
    preparedByEnv?: ReadonlyMap<EnvironmentId, PreparedConnection | null>;
    labelsByEnv?: ReadonlyMap<EnvironmentId, string>;
    loadResult?: ThreadSnapshotLoader.ThreadSnapshotLoadResult;
    cachedSnapshot?: OrchestrationV2ThreadDetailSnapshot | null;
  }) {
    const entries = new Map<EnvironmentId, ConnectionCatalogEntry>();
    for (const [environmentId, label] of options.labelsByEnv ?? []) {
      entries.set(environmentId, {
        target: { environmentId, label },
      } as ConnectionCatalogEntry);
    }
    const entriesRef = Effect.runSync(
      SubscriptionRef.make<ReadonlyMap<EnvironmentId, ConnectionCatalogEntry>>(entries),
    );
    const loadSpy = vi.fn(() =>
      Effect.succeed(
        options.loadResult ??
          ({ _tag: "unavailable" } as ThreadSnapshotLoader.ThreadSnapshotLoadResult),
      ),
    );
    const runInEnv: EnvironmentRegistry.EnvironmentRegistry["Service"]["run"] = <A, E, R>(
      environmentId: EnvironmentId,
      effect: Effect.Effect<A, E, R>,
    ) => {
      if (!options.preparedByEnv?.has(environmentId)) {
        return Effect.fail(
          new EnvironmentRegistry.EnvironmentNotRegisteredError({ environmentId }),
        );
      }
      const prepared = options.preparedByEnv.get(environmentId) ?? null;
      const preparedRef = Effect.runSync(SubscriptionRef.make(Option.fromNullishOr(prepared)));
      const supervisor = EnvironmentSupervisor.EnvironmentSupervisor.of({
        prepared: preparedRef,
      } as unknown as EnvironmentSupervisor.EnvironmentSupervisor["Service"]);
      return effect.pipe(
        Effect.provideService(EnvironmentSupervisor.EnvironmentSupervisor, supervisor),
      ) as Effect.Effect<
        A,
        E | EnvironmentRegistry.EnvironmentNotRegisteredError,
        Exclude<R, EnvironmentSupervisor.EnvironmentSupervisor>
      >;
    };
    const registry = EnvironmentRegistry.EnvironmentRegistry.of({
      entries: entriesRef,
      run: runInEnv,
    } as unknown as EnvironmentRegistry.EnvironmentRegistry["Service"]);

    const snapshotLoader = ThreadSnapshotLoader.ThreadSnapshotLoader.of({
      load: loadSpy,
    });

    const cacheStore = Persistence.EnvironmentCacheStore.of({
      loadThread: () => Effect.succeed(Option.fromNullishOr(options.cachedSnapshot)),
    } as unknown as Persistence.EnvironmentCacheStore["Service"]);

    return { registry, snapshotLoader, cacheStore, loadSpy };
  }

  it("leaves same-environment and already-resolved thread records untouched without fetching", async () => {
    const services = makeTestServices({});
    const sameEnvRecord = makeThreadRecord({ environmentId: envA });
    const resolvedRemote = makeThreadRecord({
      contextId: ComposerContextId.make("thread_thread-2"),
      threadId: thread2,
      transcript: "User:\nCached",
    });
    const skill: ComposerContextRecord = {
      version: 1,
      contextId: ComposerContextId.make("skill_1"),
      kind: "skill",
      label: "$review",
      name: "review",
    };

    expect(
      hasUnresolvedCrossEnvironmentThreadContexts(envA, [sameEnvRecord, resolvedRemote, skill]),
    ).toBe(false);

    const result = await Effect.runPromise(
      resolveCrossEnvironmentThreadContextsEffect({
        targetEnvironmentId: envA,
        records: [sameEnvRecord, resolvedRemote, skill],
      }).pipe(
        Effect.provideService(EnvironmentRegistry.EnvironmentRegistry, services.registry),
        Effect.provideService(ThreadSnapshotLoader.ThreadSnapshotLoader, services.snapshotLoader),
      ),
    );

    expect(result).toEqual([sameEnvRecord, resolvedRemote, skill]);
    expect(services.loadSpy).not.toHaveBeenCalled();
  });

  it("fetches cross-environment thread snapshots and enriches records with live title, label, and transcript", async () => {
    const projection = makeProjection({
      visibleTurnItems: [
        makeUserRow("u1", 1, "Ship cross-device mentions"),
        makeAssistantRow("a1", 2, "Ready to merge."),
      ],
    });
    const services = makeTestServices({
      preparedByEnv: new Map([[envB, { httpBaseUrl: "http://remote.test" } as PreparedConnection]]),
      labelsByEnv: new Map([[envB, "Linux Box"]]),
      loadResult: {
        _tag: "present",
        snapshot: { snapshotSequence: 1, projection },
        history: { historyCursor: null, hasMoreHistory: false },
      },
    });

    const record = makeThreadRecord();
    expect(hasUnresolvedCrossEnvironmentThreadContexts(envA, [record])).toBe(true);

    const result = await Effect.runPromise(
      resolveCrossEnvironmentThreadContextsEffect({
        targetEnvironmentId: envA,
        records: [record],
      }).pipe(
        Effect.provideService(EnvironmentRegistry.EnvironmentRegistry, services.registry),
        Effect.provideService(ThreadSnapshotLoader.ThreadSnapshotLoader, services.snapshotLoader),
        Effect.provideService(Persistence.EnvironmentCacheStore, services.cacheStore),
      ),
    );

    expect(services.loadSpy).toHaveBeenCalledTimes(1);
    expect(result).toEqual([
      {
        ...record,
        title: "Fix deploy pipeline",
        environmentLabel: "Linux Box",
        transcript: "User:\nShip cross-device mentions\n\nAssistant:\nReady to merge.",
      },
    ]);
  });

  it("falls back to the local cache when the remote environment is disconnected", async () => {
    const projection = makeProjection({
      visibleTurnItems: [makeUserRow("u1", 1, "Cached message")],
    });
    const services = makeTestServices({
      preparedByEnv: new Map([[envB, null]]),
      labelsByEnv: new Map([[envB, "MacBook Pro"]]),
      cachedSnapshot: { snapshotSequence: 1, projection, hasMoreHistory: true },
    });

    const result = await Effect.runPromise(
      resolveCrossEnvironmentThreadContextsEffect({
        targetEnvironmentId: envA,
        records: [makeThreadRecord()],
      }).pipe(
        Effect.provideService(EnvironmentRegistry.EnvironmentRegistry, services.registry),
        Effect.provideService(ThreadSnapshotLoader.ThreadSnapshotLoader, services.snapshotLoader),
        Effect.provideService(Persistence.EnvironmentCacheStore, services.cacheStore),
      ),
    );

    expect(result[0]).toMatchObject({
      kind: "thread",
      environmentLabel: "MacBook Pro",
      transcript: "User:\nCached message",
      transcriptTruncated: true,
    });
  });

  it("fails with CrossEnvironmentThreadContextError when missing or disconnected without cache", async () => {
    const missingServices = makeTestServices({
      preparedByEnv: new Map([[envB, { httpBaseUrl: "http://remote.test" } as PreparedConnection]]),
      labelsByEnv: new Map([[envB, "Linux Box"]]),
      loadResult: { _tag: "missing" },
    });

    const missingExit = await Effect.runPromiseExit(
      resolveCrossEnvironmentThreadContextsEffect({
        targetEnvironmentId: envA,
        records: [makeThreadRecord()],
      }).pipe(
        Effect.provideService(EnvironmentRegistry.EnvironmentRegistry, missingServices.registry),
        Effect.provideService(
          ThreadSnapshotLoader.ThreadSnapshotLoader,
          missingServices.snapshotLoader,
        ),
        Effect.provideService(Persistence.EnvironmentCacheStore, missingServices.cacheStore),
      ),
    );
    expect(Exit.isFailure(missingExit)).toBe(true);
    if (Exit.isFailure(missingExit)) {
      const error = missingExit.cause.reasons[0];
      expect(error?._tag).toBe("Fail");
      if (error?._tag === "Fail") {
        expect(error.error).toBeInstanceOf(CrossEnvironmentThreadContextError);
        expect((error.error as CrossEnvironmentThreadContextError).reason).toBe("missing");
      }
    }

    const disconnectedServices = makeTestServices({
      preparedByEnv: new Map([[envB, null]]),
      labelsByEnv: new Map([[envB, "MacBook Pro"]]),
      cachedSnapshot: null,
    });
    const disconnectedExit = await Effect.runPromiseExit(
      resolveCrossEnvironmentThreadContextsEffect({
        targetEnvironmentId: envA,
        records: [makeThreadRecord()],
      }).pipe(
        Effect.provideService(
          EnvironmentRegistry.EnvironmentRegistry,
          disconnectedServices.registry,
        ),
        Effect.provideService(
          ThreadSnapshotLoader.ThreadSnapshotLoader,
          disconnectedServices.snapshotLoader,
        ),
        Effect.provideService(Persistence.EnvironmentCacheStore, disconnectedServices.cacheStore),
      ),
    );
    expect(Exit.isFailure(disconnectedExit)).toBe(true);
    if (Exit.isFailure(disconnectedExit)) {
      const error = disconnectedExit.cause.reasons[0];
      expect(error?._tag).toBe("Fail");
      if (error?._tag === "Fail") {
        expect(error.error).toBeInstanceOf(CrossEnvironmentThreadContextError);
        expect((error.error as CrossEnvironmentThreadContextError).reason).toBe("disconnected");
        expect((error.error as CrossEnvironmentThreadContextError).message).toContain(
          "MacBook Pro is not connected",
        );
      }
    }
  });
});
