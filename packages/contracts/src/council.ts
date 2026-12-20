import * as Schema from "effect/Schema";

import {
  IsoDateTime,
  MessageId,
  NonNegativeInt,
  PositiveInt,
  ProjectId,
  ThreadId,
  TrimmedNonEmptyString,
} from "./baseSchemas.ts";
import { ChatAttachment } from "./chatAttachment.ts";
import { OrchestrationMessageContext } from "./composerContext.ts";
import { ModelSelection } from "./modelSelection.ts";
import { OrchestrationV2ThreadLaunchWorkspaceStrategy } from "./orchestrationV2.ts";
import { ProviderDriverKind, ProviderInstanceId } from "./providerInstance.ts";
import { ProviderInteractionMode, RuntimeMode } from "./providerPolicy.ts";

/**
 * Council: launches parallel independent agent threads (default: Neon (High) on
 * Antigravity, Astra (High) on OMP via openai-codex with native Codex fallback,
 * Opus (High) on OMP via anthropic with native Claude fallback; optionally also
 * Neon (XHigh), Astra (XHigh), Fable (High)) alongside a parent chat. By default
 * runs with no timer (1 independent pass per member -> peer sync when all finish
 * -> consolidate back into the parent chat), with an optional user-set timer and
 * periodic sync interval.
 */

export const COUNCIL_LIMITS = {
  minDurationMinutes: 5,
  maxDurationMinutes: 24 * 60,
  minSyncIntervalMinutes: 1,
  maxSyncIntervalMinutes: 12 * 60,
  maxSeats: 8,
  maxAdditionalInstructionsChars: 16_000,
  maxTitleChars: 200,
} as const;

export const DEFAULT_COUNCIL_DURATION_MINUTES: number | null = null;
export const DEFAULT_COUNCIL_TIMED_DURATION_MINUTES = 60;
export const DEFAULT_COUNCIL_SYNC_INTERVAL_MINUTES = 30;

export const CouncilId = TrimmedNonEmptyString.pipe(Schema.brand("CouncilId"));
export type CouncilId = typeof CouncilId.Type;

export const CouncilStatus = Schema.Literals([
  "running",
  "syncing",
  "finalizing",
  "consolidating",
  "completed",
  "stopped",
  "failed",
]);
export type CouncilStatus = typeof CouncilStatus.Type;

export const CouncilMemberStatus = Schema.Literals(["pending", "active", "completed", "failed"]);
export type CouncilMemberStatus = typeof CouncilMemberStatus.Type;

export const CouncilSeatTarget = Schema.Struct({
  providerInstanceId: Schema.optionalKey(ProviderInstanceId),
  driver: ProviderDriverKind,
  modelProviderPrefix: Schema.optionalKey(TrimmedNonEmptyString),
});
export type CouncilSeatTarget = typeof CouncilSeatTarget.Type;

export const CouncilSeatConfig = Schema.Struct({
  seatId: TrimmedNonEmptyString,
  label: TrimmedNonEmptyString,
  providerInstanceId: Schema.optionalKey(ProviderInstanceId),
  preferredDriver: Schema.optionalKey(ProviderDriverKind),
  /**
   * Optional upstream provider prefix required on multi-provider drivers like
   * OMP (e.g. `"openai-codex"` or `"anthropic"`). When set, only models whose
   * slug starts with `<modelProviderPrefix>/` may be matched.
   */
  modelProviderPrefix: Schema.optionalKey(TrimmedNonEmptyString),
  /**
   * Ordered fallback provider targets tried when the preferred driver/prefix is
   * unavailable at pre-flight or fails at turn start (e.g. OMP -> native
   * `claudeAgent` / `codex`).
   */
  fallbackTargets: Schema.optionalKey(Schema.Array(CouncilSeatTarget)),
  modelFamily: TrimmedNonEmptyString,
  effort: Schema.optionalKey(TrimmedNonEmptyString),
  modelSelection: Schema.optionalKey(ModelSelection),
  additionalInstructions: Schema.optionalKey(
    Schema.NullOr(
      Schema.String.check(Schema.isMaxLength(COUNCIL_LIMITS.maxAdditionalInstructionsChars)),
    ),
  ),
});
export type CouncilSeatConfig = typeof CouncilSeatConfig.Type;

/**
 * Full permitted roster of built-in Council seats:
 * - Gemini via Antigravity (Neon (High), Neon (XHigh))
 * - Codex via OMP `openai-codex/` preferred, falling back to native `codex` (Astra (High), Astra (XHigh))
 * - Claude via OMP `anthropic/` preferred, falling back to native `claudeAgent` (Opus (High), Fable (High))
 * Users may toggle any subset (1..6).
 */
