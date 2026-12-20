import {
  COMPOSER_CONTEXT_THREAD_TRANSCRIPT_MAX_CHARS,
  type ComposerContextRecord,
  EnvironmentId,
  type OrchestrationMessageContext,
  type OrchestrationV2ProjectedTurnItem,
  type OrchestrationV2ThreadProjection,
  type ThreadContextRecord,
  ThreadId,
} from "@t3tools/contracts";
import {
  replaceComposerContextReferences,
  sanitizeComposerContextLabel,
  stripAttachmentOnlyBootstrapPrompt,
} from "@t3tools/shared/composerContextReferences";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as SubscriptionRef from "effect/SubscriptionRef";
import { HttpClient } from "effect/http";
import type { Atom } from "effect/reactivity";

import * as RemoteEnvironmentAuthorization from "./authorization/service.ts";
import * as EnvironmentRegistry from "./connection/registry.ts";
import * as EnvironmentSupervisor from "./connection/supervisor.ts";
import * as Persistence from "./platform/persistence.ts";
import * as ManagedRelay from "./relay/managedRelay.ts";
import { createRuntimeCommand } from "./state/runtime.ts";
import { fetchEnvironmentThreadHistoryPage } from "./state/threadHistoryHttp.ts";
import * as ThreadSnapshotLoader from "./state/threadSnapshotHttp.ts";

const MAX_OLDER_HISTORY_PAGES = 2;
const ENVIRONMENT_LABEL_MAX_CHARS = 2_048;
const TRUNCATION_ELLIPSIS = "\n… truncated …";

export class CrossEnvironmentThreadContextError extends Schema.TaggedError<CrossEnvironmentThreadContextError>()(
  "CrossEnvironmentThreadContextError",
  {
    reason: Schema.Literals(["missing", "unavailable", "disconnected"]),
    environmentId: EnvironmentId,
    threadId: ThreadId,
    message: Schema.String,
  },
) {}

export interface FormattedThreadTranscript {
  readonly title: string;
  readonly transcript: string;
  readonly truncated: boolean;
}

function isThreadContextRecord(record: ComposerContextRecord): record is ThreadContextRecord {
  return record.kind === "thread" && "threadId" in record && "environmentId" in record;
}

export function isUnresolvedCrossEnvironmentThreadContext(
  targetEnvironmentId: EnvironmentId,
  record: ComposerContextRecord,
): record is ThreadContextRecord {
  return (
    isThreadContextRecord(record) &&
    record.environmentId !== targetEnvironmentId &&
    record.transcript === undefined
  );
}

export function hasUnresolvedCrossEnvironmentThreadContexts(
  targetEnvironmentId: EnvironmentId,
  records: ReadonlyArray<ComposerContextRecord> | undefined,
): boolean {
  if (!records || records.length === 0) return false;
  return records.some((record) =>
    isUnresolvedCrossEnvironmentThreadContext(targetEnvironmentId, record),
  );
}

function formatUserMessageText(
  text: string,
  attachments?: ReadonlyArray<{ readonly name: string }>,
): string {
  const stripped = stripAttachmentOnlyBootstrapPrompt(text);
  const readable = replaceComposerContextReferences(
    stripped,
    (occurrence) => `[${occurrence.label}]`,
  ).trim();
  const attachmentNames = (attachments ?? [])
    .map((attachment) => attachment.name.trim())
    .filter((name) => name.length > 0);
  if (attachmentNames.length === 0) return readable;
  const attachmentNote = `[Attachments: ${attachmentNames.join(", ")}]`;
  return readable.length > 0 ? `${readable}\n${attachmentNote}` : attachmentNote;
}

interface ConversationEntry {
  readonly role: "User" | "Assistant" | "Plan";
  readonly text: string;
}

