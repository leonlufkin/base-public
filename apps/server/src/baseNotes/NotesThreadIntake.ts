import {
  CommandId,
  DEFAULT_MODEL_BY_PROVIDER,
  MessageId,
  type ModelSelection,
  type NoteHandoffId,
  type NotesHandoffTarget,
  type ProjectId,
  type ServerProvider,
  ThreadId,
} from "@t3tools/contracts";
import { resolveProjectSettings } from "@t3tools/shared/projectSettings";
import * as Context from "effect/Context";
import * as Crypto from "effect/Crypto";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Hex from "effect/encoding/Hex";

import * as ServerConfig from "../config.ts";
import { resolveRuntimeMode } from "../mcp/OrchestratorMcpService.ts";
import {
  OrchestratorCommandRejectedError,
  OrchestratorDispatchError,
} from "../orchestration-v2/Orchestrator.ts";
import * as ThreadLaunchService from "../orchestration-v2/ThreadLaunchService.ts";
import * as ThreadManagementService from "../orchestration-v2/ThreadManagementService.ts";
import * as ThreadMessageIntake from "../orchestration-v2/ThreadMessageIntake.ts";
import { expandHomePathWith } from "../pathExpansion.ts";
import * as ProjectService from "../project/ProjectService.ts";
import * as ProviderRegistry from "../provider/ProviderRegistry.ts";
import * as ServerSettings from "../serverSettings.ts";
import type { NotesDeviceAgent, NotesDeviceHandoffCreate } from "./deviceHandoff.ts";

const MAXIMUM_SUBJECT_LENGTH = 512;

export class NotesThreadIntakeError extends Schema.TaggedError<NotesThreadIntakeError>()(
  "NotesThreadIntakeError",
  {
    reason: Schema.Literals([
      "directory_not_a_project",
      "project_not_found",
      "provider_unavailable",
      "model_unavailable",
      "thread_not_found",
      "thread_archived",
      /** The orchestrator refused the message and said why; `subject` is its public reason. */
      "refused",
      "failed",
    ]),
    /** The directory, agent or refusal the reason is about. Bounded, and safe to show the owner. */
    subject: Schema.optional(Schema.String),
    /** A thread this handoff created that exists despite the failure, for a retry to reuse. */
    threadId: Schema.optional(ThreadId),
    cause: Schema.optional(Schema.Defect()),
  },
) {
  /** What the handoff record tells the owner. */
  override get message(): string {
    switch (this.reason) {
      case "directory_not_a_project":
        return `No project on this environment is the folder ${this.subject ?? ""}. Add it as a project, then hand the note off again.`;
      case "project_not_found":
        return "That project no longer exists on this environment.";
      case "provider_unavailable":
        return `No enabled ${this.subject ?? "agent"} provider is set up on this environment.`;
      case "model_unavailable":
        return "No default model is set on this environment. Choose a model for the new thread.";
      case "thread_not_found":
        return "That thread no longer exists.";
      case "thread_archived":
        return "That thread is archived. Unarchive it, then hand the note off again.";
      case "refused":
        return this.subject ?? "The thread refused the note.";
      case "failed":
        return "The note could not be sent to the thread.";
    }
  }
}

/**
 * How a note reaches an agent thread. `NotesService` decides what a handoff
 * does and records it; this is the part that talks to orchestration, so a test
 * can stand in for threads without running an orchestrator.
 *
 * Each handoff has one message id. `delivered` asks whether that message is
 * already in a thread, which is what makes a retry after an uncertain failure
 * safe to repeat.
 */
export class NotesThreadIntake extends Context.Service<
  NotesThreadIntake,
  {
    /** A thread a note can be sent to, null when it does not exist or was deleted. */
    readonly thread: (
      threadId: ThreadId,
    ) => Effect.Effect<
      { readonly threadId: ThreadId; readonly title: string } | null,
      NotesThreadIntakeError
    >;
    readonly delivered: (input: {
      readonly handoffId: NoteHandoffId;
      readonly threadId: ThreadId;
    }) => Effect.Effect<boolean, NotesThreadIntakeError>;
    /** Sends the handoff's message to a thread that exists. */
    readonly send: (input: {
      readonly handoffId: NoteHandoffId;
      readonly threadId: ThreadId;
      readonly text: string;
    }) => Effect.Effect<void, NotesThreadIntakeError>;
    /**
     * Creates the handoff's thread with the message as its first. A failure
     * that left the thread behind names it in `threadId`.
     */
    readonly launch: (input: {
      readonly handoffId: NoteHandoffId;
      readonly projectId: ProjectId;
      readonly title: string;
      /** Absent uses the project's default model, then the environment's. */
      readonly modelSelection: ModelSelection | undefined;
      readonly text: string;
    }) => Effect.Effect<
      { readonly threadId: ThreadId; readonly title: string },
      NotesThreadIntakeError
    >;
    /**
     * The project and model a Swift client means by "start this agent in this
     * directory": the directory must be a project's workspace root.
     */
    readonly resolveDeviceTarget: (
      create: NotesDeviceHandoffCreate,
    ) => Effect.Effect<
      Extract<NotesHandoffTarget, { readonly type: "new-thread" }>,
      NotesThreadIntakeError
    >;
  }