export const COUNCIL_SEAT_PRESETS: ReadonlyArray<CouncilSeatConfig> = [
  {
    seatId: "neon-high",
    label: "Neon (High)",
    preferredDriver: ProviderDriverKind.make("antigravity"),
    modelFamily: "neon",
    effort: "high",
  },
  {
    seatId: "neon-xhigh",
    label: "Neon (XHigh)",
    preferredDriver: ProviderDriverKind.make("antigravity"),
    modelFamily: "neon",
    effort: "xhigh",
  },
  {
    seatId: "astra-high",
    label: "Astra (High)",
    preferredDriver: ProviderDriverKind.make("omp"),
    modelProviderPrefix: "openai-codex",
    fallbackTargets: [{ driver: ProviderDriverKind.make("codex") }],
    modelFamily: "astra",
    effort: "high",
  },
  {
    seatId: "astra-xhigh",
    label: "Astra (XHigh)",
    preferredDriver: ProviderDriverKind.make("omp"),
    modelProviderPrefix: "openai-codex",
    fallbackTargets: [{ driver: ProviderDriverKind.make("codex") }],
    modelFamily: "astra",
    effort: "xhigh",
  },
  {
    seatId: "opus-high",
    label: "Opus (High)",
    preferredDriver: ProviderDriverKind.make("omp"),
    modelProviderPrefix: "anthropic",
    fallbackTargets: [{ driver: ProviderDriverKind.make("claudeAgent") }],
    modelFamily: "opus",
    effort: "high",
  },
  {
    seatId: "fable-high",
    label: "Fable (High)",
    preferredDriver: ProviderDriverKind.make("omp"),
    modelProviderPrefix: "anthropic",
    fallbackTargets: [{ driver: ProviderDriverKind.make("claudeAgent") }],
    modelFamily: "fable",
    effort: "high",
  },
];

export const DEFAULT_COUNCIL_SEAT_IDS = ["neon-high", "astra-high", "opus-high"] as const;

const DEFAULT_COUNCIL_SEAT_ID_SET = new Set<string>(DEFAULT_COUNCIL_SEAT_IDS);

/**
 * Default Council seats: Neon (High) (Antigravity), Astra (High) (OMP openai-codex
 * with native Codex fallback), and Opus (High) (OMP anthropic with native Claude
 * fallback).
 */
export const DEFAULT_COUNCIL_SEATS: ReadonlyArray<CouncilSeatConfig> = COUNCIL_SEAT_PRESETS.filter(
  (seat) => DEFAULT_COUNCIL_SEAT_ID_SET.has(seat.seatId),
);

export const CouncilMember = Schema.Struct({
  seatId: TrimmedNonEmptyString,
  label: TrimmedNonEmptyString,
  threadId: ThreadId,
  modelSelection: ModelSelection,
  /**
   * Remaining fallback model selections to try in order if the active provider
   * fails on turn start (e.g. OMP -> native `claudeAgent` / `codex`).
   */
  fallbackModelSelections: Schema.optionalKey(Schema.Array(ModelSelection)),
  status: CouncilMemberStatus,
  error: Schema.NullOr(Schema.String),
});
export type CouncilMember = typeof CouncilMember.Type;

export const CouncilSession = Schema.Struct({
  id: CouncilId,
  title: TrimmedNonEmptyString,
  projectId: ProjectId,
  /**
   * Optional parent thread that spawned this council. Council member threads
   * run in parallel alongside this parent (non-exclusively) and consolidate
   * their final findings back into it. Null for legacy standalone councils.
   */
  parentThreadId: Schema.NullOr(ThreadId),
  prompt: Schema.String,
  additionalInstructions: Schema.NullOr(Schema.String),
  members: Schema.Array(CouncilMember),
  /** Null when running in no-timer (single-pass) mode. */
  durationMinutes: Schema.NullOr(PositiveInt),
  /** Null when running in no-timer (single-pass) mode. */
  syncIntervalMinutes: Schema.NullOr(PositiveInt),
  status: CouncilStatus,
  startedAt: IsoDateTime,
  /** Null when running in no-timer (single-pass) mode. */
  endsAt: Schema.NullOr(IsoDateTime),
  nextSyncAt: Schema.NullOr(IsoDateTime),
  lastSyncAt: Schema.NullOr(IsoDateTime),
  syncCount: NonNegativeInt,
  finalSyncTriggeredAt: Schema.NullOr(IsoDateTime),
  consolidationTriggeredAt: Schema.NullOr(IsoDateTime),
  consolidationMessageId: Schema.NullOr(MessageId),
  consolidationError: Schema.NullOr(Schema.String),
  completedAt: Schema.NullOr(IsoDateTime),
  createdAt: IsoDateTime,
  updatedAt: IsoDateTime,
  /** Non-null when the council has been settled; settled councils are not reused. */
  settledAt: Schema.NullOr(IsoDateTime),
  /** True when this council was settled via parent-thread settlement cascade. */
  settledByParent: Schema.optionalKey(Schema.Boolean),
  /**
   * Parent `settledAt` timestamp at the moment the user explicitly unsettled
   * (or reopened via broadcast) this council while its parent stayed settled.
   * Lifecycle reconciliation respects this detachment until the parent settles anew.
   */
  detachedFromParentSettledAt: Schema.optionalKey(IsoDateTime),
  archivedAt: Schema.NullOr(IsoDateTime),
  /** True when this council was archived via parent-thread archival cascade. */
  archivedByParent: Schema.optionalKey(Schema.Boolean),
  /**
   * Parent `archivedAt` timestamp at the moment the user explicitly unarchived
   * this council while its parent stayed archived.
   */
  detachedFromParentArchivedAt: Schema.optionalKey(IsoDateTime),
});
export type CouncilSession = typeof CouncilSession.Type;