function extractConversationEntries(input: {
  readonly projection: Pick<OrchestrationV2ThreadProjection, "messages" | "visibleTurnItems">;
  readonly extraOlderItems?: ReadonlyArray<OrchestrationV2ProjectedTurnItem>;
}): ConversationEntry[] {
  const combinedItems: OrchestrationV2ProjectedTurnItem[] = [];
  const seenKeys = new Set<string>();
  const appendItem = (row: OrchestrationV2ProjectedTurnItem) => {
    const key = `${row.sourceThreadId}:${row.sourceItemId}`;
    if (seenKeys.has(key)) return;
    seenKeys.add(key);
    combinedItems.push(row);
  };
  for (const row of input.extraOlderItems ?? []) appendItem(row);
  for (const row of input.projection.visibleTurnItems) appendItem(row);

  const entries: ConversationEntry[] = [];
  for (const row of combinedItems) {
    const item = row.item;
    switch (item.type) {
      case "user_message": {
        const text = formatUserMessageText(item.text, item.attachments);
        if (text.length > 0) entries.push({ role: "User", text });
        break;
      }
      case "assistant_message": {
        const text = item.text.trim();
        if (text.length > 0) entries.push({ role: "Assistant", text });
        break;
      }
      case "proposed_plan": {
        const text = item.markdown.trim();
        if (text.length > 0) entries.push({ role: "Plan", text });
        break;
      }
      default:
        break;
    }
  }
  if (entries.length > 0) return entries;

  for (const message of input.projection.messages) {
    if (message.role === "user") {
      const text = formatUserMessageText(message.text, message.attachments);
      if (text.length > 0) entries.push({ role: "User", text });
    } else if (message.role === "assistant") {
      const text = message.text.trim();
      if (text.length > 0) entries.push({ role: "Assistant", text });
    }
  }
  return entries;
}

function clampSingleBlock(block: string, maxChars: number): string {
  if (block.length <= maxChars) return block;
  if (maxChars <= TRUNCATION_ELLIPSIS.length) return block.slice(0, maxChars);
  return `${block.slice(0, maxChars - TRUNCATION_ELLIPSIS.length)}${TRUNCATION_ELLIPSIS}`;
}

/**
 * Formats a thread projection into a bounded conversation transcript suitable for
 * cross-device context injection. Preserves the most recent messages when the full
 * thread exceeds `maxChars`.
 */
export function formatThreadProjectionTranscript(input: {
  readonly projection: Pick<
    OrchestrationV2ThreadProjection,
    "thread" | "messages" | "visibleTurnItems"
  >;
  readonly extraOlderItems?: ReadonlyArray<OrchestrationV2ProjectedTurnItem>;
  readonly hasMoreHistory?: boolean;
  readonly maxChars?: number;
}): FormattedThreadTranscript {
  const maxChars = Math.max(0, input.maxChars ?? COMPOSER_CONTEXT_THREAD_TRANSCRIPT_MAX_CHARS);
  const title = sanitizeComposerContextLabel(input.projection.thread.title, "thread");
  const entries = extractConversationEntries(input);
  if (entries.length === 0 || maxChars === 0) {
    return {
      title,
      transcript: "",
      truncated: Boolean(input.hasMoreHistory) || (entries.length > 0 && maxChars === 0),
    };
  }

  const blocks = entries.map((entry) => `${entry.role}:\n${entry.text}`);
  const selectedReversed: string[] = [];
  let usedChars = 0;
  let didTruncate = false;

  for (let index = blocks.length - 1; index >= 0; index -= 1) {
    const block = blocks[index]!;
    const separatorChars = selectedReversed.length > 0 ? 2 : 0;
    if (usedChars + separatorChars + block.length <= maxChars) {
      selectedReversed.push(block);
      usedChars += separatorChars + block.length;
      continue;
    }
    if (selectedReversed.length === 0) {
      selectedReversed.push(clampSingleBlock(block, maxChars));
      usedChars = selectedReversed[0]!.length;
    }
    didTruncate = true;
    break;
  }

  const transcript = selectedReversed.reverse().join("\n\n");
  return {
    title,
    transcript,
    truncated: Boolean(input.hasMoreHistory) || didTruncate,
  };
}

function clampEnvironmentLabel(label: string | undefined): string | undefined {
  const trimmed = label?.trim();
  if (!trimmed) return undefined;
  return trimmed.slice(0, ENVIRONMENT_LABEL_MAX_CHARS);
}