>()("t3/baseNotes/NotesThreadIntake") {}

const DRIVER_BY_DEVICE_AGENT: Record<NotesDeviceAgent, string> = {
  omp: "omp",
  claude: "claudeAgent",
  codex: "codex",
};

const boundedSubject = (value: string) =>
  Array.from(value).slice(0, MAXIMUM_SUBJECT_LENGTH).join("");

/** The model a provider starts with when nobody chose one. */
function defaultModelOf(provider: ServerProvider): string {
  return (
    provider.models.find((model) => model.isDefault)?.slug ??
    DEFAULT_MODEL_BY_PROVIDER[provider.driver] ??
    provider.models[0]?.slug ??
    "default"
  );
}

const isProviderDisabled = Schema.is(
  ThreadManagementService.ThreadManagementProviderInstanceDisabledError,
);
const isDispatchRefusal = Schema.is(
  Schema.Union([OrchestratorDispatchError, OrchestratorCommandRejectedError]),
);

/** The orchestrator's own words for a refusal, when it gave any. Its string rejections are public. */
function publicRefusal(error: unknown): string | undefined {
  if (isProviderDisabled(error)) return error.message;
  return isDispatchRefusal(error) && typeof error.cause === "string" && error.cause.length > 0
    ? boundedSubject(error.cause)
    : undefined;
}