export class CouncilError extends Schema.TaggedError<CouncilError>()("CouncilError", {
  code: Schema.Literals([
    "not_found",
    "invalid",
    "provider_unavailable",
    "launch_failed",
    "dispatch_failed",
    "conflict",
  ]),
  message: Schema.String,
}) {}

export const CouncilListInput = Schema.Struct({});
export type CouncilListInput = typeof CouncilListInput.Type;

export const CouncilListResult = Schema.Struct({
  councils: Schema.Array(CouncilSession),
});
export type CouncilListResult = typeof CouncilListResult.Type;

export const CouncilGetInput = Schema.Struct({
  councilId: CouncilId,
});
export type CouncilGetInput = typeof CouncilGetInput.Type;

export const CouncilGetResult = Schema.Struct({
  council: Schema.NullOr(CouncilSession),
});
export type CouncilGetResult = typeof CouncilGetResult.Type;

export const CouncilStartInput = Schema.Struct({
  projectId: ProjectId,
  /**
   * Parent thread to attach this council to and consolidate results back into.
   * When omitted or pointing at a not-yet-created draft thread ID, the server
   * materializes an idle parent thread using `parentModelSelection` (or the
   * first resolved member's model). When an unsettled, unarchived council
   * already exists on this parent thread, it is reused for the new prompt
   * unless `createNew` is true.
   */
  parentThreadId: Schema.optionalKey(ThreadId),
  /**
   * When true, always launch a brand-new council instead of continuing an
   * existing unsettled council on `parentThreadId`. Any older unsettled
   * councils on `parentThreadId` that are not actively working are settled
   * automatically; councils that are still actively working stay unsettled so
   * concurrent councils form a parallel group.
   */
  createNew: Schema.optionalKey(Schema.Boolean),
  parentModelSelection: Schema.optionalKey(ModelSelection),
  title: Schema.optionalKey(
    TrimmedNonEmptyString.check(Schema.isMaxLength(COUNCIL_LIMITS.maxTitleChars)),
  ),
  prompt: Schema.String,
  additionalInstructions: Schema.optionalKey(
    Schema.NullOr(
      Schema.String.check(Schema.isMaxLength(COUNCIL_LIMITS.maxAdditionalInstructionsChars)),
    ),
  ),
  attachments: Schema.optionalKey(Schema.Array(ChatAttachment)),
  context: Schema.optionalKey(OrchestrationMessageContext),
  runtimeMode: RuntimeMode,
  interactionMode: ProviderInteractionMode,
  workspaceStrategy: OrchestrationV2ThreadLaunchWorkspaceStrategy,
  /**
   * Optional timer duration in minutes. Omit or pass `null` for no-timer
   * single-pass mode (the default): each member runs 1 independent pass,
   * syncs once when all finish, and consolidates back into the parent chat.
   */
  durationMinutes: Schema.optionalKey(
    Schema.NullOr(
      Schema.Int.check(
        Schema.isGreaterThanOrEqualTo(COUNCIL_LIMITS.minDurationMinutes),
        Schema.isLessThanOrEqualTo(COUNCIL_LIMITS.maxDurationMinutes),
      ),
    ),
  ),
  syncIntervalMinutes: Schema.optionalKey(
    Schema.NullOr(
      Schema.Int.check(
        Schema.isGreaterThanOrEqualTo(COUNCIL_LIMITS.minSyncIntervalMinutes),
        Schema.isLessThanOrEqualTo(COUNCIL_LIMITS.maxSyncIntervalMinutes),
      ),
    ),
  ),
  seats: Schema.optionalKey(
    Schema.Array(CouncilSeatConfig).check(
      Schema.isMinLength(1),
      Schema.isMaxLength(COUNCIL_LIMITS.maxSeats),
    ),
  ),
});
export type CouncilStartInput = typeof CouncilStartInput.Type;

export const CouncilStartResult = Schema.Struct({
  council: CouncilSession,
});
export type CouncilStartResult = typeof CouncilStartResult.Type;