const resolveSingleCrossEnvironmentThread = Effect.fn(
  "clientRuntime.resolveSingleCrossEnvironmentThread",
)(function* (record: ThreadContextRecord) {
  const registry = yield* EnvironmentRegistry.EnvironmentRegistry;
  const snapshotLoader = yield* ThreadSnapshotLoader.ThreadSnapshotLoader;
  const cacheOption = yield* Effect.serviceOption(Persistence.EnvironmentCacheStore);
  const httpClientOption = yield* Effect.serviceOption(HttpClient.HttpClient);
  const signer = yield* Effect.serviceOption(ManagedRelay.ManagedRelayDpopSigner);
  const remoteAuthorization = yield* Effect.serviceOption(
    RemoteEnvironmentAuthorization.RemoteEnvironmentAuthorization,
  );

  const entries = yield* SubscriptionRef.get(registry.entries);
  const catalogLabel = entries.get(record.environmentId)?.target.label;
  const environmentLabel = clampEnvironmentLabel(catalogLabel ?? record.environmentLabel);
  const displayDevice = environmentLabel ?? "the other device";

  const loadCachedFallback = Effect.gen(function* () {
    if (Option.isNone(cacheOption)) return null;
    const cached = yield* cacheOption.value
      .loadThread(record.environmentId, record.threadId)
      .pipe(Effect.orElseSucceed(Option.none));
    return Option.getOrNull(cached);
  });

  const enrichFromSnapshot = (input: {
    readonly projection: OrchestrationV2ThreadProjection;
    readonly extraOlderItems?: ReadonlyArray<OrchestrationV2ProjectedTurnItem>;
    readonly hasMoreHistory?: boolean;
  }): ThreadContextRecord => {
    const formatted = formatThreadProjectionTranscript(input);
    const liveTitle = formatted.title || record.title;
    return {
      ...record,
      title: liveTitle,
      ...(environmentLabel !== undefined ? { environmentLabel } : {}),
      transcript: formatted.transcript,
      ...(formatted.truncated ? { transcriptTruncated: true } : {}),
    };
  };

  const preparedOption = yield* registry
    .run(
      record.environmentId,
      Effect.gen(function* () {
        const supervisor = yield* EnvironmentSupervisor.EnvironmentSupervisor;
        return yield* SubscriptionRef.get(supervisor.prepared);
      }),
    )
    .pipe(Effect.catchTag("EnvironmentNotRegisteredError", () => Effect.succeedNone));

  if (Option.isNone(preparedOption)) {
    const cached = yield* loadCachedFallback;
    if (cached !== null) {
      return enrichFromSnapshot({
        projection: cached.projection,
        hasMoreHistory: cached.hasMoreHistory === true,
      });
    }
    return yield* new CrossEnvironmentThreadContextError({
      reason: "disconnected",
      environmentId: record.environmentId,
      threadId: record.threadId,
      message: `${displayDevice} is not connected, so referenced thread "${record.title}" couldn't be loaded.`,
    });
  }

  const prepared = preparedOption.value;
  const loadResult = yield* snapshotLoader.load(prepared, record.threadId);
  if (loadResult._tag === "missing") {
    return yield* new CrossEnvironmentThreadContextError({
      reason: "missing",
      environmentId: record.environmentId,
      threadId: record.threadId,
      message: `Referenced thread "${record.title}" was not found on ${displayDevice}. Remove the chip and try again.`,
    });
  }

  if (loadResult._tag === "unavailable") {
    const cached = yield* loadCachedFallback;
    if (cached !== null) {
      return enrichFromSnapshot({
        projection: cached.projection,
        hasMoreHistory: cached.hasMoreHistory === true,
      });
    }
    return yield* new CrossEnvironmentThreadContextError({
      reason: "unavailable",
      environmentId: record.environmentId,
      threadId: record.threadId,
      message: `Couldn't reach ${displayDevice} to load referenced thread "${record.title}". Make sure that device is connected and try again.`,
    });
  }

  // Pull up to a couple of older history pages when the bounded snapshot has more
  // history and the conversation still fits comfortably within the transcript budget.
  const olderChunks: Array<ReadonlyArray<OrchestrationV2ProjectedTurnItem>> = [];
  let cursor = loadResult.history?.historyCursor ?? null;
  let hasMoreHistory = loadResult.history?.hasMoreHistory === true;
  if (hasMoreHistory && cursor !== null && Option.isSome(httpClientOption)) {
    for (let pageIndex = 0; pageIndex < MAX_OLDER_HISTORY_PAGES; pageIndex += 1) {
      const currentTranscript = formatThreadProjectionTranscript({
        projection: loadResult.snapshot.projection,
        extraOlderItems: olderChunks.flat(),
        hasMoreHistory: false,
      });
      if (
        currentTranscript.truncated ||
        currentTranscript.transcript.length >= COMPOSER_CONTEXT_THREAD_TRANSCRIPT_MAX_CHARS
      ) {
        break;
      }
      const page: {
        readonly items: ReadonlyArray<OrchestrationV2ProjectedTurnItem>;
        readonly hasMoreHistory: boolean;
        readonly nextCursor: string | null;
      } | null = yield* fetchEnvironmentThreadHistoryPage({
        prepared,
        threadId: record.threadId,
        cursor,
        signer,
        remoteAuthorization,
      }).pipe(
        Effect.provideService(HttpClient.HttpClient, httpClientOption.value),
        Effect.orElseSucceed(() => null),
      );
      if (page === null) {
        break;
      }
      olderChunks.unshift(page.items);
      hasMoreHistory = page.hasMoreHistory;
      cursor = page.nextCursor;
      if (!hasMoreHistory || cursor === null) break;
    }
  }

  return enrichFromSnapshot({
    projection: loadResult.snapshot.projection,
    extraOlderItems: olderChunks.flat(),
    hasMoreHistory,
  });
});