const make = Effect.gen(function* () {
  const threads = yield* ThreadManagementService.ThreadManagementService;
  const projects = yield* ProjectService.ProjectService;
  const providerRegistry = yield* ProviderRegistry.ProviderRegistry;
  const serverSettings = yield* ServerSettings.ServerSettingsService;
  const crypto = yield* Crypto.Crypto;
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const intakeContext = yield* Effect.context<
    | ThreadManagementService.ThreadManagementService
    | ThreadLaunchService.ThreadLaunchService
    | FileSystem.FileSystem
    | ServerConfig.ServerConfig
  >();

  const failed = (cause: unknown) => new NotesThreadIntakeError({ reason: "failed", cause });

  const refusedOrFailed = (cause: unknown) => {
    const subject = publicRefusal(cause);
    return subject === undefined
      ? failed(cause)
      : new NotesThreadIntakeError({ reason: "refused", subject, cause });
  };

  const messageIdOf = (handoffId: NoteHandoffId) =>
    MessageId.make(`base-notes-handoff:${handoffId}`);

  // A new id for every attempt: a command the orchestrator once rejected stays
  // rejected under its id, and `delivered` is what keeps a repeat from doubling.
  const newCommandId = (handoffId: NoteHandoffId) =>
    crypto.randomUUIDv4.pipe(
      Effect.map((attempt) => CommandId.make(`base-notes-handoff:${handoffId}:${attempt}`)),
      Effect.mapError(failed),
    );

  // Derived from the handoff, so an attempt that created the thread and died
  // before recording it finds the same thread again.
  const launchedThreadId = (handoffId: NoteHandoffId) =>
    crypto
      .digest("SHA-256", new TextEncoder().encode(`base-notes-handoff-thread:${handoffId}`))
      .pipe(
        Effect.map((digest) => {
          const hex = Hex.encode(digest);
          return ThreadId.make(
            `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20, 32)}`,
          );
        }),
        Effect.mapError(failed),
      );

  const liveShell = (threadId: ThreadId) =>
    threads.getThreadShell(threadId).pipe(
      Effect.mapError(failed),
      Effect.map((shell) => (shell === null || shell.deletedAt !== null ? null : shell)),
    );

  const thread: NotesThreadIntake["Service"]["thread"] = Effect.fn("NotesThreadIntake.thread")(
    function* (threadId) {
      const shell = yield* liveShell(threadId);
      return shell === null ? null : { threadId: shell.id, title: shell.title };
    },
  );

  const hasMessage = (threadId: ThreadId, messageId: MessageId) =>
    threads.getThreadRecords(threadId, ["messages"], { messageIds: [messageId] }).pipe(
      Effect.map((records) => records.messages.some((message) => message.id === messageId)),
      Effect.mapError(failed),
    );

  const delivered: NotesThreadIntake["Service"]["delivered"] = Effect.fn(
    "NotesThreadIntake.delivered",
  )(function* (input) {
    if ((yield* liveShell(input.threadId)) === null) {
      return yield* new NotesThreadIntakeError({ reason: "thread_not_found" });
    }
    return yield* hasMessage(input.threadId, messageIdOf(input.handoffId));
  });

  const send: NotesThreadIntake["Service"]["send"] = Effect.fn("NotesThreadIntake.send")(
    function* (input) {
      const shell = yield* liveShell(input.threadId);
      if (shell === null) return yield* new NotesThreadIntakeError({ reason: "thread_not_found" });
      const messageId = messageIdOf(input.handoffId);
      yield* ThreadMessageIntake.sendToThread({
        projectId: shell.projectId,
        threadId: shell.id,
        commandId: yield* newCommandId(input.handoffId),
        messageId,
        text: input.text,
        attachments: [],
        mode: "auto",
        createdBy: "user",
        creationSource: "server",
      }).pipe(
        Effect.provide(intakeContext),
        Effect.asVoid,
        Effect.catch((error) =>
          // The message may have been committed before the failure was noticed.
          hasMessage(shell.id, messageId).pipe(
            Effect.orElseSucceed(() => false),
            Effect.flatMap((landed) => {
              if (landed) return Effect.void;
              switch (error._tag) {
                case "ThreadManagementThreadNotFoundError":
                  return Effect.fail(
                    new NotesThreadIntakeError({ reason: "thread_not_found", cause: error }),
                  );
                case "ThreadManagementThreadArchivedError":
                  return Effect.fail(
                    new NotesThreadIntakeError({ reason: "thread_archived", cause: error }),
                  );
                default:
                  return Effect.fail(refusedOrFailed(error));
              }
            }),
          ),
        ),
      );
    },
  );

  const defaultModelSelection = Effect.fn("NotesThreadIntake.defaultModelSelection")(function* (
    providers: ReadonlyArray<ServerProvider>,
  ) {
    const provider = providers.find((candidate) => candidate.enabled && candidate.installed);
    if (provider === undefined) {
      return yield* new NotesThreadIntakeError({ reason: "model_unavailable" });
    }
    return {
      instanceId: provider.instanceId,
      model: defaultModelOf(provider),
    } satisfies ModelSelection;
  });

  const launch: NotesThreadIntake["Service"]["launch"] = Effect.fn("NotesThreadIntake.launch")(
    function* (input) {
      const threadId = yield* launchedThreadId(input.handoffId);
      const messageId = messageIdOf(input.handoffId);
      const existing = yield* threads.getThreadShell(threadId).pipe(Effect.mapError(failed));
      if (existing !== null) {
        if (existing.deletedAt !== null) {
          return yield* new NotesThreadIntakeError({ reason: "thread_not_found" });
        }
        // An earlier attempt created the thread and never got to record it.
        if (!(yield* hasMessage(threadId, messageId))) {
          yield* send({ handoffId: input.handoffId, threadId, text: input.text }).pipe(
            Effect.mapError(
              (error) =>
                new NotesThreadIntakeError({
                  reason: error.reason,
                  ...(error.subject === undefined ? {} : { subject: error.subject }),
                  threadId,
                  cause: error.cause,
                }),
            ),
          );
        }
        return { threadId, title: existing.title };
      }

      const project = yield* projects
        .getById(input.projectId)
        .pipe(Effect.mapError(failed), Effect.map(Option.getOrUndefined));
      if (project === undefined) {
        return yield* new NotesThreadIntakeError({ reason: "project_not_found" });
      }
      const settings = resolveProjectSettings(
        yield* serverSettings.getSettings.pipe(Effect.mapError(failed)),
        project.id,
        project,
      ).settings;
      const providers = yield* providerRegistry.getProviders;
      const modelSelection =
        input.modelSelection ??
        settings.defaultModelSelection ??
        project.defaultModelSelection ??
        (yield* defaultModelSelection(providers));
      const runtimeMode = yield* resolveRuntimeMode(settings.defaultRuntimeMode, undefined, {
        modelSelection,
        supportedRuntimeModes: providers.find(
          (provider) => provider.instanceId === modelSelection.instanceId,
        )?.supportedRuntimeModes,
      }).pipe(
        Effect.mapError(
          (cause) =>
            new NotesThreadIntakeError({
              reason: "refused",
              subject: boundedSubject(cause.message),
              cause,
            }),
        ),
      );

      return yield* ThreadMessageIntake.launchThread({
        commandId: yield* newCommandId(input.handoffId),
        threadId,
        projectId: project.id,
        title: input.title,
        modelSelection,
        runtimeMode,
        interactionMode: "default",
        workspaceStrategy: { type: "root" },
        initialMessage: { messageId, text: input.text, attachments: [] },
        createdBy: "user",
        creationSource: "server",
      }).pipe(
        Effect.provide(intakeContext),
        Effect.map((launched) => ({
          threadId: launched.threadId,
          title: launched.projection.thread.title,
        })),
        Effect.catch((error) =>
          Effect.gen(function* () {
            // The launch creates the thread, then sends: either may have been
            // committed before the failure, and the handoff must know which.
            const shell = yield* liveShell(threadId).pipe(Effect.orElseSucceed(() => null));
            if (shell === null) {
              return yield* refusedOrFailed("cause" in error ? error.cause : error);
            }
            if (yield* hasMessage(threadId, messageId).pipe(Effect.orElseSucceed(() => false))) {
              return { threadId, title: shell.title };
            }
            const refusal = refusedOrFailed("cause" in error ? error.cause : error);
            return yield* new NotesThreadIntakeError({
              reason: refusal.reason,
              ...(refusal.subject === undefined ? {} : { subject: refusal.subject }),
              threadId,
              cause: error,
            });
          }),
        ),
      );
    },
  );

  const projectAtDirectory = Effect.fn("NotesThreadIntake.projectAtDirectory")(function* (
    directory: string,
  ) {
    const byRoot = yield* projects
      .getByWorkspaceRoot(directory)
      .pipe(Effect.orElseSucceed(() => Option.none()));
    if (Option.isSome(byRoot)) return byRoot.value;
    // The folder may be reached through a link, or the project recorded
    // through one: compare what both resolve to.
    const canonical = yield* fileSystem
      .realPath(directory)
      .pipe(Effect.orElseSucceed(() => undefined));
    if (canonical === undefined) return undefined;
    const snapshot = yield* projects.snapshot.pipe(Effect.mapError(failed));
    for (const project of snapshot.projects) {
      if (project.deletedAt !== null) continue;
      const root = yield* fileSystem
        .realPath(project.workspaceRoot)
        .pipe(Effect.orElseSucceed(() => undefined));
      if (root === canonical) return project;
    }
    return undefined;
  });

  const resolveDeviceTarget: NotesThreadIntake["Service"]["resolveDeviceTarget"] = Effect.fn(
    "NotesThreadIntake.resolveDeviceTarget",
  )(function* (create) {
    const directory = path.resolve(expandHomePathWith(create.dir.trim(), path));
    const project = yield* projectAtDirectory(directory);
    if (project === undefined) {
      return yield* new NotesThreadIntakeError({
        reason: "directory_not_a_project",
        subject: boundedSubject(directory),
      });
    }
    const driver = DRIVER_BY_DEVICE_AGENT[create.agent];
    const candidates = (yield* providerRegistry.getProviders).filter(
      (provider) => provider.driver === driver && provider.enabled,
    );
    // The instance named after its driver is the one the owner set up first.
    const provider =
      candidates.find((candidate) => candidate.instanceId === driver) ?? candidates[0];
    if (provider === undefined) {
      return yield* new NotesThreadIntakeError({
        reason: "provider_unavailable",
        subject: create.agent,
      });
    }
    const requested = create.model.trim();
    const model =
      requested.length === 0
        ? defaultModelOf(provider)
        : (provider.models.find(
            (candidate) =>
              candidate.slug === requested || candidate.aliases?.includes(requested) === true,
          )?.slug ?? requested);
    return {
      type: "new-thread" as const,
      projectId: project.id,
      title: create.name.trim(),
      modelSelection: { instanceId: provider.instanceId, model },
    };
  });

  return NotesThreadIntake.of({ thread, delivered, send, launch, resolveDeviceTarget });
});

export const layer = Layer.effect(NotesThreadIntake, make);