export const CouncilSyncNowInput = Schema.Struct({
  councilId: CouncilId,
});
export type CouncilSyncNowInput = typeof CouncilSyncNowInput.Type;

export const CouncilSyncNowResult = Schema.Struct({
  council: CouncilSession,
});
export type CouncilSyncNowResult = typeof CouncilSyncNowResult.Type;

export const CouncilFinalizeInput = Schema.Struct({
  councilId: CouncilId,
});
export type CouncilFinalizeInput = typeof CouncilFinalizeInput.Type;

export const CouncilFinalizeResult = Schema.Struct({
  council: CouncilSession,
});
export type CouncilFinalizeResult = typeof CouncilFinalizeResult.Type;

export const CouncilConsolidateInput = Schema.Struct({
  councilId: CouncilId,
});
export type CouncilConsolidateInput = typeof CouncilConsolidateInput.Type;

export const CouncilConsolidateResult = Schema.Struct({
  council: CouncilSession,
});
export type CouncilConsolidateResult = typeof CouncilConsolidateResult.Type;

export const CouncilStopInput = Schema.Struct({
  councilId: CouncilId,
});
export type CouncilStopInput = typeof CouncilStopInput.Type;

export const CouncilStopResult = Schema.Struct({
  council: CouncilSession,
});
export type CouncilStopResult = typeof CouncilStopResult.Type;

export const CouncilUpdateTimerInput = Schema.Struct({
  councilId: CouncilId,
  durationMinutes: Schema.optionalKey(
    Schema.NullOr(
      Schema.Int.check(
        Schema.isGreaterThanOrEqualTo(COUNCIL_LIMITS.minDurationMinutes),
        Schema.isLessThanOrEqualTo(COUNCIL_LIMITS.maxDurationMinutes),
      ),
    ),
  ),
  extendMinutes: Schema.optionalKey(
    Schema.Int.check(
      Schema.isGreaterThanOrEqualTo(1),
      Schema.isLessThanOrEqualTo(COUNCIL_LIMITS.maxDurationMinutes),
    ),
  ),
  syncIntervalMinutes: Schema.optionalKey(
    Schema.NullOr(
      Schema.Int.check(
        Schema.isGreaterThanOrEqualTo(COUNCIL_LIMITS.minSyncIntervalMinutes),
        Schema.isLessThanOrEqualTo(COUNCIL_LIMITS.maxSyncIntervalMinutes),
      ),
    ),
  ),
});
export type CouncilUpdateTimerInput = typeof CouncilUpdateTimerInput.Type;

export const CouncilUpdateTimerResult = Schema.Struct({
  council: CouncilSession,
});
export type CouncilUpdateTimerResult = typeof CouncilUpdateTimerResult.Type;

export const CouncilBroadcastInput = Schema.Struct({
  councilId: CouncilId,
  text: TrimmedNonEmptyString,
});
export type CouncilBroadcastInput = typeof CouncilBroadcastInput.Type;

export const CouncilBroadcastResult = Schema.Struct({
  council: CouncilSession,
});
export type CouncilBroadcastResult = typeof CouncilBroadcastResult.Type;

export const CouncilSettleInput = Schema.Struct({
  councilId: CouncilId,
});
export type CouncilSettleInput = typeof CouncilSettleInput.Type;

export const CouncilSettleResult = Schema.Struct({
  council: CouncilSession,
});
export type CouncilSettleResult = typeof CouncilSettleResult.Type;

export const CouncilUnsettleInput = Schema.Struct({
  councilId: CouncilId,
});
export type CouncilUnsettleInput = typeof CouncilUnsettleInput.Type;

export const CouncilUnsettleResult = Schema.Struct({
  council: CouncilSession,
});
export type CouncilUnsettleResult = typeof CouncilUnsettleResult.Type;

export const CouncilArchiveInput = Schema.Struct({
  councilId: CouncilId,
});
export type CouncilArchiveInput = typeof CouncilArchiveInput.Type;

export const CouncilArchiveResult = Schema.Struct({
  council: CouncilSession,
});
export type CouncilArchiveResult = typeof CouncilArchiveResult.Type;

export const CouncilUnarchiveInput = Schema.Struct({
  councilId: CouncilId,
});
export type CouncilUnarchiveInput = typeof CouncilUnarchiveInput.Type;

export const CouncilUnarchiveResult = Schema.Struct({
  council: CouncilSession,
});
export type CouncilUnarchiveResult = typeof CouncilUnarchiveResult.Type;

export const CouncilDeleteInput = Schema.Struct({
  councilId: CouncilId,
});
export type CouncilDeleteInput = typeof CouncilDeleteInput.Type;

export const CouncilDeleteResult = Schema.Struct({
  deleted: Schema.Boolean,
});
export type CouncilDeleteResult = typeof CouncilDeleteResult.Type;