export interface ResolveCrossEnvironmentThreadContextsInput {
  readonly targetEnvironmentId: EnvironmentId;
  readonly records: ReadonlyArray<ComposerContextRecord>;
}

/**
 * Resolves any cross-environment `ThreadContextRecord`s in `records` by fetching their
 * conversation transcripts from their owning environments. Same-environment records and
 * non-thread records pass through untouched.
 */
export const resolveCrossEnvironmentThreadContextsEffect = Effect.fn(
  "clientRuntime.resolveCrossEnvironmentThreadContexts",
)(function* (input: ResolveCrossEnvironmentThreadContextsInput) {
  const unresolvedByKey = new Map<string, ThreadContextRecord>();
  for (const record of input.records) {
    if (!isUnresolvedCrossEnvironmentThreadContext(input.targetEnvironmentId, record)) continue;
    const key = `${record.environmentId}:${record.threadId}`;
    if (!unresolvedByKey.has(key)) unresolvedByKey.set(key, record);
  }
  if (unresolvedByKey.size === 0) return input.records;

  const resolvedEntries = yield* Effect.forEach(
    [...unresolvedByKey.entries()],
    ([key, record]) =>
      resolveSingleCrossEnvironmentThread(record).pipe(
        Effect.map((resolved) => [key, resolved] as const),
      ),
    { concurrency: 4 },
  );
  const resolvedByKey = new Map(resolvedEntries);

  return input.records.map((record) => {
    if (!isUnresolvedCrossEnvironmentThreadContext(input.targetEnvironmentId, record)) {
      return record;
    }
    const resolved = resolvedByKey.get(`${record.environmentId}:${record.threadId}`);
    if (!resolved) return record;
    return {
      ...resolved,
      contextId: record.contextId,
      label: record.label,
    };
  });
});

export function createCrossEnvironmentThreadContextResolver<R, ER>(
  runtime: Atom.AtomRuntime<
    EnvironmentRegistry.EnvironmentRegistry | ThreadSnapshotLoader.ThreadSnapshotLoader | R,
    ER
  >,
) {
  return createRuntimeCommand(runtime, {
    label: "composer.resolveCrossEnvironmentThreadContexts",
    concurrency: { mode: "parallel" },
    execute: (input: ResolveCrossEnvironmentThreadContextsInput) =>
      resolveCrossEnvironmentThreadContextsEffect(input),
  });
}

export function withResolvedCrossEnvironmentContext(
  context: OrchestrationMessageContext | undefined,
  records: ReadonlyArray<ComposerContextRecord>,
): OrchestrationMessageContext | undefined {
  if (context === undefined) return undefined;
  return { ...context, records };
}
